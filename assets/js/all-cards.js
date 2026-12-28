/**
 * All cards — every TCG and OCG card in one searchable list (pages/All-Cards.html).
 *
 * Search by name (or card text), filter by what a card does (its gameplay tags), and open a card to see its text,
 * banlist status, Genesys points, which decks play it and the archetypes it belongs to. The archetype version of
 * this page is the card browser (card-browser.js); this page borrows its styles, and both keep the reader's
 * banlist and grid/list choice under the same localStorage keys.
 *
 * Everything comes from files written weekly by scripts/build-all-cards.js, so the page needs no database:
 *   - assets/data/all-cards/index.json: every card but its text. The whole list is filtered in the browser.
 *   - assets/data/all-cards/text-<n>.json: card texts, loaded when a card is opened or the text is searched.
 *   - assets/data/search-links/cards/<n>.json: what a card finds in the Deck and what finds it, loaded when a card is
 *     opened (scripts/build-search-links.js). The Search map (search-map.js) shows the same links.
 *
 * The filters live in the URL, so a filtered list can be linked to (the homepage, the card browser and the card
 * pop-ups on deck pages all do):
 *   q, text=1, role (several, comma-separated), attr (several), kind, type, lv, atk, arch, ban, era, print, zone,
 *   sort, view, fmt, and card=<passcode or name> to open one.
 */
(function () {
    'use strict';

    const DATA = '../assets/data/all-cards/';
    const IMAGE_BASE = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards';
    const FALLBACK_IMAGE_BASE = 'https://images.ygoprodeck.com/images/cards_small';
    const LINK_DATA = '../assets/data/search-links/cards/';
    const LINK_FILES = 64;              // build-search-links.js has the same number (CARD_FILES)
    const LINK_INKS = ['#5b9cf5', '#2fae7a', '#e0793c', '#a97bea']; // adds, Summons, Sets, sends: as on the Search map
    const FINDS_SHOWN = 6, FINDERS_SHOWN = 8;
    const PER_PAGE = 48;
    const FORMAT_KEY = 'cb-banlist-format';
    const VIEW_KEY = 'cb-view';
    const PHONE = window.matchMedia('(max-width: 860px)');
    const { plain, ranker } = window.CardNameSearch;

    // The columns of a row in index.json. scripts/build-all-cards.js has the same list (COLUMNS): change both.
    const COL = ['id', 'name', 'kind', 'attr', 'type', 'level', 'atk', 'def', 'prop', 'subs', 'roles', 'ban', 'points',
        'tcg', 'ocg', 'archs', 'decks', 'scale', 'tops'];
    const XYZ = 5, LINK = 6, SPELL = 7, TRAP = 8;

    const ZONES = [
        { key: 'all', label: 'All', short: 'All' },
        { key: 'main', label: 'Main Deck', short: 'Main' },
        { key: 'extra', label: 'Extra Deck', short: 'Extra' },
        { key: 'spell', label: 'Spells', short: 'Spells' },
        { key: 'trap', label: 'Traps', short: 'Traps' }
    ];
    const FORMATS = [
        { key: 'tcg', name: 'TCG' },
        { key: 'ocg', name: 'OCG' },
        { key: 'md', name: 'Master Duel' }
    ];
    const BANS = [
        { key: 'unlimited', name: 'Unlimited', ink: '#86efac' },
        { key: 'forbidden', name: 'Forbidden', ink: '#fca5a5' },
        { key: 'limited', name: 'Limited', ink: '#fcd34d' },
        { key: 'semi-limited', name: 'Semi-Limited', ink: '#fde68a' }
    ];
    // Cards that compare equal stay in the order of `cards`: most played first.
    const SORTS = [
        { key: 'top', label: 'Most played now' },
        { key: 'name', label: 'Name A–Z', compare: (a, b) => (a.plain < b.plain ? -1 : a.plain > b.plain ? 1 : 0) },
        { key: 'newest', label: 'Newest first', compare: (a, b) => b.first - a.first },
        { key: 'oldest', label: 'Oldest first', compare: (a, b) => (a.first || Infinity) - (b.first || Infinity) },
        { key: 'atk', label: 'Highest ATK', compare: (a, b) => b.atk - a.atk },
        { key: 'level', label: 'Highest Level', compare: (a, b) => b.level - a.level }
    ];
    const ERAS = [
        { key: '2026', label: '2026 – now', from: 2026, to: 9999 },
        { key: '2024', label: '2024 – 2025', from: 2024, to: 2025 },
        { key: '2020', label: '2020 – 2023', from: 2020, to: 2023 },
        { key: '2016', label: '2016 – 2019', from: 2016, to: 2019 },
        { key: '2010', label: '2010 – 2015', from: 2010, to: 2015 },
        { key: 'old', label: 'Before 2010', from: 1, to: 2009 }
    ];
    const PRINTS = [
        { key: 'tcg', label: 'The TCG' },
        { key: 'soon', label: 'Coming to the TCG' },
        { key: 'ocg', label: 'OCG only' }
    ];
    const ATTRIBUTE_ICONS = {
        LIGHT: ['#fde68a', '<circle cx="12" cy="12" r="4"></circle><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4"></path>'],
        DARK: ['#c9b2ff', '<path d="M15.5 3.5A9 9 0 1 0 20.5 15 7 7 0 0 1 15.5 3.5Z"></path>'],
        EARTH: ['#ddb98a', '<path d="M2.5 19 9 7l4.5 7.5L16 11l5.5 8Z"></path>'],
        WATER: ['#8fcbff', '<path d="M12 3C8 9 6 11.5 6 15a6 6 0 0 0 12 0c0-3.5-2-6-6-12Z"></path>'],
        FIRE: ['#ffa37e', '<path d="M12.5 3c1 4.5 5.5 6 5.5 11.5a6 6 0 0 1-12 0c0-3 2-4.5 2.5-7 1.5 1.2 2.2 2.3 2.2 3.5C12.2 9 12.8 6 12.5 3Z"></path>'],
        WIND: ['#93e6b4', '<path d="M3 9h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 17h7a2.5 2.5 0 1 1-2.5 2.5"></path>'],
        DIVINE: ['#ffe9a8', '<path d="m12 2.5 2.5 7 7 2.5-7 2.5-2.5 7-2.5-7-7-2.5 7-2.5Z"></path>']
    };
    const ICONS = {
        left: '<path d="m15 18-6-6 6-6"></path>',
        right: '<path d="m9 18 6-6-6-6"></path>',
        x: '<path d="M18 6 6 18M6 6l12 12"></path>',
        grid: '<rect x="3" y="3" width="7" height="7" rx="1"></rect><rect x="14" y="3" width="7" height="7" rx="1"></rect><rect x="3" y="14" width="7" height="7" rx="1"></rect><rect x="14" y="14" width="7" height="7" rx="1"></rect>',
        list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"></path>',
        link: '<path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"></path><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"></path>',
        quote: '<path d="M4 5h16v11H9l-5 4Z"></path><path d="M8 9.5h8M8 12.5h5"></path>'
    };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const QUICK_ROLES = 9;        // role chips before "Show all"; the roles in index.json are in order of use
    const QUICK_ROLES_PHONE = 5;
    const DECKS_SHOWN = 8;
    // A name quoted in card text, with straight or curly quotes
    const QUOTED = /["“]([^"”]+)["”]/g;

    const now = new Date();
    const TODAY = now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();

    // ---------- State ----------

    const NO_FILTERS = { q: '', text: false, roles: [], attrs: [], kind: '', type: '', lv: '', atk: '', arch: '', ban: '', era: '', print: '', zone: 'all' };
    const state = { ...NO_FILTERS, fmt: 'tcg', sort: 'top', view: 'grid', page: 1, card: 0, unknown: '', allRoles: false, filtersOpen: false, largeArt: false };

    let D = null;               // index.json without its rows
    let cards = [];             // every card, most played first
    let facets = [];
    let found = [];             // the cards that fit the filters, in the order shown
    let shownKey = '';
    const cardById = new Map();
    const cardByName = new Map();     // plain name -> card
    const archByName = new Map();     // lower-case name -> index in D.archetypes
    let archSizes = [];
    const texts = new Map();          // passcode -> card text
    const textLoads = new Map();      // file number -> promise
    const links = new Map();          // passcode -> { finds, finders, total, star }
    const linkLoads = new Map();      // file number -> promise
    const openLists = new Set();      // the long lists of the opened card that show everything
    const tiles = new Map();
    let searchTimer = 0;

    // ---------- Small helpers ----------

    const $ = id => document.getElementById(id);
    const count = n => n.toLocaleString('en-US');
    const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const icon = name => `<svg class="cb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
    const pref = {
        get(key) { try { return localStorage.getItem(key); } catch (_) { return null; } },
        set(key, value) { try { localStorage.setItem(key, value); } catch (_) { /* private mode */ } }
    };
    const day = d => `${d % 100} ${MONTHS[Math.floor(d / 100) % 100 - 1]} ${Math.floor(d / 10000)}`;
    const guideUrl = file => encodeURIComponent(file);
    const browserUrl = arch => `Card-Browser.html?archetype=${encodeURIComponent(arch)}`;

    /** Replace a container's HTML and keep keyboard focus on the same control. */
    const drawn = new WeakMap();
    function renderInto(el, html) {
        if (drawn.get(el) === html) return;
        drawn.set(el, html);
        const active = document.activeElement;
        const key = active && el.contains(active) ? active.getAttribute('data-focus') : null;
        el.innerHTML = html;
        if (!key) return;
        const next = [...el.querySelectorAll('[data-focus]')].find(n => n.getAttribute('data-focus') === key);
        if (next && !next.disabled) next.focus({ preventScroll: true });
    }

    // ---------- What a card is ----------

    const isMonster = c => c.kind < SPELL;
    const undated = c => !c.tcg && !c.ocg; // out, but the date isn't on file
    const zoneOf = c => (c.kind === SPELL ? 'spell' : c.kind === TRAP ? 'trap' : c.kind >= 3 ? 'extra' : 'main');
    const printOf = c => (undated(c) || (c.tcg && c.tcg <= TODAY) ? 'tcg' : c.tcg ? 'soon' : 'ocg');

    /** Released where that banlist applies. When Master Duel gets a card isn't on file: there, any released card counts. */
    const isOut = (c, fmt) => undated(c) || (fmt === 'md' ? c.first <= TODAY : !!c[fmt] && c[fmt] <= TODAY);
    const banOf = (c, fmt) => (c.ban ? c.ban[FORMATS.findIndex(f => f.key === fmt)] : 0);

    /** [word, colour] for a card on one banlist */
    function status(c, fmt) {
        if (!isOut(c, fmt)) return [c[fmt] || fmt === 'md' ? 'Not out yet' : `Not in the ${FORMATS.find(f => f.key === fmt).name}`, 'var(--cb-muted)'];
        const ban = BANS[banOf(c, fmt)];
        return [ban.name, ban.ink];
    }

    const stat = v => (v < 0 ? '?' : String(v));
    const levelText = (c, long) => (c.level < 0 ? '' : c.kind === LINK ? `Link-${c.level}` : `${c.kind === XYZ ? 'Rank' : long ? 'Level' : 'Lv'}\u00a0${c.level}`);
    const statText = c => (!isMonster(c) ? '' : c.kind === LINK ? stat(c.atk) : `${stat(c.atk)} / ${stat(c.def)}`);
    const roleNames = c => c.roles.map(i => D.roles[i]);

    /** "Dragon / Synchro / Tuner / Effect", "Quick-Play Spell" */
    function typeLine(c) {
        if (!isMonster(c)) return `${D.properties[c.prop] || ''} ${D.kinds[c.kind]}`.trim();
        const kind = c.kind === 1 && c.subs.length ? [] : [D.kinds[c.kind]];
        return [D.types[c.type], ...kind, ...c.subs.map(i => D.subtypes[i])].filter(Boolean).join(' / ');
    }

    const metaLine = c => (isMonster(c) ? [D.attributes[c.attr], levelText(c), statText(c)].filter(Boolean).join(' · ') : typeLine(c));

    function imageHtml(c, eager) {
        return `<img src="${IMAGE_BASE}/${c.id}.png" alt="" width="59" height="86"${eager ? '' : ' loading="lazy"'} decoding="async" data-fallback="${FALLBACK_IMAGE_BASE}/${c.id}.jpg">`;
    }

    // ---------- Filters ----------

    const slug = text => plain(text).replace(/ /g, '-');

    /** The select boxes: what they offer, and which cards fit a choice. `chip` names the choice once it's active. */
    function buildFacets() {
        const kinds = [
            ...D.kinds.slice(0, SPELL).map((name, i) => ({ key: slug(name), label: `${name} Monster`, test: c => c.kind === i })),
            ...D.subtypes.map((name, i) => ({ key: slug(name), label: `${name} Monster`, test: c => c.subs.includes(i) })),
            ...[[SPELL, 'Spell'], [TRAP, 'Trap']].flatMap(([kind, word]) => D.properties
                .map((name, i) => ({ key: `${slug(name)}-${word.toLowerCase()}`, label: `${name} ${word}`, test: c => c.kind === kind && c.prop === i }))
                .filter(o => cards.some(o.test)))
        ];
        const range = (list, chip) => list.map(n => ({ key: String(n), label: chip(n) }));
        const byName = list => list.map(name => ({ key: name, label: name }));

        facets = [
            { key: 'kind', label: 'Kind of card', any: 'Any kind', options: kinds, test: o => o.test },
            { key: 'type', label: 'Monster Type', any: 'Any Type', options: byName(D.types), test: o => { const i = D.types.indexOf(o.key); return c => c.type === i; } },
            { key: 'lv', label: 'Level, Rank or Link', any: 'Any', options: range(Array.from({ length: 13 }, (_, i) => i + 1), String), chip: o => `Level ${o.label}`, test: o => c => c.level === Number(o.key) },
            { key: 'atk', label: 'ATK', any: 'Any', options: range([1000, 1500, 2000, 2500, 3000, 4000], n => `${n} or more`), chip: o => `ATK ${o.label}`, test: o => c => c.atk >= Number(o.key) },
            { key: 'arch', label: 'Archetype', any: 'Any archetype', options: byName(D.archetypes), test: o => { const i = D.archetypes.indexOf(o.key); return c => c.archs.includes(i); } },
            { key: 'fmt', label: 'Banlist', options: FORMATS.map(f => ({ key: f.key, label: f.name })) },
            {
                key: 'ban', label: 'Status on that banlist', any: 'Any status', options: [1, 2, 3, 0].map(i => ({ key: BANS[i].key, label: BANS[i].name })),
                chip: o => `${o.label} in ${state.fmt === 'md' ? '' : 'the '}${FORMATS.find(f => f.key === state.fmt).name}`,
                test: o => { const i = BANS.findIndex(b => b.key === o.key); return c => banOf(c, state.fmt) === i && (i > 0 || isOut(c, state.fmt)); }
            },
            { key: 'era', label: 'First released', any: 'Any time', options: ERAS, test: o => c => c.year >= o.from && c.year <= o.to },
            { key: 'print', label: 'Available in', any: 'TCG or OCG', options: PRINTS, chip: o => (o.key === 'tcg' ? 'In the TCG' : o.label), test: o => c => printOf(c) === o.key }
        ];
    }

    const chosen = facet => facet.options.find(o => o.key === state[facet.key]);

    /** Drop choices from the URL that don't exist, so an old link still shows cards. */
    function checkChoices() {
        state.roles = state.roles.map(r => D.roles.find(name => slug(name) === slug(r))).filter(Boolean);
        state.attrs = state.attrs.map(a => a.toUpperCase()).filter(a => D.attributes.includes(a));
        facets.forEach(facet => {
            const wanted = state[facet.key];
            if (!wanted) return;
            const option = facet.options.find(o => o.key === wanted) || facet.options.find(o => slug(o.key) === slug(wanted));
            state[facet.key] = option ? option.key : facet.key === 'fmt' ? 'tcg' : '';
        });
    }

    /** The cards that fit, per zone and role counts included. */
    function find() {
        const tests = facets.filter(f => f.test && chosen(f)).map(f => f.test(chosen(f)));
        const roles = state.roles.map(r => D.roles.indexOf(r));
        const attrs = state.attrs.map(a => D.attributes.indexOf(a));
        const query = state.q.trim();
        // A phrase in quotes is only looked for in the card texts: "Dark Magician" finds the cards that name it.
        const inText = state.text && query.length > 1 ? straight(query) : '';
        const phraseOnly = /^".+"$/.test(inText);
        const rank = plain(query) && !phraseOnly ? ranker(query) : null;
        const ranks = new Map();

        const fits = c => {
            if (query) {
                const r = rank ? rank(c.plain) : -1;
                if (r < 0 && !(inText && textOf(c).includes(inText))) return false;
                ranks.set(c, r < 0 ? 9 : r);
            }
            return roles.every(r => c.roles.includes(r)) && (!attrs.length || attrs.includes(c.attr)) && tests.every(test => test(c));
        };

        const hits = cards.filter(fits);
        const zones = { all: hits.length, main: 0, extra: 0, spell: 0, trap: 0 };
        hits.forEach(c => { zones[c.zone]++; });
        const list = state.zone === 'all' ? hits : hits.filter(c => c.zone === state.zone);
        const roleCounts = D.roles.map(() => 0);
        list.forEach(c => c.roles.forEach(r => { roleCounts[r]++; }));

        const { compare } = SORTS.find(s => s.key === state.sort);
        if (compare) list.sort((a, b) => compare(a, b) || a.place - b.place);
        else if (query) list.sort((a, b) => ranks.get(a) - ranks.get(b) || a.place - b.place);
        return { list, zones, roleCounts };
    }

    // ---------- Card texts ----------

    const straight = text => text.toLowerCase().replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    const lowTexts = new Map();
    function textOf(c) {
        let low = lowTexts.get(c.id);
        if (low === undefined && texts.has(c.id)) lowTexts.set(c.id, low = straight(texts.get(c.id)));
        return low || '';
    }

    function loadText(file) {
        if (!textLoads.has(file)) {
            textLoads.set(file, getJson(`text-${file}.json`).then(list => {
                Object.entries(list).forEach(([id, text]) => texts.set(Number(id), text));
            }).catch(err => {
                textLoads.delete(file); // asked again next time
                throw err;
            }));
        }
        return textLoads.get(file);
    }

    const allTextsIn = () => D && texts.size >= cards.length;

    function loadAllTexts() {
        if (allTextsIn()) return;
        const label = $('ac-text-label');
        label.textContent = 'Loading card texts…';
        Promise.all(Array.from({ length: D.textFiles }, (_, i) => loadText(i))).then(() => {
            label.textContent = 'Search card text too';
            render();
        }).catch(() => {
            label.textContent = 'Card texts could not be loaded';
            state.text = false;
            render();
        });
    }

    /** What the cards of this file find in the Deck, and what finds them. */
    function loadLinks(file) {
        if (!linkLoads.has(file)) {
            linkLoads.set(file, getJson(`${file}.json`, LINK_DATA).then(list => {
                Object.entries(list).forEach(([id, [finds, total, finders, star]]) => links.set(Number(id), { finds, total, finders, star }));
                linkLoads.set(file, null); // here
            }).catch(err => {
                linkLoads.delete(file); // asked again next time
                throw err;
            }));
        }
        return linkLoads.get(file);
    }

    async function getJson(file, folder = DATA) {
        const response = await fetch(folder + file);
        if (!response.ok) throw new Error(`${response.status} for ${file}`);
        return response.json();
    }

    // ---------- Changing things ----------

    /** Change a filter: back to the first page, and out of an open card. */
    function set(change) {
        const wasOpen = !!state.card;
        Object.assign(state, change, { page: 1, card: 0, unknown: '' });
        writeUrl(false);
        render();
        if (!wasOpen) return;
        const bar = document.querySelector('.ac-bar');
        if (bar.getBoundingClientRect().top < 0) bar.scrollIntoView({ block: 'start' });
    }

    function toggle(key, value) {
        set({ [key]: state[key].includes(value) ? state[key].filter(v => v !== value) : state[key].concat(value) });
    }

    function openCard(id) {
        const fresh = !state.card;
        state.card = id;
        writeUrl(fresh); // a new history step, so Back on a phone closes the card
        renderPanel(true);
    }

    function closeCard() {
        if (!state.card) return;
        state.card = 0;
        if (history.state && history.state.card) {
            renderPanel();
            history.back();
        } else {
            writeUrl(false);
            renderPanel();
        }
    }

    function step(by) {
        const at = found.findIndex(c => c.id === state.card);
        const next = found[at + by];
        if (at >= 0 && next) openCard(next.id);
    }

    // ---------- URL ----------

    function readUrl() {
        const p = new URLSearchParams(location.search);
        const one = key => p.get(key) || '';
        const list = key => one(key).split(',').map(s => s.trim()).filter(Boolean).slice(0, 12);
        const oneOf = (options, value, fallback) => (options.find(o => o.key === value) || { key: fallback }).key;
        Object.assign(state, NO_FILTERS, {
            q: (p.get('q') || '').slice(0, 100), text: p.get('text') === '1', roles: list('role'), attrs: list('attr'),
            zone: oneOf(ZONES, p.get('zone'), 'all'), sort: oneOf(SORTS, p.get('sort'), 'top'),
            view: ['grid', 'list'].find(v => v === (p.get('view') || pref.get(VIEW_KEY))) || 'grid',
            fmt: oneOf(FORMATS, p.get('fmt') || pref.get(FORMAT_KEY), 'tcg'),
            kind: one('kind'), type: one('type'), lv: one('lv'), atk: one('atk'),
            arch: one('arch'), ban: one('ban'), era: one('era'), print: one('print')
        });

        const wanted = (p.get('card') || '').trim();
        const card = cardById.get(Number(wanted)) || cardByName.get(plain(wanted));
        state.card = card ? card.id : 0;
        state.unknown = wanted && !card ? wanted : '';
    }

    function filterParams() {
        const p = new URLSearchParams();
        const put = (key, value) => { if (value) p.set(key, value); };
        put('q', state.q.trim());
        put('text', state.text ? '1' : '');
        put('role', state.roles.join(','));
        put('attr', state.attrs.join(','));
        ['kind', 'type', 'lv', 'atk', 'arch', 'ban', 'era', 'print'].forEach(key => put(key, state[key]));
        put('zone', state.zone === 'all' ? '' : state.zone);
        put('sort', state.sort === 'top' ? '' : state.sort);
        put('view', state.view === 'grid' ? '' : state.view);
        put('fmt', state.fmt === 'tcg' ? '' : state.fmt);
        return p;
    }

    function writeUrl(push) {
        const p = filterParams();
        if (state.card) p.set('card', state.card);
        const url = `${location.pathname}${p.toString() ? `?${p}` : ''}`;
        if (push) history.pushState({ card: true }, '', url);
        else history.replaceState(state.card ? history.state : null, '', url);
    }

    // ---------- Drawing ----------

    function render() {
        if (!D) return;
        const result = find();
        found = result.list;
        renderSearch();
        renderRoles(result.roleCounts);
        renderFilters();
        renderZones(result.zones);
        renderStatus();
        renderResults();
        renderPanel();
        if (state.text) loadAllTexts();
    }

    function renderSearch() {
        const input = $('ac-q');
        if (input.value !== state.q && document.activeElement !== input) input.value = state.q;
        else if (!state.q && input.value.trim()) input.value = '';
        $('ac-text').checked = state.text;

        // Typing an archetype's name offers all of its cards.
        const q = plain(state.q);
        const hits = q.length < 3 || state.arch ? [] : D.archetypes.map((name, i) => ({ name, i, key: plain(name) }))
            .filter(a => a.key.startsWith(q) && archSizes[a.i] > 1)
            .sort((a, b) => a.key.length - b.key.length).slice(0, 3);
        const box = $('ac-arch-hits');
        box.hidden = !hits.length;
        renderInto(box, hits.length ? `<span>Archetypes:</span>${hits.map(a => `
            <button type="button" class="cb-btn" data-action="arch" data-value="${esc(a.name)}" data-focus="hit:${a.i}">${esc(a.name)}<span class="cb-count">${plural(archSizes[a.i], 'card')}</span></button>`).join('')}` : '');
    }

    function renderRoles(counts) {
        const quick = D.roles.slice(0, PHONE.matches ? QUICK_ROLES_PHONE : QUICK_ROLES);
        const names = state.allRoles ? D.roles : quick.concat(state.roles.filter(r => !quick.includes(r)));
        renderInto($('ac-roles'), names.map(name => {
            const n = counts[D.roles.indexOf(name)];
            const on = state.roles.includes(name);
            return `<button type="button" class="cb-chip${!on && !n ? ' is-zero' : ''}" data-action="role" data-value="${esc(name)}" data-focus="role:${esc(name)}" aria-pressed="${on}">${esc(name)}<span class="cb-count">${count(n)}</span></button>`;
        }).join('') + `<button type="button" class="cb-link-btn" data-action="all-roles" data-focus="all-roles" aria-expanded="${state.allRoles ? 'true' : 'false'}">${state.allRoles ? 'Show fewer' : `Show all ${D.roles.length}`}</button>`);
    }

    function buildFilters() {
        const attributes = D.attributes.map(name => {
            const [ink, path] = ATTRIBUTE_ICONS[name];
            return `<button type="button" class="ac-attr" data-action="attr" data-value="${name}" aria-label="${name}" title="${name}" aria-pressed="false" style="color: ${ink}"><svg class="cb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${path}</svg></button>`;
        }).join('');
        const boxes = facets.map(f => `
            <label class="ac-facet"><span>${esc(f.label)}</span>
                <select data-facet="${f.key}">${f.any ? `<option value="">${esc(f.any)}</option>` : ''}${f.options.map(o => `<option value="${esc(o.key)}">${esc(o.label)}</option>`).join('')}</select>
            </label>`).join('');
        $('ac-filters').innerHTML = `
            <div class="ac-facet" role="group" aria-label="Attribute"><span>Attribute</span><div class="ac-attrs">${attributes}</div></div>${boxes}`;
        $('ac-sort').innerHTML = SORTS.map(s => `<option value="${s.key}">${s.label}</option>`).join('');
    }

    function activeFilters() {
        return [
            ...state.roles.map(r => ({ key: 'roles', value: r, name: r })),
            ...state.attrs.map(a => ({ key: 'attrs', value: a, name: a })),
            ...facets.filter(f => f.any && chosen(f)).map(f => ({ key: f.key, value: '', name: f.chip ? f.chip(chosen(f)) : chosen(f).label }))
        ];
    }

    function renderFilters() {
        document.querySelectorAll('#ac-filters [data-action="attr"]').forEach(b => b.setAttribute('aria-pressed', String(state.attrs.includes(b.dataset.value))));
        document.querySelectorAll('#ac-filters select').forEach(select => {
            select.value = state[select.dataset.facet];
            select.classList.toggle('is-set', select.dataset.facet !== 'fmt' && !!select.value);
        });
        const n = activeFilters().filter(f => f.key !== 'roles').length;
        const button = $('ac-filters-toggle');
        button.textContent = `${state.filtersOpen ? 'Hide filters' : 'Filters'}${n ? ` (${n})` : ''}`;
        button.setAttribute('aria-expanded', String(state.filtersOpen));
        $('ac-filters').classList.toggle('is-open', state.filtersOpen);
        $('ac-sort').value = state.sort;
    }

    function renderZones(zones) {
        renderInto($('ac-zones'), ZONES.map(z => `
            <button type="button" data-action="zone" data-value="${z.key}" data-focus="zone:${z.key}" aria-pressed="${state.zone === z.key}"><span class="cb-zone-long">${z.label}</span><span class="cb-zone-short">${z.short}</span><span class="cb-count">${count(zones[z.key])}</span></button>`).join(''));
        renderInto($('ac-view'), [['grid', 'Grid'], ['list', 'List']].map(([key, label]) => `
            <button type="button" data-action="view" data-value="${key}" data-focus="view:${key}" aria-pressed="${state.view === key}">${icon(key)}${label}</button>`).join(''));
    }

    function renderStatus() {
        $('ac-status').innerHTML = `<strong>${count(found.length)}</strong> card${found.length === 1 ? '' : 's'}`;
        const active = activeFilters();
        renderInto($('ac-active'), active.map((f, i) => `
            <button type="button" class="cb-active" data-action="remove" data-key="${f.key}" data-value="${esc(f.value)}" data-focus="off:${i}" aria-label="Remove filter: ${esc(f.name)}">${esc(f.name)}${icon('x')}</button>`).join('')
            + (active.length || state.q ? '<button type="button" class="cb-link-btn" data-action="clear" data-focus="clear">Clear all</button>' : ''));

        const at = D.archetypes.indexOf(state.arch);
        const links = $('ac-arch-links');
        links.hidden = at < 0;
        if (at >= 0) links.innerHTML = archLinks(at);
    }

    function archLinks(at) {
        const name = D.archetypes[at];
        const guide = D.archetypePages[at];
        return `${guide ? `<a href="${guideUrl(guide)}">${esc(name)} deck guide</a>` : ''}<a href="${browserUrl(name)}">${esc(name)} card browser</a>`;
    }

    function tile(c) {
        const key = `${c.id}:${state.fmt}`;
        if (tiles.has(key)) return tiles.get(key);
        const ban = banOf(c, state.fmt);
        const print = printOf(c);
        const badge = print === 'soon' ? `<span class="cb-badge cb-badge--soon">TCG ${day(c.tcg).replace(/ \d+$/, '')}</span>` : print === 'ocg' ? '<span class="cb-badge cb-badge--ocg">OCG</span>' : '';
        const speech = [print === 'soon' ? 'coming to the TCG' : print === 'ocg' ? 'OCG only' : '', ban ? BANS[ban].name : ''].filter(Boolean).join(', ');
        const box = document.createElement('template');
        box.innerHTML = `
            <button type="button" class="cb-tile" data-action="open" data-id="${c.id}">
                <span class="cb-art">${imageHtml(c)}
                    <span class="cb-art-badges" aria-hidden="true">${badge}</span>
                    <span class="cb-art-ban" aria-hidden="true">${ban ? `<span class="cb-badge cb-badge--${BANS[ban].key}">${BANS[ban].name}</span>` : ''}</span>
                </span>
                <span class="cb-tile-name cb-clamp2">${esc(c.name)}</span>${speech ? `<span class="cb-visually-hidden">, ${speech}</span>` : ''}
                <span class="cb-tile-meta">${esc(metaLine(c))}</span>
                <span class="ac-does">${esc(roleNames(c).slice(0, 2).join(', '))}</span>
            </button>`.trim();
        const node = box.content.firstElementChild;
        if (tiles.size > 2000) tiles.clear();
        tiles.set(key, node);
        return node;
    }

    function row(c) {
        const [word, ink] = status(c, state.fmt);
        return `
            <tr>
                <td class="cb-col-card"><button type="button" class="cb-row-card" data-action="open" data-id="${c.id}">${imageHtml(c)}<span>${esc(c.name)}</span></button></td>
                <td class="cb-col-type">${esc(typeLine(c))}</td>
                <td class="cb-col-lv">${esc([D.attributes[c.attr], levelText(c)].filter(Boolean).join(' · ') || '—')}</td>
                <td class="cb-col-stats cb-num">${esc(statText(c) || '—')}</td>
                <td class="cb-col-ban cb-ban-text" style="color: ${ink}">${esc(word)}</td>
                <td class="cb-col-roles ac-row-does">${esc(roleNames(c).slice(0, 3).join(', '))}</td>
            </tr>`;
    }

    function renderResults() {
        const box = $('ac-results');
        const shown = found.slice(0, state.page * PER_PAGE);
        const key = [state.view, state.fmt, shown.length, found.length, shown.map(c => c.id).join(), state.unknown, state.text && !allTextsIn()].join('|');
        if (key === shownKey) return; // the same cards: keep what's there, and the focus on it
        shownKey = key;

        const notice = state.unknown ? `<p class="ac-note">${/^\d+$/.test(state.unknown) ? 'The card in that link' : `“${esc(state.unknown)}”`} isn't in the list. Here are all the others.</p>` : '';
        if (!shown.length) {
            const waiting = state.text && !allTextsIn();
            box.innerHTML = `
                <div class="cb-empty">
                    <p class="cb-empty-title">${waiting ? 'Looking through the card texts…' : 'No card fits all of that'}</p>
                    ${waiting ? '' : `<p class="cb-empty-note">Try removing a filter${state.q && !state.text ? ', or search the card text too' : ''}.</p>
                    ${state.q && !state.text ? '<button type="button" class="cb-btn cb-btn--primary" data-action="text-on">Search card text too</button> ' : ''}<button type="button" class="cb-btn" data-action="clear">Clear all</button>`}
                </div>`;
            return;
        }

        box.innerHTML = notice;
        if (state.view === 'grid') {
            const grid = document.createElement('div');
            grid.className = 'cb-grid ac-grid';
            grid.append(...shown.map(tile));
            box.append(grid);
        } else {
            box.insertAdjacentHTML('beforeend', `
                <div class="cb-table-wrap"><table class="cb-table ac-table">
                    <caption class="cb-visually-hidden">Cards that fit the filters</caption>
                    <thead><tr>
                        <th scope="col">Card</th><th scope="col" class="cb-col-type">Type</th><th scope="col" class="cb-col-lv">Attribute, Level</th>
                        <th scope="col">ATK / DEF</th><th scope="col">${esc(FORMATS.find(f => f.key === state.fmt).name)}</th><th scope="col" class="cb-col-roles">What it does</th>
                    </tr></thead>
                    <tbody>${shown.map(row).join('')}</tbody>
                </table></div>`);
        }
        const left = found.length - shown.length;
        if (left > 0) {
            box.insertAdjacentHTML('beforeend', `
                <div class="ac-more"><button type="button" class="cb-btn cb-btn--primary" data-action="more">Show ${Math.min(left, PER_PAGE)} more</button><p>${count(left)} more to see</p></div>`);
        }
    }

    function showMore() {
        const at = state.page * PER_PAGE;
        state.page++;
        renderResults();
        // Keyboard readers carry on at the first new card.
        const next = document.querySelectorAll('#ac-results [data-action="open"]')[at];
        if (next) next.focus({ preventScroll: true });
    }

    // ---------- The card panel ----------

    function renderPanel(moved) {
        const panel = $('ac-panel');
        const c = cardById.get(state.card);
        document.title = `${c ? `${c.name} | All cards` : 'All Yu-Gi-Oh! Cards: Search by Name or Effect'} | Archetype Nexus`;
        document.documentElement.classList.toggle('ac-locked', !!c);
        if (!c) {
            if (panel.open) panel.close(); // the browser puts the focus back on the card's tile
            return;
        }
        panel.classList.toggle('is-large-art', state.largeArt);
        if (moved) openLists.clear();
        renderInto(panel, panelHtml(c));
        if (moved) panel.scrollTop = 0;
        if (!panel.open) {
            panel.showModal();
            $('ac-card-name').focus({ preventScroll: true });
        }
        if (!texts.has(c.id)) {
            loadText(c.id % D.textFiles).then(() => { if (state.card === c.id) renderPanel(); }, () => {
                const box = $('ac-card-text');
                if (box && state.card === c.id) box.textContent = 'The card text could not be loaded.';
            });
        }
        // Without this file the panel only lacks these two lists
        const loadingLinks = loadLinks(c.id % LINK_FILES);
        if (loadingLinks) loadingLinks.then(() => { if (state.card === c.id) renderPanel(); }, () => {});
    }

    function panelHtml(c) {
        const at = found.indexOf(c);
        const release = [
            c.tcg ? (c.tcg > TODAY ? `Coming to the TCG on ${day(c.tcg)}` : `TCG ${day(c.tcg)}`) : '',
            c.ocg ? `OCG ${day(c.ocg)}` : ''
        ].filter(Boolean).join(' · ') || 'Release date unknown';
        const info = [D.attributes[c.attr], levelText(c, true), c.scale >= 0 ? `Pendulum Scale ${c.scale}` : ''].filter(Boolean).join(' · ');
        const bans = FORMATS.map(f => [f.name, ...status(c, f.key), f.key === state.fmt])
            .concat([['Genesys', plural(c.points, 'point'), c.points ? '#fcd34d' : '#86efac', false]]);
        const decks = c.decks.slice(0, DECKS_SHOWN).map(i => (D.deckPages[i] ? `<a href="${guideUrl(D.deckPages[i])}">${esc(D.decks[i])}</a>` : esc(D.decks[i]))).join(', ');
        const more = c.decks.length - DECKS_SHOWN;

        return `
            <div class="cb-detail-nav ac-panel-nav">
                <span class="cb-detail-pos">${at < 0 ? '' : `Card ${count(at + 1)} of ${count(found.length)}`}</span>
                <button type="button" class="cb-btn cb-btn--icon" data-action="prev" data-focus="prev" aria-label="Previous card"${at <= 0 ? ' disabled' : ''}>${icon('left')}</button>
                <button type="button" class="cb-btn cb-btn--icon" data-action="next" data-focus="next" aria-label="Next card"${at < 0 || at >= found.length - 1 ? ' disabled' : ''}>${icon('right')}</button>
                <button type="button" class="cb-btn cb-btn--icon" data-action="close" data-focus="close" aria-label="Close the card">${icon('x')}</button>
            </div>
            <div class="ac-card-top">
                <button type="button" class="cb-detail-art" data-action="art" data-focus="art" aria-pressed="${state.largeArt ? 'true' : 'false'}" aria-label="Show ${esc(c.name)} larger">${imageHtml(c, true)}</button>
                <div class="cb-detail-head">
                    <h2 class="cb-detail-name" id="ac-card-name" tabindex="-1">${esc(c.name)}</h2>
                    <p class="cb-detail-type">${esc(typeLine(c))}</p>
                    ${isMonster(c) ? `<p class="cb-detail-stats">${esc(info)}</p>
                    <p class="cb-detail-atk">ATK ${stat(c.atk)}${c.kind === LINK ? '' : ` <span aria-hidden="true">/</span> DEF ${stat(c.def)}`}</p>` : ''}
                    <p class="cb-detail-release">${esc(release)}</p>
                </div>
            </div>
            <p class="cb-desc ac-text" id="ac-card-text">${texts.has(c.id) ? linkedText(c) || 'This card has no text.' : 'Loading the card text…'}</p>
            <div class="ac-bans">${bans.map(([where, word, ink, current]) => `
                <div class="cb-ban-cell${current ? ' is-current' : ''}"><span class="cb-ban-fmt">${where}</span><span class="cb-ban-status" style="color: ${ink}">${esc(word)}</span></div>`).join('')}
            </div>
            ${c.roles.length ? `
            <h3>What it does</h3>
            <div class="cb-chip-list">${roleNames(c).map(r => `<button type="button" class="cb-chip" data-action="only-role" data-value="${esc(r)}" data-focus="does:${esc(r)}" aria-label="Show all cards tagged ${esc(r)}">${esc(r)}</button>`).join('')}</div>` : ''}
            ${linksHtml(c)}
            <h3>Who plays it</h3>
            <p>In ${c.tops ? `<strong>${c.tops}</strong>` : 'none'} of ${D.topLists} top-cut lists from the last 12 months.</p>
            ${decks ? `<p>In ${plural(c.decks.length, 'test deck')} on this site: ${decks}${more > 0 ? ` and ${more} more` : ''}.</p>` : ''}
            ${c.archs.length ? `
            <h3>Archetypes</h3>
            <ul class="ac-archs">${c.archs.map(i => `
                <li><button type="button" class="cb-btn" data-action="arch" data-value="${esc(D.archetypes[i])}" data-focus="arch:${i}">${esc(D.archetypes[i])}<span class="cb-count">${plural(archSizes[i], 'card')}</span></button>${D.archetypePages[i] ? `<a href="${guideUrl(D.archetypePages[i])}">Deck guide</a>` : ''}<a href="${browserUrl(D.archetypes[i])}">Card browser</a></li>`).join('')}
            </ul>` : ''}
            <div class="cb-detail-actions ac-actions">
                <button type="button" class="cb-btn" data-action="mentions" data-focus="mentions">${icon('quote')}<span>Cards that name it</span></button>
                <button type="button" class="cb-btn" data-action="copy" data-focus="copy">${icon('link')}<span>Copy link</span></button>
            </div>`;
    }

    /** What the card finds in the Deck, per effect, and which cards find it. */
    function linksHtml(c) {
        const link = links.get(c.id);
        if (!link) return '';
        const { finds, finders, total, star } = link;
        return `
            ${finds.length ? `<h3>What it finds in the Deck</h3>${finds.map(([kind, say, of, ids, note], i) => `
            <div class="ac-finds" style="--ink: ${LINK_INKS[kind]}"><p>${esc(say)}${/[.!?]$/.test(say) ? '' : '.'}</p>${cardChips(ids, of, FINDS_SHOWN, `finds${i}`)}${note ? `<p class="ac-find-note">${esc(note)}</p>` : ''}</div>`).join('')}` : ''}
            ${finders.length ? `<h3>What finds it</h3>${cardChips(finders, total, FINDERS_SHOWN, 'finders')}` : ''}
            ${star ? `<p class="ac-map-link"><a href="Search-Map.html#${star}/${c.id}">See it on the search map</a></p>` : ''}`;
    }

    /** Cards as chips that open them: the first few, all of the file's on request, and how many there are beyond that. */
    function cardChips(ids, total, few, key) {
        const cards = ids.map(id => cardById.get(id)).filter(Boolean);
        const all = openLists.has(key) || cards.length <= few + 1; // no button to show a single card
        const rest = total - ids.length;
        return `<div class="cb-chip-list">${(all ? cards : cards.slice(0, few)).map(c => `<button type="button" class="cb-chip" data-action="open" data-id="${c.id}" data-focus="${key}:${c.id}"><span>${esc(c.name)}</span></button>`).join('')}${
            all ? '' : `<button type="button" class="cb-chip cb-chip--ghost" data-action="all-links" data-value="${key}" data-focus="${key}:all">Show more (${count(total)} in all)</button>`}${
            all && rest > 0 ? `<span class="ac-rest">and ${count(rest)} more</span>` : ''}</div>`;
    }

    /** Card text with the cards and archetypes it names turned into links to them. */
    function linkedText(c) {
        const text = texts.get(c.id);
        let out = '';
        let from = 0;
        for (const m of text.matchAll(QUOTED)) {
            const card = cardByName.get(plain(m[1]));
            const arch = archByName.get(m[1].toLowerCase());
            if (card === c || (!card && arch === undefined)) continue;
            const target = card ? `data-action="open" data-id="${card.id}" title="Open ${esc(card.name)}"`
                : `data-action="arch" data-value="${esc(D.archetypes[arch])}" title="All ${esc(D.archetypes[arch])} cards"`;
            out += `${esc(text.slice(from, m.index))}<button type="button" class="cb-text-link" ${target} data-focus="text:${m.index}">${esc(m[0])}</button>`;
            from = m.index + m[0].length;
        }
        return out + esc(text.slice(from));
    }

    function copyLink(button) {
        const url = `${location.origin}${location.pathname}?card=${state.card}`;
        const label = button.querySelector('span');
        const say = word => {
            label.textContent = word;
            setTimeout(() => { label.textContent = 'Copy link'; }, 1600);
        };
        if (!navigator.clipboard) { window.prompt('Copy this link', url); return; }
        navigator.clipboard.writeText(url).then(() => say('Copied'), () => window.prompt('Copy this link', url));
    }

    // ---------- Events ----------

    const actions = {
        role: b => toggle('roles', b.dataset.value),
        attr: b => toggle('attrs', b.dataset.value),
        'all-roles': () => { state.allRoles = !state.allRoles; render(); },
        filters: () => { state.filtersOpen = !state.filtersOpen; renderFilters(); },
        zone: b => set({ zone: b.dataset.value }),
        view: b => { pref.set(VIEW_KEY, b.dataset.value); set({ view: b.dataset.value }); },
        remove: b => (Array.isArray(state[b.dataset.key]) ? toggle(b.dataset.key, b.dataset.value) : set({ [b.dataset.key]: '' })),
        clear: () => set({ ...NO_FILTERS }),
        'text-on': () => set({ text: true }),
        more: showMore,
        open: b => openCard(Number(b.dataset.id)),
        close: closeCard,
        prev: () => step(-1),
        next: () => step(1),
        arch: b => set({ ...NO_FILTERS, arch: b.dataset.value }),
        'only-role': b => set({ ...NO_FILTERS, roles: [b.dataset.value] }),
        mentions: () => set({ ...NO_FILTERS, q: `"${cardById.get(state.card).name}"`, text: true }),
        copy: copyLink,
        'all-links': b => { openLists.add(b.dataset.value); renderPanel(); },
        art: () => { state.largeArt = !state.largeArt; renderPanel(); }
    };

    function bindEvents() {
        document.addEventListener('click', e => {
            const button = e.target.closest && e.target.closest('[data-action]');
            if (button && actions[button.dataset.action]) actions[button.dataset.action](button);
            else if (e.target === $('ac-panel')) closeCard(); // the dimmed page beside the panel
        });
        $('ac-q').addEventListener('input', e => {
            clearTimeout(searchTimer);
            const { value } = e.target;
            searchTimer = setTimeout(() => set({ q: value }), 90);
        });
        $('ac-text').addEventListener('change', e => set({ text: e.target.checked }));
        $('ac-sort').addEventListener('change', e => set({ sort: e.target.value }));
        $('ac-filters').addEventListener('change', e => {
            const key = e.target.dataset.facet;
            if (!key) return;
            if (key === 'fmt') pref.set(FORMAT_KEY, e.target.value);
            set({ [key]: e.target.value });
        });
        $('ac-panel').addEventListener('cancel', e => { e.preventDefault(); closeCard(); }); // Esc
        $('ac-panel').addEventListener('close', closeCard); // a browser can also close it by itself
        document.addEventListener('keydown', e => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (state.card && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
                step(e.key === 'ArrowLeft' ? -1 : 1);
                e.preventDefault();
            } else if (e.key === '/' && !state.card && !/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName)) {
                $('ac-q').focus();
                e.preventDefault();
            }
        });
        document.addEventListener('error', e => {
            const img = e.target;
            if (!img || img.tagName !== 'IMG' || !img.dataset.fallback) return;
            const { fallback } = img.dataset;
            delete img.dataset.fallback;
            img.src = fallback;
        }, true);
        window.addEventListener('popstate', () => {
            readUrl();
            checkChoices();
            render();
        });
        PHONE.addEventListener('change', render);
    }

    // ---------- Start ----------

    function prepare(index) {
        const { cards: rows, ...rest } = index;
        D = rest;
        cards = rows.map(values => {
            const c = {};
            COL.forEach((key, i) => { c[key] = values[i]; });
            c.plain = plain(c.name);
            c.zone = zoneOf(c);
            c.first = c.tcg && c.ocg ? Math.min(c.tcg, c.ocg) : c.tcg || c.ocg;
            c.year = Math.floor(c.first / 10000);
            return c;
        });
        // Most played first; scripts/build-all-cards.js orders names.json the same way.
        const year = c => Math.floor((c.tcg || c.ocg) / 10000);
        cards.sort((a, b) => b.tops - a.tops || b.decks.length - a.decks.length || year(b) - year(a) || (a.name < b.name ? -1 : 1));
        archSizes = D.archetypes.map(() => 0);
        cards.forEach((c, i) => {
            c.place = i;
            cardById.set(c.id, c);
            cardByName.set(c.plain, c);
            c.archs.forEach(a => { archSizes[a]++; });
        });
        D.archetypes.forEach((name, i) => archByName.set(name.toLowerCase(), i));
        if (!PHONE.matches) $('ac-q').placeholder = `Search ${count(cards.length)} cards by name`;
    }

    function skeleton() {
        $('ac-results').innerHTML = `<div class="cb-grid ac-grid" aria-hidden="true">${'<div class="cb-skeleton"></div>'.repeat(12)}</div>`;
    }

    async function start() {
        skeleton();
        try {
            prepare(await getJson('index.json'));
        } catch (err) {
            console.error('[AllCards] The cards could not be loaded', err);
            $('ac-status').textContent = '';
            $('ac-results').innerHTML = '<div class="cb-message">The cards could not be loaded. Check your connection and refresh the page.</div>';
            return;
        }
        buildFacets();
        readUrl();
        checkChoices();
        buildFilters();
        bindEvents();
        render();
    }

    start();
})();
