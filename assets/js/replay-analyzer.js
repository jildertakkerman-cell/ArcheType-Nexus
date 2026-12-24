/* ==========================================================================
   Replay Analyzer — page logic (pages/Replay-Analyzer.html)

   A replay goes to the back end, and what comes back is shown as the Match
   report: who won and how, the turns in words, a board that plays the duel,
   both opening hands and both decks. The counting and the wording are in
   replay-report.js, the board in replay-browser.js, the chart in duel-chart.js.
   Styles: assets/css/replay-report.css.
   ========================================================================== */

const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const errorMessage = document.getElementById('errorMessage');
const analysisContainer = document.getElementById('analysisContainer');

let currentAnalysisData = null;
let currentReplayBrowser = null;
let currentChart = null;

function esc(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// The page is one of three things at a time: 'upload', 'loading' or 'report'
function showState(state) {
    document.body.dataset.state = state;
    if (state !== 'upload') errorMessage.hidden = true;
}

function showError(message) {
    showState('upload');
    errorMessage.innerHTML = message;
    errorMessage.hidden = false;
}

// Initialize CardLoader + check for pre-loaded replay JSON from My Replays page
document.addEventListener('DOMContentLoaded', async () => {
    if (window.CardLoader) window.CardLoader.init();

    const preload = sessionStorage.getItem('replayPreload');
    if (preload) {
        sessionStorage.removeItem('replayPreload');
        try {
            showState('loading');
            await displayAnalysis(JSON.parse(preload));
        } catch (e) {
            console.error('[replayPreload] Failed to show preloaded data', e);
            showError('That saved analysis can’t be opened. Upload the replay again to analyze it.');
        }
    }

    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('duel')) {
        await openDuelView(urlParams.get('duel'), urlParams.get('combo'));
        return;
    }
    // Combo guide upload mode, from the "Submit a combo" link of a deck guide
    const archetypeParam = urlParams.get('archetype');
    if (archetypeParam) initComboUploadMode(archetypeParam);
});

// ?duel=<source>&combo=<key>: the whole duel of a v2 replay combo
// (docs/replay-combo-format.md). There's no analysis for these, only moves and
// decklists, so the report leaves out the life points and the opening hands' scores.
// <source> is a site combo file or a GCS object path; nothing else is fetched.
const DUEL_SOURCE_SITE = /^assets\/data\/combos\/[\w.-]+\.json$/;
const DUEL_SOURCE_GCS = /^(?:combo-json|replays_json)\/[^?#]+\.json$/;
const DUEL_GCS_BASE = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/';
// Exports are cached for a year. Raise this after replacing them in the bucket under
// the same names (2: `causedBy` added, 2026-12-23).
const DUEL_GCS_REVISION = 2;

async function openDuelView(src, key) {
    let url = null;
    if (DUEL_SOURCE_SITE.test(src)) url = '../' + src;
    else if (DUEL_SOURCE_GCS.test(src) && !src.split('/').includes('..')) {
        url = DUEL_GCS_BASE + src.split('/').map(encodeURIComponent).join('/') + `?v=${DUEL_GCS_REVISION}`;
    }
    if (!url) {
        showError('That duel link isn\'t one this page can open.');
        return;
    }

    showState('loading');
    try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Could not load the duel (HTTP ${res.status}).`);
        const data = await res.json();
        const combos = data.combos || {};
        const combo = combos[key] || Object.values(combos)[0];
        if (!window.ReplayV2 || !ReplayV2.isV2(combo)) {
            throw new Error('This combo was recorded before full duels were kept, so there is no duel to replay.');
        }
        await showDuel(combo, data);
    } catch (e) {
        console.error('[duel view]', e);
        showError(esc(e.message));
    }
}

async function showDuel(combo, data) {
    combo = ReplayV2.fromViewpoint(combo);
    // v2 only names player 0, the uploader.
    const names = [data.playerName || 'Player 1', 'Opponent'];
    const hasTitle = combo.title && combo.title !== 'Imported Combo';
    await showReport({
        log: ReplayV2.toMoveLog(combo),
        names,
        decks: combo.decks || [],
        title: hasTitle ? combo.title : '',
        isDuel: true,
    });
}

/* ==========================================================================
   Upload
   ========================================================================== */

['dragenter', 'dragover'].forEach(type => dropZone.addEventListener(type, (e) => {
    e.preventDefault();
    dropZone.classList.add('drag-over');
}));

dropZone.addEventListener('dragleave', (e) => {
    if (!dropZone.contains(e.relatedTarget)) dropZone.classList.remove('drag-over');
});

dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('drag-over');
    if (e.dataTransfer.files.length > 0) handleFile(e.dataTransfer.files[0]);
});

fileInput.addEventListener('change', () => {
    if (fileInput.files.length > 0) handleFile(fileInput.files[0]);
});

document.getElementById('copyPath').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const label = button.querySelector('span');
    try {
        await navigator.clipboard.writeText(document.getElementById('replayPath').textContent);
        label.textContent = 'Copied';
    } catch {
        label.textContent = 'Can’t copy here';
    }
    setTimeout(() => { label.textContent = 'Copy path'; }, 2000);
});

function resetPage() {
    if (currentReplayBrowser) currentReplayBrowser.destroy();
    currentReplayBrowser = null;
    currentChart = null;
    currentAnalysisData = null;
    fileInput.value = '';
    showState('upload');
    window.scrollTo(0, 0);
}

function downloadData() {
    if (!currentAnalysisData) return;
    const blob = new Blob([JSON.stringify(currentAnalysisData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'replay-analysis.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

document.getElementById('resetBtn').addEventListener('click', resetPage);
document.getElementById('downloadBtn').addEventListener('click', downloadData);

async function handleFile(file) {
    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.yrpx')) {
        showError('That isn’t a .yrpX file. EDOPro saves its replays with that ending.');
        return;
    }

    showState('loading');

    try {
        // Prepare headers based on contribution opt-in
        const headers = { 'Content-Type': 'application/octet-stream' };
        const contributeCheckbox = document.getElementById('contribute-checkbox');

        // Attach JWT when logged in so the parser can write a replays row
        let userToken = null;
        if (window.Auth) {
            userToken = await window.Auth.getToken();
            if (userToken) headers['Authorization'] = `Bearer ${userToken}`;
        }

        // Save replay when: in combo mode OR checkbox is checked (anonymous community share) OR user is logged in (personal library)
        const urlParams = new URLSearchParams(window.location.search);
        const isComboMode = urlParams.get('action') === 'combo' || !!urlParams.get('archetype');
        if (isComboMode || (contributeCheckbox && contributeCheckbox.checked) || userToken) {
            headers['x-save-replay'] = 'true';
            headers['x-filename'] = file.name;
        }

        // Using the specific API endpoint
        const response = await fetch('https://yrp-10714964039.europe-west1.run.app/analyze', {
            method: 'POST',
            headers: headers,
            body: file
        });

        if (!response.ok) {
            const errorText = await response.text().catch(() => '');
            let reason = errorText;
            try { reason = JSON.parse(errorText).error; } catch { /* not JSON */ }
            throw new Error(reason || 'The analyzer couldn’t read this replay.');
        }

        const data = await response.json();
        await displayAnalysis(data);

        if (data.replayid) {
            // Public when that's the user's choice for new uploads (My account, Settings)
            window.Auth.publishNewReplay?.(data.replayid).catch(e => console.warn('[replays] the upload stayed private', e));
            showSavedToast();
        }
    } catch (error) {
        console.error('Analysis error:', error);

        let msg = esc(error.message);
        // "Failed to fetch" is the generic browser error for network/CORS issues
        // This happens if the backend doesn't whitelist x-save-replay header
        if (error.message === 'Failed to fetch' || String(error.message).includes('NetworkError')) {
            msg = 'The analyzer can’t be reached right now. Check your connection and try again. ' +
                'If it keeps failing, untick “Share this replay with the community” and try once more.';
        }

        showError(msg);
    }
}

function showSavedToast() {
    const toast = document.createElement('div');
    toast.innerHTML = '<i class="fas fa-check-circle" style="color:#10b981;"></i> Saved to your replay library';
    Object.assign(toast.style, {
        position: 'fixed', bottom: '1.5rem', right: '1.5rem', zIndex: '9999',
        background: 'rgba(16,185,129,0.15)', border: '1px solid rgba(16,185,129,0.4)',
        color: '#f5f5f5', padding: '0.75rem 1.25rem', borderRadius: '0.75rem',
        fontSize: '0.875rem', fontWeight: '600', backdropFilter: 'blur(8px)',
        boxShadow: '0 4px 16px rgba(0,0,0,0.4)', transition: 'opacity 0.4s',
        display: 'flex', alignItems: 'center', gap: '0.5rem'
    });
    document.body.appendChild(toast);
    setTimeout(() => { toast.style.opacity = '0'; }, 3000);
    setTimeout(() => toast.remove(), 3500);
}

/* ==========================================================================
   Cards: names, types and pictures
   ========================================================================== */

// Passcode → card data, or null for a passcode nobody knows
const cardMetadataCache = {};

// Passcode type helpers
function isOmegaCard(code) {
    const s = String(code);
    return s.length === 9 && (s.startsWith('511') || s.startsWith('810'));
}

const CARD_BACK = 'https://images.ygoprodeck.com/images/cards/back_high.jpg';
const PLACEHOLDER_OMEGA = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 421 614'%3E%3Crect width='421' height='614' fill='%234338ca'/%3E%3Crect x='8' y='8' width='405' height='598' rx='6' fill='none' stroke='%23818cf8' stroke-width='6' stroke-dasharray='16,8'/%3E%3Ctext x='210' y='340' fill='%23c7d2fe' font-family='serif' font-size='240' text-anchor='middle' dominant-baseline='middle'%3E%CE%A9%3C/text%3E%3C/svg%3E";
const CARD_BUCKET = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards/';

const cardName = code => cardMetadataCache[code]?.name || '';
const isMonster = code => /Monster/i.test(cardMetadataCache[code]?.type || '');
const archetypeOf = code => cardMetadataCache[code]?.archetype || '';

// The passcode the picture sites file a card under: an alternate art can have one they don't know
function artCode(code) {
    const meta = cardMetadataCache[code];
    return (meta && meta.ygoImageUrl && /(\d+)\.jpg$/.exec(meta.ygoImageUrl)?.[1]) || code;
}

// Fetch a list of IDs (single or batch) from YGOProDeck and store results.
// Returns true on success. On failure marks single-ID misses with null so
// they are not retried on subsequent calls.
async function fetchAndStoreCards(ids) {
    try {
        const url = `https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${ids.join(',')}`;
        const response = await fetch(url);
        if (!response.ok) {
            if (ids.length === 1) cardMetadataCache[ids[0]] = null;
            console.warn(`[DeckSort] API miss (${response.status}) for`, ids);
            return false;
        }
        const json = await response.json();
        if (json?.data) {
            json.data.forEach(card => {
                const meta = {
                    id: card.id,
                    name: card.name,
                    type: card.type,
                    race: card.race,
                    archetype: card.archetype,
                    level: card.level,
                    rank: card.rank,
                    linkval: card.linkval,
                    linkmarkers: card.linkmarkers,   // ["Top","Bottom-Left",…] — drawn on the replay board
                    scale: card.scale,               // pendulum scale, shown in the replay board's P zones
                    atk: card.atk,
                    def: card.def,
                    desc: card.desc || "",
                    card_prices: card.card_prices,
                    card_sets: card.card_sets,
                    misc_info: card.misc_info,
                    ygoImageUrl: card.card_images?.[0]?.image_url || null
                };
                cardMetadataCache[card.id] = meta;

                // Index every art variant by its own passcode so alt art
                // passcodes resolve to the correct image URL directly
                if (card.card_images) {
                    card.card_images.forEach(variant => {
                        if (!(variant.id in cardMetadataCache)) {
                            cardMetadataCache[variant.id] = { ...meta, id: variant.id };
                        }
                        cardMetadataCache[variant.id].ygoImageUrl = variant.image_url;
                    });
                }

                if (window.CardLoader?.cardDataCache) {
                    window.CardLoader.cardDataCache[card.name] = cardMetadataCache[card.id];
                }
            });
        }
        return true;
    } catch (e) {
        console.error('[DeckSort] fetchAndStoreCards error', e);
        return false;
    }
}

// EDOPro gives alternate arts the passcodes right after the card's own (its limit is 20 on),
// and the card database doesn't know them all. Try the few before an unknown one.
async function fetchAlternateArt(code) {
    for (let base = code - 1; base >= code - 3; base--) {
        if (!(base in cardMetadataCache)) await fetchAndStoreCards([base]);
        if (cardMetadataCache[base]) {
            cardMetadataCache[code] = { ...cardMetadataCache[base], id: code };
            return;
        }
    }
}

async function fetchCardMetadata(cardIds) {
    // !(id in cardMetadataCache) treats null sentinels as "already tried, skip"
    const uniqueIds = [...new Set(cardIds)].filter(id => id > 0 && !isOmegaCard(id) && !(id in cardMetadataCache));
    const chunks = [];
    for (let i = 0; i < uniqueIds.length; i += 20) chunks.push(uniqueIds.slice(i, i + 20));

    await Promise.all(chunks.map(async chunk => {
        const ok = await fetchAndStoreCards(chunk);
        // YGOProDeck 400s the whole batch if any ID is unknown.
        // Retry individually so normal cards in the same chunk still get cached.
        if (!ok && chunk.length > 1) {
            for (const id of chunk) {
                if (!(id in cardMetadataCache)) await fetchAndStoreCards([id]);
            }
        }
        for (const id of chunk) {
            if (!cardMetadataCache[id]) await fetchAlternateArt(id);
        }
    }));
}

function sortCardsByType(cardCodes, isExtraDeck = false) {
    return [...cardCodes].sort((a, b) => {
        const cardA = cardMetadataCache[a];
        const cardB = cardMetadataCache[b];

        // Move unknown cards to the end
        if (!cardA && !cardB) return a - b;
        if (!cardA) return 1;
        if (!cardB) return -1;

        if (isExtraDeck) {
            // Extra Deck Sort Order: Fusion > Synchro > Xyz > Link
            const typePriority = {
                'Fusion Monster': 1,
                'Synchro Monster': 2,
                'Synchro Tuner Monster': 2,
                'XYZ Monster': 3,
                'XYZ Pendulum Effect Monster': 3,
                'Link Monster': 4
            };

            const typeA = typePriority[cardA.type] || 99;
            const typeB = typePriority[cardB.type] || 99;

            if (typeA !== typeB) return typeA - typeB;

            // Secondary sort: Level/Rank/Link (High to Low)
            const levelA = cardA.level || cardA.rank || cardA.linkval || 0;
            const levelB = cardB.level || cardB.rank || cardB.linkval || 0;
            if (levelA !== levelB) return levelB - levelA;

        } else {
            // Main Deck Sort Order: Monster > Spell > Trap
            const getCategory = (type) => {
                if (type.includes('Spell')) return 2;
                if (type.includes('Trap')) return 3;
                if (type.includes('Monster')) return 1;
                return 4; // Unknown
            };

            const catA = getCategory(cardA.type);
            const catB = getCategory(cardB.type);

            if (catA !== catB) return catA - catB;

            // Within Monsters: Level High to Low
            if (catA === 1) {
                const levelA = cardA.level || 0;
                const levelB = cardB.level || 0;
                if (levelA !== levelB) return levelB - levelA;
            }
        }

        // Tiebreaker: Name
        return cardA.name.localeCompare(cardB.name);
    });
}

// The log has "Card #29301451" for a passcode the back end has no name for. Custom cards
// have no name anywhere.
function nameCards(log) {
    const named = text => text.replace(/Card #(\d+)/g, (all, code) => cardName(code) || (isOmegaCard(code) ? 'a custom card' : all));
    log.forEach(step => {
        (step.actions || []).forEach(a => {
            a.name = a.name ? named(a.name) : cardName(a.code);
        });
        if (step.label) step.label = named(step.label).replace(/^a custom/, 'A custom');
    });
}

// A card anywhere in the report. Clicking it opens the card's pop-up, pointing at it shows it large.
function cardHTML(code, { player, isStopped = false, count = 1, name = '' } = {}) {
    const title = cardName(code) || name || 'Unknown card';
    const src = isOmegaCard(code) ? PLACEHOLDER_OMEGA : `https://images.ygoprodeck.com/images/cards_small/${artCode(code)}.jpg`;
    const owner = player === undefined ? '' : ` is-p${player + 1}`;
    return `<button type="button" class="rr-card${owner}${isStopped ? ' is-stopped' : ''}" data-code="${Number(code) || 0}" title="${esc(title)}" aria-label="${esc(title)}${count > 1 ? `, ${count} copies` : ''}">`
        + `<img src="${src}" alt="" width="268" height="391" loading="lazy">${count > 1 ? `<span class="rr-count">×${count}</span>` : ''}</button>`;
}

// `error` doesn't bubble, so catch it on the way down: our own copy of the picture, then a card back
document.addEventListener('error', (e) => {
    const img = e.target;
    const card = img.tagName === 'IMG' && img.closest('.rr-card');
    if (!card) return;
    const tries = Number(img.dataset.tries || 0);
    img.dataset.tries = tries + 1;
    if (tries === 0) img.src = `${CARD_BUCKET}${artCode(card.dataset.code)}.png`;
    else if (tries === 1) img.src = CARD_BACK;
}, true);

document.addEventListener('click', (e) => {
    const card = e.target.closest('.rr-card');
    const meta = card && cardMetadataCache[card.dataset.code];
    if (!meta || !window.CardLoader) return;
    e.stopPropagation();
    if (window.CardLoader.cardDataCache && !window.CardLoader.cardDataCache[meta.name]) {
        window.CardLoader.cardDataCache[meta.name] = meta;
    }
    window.CardLoader.showPopup(e, meta.name);
});

// (a card can also go away under the pointer, so don't wait for it to be left)
let previewed = null;
document.addEventListener('mouseover', (e) => {
    const card = e.target.closest('.rr-card');
    if (card === previewed || !window.CardLoader || !window.matchMedia('(hover: hover)').matches) return;
    previewed = card;
    const meta = card && cardMetadataCache[card.dataset.code];
    if (meta) window.CardLoader.showCardPreview(meta.ygoImageUrl);
    else window.CardLoader.hideCardPreview();
});

/* ==========================================================================
   The report
   ========================================================================== */

// What both players started on, from the duel's first message. Some duels don't start
// on 8000 LP, and replayInfo.startLP says 8000 for every .yrpX file.
function startingLifePoints(data) {
    const start = (data.replaySteps || []).find(s => s.type === 'MSG_START')?.details;
    return start?.lp > 0 && start?.lp2 > 0 ? [start.lp, start.lp2] : null;
}

async function displayAnalysis(data) {
    if (!data || (!data.moveLog && !data.handAnalysis && !data.decks)) {
        showError('The analyzer couldn’t read this replay. Make sure it’s a .yrpX file from EDOPro.');
        return;
    }
    currentAnalysisData = data;
    await showReport({
        log: rbBoardLog(data.moveLog || []),
        names: data.playerNames,
        decks: data.decks || [],
        data,
    });
    setupComboSubmitSection(data);
}

const byId = id => document.getElementById(id);
const dot = player => `<span class="rb-dot is-p${player + 1}" aria-hidden="true"></span>`;
const isPhone = () => window.matchMedia('(max-width: 760px)').matches;

async function showReport({ log, names, decks, data, title = '', isDuel = false }) {
    const hands = [data?.handAnalysis?.player1Hand, data?.handAnalysis?.player2Hand];
    // Names, types and archetypes of every card. The report is worth showing without them
    // when the card database doesn't answer.
    await Promise.race([
        fetchCardMetadata([
            ...decks.flatMap(d => [...(d?.main || []), ...(d?.extra || [])]),
            ...log.flatMap(s => (s.actions || []).map(a => a.code)),
            ...hands.flatMap(h => h?.openingHand || []),
        ]),
        new Promise(done => { setTimeout(done, 9000); }),
    ]);
    nameCards(log);

    const startLP = data ? startingLifePoints(data) : null;
    const report = ReplayReport.build({ log, data, names, startLP: startLP || undefined });
    report.decks = [0, 1].map(p => decks[p] || { main: [], extra: [] });
    report.hands = hands;
    report.themes = report.decks.map(d => ReplayReport.deckTheme(d, archetypeOf));
    report.missedWins = (data?.technicalTags || []).filter(t => t.name === 'Missed Lethal');

    if (currentReplayBrowser) currentReplayBrowser.destroy();
    currentReplayBrowser = null;
    currentChart = null;
    analysisContainer.dataset.mode = isDuel ? 'duel' : 'analysis';
    byId('downloadBtn').hidden = isDuel;
    showState('report');

    drawHero(report);
    drawResult(report, title);
    byId('rr-play').hidden = !log.length;
    byId('rr-no-moves').hidden = !!log.length;
    if (log.length) {
        drawTurns(report);
        drawStats(report);
        drawBoard(report, isDuel);
    }
    drawHands(report);
    drawDecks(report);
    window.scrollTo(0, 0);
}

// A picture of the card that stands for a player, or '' if there's none
function faceArt(report, p) {
    const code = ReplayReport.faceCard(report, p, report.decks[p], { archetypeOf, isMonster });
    return code && !isOmegaCard(code) ? `https://images.ygoprodeck.com/images/cards_cropped/${artCode(code)}.jpg` : '';
}

// Both players in front of the card that stands for them. The winner's side is the brighter one.
function drawHero(report) {
    const { names, winner, themes } = report;
    byId('rr-hero').innerHTML = [0, 1].map(p => {
        const art = faceArt(report, p);
        const longest = Math.max(...names[p].split(/\s+/).map(w => w.length), 5);
        return `<div class="rr-side is-p${p + 1}${winner && winner.player !== p ? ' has-lost' : ''}">
            ${art ? ['rr-art is-backdrop', 'rr-art'].map(c => `<img class="${c}" src="${art}" alt="" onerror="this.remove()">`).join('') : ''}
            <p class="rr-side-text"><strong style="--longest:${longest}">${esc(names[p])}</strong><span>${esc(themes[p])}</span></p>
        </div>`;
    }).join('');
}

function drawResult(report, title) {
    const { names, turns, lp, startLP, themes, moves, winner } = report;
    const count = `${ReplayReport.points(moves)} ${ReplayReport.plural(moves, 'move')}`;
    byId('rr-title').textContent = title || ReplayReport.headline(report);

    const sentences = [];
    if (themes[0] && themes[1]) sentences.push(`${themes[0]} against ${themes[1]}.`);
    else if (themes[0] || themes[1]) sentences.push(`${themes[0] ? names[0] : names[1]} plays ${themes[0] || themes[1]}.`);
    if (turns.length && winner) sentences.push(`${names[turns[0].player]} went first, and the duel took ${count}.`);
    else if (turns.length > 1) sentences.push(`${names[turns[0].player]} went first.`);
    if (title && moves) sentences.push(`${turns.length} ${ReplayReport.plural(turns.length, 'turn')}, ${count}.`);
    byId('rr-summary').textContent = sentences.join(' ');

    // Life points at the end of each turn. A long duel gets its last turns, which decide it.
    const table = byId('rr-lp');
    table.hidden = !lp || !turns.length;
    if (table.hidden) return;
    const shown = turns.slice(-6);
    const columns = [
        ...(shown.length === turns.length ? [{ label: 'Start', lp: startLP }] : []),
        ...shown.map(t => ({ label: `Turn ${t.n}`, lp: t.lp })),
    ];
    table.innerHTML = `<caption>Life points at the end of each turn</caption>
        <thead><tr><th scope="col">Player</th>${columns.map(c => `<th scope="col">${c.label}</th>`).join('')}</tr></thead>
        <tbody>${[0, 1].map(p => `<tr><th scope="row"><span>${dot(p)}${esc(names[p])}</span></th>${columns.map(c => `<td>${ReplayReport.points(c.lp[p])}</td>`).join('')}</tr>`).join('')}</tbody>`;
}

const BAN = '<svg class="rb-icon" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M6 6l12 12"/></svg>';
const PLAY = '<svg class="rb-icon" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>';

function stopHTML({ card, player, stoppedBy }) {
    const word = stoppedBy ? 'stopped by' : 'negated';
    return `<div class="rr-stop">${cardHTML(card.code, { player, isStopped: true, name: card.name })}
        <span class="rr-stop-word">${BAN}${word}</span>
        ${stoppedBy ? cardHTML(stoppedBy.card.code, { player: stoppedBy.player, name: stoppedBy.card.name }) : ''}</div>`;
}

function drawTurns(report) {
    const { names, turns } = report;
    const { points } = ReplayReport;
    byId('rr-turns').innerHTML = turns.map((t, i) => {
        const pictures = t.stops.length
            ? t.stops.slice(0, 4).map(stopHTML).join('')
            : t.pictures.map(c => cardHTML(c.code, { player: t.player, name: c.name })).join('');
        return `<article class="rr-turn" id="turn-${i + 1}">
            <div class="rr-turn-head">
                <span class="rr-turn-number" aria-hidden="true">${t.n}</span>${dot(t.player)}
                <span>${esc(ReplayReport.possessive(names[t.player]))} turn</span>
                <button type="button" class="rr-watch" data-watch="${i}">${PLAY}<span>Watch turn ${t.n}</span></button>
            </div>
            <h3>${esc(t.title)}</h3>
            ${t.text ? `<p>${esc(t.text)}</p>` : ''}
            ${pictures ? `<div class="rr-pictures${t.stops.length ? ' has-stops' : ''}">${pictures}</div>` : ''}
            <p class="rr-turn-end">Turn ends with cards at <b>${t.cards[0]} to ${t.cards[1]}</b>${t.lp ? ` and life points at <b>${points(t.lp[0])} to ${points(t.lp[1])}</b>` : ''}.</p>
        </article>`;
    }).join('');
}

byId('rr-turns').addEventListener('click', (e) => {
    const button = e.target.closest('[data-watch]');
    if (button && currentReplayBrowser) watchTurn(Number(button.dataset.watch));
});

function watchTurn(index) {
    const { report } = currentReplayBrowser;
    currentReplayBrowser.goTo(report.turns[index].start);
    // On a phone the board in the report is off screen: go to it full screen
    if (isPhone()) currentReplayBrowser.enterFullscreen();
    currentReplayBrowser.play();
}

// The turn that's on the board says so in the list
function showStep(step) {
    if (currentChart) currentChart.setStep(step);
    document.querySelectorAll('#rr-turns [data-watch]').forEach((button, i) => {
        const { start, end, n } = currentReplayBrowser.report.turns[i];
        const isOn = step >= start && step <= end;
        if (button.classList.contains('is-on') === isOn) return;
        button.classList.toggle('is-on', isOn);
        button.querySelector('span').textContent = isOn ? 'On the board' : `Watch turn ${n}`;
    });
}

function drawBoard(report, isDuel) {
    const { names, log, winner, turns } = report;
    const browser = new ReplayBrowser('replayBrowserContainer', log, names, {
        decks: report.decks,
        startLP: report.startLP,
        // Share the deck-list metadata cache so ATK/DEF and zone counts reuse
        // the lookups the deck lists already paid for.
        cardMeta: cardMetadataCache,
        fetchMeta: fetchCardMetadata,
        stableIds: isDuel,
        report,
        art: [0, 1].map(p => faceArt(report, p)),
        result: winner ? `${names[winner.player]} won on turn ${winner.turn}` : `${turns.length} ${ReplayReport.plural(turns.length, 'turn')}`,
        panels: [
            { id: 'hands', label: 'Hands', render: el => { el.innerHTML = handsPanel(report); wireRoles(el); } },
            { id: 'chains', label: 'Chains', render: el => { el.innerHTML = chainsPanel(report); wireChains(el); } },
            { id: 'decks', label: 'Decks', render: el => {
                el.innerHTML = '<div class="rr-decks-panel"><div></div><div></div></div>';
                const [odds, decks] = el.firstChild.children;
                if (fullDecks(report).length) oddsInto(odds, report);
                decksInto(decks, report);
            } },
            { id: 'stats', label: 'Stats', render: el => { el.innerHTML = `<div class="rr-stats-panel">${statsTable(report)}${notesHTML(report)}</div>`; } },
        ],
        actions: [
            ...(isDuel ? [] : [{ icon: 'down', label: 'Download data', run: downloadData }]),
            { icon: 'up', label: 'Open another replay', primary: true, run: resetPage },
        ],
    });
    currentReplayBrowser = browser;
    browser.buildUI();
    browser.wireFullscreenButtons();

    currentChart = new DuelChart(byId('rr-chart'), report, {
        turnMarks: true,
        seek: step => browser.goTo(step),
    });
    byId('rr-legend').innerHTML = [0, 1].map(p => `<span>${dot(p)}${esc(names[p])}</span>`).join('');
    browser.onStep = showStep;
    showStep(browser.currentIndex);
}

// ── Side by side ──────────────────────────────────────────────────────────

function statsTable({ names, stats }) {
    const rows = [
        ['Effects used', 'effects'], ['Effects that got through', 'through', '%'], ['Effects stopped', 'stopped'],
        ['Special Summons', 'special'], ['Normal Summons', 'normal'], ['Actions in total', 'actions'],
    ];
    const cell = (value, other, unit) => `<td${value !== null && value > other ? ' class="is-most"' : ''}>${value === null ? 'None used' : `${value}${unit}`}</td>`;
    return `<table class="rr-stats"><thead><tr><td></td>${names.map((n, p) => `<th scope="col"><span>${dot(p)}${esc(n)}</span></th>`).join('')}</tr></thead>
        <tbody>${rows.map(([label, key, unit = '']) => `<tr><th scope="row">${label}</th>${cell(stats[0][key], stats[1][key], unit)}${cell(stats[1][key], stats[0][key], unit)}</tr>`).join('')}</tbody></table>`;
}

function notesHTML({ nibiru, names, missedWins }) {
    const { listing, plural, points } = ReplayReport;
    const notes = [];
    if (nibiru.length) {
        const by = [0, 1].filter(p => nibiru.some(t => t.player === p)).map(p => {
            const mine = nibiru.filter(t => t.player === p);
            return `${esc(names[p])} summoned ${listing(mine.map((t, i) => `${t.summons}${i ? '' : ' monsters'}${nibiru.length > 1 ? ` on turn ${t.n}` : ''}`))} before the Battle Phase.`;
        });
        notes.push(`<strong>Nibiru was live on ${plural(nibiru.length, 'turn')} ${listing(nibiru.map(t => t.n))}.</strong> ${by.join(' ')}`);
    }
    missedWins.forEach(t => notes.push(`<strong>There may have been a win on turn ${t.turn}.</strong> ${esc(String(t.description).replace(/\d{4,}/g, points))}.`));
    return notes.map(n => `<p class="rr-note"><svg class="rb-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/></svg><span>${n}</span></p>`).join('');
}

function drawStats(report) {
    const { turns, names } = report;
    byId('rr-stats').innerHTML = statsTable(report);
    byId('rr-notes').innerHTML = notesHTML(report);

    const most = Math.max(1, ...turns.flatMap(t => t.actions));
    const bars = byId('rr-actions');
    bars.classList.toggle('is-dense', turns.length > 8);
    bars.innerHTML = turns.map(t => `<div role="img" aria-label="Turn ${t.n}: ${esc(names[0])} ${t.actions[0]}, ${esc(names[1])} ${t.actions[1]}" title="Turn ${t.n}: ${esc(names[0])} ${t.actions[0]}, ${esc(names[1])} ${t.actions[1]}">
        <span class="rr-bars">${t.actions.map((n, p) => `<span><i>${n}</i><b class="is-p${p + 1}" style="height:${(n / most * 100).toFixed(1)}%"></b></span>`).join('')}</span>
        <span class="rr-bar-turn"><span>Turn </span>${t.n}</span></div>`).join('');
}

// ── Chains ────────────────────────────────────────────────────────────────

// Every chain in which one player answered another effect
function chainsPanel({ effects }) {
    const chains = new Map();
    effects.forEach(e => chains.set(e.chain, [...(chains.get(e.chain) || []), e]));
    const rows = [...chains.values()].filter(links => links.length > 1).map(links => {
        const stops = links.filter(l => l.stopped).map(l => (l.stoppedBy ? `<b>${esc(l.stoppedBy.card.name)}</b> stops ${esc(l.card.name)}` : `<b>${esc(l.card.name)}</b> is negated`));
        const text = stops.length ? stops.join('. ') : links.length === 2 ? `<b>${esc(links[1].card.name)}</b> answers, both go through` : `${links.length} links, all go through`;
        return `<li><span class="rr-chain-turn">Turn ${links[0].turn}</span>
            <span class="rr-chain-cards">${links.map(l => cardHTML(l.card.code, { player: l.player, isStopped: l.stopped, name: l.card.name })).join('')}</span>
            <button type="button" class="rr-chain-go" data-step="${links[0].step}">${text}.</button></li>`;
    });
    return rows.length ? `<ol class="rr-chains">${rows.join('')}</ol>` : '<p class="rr-empty">Nobody answered an effect in this duel.</p>';
}

function wireChains(el) {
    el.addEventListener('click', (e) => {
        const row = e.target.closest('[data-step]');
        if (row) currentReplayBrowser.goTo(Number(row.dataset.step));
    });
}

// ── Opening hands ─────────────────────────────────────────────────────────

const VERDICTS = { god_hand: 'Perfect', good: 'Good', average: 'Average', brick: 'Brick', unplayable: 'Unplayable' };

// The kinds of cards a hand is scored on. Pointing at one (or pressing it) shows which
// cards those are; `cardsByTag` has them under the same key they're counted by.
const HAND_ROLES = [
    ['Starter', 'startersInHand', 'starter'], ['Searcher', 'searchersInHand', 'searcher'], ['Extender', 'extendersInHand', 'extender'],
    ['Hand Trap', 'handTrapsInHand', 'hand trap'], ['Board Breaker', 'boardBreakersInHand', 'board breaker'],
];

// The analysis counts the cards that are better left in the Deck in its verdict, and so do we
const verdictText = hand => String(hand.verdictExplanation || '').replace(/ with \d+ "Garnet" brick\(s\)/, '');

function handHTML(report, p) {
    const hand = report.hands[p];
    // The first draw of the log. The analysis also counts the card a player draws on turn 1 in old formats.
    const cards = report.openingHands[p].length ? report.openingHands[p] : hand?.openingHand || [];
    if (!cards.length) return '';
    const first = report.turns.length ? report.turns[0].player === p : hand?.isGoingFirst;
    const hasRoles = hand && hand.tagsAvailable !== false && hand.cardsByTag;
    const chip = (name, codes, count) => `<button type="button" class="rr-role" aria-pressed="false" data-codes="${codes.map(Number).join(' ')}"><b>${count}</b> ${esc(name)}</button>`;
    const roles = hasRoles ? HAND_ROLES.map(([tag, key, label]) => {
        const n = hand[key] ?? 0;
        return n || tag !== 'Hand Trap' ? chip(ReplayReport.plural(n, label), hand.cardsByTag[tag] || [], n) : '';
    }).join('') : '';
    const more = hasRoles ? Object.entries(hand.tagBreakdown || {}).filter(([tag]) => !HAND_ROLES.some(([t]) => t === tag)).sort((a, b) => b[1] - a[1]) : [];
    const spare = hand?.garnetsInHand ? ` ${hand.garnetsInHand === 1 ? 'One card is' : `${hand.garnetsInHand} cards are`} better left in the Deck.` : '';

    return `<section class="rr-hand">
        <h3>${dot(p)}${esc(report.names[p])}<span>${first ? 'Went first' : 'Went second'}</span></h3>
        <div class="rr-hand-cards">${cards.map(code => cardHTML(code)).join('')}</div>
        ${hand ? `<p><strong>${VERDICTS[hand.verdict] || 'Not scored'}${Number.isFinite(hand.handQualityScore) ? `, ${hand.handQualityScore} out of 100` : ''}.</strong> ${esc(verdictText(hand))}${spare}</p>` : ''}
        ${roles ? `<div class="rr-roles">${roles}</div>` : ''}
        ${more.length ? `<details class="rr-more"><summary>What else is in this hand</summary><div class="rr-roles">${more.map(([tag, n]) => chip(tag, hand.cardsByTag[tag] || [], n)).join('')}</div></details>` : ''}
    </section>`;
}

const handsPanel = report => `<div class="rr-hands-panel">${[0, 1].map(p => handHTML(report, p)).join('')}</div>`;

function drawHands(report) {
    const html = [0, 1].map(p => handHTML(report, p)).join('');
    byId('hands').hidden = !html;
    byId('rr-hands').innerHTML = html;
    wireRoles(byId('rr-hands'));
}

function wireRoles(root) {
    root.querySelectorAll('.rr-hand').forEach(hand => {
        const show = role => {
            const codes = role ? role.dataset.codes.split(' ') : null;
            hand.querySelectorAll('.rr-hand-cards .rr-card').forEach(card => {
                card.classList.toggle('is-dim', !!codes && !codes.includes(card.dataset.code));
                card.classList.toggle('is-lit', !!codes && codes.includes(card.dataset.code));
            });
        };
        const pressed = () => hand.querySelector('.rr-role[aria-pressed="true"]');
        hand.addEventListener('mouseover', e => { const role = e.target.closest('.rr-role'); if (role) show(role); });
        hand.addEventListener('mouseout', e => { if (e.target.closest('.rr-role')) show(pressed()); });
        hand.addEventListener('click', e => {
            const role = e.target.closest('.rr-role');
            if (!role) return;
            const was = pressed();
            if (was) was.setAttribute('aria-pressed', 'false');
            if (role !== was) role.setAttribute('aria-pressed', 'true');
            show(pressed());
        });
    });
}

// ── Decks ─────────────────────────────────────────────────────────────────

function deckHTML(deck) {
    return [['Main Deck', deck.main || [], false], ['Extra Deck', deck.extra || [], true]].filter(([, codes]) => codes.length).map(([name, codes, isExtra]) => {
        const copies = new Map();
        sortCardsByType(codes, isExtra).forEach(code => copies.set(code, (copies.get(code) || 0) + 1));
        return `<h3>${name}, ${codes.length} ${ReplayReport.plural(codes.length, 'card')}</h3>
            <div class="rr-deck">${[...copies].map(([code, count]) => cardHTML(code, { count })).join('')}</div>`;
    }).join('');
}

function decksInto(root, { names, decks }) {
    const has = [0, 1].filter(p => (decks[p].main || []).length || (decks[p].extra || []).length);
    root.innerHTML = `<div class="rr-switch" role="group" aria-label="Whose deck">${has.map(p => `<button type="button" data-player="${p}">${esc(names[p])}</button>`).join('')}</div><div class="rr-deck-cards"></div>`;
    const show = p => {
        root.querySelectorAll('.rr-switch button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.player) === p)));
        root.querySelector('.rr-deck-cards').innerHTML = deckHTML(decks[p]);
    };
    root.querySelector('.rr-switch').addEventListener('click', e => { if (e.target.dataset.player) show(Number(e.target.dataset.player)); });
    if (has.length) show(has[0]);
    return has.length;
}

function drawDecks(report) {
    byId('decks').hidden = !decksInto(byId('rr-decks'), report);

    // The hands are drawn once the section comes near the screen
    const root = byId('rr-odds');
    root.innerHTML = '<div></div>';
    const place = root.firstChild;
    root.hidden = !fullDecks(report).length;
    if (root.hidden) return;
    const near = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        near.disconnect();
        oddsInto(place, report);
    }, { rootMargin: '600px' });
    near.observe(root);
}

// A replay can hold part of a deck; its hands would say nothing about the whole
const fullDecks = ({ decks }) => [0, 1].filter(p => {
    const size = (decks[p].main || []).length;
    return size >= 40 && size <= 60;
});

// How often each deck opens with something to play: 10,000 hands, judged like those of the
// test decks (decklist.js)
async function oddsInto(place, report) {
    place.innerHTML = '<p class="rr-odds-wait">Drawing 10,000 opening hands from each deck…</p>';
    try {
        report.handOdds = report.handOdds || deckOdds(report);
        place.innerHTML = await report.handOdds;
    } catch (e) {
        console.warn('[opening hands]', e);
        report.handOdds = null;
        place.innerHTML = '<p class="rr-odds-wait">The card database couldn’t be reached, so there are no opening hands to compare.</p>';
    }
}

async function deckOdds({ names, themes, turns, decks }) {
    const deckList = await window.CardLoader.loadDeckListModule();
    const entries = codes => {
        const copies = new Map();
        (codes || []).forEach(code => {
            const name = cardMetadataCache[code]?.name || `Card #${code}`;
            copies.set(name, (copies.get(name) || 0) + 1);
        });
        return [...copies].map(([name, count]) => ({ name, count }));
    };
    return deckList.compareDecksHtml(fullDecks({ decks }).map(p => ({
        title: `<h3>${dot(p)}${esc(names[p])} <span>${esc(themes[p])}</span></h3>`,
        name: names[p],
        archetypes: ReplayReport.mainArchetypes(decks[p], archetypeOf),
        list: { main: entries(decks[p].main), extra: entries(decks[p].extra) },
        turn: turns.length ? (turns[0].player === p ? 'first' : 'second') : null,
    })));
}

/* ==========================================================================
   Account and feedback
   ========================================================================== */

document.addEventListener('DOMContentLoaded', async () => {
    const session = window.Auth && await window.Auth.getSession();
    if (!session) return;
    byId('login-cta').hidden = true;
    if (!byId('contribute-checkbox').disabled) {
        byId('shareNote').textContent = 'Only the card sequences are used, for the combo player. You’re signed in, so the replay is saved to your account even if you untick this.';
    }

    const meta = session.user.user_metadata || {};
    const chip = byId('header-account-link');
    chip.textContent = meta.full_name || meta.name || meta.user_name || 'My account';
    chip.title = 'My replays';
    if (meta.avatar_url) {
        const picture = new Image(24, 24);
        picture.src = meta.avatar_url;
        picture.alt = '';
        chip.prepend(picture);
    }
    chip.hidden = false;
});

// Netlify takes the form at any page of the site; sending it here keeps the report open
byId('replayFeedbackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const button = form.querySelector('.replay-feedback-submit');
    button.disabled = true;
    button.textContent = 'Sending…';
    try {
        const res = await fetch('/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(new FormData(form)).toString(),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        form.hidden = true;
        byId('replayFeedbackThanks').hidden = false;
    } catch (err) {
        console.error('[feedback]', err);
        button.disabled = false;
        button.textContent = 'That didn’t send. Try again';
    }
});

/* ==========================================================================
   Combo Guide Upload & Direct Submission System
   ========================================================================== */

function getDeckGuideUrl(archetypeName) {
    if (!archetypeName) return '../index.html';
    if (document.referrer) {
        try {
            const ref = new URL(document.referrer);
            if (ref.origin === window.location.origin && (ref.pathname.includes('Deck%20Analysis') || ref.pathname.includes('Archetype'))) {
                return ref.href;
            }
        } catch (_) { /* invalid referrer URL */ }
    }
    if (window._synergyUrlMap && window._synergyUrlMap[archetypeName]) {
        return `../pages/${window._synergyUrlMap[archetypeName]}`;
    }
    return `../pages/${encodeURIComponent(archetypeName)} Deck Analysis.html`;
}

function initComboUploadMode(archetypeName) {
    const banner = document.getElementById('combo-upload-banner');
    const bannerArchetype = document.getElementById('combo-banner-archetype');
    const returnLink = document.getElementById('combo-banner-return');
    const backLink = document.getElementById('combo-submit-back-link');

    if (banner) banner.hidden = false;
    if (bannerArchetype) bannerArchetype.textContent = archetypeName;

    const deckGuideUrl = getDeckGuideUrl(archetypeName);
    if (returnLink) returnLink.href = deckGuideUrl;
    if (backLink) backLink.href = deckGuideUrl;

    // handleFile() always saves here: the combo is submitted from the saved replay
    const share = document.getElementById('contribute-checkbox');
    share.checked = share.disabled = true;
    document.getElementById('shareNote').textContent = 'A combo is submitted from the saved replay, so this stays on.';

    document.getElementById('dropText').textContent = `Drop your ${archetypeName} replay here`;
}

async function resolveArchetypeId(client, archetypeName) {
    if (!client) return 1;
    try {
        const { data } = await client.from('archetypes').select('archetypeid, archetypename');
        if (!data || !data.length) return 1;

        if (!archetypeName) return data[0].archetypeid;

        const clean = archetypeName.trim().toLowerCase();
        // 1. Exact match
        let match = data.find(a => a.archetypename.toLowerCase() === clean);
        if (match) return match.archetypeid;

        // 2. Normalized alphanumeric match (handles plural/singular, punctuation differences)
        const norm = clean.replace(/[^a-z0-9]/g, '');
        match = data.find(a => a.archetypename.toLowerCase().replace(/[^a-z0-9]/g, '') === norm);
        if (match) return match.archetypeid;

        // 3. Substring match
        match = data.find(a => a.archetypename.toLowerCase().includes(clean) || clean.includes(a.archetypename.toLowerCase()));
        if (match) return match.archetypeid;

        return data[0].archetypeid;
    } catch (e) {
        console.warn('[resolveArchetypeId] Failed to resolve archetype ID:', e);
        return 1;
    }
}

function setupComboSubmitSection(data) {
    const section = document.getElementById('comboSubmitSection');
    if (!section) return;

    const urlParams = new URLSearchParams(window.location.search);
    const archetypeParam = urlParams.get('archetype');
    const isComboMode = urlParams.get('action') === 'combo' || !!archetypeParam;

    // Only for someone who came from a deck guide to submit a combo
    if (!isComboMode) {
        section.hidden = true;
        return;
    }

    section.hidden = false;

    const titleInput = document.getElementById('combo-guide-title');
    const descInput = document.getElementById('combo-guide-desc');
    const submitBtn = document.getElementById('combo-guide-submit-btn');
    const statusBadge = document.getElementById('combo-submit-status-badge');
    const loginPrompt = document.getElementById('combo-submit-login-prompt');
    const msgEl = document.getElementById('combo-submit-msg');
    const formEl = document.getElementById('combo-submit-form');
    const successEl = document.getElementById('combo-submit-success');
    const backLink = document.getElementById('combo-submit-back-link');

    if (backLink) {
        backLink.href = getDeckGuideUrl(archetypeParam);
    }

    // Default title pre-fill
    if (titleInput && (!titleInput.value || titleInput.value.startsWith('Combo Guide'))) {
        const arch = archetypeParam || (data.decks?.[0]?.archetype || 'Combo');
        titleInput.value = `${arch} - Turn 1 Line`;
    }

    // Check auth status
    const checkAuth = async () => {
        if (!window.Auth) {
            if (loginPrompt) loginPrompt.hidden = false;
            return null;
        }
        const session = await window.Auth.getSession();
        if (!session || !session.user) {
            if (loginPrompt) loginPrompt.hidden = false;
            return null;
        }
        if (loginPrompt) loginPrompt.hidden = true;
        return session;
    };

    checkAuth();

    // Wire submit action
    if (submitBtn) {
        submitBtn.onclick = async () => {
            const session = await checkAuth();
            if (!session) {
                if (loginPrompt) loginPrompt.scrollIntoView({ behavior: 'smooth' });
                return;
            }

            const title = titleInput?.value?.trim();
            if (!title) {
                if (msgEl) {
                    msgEl.classList.add('is-error');
                    msgEl.textContent = 'Please provide a title for this combo guide.';
                }
                return;
            }

            const replayId = data.replayid;
            if (!replayId) {
                if (msgEl) {
                    msgEl.classList.add('is-error');
                    msgEl.textContent = 'This replay wasn’t saved, so it can’t be submitted. Upload it again with “Share this replay with the community” ticked.';
                }
                return;
            }

            submitBtn.disabled = true;
            submitBtn.textContent = 'Submitting…';
            if (msgEl) {
                msgEl.classList.remove('is-error');
                msgEl.textContent = 'Saving combo guide...';
            }

            try {
                const client = window.Auth._getClient();
                const archetypeId = await resolveArchetypeId(client, archetypeParam);

                const { data: insertedCombo, error } = await client
                    .from('combos')
                    .insert({
                        userid: session.user.id,
                        replayid: replayId,
                        archetypeid: archetypeId,
                        title: title,
                        description: descInput?.value?.trim() || null,
                        status: 'pending',
                        steps: [],
                        startinghand: [],
                        endboard: {}
                    })
                    .select('comboid, replayid')
                    .single();

                if (error) throw error;

                // Fire-and-forget: generate DuelSimulator combo JSON in the background
                let rawpath = data.gcsrawpath || data.rawpath;
                if (!rawpath) {
                    const { data: repRow } = await client
                        .from('replays')
                        .select('gcsrawpath')
                        .eq('replayid', replayId)
                        .single();
                    if (repRow?.gcsrawpath) rawpath = repRow.gcsrawpath;
                }

                if (rawpath && insertedCombo?.comboid) {
                    const token = await window.Auth.getToken?.();
                    if (token) {
                        fetch('https://yrp-10714964039.europe-west1.run.app/generate-combo-json', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${token}`,
                            },
                            body: JSON.stringify({ rawpath: rawpath, comboid: insertedCombo.comboid }),
                        }).catch(err => console.warn('[submitCombo] combo JSON generation failed:', err));
                    }
                }

                if (formEl) formEl.hidden = true;
                if (successEl) successEl.hidden = false;
                if (statusBadge) {
                    statusBadge.textContent = 'Submitted (Pending Review)';
                    statusBadge.classList.add('is-done');
                }
            } catch (err) {
                console.error('[submitCombo] Error:', err);
                submitBtn.disabled = false;
                submitBtn.textContent = 'Submit for review';
                if (msgEl) {
                    msgEl.classList.add('is-error');
                    msgEl.textContent = `Submission failed: ${err.message || 'Unknown error'}`;
                }
            }
        };
    }
}
