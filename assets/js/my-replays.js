/**
 * My account (pages/My-Replays.html): overview, replays, submissions, followed
 * decks, settings and the signed-out page. Styles: assets/css/my-account.css.
 *
 * Needs supabase-js, supabase-config.js, auth.js, text-utils.js,
 * follow-archetype.js, archetypes-index.js and account-shell.js.
 *
 * Which player is the user? A replay file doesn't say. Its player 0 is always
 * the one who went first, so "player 0 won" is not "the user won". The user's
 * seat comes from, in this order:
 *   1. replays.metadata.accountSeat, set when the user picks a side by hand;
 *   2. the names they duel under (prefs.names, or found by findMyNames());
 *   3. nothing: the duel is shown without a winner and the page asks.
 *
 * What the user sets here and has no column of its own is kept in the auth
 * user's metadata under "account" (see changePrefs):
 *   names    ["..."]             names they duel under, once they edited them
 *   uploads  "public"            who sees new uploads (Auth.publishNewReplay); private when absent
 *   seen     { archetypeid: "YYYY-MM-DD" }  newest cards seen of a followed deck
 *   done     ["s12", ...]        sent-back submissions they put away
 */
(function () {
    'use strict';

    const {
        icon, same, shortDate, monthYear, say,
        deckPage, deckUrl, emblem, sectionTitle,
        ownPicture, nameOf, picture, drawUser,
    } = window.AccountShell;

    const API = 'https://yrp-10714964039.europe-west1.run.app';
    const FILES = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/';
    const ANALYZER = 'Replay-Analyzer.html';
    const CARD_ART = 'https://images.ygoprodeck.com/images/cards_cropped/';

    const PANELS = ['overview', 'replays', 'submissions', 'followed', 'settings'];
    // The page's older addresses
    const OLD_PANELS = { home: 'overview', synergies: 'submissions', contributions: 'submissions' };
    // Wide enough for the list and the duel side by side (same width as in my-account.css)
    const SPLIT = window.matchMedia('(min-width: 1220px)');
    const FIRST_ROWS = 12;

    const HANDS = { god_hand: 'Perfect', good: 'Good', average: 'Average', brick: 'Brick', unplayable: 'Unplayable' };
    const KINDS = {
        guide: ['Combo guide', 'Combo guides'],
        section: ['Section edit', 'Section edits'],
        pairing: ['Pairing', 'Pairings'],
        reason: ['Explanation', 'Explanations'],
    };

    const state = {
        user: null, profile: null, prefs: {}, isMod: false,
        replays: [], duels: [], names: new Map(),
        subs: [], votes: null, follows: [],
        // loading, ready or failed
        load: { replays: 'loading', subs: 'loading', follows: 'loading', profile: 'loading' },
        panel: '', cur: '', listY: 0, cameFromList: false, scrollTo: '',
        filter: { q: '', result: 'all', order: 'all', deck: 'all' }, showAll: false,
        kind: 'all', showAllLive: false, open: new Set(),
        unfollowed: new Set(),
        favourite: null, settingsReady: false,
        guide: null,
    };

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    const $ = id => document.getElementById(id);
    const esc = window.escapeHtml;
    const db = () => window.Auth._getClient();
    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

    // "30 November 2026", for a release date without a time
    const longDate = ymd => new Date(`${ymd}T00:00:00Z`)
        .toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const today = () => new Date().toISOString().slice(0, 10);

    // Replace what's in an element without losing the keyboard's place in it
    function fill(el, html) {
        const key = el.contains(document.activeElement) ? document.activeElement.dataset.key : '';
        el.innerHTML = html;
        if (key) el.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    }

    // The text of a failed answer: the back end sends { error, details } or plain text
    async function reasonOf(response, fallback) {
        const text = await response.text().catch(() => '');
        try { return JSON.parse(text).error || fallback; } catch { return text || fallback; }
    }

    /** A yes-or-no question. With `typed`, the answer needs the word DELETE. */
    function ask({ title, text, go, danger = false, typed = false }) {
        const dialog = $('ac-ask'), button = $('ac-ask-go'), input = $('ac-ask-input');
        $('ac-ask-title').textContent = title;
        $('ac-ask-text').textContent = text;
        $('ac-ask-typed').hidden = !typed;
        button.textContent = go;
        button.className = `ac-button ${danger ? 'is-danger' : 'is-primary'}`;
        button.disabled = typed;
        input.value = '';
        input.oninput = () => { button.disabled = typed && input.value.trim() !== 'DELETE'; };
        dialog.returnValue = '';
        return new Promise(resolve => {
            dialog.onclose = () => resolve(dialog.returnValue === 'yes');
            dialog.showModal();
        });
    }

    // ------------------------------------------------------------------
    // Decks: their page, emblem and card art
    // ------------------------------------------------------------------

    const sameDeck = (a, b) => same(a) === same(b) || (!!deckPage(a) && deckPage(a) === deckPage(b));

    const deckCards = new Map();
    const deckArt = new Map();

    function cardsOf(name) {
        if (!deckCards.has(name)) {
            deckCards.set(name, db().rpc('get_archetype_cards', { archetype_name: name }).then(({ data }) => data || [], () => []));
        }
        return deckCards.get(name);
    }

    // The strongest monster that carries the deck's name, or else the strongest one it has
    function faceCard(cards, name) {
        const named = c => Number(same(c.cardname).includes(same(name)));
        return cards.filter(c => /Monster/.test(c.cardtype || '') && !/Token/.test(c.cardtype) && c.passcode)
            .sort((a, b) => named(b) - named(a) || (b.atk || 0) - (a.atk || 0) || (b.level || 0) - (a.level || 0))[0];
    }

    const artImage = code => (code ? `<img class="ac-art" src="${CARD_ART}${code}.jpg" alt="" decoding="async">` : '');

    // A place for a deck's picture: the emblem now, the card once we know which one
    const artSlot = (name, cls = '') => `<span class="${cls}"${name ? ` data-art="${esc(name)}"` : ''}>${emblem(name, 72)}${artImage(deckArt.get(name))}</span>`;

    function loadArt(root) {
        root.querySelectorAll('[data-art]').forEach(async slot => {
            const name = slot.dataset.art;
            if (deckArt.has(name)) return;
            const code = faceCard(await cardsOf(name), name)?.passcode || 0;
            deckArt.set(name, code);
            if (slot.isConnected && !slot.querySelector('.ac-art')) slot.insertAdjacentHTML('beforeend', artImage(code));
        });
    }

    // Every deck with a page, for the three "Deck name" fields
    let deckList = null;
    function allDecks() {
        deckList ||= db().from('archetypes').select('archetypeid, archetypename')
            .not('iconsvg', 'is', null).order('archetypename')
            .then(({ data, error }) => {
                if (error) throw error;
                return data || [];
            }).catch(e => { deckList = null; throw e; });
        return deckList;
    }

    /** Deck names under a text field. onPick gets { archetypeid, archetypename }, onEdit runs on typing. */
    function deckPicker(input, { onPick, onEdit }) {
        const list = document.createElement('ul');
        list.id = `${input.id}-list`;
        list.className = 'ac-picker-list';
        list.setAttribute('role', 'listbox');
        list.hidden = true;
        input.after(list);
        Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': list.id })
            .forEach(([k, v]) => input.setAttribute(k, v));

        let hits = [], at = -1;
        const close = () => {
            list.hidden = true;
            hits = [];
            at = -1;
            input.setAttribute('aria-expanded', 'false');
            input.removeAttribute('aria-activedescendant');
        };
        const point = i => {
            at = i;
            [...list.children].forEach((li, k) => {
                li.setAttribute('aria-selected', String(k === at));
                if (k === at) li.scrollIntoView({ block: 'nearest' });
            });
            if (at >= 0) input.setAttribute('aria-activedescendant', `${list.id}-${at}`);
        };
        const choose = i => {
            const deck = hits[i];
            close();
            if (deck) onPick(deck);
        };
        const note = text => { list.innerHTML = `<li class="is-note">${text}</li>`; };

        input.addEventListener('input', async () => {
            onEdit?.();
            const q = same(input.value);
            if (!q) return close();
            let decks;
            try { decks = await allDecks(); } catch { decks = null; }
            if (same(input.value) !== q) return;
            hits = (decks || []).filter(d => same(d.archetypename).includes(q))
                .sort((a, b) => same(b.archetypename).startsWith(q) - same(a.archetypename).startsWith(q)).slice(0, 8);
            if (hits.length) {
                list.innerHTML = hits.map((d, i) => `<li role="option" id="${list.id}-${i}" data-i="${i}" aria-selected="false">${emblem(d.archetypename, 28)}${esc(d.archetypename)}</li>`).join('');
            } else {
                note(decks ? 'No deck by that name' : 'The deck list didn’t load. Try again.');
            }
            list.hidden = false;
            input.setAttribute('aria-expanded', 'true');
            point(hits.length ? 0 : -1);
        });
        input.addEventListener('keydown', e => {
            if (list.hidden) return;
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                if (hits.length) point((at + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                choose(at);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
            }
        });
        input.addEventListener('blur', close);
        // pointerdown, so the field doesn't lose focus (and close the list) first
        list.addEventListener('pointerdown', e => {
            e.preventDefault();
        });
        list.addEventListener('click', e => {
            const li = e.target.closest('[data-i]');
            if (li) choose(Number(li.dataset.i));
        });
    }

    // ------------------------------------------------------------------
    // What the user set for their account
    // ------------------------------------------------------------------

    const readPrefs = user => {
        const kept = user?.user_metadata?.account;
        return kept && typeof kept === 'object' && !Array.isArray(kept) ? kept : {};
    };

    /** Save a change to the prefs. `change` gets the newest ones and returns the parts that differ. */
    async function changePrefs(change) {
        const { data } = await db().auth.getUser();
        const now = data?.user ? readPrefs(data.user) : state.prefs;
        const account = { ...now, ...change(now) };
        const { error } = await db().auth.updateUser({ data: { account } });
        if (error) throw error;
        state.prefs = account;
    }

    // ------------------------------------------------------------------
    // Duels, seen from the user's side
    // ------------------------------------------------------------------

    function playersOf(replay) {
        const names = replay.metadata?.playerNames;
        return Array.isArray(names) && names.length >= 2 ? [0, 1].map(i => String(names[i] ?? '').trim()) : ['', ''];
    }

    /**
     * The names a user duels under: any name of their account that a replay has, then the
     * name most replays share, again among the replays that are left. Someone who played
     * against one of those names is an opponent. Map of lower-case name -> name as written.
     */
    function findMyNames(replays, accountNames) {
        const duels = replays.map(playersOf).filter(([a, b]) => a && b && same(a) !== same(b));
        const mine = new Map();
        const known = new Set(accountNames.map(same).filter(Boolean));
        duels.flat().forEach(name => { if (known.has(same(name))) mine.set(same(name), name); });

        for (;;) {
            const foes = new Set(), left = [];
            duels.forEach(pair => {
                const [a, b] = pair.map(n => mine.has(same(n)));
                if (a !== b) foes.add(same(pair[a ? 1 : 0]));
                else if (!a) left.push(pair);
            });
            const [first, second] = countNames(left).filter(n => !foes.has(same(n.name)));
            const isClear = first && first.count >= 2 && first.count >= left.length / 2 && first.count !== second?.count;
            if (!isClear) return mine;
            mine.set(same(first.name), first.name);
        }
    }

    // [{ name, count }], the most frequent first
    function countNames(pairs) {
        const counts = new Map();
        pairs.forEach(pair => new Set(pair.filter(Boolean).map(same)).forEach(key => {
            const entry = counts.get(key) || { name: pair.find(n => same(n) === key), count: 0 };
            entry.count++;
            counts.set(key, entry);
        }));
        return [...counts.values()].sort((a, b) => b.count - a.count);
    }

    function seatOf(replay) {
        const picked = replay.metadata?.accountSeat;
        if (picked === 0 || picked === 1) return picked;
        const [a, b] = playersOf(replay);
        const [isA, isB] = [a, b].map(n => state.names.has(same(n)));
        if (isA !== isB) return isA ? 0 : 1;
        // Both names are theirs: a duel against themselves
        return isA && same(a) !== same(b) ? 0 : null;
    }

    function decksOf(meta, player) {
        const list = meta.archetypes?.[`player${player + 1}`];
        if (Array.isArray(list) && list.length) return list.filter(Boolean);
        // Older rows only have the decks of the player who went first
        return player === 0 && meta.archetype ? String(meta.archetype).split(', ') : [];
    }

    function duelOf(replay) {
        const meta = replay.metadata || {};
        const seat = seatOf(replay);
        const me = seat ?? 0, foe = 1 - me;
        const names = playersOf(replay);
        const winner = meta.winner?.player === 0 || meta.winner?.player === 1 ? meta.winner.player : null;
        const decks = [me, foe].map(p => decksOf(meta, p));
        const pair = key => [me, foe].map(p => meta[key]?.[`player${p + 1}`] ?? null);
        return {
            id: String(replay.replayid), replay, seat, winner,
            deck: decks[0][0] || '', foeDeck: decks[1][0] || '', decks,
            name: names[me], foe: names[foe], hasNames: names.some(Boolean),
            won: seat === null || winner === null ? null : winner === seat,
            first: seat === null ? null : seat === 0,
            turns: meta.winner?.turnsToWin || null, otk: !!meta.winner?.isOTK,
            hands: pair('handQuality'), summons: pair('summons'),
            tags: [...new Set(Array.isArray(meta.tags) ? meta.tags : [])],
            date: shortDate(replay.createdon), isPublic: replay.visibility === 'public',
        };
    }

    // The names we look for, and every duel again from the user's side
    function readDuels() {
        const meta = state.user?.user_metadata || {};
        const ownNames = [state.profile?.displayname, meta.user_name, meta.preferred_username, meta.full_name, meta.name, meta.custom_claims?.global_name];
        state.names = Array.isArray(state.prefs.names)
            ? new Map(state.prefs.names.map(n => [same(n), n]))
            : findMyNames(state.replays, ownNames);
        state.duels = state.replays.map(duelOf);
    }

    // Wins, over the duels that have a winner
    function record(duels) {
        const done = duels.filter(d => d.won !== null);
        const wins = list => list.filter(d => d.won).length;
        const first = done.filter(d => d.first), second = done.filter(d => !d.first);
        return { done, n: done.length, won: wins(done), first: first.length, wonFirst: wins(first), second: second.length, wonSecond: wins(second) };
    }

    // [{ name, duels, ...record }], the most played first
    function myDecks() {
        const byDeck = new Map();
        state.duels.filter(d => d.seat !== null && d.deck).forEach(d => {
            if (!byDeck.has(d.deck)) byDeck.set(d.deck, []);
            byDeck.get(d.deck).push(d);
        });
        return [...byDeck].map(([name, duels]) => ({ name, duels, ...record(duels) })).sort((a, b) => b.duels.length - a.duels.length);
    }

    const unknownDuels = () => state.duels.filter(d => d.seat === null && d.hasNames);

    // ------------------------------------------------------------------
    // Pieces used on more than one page
    // ------------------------------------------------------------------

    const mark = won => (won === null
        ? '<span class="ac-mark is-open"><span aria-hidden="true">?</span><span class="ac-sr">Result unknown.</span></span>'
        : `<span class="ac-mark${won ? ' is-won' : ''}"><span aria-hidden="true">${won ? 'W' : 'L'}</span><span class="ac-sr">${won ? 'Won.' : 'Lost.'}</span></span>`);

    // Results, the newest on the right
    const strip = (duels, style) => `<div class="ac-strip" style="${style}" aria-hidden="true">${[...duels].reverse().map(d => `<i${d.won ? ' class="is-won"' : ''}></i>`).join('')}</div>`;

    const versus = d => `${esc(d.deck || 'Unknown deck')} against ${esc(d.foeDeck || 'an unknown deck')}`;

    function waiting(part, what) {
        if (state.load[part] === 'failed') {
            return `<p class="ac-lead">Your ${what} didn’t load. <button type="button" class="ac-link" data-act="reload">Try again</button></p>`;
        }
        return `<p class="ac-lead" role="status">Loading your ${what}…</p>`;
    }

    const linkTo = (label, href, more = '') => `<a class="ac-link" href="${esc(href)}" ${more}>${label}${icon('right', 'is-small')}</a>`;
    const nameButtons = names => names.map(n => `<button type="button" class="ac-button" data-act="my-name" data-name="${esc(n.name)}">${esc(n.name)}${n.count > 1 ? `<span class="ac-faint">${n.count} duels</span>` : ''}</button>`).join('');

    // ------------------------------------------------------------------
    // Overview
    // ------------------------------------------------------------------

    function drawOverview() {
        const el = $('panel-overview');
        if (state.load.replays !== 'ready') {
            el.innerHTML = `<h1>Overview</h1>${waiting('replays', 'duels')}`;
            return;
        }
        const news = `<section><div class="ac-head"><h2>New for you</h2></div>${drawNews()}</section>`;
        if (!state.duels.length) {
            fill(el, `<h1>No duels yet</h1>
                <p class="ac-lead">Upload an EDOPro replay (a .yrpX file from its “replay” folder). It’s saved here with the result, both decks and how the opening hands looked, and you can watch it move by move.</p>
                <p class="ac-section"><button type="button" class="ac-button is-primary ac-upload" data-act="upload">${icon('up')}<span class="ac-upload-label">Upload a replay</span></button></p>
                <div class="ac-section">${news}</div>`);
            return;
        }

        const all = record(state.duels), decks = myDecks();
        fill(el, `
            <h1>${all.n ? `${plural(all.won, 'win')} in ${plural(all.n, 'duel')}` : plural(state.duels.length, 'replay')}</h1>
            ${favouriteLine(decks)}
            ${drawAskName()}
            ${all.n ? drawForm(all) : ''}
            <div class="ac-columns">
                <section>
                    <div class="ac-head"><h2>Last duels</h2>${linkTo(state.duels.length > 5 ? `All ${state.duels.length} replays` : 'Replays', '#replays')}</div>
                    <ul class="ac-duels">${state.duels.slice(0, 5).map(lastDuel).join('')}</ul>
                </section>
                ${news}
            </div>
            ${decks.length ? drawDecks(decks) : ''}`);
    }

    function favouriteLine([top, next]) {
        if (!top?.n) return '';
        if (top.duels.length === 1 || (next && next.duels.length === top.duels.length)) return '';
        return `<p class="ac-lead">${esc(top.name)} is the deck you play most, with ${plural(top.won, 'win')} in ${plural(top.n, 'duel')}.</p>`;
    }

    function drawForm(all) {
        const shown = all.done.slice(0, 40);
        const left = state.duels.length - all.n - unknownDuels().length;
        const big = (won, of, label) => (of ? `<p><b>${won} <span>of ${of}</span></b>won going ${label}</p>` : `<p><b><span>None yet</span></b>going ${label}</p>`);
        return `<section class="ac-panel ac-form" aria-label="Results">
            <div class="ac-form-strip">
                ${strip(shown, '--h:56px;--g:5px')}
                <p class="ac-faint ac-form-ends">${shown.length > 1 ? `<span>${shown.at(-1).date}</span>` : ''}<span>Tall bars are wins</span><span>${shown[0].date}</span></p>
                ${left > 0 ? `<p class="ac-faint">${plural(left, 'replay')} without a winner ${left === 1 ? 'isn’t' : 'aren’t'} counted.</p>` : ''}
            </div>
            <div class="ac-bigs">${big(all.wonFirst, all.first, 'first')}${big(all.wonSecond, all.second, 'second')}</div>
        </section>`;
    }

    // Which player is the user? Asked when no name is known; a line when a few duels have none of theirs.
    function drawAskName() {
        const open = unknownDuels();
        if (!open.length) return '';
        if (state.names.size) {
            return `<p class="ac-soft ac-section">${plural(open.length, 'replay')} ${open.length === 1 ? 'has' : 'have'} none of your names in ${open.length === 1 ? 'it' : 'them'}, so ${open.length === 1 ? 'it isn’t' : 'they aren’t'} counted. ${linkTo('Check your names', '#settings', 'data-act="go-names"')}</p>`;
        }
        return `<section class="ac-panel ac-ask" aria-labelledby="ov-ask">
            <h2 id="ov-ask">Which player are you?</h2>
            <p class="ac-soft">A replay file doesn’t say. Pick your name, and your wins and decks are counted from your side.</p>
            <div class="ac-buttons">${nameButtons(countNames(open.map(d => [d.name, d.foe])).slice(0, 6))}</div>
        </section>`;
    }

    function lastDuel(d) {
        const facts = [d.seat === null ? [d.name, d.foe].filter(Boolean).map(esc).join(' and ') : esc(d.foe), d.turns && plural(d.turns, 'turn'), d.first !== null && `went ${d.first ? 'first' : 'second'}`];
        return `<li><a class="ac-row" href="#replays/${esc(d.id)}">${mark(d.won)}${emblem(d.deck)}<span class="ac-row-text"><strong>${versus(d)}</strong><span>${facts.filter(Boolean).join(', ')}<b class="ac-only-phone">, ${d.date}</b></span></span><span class="ac-row-end">${d.date}</span></a></li>`;
    }

    function drawDecks(decks) {
        const of = (won, n) => (n ? `${won} of ${n}` : 'None yet');
        return `<section class="ac-section">
            <h2>Your decks</h2>
            <table class="ac-table">
                <thead><tr><th scope="col">Deck</th><th scope="col">Won</th><th scope="col" class="is-wide">Going first</th><th scope="col" class="is-wide">Going second</th><th scope="col">Results<span class="is-wide">, newest on the right</span></th><th scope="col" class="is-wide is-end">Last upload</th></tr></thead>
                <tbody>${decks.map(d => `<tr>
                    <th scope="row"><a class="ac-named" href="#replays" data-act="see-deck" data-deck="${esc(d.name)}">${emblem(d.name)}<span>${esc(d.name)}</span></a></th>
                    <td class="is-strong">${of(d.won, d.n)}</td>
                    <td class="is-wide">${of(d.wonFirst, d.first)}</td>
                    <td class="is-wide">${of(d.wonSecond, d.second)}</td>
                    <td>${d.n ? strip(d.done.slice(0, 12), '--h:20px;--g:3px;--w:10px') : ''}</td>
                    <td class="is-wide is-end">${d.duels[0].date}</td>
                </tr>`).join('')}</tbody>
            </table>
        </section>`;
    }

    function drawNews() {
        const item = (deck, title, text, href) => `<li><a class="ac-row" href="${href}">${emblem(deck)}<span class="ac-row-text"><strong>${title}</strong><span>${text}</span></span>${icon('right', 'is-small')}</a></li>`;
        const news = [
            ...sentBack().map(s => item(s.deck, `Your ${KINDS[s.kind][0].toLowerCase()} was sent back`, `${esc(s.deck)}, “${esc(s.title)}”`, '#submissions')),
            ...newlyLive().map(s => item(s.deck, `Your ${KINDS[s.kind][0].toLowerCase()} is live`, `${esc(s.deck)}, “${esc(s.title)}”`, '#submissions')),
            ...newDecks().map(f => item(f.name, `New ${esc(f.name)} cards`, releaseText(f), '#followed')),
        ];
        if (news.length) return `<ul>${news.slice(0, 5).join('')}</ul>`;
        if (state.load.subs === 'loading' || state.load.follows === 'loading') return '<p class="ac-soft">Loading…</p>';
        return `<p class="ac-soft">${state.follows.length ? 'Nothing new. Cards for the decks you follow and answers from moderators show up here.' : 'Follow a deck, and you’ll see it here when it gets new cards.'}</p>${linkTo(state.follows.length ? 'Followed decks' : 'Follow a deck', '#followed')}`;
    }

    // ------------------------------------------------------------------
    // Replays
    // ------------------------------------------------------------------

    function filtered() {
        const { result, order, deck } = state.filter, q = same(state.filter.q);
        return state.duels.filter(d => (result === 'all' || d.won === (result === 'won'))
            && (order === 'all' || d.first === (order === 'first'))
            && (deck === 'all' || (d.seat !== null && d.deck === deck))
            && (!q || [...d.decks.flat(), d.name, d.foe, ...d.tags].join(' ').toLowerCase().includes(q)));
    }

    function drawReplays() {
        const isReady = state.load.replays === 'ready', isEmpty = isReady && !state.duels.length;
        $('rp-filters').hidden = $('rp-decks').hidden = $('rp-split').hidden = !isReady || isEmpty;
        if (!isReady || isEmpty) {
            $('rp-summary').innerHTML = isEmpty ? 'None yet. Upload an EDOPro replay (a .yrpX file) and it’s saved here.' : waiting('replays', 'replays');
            return;
        }

        // "Went first" shortens to "First" on phones
        const went = '<span class="ac-pill-word">Went </span>';
        const pills = (key, options) => options.map(([value, label]) => `<button type="button" data-act="filter" data-by="${key}" data-value="${value}" data-key="${key}-${value}" aria-pressed="${state.filter[key] === value}">${label}</button>`).join('');
        fill($('rp-result'), pills('result', [['all', 'All'], ['won', 'Won'], ['lost', 'Lost']]));
        fill($('rp-order'), pills('order', [['all', 'Either'], ['first', `${went}<span class="ac-pill-cap">first</span>`], ['second', `${went}<span class="ac-pill-cap">second</span>`]]));
        const decks = myDecks();
        const chip = (value, label, count) => `<button type="button" class="ac-chip" data-act="filter" data-by="deck" data-value="${esc(value)}" data-key="deck-${esc(value)}" aria-pressed="${state.filter.deck === value}">${value === 'all' ? '' : emblem(value, 24)}${esc(label)}<span class="ac-chip-count">${count}</span></button>`;
        $('rp-decks').hidden = decks.length < 2;
        fill($('rp-decks'), chip('all', 'All decks', state.duels.length) + decks.map(d => chip(d.name, d.name, d.duels.length)).join(''));

        const hits = filtered(), won = hits.filter(d => d.won).length;
        $('rp-summary').textContent = `${hits.length === state.duels.length ? plural(hits.length, 'duel') : `${hits.length} of ${plural(state.duels.length, 'duel')}`}, ${won} won`;

        // The duel next to the list is always one that's in it
        if (SPLIT.matches && hits.length && !hits.some(d => d.id === state.cur)) state.cur = hits[0].id;
        const rows = state.showAll ? hits : hits.slice(0, FIRST_ROWS);
        fill($('rp-list'), rows.map(duelRow).join(''));
        $('rp-head').hidden = !hits.length;
        const older = hits.length - rows.length;
        fill($('rp-foot'), !hits.length
            ? '<p class="ac-none">No duels match. <button type="button" class="ac-link" data-act="clear-filters">Clear the filters</button></p>'
            : older ? `<button type="button" class="ac-button ac-more" data-act="show-all">Show ${plural(older, 'older duel')}</button>` : '');
        drawCard();
    }

    function duelRow(d) {
        const isOn = SPLIT.matches && d.id === state.cur;
        const who = d.seat === null ? [d.name, d.foe].filter(Boolean).join(', ') : d.foe;
        return `<li><a class="ac-duel" href="#replays/${esc(d.id)}" data-act="pick-duel" data-id="${esc(d.id)}" data-key="duel-${esc(d.id)}"${isOn ? ' aria-current="true"' : ''}>
            ${mark(d.won)}
            <span class="ac-duel-decks">${emblem(d.deck)}<span><strong>${esc(d.deck || 'Unknown deck')}</strong>against ${esc(d.foeDeck || 'an unknown deck')}</span></span>
            <span class="ac-duel-who">${esc(who)}</span>
            <span class="ac-duel-went">${d.first === null ? '' : `<span class="ac-went-word">went </span>${d.first ? 'First' : 'Second'}`}</span>
            <span class="ac-duel-turns">${d.turns ? `${d.turns}<span class="ac-sr"> turns</span>` : ''}</span>
            <span class="ac-duel-date">${d.date}${d.isPublic ? `<svg class="ac-icon is-small" role="img" aria-label="Public"><use href="#i-eye"/></svg>` : ''}</span>
        </a></li>`;
    }

    const duelNow = () => state.duels.find(d => d.id === state.cur) || null;

    function headline(d) {
        const foe = esc(d.foe || 'your opponent'), turn = d.turns ? ` on turn ${d.turns}` : '';
        if (d.won !== null) return d.won ? `You beat ${foe}${turn}` : `${d.foe ? esc(d.foe) : 'Your opponent'} beat you${turn}`;
        if (d.seat === null && d.hasNames) {
            const winner = d.winner === null ? '' : [d.name, d.foe][d.winner];
            return winner ? `${esc(winner)} beat ${esc([d.foe, d.name][d.winner])}${turn}` : `${esc(d.name)} against ${esc(d.foe)}`;
        }
        return d.seat === null ? 'One of your duels' : `You against ${foe}`;
    }

    function drawCard() {
        const el = $('rp-card'), d = duelNow();
        el.hidden = !d;
        if (!d) return;
        const lost = side => (d.winner !== null && d.winner !== (side === 0 ? d.seat ?? 0 : 1 - (d.seat ?? 0)) ? 'has-lost' : '');
        const deckText = list => esc(list.filter(n => /^[^a-z]/.test(n)).slice(0, 2).join(' and ') || list[0] || 'an unknown deck');
        const isSeated = d.seat !== null, { replay } = d;
        const row = (label, values) => (values.every(v => v === null || v === undefined) ? '' : `<tr><th scope="row">${label}</th>${values.map(v => `<td>${v ?? 'Unknown'}</td>`).join('')}</tr>`);
        const facts = [
            row('Went', isSeated ? (d.first ? ['First', 'Second'] : ['Second', 'First']) : ['First', 'Second']),
            row('Opening hand', d.hands.map(h => (h ? HANDS[h.verdict] : null))),
            row('Hand traps drawn', d.hands.map(h => h?.handTraps ?? null)),
            row('Special Summons', d.summons),
        ].join('');
        const guides = [d.deck, d.foeDeck].filter((n, i, all) => deckUrl(n) && !all.slice(0, i).some(o => sameDeck(o, n)));

        fill(el, `
            <button type="button" class="ac-square ac-back" data-act="back" data-key="back" aria-label="Back to all replays">${icon('left')}</button>
            <div class="ac-versus">${artSlot(d.deck, lost(0))}${artSlot(d.foeDeck, lost(1))}</div>
            <div class="ac-card-body">
                <h2 tabindex="-1" id="rp-title">${headline(d)}</h2>
                <p class="ac-faint">${deckText(d.decks[0])} against ${deckText(d.decks[1])}, uploaded ${d.date}${d.otk ? '. Won in one turn' : ''}</p>
                ${replay.gcsjsonpath
                    ? `<button type="button" class="ac-button is-primary ac-watch" data-act="watch" data-key="watch">${icon('play')}Watch the duel</button>`
                    : '<p class="ac-soft ac-hint">This one was saved without its analysis, so it can’t be played here. Upload the file again to watch it.</p>'}
                ${isSeated || !d.hasNames ? '' : `<div class="ac-which"><strong>Which player are you?</strong><div class="ac-buttons">${[d.name, d.foe].map((n, i) => `<button type="button" class="ac-button" data-act="my-side" data-side="${i}">${esc(n || `Player ${i + 1}`)}</button>`).join('')}</div></div>`}
                <table class="ac-facts">
                    <thead><tr><th scope="col"><span class="ac-sr">Fact</span></th><th scope="col">${isSeated ? 'You' : esc(d.name || 'Player 1')}</th><th scope="col">${esc(d.foe || (isSeated ? 'Opponent' : 'Player 2'))}</th></tr></thead>
                    <tbody>${facts}</tbody>
                </table>
                ${d.tags.length ? `<p class="ac-line"><span><span class="ac-faint">Moments:</span> ${d.tags.map(esc).join(', ')}</span></p>` : ''}
                ${guides.length ? `<p class="ac-line is-tight"><span class="ac-faint">Deck pages</span><span class="ac-pages">${guides.map(n => `<a class="ac-link" href="${esc(deckUrl(n))}">${esc(n)}</a>`).join('')}</span></p>` : ''}
                <div class="ac-line"><span id="rp-sees">Who can see it</span><div class="ac-segment" role="group" aria-labelledby="rp-sees">${[['private', 'Private'], ['public', 'Public']].map(([v, l]) => `<button type="button" data-act="who-sees" data-value="${v}" data-key="sees-${v}" aria-pressed="${(d.isPublic ? 'public' : 'private') === v}">${l}</button>`).join('')}</div></div>
                <div class="ac-actions">
                    ${guideAction(d)}
                    ${replay.gcsrawpath ? `<button type="button" class="ac-link" data-act="pdf" data-key="pdf">${icon('down', 'is-small')}<span>Download PDF</span></button>` : ''}
                    <button type="button" class="ac-link" data-act="delete-one" data-key="delete-one">${icon('trash', 'is-small')}Delete</button>
                </div>
                ${isSeated && d.hasNames ? `<div class="ac-line is-tight"><span class="ac-faint">Are you ${d.foe ? esc(d.foe) : 'the other player'}?</span><button type="button" class="ac-link" data-act="swap" data-key="swap">${icon('swap', 'is-small')}Swap sides</button></div>` : ''}
            </div>`);
        loadArt(el);
    }

    // Sharing the duel as a combo guide, or how that's going
    function guideAction(d) {
        const guide = newestGuide(d.id);
        if (guide && guide.status !== 'superseded') {
            const text = {
                pending: 'Combo guide waiting for a moderator',
                approved: guide.score ? `Live as a combo guide, ${signed(guide.score)} ${Math.abs(guide.score) === 1 ? 'vote' : 'votes'}` : 'Live as a combo guide',
                rejected: 'Combo guide sent back, read why',
            }[guide.status] || 'Combo guide';
            return `<a class="ac-link" href="#submissions" data-key="guide">${icon('send', 'is-small')}${text}</a>`;
        }
        return d.replay.gcsjsonpath ? `<button type="button" class="ac-link" data-act="share-guide" data-key="guide">${icon('send', 'is-small')}Share as a combo guide</button>` : '';
    }

    // ------------------------------------------------------------------
    // Submissions: combo guides, section edits, pairings and explanations
    // ------------------------------------------------------------------

    const signed = n => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0');
    const total = votes => (votes || []).reduce((sum, v) => sum + v.value, 0);
    const pairText = l => [l?.a1, l?.a2].map(a => a?.archetypename || 'a deck').join(' with ');
    const newestGuide = replayid => state.subs.find(s => s.kind === 'guide' && String(s.replayid) === replayid);

    // "card-azamina-debtors" -> "Azamina Debtors", for section edits saved without a title
    async function loadSubmissions() {
        const uid = state.user.id;
        const PAIR = 'linkid, a1:archetypes!archetypelinks_archetypeid1_fkey(archetypename), a2:archetypes!archetypelinks_archetypeid2_fkey(archetypename)';
        const answers = await Promise.all([
            db().from('combos').select('comboid, replayid, title, description, status, modnotes, createdon, archetypeid, archetypes!combos_archetypeid_fkey(archetypename), combovotes(value)').eq('userid', uid),
            db().from('pagesections').select('sectionid, sectionkey, title, status, modnotes, createdon, archetypeid, archetypes!pagesections_archetypeid_fkey(archetypename)').eq('userid', uid),
            db().from('archetypelinks').select(`${PAIR}, status, modnotes, createdon, archetypelinkvotes(value)`).eq('submittedby', uid),
            db().from('archetypelinkreasons').select(`reasonid, linkid, body, status, modnotes, createdon, archetypelinkreasonvotes(value), archetypelinks!archetypelinkreasons_linkid_fkey(${PAIR})`).eq('userid', uid),
        ]);
        const failed = answers.find(a => a.error);
        if (failed) throw failed.error;
        const [guides, sections, pairings, reasons] = answers.map(a => a.data || []);
        const base = r => ({ status: r.status, note: r.modnotes, created: r.createdon });
        // `about` is the same for two tries at the same thing
        state.subs = [
            ...guides.map(r => ({ ...base(r), key: `c${r.comboid}`, kind: 'guide', about: `replay ${r.replayid}`, id: r.comboid, title: r.title || 'Combo guide', deck: r.archetypes?.archetypename || '', score: total(r.combovotes), replayid: r.replayid, text: r.description, archetypeid: r.archetypeid })),
            ...sections.map(r => ({ ...base(r), key: `s${r.sectionid}`, kind: 'section', about: `${r.archetypeid} ${r.sectionkey}`, id: r.sectionid, title: sectionTitle(r), deck: r.archetypes?.archetypename || '', score: null })),
            ...pairings.map(r => ({ ...base(r), key: `p${r.linkid}`, kind: 'pairing', about: '', id: r.linkid, title: pairText(r), deck: r.a1?.archetypename || '', score: total(r.archetypelinkvotes) })),
            ...reasons.map(r => ({ ...base(r), key: `r${r.reasonid}`, kind: 'reason', about: `link ${r.linkid}`, id: r.reasonid, title: pairText(r.archetypelinks), deck: r.archetypelinks?.a1?.archetypename || '', score: total(r.archetypelinkreasonvotes), text: r.body })),
        ].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
    }

    // Votes on what others sent in, read when the page is first opened
    async function loadVotes() {
        if (state.votes) return;
        state.votes = [];
        const uid = state.user.id;
        const PAIR = 'a1:archetypes!archetypelinks_archetypeid1_fkey(archetypename), a2:archetypes!archetypelinks_archetypeid2_fkey(archetypename)';
        const [pairs, reasons] = (await Promise.all([
            db().from('archetypelinkvotes').select(`linkid, value, createdon, archetypelinks!archetypelinkvotes_linkid_fkey(${PAIR})`).eq('userid', uid),
            db().from('archetypelinkreasonvotes').select(`reasonid, value, createdon, archetypelinkreasons!archetypelinkreasonvotes_reasonid_fkey(body, archetypelinks!archetypelinkreasons_linkid_fkey(${PAIR}))`).eq('userid', uid),
        ])).map(a => a.data || []);
        const own = new Set(state.subs.map(s => s.key));
        state.votes = [
            ...pairs.filter(v => !own.has(`p${v.linkid}`)).map(v => ({ up: v.value > 0, created: v.createdon, text: pairText(v.archetypelinks) })),
            ...reasons.filter(v => v.archetypelinkreasons && !own.has(`r${v.reasonid}`)).map(v => ({ up: v.value > 0, created: v.createdon, text: `an explanation of ${pairText(v.archetypelinkreasons.archetypelinks)}`, quote: v.archetypelinkreasons.body })),
        ].sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
    }

    // Sent back, not put away, and not already sent again
    const isAnswered = s => (state.prefs.done || []).includes(s.key)
        || state.subs.some(o => o.kind === s.kind && s.about && o.about === s.about && Date.parse(o.created) > Date.parse(s.created));
    const sentBack = () => state.subs.filter(s => s.status === 'rejected' && !isAnswered(s));

    // What was already live the last time the user opened this page, on this device
    const LIVE_KEY = 'nexus_account_live';
    function readLive() {
        try { return JSON.parse(localStorage.getItem(LIVE_KEY) || '{}')[state.user.id] || null; } catch { return null; }
    }
    function keepLive() {
        try {
            const keys = state.subs.filter(s => s.status === 'approved').map(s => s.key);
            localStorage.setItem(LIVE_KEY, JSON.stringify({ [state.user.id]: keys }));
        } catch { /* storage unavailable */ }
    }
    function newlyLive() {
        const known = readLive();
        return known ? state.subs.filter(s => s.status === 'approved' && !known.includes(s.key)) : [];
    }

    function drawSubmissions() {
        const el = $('panel-submissions');
        const top = '<h1>Submissions</h1><p class="ac-lead">Combo guides, section edits and deck pairings you sent in. A moderator reads each one before it goes live.</p>';
        if (state.load.subs !== 'ready') {
            el.innerHTML = `<h1>Submissions</h1>${waiting('subs', 'submissions')}`;
            return;
        }
        if (!state.subs.length) {
            fill(el, `${top}
                <section class="ac-section"><h2>Nothing sent in yet</h2>
                <ul class="ac-why">
                    <li>${icon('play')}<span class="ac-soft"><strong>Share a combo guide</strong>Open one of your <a href="#replays">replays</a> and choose “Share as a combo guide”.</span></li>
                    <li>${icon('send')}<span class="ac-soft"><strong>Improve a deck page</strong>Use [suggest edit] next to a section of any deck page.</span></li>
                    <li>${icon('star')}<span class="ac-soft"><strong>Pair two decks</strong>“Pairs Well With” on a deck page takes suggestions and explanations.</span></li>
                </ul></section>${drawVotes()}`);
            return;
        }

        const of = kind => state.subs.filter(s => kind === 'all' || s.kind === kind);
        const chip = (kind, label) => (of(kind).length ? `<button type="button" class="ac-chip" data-act="kind" data-kind="${kind}" data-key="kind-${kind}" aria-pressed="${state.kind === kind}">${label}<span class="ac-chip-count">${of(kind).length}</span></button>` : '');
        const shown = of(state.kind);
        const back = sentBack().filter(s => shown.includes(s));
        const pending = shown.filter(s => s.status === 'pending');
        const live = shown.filter(s => s.status === 'approved');
        const replaced = shown.filter(s => s.status === 'superseded');
        const earlier = shown.filter(s => s.status === 'rejected' && isAnswered(s));

        fill(el, `${top}
            <div class="ac-chips ac-section" style="margin-top:20px" role="group" aria-label="Kind">${chip('all', 'Everything')}${Object.entries(KINDS).map(([k, [, many]]) => chip(k, many)).join('')}</div>
            ${back.length ? `<section class="ac-section"><h2 style="margin-bottom:12px">Sent back to you</h2>${back.map(drawSentBack).join('')}</section>` : ''}
            ${pending.length ? `<section class="ac-section"><h2 style="margin-bottom:10px">Waiting for a moderator</h2><ul>${pending.map(drawPending).join('')}</ul></section>` : ''}
            ${live.length || replaced.length ? drawLive(live, replaced) : ''}
            <div class="ac-section">
                ${earlier.length ? `<details class="ac-details" data-open="earlier"${state.open.has('earlier') ? ' open' : ''}><summary>Sent back earlier (${earlier.length})</summary><ul>${earlier.map(s => `<li class="ac-row">${emblem(s.deck)}<span class="ac-row-text"><strong>${esc(s.title)}</strong><span>${KINDS[s.kind][0]}, sent ${shortDate(s.created)}${s.note ? `. “${esc(s.note)}”` : ''}</span></span></li>`).join('')}</ul></details>` : ''}
                ${drawVotes()}
            </div>`);
    }

    const placeText = s => (s.kind === 'section' ? `Section edit on the ${esc(s.deck)} page`
        : s.kind === 'guide' ? `Combo guide for ${esc(s.deck)}` : s.kind === 'pairing' ? 'Pairing' : 'Explanation of why they fit');

    function drawSentBack(s) {
        const url = deckUrl(s.deck);
        const canShare = s.kind === 'guide' && state.duels.some(d => d.id === String(s.replayid));
        return `<article class="ac-panel ac-sent-back">
            <div>${emblem(s.deck, 44)}<div><h3>${esc(s.title)}</h3><p class="ac-soft">${placeText(s)}</p><p class="ac-faint">Sent ${shortDate(s.created)}</p></div></div>
            <div>
                <p class="ac-faint">The moderator’s note</p>
                <p class="ac-mod-note">${s.note ? `“${esc(s.note)}”` : 'They didn’t leave one.'}</p>
                <div class="ac-buttons">
                    ${canShare ? `<button type="button" class="ac-button is-primary" data-act="share-again" data-sub="${s.key}">Edit and send again</button>` : url ? `<a class="ac-button is-primary" href="${esc(url)}">Open the ${esc(s.deck)} page</a>` : ''}
                    ${s.kind === 'section' || s.kind === 'reason' ? `<button type="button" class="ac-button" data-act="copy-text" data-sub="${s.key}">${icon('copy')}Copy your text</button>` : ''}
                    <button type="button" class="ac-button" data-act="put-away" data-sub="${s.key}">Put away</button>
                </div>
                ${s.kind === 'section' && url ? '<p class="ac-hint">To send a better version, use [suggest edit] next to that section.</p>' : ''}
            </div>
        </article>`;
    }

    function drawPending(s) {
        const duel = s.kind === 'guide' && state.duels.find(d => d.id === String(s.replayid));
        const url = duel ? `#replays/${duel.id}` : deckUrl(s.deck);
        const from = duel ? ` from your duel with ${esc(duel.foe || 'an opponent')}` : '';
        return `<li class="ac-row">${emblem(s.deck, 36)}<span class="ac-row-text"><strong>${esc(s.title)}</strong><span>${placeText(s)}${from}, sent ${shortDate(s.created)}</span></span>${url ? `<a class="ac-link" href="${esc(url)}" aria-label="View ${esc(s.title)}">View</a>` : ''}</li>`;
    }

    function drawLive(live, replaced) {
        const rows = state.showAllLive ? live : live.slice(0, FIRST_ROWS);
        const votes = s => (s.score === null ? '<span class="ac-faint">No voting</span>' : signed(s.score));
        return `<section class="ac-section">
            <h2>Live on the site</h2>
            ${live.length ? `<table class="ac-table">
                <thead><tr><th scope="col">Title</th><th scope="col" class="is-wide">Kind</th><th scope="col" class="is-end">Votes</th><th scope="col" class="is-wide is-end">Sent</th></tr></thead>
                <tbody>${rows.map(s => {
                    const url = deckUrl(s.deck), inside = `${emblem(s.deck)}<span>${esc(s.title)}<span class="ac-under">${KINDS[s.kind][0]}${s.kind === 'section' ? `, ${esc(s.deck)}` : ''}</span></span>`;
                    return `<tr><th scope="row">${url ? `<a class="ac-named" href="${esc(url)}${s.kind === 'guide' ? '#community-combos' : ''}">${inside}</a>` : `<span class="ac-named">${inside}</span>`}</th>
                        <td class="is-wide">${s.kind === 'section' ? `Section edit, ${esc(s.deck)}` : KINDS[s.kind][0]}</td><td class="is-end">${votes(s)}</td><td class="is-wide is-end">${shortDate(s.created)}</td></tr>`;
                }).join('')}</tbody>
            </table>` : ''}
            ${live.length > rows.length ? `<button type="button" class="ac-button ac-more" data-act="show-live">Show ${live.length - rows.length} more</button>` : ''}
            ${replaced.length ? `<p class="ac-faint ac-hint">${replaced.length} more ${replaced.length === 1 ? 'was' : 'were'} live until someone wrote a newer version: ${replaced.slice(0, 5).map(s => `“${esc(s.title)}” on the ${esc(s.deck)} page`).join(', ')}${replaced.length > 5 ? ' and others' : ''}.</p>` : ''}
        </section>`;
    }

    function drawVotes() {
        const votes = state.votes || [];
        if (!votes.length) return '';
        return `<details class="ac-details" data-open="votes"${state.open.has('votes') ? ' open' : ''}>
            <summary>Your ${plural(votes.length, 'vote')} on other people’s pairings</summary>
            <ul>${votes.map(v => `<li class="ac-row"><span class="ac-row-text"><strong>${v.up ? 'Voted up' : 'Voted down'} ${esc(v.text)}</strong>${v.quote ? `<span>“${esc(v.quote.length > 110 ? `${v.quote.slice(0, 110)}…` : v.quote)}”</span>` : ''}</span><span class="ac-row-end">${shortDate(v.created)}</span></li>`).join('')}</ul>
        </details>`;
    }

    // ------------------------------------------------------------------
    // Followed decks
    // ------------------------------------------------------------------

    async function loadFollows() {
        const rows = (await window.FollowArchetypes.listFollowed()).filter(f => f.archetypename);
        // Release dates come from the card database: the page index caps a coming
        // release at the day the index was built, which isn't when the cards come out
        const latest = new Map();
        if (rows.length) {
            const { data, error } = await db().rpc('get_archetype_dates').in('archetype_name', rows.map(r => r.archetypename));
            if (error) console.warn('[account] no release dates', error);
            (data || []).forEach(r => latest.set(r.archetype_name, r.latest_release));
        }
        state.follows = rows.map(r => ({ id: r.archetypeid, name: r.archetypename, since: String(r.createdat || '').slice(0, 10), latest: latest.get(r.archetypename) || '' }))
            .sort((a, b) => b.latest.localeCompare(a.latest));
    }

    // Newer than what they've marked as seen, or else than the day they followed it
    const isNew = f => !!f.latest && f.latest > (state.prefs.seen?.[f.id] || f.since) && !state.unfollowed.has(f.id);
    const newDecks = () => state.follows.filter(isNew);
    const releaseText = f => (f.latest > today() ? `Out on ${longDate(f.latest)}` : `Released ${longDate(f.latest)}`);

    const starButton = f => {
        const on = !state.unfollowed.has(f.id);
        return `<button type="button" class="ac-star" data-act="follow" data-id="${f.id}" data-key="star-${f.id}" aria-pressed="${on}" aria-label="Follow ${esc(f.name)}" title="${on ? 'Stop following' : 'Follow again'}">${icon('star')}</button>`;
    };

    function drawFollowed() {
        const el = $('fw-body');
        if (state.load.follows !== 'ready') {
            el.innerHTML = waiting('follows', 'followed decks');
            return;
        }
        if (!state.follows.length) {
            fill(el, '<p class="ac-soft ac-section">You don’t follow any decks yet. Add one above, or use the Follow button on a deck’s page.</p>');
            return;
        }
        const fresh = newDecks(), rest = state.follows.filter(f => !isNew(f));
        const decks = myDecks();
        const duels = f => {
            const mine = decks.find(d => sameDeck(d.name, f.name));
            return mine?.n ? `${mine.won} of ${mine.n} won` : 'No duels yet';
        };
        fill(el, `
            ${fresh.length ? `<section class="ac-section"><h2>New cards</h2><div class="ac-tiles">${fresh.map(drawTile).join('')}</div></section>` : ''}
            ${rest.length ? `<section class="ac-section"><h2>${fresh.length ? 'Nothing new' : 'Nothing new right now'}</h2>
                <table class="ac-table">
                    <thead><tr><th scope="col">Deck</th><th scope="col" class="is-wide">Latest cards</th><th scope="col" class="is-wide">Your duels</th><th scope="col"><span class="ac-sr">Following</span></th></tr></thead>
                    <tbody>${rest.map(f => {
                        const url = deckUrl(f.name), date = f.latest ? longDate(f.latest) : 'No release date known';
                        const inside = `${emblem(f.name)}<span>${esc(f.name)}<span class="ac-under">${date}</span></span>`;
                        return `<tr><th scope="row">${url ? `<a class="ac-named" href="${esc(url)}">${inside}</a>` : `<span class="ac-named">${inside}</span>`}</th>
                            <td class="is-wide">${date}${state.unfollowed.has(f.id) ? ' <span class="ac-faint">(not followed any more)</span>' : ''}</td><td class="is-wide">${duels(f)}</td><td>${starButton(f)}</td></tr>`;
                    }).join('')}</tbody>
                </table></section>` : ''}`);
        fresh.forEach(fillTile);
    }

    const cardsUrl = f => `Card-Browser.html?archetype=${encodeURIComponent(f.name)}&sort=newest`;

    function drawTile(f) {
        return `<article class="ac-tile" data-tile="${f.id}">
            <div class="ac-tile-art">${emblem(f.name, 88)}</div>
            <div class="ac-tile-body">
                <div class="ac-tile-name">${emblem(f.name, 44)}<div><h3>${esc(f.name)}</h3><p class="ac-soft">${f.latest > today() ? `New cards out on ${longDate(f.latest)}` : `New cards released ${longDate(f.latest)}`}</p></div>${starButton(f)}</div>
                <ul class="ac-tile-cards"></ul>
                <div class="ac-buttons">
                    <a class="ac-button is-primary" href="${esc(cardsUrl(f))}" data-act="see-new" data-id="${f.id}">See the new cards</a>
                    <button type="button" class="ac-button" data-act="mark-seen" data-id="${f.id}">${icon('check')}Mark as seen</button>
                </div>
            </div>
        </article>`;
    }

    // The names of the newest cards, and a picture of one of them
    async function fillTile(f) {
        const cards = await cardsOf(f.name);
        const tile = document.querySelector(`[data-tile="${CSS.escape(String(f.id))}"]`);
        if (!tile) return;
        const fresh = cards.filter(c => c.tcgreleasedate === f.latest);
        const names = fresh.map(c => c.cardname);
        const lines = names.length > 4 ? [...names.slice(0, 3), `and ${names.length - 3} more`] : names;
        tile.querySelector('.ac-tile-cards').innerHTML = lines.map(n => `<li>${esc(n)}</li>`).join('');
        const code = (faceCard(fresh, f.name) || faceCard(cards, f.name))?.passcode;
        tile.querySelector('.ac-tile-art').insertAdjacentHTML('beforeend', artImage(code));
    }

    async function markSeen(id) {
        const f = state.follows.find(x => String(x.id) === String(id));
        if (!f) return;
        const followed = new Set(state.follows.map(x => String(x.id)));
        await changePrefs(now => ({
            seen: { ...Object.fromEntries(Object.entries(now.seen || {}).filter(([k]) => followed.has(k))), [f.id]: f.latest },
        }));
    }

    // ------------------------------------------------------------------
    // Settings
    // ------------------------------------------------------------------

    const provider = () => {
        const name = state.user.app_metadata?.provider || state.user.identities?.[0]?.provider || '';
        return name.charAt(0).toUpperCase() + name.slice(1);
    };
    const shownName = () => nameOf(state.user, state.profile);

    // The form is filled in once, so moving between pages doesn't undo an edit
    function drawSettings() {
        if (state.load.profile === 'ready' && !state.settingsReady) {
            state.settingsReady = true;
            const p = state.profile || {};
            state.favourite = p.favorite ? { archetypeid: p.favoritearchetypeid, archetypename: p.favorite.archetypename } : null;
            $('st-name').value = shownName();
            $('st-badge').checked = !p.hidefavbadge;
            const again = p.namechangedon ? new Date(Date.parse(p.namechangedon) + 7 * 864e5) : null;
            if (again > new Date()) $('st-name-hint').textContent = `3 to 24 characters. You can change it again on ${longDate(again.toISOString().slice(0, 10))}.`;
            drawProfileForm(!!p.usearchetypeavatar);
            $('st-account-facts').innerHTML = [
                ['Signed in with', provider() || 'Unknown'], ['Email', state.user.email || 'Unknown'],
                ['Member since', state.user.created_at ? monthYear(state.user.created_at) : 'Unknown'],
                state.isMod && ['Role', p.role.charAt(0).toUpperCase() + p.role.slice(1)],
            ].filter(Boolean).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
        }
        drawNames();
        drawPrivacy();
    }

    function drawProfileForm(useDeck = document.querySelector('[name="picture"]:checked')?.value === 'deck') {
        const deck = state.favourite?.archetypename || '';
        const isDeck = useDeck && !!deck;
        fill($('st-favourite-now'), deck
            ? `${emblem(deck, 40)}<strong>${esc(deck)}</strong><button type="button" class="ac-link" data-act="no-favourite">Remove</button>`
            : '<span class="ac-soft">None chosen yet</span>');
        const option = (value, on, picture, label, off) => `<label class="ac-option"><input type="radio" name="picture" value="${value}" data-key="picture-${value}"${on ? ' checked' : ''}${off ? ' disabled' : ''}>${picture}<span>${label}</span></label>`;
        fill($('st-picture'), option('deck', isDeck, emblem(deck, 40), 'My favourite deck’s icon', !deck)
            + option('own', !isDeck, picture(state.user, state.profile, 40, { useDeck: false }), ownPicture(state.user) ? `My ${esc(provider())} picture` : 'No picture'));
        drawPreview();
    }

    function drawPreview() {
        const name = $('st-name').value.trim() || 'Duelist', deck = state.favourite?.archetypename;
        $('st-preview').innerHTML = `Submitted by <strong>${esc(name)}</strong>${deck && $('st-badge').checked ? emblem(deck, 22) : ''}`;
    }

    function drawNames() {
        if (state.load.replays !== 'ready') return;
        const inDuels = key => state.replays.filter(r => playersOf(r).some(n => same(n) === key)).length;
        const list = $('st-name-list');
        list.hidden = !state.names.size;
        fill(list, [...state.names].map(([key, name]) => `<span class="ac-name"><strong>${esc(name)}</strong><span class="ac-faint">${plural(inDuels(key), 'replay')}</span><button type="button" data-act="drop-name" data-name="${esc(key)}" aria-label="Remove ${esc(name)}">${icon('x', 'is-small')}</button></span>`).join(''));

        const open = unknownDuels(), known = state.duels.filter(d => d.seat !== null).length;
        const others = countNames(open.map(d => [d.name, d.foe])).slice(0, 6);
        fill($('st-name-found'), !state.duels.length ? ''
            : !open.length ? `<p class="ac-found">${icon('check')}<span>We found you in ${known === 1 ? 'your replay' : `all ${known} replays`}.</span></p>`
                : `<p class="ac-soft">${known ? `We found you in ${known} of ${plural(state.duels.length, 'replay')}. Is one of these you too?` : 'Which of these is you?'}</p><div class="ac-buttons" style="margin-top:10px">${nameButtons(others)}</div>`);
    }

    function drawPrivacy() {
        const uploads = state.prefs.uploads === 'public' ? 'public' : 'private';
        document.querySelectorAll('[name="uploads"]').forEach(r => { r.checked = r.value === uploads; });
        if (state.load.replays !== 'ready') return;
        const n = state.duels.length, open = state.duels.filter(d => d.isPublic).length;
        fill($('st-bulk'), n ? `<span class="ac-label">Now: ${open} public, ${n - open} private</span><div class="ac-buttons">
            <button type="button" class="ac-button" data-act="all-private" data-key="all-private"${open ? '' : ' disabled'}>${icon('lock')}Make all ${n} private</button>
            <button type="button" class="ac-button" data-act="all-public" data-key="all-public"${open < n ? '' : ' disabled'}>${icon('eye')}Make all ${n} public</button></div>` : '');
        fill($('st-delete-body'), n ? `<p class="ac-soft" style="max-width:56ch">This removes ${n === 1 ? 'your one replay' : `all ${n} replays`} for good. Your combo guides stay on the site, without the replay behind them.</p>
            <div><button type="button" class="ac-button is-danger" data-act="delete-all">${icon('trash')}Delete ${n === 1 ? 'it' : `all ${n} replays`}…</button></div>` : '<p class="ac-soft">There are no replays to delete.</p>');
    }

    // ------------------------------------------------------------------
    // The frame: menu, address and which page is open
    // ------------------------------------------------------------------

    function drawFrame() {
        drawUser(state.user, state.profile);
        const notes = {
            replays: state.duels.length || '',
            submissions: sentBack().length ? `${sentBack().length} to fix` : '',
            followed: newDecks().length ? `${newDecks().length} new` : '',
        };
        document.querySelectorAll('[data-note]').forEach(el => { el.textContent = notes[el.dataset.note]; });
        document.querySelectorAll('[data-dot]').forEach(el => { el.hidden = !notes[el.dataset.dot]; });
        document.querySelectorAll('[data-mod]').forEach(el => { el.hidden = !state.isMod; });
    }

    const DRAW = { overview: drawOverview, replays: drawReplays, submissions: drawSubmissions, followed: drawFollowed, settings: drawSettings };
    function draw() {
        drawFrame();
        DRAW[state.panel]();
    }

    function address() {
        let hash = '';
        try { hash = decodeURIComponent(location.hash.slice(1)); } catch { /* not one of ours */ }
        const [panel, id = ''] = hash.split('/');
        return { panel: PANELS.includes(panel) ? panel : OLD_PANELS[panel] || 'overview', id };
    }

    function openAddress() {
        const { panel, id } = address(), isOther = panel !== state.panel;
        const wasOpen = document.body.dataset.duel === 'open';
        state.panel = panel;
        if (isOther) state.cameFromList = false;
        document.querySelectorAll('[data-show]').forEach(el => { el.hidden = el.dataset.show !== panel; });
        document.querySelectorAll('.ac-side [data-panel], .ac-dock [data-panel]').forEach(a => {
            if (a.dataset.panel === panel) a.setAttribute('aria-current', 'page');
            else a.removeAttribute('aria-current');
        });

        const duel = panel === 'replays' && id ? state.duels.find(d => d.id === id) : null;
        if (duel) {
            state.cur = duel.id;
            // Coming from another page, the list has to show it
            const hits = filtered();
            if (!hits.includes(duel)) clearFilters();
            if (filtered().indexOf(duel) >= FIRST_ROWS) state.showAll = true;
        }
        const isOpen = !!duel && !SPLIT.matches;
        document.body.dataset.duel = isOpen ? 'open' : '';
        draw();
        if (panel === 'submissions' && state.load.subs === 'ready') openedSubmissions();

        if (isOpen && !wasOpen) {
            window.scrollTo(0, 0);
            $('rp-title')?.focus({ preventScroll: true });
        } else if (wasOpen && panel === 'replays' && !isOpen) {
            window.scrollTo(0, state.listY);
            document.querySelector(`[data-key="duel-${CSS.escape(state.cur)}"]`)?.focus({ preventScroll: true });
        } else if (isOther) {
            window.scrollTo(0, 0);
            if (state.scrollTo) $(state.scrollTo).scrollIntoView();
            state.scrollTo = '';
        }
    }

    function openedSubmissions() {
        keepLive();
        if (!state.votes) {
            loadVotes().then(() => { if (state.panel === 'submissions') drawSubmissions(); },
                e => console.warn('[account] no votes', e));
        }
    }

    function clearFilters() {
        state.filter = { q: '', result: 'all', order: 'all', deck: 'all' };
        $('rp-search').value = '';
    }

    // ------------------------------------------------------------------
    // What the buttons do
    // ------------------------------------------------------------------

    // Run something that can fail, with its button out of use meanwhile
    async function busy(button, text, work, failure) {
        const before = button?.innerHTML;
        if (button) {
            button.disabled = true;
            if (text) button.textContent = text;
        }
        try {
            await work();
            return true;
        } catch (e) {
            console.error('[account]', e);
            say(`${failure} ${e.message || ''}`.trim(), true);
            return false;
        } finally {
            if (button?.isConnected) {
                button.disabled = false;
                if (text) button.innerHTML = before;
            }
        }
    }

    function toAnalyzer(data) {
        sessionStorage.setItem('replayPreload', JSON.stringify(data));
        location.href = ANALYZER;
    }

    async function upload(file) {
        if (!/\.yrpx$/i.test(file.name)) {
            say('That isn’t a .yrpX file. EDOPro keeps its replays in the “replay” folder.', true);
            return;
        }
        const buttons = [...document.querySelectorAll('[data-act="upload"]')];
        const label = text => buttons.forEach(b => {
            b.disabled = text !== 'Upload a replay';
            b.querySelector('.ac-upload-label').textContent = text;
        });
        label('Uploading…');
        say('Uploading and analyzing your replay…');
        try {
            const token = await window.Auth.getToken();
            if (!token) throw new Error('Your session has ended. Sign in again first.');
            const res = await fetch(`${API}/analyze`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/octet-stream', 'x-save-replay': 'true', 'x-filename': file.name, 'Authorization': `Bearer ${token}` },
                body: file,
            });
            if (!res.ok) throw new Error(await reasonOf(res, 'The analyzer couldn’t read this replay.'));
            const data = await res.json();
            if (!data.replayid) throw new Error('The replay was analyzed, but it couldn’t be saved to your account. Try again.');
            await window.Auth.publishNewReplay(data.replayid).catch(e => console.warn('[account] the upload stayed private', e));
            toAnalyzer(data);
        } catch (e) {
            console.error('[account] upload', e);
            label('Upload a replay');
            say(e.message === 'Failed to fetch' ? 'The analyzer can’t be reached right now. Check your connection and try again.' : e.message, true);
        }
    }

    async function setSide(d, seat) {
        const metadata = { ...(d.replay.metadata || {}), accountSeat: seat };
        const { data, error } = await db().from('replays').update({ metadata }).eq('replayid', d.id).select('replayid');
        if (error) throw error;
        if (!data?.length) throw new Error('The replay wasn’t changed.');
        d.replay.metadata = metadata;
        readDuels();
    }

    async function setNames(names) {
        const seen = new Set();
        const list = names.map(n => n.trim()).filter(n => n && !seen.has(same(n)) && seen.add(same(n)));
        await changePrefs(() => ({ names: list }));
        readDuels();
    }

    async function setAll(value, button) {
        const n = state.duels.length;
        const yes = await ask(value === 'public'
            ? { title: `Make all ${n} replays public?`, text: 'Anyone who is signed in can then find and watch them.', go: 'Make them public' }
            : { title: `Make all ${n} replays private?`, text: 'They no longer show up for other people. Combo guides you shared stay on the site.', go: 'Make them private' });
        if (!yes) return;
        const ok = await busy(button, '', async () => {
            const { error } = await db().from('replays').update({ visibility: value }).eq('userid', state.user.id);
            if (error) throw error;
            state.replays.forEach(r => { r.visibility = value; });
            readDuels();
        }, 'That didn’t work.');
        if (ok) {
            draw();
            say(`All your replays are ${value} now.`);
        }
    }

    // --- Combo guides ---

    async function openGuide(replayid, before = {}) {
        const duel = state.duels.find(d => d.id === String(replayid));
        if (!duel) return;
        state.guide = { duel, deck: before.archetypeid ? { archetypeid: before.archetypeid, archetypename: before.deck } : null };
        $('gd-title').value = before.title || (duel.deck ? `${duel.deck} combo guide` : '');
        $('gd-text').value = before.text || '';
        $('gd-deck').value = before.deck || '';
        $('gd-error').hidden = true;
        $('ac-guide').showModal();
        if (state.guide.deck || !duel.deck) return;
        const decks = await allDecks().catch(() => []);
        const match = decks.find(d => same(d.archetypename) === same(duel.deck));
        if (match && state.guide?.duel === duel && !$('gd-deck').value) {
            state.guide.deck = match;
            $('gd-deck').value = match.archetypename;
        }
    }

    async function sendGuide() {
        const { duel, deck } = state.guide, title = $('gd-title').value.trim();
        const problem = text => { $('gd-error').textContent = text; $('gd-error').hidden = false; };
        if (!title) return problem('Give the guide a title.');
        if (!deck) return problem('Pick the deck page from the list.');
        const button = $('gd-send');
        button.disabled = true;
        button.textContent = 'Sending…';
        try {
            const { data: combo, error } = await db().from('combos').insert({
                userid: state.user.id, replayid: duel.replay.replayid, archetypeid: deck.archetypeid,
                title, description: $('gd-text').value.trim() || null, status: 'pending',
                steps: [], startinghand: [], endboard: {},
            }).select('comboid').single();
            if (error) throw error;
            makeComboSteps(duel.replay.gcsrawpath, combo?.comboid);
            $('ac-guide').close();
            await loadSubmissions();
            draw();
            say('Sent in. A moderator reads it before it goes live.');
        } catch (e) {
            console.error('[account] combo guide', e);
            problem(`It wasn’t sent. ${e.message || ''}`);
        } finally {
            button.disabled = false;
            button.textContent = 'Send it in';
        }
    }

    // The steps for the combo player are made on the back end; nothing here waits for them
    async function makeComboSteps(rawpath, comboid) {
        const token = rawpath && comboid && await window.Auth.getToken();
        if (!token) return;
        fetch(`${API}/generate-combo-json`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ rawpath, comboid }),
        }).catch(e => console.warn('[account] combo steps', e));
    }

    // A section edit is plain text, or for a combo a list of steps
    function editText(body) {
        try {
            const steps = JSON.parse(body);
            if (Array.isArray(steps)) return steps.map(s => [s.title, s.cardName, s.body].filter(Boolean).join('\n')).join('\n\n');
        } catch { /* plain text */ }
        return body;
    }

    async function saveProfile(button) {
        const status = (text, isError) => {
            $('st-status').textContent = text;
            $('st-status').classList.toggle('is-error', !!isError);
        };
        const displayname = $('st-name').value.trim();
        if (displayname.length < 3 || displayname.length > 24) return status('A display name has 3 to 24 characters.', true);
        button.disabled = true;
        status('Saving…');
        const { error } = await db().from('profiles').update({
            displayname,
            favoritearchetypeid: state.favourite?.archetypeid ?? null,
            usearchetypeavatar: document.querySelector('[name="picture"]:checked')?.value === 'deck',
            hidefavbadge: !$('st-badge').checked,
        }).eq('userid', state.user.id);
        button.disabled = false;
        // The database's own messages (once a week, name taken) are written to be read
        if (error) return status(error.message || 'That didn’t save. Try again.', true);
        status('Saved');
        state.profile = await window.Auth.refreshProfile();
        readDuels();
        drawFrame();
    }

    const actions = {
        'sign-in': el => window.Auth[`signInWith${el.dataset.with}`](location.href),
        'log-out': () => window.Auth.signOut(),
        'reload': () => location.reload(),
        'upload': () => $('ac-file').click(),
        'close-dialog': el => el.closest('dialog').close(),

        'filter': el => {
            state.filter[el.dataset.by] = el.dataset.value;
            state.showAll = false;
            drawReplays();
        },
        'clear-filters': () => { clearFilters(); drawReplays(); $('rp-search').focus(); },
        'show-all': () => {
            state.showAll = true;
            drawReplays();
            document.querySelectorAll('.ac-duel')[FIRST_ROWS]?.focus({ preventScroll: true });
        },
        'pick-duel': (el, e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return;
            if (!SPLIT.matches) {
                state.listY = window.scrollY;
                state.cameFromList = true;
                return;
            }
            e.preventDefault();
            state.cur = el.dataset.id;
            history.replaceState(null, '', `#replays/${state.cur}`);
            drawReplays();
        },
        'back': () => {
            if (state.cameFromList) history.back();
            else location.hash = '#replays';
            state.cameFromList = false;
        },
        'see-deck': el => { clearFilters(); state.showAll = false; state.filter.deck = el.dataset.deck; },
        'go-names': () => { state.scrollTo = 'st-names-group'; },

        'watch': el => busy(el, 'Loading the duel…', async () => {
            const res = await fetch(FILES + duelNow().replay.gcsjsonpath);
            if (!res.ok) throw new Error(`(HTTP ${res.status})`);
            toAnalyzer(await res.json());
        }, 'This duel didn’t load.'),
        'pdf': el => {
            const path = duelNow().replay.gcsrawpath;
            return busy(el, 'Making the PDF…', async () => {
                const raw = await fetch(FILES + path);
                if (!raw.ok) throw new Error(`The replay didn’t load (HTTP ${raw.status}).`);
                const res = await fetch(`${API}/yrpx-to-pdf`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await raw.blob() });
                if (!res.ok) throw new Error(await reasonOf(res, 'The replay couldn’t be converted.'));
                const a = document.createElement('a');
                a.href = URL.createObjectURL(await res.blob());
                a.download = `${path.split('/').pop().replace(/\.[^/.]+$/, '')}.pdf`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
            }, 'The PDF wasn’t made.');
        },
        'who-sees': async el => {
            const d = duelNow(), { value } = el.dataset;
            if (d.replay.visibility === value) return;
            await busy(el, '', async () => {
                const { error } = await db().from('replays').update({ visibility: value }).eq('replayid', d.id);
                if (error) throw error;
                d.replay.visibility = value;
                readDuels();
            }, 'That wasn’t saved.');
            drawReplays();
        },
        'swap': el => {
            const d = duelNow();
            return busy(el, '', () => setSide(d, 1 - d.seat), 'That wasn’t saved.').then(draw);
        },
        'my-side': async el => {
            const d = duelNow(), side = Number(el.dataset.side);
            const [picked, other] = side ? [d.foe, d.name] : [d.name, d.foe];
            // A name says it for every replay that has it; two players of one name can't
            await busy(el, '', () => (picked && same(picked) !== same(other) && !state.names.has(same(other))
                ? setNames([...state.names.values(), picked]) : setSide(d, side)), 'That wasn’t saved.');
            draw();
        },
        'my-name': async el => {
            const { name } = el.dataset;
            if (await busy(el, '', () => setNames([...state.names.values(), name]), 'Your name wasn’t saved.')) {
                draw();
                say(`${name} counts as you now.`);
            }
        },
        'drop-name': async el => {
            await busy(el, '', () => setNames([...state.names].filter(([key]) => key !== el.dataset.name).map(([, n]) => n)), 'That wasn’t saved.');
            draw();
        },
        'delete-one': async el => {
            const d = duelNow();
            const guide = newestGuide(d.id);
            const yes = await ask({
                title: 'Delete this replay?',
                text: `${headlineText(d)}, uploaded ${d.date}. It’s gone for good.${guide?.status === 'approved' ? ' The combo guide you made from it stays on the site, without the replay behind it.' : ''}`,
                go: 'Delete it', danger: true,
            });
            if (!yes) return;
            const ok = await busy(el, '', async () => {
                const { error } = await db().from('replays').delete().eq('replayid', d.id);
                if (error) throw error;
            }, 'It wasn’t deleted.');
            if (!ok) return;
            state.replays = state.replays.filter(r => r !== d.replay);
            readDuels();
            state.cur = '';
            history.replaceState(null, '', '#replays');
            openAddress();
            say('Replay deleted.');
        },
        'share-guide': () => openGuide(state.cur),
        'share-again': el => {
            const s = state.subs.find(x => x.key === el.dataset.sub);
            openGuide(s.replayid, s);
        },

        'kind': el => { state.kind = el.dataset.kind; state.showAllLive = false; drawSubmissions(); },
        'show-live': () => { state.showAllLive = true; drawSubmissions(); },
        'copy-text': async el => {
            const s = state.subs.find(x => x.key === el.dataset.sub);
            const ok = await busy(el, '', async () => {
                let { text } = s;
                if (s.kind === 'section') {
                    const { data, error } = await db().from('pagesections').select('body').eq('sectionid', s.id).single();
                    if (error) throw error;
                    text = editText(data.body);
                }
                await navigator.clipboard.writeText(text || '');
            }, 'Your text wasn’t copied.');
            if (ok) say('Copied what you sent in.');
        },
        'put-away': async el => {
            const back = new Set(state.subs.filter(s => s.status === 'rejected').map(s => s.key));
            await busy(el, '', () => changePrefs(now => ({ done: [...new Set([...(now.done || []).filter(k => back.has(k)), el.dataset.sub])] })), 'That wasn’t saved.');
            draw();
        },

        'follow': async el => {
            const f = state.follows.find(x => String(x.id) === el.dataset.id);
            const isOff = state.unfollowed.has(f.id);
            await busy(el, '', async () => {
                await window.FollowArchetypes[isOff ? 'follow' : 'unfollow'](f.id);
                if (isOff) state.unfollowed.delete(f.id);
                else state.unfollowed.add(f.id);
            }, 'That wasn’t saved.');
            draw();
        },
        'mark-seen': async el => {
            await busy(el, '', () => markSeen(el.dataset.id), 'That wasn’t saved.');
            draw();
        },
        // The link goes on by itself; the deck counts as seen from here
        'see-new': el => { markSeen(el.dataset.id).catch(e => console.warn('[account] not marked as seen', e)); },

        'save-profile': el => saveProfile(el),
        'no-favourite': () => { state.favourite = null; drawProfileForm(); $('st-favourite').focus(); },
        'all-private': el => setAll('private', el),
        'all-public': el => setAll('public', el),
        'delete-all': async el => {
            const n = state.duels.length;
            const yes = await ask({ title: `Delete ${n === 1 ? 'your replay' : `all ${n} replays`}?`, text: 'They’re gone for good. Your combo guides stay on the site, without the replay behind them.', go: 'Delete them', danger: true, typed: true });
            if (!yes) return;
            const ok = await busy(el, '', async () => {
                const { error } = await db().from('replays').delete().eq('userid', state.user.id);
                if (error) throw error;
            }, 'They weren’t deleted.');
            if (!ok) return;
            state.replays = [];
            state.cur = '';
            readDuels();
            draw();
            say('All your replays are deleted.');
        },
    };

    // The headline of a duel as plain text
    function headlineText(d) {
        const el = document.createElement('p');
        el.innerHTML = headline(d);
        return el.textContent;
    }

    function listen() {
        document.addEventListener('click', e => {
            const el = e.target.closest('[data-act]');
            if (el && !el.disabled) actions[el.dataset.act]?.(el, e);
        });
        // A picture that isn't there leaves the emblem in its place
        document.addEventListener('error', e => { if (e.target.classList?.contains('ac-art')) e.target.remove(); }, true);
        document.addEventListener('toggle', e => {
            const name = e.target.dataset?.open;
            if (name) state.open[e.target.open ? 'add' : 'delete'](name);
        }, true);
        document.querySelectorAll('.ac-dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
        window.addEventListener('hashchange', openAddress);
        SPLIT.addEventListener('change', openAddress);

        $('ac-file').addEventListener('change', e => {
            const [file] = e.target.files;
            e.target.value = '';
            if (file) upload(file);
        });
        $('rp-search').addEventListener('input', e => { state.filter.q = e.target.value; state.showAll = false; drawReplays(); });

        deckPicker($('fw-add'), {
            onPick: async deck => {
                const input = $('fw-add');
                input.value = '';
                if (state.follows.some(f => f.id === deck.archetypeid) && !state.unfollowed.has(deck.archetypeid)) {
                    say(`You already follow ${deck.archetypename}.`);
                    return;
                }
                if (await busy(null, '', async () => {
                    await window.FollowArchetypes.follow(deck.archetypeid);
                    state.unfollowed.delete(deck.archetypeid);
                    await loadFollows();
                }, `${deck.archetypename} wasn’t added.`)) {
                    draw();
                    say(`You follow ${deck.archetypename} now.`);
                }
            },
        });
        deckPicker($('st-favourite'), {
            onPick: deck => { state.favourite = deck; $('st-favourite').value = ''; drawProfileForm(); },
        });
        deckPicker($('gd-deck'), {
            onEdit: () => { if (state.guide) state.guide.deck = null; },
            onPick: deck => { state.guide.deck = deck; $('gd-deck').value = deck.archetypename; },
        });

        $('st-name').addEventListener('input', drawPreview);
        $('st-badge').addEventListener('change', drawPreview);
        $('st-uploads').addEventListener('change', async e => {
            const uploads = e.target.value;
            if (await busy(null, '', () => changePrefs(() => ({ uploads })), 'That wasn’t saved.')) say(`New uploads start out ${uploads}.`);
            drawPrivacy();
        });
        $('st-name-form').addEventListener('submit', async e => {
            e.preventDefault();
            const input = $('st-name-add'), name = input.value.trim();
            if (!name) return;
            if (state.names.has(same(name))) {
                say(`${name} is already on the list.`);
                return;
            }
            if (await busy(e.submitter, '', () => setNames([...state.names.values(), name]), 'Your name wasn’t saved.')) {
                input.value = '';
                draw();
            }
        });
        $('gd-form').addEventListener('submit', e => { e.preventDefault(); sendGuide(); });
    }

    // ------------------------------------------------------------------
    // Signed out
    // ------------------------------------------------------------------

    function drawExample() {
        const duels = [
            ['Blue-Eyes', 'Unchained', 1, 4, 'second'], ['Blue-Eyes', 'Salamangreat', 0, 5, 'second'], ['Witchcrafter', 'Kashtira', 1, 6, 'first'],
            ['Witchcrafter', 'Dark Magician', 1, 7, 'first'], ['Blue-Eyes', 'Labrynth', 0, 8, 'first'],
        ].map(([deck, foe, won, turns, went]) => ({ deck, foe, won: !!won, turns, went }));
        const results = [...duels, ...[1, 1, 1, 0, 0, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 0].map(won => ({ won: !!won }))];
        $('ac-example').innerHTML = `
            <p class="ac-faint">Example account</p>
            <h2>${results.filter(d => d.won).length} wins in ${results.length} duels</h2>
            ${strip(results, '--h:48px;--g:5px')}
            <ul>${duels.map(d => `<li class="ac-row">${mark(d.won)}${emblem(d.deck)}<span class="ac-row-text"><strong>${d.deck} against ${d.foe}</strong><span>${d.turns} turns, went ${d.went}</span></span></li>`).join('')}</ul>`;
    }

    // ------------------------------------------------------------------
    // Start
    // ------------------------------------------------------------------

    async function start() {
        listen();
        const session = await window.Auth.getSession().catch(() => null);
        if (!session) {
            drawExample();
            document.body.dataset.state = 'out';
            return;
        }
        state.user = session.user;
        state.prefs = readPrefs(session.user);
        document.body.dataset.state = 'in';
        openAddress();

        const load = async (part, work) => {
            try {
                await work();
                state.load[part] = 'ready';
            } catch (e) {
                console.error(`[account] ${part}`, e);
                state.load[part] = 'failed';
            }
        };
        const profile = load('profile', async () => {
            state.profile = await window.Auth.getProfile();
            state.isMod = await window.Auth.isModerator();
        });
        // Prefs set on another device since this session was last refreshed
        const prefs = db().auth.getUser().then(({ data }) => { if (data?.user) state.prefs = readPrefs(data.user); }, () => {});
        const replays = load('replays', async () => {
            // The owner filter matters: other people's public replays are readable too
            const { data, error } = await db().from('replays')
                .select('replayid, gcsjsonpath, gcsrawpath, metadata, visibility, createdon')
                .eq('userid', state.user.id).order('createdon', { ascending: false });
            if (error) throw error;
            state.replays = data || [];
            // Their names come from the profile and the prefs
            await Promise.all([profile, prefs]);
            readDuels();
        });
        profile.then(draw);
        replays.then(openAddress);
        load('subs', loadSubmissions).then(() => {
            if (state.load.subs === 'ready' && !readLive()) keepLive();
            openAddress();
        });
        load('follows', loadFollows).then(draw);
    }

    document.addEventListener('DOMContentLoaded', start);
})();
