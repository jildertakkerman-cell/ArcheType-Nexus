/**
 * Admin (pages/Admin.html): the queues of combo guides, synergy links, synergy reasons and
 * section rewrites that moderators approve or reject; the results of the decklist checker
 * (report.json); the review of generic searchers (candidates from scripts/find-generic-searchers.js,
 * decisions in Supabase genericsearcherreviews) and of Side Deck counters (candidates from
 * scripts/build-side-deck-counters.js, decisions in Supabase sidecounterreviews); and the
 * Combo audit (scripts/build-engine-audit-report.mjs).
 *
 * The page is a part of My account and has its frame. Styles: assets/css/my-account.css for the
 * frame, assets/css/admin.css for the rest.
 *
 * Needs supabase-config.js, auth.js, text-utils.js, archetypes-index.js and account-shell.js.
 */
(function () {
    'use strict';

    const { icon, shortDate, say, deckUrl, emblem, sectionTitle, drawUser } = window.AccountShell;
    const esc = s => window.escapeHtml(String(s ?? ''));
    const $ = id => document.getElementById(id);
    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

    let _client = null;

    function client() {
        if (!_client) _client = window.Auth._getClient();
        return _client;
    }

    const GCS_BASE = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/';
    const ANALYZER_URL = 'Replay-Analyzer.html';
    const BACKEND_URL = 'https://yrp-10714964039.europe-west1.run.app';

    // ------------------------------------------------------------------
    // The queues. The menu, the row of queues on phones and the panels are
    // drawn from this. `tabs` are the labels of pending, approved and
    // rejected; a queue without them fills `body` by itself.
    // ------------------------------------------------------------------
    const REVIEW = ['Pending', 'Approved', 'Rejected'];
    const MODES = {
        combos: { label: 'Combos', icon: 'steps', tabs: REVIEW, lead: 'Combo guides that people made from their replays. An approved one shows on the deck’s page.' },
        links: { label: 'Synergy links', icon: 'link', tabs: REVIEW, lead: 'Two decks that someone says work well together. An approved pair shows on both decks’ pages.' },
        reasons: { label: 'Synergy reasons', icon: 'talk', tabs: REVIEW, lead: 'Why a pair of decks works, in the words of the person who sent it in.' },
        sections: { label: 'Section rewrites', icon: 'pen', tabs: REVIEW, lead: 'New text for a part of a deck page. It goes live as soon as you approve it.' },
        decks: { label: 'Test decks', icon: 'cards', body: 'decks-body', lead: 'What the decklist checker found in the test decks the last time it ran.' },
        searchers: {
            label: 'Generic searchers', icon: 'find', tabs: REVIEW,
            lead: 'Spells that fetch a card by Type, Attribute, Level or kind. Check that the rule matches the highlighted text, correct it if needed, then approve it.',
            more: `<p>The weekly run looks for them in the card database. It adds the ones you approve to the card browser’s “Generic searchers” strip and scores them in every test deck.</p>
                <p style="margin-top:8px">Each candidate is also played out in the game engine (ocgcore) against every test deck, from a turn-one hand, with its real costs, conditions and targets. Where the engine has tried a searcher, what it found decides which decks it fits and what each opening needs, such as a card to pay with or a monster to Normal Summon first. The rule then only names it, and finds the cards it can fetch outside the test decks.</p>`,
        },
        counters: {
            label: 'Side Deck counters', icon: 'swap', tabs: ['Pending', 'On the pages', 'Ignored'],
            lead: 'Cards that players side in TCG tournaments, for the “Counters” pop-up on the deck pages. Pick what a card stops, write the line readers see, then approve it.',
            more: `<p>These are the cards the weekly run can’t place by itself: their text doesn’t say clearly what they stop, names another card, or only hits one Type or Attribute. Ignore keeps a card out of this list for good.</p>
                <p style="margin-top:8px">The next weekly run, on Sunday, applies your decisions. A decision overrides <code>rules.json</code> for that card, and Undo hands it back.</p>`,
        },
        audit: { label: 'Combo audit', icon: 'chip', body: 'audit-body', lead: 'Every combo on the site, played out by the game engine (ocgcore). What it refuses shows up here.' },
    };
    const TABS = ['pending', 'approved', 'rejected'];

    const nothing = text => `<p class="ac-none">${text}</p>`;
    const loading = '<p class="ac-none" role="status">Loading…</p>';

    function drawFrame() {
        const modes = Object.entries(MODES);
        $('adm-menu').innerHTML = modes.map(([key, m]) => `<a class="ac-nav" href="#${key}" data-mode="${key}" title="${m.label}">${icon(m.icon)}<span class="adm-word">${m.label}</span><span class="ac-nav-note is-call" data-count="${key}" hidden></span></a>`).join('');
        $('adm-queues').innerHTML = modes.map(([key, m]) => `<a class="ac-chip" href="#${key}" data-mode="${key}">${m.label}<span class="ac-chip-count" data-count="${key}" hidden></span></a>`).join('');
        $('adm-main').innerHTML = modes.map(([key, m]) => `
            <section id="mode-${key}" hidden>
                <h1>${m.label}</h1>
                <p class="ac-lead">${m.lead}</p>
                ${m.more ? `<details class="adm-more"><summary>How it works</summary>${m.more}</details>` : ''}
                ${m.tabs ? `
                <div class="ac-segment adm-tabs" role="group" aria-label="Status">
                    ${TABS.map((tab, i) => `<button type="button" data-group="${key}" data-tab="${tab}" aria-pressed="${!i}" onclick="switchTab('${key}', '${tab}')">${m.tabs[i]}<span class="ac-chip-count" id="count-${key}-${tab}"></span></button>`).join('')}
                </div>
                ${TABS.map((tab, i) => `<div class="adm-list" id="tab-${key}-${tab}"${i ? ' hidden' : ''}>${loading}</div>`).join('')}` : `<div id="${m.body}">${loading}</div>`}
            </section>`).join('');
    }

    // ------------------------------------------------------------------
    // Shared moderation state-machine: one instance per content type
    // (combos / links / reasons / sections). Handles the cache, tab rendering,
    // and approve/reject/unapprove transitions; what a card says stays a
    // per-domain callback.
    // ------------------------------------------------------------------
    // Each tab renders this many cards, then a "Show more" button. Approved and
    // rejected only ever grow, and section previews render card art, so
    // rendering every row up front gets slower over time.
    const PAGE_SIZE = 20;

    const moreButton = (left, step, onclick) => (left > 0
        ? `<button type="button" class="ac-button ac-more" onclick="${onclick}">Show ${Math.min(left, step)} more<span class="ac-faint">${left} left</span></button>`
        : '');

    function createModerationTabGroup({ group, table, pkColumn, fetchRows, renderCard, approveFn, afterRenderTab }) {
        const cache = { pending: [], approved: [], rejected: [] };
        const shown = { pending: PAGE_SIZE, approved: PAGE_SIZE, rejected: PAGE_SIZE };

        function renderTab(tab) {
            const container = $(`tab-${group}-${tab}`);
            if (!container) return;
            const rows = cache[tab];
            if (!rows.length) {
                container.innerHTML = nothing(tab === 'pending' ? 'Nothing is waiting here.' : `Nothing ${tab} yet.`);
                return;
            }
            const visible = rows.slice(0, shown[tab]);
            container.innerHTML = visible.map(r => renderCard(r, tab)).join('')
                + moreButton(rows.length - visible.length, PAGE_SIZE, `adminShowMore('${group}', '${tab}')`);
            // Optional per-group post-insert step — sections uses this to load
            // combo-walkthrough card art, which needs the container elements to
            // already exist in the live DOM (see sectionsAfterRenderTab).
            if (afterRenderTab) afterRenderTab(tab, visible);
        }

        function showMore(tab) {
            shown[tab] += PAGE_SIZE;
            renderTab(tab);
        }

        function updateCounts() {
            setTabCounts(group, TABS.map(tab => cache[tab].length));
            setModeCount(group, cache.pending.length);
        }

        // Moves a row between tabs after a successful status change. The
        // moderator stays on the tab they're working through; a message says
        // where the item went.
        function move(id, from, to, patch) {
            const idx = cache[from].findIndex(r => String(r[pkColumn]) === String(id));
            if (idx === -1) return false;
            const [row] = cache[from].splice(idx, 1);
            Object.assign(row, { status: to }, patch);
            cache[to].unshift(row);
            renderTab(from);
            renderTab(to);
            updateCounts();
            return true;
        }

        async function setStatus(id, status, modnotes) {
            const update = { status };
            if (modnotes !== undefined) update.modnotes = modnotes || null;
            const { error } = await client().from(table).update(update).eq(pkColumn, id);
            if (error) throw error;
        }

        async function approve(id) {
            await withBusyCard(`card-${group}-${id}`, async () => {
                // Most groups just flip status; `sections` needs the
                // supersede-then-approve RPC so the one-live-version-per-key
                // invariant can't be violated by a plain update.
                if (approveFn) await approveFn(id); else await setStatus(id, 'approved');
                if (move(id, 'pending', 'approved') || move(id, 'rejected', 'approved')) say('Approved. It’s under Approved now.');
            });
        }

        async function reject(id, notes) {
            await withBusyCard(`card-${group}-${id}`, async () => {
                await setStatus(id, 'rejected', notes);
                if (move(id, 'pending', 'rejected', { modnotes: notes })) say('Rejected. It’s under Rejected now.');
            });
        }

        async function unapprove(id) {
            await withBusyCard(`card-${group}-${id}`, async () => {
                await setStatus(id, 'pending');
                if (move(id, 'approved', 'pending')) say('Moved back to Pending.');
            });
        }

        async function init() {
            let rows;
            try {
                rows = await fetchRows(client());
            } catch (e) {
                TABS.forEach(tab => { $(`tab-${group}-${tab}`).innerHTML = `<p class="ac-none ac-error">This didn’t load: ${esc(e.message)}</p>`; });
                return;
            }
            TABS.forEach(tab => {
                cache[tab] = rows.filter(r => r.status === tab);
                renderTab(tab);
            });
            updateCounts();
        }

        return { init, approve, reject, unapprove, showMore, cache };
    }

    const groups = {}; // populated in init(), keyed by group name

    window.adminApprove = (group, id) => groups[group]?.approve(id);
    window.adminReject = (group, id) => groups[group]?.reject(id, $(`notes-${group}-${id}`)?.value?.trim() || '');
    window.adminUnapprove = (group, id) => groups[group]?.unapprove(id);
    window.adminShowMore = (group, tab) => groups[group]?.showMore(tab);

    // ------------------------------------------------------------------
    // Feedback helpers: a card stays locked while its request runs (so a
    // double click can't send it twice), and errors show inside the card.
    // ------------------------------------------------------------------
    async function withBusyCard(cardId, fn) {
        const card = $(cardId);
        if (card) {
            if (card.classList.contains('is-busy')) return;
            card.classList.add('is-busy');
            card.querySelectorAll('button, input').forEach(el => { el.disabled = true; });
            card.querySelector('.adm-error')?.remove();
        }
        try {
            await fn();
        } catch (e) {
            showCardError(card, e.message || String(e));
        } finally {
            // A successful move re-renders the tab, so this card is usually gone already.
            if (card && card.isConnected) {
                card.classList.remove('is-busy');
                card.querySelectorAll('button, input').forEach(el => { el.disabled = false; });
            }
        }
    }

    function showCardError(card, message) {
        if (!card) { say(message, true); return; }
        card.querySelector('.adm-error')?.remove();
        card.insertAdjacentHTML('beforeend', `<p class="adm-error" role="alert">${esc(message)}</p>`);
    }

    // What's waiting in a queue, in the menu: a number, or "!" when the
    // decklist report is older than some lists.
    function setModeCount(mode, value, title) {
        document.querySelectorAll(`[data-count="${mode}"]`).forEach(el => {
            el.textContent = value ? String(value) : '';
            el.hidden = !value;
            if (title) el.title = title; else el.removeAttribute('title');
        });
        showChip(); // a number makes its chip wider
    }

    function setTabCounts(group, counts) {
        TABS.forEach((tab, i) => { $(`count-${group}-${tab}`).textContent = counts[i] || ''; });
    }

    window.switchTab = function (group, tab) {
        TABS.forEach(t => { $(`tab-${group}-${t}`).hidden = t !== tab; });
        document.querySelectorAll(`[data-group="${group}"]`).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tab === tab)));
    };

    // The open queue is in the address (Admin.html#decks), so a reload, a shared
    // link and the back button land on the same one.
    function openAddress() {
        const asked = location.hash.slice(1), mode = MODES[asked] ? asked : 'combos';
        const isOther = document.body.dataset.mode !== mode;
        document.body.dataset.mode = mode;
        Object.keys(MODES).forEach(m => { $(`mode-${m}`).hidden = m !== mode; });
        document.querySelectorAll('[data-mode]').forEach(a => {
            if (a === document.body) return;
            if (a.dataset.mode === mode) a.setAttribute('aria-current', 'page');
            else a.removeAttribute('aria-current');
        });
        showChip();
        if (isOther) window.scrollTo(0, 0);
        fitPage();

        if (mode === 'audit' && !auditReport.requested) loadAuditReport();
        if (mode === 'decks' && !deckReport.requested) loadDeckReport();
        if (mode === 'searchers' && !searcherState.requested) loadSearchers();
        if (mode === 'counters' && !counterState.requested) loadCounters();
    }

    // On phones: the open queue in the middle of the row
    function showChip() {
        const chip = $('adm-queues').querySelector('[aria-current]');
        if (chip) chip.parentElement.scrollLeft = chip.offsetLeft - (chip.parentElement.clientWidth - chip.offsetWidth) / 2;
    }

    // The Combo audit takes the whole window and makes the menu small, as long
    // as it has something to show on the board. Elsewhere the menu is as the
    // moderator left it.
    const MENU_KEY = 'archetype_admin_sidebar_collapsed';
    function fitPage() {
        const isWide = document.body.dataset.mode === 'audit' && !!auditReport.data?.items?.length;
        let isSmall = isWide;
        try { isSmall = isSmall || localStorage.getItem(MENU_KEY) === '1'; } catch { /* no storage */ }
        document.body.dataset.wide = String(isWide);
        setMenu(isSmall);
    }

    function setMenu(isSmall) {
        document.body.dataset.menu = isSmall ? 'small' : '';
        $('adm-fold').setAttribute('aria-pressed', String(isSmall));
        $('adm-fold').title = isSmall ? 'Show the words again' : 'Show icons only';
        // The board places its cards by hand
        requestAnimationFrame(() => {
            auditReport.simulatorInstance?.repositionCards();
            window.dispatchEvent(new Event('resize'));
        });
    }

    function toggleMenu() {
        const isSmall = document.body.dataset.menu !== 'small';
        try { localStorage.setItem(MENU_KEY, isSmall ? '1' : '0'); } catch { /* no storage */ }
        setMenu(isSmall);
    }

    // ------------------------------------------------------------------
    // The card of something a person sent in
    // ------------------------------------------------------------------
    function actionRow(group, id, tab, notes, extra = '') {
        const button = (action, label, more = '') => `<button type="button" class="ac-button ${more}" onclick="${action}('${group}', '${id}')">${label}</button>`;
        if (tab === 'pending') {
            return `
                <div class="adm-decide">
                    <input class="ac-input" type="text" id="notes-${group}-${id}" value="${esc(notes)}" placeholder="Note they see if you reject it (optional)" aria-label="Note they see if you reject it">
                    ${button('adminApprove', 'Approve', 'is-primary')}
                    ${button('adminReject', 'Reject')}
                </div>`;
        }
        return `<div class="ac-buttons">${tab === 'approved'
            ? button('adminUnapprove', 'Move back to pending')
            : button('adminApprove', 'Approve anyway')}${extra}</div>`;
    }

    function sentInCard({ group, id, tab, row, pictures, title, about, side = '', body = '', extra = '' }) {
        return `
            <article class="ac-panel adm-item" id="card-${group}-${id}">
                <div class="adm-item-head">
                    ${pictures}
                    <div class="adm-item-text">
                        <h2>${title}</h2>
                        <p class="ac-soft">${about}</p>
                        <p class="ac-faint">From ${esc(row.profiles?.displayname || 'someone without a name')}, ${shortDate(row.createdon) || 'date unknown'}</p>
                    </div>
                    ${side}
                </div>
                ${body}
                ${row.modnotes && tab !== 'pending' ? `<div><p class="ac-faint">The moderator’s note</p><p class="adm-quote">“${esc(row.modnotes)}”</p></div>` : ''}
                ${actionRow(group, id, tab, row.modnotes || '', extra)}
            </article>`;
    }

    const pairOf = link => [link?.a1?.archetypename || '', link?.a2?.archetypename || ''];
    const pairPictures = names => `<span class="adm-pair">${names.map(n => emblem(n, 40)).join('')}</span>`;
    const pairTitle = names => names.map(n => esc(n || 'Unknown deck')).join(' with ');

    // ------------------------------------------------------------------
    // Combos
    // ------------------------------------------------------------------
    // Runs one step of a card's button: `label` while it works, its own text after an error
    async function withButton(btn, label, prefix, work) {
        const text = btn.innerHTML;
        btn.disabled = true;
        btn.textContent = label;
        btn.closest('.adm-item')?.querySelector('.adm-error')?.remove();
        try {
            await work();
        } catch (e) {
            btn.disabled = false;
            btn.innerHTML = text;
            showCardError(btn.closest('.adm-item'), `${prefix}: ${e.message}`);
        }
    }

    window.openReplayInAnalyzer = (gcsjsonpath, btn) => withButton(btn, 'Opening…', 'The replay didn’t load', async () => {
        const res = await fetch(GCS_BASE + gcsjsonpath);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        sessionStorage.setItem('replayPreload', JSON.stringify(await res.json()));
        window.location.href = ANALYZER_URL;
    });

    window.generateComboSteps = (comboid, rawpath, btn) => withButton(btn, 'Making the steps…', 'The steps weren’t made', async () => {
        const token = await window.Auth.getToken();
        if (!token) throw new Error('you’re signed out');
        const res = await fetch(`${BACKEND_URL}/generate-combo-json`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`,
            },
            body: JSON.stringify({ rawpath, comboid }),
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `HTTP ${res.status}`);
        }
        btn.outerHTML = STEPS_READY;
        // Keep it on the next re-render
        const cached = groups.combos?.cache.approved.find(c => String(c.comboid) === String(comboid));
        if (cached) cached.gcscombojsonpath = 'set';
    });

    const STEPS_READY = `<span class="ac-link is-live" style="cursor:default">${icon('check', 'is-small')}Steps ready</span>`;

    // "Ann against Bo. Bo won in 3 turns (OTK)." Player 0 went first, so who won
    // is said by name: it doesn't say whether the sender won.
    function replayLine(m) {
        const names = Array.isArray(m.playerNames) ? m.playerNames.filter(Boolean) : [];
        const w = m.winner, winner = w && (w.name || names[w.player]);
        return [
            names.length === 2 ? `${esc(names[0])} against ${esc(names[1])}.` : '',
            winner ? `${esc(winner)} won${w.turnsToWin ? ` in ${plural(w.turnsToWin, 'turn')}` : ''}${w.isOTK ? ' (OTK)' : ''}.` : '',
            Array.isArray(m.tags) && m.tags.length ? `<span class="ac-faint">${[...new Set(m.tags)].map(esc).join(', ')}</span>` : '',
        ].filter(Boolean).join(' ');
    }

    function renderComboCard(combo, tab) {
        const replay = combo.replays || {};
        const deck = combo.archetypes?.archetypename || '';
        const line = replayLine(replay.metadata || {});
        const extra = tab !== 'approved' ? '' : combo.gcscombojsonpath ? STEPS_READY : replay.gcsrawpath
            ? `<button type="button" class="ac-button" id="gen-btn-${combo.comboid}" data-comboid="${esc(combo.comboid)}" data-rawpath="${esc(replay.gcsrawpath)}" onclick="generateComboSteps(this.dataset.comboid, this.dataset.rawpath, this)">Generate combo steps</button>` : '';
        return sentInCard({
            group: 'combos', id: combo.comboid, tab, row: combo, extra,
            pictures: emblem(deck, 40), title: esc(combo.title),
            about: `Combo guide for ${deck ? esc(deck) : `archetype #${esc(combo.archetypeid)}`}`,
            side: replay.gcsjsonpath ? `<button type="button" class="ac-button" data-path="${esc(replay.gcsjsonpath)}" onclick="openReplayInAnalyzer(this.dataset.path, this)">${icon('play')}Open the replay</button>` : '',
            body: (combo.description ? `<p class="adm-quote">${esc(combo.description)}</p>` : '') + (line ? `<p class="ac-soft">${line}</p>` : ''),
        });
    }

    async function fetchCombos(c) {
        const { data, error } = await c
            .from('combos')
            .select(`
                comboid, title, description, status, modnotes, archetypeid, createdon, gcscombojsonpath,
                profiles!combos_userid_fkey ( displayname ),
                archetypes!combos_archetypeid_fkey ( archetypename ),
                replays!combos_replayid_fkey ( gcsjsonpath, gcsrawpath, metadata )
            `)
            .in('status', ['pending', 'approved', 'rejected'])
            .order('createdon', { ascending: false });
        if (error) throw error;
        return data || [];
    }

    // ------------------------------------------------------------------
    // Synergy Links (archetypelinks)
    // ------------------------------------------------------------------
    function renderLinkCard(link, tab) {
        const names = pairOf(link);
        return sentInCard({ group: 'links', id: link.linkid, tab, row: link, pictures: pairPictures(names), title: pairTitle(names), about: 'A pair of decks that work together' });
    }

    async function fetchLinks(c) {
        const { data, error } = await c
            .from('archetypelinks')
            .select(`
                linkid, archetypeid1, archetypeid2, status, modnotes, createdon,
                a1:archetypes!archetypelinks_archetypeid1_fkey ( archetypename ),
                a2:archetypes!archetypelinks_archetypeid2_fkey ( archetypename ),
                profiles!archetypelinks_submittedby_fkey ( displayname )
            `)
            .in('status', ['pending', 'approved', 'rejected'])
            .order('createdon', { ascending: false });
        if (error) throw error;
        return data || [];
    }

    // ------------------------------------------------------------------
    // Synergy Reasons ("why it works" explanations, archetypelinkreasons)
    // ------------------------------------------------------------------
    function renderReasonCard(reason, tab) {
        const names = pairOf(reason.archetypelinks);
        return sentInCard({
            group: 'reasons', id: reason.reasonid, tab, row: reason,
            pictures: pairPictures(names), title: reason.archetypelinks ? pairTitle(names) : `Pair #${esc(reason.linkid)}`, about: 'Why these two work together',
            body: `<p class="adm-quote">${esc(reason.body)}</p>`,
        });
    }

    async function fetchReasons(c) {
        const { data, error } = await c
            .from('archetypelinkreasons')
            .select(`
                reasonid, linkid, body, status, modnotes, createdon,
                profiles!archetypelinkreasons_userid_fkey ( displayname ),
                archetypelinks!archetypelinkreasons_linkid_fkey (
                    a1:archetypes!archetypelinks_archetypeid1_fkey ( archetypename ),
                    a2:archetypes!archetypelinks_archetypeid2_fkey ( archetypename )
                )
            `)
            .in('status', ['pending', 'approved', 'rejected'])
            .order('createdon', { ascending: false });
        if (error) throw error;
        return data || [];
    }

    // ------------------------------------------------------------------
    // Section Rewrites (pagesections — full replacements that go LIVE on
    // approval via the approve_pagesection() RPC, unlike every other group
    // here which just flips a status column).
    // ------------------------------------------------------------------
    // Renders a submission's body through the SAME functions the live page
    // uses (_pcsRenderBody/_pcsSectionStyle, from page-sections.js) instead of
    // showing raw markdown-lite source — a moderator should see what they're
    // approving, not have to mentally parse `[color=red]**bold**[/color]`.
    // Stashes any cardMap onto `s._cardMaps` as a side effect: combo-walkthrough
    // renders need window.CardLoader.loadCards(cardMap) called AFTER this HTML
    // is actually in the live DOM (it looks containers up by the ids THIS call
    // generated), so sectionsAfterRenderTab reads it back post-insert. Recomputing
    // the render there instead (simpler-looking) would generate fresh ids that
    // no longer match what's in the DOM — _pcsRenderStepsHtml's step-image ids
    // aren't deterministic between calls.
    function renderSectionBodyHtml(s, body) {
        if (typeof window._pcsRenderBody !== 'function') {
            return `<p style="white-space:pre-wrap;">${esc(body)}</p>`;
        }
        const style = window._pcsSectionStyle ? window._pcsSectionStyle(s.sectionkey) : {};
        const rendered = window._pcsRenderBody(body, style);
        if (rendered.cardMap && Object.keys(rendered.cardMap).length) {
            (s._cardMaps || (s._cardMaps = [])).push(rendered.cardMap);
        }
        return rendered.html;
    }

    function renderSectionCard(s, tab) {
        const deck = s.archetypes?.archetypename || '';
        // "-alt-" in the key is the "+ Add a combo" convention (see
        // _pcsSetupComboFamily/_pcsBuildNewComboForm in page-sections.js) —
        // approving one adds a new tab, it never replaces existing content,
        // so the messaging here needs to say something different from a
        // normal edit, and there's no "currently live" counterpart to compare
        // against (there's nothing at this key yet).
        const isNewCombo = s.sectionkey.includes('-alt-');

        s._cardMaps = []; // reset each render pass — see renderSectionBodyHtml

        // Approved rows ARE the live version, nothing to compare against — one
        // rendered panel. Pending/rejected get the live text next to the
        // suggested one, since seeing the delta is the whole point of reviewing.
        let preview;
        if (tab === 'approved') {
            preview = `<div class="adm-preview">${renderSectionBodyHtml(s, s.body)}</div>`;
        } else {
            const suggested = renderSectionBodyHtml(s, s.body);
            const live = isNewCombo ? '<p class="adm-nothing">Nothing yet: this adds a new combo tab.</p>'
                : s.liveVersion ? renderSectionBodyHtml(s, s.liveVersion.body)
                    : '<p class="adm-nothing">The page’s original text. Nobody’s edit is live here yet.</p>';
            preview = `
                <div class="adm-compare">
                    <div><h3>On the page now</h3><div class="adm-preview">${live}</div></div>
                    <div><h3>Suggested</h3><div class="adm-preview">${suggested}</div></div>
                </div>`;
        }

        const url = deckUrl(deck);
        return sentInCard({
            group: 'sections', id: s.sectionid, tab, row: s, pictures: emblem(deck, 40), title: esc(sectionTitle(s)),
            about: `${isNewCombo ? 'New combo' : 'Section'} on the ${deck ? esc(deck) : `archetype #${esc(s.archetypeid)}`} page <span class="ac-faint">(${esc(s.sectionkey)})</span>`
                + (tab === 'approved' ? `<br><span class="is-live">${isNewCombo ? 'Live, in its own tab.' : 'Live, in place of the page’s original text.'}</span>` : ''),
            side: url ? `<a class="ac-button" href="${esc(url)}" target="_blank" rel="noopener">Open the page</a>` : '',
            body: preview,
        });
    }

    // Loads real card art into whatever combo-step containers renderSectionCard
    // just inserted (must run AFTER container.innerHTML is set — see
    // createModerationTabGroup's renderTab). Reads back the cardMaps stashed
    // during that exact render pass rather than recomputing them, so the ids
    // match what's actually in the DOM.
    function sectionsAfterRenderTab(tab, rows) {
        if (typeof window._pcsLoadCardImages !== 'function') return;
        rows.forEach(r => (r._cardMaps || []).forEach(cardMap => window._pcsLoadCardImages(cardMap)));
    }

    async function fetchSections(c) {
        const { data, error } = await c
            .from('pagesections')
            .select(`
                sectionid, archetypeid, sectionkey, title, body, status, modnotes, createdon,
                profiles!pagesections_userid_fkey ( displayname ),
                archetypes!pagesections_archetypeid_fkey ( archetypename )
            `)
            .in('status', ['pending', 'approved', 'rejected'])
            .order('createdon', { ascending: false });
        if (error) throw error;
        const rows = data || [];

        // Batch-fetch the currently-live counterpart for every row that needs
        // a comparison (everything except already-approved rows — those ARE
        // live — and new-combo-tab additions, which have no counterpart by
        // definition). The unique index on (archetypeid, sectionkey, approved)
        // in scripts/sql/009_page_sections.sql guarantees at most one approved
        // row per pair, same invariant _pcsRenderHistory relies on
        // (page-sections.js). archetypeid/sectionkey are matched independently
        // here (Supabase has no simple "IN pairs" filter) and paired up
        // client-side — a small over-fetch, harmless at moderation-queue volume.
        const needsLive = rows.filter(r => r.status !== 'approved' && !r.sectionkey.includes('-alt-'));
        if (needsLive.length) {
            const archetypeIds = [...new Set(needsLive.map(r => r.archetypeid))];
            const sectionKeys = [...new Set(needsLive.map(r => r.sectionkey))];
            const { data: liveRows, error: liveError } = await c
                .from('pagesections')
                .select('archetypeid, sectionkey, body, createdon')
                .eq('status', 'approved')
                .in('archetypeid', archetypeIds)
                .in('sectionkey', sectionKeys);
            if (!liveError && liveRows) {
                const liveByKey = new Map(liveRows.map(r => [`${r.archetypeid}::${r.sectionkey}`, r]));
                needsLive.forEach(r => { r.liveVersion = liveByKey.get(`${r.archetypeid}::${r.sectionkey}`) || null; });
            }
        }
        return rows;
    }

    // ------------------------------------------------------------------
    // Test Decks: a read-only view of assets/data/decklists/report.json,
    // which scripts/check-decklists.js writes (the weekly workflow runs it
    // after each banlist update). No Supabase involved; loaded the first
    // time the mode is opened.
    // ------------------------------------------------------------------
    const DECK_REPORT_URL = '../assets/data/decklists/report.json';
    const DECK_INDEX_URL = '../assets/data/decklists/index.json';
    const DECK_STATES = {
        fix:    { label: 'Needs fixing', pill: 'is-bad',  order: 0 },
        review: { label: 'Needs review', pill: 'is-warn', order: 1 },
        ok:     { label: 'OK',           pill: '',        order: 2 },
    };
    const DECK_ROWS = 50;
    const deckReport = { requested: false, data: null, missing: [], updated: null, filter: 'all', query: '', shown: DECK_ROWS };

    const deckState = d => ((d.errors || []).length ? 'fix' : (d.review || []).length ? 'review' : 'ok');

    async function loadDeckReport() {
        deckReport.requested = true;
        const body = $('decks-body');
        body.innerHTML = loading;
        try {
            const [res, indexRes] = await Promise.all([
                fetch(DECK_REPORT_URL, { cache: 'no-cache' }),
                fetch(DECK_INDEX_URL, { cache: 'no-cache' }),
            ]);
            if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
            deckReport.data = await res.json();
            deckReport.updated = res.headers.get('last-modified');
            // Lists in index.json that the report doesn't cover yet: the report
            // is older than those files, so the checker needs another run.
            if (indexRes.ok) {
                const index = await indexRes.json();
                const inReport = new Set(Object.values(deckReport.data.decks || {}).map(d => d.file));
                deckReport.missing = [...new Set(Object.values(index))].filter(f => !inReport.has(f)).sort();
            }
            renderDeckReport();
            const attention = Object.values(deckReport.data.decks || {}).filter(d => deckState(d) !== 'ok').length
                + (deckReport.data.packages || []).length;
            if (attention) setModeCount('decks', attention, `${plural(attention, 'finding')} to look at`);
            else if (deckReport.missing.length) setModeCount('decks', '!', 'The report is older than some test decks');
            else setModeCount('decks', 0);
        } catch (error) {
            deckReport.requested = false;
            body.innerHTML = `<p class="ac-none ac-error">report.json didn’t load (${esc(error.message)}).</p>`;
        }
    }

    // Re-reads report.json, e.g. after running the checker locally.
    window.reloadDeckReport = () => loadDeckReport();

    window.filterDeckReport = function (filter) {
        deckReport.filter = filter;
        deckReport.shown = DECK_ROWS;
        document.querySelectorAll('[data-deck-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.deckFilter === filter)));
        renderDeckList();
    };

    window.searchDeckReport = function (value) {
        deckReport.query = value.trim().toLowerCase();
        deckReport.shown = DECK_ROWS;
        renderDeckList();
    };

    window.showMoreDecks = function () {
        deckReport.shown += DECK_ROWS;
        renderDeckList();
    };

    function renderDeckReport() {
        const { data, missing, updated } = deckReport;
        const decks = Object.entries(data.decks || {});
        const counts = { all: decks.length, fix: 0, review: 0, ok: 0 };
        decks.forEach(([, d]) => { counts[deckState(d)]++; });
        const drafts = decks.filter(([, d]) => d.status === 'draft').length;

        const chip = (key, label) => `<button type="button" data-deck-filter="${key}" aria-pressed="${deckReport.filter === key}" onclick="filterDeckReport('${key}')">${label}<span class="ac-chip-count">${counts[key]}</span></button>`;

        const facts = `${plural(decks.length, 'list')}, ${drafts} of them still a draft. Checked against the banlist of ${esc(formatBanlistDate(data.banlist || 'an unknown date'))}${updated ? ` on ${shortDate(updated)}` : ''}.`;

        const missingNote = missing.length ? `
            <div class="adm-notice is-warn">
                <p><strong>${missing.length === 1 ? 'One test deck isn’t' : `${missing.length} test decks aren’t`} in this report yet</strong>, so the report is older than ${missing.length === 1 ? 'it is' : 'they are'}. Run <code>node scripts/check-decklists.js --report assets/data/decklists/report.json</code>, or start the weekly workflow from the Actions tab.</p>
                <details><summary>Show the ${missing.length === 1 ? 'file' : 'files'}</summary>${missing.map(esc).join(', ')}</details>
            </div>` : '';

        const packages = data.packages || [];
        const packageNote = packages.length ? `
            <div class="adm-notice is-bad">
                <p><strong>packages.json</strong>, the generic staples that every list shares:</p>
                <ul>${packages.map(m => `<li>${esc(m)}</li>`).join('')}</ul>
            </div>` : '';

        // What the weekly scripts/build-extra-packages.js run moved in or out of
        // the "auto" Extra Deck packages.
        const generated = data.generated || {};
        const changed = Object.entries(generated.changes || {});
        const generatedNote = changed.length ? `
            <div class="adm-notice">
                <p>The run of ${esc(shortDate(generated.updated) || 'an unknown date')} changed ${plural(changed.length, 'Extra Deck package')} (packages.generated.json, in order of views this week). Pin or exclude cards in the <code>generated</code> section of packages.json.</p>
                <details><summary>Show the changes</summary><ul>${changed.map(([label, c]) => `<li><strong>${esc(label)}:</strong> ${[
                    c.added?.length ? `in ${c.added.map(esc).join(', ')}` : '',
                    c.removed?.length ? `out ${c.removed.map(esc).join(', ')}` : '',
                ].filter(Boolean).join('; ')}</li>`).join('')}</ul></details>
            </div>` : '';

        $('decks-body').innerHTML = `
            <div class="ac-head" style="justify-content:flex-start; margin-top:8px"><p class="ac-soft">${facts}</p><button type="button" class="ac-link" onclick="reloadDeckReport()" title="Read report.json again">Reload</button></div>
            ${missingNote}${packageNote}${generatedNote}
            <div class="adm-tools">
                <label class="ac-search"><span class="ac-sr">Search by deck or message</span>${icon('search')}<input type="search" class="ac-input" placeholder="Search by deck or message" autocomplete="off" value="${esc(deckReport.query)}" oninput="searchDeckReport(this.value)"></label>
                <div class="ac-segment" role="group" aria-label="State">${chip('all', 'All')}${chip('fix', 'To fix')}${chip('review', 'To review')}${chip('ok', 'OK')}</div>
            </div>
            <div id="decks-list"></div>`;
        renderDeckList();
    }

    function renderDeckList() {
        const list = $('decks-list');
        if (!list) return;
        const { filter, query, shown } = deckReport;
        const rows = Object.entries(deckReport.data.decks || {})
            .map(([name, d]) => ({ name, d, state: deckState(d) }))
            .filter(r => filter === 'all' || r.state === filter)
            .filter(r => !query || [r.name, r.d.file, ...(r.d.errors || []), ...(r.d.review || []), ...(r.d.warnings || [])]
                .some(s => String(s).toLowerCase().includes(query)))
            .sort((a, b) => DECK_STATES[a.state].order - DECK_STATES[b.state].order || a.name.localeCompare(b.name));

        list.innerHTML = rows.length
            ? `<ul class="adm-decks">${rows.slice(0, shown).map(renderDeckRow).join('')}</ul>${moreButton(rows.length - shown, DECK_ROWS, 'showMoreDecks()')}`
            : `<div class="adm-decks">${nothing(query ? 'No list matches that search.' : 'No lists here.')}</div>`;
    }

    function renderDeckRow({ name, d, state }) {
        const page = deckUrl(name), { label, pill } = DECK_STATES[state];
        const messages = [
            ...(d.errors || []).map(m => ['is-wrong', m]),
            ...(d.review || []).map(m => ['is-waiting', m]),
            ...(d.warnings || []).map(m => ['', m]),
        ];
        return `
            <li class="adm-deck">
                ${emblem(name, 36)}
                <div class="adm-deck-name">
                    ${page ? `<a href="${esc(page)}#test-deck" target="_blank" rel="noopener" title="Open the test deck">${esc(name)}</a>` : `<strong>${esc(name)}</strong>`}
                    <span>${esc(d.file)}, ${d.main ?? '?'} + ${d.extra ?? '?'} cards, ${d.status === 'reviewed' ? 'reviewed' : 'draft, last reviewed'} ${shortDate(d.reviewed) || 'an unknown date'}</span>
                </div>
                <span class="adm-pill ${pill}">${label}</span>
                ${messages.length ? `<ul class="adm-messages">${messages.map(([cls, m]) => `<li${cls ? ` class="${cls}"` : ''}>${esc(m)}</li>`).join('')}</ul>` : ''}
            </li>`;
    }

    // ------------------------------------------------------------------
    // Combo audit: assets/data/combos/engine-audit-report.json, what the
    // ocgcore engine refused, with the duel on a board (DuelSimulator), the
    // step it stopped at, the engine's log, and a verdict and notes that are
    // kept in this browser's localStorage.
    // ------------------------------------------------------------------
    const AUDIT_REPORT_URL = '../assets/data/combos/engine-audit-report.json';
    const AUDIT_TRIAGE_STORAGE_KEY = 'archetype_nexus_combo_audit_triage';
    const AUDIT_ROWS = 30;

    const auditReport = {
        requested: false,
        data: null,
        triage: {}, // itemId -> { status, notes, updatedAt }
        triageFilter: 'all', // 'all' or a key of AUDIT_TRIAGE
        source: 'all', // 'all', 'curated', 'html', 'drafts' (v2 replay drafts, not live yet)
        verdict: 'all', // 'all' or a key of AUDIT_VERDICTS (engine verdicts on HTML items)
        query: '',
        shownCount: AUDIT_ROWS,
        activeItemId: null,
        activeSimStep: 1,
        logMode: 'follow', // 'follow' or 'all'
        isFocused: false, // the list is hidden to give the board its room
        simulatorInstance: null,
    };

    // The moderator's verdict on a flagged combo, and its key on the keyboard
    const AUDIT_TRIAGE = {
        untriaged: { label: 'Untriaged' },
        illegal: { label: 'Truly illegal', key: '1', pill: 'is-bad', done: 'Marked as truly illegal.' },
        false_positive: { label: 'False positive', key: '2', pill: 'is-warn', done: 'Marked as a false positive.' },
        resolved: { label: 'Resolved', key: '3', pill: 'is-good', done: 'Marked as resolved.' },
    };
    const AUDIT_SOURCES = { curated: 'Curated JSON', html: 'HTML guides', drafts: 'Replay drafts' };

    // Engine verdict for HTML walkthrough items (curated JSON items have none)
    const AUDIT_VERDICTS = {
        LIKELY_ILLEGAL: { label: 'Likely illegal', pill: 'is-bad', header: 'Likely an illegal play', hint: 'The card was in place and the engine refused the action' },
        NEEDS_REVIEW: { label: 'Needs review', pill: 'is-warn', header: 'Needs a look', hint: 'A card the step uses never reached the hand or field: a skipped step, or the harness picked differently' },
        UNVERIFIABLE: { label: 'Not verifiable', pill: '', header: 'Could not be checked', hint: 'Stopped after a step the engine could not simulate from the prose' },
    };
    // Only HTML walkthrough items carry an engine verdict
    const auditVerdictsApply = source => source === 'all' || source === 'html';

    // How a v2 replay combo was checked (the report's `replay.recorded`)
    const AUDIT_RECORDED = {
        exact: { label: 'Recorded duel', pill: 'is-good', hint: "Replayed exactly from the export's own duel: its seed, decks and every recorded answer" },
        diverged: { label: 'Step check', pill: 'is-warn', hint: "Today's card scripts refused one of the recorded answers, so the line was checked step by step instead" },
        'old-seed': { label: 'Step check', pill: '', hint: "An EDOPro replay from before 2021 (one-part seed): today's ocgcore can't replay its recorded duel, so the line was checked step by step" },
        none: { label: 'Step check', pill: '', hint: 'Exported before the converter recorded the duel, so the line was checked step by step' },
    };

    const pill = (label, cls = '', title = '') => `<span class="adm-pill ${cls}"${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</span>`;
    const auditItems = () => auditReport.data?.items || [];
    const triageOf = id => (AUDIT_TRIAGE[auditReport.triage[id]?.status] ? auditReport.triage[id].status : 'untriaged');

    function auditRecordedPill(recorded, extraTitle = '') {
        const r = AUDIT_RECORDED[recorded] || AUDIT_RECORDED.none;
        return pill(r.label, r.pill, extraTitle ? `${r.hint}. ${extraTitle}` : r.hint);
    }

    const auditLegacyPill = item => (item.legacy?.length
        ? pill('Legacy', 'is-bad', `Legacy line, kept as archive. Forbidden in the TCG: ${item.legacy.join(', ')}`) : '');

    function loadSavedTriage() {
        try {
            return JSON.parse(localStorage.getItem(AUDIT_TRIAGE_STORAGE_KEY)) || {};
        } catch {
            return {};
        }
    }

    function saveTriageRecord(itemId, status, notes = '') {
        if (status === 'untriaged' && !notes) {
            delete auditReport.triage[itemId];
        } else {
            auditReport.triage[itemId] = {
                status: status || 'untriaged',
                notes,
                updatedAt: new Date().toISOString()
            };
        }
        try {
            localStorage.setItem(AUDIT_TRIAGE_STORAGE_KEY, JSON.stringify(auditReport.triage));
        } catch (e) {
            console.error('Failed to save audit triage to localStorage', e);
        }
        updateAuditCounters();
        renderAuditTools();
        renderAuditList();
        renderAuditInspector();
    }

    function auditCounts() {
        const counts = { all: auditItems().length };
        const add = key => { counts[key] = (counts[key] || 0) + 1; };
        auditItems().forEach(it => { add(triageOf(it.id)); add(it.source); if (it.verdict) add(it.verdict); });
        return counts;
    }

    function updateAuditCounters() {
        const { all, untriaged = 0 } = auditCounts();
        setModeCount('audit', untriaged || all, `${plural(all, 'flagged combo')}, ${untriaged} untriaged`);
    }

    async function loadAuditReport() {
        auditReport.requested = true;
        const body = $('audit-body');
        try {
            auditReport.triage = loadSavedTriage();
            const res = await fetch(AUDIT_REPORT_URL);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            auditReport.data = await res.json();
            updateAuditCounters();
            fitPage();
            renderAuditShell();
            setupAuditKeyboardShortcuts();
        } catch (error) {
            console.error('Failed to load audit report', error);
            body.innerHTML = `<p class="ac-none ac-error">engine-audit-report.json didn’t load (${esc(error.message)}). Run <code>node scripts/build-engine-audit-report.mjs</code> to make it again.</p>`;
        }
    }

    function getFilteredAuditItems() {
        const { triageFilter, source, verdict } = auditReport;
        const q = auditReport.query.toLowerCase();
        return auditItems().filter(it => (source === 'all' || it.source === source)
            // Curated JSON and draft items have no verdict
            && (verdict === 'all' || (auditVerdictsApply(source) && it.verdict === verdict))
            && (triageFilter === 'all' || triageOf(it.id) === triageFilter)
            && (!q || [it.archetype, it.comboTitle, it.engineError, it.writtenText].some(s => (s || '').toLowerCase().includes(q))));
    }

    const getActiveAuditItem = () => auditItems().find(it => it.id === auditReport.activeItemId) || null;

    // What the engine would have allowed, as [kind, text]
    function offeredActions(offered) {
        if (!offered) return [];
        const card = item => (typeof item === 'string' ? item
            : `${item?.name || (item?.code ? `Card ${item.code}` : 'Card')}${item?.code ? ` (${item.code})` : ''}`);
        const effect = item => card(item) + (item?.desc ? `: ${item.desc}` : '');
        return [
            ['Normal Summon', 'summons', card], ['Special Summon', 'specialSummons', card], ['Activate', 'activates', effect],
            ['Trigger', 'triggers', effect], ['Chain', 'chains', effect], ['Set', 'spellSets', card], ['Set', 'monsterSets', card],
            ['Change position', 'repos', card],
        ].flatMap(([kind, key, text]) => (offered[key] || []).map(item => [kind, text(item)]));
    }

    function parseEngineLogByStep(logArray, totalSteps, failedStepNum, engineError) {
        const stepMap = {};
        for (let s = 1; s <= totalSteps; s++) stepMap[s] = [];

        let currentStep = 1;
        (logArray || []).forEach(entry => {
            const match = entry.match(/^Step\s+(\d+):/i);
            if (match) currentStep = parseInt(match[1], 10);
            (stepMap[currentStep] ||= []).push({ raw: entry, isRefused: false });
        });
        // The engine's refusal belongs to the step it stopped at
        if (failedStepNum && engineError && stepMap[failedStepNum]) {
            stepMap[failedStepNum].push({ raw: `Refused: ${engineError}`, isRefused: true });
        }
        return stepMap;
    }

    // Totals of the last engine run per source, the v2 replay drafts with how each was
    // checked, and the lines that are kept although they use Forbidden cards
    function renderAuditOverview() {
        const o = auditReport.data?.overview;
        if (!o) return '';
        const total = (title, value, sub) => `<div><h2>${title}</h2><b>${value}</b><p>${sub}</p></div>`;
        const legalOf = stats => (stats ? `${stats.legal} <span>of ${stats.tested} legal</span>` : '<span>not checked</span>');
        const { curated: c, html: h, drafts: d, legacy: l } = o;
        const totals = [
            total('Curated JSON, live', legalOf(c), c ? `${c.tested - c.legal} flagged${c.v2?.tested ? `, ${c.v2.legal} of ${c.v2.tested} v2 replays legal` : ''}` : '<code>verify-combo-jsons.mjs --all</code>'),
            total('HTML guides, live', legalOf(h), h ? `${h.likelyIllegal + h.needsReview} flagged, ${h.partial} partly checked, ${h.unverifiable} not verifiable` : '<code>verify-html-combos-engine.mjs --all</code>'),
            total('v2 replay drafts', legalOf(d), d ? `${d.recorded} replayed exactly from the recorded duel` : '<code>verify-combo-jsons.mjs --dir=assets/data/combos/v2-drafts --all --v2-only</code>'),
            l ? total('Legacy lines, live', `${l.count} <span>of ${l.lines} curated</span>`, `Use Forbidden cards${l.banlistDate ? ` (TCG list of ${esc(formatBanlistDate(l.banlistDate))})` : ''}, kept as an archive`) : '',
        ].join('');

        const table = (summary, heads, rows) => `
            <details class="ac-details"><summary>${summary}</summary>
                <div class="adm-scroll"><table><thead><tr>${heads.map(t => `<th scope="col">${t}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>
            </details>`;
        const inspect = (id, label) => `<a href="#audit" onclick="openAuditItem('${id}'); return false;">${label}</a>`;
        const lineName = r => `${esc(r.title)} <span class="ac-faint">(${esc(r.comboKey)})</span>`;

        const drafts = d?.results?.length ? table(`All ${d.tested} v2 replay drafts, and how each was checked`, ['Draft', 'Page', 'Result', 'Checked by', 'Steps', ''], d.results.map(r => `
            <tr>
                <td>${lineName(r)}</td>
                <td>${esc(r.slug)}</td>
                <td class="is-short">${r.legal ? 'Legal' : `<span class="is-wrong" title="${esc(r.error || '')}">Refused</span>`}</td>
                <td>${auditRecordedPill(r.recorded, r.recordedFailure || '')}</td>
                <td class="is-short">${r.legal ? r.totalSteps : `${r.stepsCompleted} of ${r.totalSteps}`}</td>
                <td class="is-short"><a href="../dev/v2-draft-preview.html?arch=${encodeURIComponent(r.slug)}&combo=${encodeURIComponent(r.comboKey)}" target="_blank" rel="noopener" title="Open the draft next to the live combo">Preview</a>${r.id ? `, ${inspect(r.id, 'inspect')}` : ''}</td>
            </tr>`)) : '';
        const legacy = l?.results?.length ? table(`All ${l.count} legacy lines, and the Forbidden cards each one uses`, ['Line', 'Page', 'Forbidden cards', 'Engine'], l.results.map(r => {
            const url = deckUrl(r.archetype) || deckUrl(r.slug);
            return `
            <tr>
                <td>${lineName(r)}</td>
                <td>${url ? `<a href="${esc(url)}#combos" target="_blank" rel="noopener" title="Open the live guide">${esc(r.archetype)}</a>` : esc(r.archetype)}</td>
                <td>${esc(r.cards.join(', '))}</td>
                <td class="is-short">${r.legal === null ? '<span class="ac-faint">not checked</span>' : r.legal ? 'Legal' : inspect(r.id, 'Refused')}</td>
            </tr>`;
        })) : '';

        return `
            <div class="adm-totals">${totals}</div>
            <p class="ac-faint" style="margin-top:16px; max-width:80ch">${auditReport.data.timestamp ? `The results last changed on ${shortDate(auditReport.data.timestamp)}. ` : ''}Drafts come from <code>npm run import:replays</code> and aren’t live yet. Legacy lines have a “Legacy” mark in the combo selector.</p>
            <div class="adm-tables">${drafts}${legacy}</div>`;
    }

    // banlist.json writes dates as "18/05/2026"
    function formatBanlistDate(value) {
        const m = String(value).match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (!m) return String(value);
        return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1])).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    }

    // The v2 replay check behind an item: the recorded duel, the step check, and what it had to guess
    function renderAuditReplayBox(item) {
        const r = item.replay;
        if (!r) return '';
        const answers = r.responsesTotal ? ` (${r.responsesUsed ?? 0} of ${r.responsesTotal} recorded answers)` : '';
        const recorded = {
            exact: `Replayed exactly${answers}.`,
            diverged: `Diverged${answers}: ${r.recordedFailure || ''}`,
            'old-seed': `${AUDIT_RECORDED['old-seed'].hint}.`,
            none: `${AUDIT_RECORDED.none.hint}.`,
        }[r.recorded] || '';
        return `
            <section class="audit-part ac-soft">
                <h3>v2 replay check</h3>
                <p><strong>Recorded duel:</strong> ${esc(recorded)}</p>
                <p><strong>Step check:</strong> stopped at step ${item.failedStepNumber ?? '?'} of ${item.totalSteps}.</p>
                ${r.unknownCards?.length ? `<p><strong>Not in cards.cdb:</strong> ${esc(r.unknownCards.join(', '))}</p>` : ''}
                ${r.guesses?.length ? `<details><summary>${plural(r.guesses.length, 'answer')} the export didn’t record</summary><ul>${r.guesses.map(g => `<li>${esc(g)}</li>`).join('')}</ul></details>` : ''}
            </section>`;
    }

    window.openAuditItem = function (id) {
        const item = auditItems().find(it => it.id === id);
        if (!item) return;
        Object.assign(auditReport, { triageFilter: 'all', source: item.source, verdict: 'all', query: '', activeItemId: id, isFocused: false });
        // The list has to reach it
        auditReport.shownCount = Math.max(AUDIT_ROWS, getFilteredAuditItems().indexOf(item) + 1);
        renderAuditShell();
        $(`audit-card-${id}`)?.scrollIntoView({ block: 'nearest' });
        document.querySelector('.audit-layout')?.scrollIntoView();
    };

    function renderAuditShell() {
        const files = `
            <div class="ac-buttons">
                <button type="button" class="ac-link" onclick="exportAuditTriage()" title="Save your verdicts and notes as a JSON file">${icon('down')}Export triage</button>
                <button type="button" class="ac-link" style="margin-left:12px" onclick="document.getElementById('audit-triage-file-input').click()" title="Read a triage JSON file">${icon('up')}Import triage</button>
                <input type="file" id="audit-triage-file-input" hidden accept=".json" onchange="importAuditTriage(event)">
            </div>`;
        const isEmpty = !auditItems().length;
        $('audit-body').innerHTML = `
            ${renderAuditOverview()}
            <section class="ac-section">
                <div class="ac-head"><h2>Flagged combos</h2>${files}</div>
                ${isEmpty ? nothing('Nothing is flagged: the engine accepts every line it could check.') : `
                <div class="adm-tools" id="audit-tools" style="margin-top:8px"></div>
                <div class="audit-layout">
                    <div class="audit-list" id="audit-list"></div>
                    <div class="audit-board" id="audit-board-pane"></div>
                    <div class="audit-details" id="audit-details-pane"></div>
                </div>`}
            </section>`;
        if (isEmpty) return;
        renderAuditTools();
        renderAuditList();
        renderAuditInspector();
    }

    // The filters. The search field stays out of a redraw while someone types in it.
    function renderAuditTools() {
        const tools = $('audit-tools');
        if (!tools) return;
        const counts = auditCounts();
        const segment = (by, label, options) => `
            <div class="ac-segment" role="group" aria-label="${label}">${options.map(([value, text, title = '']) => `<button type="button" data-audit-filter="${by}" aria-pressed="${auditReport[by] === value}"${title ? ` title="${esc(title)}"` : ''} onclick="filterAudit('${by}', '${value}')">${text}${value === 'all' && by !== 'triageFilter' ? '' : `<span class="ac-chip-count">${counts[value] || 0}</span>`}</button>`).join('')}</div>`;
        const having = (map, of) => Object.entries(map).filter(([key]) => counts[key]).map(of);
        const sources = having(AUDIT_SOURCES, ([key, label]) => [key, label]);
        const verdicts = having(AUDIT_VERDICTS, ([key, v]) => [key, v.label, v.hint]);
        tools.innerHTML = `
            <label class="ac-search"><span class="ac-sr">Search by deck, combo or error</span>${icon('search')}<input type="search" class="ac-input" placeholder="Search by deck, combo or error" autocomplete="off" value="${esc(auditReport.query)}" oninput="searchAuditReport(this.value)"></label>
            ${segment('triageFilter', 'Your verdict', [['all', 'All flagged'], ...Object.entries(AUDIT_TRIAGE).map(([key, t]) => [key, t.label])])}
            ${sources.length > 1 ? segment('source', 'Source', [['all', 'Every source'], ...sources]) : ''}
            ${verdicts.length && auditVerdictsApply(auditReport.source) ? segment('verdict', 'The engine’s verdict', [['all', 'Every verdict'], ...verdicts]) : ''}
            <button type="button" class="ac-button" id="audit-focus" onclick="focusBoard()"></button>`;
        focusBoard(auditReport.isFocused);
    }

    function renderAuditList() {
        const container = $('audit-list');
        if (!container) return;
        const filtered = getFilteredAuditItems();
        if (!filtered.length) {
            container.innerHTML = nothing('No combo matches.');
            return;
        }
        if (!filtered.some(it => it.id === auditReport.activeItemId)) auditReport.activeItemId = filtered[0].id;

        const visible = filtered.slice(0, auditReport.shownCount);
        container.innerHTML = visible.map(it => {
            const triage = triageOf(it.id), v = AUDIT_VERDICTS[it.verdict];
            const error = it.engineError || it.writtenText || 'The engine refused it';
            return `
                <button type="button" class="audit-card" id="audit-card-${it.id}"${it.id === auditReport.activeItemId ? ' aria-current="true"' : ''} onclick="selectAuditCombo('${it.id}')">
                    <strong>${esc(it.archetype || 'Archetype')}</strong>
                    <span>${esc(it.comboTitle)}</span>
                    <span class="audit-card-error" title="${esc(error)}">${esc(error)}</span>
                    <span class="adm-pills">
                        ${triage === 'untriaged' ? '' : pill(AUDIT_TRIAGE[triage].label, AUDIT_TRIAGE[triage].pill)}
                        ${v ? pill(v.label, v.pill, v.hint) : ''}
                        ${auditLegacyPill(it)}
                        ${pill(AUDIT_SOURCES[it.source] || it.sourceLabel || it.source)}
                        <span class="ac-faint">Step ${it.failedStepNumber ?? '?'} of ${it.totalSteps}</span>
                    </span>
                </button>`;
        }).join('') + moreButton(filtered.length - visible.length, AUDIT_ROWS, 'showMoreAudit()');
    }

    function renderAuditInspector() {
        const boardPane = $('audit-board-pane'), detailsPane = $('audit-details-pane');
        if (!boardPane || !detailsPane) return;
        const item = getFilteredAuditItems().length ? getActiveAuditItem() : null;
        detailsPane.hidden = !item;
        if (!item) {
            clearInterval(auditReport.simulatorInstance?.interval);
            auditReport.simulatorInstance = null;
            boardPane.innerHTML = nothing('Pick another filter to see a combo here.');
            return;
        }

        const record = auditReport.triage[item.id] || {}, triage = triageOf(item.id);
        const url = deckUrl(item.archetype) || deckUrl(item.archetypeSlug);
        const failed = item.failedStepNumber || 1;
        auditReport.activeSimStep = failed;

        const steps = (item.comboData?.steps || []).map((s, i) => {
            const n = i + 1;
            const text = s.text || s.title || (s.actions ? s.actions.map(a => `${a.card} -> ${a.to}`).join(', ') : `Step ${n}`);
            return `<li><button type="button" class="audit-step${n === item.failedStepNumber ? ' is-failed' : ''}"${n === failed ? ' aria-current="step"' : ''} onclick="jumpAuditSimulatorToStep(${i})"><b>Step ${n}</b>${esc(text)}</button></li>`;
        }).join('');

        const snap = item.fieldSnapshot;
        const count = key => (snap[key] || []).length;
        const pile = (key, sim, label) => (count(key) ? `<button type="button" class="ac-button" onclick="showAuditPile('${sim}')">${label}: ${count(key)}</button>` : '');
        const snapshot = snap ? `
            <p>${plural(count('monsters'), 'monster')}${count('monsters') ? ` (${snap.monsters.map(m => esc(m.zone.replace('zone-', '').toUpperCase())).join(', ')})` : ''} and ${plural(count('spells'), 'Spell/Trap', 'Spells/Traps')} on the field</p>
            <div class="ac-buttons">${pile('hand', 'hand', 'Hand')}${pile('gy', 'gy', 'GY')}${pile('extra', 'extra', 'Extra Deck')}${pile('banish', 'banish', 'Banished')}</div>` : '';

        boardPane.innerHTML = `
            <section class="audit-fail">
                <div class="ac-head">
                    <h2>${AUDIT_VERDICTS[item.verdict]?.header || 'The engine refused this'}: step ${item.failedStepNumber ?? '?'} of ${item.totalSteps}</h2>
                    <button type="button" class="ac-button" onclick="jumpAuditSimulatorToFail()">Go to this step <span class="audit-key">J</span></button>
                </div>
                <p class="adm-quote">“${esc(item.writtenText || item.comboTitle)}”</p>
                <p>${esc(item.engineError || 'The game rules don’t allow this step here.')}</p>
                ${snapshot}
            </section>
            <div class="audit-sim"><div id="audit-sim-mount"></div></div>
            <p class="ac-faint">The board shows the duel right before the step that failed. Pick a step in the list to go there.</p>`;

        detailsPane.innerHTML = `
            <div>
                <h2>${esc(item.archetype)}: ${esc(item.comboTitle)}</h2>
                <p class="ac-faint">${esc(item.sourceLabel || item.source)}, ${esc(item.file)}</p>
                ${item.legacy?.length ? `<p class="ac-soft">Legacy line, kept as an archive. Forbidden in the TCG: ${esc(item.legacy.join(', '))}.</p>` : ''}
                <div class="ac-buttons" style="column-gap:20px">
                    ${url ? `<a class="ac-link" href="${esc(url)}#combos" target="_blank" rel="noopener">Open the live guide</a>` : ''}
                    ${item.source === 'drafts' ? `<a class="ac-link" href="../dev/v2-draft-preview.html?arch=${encodeURIComponent(item.archetypeSlug)}&combo=${encodeURIComponent(item.comboKey)}" target="_blank" rel="noopener">Open the draft</a>` : ''}
                </div>
                <div class="ac-buttons audit-triage" role="group" aria-label="Your verdict">
                    ${Object.entries(AUDIT_TRIAGE).filter(([key]) => key !== 'untriaged').map(([key, t]) => `<button type="button" class="ac-button" aria-pressed="${triage === key}" onclick="setAuditTriageStatus('${item.id}', '${key}')">${t.label} <span class="audit-key">${t.key}</span></button>`).join('')}
                    ${triage === 'untriaged' ? '' : `<button type="button" class="ac-button" onclick="setAuditTriageStatus('${item.id}', 'untriaged')">Clear</button>`}
                </div>
                <div class="adm-decide" style="margin-top:8px">
                    <input type="text" class="ac-input" id="audit-triage-notes-input" value="${esc(record.notes || '')}" placeholder="Notes, such as what the parser missed" aria-label="Notes">
                    <button type="button" class="ac-button" onclick="saveAuditCurrentNotes()">Save</button>
                </div>
                ${record.updatedAt ? `<p class="ac-faint" style="margin-top:6px">Last changed ${shortDate(record.updatedAt)}</p>` : ''}
            </div>
            ${renderAuditReplayBox(item)}
            <section class="audit-part" id="audit-offered"></section>
            <section class="audit-part" id="audit-log"></section>
            ${steps ? `<section class="audit-part"><h3>All ${auditSteps(item)} steps</h3><ul class="audit-steps">${steps}</ul></section>` : ''}`;

        renderAuditOfferedActions(item);
        renderAuditEngineLog(item, failed);
        mountAuditSimulator(item);
    }

    const auditSteps = item => item.totalSteps || (item.comboData?.steps || []).length || 1;

    function renderAuditEngineLog(item, activeStep = 1) {
        const container = $('audit-log');
        if (!container || !item) return;
        const total = auditSteps(item), failed = item.failedStepNumber || 1;
        const stepMap = parseEngineLogByStep(item.log, total, failed, item.engineError);
        const isAll = auditReport.logMode === 'all';

        const line = (step, e, isCurrent) => `<li class="${e.isRefused ? 'is-refused' : isCurrent ? 'is-current' : ''}"${isCurrent ? ' data-current' : ''}><b>Step ${step}</b>${esc(e.raw)}</li>`;
        let lines;
        if (isAll) {
            lines = Object.keys(stepMap).flatMap(s => stepMap[s].map(e => line(s, e, Number(s) === activeStep)));
            if (!lines.length) lines = ['<li>The engine wrote nothing down before it stopped.</li>'];
        } else if (stepMap[activeStep]?.length) {
            lines = stepMap[activeStep].map(e => line(activeStep, e, false));
        } else if (activeStep === failed) {
            lines = [line(activeStep, { raw: 'Refused by the game rules.', isRefused: true }, false)];
        } else {
            lines = [line(activeStep, { raw: activeStep > failed ? `Not reached: the engine stopped at step ${failed}.` : 'Nothing written down for this step. The engine got past it.' }, false)];
        }
        const mode = (key, label) => `<button type="button" aria-pressed="${isAll === (key === 'all')}" onclick="setAuditLogMode('${key}')">${label}</button>`;
        container.innerHTML = `
            <div class="ac-head"><h3>The engine’s log</h3><div class="ac-segment" role="group" aria-label="Lines">${mode('follow', `Step ${activeStep}`)}${mode('all', `All ${(item.log || []).length}`)}</div></div>
            <ul class="audit-log">${lines.join('')}</ul>`;
        if (isAll) showInside(container.querySelector('ul'), container.querySelector('[data-current]'));
    }

    // Scrolls a list to one of its lines without moving the page
    function showInside(list, el) {
        if (!list || !el) return;
        const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        if (top < list.scrollTop || top + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 3;
    }

    function renderAuditOfferedActions(item) {
        const container = $('audit-offered');
        if (!container || !item) return;
        const actions = offeredActions(item.offeredActions);
        container.innerHTML = `
            <h3>What the engine allowed at step ${item.failedStepNumber ?? '?'}${actions.length ? ` <span class="ac-faint">${actions.length}</span>` : ''}</h3>
            ${actions.length
                ? `<ul class="is-chips">${actions.map(([kind, text]) => `<li class="adm-pill"><span><span class="ac-faint">${kind}</span> ${esc(text)}</span></li>`).join('')}</ul>`
                : '<p class="ac-soft">Nothing on its own: it was waiting for an effect or a chain to resolve, or nothing could be played.</p>'}`;
    }

    function handleAuditSimStepChange(stepIdx, forceStepNum = null) {
        const item = getActiveAuditItem();
        if (!item) return;
        const step = forceStepNum !== null ? forceStepNum : (stepIdx === 0 ? 1 : Math.min(stepIdx, auditSteps(item)));
        auditReport.activeSimStep = step;
        document.querySelectorAll('.audit-step').forEach((el, i) => {
            if (i + 1 === step) el.setAttribute('aria-current', 'step');
            else el.removeAttribute('aria-current');
        });
        showInside(document.querySelector('.audit-steps'), document.querySelector('.audit-step[aria-current]'));
        renderAuditEngineLog(item, step);
    }

    window.setAuditLogMode = function (mode) {
        auditReport.logMode = mode;
        renderAuditEngineLog(getActiveAuditItem(), auditReport.activeSimStep || 1);
    };

    function mountAuditSimulator(item) {
        const mount = $('audit-sim-mount');
        if (!mount || !item.comboData) return;

        if (auditReport.simulatorInstance) {
            clearInterval(auditReport.simulatorInstance.interval);
            auditReport.simulatorInstance = null;
        }

        try {
            auditReport.simulatorInstance = new DuelSimulator('audit-sim-mount', {
                auditCombo: item.comboData
            }, {
                // Verifier step numbers count every step of a v2 replay combo,
                // so the board can't cut it to the first turn here.
                v2Range: 'all',
                onStepChange: (stepIdx) => {
                    handleAuditSimStepChange(stepIdx);
                }
            });

            // Put the board right before the failure
            const target = Math.max(0, (item.failedStepNumber || 1) - 1);
            const sim = auditReport.simulatorInstance;
            sim.ready.then(() => setTimeout(() => {
                if (auditReport.simulatorInstance === sim) {
                    sim.jumpToStep(target, item.fieldSnapshot);
                    handleAuditSimStepChange(target, item.failedStepNumber || 1);
                }
            }, 120));
        } catch (e) {
            console.error('Failed to initialize DuelSimulator for audit', e);
            mount.innerHTML = `<p class="ac-none ac-error">The board didn’t load: ${esc(e.message)}</p>`;
        }
    }

    window.jumpAuditSimulatorToStep = function (stepIdx) {
        if (!auditReport.simulatorInstance) return;
        auditReport.simulatorInstance.jumpToStep(stepIdx);
        handleAuditSimStepChange(stepIdx, stepIdx + 1);
    };

    window.jumpAuditSimulatorToFail = function () {
        const item = getActiveAuditItem();
        if (!item || !auditReport.simulatorInstance) return;
        const target = Math.max(0, (item.failedStepNumber || 1) - 1);
        auditReport.simulatorInstance.jumpToStep(target, item.fieldSnapshot);
        handleAuditSimStepChange(target, item.failedStepNumber || 1);
        say(`The board is at step ${target}, right before step ${item.failedStepNumber} failed.`);
    };

    window.showAuditPile = function (pileKey) {
        const sim = auditReport.simulatorInstance;
        if (!sim) return;
        if (pileKey === 'gy') sim.showGraveyardContents();
        else if (pileKey === 'extra') sim.showExtraDeckContents();
        else if (pileKey === 'banish') sim.showBanishedContents();
        else if (pileKey === 'hand') sim.showHandContents();
    };

    const notesNow = id => $('audit-triage-notes-input')?.value.trim() ?? (auditReport.triage[id]?.notes || '');

    window.saveAuditCurrentNotes = function () {
        const item = getActiveAuditItem();
        if (!item) return;
        saveTriageRecord(item.id, triageOf(item.id), notesNow(item.id));
        say('Notes saved.');
    };

    window.setAuditTriageStatus = function (itemId, status) {
        saveTriageRecord(itemId, status, notesNow(itemId));
        say(AUDIT_TRIAGE[status].done || 'Verdict cleared.');
    };

    window.filterAudit = function (by, value) {
        auditReport[by] = value;
        if (by === 'source' && !auditVerdictsApply(value)) auditReport.verdict = 'all';
        auditReport.shownCount = AUDIT_ROWS;
        renderAuditTools();
        document.querySelector(`[data-audit-filter="${by}"][aria-pressed="true"]`)?.focus({ preventScroll: true });
        renderAuditList();
        renderAuditInspector();
    };

    window.searchAuditReport = function (query) {
        auditReport.query = query.trim();
        auditReport.shownCount = AUDIT_ROWS;
        const before = auditReport.activeItemId;
        renderAuditList();
        // Typing on doesn't restart the board of the same combo
        if (before !== auditReport.activeItemId || !getFilteredAuditItems().length || $('audit-details-pane').hidden) renderAuditInspector();
    };

    window.selectAuditCombo = function (id) {
        if (auditReport.activeItemId === id) return;
        auditReport.activeItemId = id;
        document.querySelectorAll('.audit-card').forEach(c => {
            if (c.id === `audit-card-${id}`) c.setAttribute('aria-current', 'true');
            else c.removeAttribute('aria-current');
        });
        renderAuditInspector();
    };

    window.showMoreAudit = function () {
        auditReport.shownCount += AUDIT_ROWS;
        renderAuditList();
    };

    let _shortcutsInitialized = false;
    function setupAuditKeyboardShortcuts() {
        if (_shortcutsInitialized) return;
        _shortcutsInitialized = true;
        window.addEventListener('keydown', (e) => {
            if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
            if (e.ctrlKey || e.metaKey || e.altKey || document.body.dataset.mode !== 'audit') return;
            const item = getActiveAuditItem();
            if (!item || !getFilteredAuditItems().length) return;

            const triage = Object.keys(AUDIT_TRIAGE).find(key => AUDIT_TRIAGE[key].key === e.key);
            if (triage) window.setAuditTriageStatus(item.id, triage);
            else if (e.key === 'j' || e.key === 'J') window.jumpAuditSimulatorToFail();
            else if (e.key === 'ArrowDown') selectNextAuditCombo(1);
            else if (e.key === 'ArrowUp') selectNextAuditCombo(-1);
            else return;
            e.preventDefault();
        });
    }

    function selectNextAuditCombo(delta) {
        const filtered = getFilteredAuditItems();
        const now = filtered.findIndex(it => it.id === auditReport.activeItemId);
        const next = filtered[Math.min(filtered.length - 1, Math.max(0, now + delta))];
        if (!next || next.id === auditReport.activeItemId) return;
        window.selectAuditCombo(next.id);
        $(`audit-card-${next.id}`)?.scrollIntoView({ block: 'nearest' });
    }

    // Hides the list, so the board and the details have the room; without an
    // argument it switches
    window.focusBoard = focusBoard;
    function focusBoard(isFocused = !auditReport.isFocused) {
        auditReport.isFocused = isFocused;
        document.querySelector('.audit-layout')?.classList.toggle('is-focused', isFocused);
        const button = $('audit-focus');
        if (button) button.textContent = isFocused ? 'Show the list' : 'Hide the list';
        requestAnimationFrame(() => {
            auditReport.simulatorInstance?.repositionCards();
            window.dispatchEvent(new Event('resize'));
        });
    }

    window.exportAuditTriage = function () {
        const records = auditReport.triage || {};
        const keys = Object.keys(records);
        if (!keys.length) {
            say('There’s nothing to export yet: no combo has a verdict or notes.');
            return;
        }
        const exportData = {
            exportedAt: new Date().toISOString(),
            totalTriaged: keys.length,
            items: keys.map(id => {
                const item = auditItems().find(it => it.id === id);
                return {
                    id,
                    status: records[id].status,
                    notes: records[id].notes,
                    updatedAt: records[id].updatedAt,
                    archetype: item?.archetype,
                    comboTitle: item?.comboTitle,
                    source: item?.source,
                    failedStepNumber: item?.failedStepNumber,
                    engineError: item?.engineError
                };
            })
        };
        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `combo-audit-triage-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 200);
        say(`Exported ${plural(keys.length, 'verdict')}.`);
    };

    window.importAuditTriage = async function (e) {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const data = JSON.parse(await file.text());
            const items = (data.items || (Array.isArray(data) ? data : [])).filter(it => it.id && (it.status || it.notes));
            if (!items.length) {
                say('That file has no verdicts in it.', true);
                return;
            }
            items.forEach(it => {
                auditReport.triage[it.id] = {
                    status: it.status || 'untriaged',
                    notes: it.notes || '',
                    updatedAt: it.updatedAt || new Date().toISOString()
                };
            });
            localStorage.setItem(AUDIT_TRIAGE_STORAGE_KEY, JSON.stringify(auditReport.triage));
            updateAuditCounters();
            renderAuditTools();
            renderAuditList();
            renderAuditInspector();
            say(`Imported ${plural(items.length, 'verdict')}.`);
        } catch (err) {
            say(`That file couldn’t be read: ${err.message}`, true);
        } finally {
            e.target.value = '';
        }
    };

    // ------------------------------------------------------------------
    // Generic Searchers: Spells that fetch by Type, Attribute, Level or kind,
    // which scripts/find-generic-searchers.js proposes every week
    // (assets/data/generic-searcher-candidates.json) for
    // assets/data/generic-searchers.json, the list behind the card browser's
    // "Generic searchers" strip. Approve stores the (corrected) target rule in
    // Supabase genericsearcherreviews; the next weekly run copies approved
    // cards into the JSON and removes rejected ones.
    // ------------------------------------------------------------------
    const GS_CANDIDATES_URL = '../assets/data/generic-searcher-candidates.json';
    const GS_LIST_URL = '../assets/data/generic-searchers.json';
    // What the game engine found for each pending candidate (scripts/probe-generic-searchers.mjs) and how much it
    // adds in each test deck where it fetches something (scripts/build-small-world-scores.js)
    const GS_REACH_URL = '../assets/data/generic-searcher-reach.json';
    const GS_TABLE = 'genericsearcherreviews';
    const GS_TYPES = ['Aqua', 'Beast', 'Beast-Warrior', 'Cyberse', 'Dinosaur', 'Divine-Beast', 'Dragon', 'Fairy', 'Fiend', 'Fish',
        'Illusion', 'Insect', 'Machine', 'Plant', 'Psychic', 'Pyro', 'Reptile', 'Rock', 'Sea Serpent', 'Spellcaster', 'Thunder',
        'Warrior', 'Winged Beast', 'Wyrm', 'Zombie'];
    const GS_ATTRIBUTES = ['LIGHT', 'DARK', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE'];
    const searcherState = { requested: false, candidates: [], listed: [], reviews: [], tableMissing: false, engine: new Map() };

    // "Adds a Level 4 or lower Warrior from the Deck." (same wording as find-generic-searchers.js)
    function gsDescribe(verb, target) {
        let what;
        if (!target) return '';
        if (target.spell) what = 'a Field Spell';
        else {
            const parts = [];
            if (target.level !== undefined) parts.push(`Level ${target.level}`);
            if (target.levelMax !== undefined) parts.push(`Level ${target.levelMax} or lower`);
            if (target.levelMin !== undefined) parts.push(`Level ${target.levelMin} or higher`);
            if (target.attribute) parts.push(target.attribute);
            if (target.race) parts.push(target.race);
            parts.push(target.frame ? `${target.frame} Monster` : (target.race ? '' : 'monster'));
            const phrase = parts.filter(Boolean).join(' ');
            what = `${/^[AEIOU]/i.test(phrase) && !/^Level/.test(phrase) ? 'an' : 'a'} ${phrase}`;
        }
        return `${verb === 'summon' ? 'Special Summons' : verb === 'excavate' ? 'Excavates and adds' : 'Adds'} ${what} from the Deck.`;
    }

    function gsArt(passcode, name) {
        const fallback = `https://images.ygoprodeck.com/images/cards_small/${passcode}.jpg`;
        return `<button type="button" class="adm-art" data-name="${esc(name)}" onclick="gsShowCard(this.dataset.name, event)" title="Show the card">
                    <img src="${GCS_BASE}cards/${passcode}.png" data-fallback="${fallback}" alt="${esc(name)}" loading="lazy" onerror="if (this.src !== this.dataset.fallback) this.src = this.dataset.fallback">
                </button>`;
    }

    window.gsShowCard = function (name, e) {
        if (window.CardLoader && CardLoader.showPopupByName) CardLoader.showPopupByName(name, e);
    };

    // The card text with the sentence the scanner read highlighted
    function gsHighlight(text, sentence) {
        const at = sentence ? text.indexOf(sentence) : -1;
        if (at < 0) return esc(text);
        return `${esc(text.slice(0, at))}<mark>${esc(sentence)}</mark>${esc(text.slice(at + sentence.length))}`;
    }

    const failTabs = (group, error) => TABS.forEach(tab => {
        $(`tab-${group}-${tab}`).innerHTML = `<p class="ac-none ac-error">This didn’t load: ${esc(error.message)}</p>`;
    });

    async function loadSearchers() {
        searcherState.requested = true;
        try {
            const optional = url => fetch(url, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
            const [candRes, listRes, reach] = await Promise.all([
                fetch(GS_CANDIDATES_URL, { cache: 'no-cache' }),
                fetch(GS_LIST_URL, { cache: 'no-cache' }),
                optional(GS_REACH_URL)
            ]);
            if (!candRes.ok) throw new Error(`generic-searcher-candidates.json: ${candRes.status}`);
            searcherState.candidates = (await candRes.json()).candidates || [];
            searcherState.listed = listRes.ok ? ((await listRes.json()).searchers || []) : [];
            searcherState.engine = new Map(((reach && reach.searchers) || []).map(x => [Number(x.passcode), x]));
        } catch (error) {
            searcherState.requested = false;
            failTabs('searchers', error);
            return;
        }
        await loadSearcherReviews();
        renderSearchers();
    }

    async function loadSearcherReviews() {
        const { data, error } = await client().from(GS_TABLE)
            .select('passcode, cardname, status, rule, modnotes, reviewedon')
            .order('reviewedon', { ascending: false });
        if (error) {
            searcherState.reviews = [];
            searcherState.tableMissing = ['PGRST205', '42P01'].includes(error.code) || /does not exist|Could not find/i.test(error.message || '');
            if (!searcherState.tableMissing) say(`The decisions didn’t load: ${error.message}`, true);
            return;
        }
        searcherState.tableMissing = false;
        searcherState.reviews = data || [];
    }

    // One editable field of the target rule
    function gsSelect(id, label, options, value, extra = '') {
        return `<label class="adm-field">${label}<select id="${id}" ${extra}>${options.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(value) ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
    }

    function gsRuleEditor(c) {
        const t = c.target || {};
        const pc = c.passcode;
        const oninput = `oninput="gsPreview(${pc})" onchange="gsPreview(${pc})"`;
        const levelMode = t.levelMax !== undefined ? 'max' : t.levelMin !== undefined ? 'min' : t.level !== undefined ? 'eq' : '';
        const levelValue = t.levelMax ?? t.levelMin ?? t.level ?? '';
        return `
            <div class="adm-editor">
                <div class="adm-fields">
                    ${gsSelect(`gs-${pc}-verb`, 'It', [['add', 'Adds'], ['summon', 'Special Summons']], c.verb, oninput)}
                    ${gsSelect(`gs-${pc}-kind`, 'Fetches', [['monster', 'a monster'], ['field', 'a Field Spell']], t.spell ? 'field' : 'monster', oninput)}
                    ${gsSelect(`gs-${pc}-race`, 'Type', [['', 'Any']].concat(GS_TYPES.map(x => [x, x])), t.race || '', oninput)}
                    ${gsSelect(`gs-${pc}-attribute`, 'Attribute', [['', 'Any']].concat(GS_ATTRIBUTES.map(x => [x, x])), t.attribute || '', oninput)}
                    ${gsSelect(`gs-${pc}-levelmode`, 'Level', [['', 'Any'], ['eq', 'Exactly'], ['max', 'Or lower'], ['min', 'Or higher']], levelMode, oninput)}
                    <label class="adm-field">Number<input type="number" min="1" max="12" id="gs-${pc}-level" value="${esc(levelValue)}" ${oninput}></label>
                    ${gsSelect(`gs-${pc}-frame`, 'Frame', [['', 'Any'], ['Normal', 'Normal Monster'], ['Ritual', 'Ritual Monster']], t.frame || '', oninput)}
                    ${gsSelect(`gs-${pc}-cost`, 'Cost', [['', 'None'], ['monster', 'Another monster in hand']], c.cost || '', oninput)}
                    <label class="adm-field is-wide">Note for the card browser<input type="text" id="gs-${pc}-note" value="${esc(c.note || '')}" data-auto="true" oninput="this.dataset.auto = 'false'"></label>
                </div>
                <p class="adm-result" id="gs-${pc}-preview">Saves as: <strong>${esc(gsDescribe(c.verb, c.target))}</strong></p>
            </div>`;
    }

    // The rule as the editor shows it now, or an error message
    function gsReadRule(pc) {
        const val = name => (document.getElementById(`gs-${pc}-${name}`) || {}).value || '';
        const verb = val('verb') === 'summon' ? 'summon' : 'add';
        let target;
        if (val('kind') === 'field') target = { spell: 'Field' };
        else {
            target = { monster: true };
            if (val('race')) target.race = val('race');
            if (val('attribute')) target.attribute = val('attribute');
            const level = parseInt(val('level'), 10);
            const mode = val('levelmode');
            if (mode && !(level >= 1 && level <= 12)) return { error: 'Give the Level a number from 1 to 12.' };
            if (mode === 'eq') target.level = level;
            if (mode === 'max') target.levelMax = level;
            if (mode === 'min') target.levelMin = level;
            if (val('frame')) target.frame = val('frame');
            if (Object.keys(target).length === 1) return { error: 'Pick at least a Type, Attribute, Level or frame: "any monster" would fit every deck.' };
        }
        const rule = { verb, target, note: val('note').trim() || gsDescribe(verb, target) };
        if (val('cost')) rule.cost = val('cost');
        return { rule };
    }

    window.gsPreview = function (pc) {
        const { rule, error } = gsReadRule(pc);
        const preview = document.getElementById(`gs-${pc}-preview`);
        const note = document.getElementById(`gs-${pc}-note`);
        if (rule && note && note.dataset.auto === 'true') note.value = gsDescribe(rule.verb, rule.target);
        if (preview) preview.innerHTML = error ? `<span class="ac-error">${esc(error)}</span>` : `Saves as: <strong>${esc(gsDescribe(rule.verb, rule.target))}</strong>`;
    };

    // What a route needs first, in words: "with Harpie Lady or Harpie Dancer in hand"
    function gsNeedsText(needs) {
        const where = { hand: 'in hand', summon: '', field: 'on the field', gy: 'in the GY' };
        return [...new Set((needs || []).map(n => {
            if (n.use === 'self-gy') return 'from the GY';
            if (n.anyMonster) return n.use === 'summon' ? 'after a Normal Summon of any of its monsters' : 'with any monster in hand';
            const sets = (n.with || []).map(set => set.join(' and '));
            const names = sets.length > 3 ? `${sets.slice(0, 3).join(', ')} or ${sets.length - 3} more` : sets.join(' or ');
            if (n.use === 'summon') return `after a Normal Summon of ${names}`;
            return names ? `with ${names} ${where[n.use] || ''}`.trim() : `with cards ${where[n.use] || ''}`.trim();
        }))].join('; ');
    }

    // The engine's findings for a candidate: in how many test decks it fetches anything, where it opens a
    // starter (with the gain and what it needs), and where it reaches one only mid-combo
    function gsEngineHtml(c) {
        const probed = searcherState.engine.get(Number(c.passcode));
        if (!probed) return '<p class="adm-engine">Not checked in the game engine yet: the weekly run does it.</p>';
        const fetchIn = probed.fetchesIn || 0;
        const decks = probed.decks || [];
        const opens = decks.filter(d => (d.reaches || []).length);
        const later = decks.filter(d => !(d.reaches || []).length && (d.later || []).length);
        const tried = `${plural(probed.probed, 'test deck')} tried`;
        const head = fetchIn
            ? `fetches something in <strong>${fetchIn}</strong> of the ${tried}, and opens a starter in <strong>${opens.length}</strong>.`
            : `no way to fetch anything on turn one in the ${tried}.`;
        const row = d => {
            const needs = gsNeedsText(d.needs);
            const reach = d.reaches.slice(0, 3).join(', ') + (d.reaches.length > 3 ? ` and ${d.reaches.length - 3} more` : '');
            return `<li><strong>${esc(d.archetype || d.file)}</strong> <span class="is-live">${d.uplift > 0 ? '+' : ''}${esc(d.uplift)} points</span>, finds ${esc(reach)}${needs ? ` <span class="ac-faint">${esc(needs)}</span>` : ''}</li>`;
        };
        const laterText = later.slice(0, 4).map(d => `${d.archetype || d.file} (${(d.later[0].reaches || []).slice(0, 2).join(', ')}, ${gsNeedsText([d.later[0]])})`).join('; ');
        return `
            <div class="adm-engine">
                <p>In the game engine: ${head}</p>
                ${opens.length ? `<ul>${opens.slice(0, 6).map(row).join('')}</ul>${opens.length > 6 ? `<p class="ac-faint">And ${plural(opens.length - 6, 'more test deck', 'more test decks')}.</p>` : ''}` : ''}
                ${later.length ? `<p class="ac-faint">Only later in a combo in ${later.length}: ${esc(laterText)}${later.length > 4 ? ' …' : ''}</p>` : ''}
            </div>`;
    }

    // Whether the engine found a turn-one opening with a starter for a candidate in some test deck
    const gsDecksOf = c => (searcherState.engine.get(Number(c.passcode)) || {}).decks || [];
    const gsOpensSomewhere = c => gsDecksOf(c).some(d => (d.reaches || []).length);

    function gsCandidateCard(c) {
        const reach = c.reaches
            ? `By its rule it reaches a starter in <strong>${plural(c.reaches, 'test deck')}</strong>: ${esc(c.reachesIn.slice(0, 4).join(', '))}${c.reaches > 4 ? ` and ${c.reaches - 4} more` : ''}`
            : 'By its rule it reaches no starter in any test deck yet';
        const disabled = searcherState.tableMissing ? ' disabled title="Run scripts/sql/013_generic_searcher_reviews.sql first"' : '';
        return `
            <article class="ac-panel adm-item" id="gs-card-${c.passcode}">
                <div class="adm-card-top">
                    ${gsArt(c.passcode, c.name)}
                    <div class="adm-card-lines">
                        <h2>${esc(c.name)}</h2>
                        <p>${reach}. It fits ${c.fits}.</p>
                        <p class="adm-card-text">${gsHighlight(c.text || '', c.sentence || '')}</p>
                    </div>
                </div>
                ${gsEngineHtml(c)}
                ${gsRuleEditor(c)}
                <div class="ac-buttons">
                    <button type="button" class="ac-button is-primary" onclick="gsDecide(${c.passcode}, 'approved')"${disabled}>Approve</button>
                    <button type="button" class="ac-button" onclick="gsDecide(${c.passcode}, 'rejected')"${disabled}>Reject</button>
                </div>
            </article>`;
    }

    // A decided or listed card: art, name, its rule and where it stands
    function gsDecidedCard({ passcode, name, rule, status, actions }) {
        return `
            <article class="ac-panel adm-item" id="gs-card-${passcode}">
                <div class="adm-card-top">
                    ${passcode ? gsArt(passcode, name) : ''}
                    <div class="adm-card-lines">
                        <h2>${esc(name)}</h2>
                        ${rule ? `<p>${esc(rule.note || gsDescribe(rule.verb, rule.target))}</p>` : ''}
                        <p>${status}</p>
                    </div>
                </div>
                <div class="ac-buttons">${actions}</div>
            </article>`;
    }

    // The table of a review queue isn't there yet
    const noTable = (file, verbs) => `<p class="adm-notice is-warn" style="margin-top:0">The decisions table doesn’t exist yet. Run <code>scripts/sql/${file}</code> once in the Supabase SQL editor. Until then you can look through the cards, but not ${verbs} them.</p>`;
    const undoButton = (action, label = 'Move back to pending') => `<button type="button" class="ac-button" onclick="${action}">${label}</button>`;

    function renderSearchers() {
        const { candidates, listed, reviews, tableMissing } = searcherState;
        const reviewed = new Map(reviews.map(r => [Number(r.passcode), r]));
        const pending = candidates.filter(c => !reviewed.has(Number(c.passcode)));
        const plain = pending.filter(c => !c.conditional);
        const conditional = pending.filter(c => c.conditional);
        // Conditional ones the engine found an opening for come first, open; the rest stay folded
        const conditionalOpens = conditional.filter(gsOpensSomewhere)
            .sort((a, b) => gsDecksOf(b).filter(d => d.reaches.length).length - gsDecksOf(a).filter(d => d.reaches.length).length);
        const conditionalRest = conditional.filter(c => !gsOpensSomewhere(c));
        const notice = tableMissing ? noTable('013_generic_searcher_reviews.sql', 'approve or reject') : '';

        $('tab-searchers-pending').innerHTML = notice + (pending.length ? `
            ${plain.map(gsCandidateCard).join('') || '<p class="ac-soft">Every candidate that’s left has a condition, cost or limit.</p>'}
            ${conditionalOpens.length ? `
            <details class="adm-group" open>
                <summary>${conditionalOpens.length} with a condition or cost that the engine found an opening for</summary>
                <div class="adm-list">${conditionalOpens.map(gsCandidateCard).join('')}</div>
            </details>` : ''}
            ${conditionalRest.length ? `
            <details class="adm-group">
                <summary>${conditionalRest.length} with a condition, cost or limit, and no opening with a starter in any test deck <span>(likely rejects)</span></summary>
                <div class="adm-list">${conditionalRest.map(gsCandidateCard).join('')}</div>
            </details>` : ''}` : nothing('Nothing is waiting here.'));

        // Approved: on the list now, or approved and waiting for the weekly run
        const approvedReviews = reviews.filter(r => r.status === 'approved');
        const listedNames = new Set(listed.map(s => s.name));
        const listedCodes = new Set(listed.map(s => Number(s.passcode)));
        const approvedCards = listed.map(s => {
            const review = reviewed.get(Number(s.passcode));
            if (review && review.status === 'rejected') return null; // shown under Rejected until the weekly run removes it
            const actions = review
                ? undoButton(`gsUndo(${s.passcode})`)
                : `<button type="button" class="ac-button" data-name="${esc(s.name)}" onclick="gsRemoveListed(${s.passcode}, this.dataset.name)"${tableMissing ? ' disabled' : ''}>Take off the list</button>`;
            return gsDecidedCard({ passcode: s.passcode, name: s.name, rule: s, status: '<span class="is-live">On the site</span>', actions });
        }).filter(Boolean).concat(approvedReviews
            .filter(r => !listedCodes.has(Number(r.passcode)) && !listedNames.has(r.cardname))
            .map(r => gsDecidedCard({
                passcode: r.passcode, name: r.cardname, rule: r.rule,
                status: '<span class="is-waiting">Added on the next weekly run</span>',
                actions: undoButton(`gsUndo(${r.passcode})`)
            })));
        $('tab-searchers-approved').innerHTML = approvedCards.join('') || nothing('Nothing approved yet.');

        const rejected = reviews.filter(r => r.status === 'rejected');
        $('tab-searchers-rejected').innerHTML = rejected.map(r => gsDecidedCard({
            passcode: r.passcode, name: r.cardname, rule: null,
            status: listedCodes.has(Number(r.passcode)) || listedNames.has(r.cardname)
                ? '<span class="is-waiting">Taken off the list on the next weekly run</span>'
                : 'Won’t be suggested again',
            actions: undoButton(`gsUndo(${r.passcode})`)
        })).join('') || nothing('Nothing rejected yet.');

        setTabCounts('searchers', [pending.length, approvedCards.length, rejected.length]);
        setModeCount('searchers', plain.length, plain.length ? `${plain.length} clean candidate${plain.length === 1 ? '' : 's'} to review (${conditional.length} more to check)` : '');
    }

    async function gsSave(row) {
        const { error } = await client().from(GS_TABLE).upsert(row, { onConflict: 'passcode' });
        if (error) throw error;
    }

    window.gsDecide = async function (passcode, status) {
        const c = searcherState.candidates.find(x => Number(x.passcode) === Number(passcode));
        if (!c) return;
        let rule = null;
        if (status === 'approved') {
            const read = gsReadRule(passcode);
            if (read.error) { say(read.error, true); return; }
            rule = read.rule;
        }
        try {
            await gsSave({ passcode: c.passcode, cardname: c.name, status, rule });
            await loadSearcherReviews();
            renderSearchers();
            say(status === 'approved' ? `Approved ${c.name}: it joins the card browser after the next weekly run.` : `Rejected ${c.name}: it won't be suggested again.`);
        } catch (error) {
            say(`That wasn’t saved: ${error.message}`, true);
        }
    };

    // A card on the list that nobody reviewed (the hand-made first eleven): a rejection takes it off
    window.gsRemoveListed = async function (passcode, name) {
        try {
            await gsSave({ passcode, cardname: name, status: 'rejected', rule: null });
            await loadSearcherReviews();
            renderSearchers();
            say(`${name} comes off the list on the next weekly run.`);
        } catch (error) {
            say(`That wasn’t saved: ${error.message}`, true);
        }
    };

    window.gsUndo = async function (passcode) {
        const { error } = await client().from(GS_TABLE).delete().eq('passcode', passcode);
        if (error) { say(`That wasn’t undone: ${error.message}`, true); return; }
        await loadSearcherReviews();
        renderSearchers();
        say('Moved back to pending.');
    };

    // ------------------------------------------------------------------
    // Side Deck Counters: the cards in the "Counters" pop-up on the deck
    // pages (assets/js/side-counters.js). scripts/build-side-deck-counters.js
    // lists every week the sided cards it can't judge by itself in
    // assets/data/side-deck-counters/candidates.json. Approve stores what a
    // card stops (hits) and the line readers see in Supabase
    // sidecounterreviews; Ignore keeps it off the pages. A decision overrides
    // rules.json for that card, so the cards already on the pages can be
    // changed or taken off here too. The next weekly run applies them.
    // ------------------------------------------------------------------
    const SDC_DIR = '../assets/data/side-deck-counters/';
    const SDC_TABLE = 'sidecounterreviews';
    // Weak-spot keys of build-side-deck-counters.js; the line is the one the pop-up shows for a card nobody
    // wrote a line for (PLAIN_NOTE in side-counters.js)
    const SDC_HITS = [
        ['search', 'Searching', 'Stops cards being added from the Deck.'],
        ['gyEffect', 'GY effects', 'Stops effects in the GY.'],
        ['gyRevive', 'Revives from the GY', 'Stops monsters coming back from the GY.'],
        ['gyMove', 'Using the GY', 'Stops cards being used from the GY.'],
        ['handSummon', 'Summons from the hand', 'Punishes summoning from the hand.'],
        ['deckSummon', 'Summons from the Deck', 'Punishes summoning from the Deck.'],
        ['swarm', 'Special Summoning', 'Punishes Special Summoning.'],
        ['banish', 'Banishing', 'Stops cards being banished.'],
        ['handEffect', 'Hand effects', 'Stops effects in the hand.'],
        ['monsterEffect', 'Monster effects', 'Stops monster effects.'],
        ['protectedBoss', 'Protected bosses', 'Removes monsters that card effects can\'t touch.'],
        ['backrow', 'Spells and Traps', 'Removes Spells and Traps.'],
        ['faceUpBackrow', 'Face-up Spells/Traps', 'Removes face-up Spells and Traps.'],
        ['fieldSpell', 'Field Spells', 'Removes a Field Spell.'],
        ['spell', 'Spells', 'Stops Spells.'],
        ['general', 'Any deck', 'Good against any deck.']
    ];
    const SDC_HIT = new Map(SDC_HITS.map(([key, label, note]) => [key, { label, note }]));
    // The builder knows no Divine-Beast or DIVINE (TYPES / ATTRS there)
    const SDC_TYPES = GS_TYPES.filter(t => t !== 'Divine-Beast');
    const SDC_ATTRIBUTES = GS_ATTRIBUTES.filter(a => a !== 'DIVINE');
    const SDC_KINDS = {
        unclear: 'Text unclear',
        named: 'Names another card',
        type: 'One Type or Attribute',
        new: 'New, not sided yet'
    };
    const counterState = { requested: false, candidates: [], pool: [], ignore: {}, reviews: [], tableMissing: false };

    async function loadCounters() {
        counterState.requested = true;
        try {
            const get = async file => {
                const res = await fetch(SDC_DIR + file, { cache: 'no-cache' });
                if (!res.ok) throw new Error(`${file}: ${res.status}`);
                return res.json();
            };
            const [cand, pool, rules] = await Promise.all([get('candidates.json'), get('pool.json'), get('rules.json')]);
            counterState.candidates = cand.candidates || [];
            counterState.pool = pool.cards || [];
            counterState.ignore = rules.ignore || {};
        } catch (error) {
            counterState.requested = false;
            failTabs('counters', error);
            return;
        }
        await loadCounterReviews();
        renderCounters();
    }

    async function loadCounterReviews() {
        const { data, error } = await client().from(SDC_TABLE)
            .select('passcode, cardname, status, hits, note, reason, reviewedon')
            .order('reviewedon', { ascending: false });
        if (error) {
            counterState.reviews = [];
            counterState.tableMissing = ['PGRST205', '42P01'].includes(error.code) || /does not exist|Could not find/i.test(error.message || '');
            if (!counterState.tableMissing) say(`The decisions didn’t load: ${error.message}`, true);
            return;
        }
        counterState.tableMissing = false;
        counterState.reviews = data || [];
    }

    // "race:Dragon|Machine" -> "Dragon or Machine monsters"; "search" -> "Searching"
    function sdcHitLabel(key) {
        const m = /^(attribute|race):(.+)$/.exec(key);
        if (m) return `${m[2].split('|').join(' or ')} monsters`;
        return (SDC_HIT.get(key) || { label: key }).label;
    }

    // The line a card gets from its first hit, until someone writes one
    function sdcPlainNote(hits) {
        for (const key of hits) {
            const m = /^(attribute|race):(.+)$/.exec(key);
            if (m) return `Hits ${m[2].split('|').join(' and ')} monsters.`;
            if (SDC_HIT.has(key)) return SDC_HIT.get(key).note;
        }
        return '';
    }

    function sdcEditor(pc, hits, note) {
        const keys = hits || [];
        const trait = kind => ((keys.find(k => k.startsWith(`${kind}:`)) || '').split(':')[1] || '').split('|').filter(Boolean);
        const races = trait('race'), attrs = trait('attribute');
        const change = `onchange="sdcAutoNote(${pc})"`;
        const select = (id, label, list, value) => gsSelect(`sdc-${pc}-${id}`, label, [['', label === 'or' ? '—' : 'Any']].concat(list.map(x => [x, x])), value || '', change);
        const auto = !note;
        return `
            <div class="adm-editor">
                <div role="group" aria-label="What it stops">
                    <p class="ac-label">What it stops</p>
                    <div class="ac-chips">${SDC_HITS.map(([key, label, plain]) => `<button type="button" class="ac-chip" data-hit="${key}" aria-pressed="${keys.includes(key)}" title="${esc(plain)}" onclick="sdcToggle(this, ${pc})">${esc(label)}</button>`).join('')}</div>
                </div>
                <div class="adm-fields">
                    ${select('race1', 'Only one Type', SDC_TYPES, races[0])}
                    ${select('race2', 'or', SDC_TYPES, races[1])}
                    ${select('attr1', 'Only one Attribute', SDC_ATTRIBUTES, attrs[0])}
                    ${select('attr2', 'or', SDC_ATTRIBUTES, attrs[1])}
                </div>
                <div class="adm-fields">
                    <label class="adm-field is-wide">The line readers see<input type="text" id="sdc-${pc}-note" value="${esc(note || sdcPlainNote(keys))}" data-auto="${auto}" oninput="this.dataset.auto = 'false'"></label>
                    <label class="adm-field is-wide">Reason, if you ignore it (optional)<input type="text" id="sdc-${pc}-reason" placeholder="Only works in its own deck"></label>
                </div>
            </div>`;
    }

    // The hits as the editor shows them now
    function sdcReadHits(pc) {
        const card = document.getElementById(`sdc-card-${pc}`);
        if (!card) return [];
        const val = id => (document.getElementById(`sdc-${pc}-${id}`) || {}).value || '';
        const hits = [...card.querySelectorAll('[data-hit][aria-pressed="true"]')].map(b => b.dataset.hit);
        const races = [...new Set([val('race1'), val('race2')].filter(Boolean))];
        const attrs = [...new Set([val('attr1'), val('attr2')].filter(Boolean))];
        if (races.length) hits.push(`race:${races.join('|')}`);
        if (attrs.length) hits.push(`attribute:${attrs.join('|')}`);
        return hits;
    }

    window.sdcAutoNote = function (pc) {
        const note = document.getElementById(`sdc-${pc}-note`);
        if (note && note.dataset.auto === 'true') note.value = sdcPlainNote(sdcReadHits(pc));
    };

    window.sdcToggle = function (btn, pc) {
        btn.setAttribute('aria-pressed', String(btn.getAttribute('aria-pressed') !== 'true'));
        window.sdcAutoNote(pc);
    };

    // Art, name, a tag, one or two info lines and the official text
    function sdcCardTop({ passcode, name, tag, lines, text }) {
        return `
            <div class="adm-card-top">
                ${passcode ? gsArt(passcode, name) : ''}
                <div class="adm-card-lines">
                    <h2>${esc(name)}${tag ? ` <span class="adm-pill">${tag}</span>` : ''}</h2>
                    ${lines.filter(Boolean).map(l => `<p>${l}</p>`).join('')}
                    ${text ? `<p class="adm-card-text">${esc(text)}</p>` : ''}
                </div>
            </div>`;
    }

    const capital = s => String(s || '').replace(/^./, c => c.toUpperCase());

    function sdcButtons(passcode, approve, ignore) {
        const disabled = counterState.tableMissing ? ' disabled title="Run scripts/sql/014_side_counter_reviews.sql first"' : '';
        return `
            <div class="ac-buttons">
                <button type="button" class="ac-button is-primary" onclick="sdcDecide(${passcode}, 'approved')"${disabled}>${approve}</button>
                <button type="button" class="ac-button" onclick="sdcDecide(${passcode}, 'ignored')"${disabled}>${ignore}</button>
            </div>`;
    }

    function sdcCandidateCard(c) {
        const sided = c.lists
            ? `In <strong>${plural(c.lists, 'Side Deck')}</strong> from ${plural(c.decks, 'deck')}, <strong>${c.share}%</strong> of the last four weeks`
            : 'Nobody sides it yet';
        return `
            <article class="ac-panel adm-item" id="sdc-card-${c.passcode}">
                ${sdcCardTop({ passcode: c.passcode, name: c.name, tag: esc(SDC_KINDS[c.kind] || c.kind || ''), lines: [esc(capital(c.why)), `${sided}${c.tcg ? `. In the TCG since ${shortDate(c.tcg)}` : ''}`], text: c.text })}
                ${sdcEditor(c.passcode, c.hits, '')}
                ${sdcButtons(c.passcode, 'Approve', 'Ignore')}
            </article>`;
    }

    // A card in pool.json, or one approved here that the weekly run hasn't added yet
    function sdcPoolCard(p, review) {
        const sameAsLive = review && p.live && JSON.stringify(review.hits || []) === JSON.stringify(p.hits || []) && (review.note || '') === (p.note || '');
        const tag = review ? 'Approved here' : p.auto ? 'Added by itself' : 'rules.json';
        const state = !p.live
            ? '<span class="is-waiting">On the pages after the next weekly run, unless it’s Forbidden or not out in the TCG yet</span>'
            : review && !sameAsLive ? '<span class="is-waiting">Your change shows after the next weekly run</span>' : '';
        const shown = review || p;
        const note = shown.note
            ? `“${esc(shown.note)}”`
            : `“${esc(sdcPlainNote(shown.hits || []))}” <span class="ac-faint">(the standard line, it has none of its own)</span>`;
        const usage = p.live ? `, in ${p.now}% of Side Decks now${p.before !== undefined ? ` and ${p.before}% before` : ''}` : '';
        return `
            <article class="ac-panel adm-item" id="sdc-card-${p.passcode}">
                ${sdcCardTop({ passcode: p.passcode, name: p.name, tag: esc(tag), lines: [`Stops: <strong>${esc((shown.hits || []).map(sdcHitLabel).join(', '))}</strong>${esc(usage)}`, note, state] })}
                <details class="adm-more" style="max-width:none">
                    <summary>Change its line or what it stops</summary>
                    <div class="adm-item">${sdcEditor(p.passcode, shown.hits, shown.note || '')}${sdcButtons(p.passcode, 'Save', 'Take off the pages')}</div>
                </details>
                ${review ? `<div class="ac-buttons">${undoButton(`sdcUndo(${p.passcode})`, 'Undo decision')}</div>` : ''}
            </article>`;
    }

    function renderCounters() {
        const { candidates, pool, ignore, reviews, tableMissing } = counterState;
        const reviewed = new Map(reviews.map(r => [Number(r.passcode), r]));
        const pending = candidates.filter(c => !reviewed.has(Number(c.passcode)));
        const sided = pending.filter(c => c.kind !== 'new');
        const fresh = pending.filter(c => c.kind === 'new');
        const notice = tableMissing ? noTable('014_side_counter_reviews.sql', 'approve or ignore') : '';

        $('tab-counters-pending').innerHTML = notice + (pending.length ? `
            ${sided.map(sdcCandidateCard).join('') || '<p class="ac-soft">No card that players side is waiting.</p>'}
            ${fresh.length ? `
            <details class="adm-group">
                <summary>${plural(fresh.length, 'new release')} whose text reads like an answer <span>(nobody sides ${fresh.length === 1 ? 'it' : 'them'} yet)</span></summary>
                <div class="adm-list">${fresh.map(sdcCandidateCard).join('')}</div>
            </details>` : ''}` : nothing('Nothing is waiting here.'));

        // On the pages: pool.json, plus approvals the weekly run hasn't applied yet; a card ignored here shows
        // under Ignored instead
        const ignoredHere = new Set(reviews.filter(r => r.status === 'ignored').map(r => Number(r.passcode)));
        const inPool = new Set(pool.map(p => Number(p.passcode)));
        const live = pool.filter(p => !ignoredHere.has(Number(p.passcode))).map(p => Object.assign({ live: true }, p));
        const waiting = reviews.filter(r => r.status === 'approved' && !inPool.has(Number(r.passcode)))
            .map(r => ({ passcode: r.passcode, name: r.cardname, hits: r.hits, note: r.note, live: false }));
        // Waiting ones first, then the ones that got in by themselves (no line of their own), then by use
        const rows = waiting.concat(live.sort((a, b) => (!!b.auto - !!a.auto) || (b.now - a.now) || a.name.localeCompare(b.name)));
        $('tab-counters-approved').innerHTML = rows.map(p => sdcPoolCard(p, reviewed.get(Number(p.passcode)) || null)).join('') || nothing('No cards on the pages.');

        // Ignored: decisions made here, then the hand-written list in rules.json (edited there)
        const approvedNames = new Set(reviews.filter(r => r.status === 'approved').map(r => r.cardname.toLowerCase()));
        const ignoredRows = reviews.filter(r => r.status === 'ignored').map(r => `
            <article class="ac-panel adm-item" id="sdc-card-${r.passcode}">
                ${sdcCardTop({
                    passcode: r.passcode, name: r.cardname, tag: 'Ignored here',
                    lines: [r.reason ? esc(r.reason) : '<span class="ac-faint">No reason given</span>',
                        inPool.has(Number(r.passcode)) ? '<span class="is-waiting">Taken off the pages on the next weekly run</span>' : '']
                })}
                <div class="ac-buttons">${undoButton(`sdcUndo(${r.passcode})`, 'Undo decision')}</div>
            </article>`);
        const byHand = Object.entries(ignore).filter(([name]) => !approvedNames.has(name.toLowerCase()));
        $('tab-counters-rejected').innerHTML = (ignoredRows.join('') || nothing('You haven’t ignored any cards here.')) + (byHand.length ? `
            <section class="ac-section" style="margin-top:16px">
                <h2>Ignored in rules.json</h2>
                <p class="ac-faint" style="margin-bottom:10px">Change these in <code>assets/data/side-deck-counters/rules.json</code>.</p>
                <ul>${byHand.map(([name, why]) => `<li class="ac-row"><span class="ac-row-text"><strong>${esc(name)}</strong><span>${esc(capital(why))}</span></span></li>`).join('')}</ul>
            </section>` : '');

        setTabCounts('counters', [pending.length, rows.length, ignoredRows.length + byHand.length]);
        setModeCount('counters', sided.length, sided.length ? `${sided.length} sided card${sided.length === 1 ? '' : 's'} to review (${fresh.length} new release${fresh.length === 1 ? '' : 's'} besides)` : '');
    }

    // The card a decision is about, from the queue or the pages
    function sdcFind(passcode) {
        const pc = Number(passcode);
        const c = counterState.candidates.find(x => Number(x.passcode) === pc) || counterState.pool.find(x => Number(x.passcode) === pc);
        if (c) return c;
        const r = counterState.reviews.find(x => Number(x.passcode) === pc);
        return r ? { passcode: r.passcode, name: r.cardname } : null;
    }

    window.sdcDecide = async function (passcode, status) {
        const c = sdcFind(passcode);
        if (!c) return;
        const row = { passcode: Number(c.passcode), cardname: c.name, status, hits: null, note: null, reason: null, reviewedon: new Date().toISOString() };
        if (status === 'approved') {
            row.hits = sdcReadHits(passcode);
            row.note = ((document.getElementById(`sdc-${passcode}-note`) || {}).value || '').trim();
            if (!row.hits.length) { say('Pick at least one thing it stops (or a Type or Attribute).', true); return; }
            if (!row.note) { say('Write the line readers see.', true); return; }
        } else {
            row.reason = ((document.getElementById(`sdc-${passcode}-reason`) || {}).value || '').trim() || null;
        }
        try {
            const { error } = await client().from(SDC_TABLE).upsert(row, { onConflict: 'passcode' });
            if (error) throw error;
            await loadCounterReviews();
            renderCounters();
            say(status === 'approved'
                ? `Saved ${c.name}: the Counters pop-up gets it after the next weekly run.`
                : `Ignored ${c.name}: it stays off the pages.`);
        } catch (error) {
            say(`That wasn’t saved: ${error.message}`, true);
        }
    };

    window.sdcUndo = async function (passcode) {
        const { error } = await client().from(SDC_TABLE).delete().eq('passcode', passcode);
        if (error) { say(`That wasn’t undone: ${error.message}`, true); return; }
        await loadCounterReviews();
        renderCounters();
        say('Decision undone: rules.json and the weekly run decide again.');
    };

    // ------------------------------------------------------------------
    // Bootstrap
    // ------------------------------------------------------------------
    async function init() {
        const session = await window.Auth.getSession().catch(() => null);
        if (!session) {
            window.location.replace('My-Replays.html'); // the account page has the sign-in buttons
            return;
        }
        if (!await window.Auth.isModerator()) {
            document.body.dataset.state = 'denied';
            return;
        }

        drawFrame();
        drawUser(session.user, await window.Auth.getProfile());
        document.body.dataset.state = 'in';
        $('adm-fold').addEventListener('click', toggleMenu);
        $('adm-log-out').addEventListener('click', () => window.Auth.signOut());
        window.addEventListener('hashchange', openAddress);
        openAddress();

        // Small files and tables: loaded now, so the menu says what's waiting
        // before a queue is opened.
        if (!deckReport.requested) loadDeckReport();
        if (!auditReport.requested) loadAuditReport();
        if (!searcherState.requested) loadSearchers();
        if (!counterState.requested) loadCounters();

        groups.combos = createModerationTabGroup({
            group: 'combos', table: 'combos', pkColumn: 'comboid',
            fetchRows: fetchCombos, renderCard: renderComboCard,
        });
        groups.links = createModerationTabGroup({
            group: 'links', table: 'archetypelinks', pkColumn: 'linkid',
            fetchRows: fetchLinks, renderCard: renderLinkCard,
        });
        groups.reasons = createModerationTabGroup({
            group: 'reasons', table: 'archetypelinkreasons', pkColumn: 'reasonid',
            fetchRows: fetchReasons, renderCard: renderReasonCard,
        });
        groups.sections = createModerationTabGroup({
            group: 'sections', table: 'pagesections', pkColumn: 'sectionid',
            fetchRows: fetchSections, renderCard: renderSectionCard,
            afterRenderTab: sectionsAfterRenderTab,
            approveFn: async (id) => {
                const { error } = await client().rpc('approve_pagesection', { p_sectionid: id });
                if (error) throw error;
            },
        });

        await Promise.all([
            groups.combos.init(), groups.links.init(), groups.reasons.init(), groups.sections.init(),
        ]);
    }

    document.addEventListener('DOMContentLoaded', init);
})();
