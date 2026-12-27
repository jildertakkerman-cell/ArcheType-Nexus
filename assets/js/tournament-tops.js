/**
 * tournament-tops.js — "Recent Tournament Tops" on the deck pages: the archetype's newest TCG top cuts.
 *
 * Data (assets/data/tournament-tops/, written weekly by scripts/build-tournament-tops.js):
 *   index.json   which archetypes have a section, and of which kind: "tops" (lists named after the archetype)
 *                or "cards" (no such list, but its cards are in other decks' tops). An archetype that isn't
 *                listed has no record on YGOProDeck, and its page gets no section.
 *   <file>.json  one archetype; fileKey below names the file (the build script has the same function).
 *
 * card-loader.js loads this file from renderDeckResourcesCompact, which every deck page calls with its archetype,
 * and calls TournamentTops.mount(name). The section goes right before the page's banlist section. Its heading
 * copies the classes of the page's own section headings; the rest picks a light or dark look from the page's
 * text color, and the page's heading color as its accent when that reads well. Pages style bare headings,
 * paragraphs, lists, tables and buttons, so the stylesheet sets everything it uses.
 *
 * The featured top's list has the test deck's tools: 10,000 simulated opening hands, draw a hand, download the
 * .ydk, copy the ydke link or the list as text. They are decklist.js's (attachTools). It loads, and reads the
 * list's cards from the card database, when the reader gets near them.
 *
 * The section can be collapsed to one line about the latest top. That choice is kept (localStorage "tt-collapsed")
 * and applies on every deck page, except when a link points at the section itself (#tournament-tops).
 */
window.TournamentTops = (function () {
    'use strict';

    const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';
    const assetUrl = (relative, fallback) => {
        try { return new URL(relative, SCRIPT_URL).href; } catch (error) { return fallback; }
    };
    const DATA_URL = assetUrl('../data/tournament-tops/', '../assets/data/tournament-tops/');
    const CSS_URL = assetUrl('../css/tournament-tops.css', '../assets/css/tournament-tops.css');
    const DECK_URL = 'https://ygoprodeck.com/deck/';
    const searchUrl = tag => `https://ygoprodeck.com/deck-search/?tournament=tier-2&_sft_post_tag=${encodeURIComponent(tag)}&offset=0`;

    const TABLE_FIRST = 7;   // rows under the featured top before "Show all" ...
    const folds = n => n > TABLE_FIRST + 2; // ... when that hides more than two
    const ART = 4;           // card pictures beside the featured top
    const BUILDS = 6;        // build bars; the rest are counted as "Other builds"
    const STATS_FROM = 3;    // tops needed before the stats card is worth showing

    const COLLAPSED_KEY = 'tt-collapsed';
    const chevron = '<svg class="tt-chev" aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 15 6-6 6 6"/></svg>';

    // Same as fileKey in scripts/build-tournament-tops.js: change both
    const fileKey = name => String(name).toLowerCase().replace(/\//g, '_').replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '');
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

    // ---- Data ----

    const requests = {};
    function getJson(url) {
        if (!requests[url]) {
            requests[url] = fetch(url).then(res => {
                if (!res.ok) throw new Error(`${res.status} for ${url}`);
                return res.json();
            });
            requests[url].catch(() => { delete requests[url]; });
        }
        return requests[url];
    }

    let cssReady = null;
    function loadCss() {
        if (!cssReady) {
            cssReady = new Promise(resolve => {
                const link = document.createElement('link');
                link.rel = 'stylesheet';
                link.href = CSS_URL;
                link.onload = resolve;
                link.onerror = resolve; // unstyled beats missing
                document.head.appendChild(link);
            });
        }
        return cssReady;
    }

    // ---- Dates, placements, numbers ----

    const day = (iso, month) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month, year: 'numeric', timeZone: 'UTC' });
    const monthYear = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    function range(from, to) {
        if (from === to) return day(to, 'long');
        const a = new Date(`${from}T12:00:00Z`), b = new Date(`${to}T12:00:00Z`);
        const sameYear = a.getUTCFullYear() === b.getUTCFullYear();
        const sameMonth = sameYear && a.getUTCMonth() === b.getUTCMonth();
        const start = a.toLocaleDateString('en-GB', { day: 'numeric', ...(sameMonth ? {} : { month: 'long' }), ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
        return `${start}–${day(to, 'long')}`;
    }
    const number = n => Number(n).toLocaleString('en-US');

    // Same order as the build script: Winner 1, Runner-Up 2, "Top 8" 8
    function rank(place) {
        const p = String(place).toLowerCase();
        if (/winner|champion|1st/.test(p)) return 1;
        if (/runner|2nd|finalist/.test(p)) return 2;
        const m = /top\s*(\d+)/.exec(p) || /(\d+)(?:st|nd|rd|th)/.exec(p);
        return m ? Number(m[1]) : 999;
    }
    const placeChip = place => {
        const r = rank(place);
        const kind = r === 1 ? ' tt-place--win' : r === 2 ? ' tt-place--second' : '';
        const cup = r === 1 ? `<svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/></svg>` : '';
        return `<span class="tt-chip tt-place${kind}">${cup}${esc(place)}</span>`;
    };

    const external = '<svg class="tt-ext" aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M8 7h9v9"/></svg>';
    const icon = paths => `<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
    const deckLink = top => top.path
        ? `<a href="${DECK_URL}${encodeURIComponent(top.path)}" target="_blank" rel="noopener noreferrer">${esc(top.deck)}</a>`
        : esc(top.deck);

    // ---- Pictures ----

    const imageBase = () => {
        try { return window.CardLoader._getUtils().CONFIG.CROPPED_IMAGE_BASE_URL; } catch (error) { return 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards_cropped'; }
    };
    // Our mirror first, then YGOProDeck's cropped art, then the whole card (onPictureError)
    const picture = (id, name) => `<button type="button" class="tt-art-btn" data-tt-card="${esc(name)}" aria-label="${esc(name)}">`
        + `<img src="${imageBase()}/${Number(id)}.png" data-passcode="${Number(id)}" alt="" loading="lazy" decoding="async"></button>`;
    function onPictureError(event) {
        const img = event.target;
        if (!img || img.tagName !== 'IMG' || !img.dataset.passcode) return;
        const step = Number(img.dataset.step || 0);
        if (step >= 2) return;
        img.dataset.step = String(step + 1);
        img.src = step === 0
            ? `https://images.ygoprodeck.com/images/cards_cropped/${img.dataset.passcode}.jpg`
            : `https://images.ygoprodeck.com/images/cards/${img.dataset.passcode}.jpg`;
    }

    // ---- The featured top (state "tops") ----

    const KINDS = [['M', 'Monsters'], ['S', 'Spells'], ['T', 'Traps']];
    const copies = cards => cards.reduce((sum, c) => sum + c[1], 0);
    const cardButton = (c, own) => `<button type="button" class="tt-name${own ? ' tt-own' : ''}" data-tt-card="${esc(c[0])}">${esc(c[0])}</button>`;
    const cardItems = cards => cards.map(c => `<li><span class="tt-n">${c[1]}×</span>${cardButton(c, c[4] === 0)}</li>`).join('');

    function listGroups(part, cards, groups) {
        const blocks = part === 'extra'
            ? [[groups[0], cards.filter(c => c[4] === 0)], ['Other', cards.filter(c => c[4] !== 0)]]
            : KINDS.map(([kind, label]) => [label, cards.filter(c => c[3] === kind)]);
        return blocks.filter(([, list]) => list.length)
            .map(([label, list]) => `<div class="tt-list-group"><h4>${esc(label)} · ${copies(list)}</h4><ul>${cardItems(list)}</ul></div>`)
            .join('');
    }

    function decklistHtml(featured, id) {
        const parts = [['main', 'Main'], ['extra', 'Extra'], ['side', 'Side']].filter(([part]) => (featured[part] || []).length);
        const tabs = parts.map(([part, label], i) =>
            `<button type="button" class="tt-tab" data-tt-tab="${part}" aria-pressed="${i === 0}" aria-controls="${id}-${part}">${label} ${copies(featured[part])}</button>`).join('');
        const panels = parts.map(([part], i) =>
            `<div class="tt-list" id="${id}-${part}" data-tt-part="${part}"${i ? ' hidden' : ''}>${listGroups(part, featured[part], featured.groups)}</div>`).join('');
        return `
            <div class="tt-decklist" id="${id}" hidden>
                <div class="tt-decklist-head">
                    <div class="tt-tabs" role="group" aria-label="Deck part">${tabs}</div>
                    <span class="tt-key"><span class="tt-swatch tt-seg-0"></span>${esc(featured.groups[0])} cards</span>
                </div>
                ${panels}
            </div>`;
    }

    // decklist.js runs these; data-dl-act names the tool
    const TOOLS = [
        ['hand', 'Draw a hand', 'Draw an opening hand from this list and see what it can do', '<rect x="3" y="7" width="10" height="14" rx="1.5"/><path d="m8 7 .6-2.6a1.5 1.5 0 0 1 1.8-1.1l7.8 1.8a1.5 1.5 0 0 1 1.1 1.8l-2.4 10.7a1.5 1.5 0 0 1-1.8 1.1L13 18"/>'],
        ['ydk', 'Download .ydk', 'For EDOPro, YGO Omega or YGOProDeck’s deck builder', '<path d="M12 3v12M7 10l5 5 5-5M4 20h16"/>'],
        ['ydke', 'Copy ydke link', 'Paste into EDOPro’s or YGO Omega’s deck editor', '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'],
        ['text', 'Copy as text', 'Card names and copies, by deck', '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>']
    ];
    const toolsHtml = () => `
        <div class="tt-actions tt-tools" role="group" aria-label="Use this decklist" data-tt-tools>${TOOLS.map(([act, label, title, paths]) =>
            `<button type="button" class="tt-btn" data-dl-act="${act}" title="${esc(title)}">${icon(paths)}<span>${label}</span></button>`).join('')}</div>
        <p class="tt-status dl-status" role="status" aria-live="polite"></p>`;

    function compositionHtml(featured) {
        const main = featured.main || [];
        const total = copies(main);
        if (!total) return '';
        const segments = featured.groups.map((name, g) => ({ name, n: copies(main.filter(c => c[4] === g)), cls: `tt-seg-${Math.min(g, 3)}` }));
        segments.push({ name: 'Other cards', n: copies(main.filter(c => c[4] === undefined)), cls: 'tt-seg-other' });
        const shown = segments.filter(s => s.n);
        const label = shown.map(s => `${s.n} ${s.name}`).join(', ');
        return `
            <div class="tt-mix">
                <span class="tt-label">Main Deck · ${total} cards</span>
                <div class="tt-bar" role="img" aria-label="Main Deck: ${esc(label)}">${shown.map(s => `<span class="${s.cls}" style="flex: ${s.n} 1 0"></span>`).join('')}</div>
                <div class="tt-legend">${shown.map(s => `<span><span class="tt-swatch ${s.cls}"></span>${esc(s.name)} ${s.n}</span>`).join('')}</div>
            </div>`;
    }

    function artHtml(featured) {
        const own = [...(featured.main || []), ...(featured.extra || [])].filter(c => c[4] === 0);
        const seen = new Set();
        const picks = own.slice().sort((a, b) => b[1] - a[1]).filter(c => !seen.has(c[0]) && seen.add(c[0])).slice(0, ART);
        if (picks.length < 2) return '';
        return `
            <figure class="tt-art">
                <div class="tt-art-grid">${picks.map(c => `<div>${picture(c[2], c[0])}<span><b>${c[1]}×</b> ${esc(c[0])}</span></div>`).join('')}</div>
                <figcaption>Most-played ${esc(featured.groups[0])} cards in this list</figcaption>
            </figure>`;
    }

    function featuredHtml(data, uid) {
        const top = data.tops[0];
        const featured = data.featured && data.featured.id === top.id ? data.featured : null;
        const hybrid = featured && featured.groups.length > 1 ? `<span class="tt-chip tt-chip--alt">${esc(featured.groups.slice(1).join(' + '))} hybrid</span>` : '';
        const facts = [
            ['Event', esc(top.event)],
            ['Date', esc(day(top.date, 'long'))],
            top.players ? ['Players', number(top.players)] : null,
            top.player ? ['Player', esc(top.player)] : null
        ].filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
        const actions = [
            featured ? `<button type="button" class="tt-btn tt-btn--primary" data-tt-toggle aria-expanded="false" aria-controls="${uid}-list">Show decklist</button>` : '',
            top.path ? `<a class="tt-btn" href="${DECK_URL}${encodeURIComponent(top.path)}" target="_blank" rel="noopener noreferrer">View on YGOProDeck ${external}</a>` : '',
            featured && /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(featured.video || '') ? `<a class="tt-btn" href="${esc(featured.video)}" target="_blank" rel="noopener noreferrer">Deck profile video ${external}</a>` : ''
        ].join('');
        return `
            <article class="tt-box tt-featured">
                <div class="tt-featured-row">
                    ${featured ? artHtml(featured) : ''}
                    <div class="tt-featured-info">
                        <div class="tt-chips"><span class="tt-chip tt-chip--soft">Most recent top</span>${placeChip(top.place)}</div>
                        <div class="tt-title-row"><h3 class="tt-deck">${esc(top.deck)}</h3>${hybrid}</div>
                        <dl class="tt-facts">${facts}</dl>
                        ${featured ? compositionHtml(featured) : ''}
                        <div class="tt-actions">${actions}</div>
                        ${featured && copies(featured.main || []) ? toolsHtml() : ''}
                    </div>
                </div>
                ${featured && copies(featured.main || []) ? '<div class="tt-odds dl-root"><div class="dl-odds" aria-busy="true"><p class="dl-hand-note">Simulating opening hands…</p></div></div>' : ''}
                <div class="tt-hand dl-root" data-tt-hand></div>
                ${featured ? decklistHtml(featured, `${uid}-list`) : ''}
            </article>`;
    }

    // ---- Stats over the kept tops (state "tops") ----

    // "Angelechy Toon" -> "Toon"; "Angelechy" -> "Pure Angelechy"
    function build(deck, archetype) {
        const word = archetype.toLowerCase().replace(/[^a-z0-9@.']+/g, ' ').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[^a-z0-9@.\']+');
        const rest = deck.replace(new RegExp(`(^|[^a-z0-9@.'])${word}s?(?=$|[^a-z0-9@.'])`, 'i'), ' ').replace(/\s+/g, ' ').trim();
        return rest || `Pure ${archetype}`;
    }

    function statsHtml(data) {
        const tops = data.tops;
        if (tops.length < STATS_FROM) return '';
        const arch = data.archetype;
        const dates = tops.map(t => t.date).sort();
        const wins = tops.filter(t => rank(t.place) === 1);
        const events = new Set(tops.map(t => `${t.date}|${t.event}`)).size;
        const withPlayers = tops.filter(t => t.players);
        const biggest = withPlayers.slice().sort((a, b) => b.players - a.players || rank(a.place) - rank(b.place))[0];
        const bestThere = biggest && tops.filter(t => t.event === biggest.event && t.date === biggest.date).sort((a, b) => rank(a.place) - rank(b.place))[0];
        const bigWin = wins.filter(t => t.players).sort((a, b) => b.players - a.players)[0];
        const best = tops.slice().sort((a, b) => rank(a.place) - rank(b.place))[0];
        const tiles = [
            wins.length ? [String(wins.length), wins.length === 1 ? 'tournament win' : 'tournament wins'] : [best.place, 'best finish'],
            [String(events), events === 1 ? 'event with a top' : 'events with a top'],
            biggest ? [number(biggest.players), `players at ${biggest.event}, its biggest event (best: ${bestThere.place})`] : null,
            bigWin && bigWin !== biggest ? [number(bigWin.players), `players at ${bigWin.event}, its biggest win`] : null
        ].filter(Boolean);

        const counts = new Map();
        tops.forEach(t => { const b = build(t.deck, arch); counts.set(b, (counts.get(b) || 0) + 1); });
        let builds = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        if (builds.length > BUILDS) {
            const rest = builds.slice(BUILDS - 1).reduce((s, b) => s + b[1], 0);
            builds = [...builds.slice(0, BUILDS - 1), ['Other builds', rest]];
        }
        const max = Math.max(...builds.map(b => b[1]));   // "Other builds" comes last but can be the largest
        const bars = builds.length > 1 ? `
            <div class="tt-builds">
                <span class="tt-label">Builds</span>
                <div class="tt-build-rows">${builds.map(([name, n]) =>
                    `<span class="tt-build-name">${esc(name)}</span><span class="tt-track"><span style="width: ${Math.max(4, Math.round(n / max * 100))}%"></span></span><span class="tt-build-n">${n}</span>`).join('')}</div>
            </div>` : '';

        return `
            <div class="tt-box tt-stats">
                <h3 class="tt-subhead">Last ${plural(tops.length, `${arch} top`, `${arch} tops`)} · ${esc(range(dates[0], dates[dates.length - 1]))}</h3>
                <div class="tt-stats-row">
                    <div class="tt-tiles">${tiles.map(([value, text]) => `<div><span class="tt-big">${esc(value)}</span><span>${esc(text)}</span></div>`).join('')}</div>
                    ${bars}
                </div>
            </div>`;
    }

    // ---- Tables ----

    function tableHtml(rows, extraHead, extraCell) {
        const body = rows.map((t, i) => `
            <tr${folds(rows.length) && i >= TABLE_FIRST ? ' hidden data-tt-later' : ''}>
                <td class="tt-date">${esc(day(t.date, 'short'))}</td>
                <td>${placeChip(t.place)}</td>
                <td class="tt-deck-cell">${deckLink(t)}</td>
                <td>${esc(t.player || '—')}</td>
                <td>${esc(t.event)}</td>
                ${extraCell ? `<td>${extraCell(t)}</td>` : `<td class="tt-num">${t.players ? number(t.players) : '—'}</td>`}
            </tr>`).join('');
        return `
            <div class="tt-table-wrap">
                <table class="tt-table">
                    <thead><tr>
                        <th scope="col">Date</th><th scope="col">Placement</th><th scope="col">Deck</th>
                        <th scope="col">Player</th><th scope="col">Event</th>
                        ${extraHead ? `<th scope="col">${esc(extraHead)}</th>` : '<th scope="col" class="tt-num">Players</th>'}
                    </tr></thead>
                    <tbody>${body}</tbody>
                </table>
            </div>`;
    }

    // ---- The two kinds of section ----

    function topsBody(data, uid) {
        const arch = data.archetype;
        const rest = data.tops.slice(1);
        const more = folds(rest.length)
            ? `<button type="button" class="tt-btn" data-tt-more aria-expanded="false">Show all ${rest.length}</button>` : '';
        const table = rest.length ? `
            <div class="tt-more">
                <h3 class="tt-subhead">More recent tops</h3>
                ${tableHtml(rest)}
                <div class="tt-foot">
                    <span>Showing <span data-tt-count>${(folds(rest.length) ? TABLE_FIRST : rest.length) + 1}</span> of the last ${plural(data.tops.length, 'top', 'tops')}.</span>
                    ${more}
                </div>
            </div>` : '';
        return `
            ${featuredHtml(data, uid)}
            ${statsHtml(data)}
            ${table}
            <div class="tt-foot">
                <p class="tt-note">Only lists named after ${esc(arch)} count here: a deck that just splashes ${esc(arch)} cards isn't one of its tops. Placements and attendance are as reported on YGOProDeck, and attendance is often approximate.</p>
                <a class="tt-link" href="${searchUrl(arch)}" target="_blank" rel="noopener noreferrer">All ${esc(arch)} tops on YGOProDeck ${external}</a>
            </div>`;
    }

    function cardsBody(data) {
        const arch = data.archetype;
        const card = data.card;
        const listsText = plural(data.lists, 'tournament list', 'tournament lists');
        const intro = data.complete
            ? `YGOProDeck has ${listsText} that ${data.lists === 1 ? 'runs' : 'run'} ${esc(arch)} cards, going back to ${esc(monthYear(data.since))}. None of them is named after ${esc(arch)}, but the cards keep turning up in other decks' top cuts.`
            : `None of the newest ${listsText} that run ${esc(arch)} cards is named after ${esc(arch)}, but the cards keep turning up in other decks' top cuts.`;
        const tiles = [
            [`${card.lists} of ${data.lists}`, `lists with ${arch} cards play ${card.name}`],
            data.win ? [day(data.win.date, 'short'), `latest win with ${arch} cards (${data.win.event})`] : null
        ].filter(Boolean);
        const where = { main: 'Main', extra: 'Extra', side: 'Side' };
        const cell = t => t.cards.map(c => `${c[1]}× ${esc(c[0])} <span class="tt-muted">(${where[c[2]] || esc(c[2])})</span>`).join(', ');
        const more = folds(data.seen.length)
            ? `<button type="button" class="tt-btn" data-tt-more aria-expanded="false">Show all ${data.seen.length}</button>` : '';
        return `
            <article class="tt-box tt-featured">
                <div class="tt-featured-row">
                    <figure class="tt-art tt-art--single">
                        ${picture(card.passcode, card.name)}
                        <figcaption>${esc(card.name)}, in ${card.lists} of these lists</figcaption>
                    </figure>
                    <div class="tt-featured-info">
                        <div class="tt-chips"><span class="tt-chip">No ${esc(arch)} deck in these tops</span><span class="tt-chip tt-chip--alt">Cards seen in other decks</span></div>
                        <h3 class="tt-deck">${esc(arch)} cards are topping in other decks</h3>
                        <p class="tt-text">${intro}</p>
                        <div class="tt-tiles tt-tiles--row">${tiles.map(([value, text]) => `<div><span class="tt-big">${esc(value)}</span><span>${esc(text)}</span></div>`).join('')}</div>
                    </div>
                </div>
            </article>
            <div class="tt-more">
                <h3 class="tt-subhead">Where ${esc(arch)} cards topped</h3>
                ${tableHtml(data.seen, `${arch} cards`, cell)}
                <div class="tt-foot">
                    <span>These are other archetypes' decks: they show where ${esc(arch)} cards see play.</span>
                    ${more}
                </div>
            </div>
            <div class="tt-foot tt-foot--end">
                <a class="tt-link" href="${searchUrl(arch)}" target="_blank" rel="noopener noreferrer">Tournament decks with ${esc(arch)} cards ${external}</a>
            </div>`;
    }

    // ---- Collapsing ----

    // The one line shown while the section is collapsed
    function summaryHtml(data) {
        if (data.state === 'tops') {
            const top = data.tops[0];
            return `Latest top: <b>${esc(top.deck)}</b>, ${esc(top.place)} at ${esc(top.event)}, ${esc(day(top.date, 'long'))}.`;
        }
        return `${esc(data.archetype)} cards are topping in other decks, ${esc(data.card.name)} most often.`;
    }

    const storedCollapsed = () => { try { return localStorage.getItem(COLLAPSED_KEY) === '1'; } catch (error) { return false; } };
    function storeCollapsed(collapsed) {
        try {
            if (collapsed) localStorage.setItem(COLLAPSED_KEY, '1');
            else localStorage.removeItem(COLLAPSED_KEY);
        } catch (error) { /* private browsing: it just isn't remembered */ }
    }

    function setCollapsed(section, collapsed) {
        const button = section.querySelector('[data-tt-collapse]');
        section.classList.toggle('tt--collapsed', collapsed);
        section.querySelector('.tt-body').hidden = collapsed;
        section.querySelector('[data-tt-lede]').hidden = collapsed;
        section.querySelector('[data-tt-summary]').hidden = !collapsed;
        button.setAttribute('aria-expanded', String(!collapsed));
        button.querySelector('span').textContent = collapsed ? 'Expand' : 'Collapse';
    }

    // ---- Placement and the page's look ----

    // Right before the banlist section, else before the community combos
    function anchor() {
        for (const id of ['banlist-status', 'community-combos-wrapper']) {
            const el = document.getElementById(id);
            if (el) return el.closest('section') || el;
        }
        return null;
    }

    // A section heading of the page itself, to copy its classes
    function pageHeading(before) {
        const usable = h => h && !h.closest('.tt, [data-pcs-skip], .lore-archive, header, nav, footer, dialog') && !h.classList.contains('banlist-header');
        for (let el = before.previousElementSibling; el; el = el.previousElementSibling) {
            const h = el.matches('h2') ? el : [...el.querySelectorAll('h2')].find(usable);
            if (usable(h)) return h;
        }
        return [...document.querySelectorAll('main h2, section > h2')].find(usable) || null;
    }

    function rgb(color) {
        const m = String(color).match(/[\d.]+/g);
        if (!m || m.length < 3) return null;
        const [r, g, b] = m.slice(0, 3).map(Number);
        const a = m.length > 3 ? Number(m[3]) : 1;
        if (a < 0.5) return null;
        const lin = v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
        return { r, g, b, lum: 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b), sat: Math.max(r, g, b) - Math.min(r, g, b) };
    }

    // Light text means a dark page. The heading's color becomes the accent when it is a real color that reads
    // on that background; otherwise the stylesheet's gold.
    function applyTheme(section) {
        const text = rgb(getComputedStyle(section.parentElement || section).color);
        const dark = text ? text.lum > 0.35 : false;
        section.classList.toggle('tt--dark', dark);
        section.classList.toggle('tt--light', !dark);
        const heading = section.querySelector('.tt-title');
        const accent = heading && rgb(getComputedStyle(heading).color);
        const usable = accent && accent.sat > 60 && (dark ? accent.lum >= 0.2 : accent.lum <= 0.18);
        if (usable) section.style.setProperty('--tt-accent', `rgb(${accent.r}, ${accent.g}, ${accent.b})`);
        else section.style.removeProperty('--tt-accent');
        if (heading) {
            const style = getComputedStyle(heading);
            section.style.setProperty('--tt-heading-font', style.fontFamily);
            const centered = /center/.test(style.textAlign);
            section.style.setProperty('--tt-align', centered ? 'center' : 'left');
            section.style.setProperty('--tt-justify', centered ? 'center' : 'flex-start');
        }
    }

    function watchTheme(section) {
        let queued = false;
        const again = () => {
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; if (section.isConnected) applyTheme(section); });
        };
        const observer = new MutationObserver(again);
        [document.documentElement, document.body].forEach(el => el && observer.observe(el, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] }));
    }

    // ---- The featured list's tools (decklist.js) ----

    // Loads decklist.js and hands it the featured list; its own click listener then runs the buttons
    async function attachListTools(box, data) {
        if (!window.CardLoader || !window.CardLoader.loadDeckListModule) throw new Error('card-loader.js has no loadDeckListModule');
        const deckList = await window.CardLoader.loadDeckListModule();
        const top = data.tops[0];
        const featured = data.featured;
        const entries = cards => (cards || []).map(c => ({ name: c[0], count: c[1] }));
        const passcode = new Map([...featured.main, ...(featured.extra || []), ...(featured.side || [])].map(c => [c[0], c[2]]));
        const list = { main: entries(featured.main), extra: entries(featured.extra), side: entries(featured.side) };
        const result = `${top.place}, ${top.event}, ${day(top.date, 'long')}`;
        box.querySelector('[data-tt-hand]').innerHTML = deckList.handPanelHtml({ button: 'tt-btn', closable: true });
        return deckList.attachTools(box, {
            list,
            groups: KINDS.map(([kind, label]) => ({ label, entries: entries(featured.main.filter(c => c[3] === kind)) })),
            idOf: name => passcode.get(name),
            title: `${top.deck} (${result})`,
            author: top.player || 'ArcheType Nexus',
            file: `${top.deck} ${top.date}`,
            textTitle: `${top.deck}${top.player ? ` by ${top.player}` : ''}\n${result}`,
            handKey: `tt-${fileKey(data.archetype)}-hand`,
            loadRoles: () => deckList.loadTournamentRoles(featured.groups, list, featured.routes)
        });
    }

    function wireTools(section, data) {
        const row = section.querySelector('[data-tt-tools]');
        if (!row) return;
        const box = row.closest('.tt-featured');
        let attached = false;
        let attaching = null;
        const attach = () => {
            if (!attaching) {
                attaching = attachListTools(box, data).then(tools => {
                    attached = true;
                    tools.loadRoles(); // fills the simulated hands
                    return tools;
                });
                attaching.catch(error => {
                    attaching = null; // the next click tries again
                    console.warn('[TournamentTops]', error);
                    const odds = box.querySelector('.dl-odds');
                    odds.innerHTML = '<p class="dl-hand-note">The deck tools didn’t load, so the opening hands couldn’t be simulated. Draw a hand to retry.</p>';
                    odds.removeAttribute('aria-busy');
                });
            }
            return attaching;
        };
        // Near the screen, not on every page view: the simulated hands read the card database. It also has the
        // tools ready before a click; a browser may refuse to copy when a download comes between the two.
        if ('IntersectionObserver' in window) {
            const observer = new IntersectionObserver(seen => {
                if (!seen.some(entry => entry.isIntersecting)) return;
                observer.disconnect();
                attach().catch(() => {});
            }, { rootMargin: '300px 0px' });
            observer.observe(row);
        } else {
            attach().catch(() => {});
        }
        row.addEventListener('click', event => {
            const button = event.target.closest('[data-dl-act]');
            if (!button || attached) return; // attached: decklist.js's listener on the box takes it
            attach().then(tools => tools.run(button.dataset.dlAct)).catch(() => {
                box.querySelector('.tt-status').textContent = 'The deck tools didn’t load. Check your connection and try again.';
            });
        });
    }

    // ---- Events ----

    function wire(section, data) {
        wireTools(section, data);
        section.addEventListener('error', onPictureError, true);
        section.addEventListener('click', event => {
            const card = event.target.closest('[data-tt-card]');
            if (card) {
                if (window.CardLoader && window.CardLoader.showPopupByName) window.CardLoader.showPopupByName(card.dataset.ttCard, event);
                return;
            }
            const collapse = event.target.closest('[data-tt-collapse]');
            if (collapse) {
                const collapsed = collapse.getAttribute('aria-expanded') === 'true';
                setCollapsed(section, collapsed);
                storeCollapsed(collapsed);
                return;
            }
            const toggle = event.target.closest('[data-tt-toggle]');
            if (toggle) {
                const panel = document.getElementById(toggle.getAttribute('aria-controls'));
                const open = toggle.getAttribute('aria-expanded') !== 'true';
                toggle.setAttribute('aria-expanded', String(open));
                toggle.textContent = open ? 'Hide decklist' : 'Show decklist';
                if (panel) panel.hidden = !open;
                return;
            }
            const tab = event.target.closest('[data-tt-tab]');
            if (tab) {
                const list = tab.closest('.tt-decklist');
                list.querySelectorAll('[data-tt-tab]').forEach(t => t.setAttribute('aria-pressed', String(t === tab)));
                list.querySelectorAll('[data-tt-part]').forEach(p => { p.hidden = p.dataset.ttPart !== tab.dataset.ttTab; });
                return;
            }
            const more = event.target.closest('[data-tt-more]');
            if (more) {
                const box = more.closest('.tt-more');
                const open = more.getAttribute('aria-expanded') !== 'true';
                box.querySelectorAll('[data-tt-later]').forEach(row => { row.hidden = !open; });
                more.setAttribute('aria-expanded', String(open));
                more.textContent = open ? 'Show fewer' : `Show all ${box.querySelectorAll('tbody tr').length}`;
                const count = box.querySelector('[data-tt-count]');
                if (count) count.textContent = String((open ? box.querySelectorAll('tbody tr').length : Math.min(TABLE_FIRST, box.querySelectorAll('tbody tr').length)) + 1);
            }
        });
    }

    // ---- Entry ----

    const mounted = new Set();

    async function mount(archetype) {
        const key = fileKey(archetype || '');
        if (!key || mounted.has(key)) return;
        mounted.add(key);
        try {
            const index = await getJson(`${DATA_URL}index.json`);
            const state = index && index.files && index.files[key];
            if (!state) return; // no record on YGOProDeck: no section
            const [data] = await Promise.all([getJson(`${DATA_URL}${encodeURIComponent(key)}.json`), loadCss()]);
            const before = anchor();
            const valid = data && (data.state === 'tops' ? Array.isArray(data.tops) && data.tops.length : data.state === 'cards' && data.card && Array.isArray(data.seen));
            if (!before || !before.parentNode || !valid || document.getElementById('tournament-tops')) return;

            const uid = `tt-${key}`;
            const section = document.createElement('section');
            section.id = 'tournament-tops';
            section.className = 'tt tt--light';
            section.setAttribute('aria-labelledby', `${uid}-title`);
            section.setAttribute('data-pcs-skip', '');
            section.setAttribute('data-glossary-skip', '');
            const source = pageHeading(before);
            const headingClass = source ? source.className.replace(/\b(banlist-header|animate-\S+)\b/g, '').trim() : '';
            const headingStyle = source && source.getAttribute('style') ? ` style="${esc(source.getAttribute('style'))}"` : '';
            section.innerHTML = `
                <h2 id="${uid}-title" class="tt-title ${esc(headingClass)}"${headingStyle}>Recent Tournament Tops</h2>
                <div class="tt-head">
                    <p class="tt-lede" data-tt-lede>TCG top cuts from YGOProDeck, newest first. Updated every Sunday.</p>
                    <p class="tt-lede" data-tt-summary hidden>${summaryHtml(data)}</p>
                    <button type="button" class="tt-btn tt-collapse" data-tt-collapse aria-expanded="true" aria-controls="${uid}-body">${chevron}<span>Collapse</span></button>
                </div>
                <div class="tt-body" id="${uid}-body">
                    ${data.state === 'tops' ? topsBody(data, uid) : cardsBody(data)}
                </div>`;
            before.parentNode.insertBefore(section, before);
            applyTheme(section);
            watchTheme(section);
            wire(section, data);
            // The section arrives after the page has loaded, so a link to it (the updates feed) can't jump there
            // itself. Such a link opens it even if the reader collapsed it before.
            const linked = location.hash === '#tournament-tops';
            if (storedCollapsed() && !linked) setCollapsed(section, true);
            if (linked) section.scrollIntoView();
        } catch (error) {
            mounted.delete(key);
            console.warn('[TournamentTops]', error);
        }
    }

    return { mount, fileKey };
})();
