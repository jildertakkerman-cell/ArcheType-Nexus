// scripts/build-tournament-tops.js
// "Recent Tournament Tops" on the deck pages: each archetype's newest TCG top cuts on YGOProDeck.
//
//   node scripts/build-tournament-tops.js                      fetch everything and rebuild
//   node scripts/build-tournament-tops.js --data <file>        card names from a saved cardinfo.php?misc=yes dump
//   node scripts/build-tournament-tops.js --only=Angelechy     print one archetype's result, write nothing
//                                                              (skips the scan of every archetype's newest lists)
//   node scripts/build-tournament-tops.js --topping            only the scan, for assets/data/topping-now.json
//
// Every week:
// 1. Reads which archetype each deck page is about: the name it passes to CardLoader.renderDeckResourcesCompact,
//    which is also the tag YGOProDeck files that archetype's decks under ("Snake-Eye"). Its name in
//    assets/js/archetypes-index.js is kept as a second name when it differs ("Snake-Eyes").
// 2. Asks YGOProDeck's deck search (getDecks.php, category Tournament Meta Decks) for each archetype's lists.
//    That search finds every list that runs the archetype's cards, so a list only counts as one of its tops
//    when the deck's name names it too: "Angelechy Toon" is a top for Angelechy and for Toon, but a Toon deck
//    with two Artifact Lancea isn't an Artifact top. Names are matched longest first, so a "Dark Magician"
//    deck doesn't also count for "Magician". Where lists use a shorter name than the page ("Adventurer" for
//    Adventurer Token), DECK_NAMES adds it. The newest lists of every archetype are read as well (SCAN_DAYS),
//    for pages whose name YGOProDeck doesn't use as a tag ("Light and Darkness Ritual").
//    Only lists with an event date, a placement and an event name are used, and none marked OCG.
// 3. Writes assets/data/tournament-tops/<file>.json per archetype (fileKey below; the page script uses the same):
//      state "tops":  its newest tops (up to KEEP): newest event first, then best placement, then most players.
//                     The first one's whole list is kept as "featured". Tops found in earlier weeks stay, so a
//                     top is still listed after it drops out of YGOProDeck's newest results.
//      state "cards": no list is named after it, but other decks' tops run its cards: where, and which ones.
//    An archetype with neither gets no file, and its page shows no section. index.json lists every file.
//    When the first page of an archetype's search has no top and none was found before, older pages are read
//    too (up to DEEP_PAGES).
// 4. Counts the scanned lists of the last TOPPING_DAYS days per archetype and writes assets/data/topping-now.json,
//    for the homepage's "Topping now" section and filter (assets/js/topping-now.js).
//
// scripts/probe-generic-searchers.mjs --tops then plays the featured list's generic searchers out in the duel engine
// and adds what they fetch to its file (featured.routes), for the section's opening hands.
//
// assets/js/tournament-tops.js draws the section from these files; card-loader.js loads it on every deck page.
// The files carry no build date, so they only change, and get committed, when a result changes.
// If YGOProDeck can't be reached the files stay as they are (exit 0). getDecks.php is the endpoint behind its own
// deck search, not a documented API: if its shape changes this script says so and writes nothing.

'use strict';

const fs = require('fs');
const path = require('path');
const { format } = require('./lib/tournament-tops-format.js');

const ROOT = path.join(__dirname, '..');
const PAGES_DIR = path.join(ROOT, 'pages');
const DATA_DIR = path.join(ROOT, 'assets', 'data');
const DECK_DIR = path.join(DATA_DIR, 'decklists');
const OUT_DIR = path.join(DATA_DIR, 'tournament-tops');
const CARD_API = 'https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes';
const TOPPING_FILE = path.join(DATA_DIR, 'topping-now.json');
const DECK_API = 'https://ygoprodeck.com/api/decks/getDecks.php?_sft_category=Tournament%20Meta%20Decks';
const AGENT = { 'User-Agent': 'Mozilla/5.0' };

const PAGE = 20;            // lists per page: getDecks.php ignores "limit"
const KEEP = 20;            // tops kept per archetype
const SEEN = 8;             // lists kept for an archetype whose cards only top in other decks
const DEEP_PAGES = 3;       // pages read when the first one has no top and none is known
const SCAN_DAYS = 35;       // the newest lists of every archetype, this far back: twice TOPPING_DAYS and a week to spare ...
const SCAN_PAGES = 50;      // ... and no more pages than this
const TOPPING_DAYS = 14;    // "Topping now" counts this many days, and compares them with as many before
const TOPPING_MIN = 20;     // fewer lists than this say nothing: topping-now.json stays as it is
const TOPPING_WINNERS = 3;  // event winners shown there
const PAUSE = 700;          // ms between requests to YGOProDeck
const RETRIES = 2;
const MAX_FAILED = 0.25;    // more archetypes than this failing: YGOProDeck is down, write nothing

// Words YGOProDeck's list names use for an archetype besides its page's name ("Adventurer Spright"), by file key.
// Only for reading deck names: searches and "its own cards" still go by the page's name.
const DECK_NAMES = {
    'adventurer-token': ['Adventurer'],
    'atlantis-city-of-the-sea-dragon': ['Atlantis'],
    'live-twin': ['Evil Twin'],
    'magical-musket': ['Magical Musketeer'],
    'noble-knight': ['Infernoble Knight'],
    'p-u-n-k': ['P.U.N.K']
};

const args = process.argv.slice(2);
const opt = name => { const a = args.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };
const dataFile = args.includes('--data') ? args[args.indexOf('--data') + 1] : null;
const ONLY = opt('only');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const iso = date => date.toISOString().slice(0, 10);
const TODAY = iso(new Date());
const shiftDate = (date, days) => iso(new Date(Date.parse(date) + days * 86400000));
const daysAgo = n => iso(new Date(Date.now() - n * 86400000));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const writeIfChanged = (file, text) => {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return true;
};

// The data file for an archetype. assets/js/tournament-tops.js has the same function: change both.
// "/" stays apart from other punctuation, so "D/D" and "D.D." get files of their own.
const fileKey = name => String(name).toLowerCase().replace(/\//g, '_').replace(/[^a-z0-9_]+/g, '-').replace(/^-+|-+$/g, '');

// ---------- Text from YGOProDeck ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘' };
const clean = value => String(value == null ? '' : value)
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, e) => {
        if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? whole;
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    })
    .replace(/\s+/g, ' ')
    .trim();

// "Tournament: Belfast WCQ Regional – December 13th 2026"
function eventDate(description) {
    const text = clean(String(description || '').replace(/<[^>]+>/g, ' '));
    const m = /([A-Z][a-z]+ \d{1,2})(?:st|nd|rd|th)?,? (20\d\d)/.exec(text);
    const d = m ? new Date(`${m[1]} ${m[2]} 12:00 UTC`) : null;
    return d && !isNaN(d) ? iso(d) : null;
}

// Any YouTube link as a plain watch link; anything else is dropped
function youtube(link) {
    const m = /^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(String(link || ''));
    return m ? `https://www.youtube.com/watch?v=${m[1]}` : null;
}

const passcodes = value => {
    try { return (JSON.parse(value || '[]') || []).map(Number).filter(n => n > 0); } catch (error) { return []; }
};

// Winner 1, Runner-Up 2, "Top 8" 8, "3rd Place" 3; anything else after those
function rank(place) {
    const p = String(place).toLowerCase();
    if (/winner|champion|1st/.test(p)) return 1;
    if (/runner|2nd|finalist/.test(p)) return 2;
    const m = /top\s*(\d+)/.exec(p) || /(\d+)(?:st|nd|rd|th)/.exec(p);
    return m ? Number(m[1]) : 999;
}
// Newest event first, then best placement, then the bigger event
const newestFirst = (a, b) => b.date.localeCompare(a.date) || rank(a.place) - rank(b.place) || (b.players || 0) - (a.players || 0) || b.id - a.id;

// A getDecks.php row as a tournament list, or null when it isn't a usable TCG top
function toList(row) {
    const description = String(row.deck_description || '');
    // Newer lists say "Tournament Meta Decks (TCG)"; older ones, from TCG events too, carry no format
    if (/\bOCG\b/.test(description.replace(/<[^>]+>/g, ' ').slice(0, 200))) return null;
    const date = eventDate(description);
    const event = clean(row.tournamentName);
    const place = clean(row.tournamentPlacement);
    if (!date || date > TODAY || !event || !place) return null;
    const players = parseInt(row.tournamentPlayerCount, 10);
    const slug = String(row.pretty_url || '');
    return {
        id: Number(row.deckNum),
        deck: clean(row.deck_name),
        path: /^[A-Za-z0-9-]+$/.test(slug) ? slug : '',
        date,
        event,
        place,
        player: clean(row.tournamentPlayerName),
        players: players > 0 ? players : null,
        video: youtube(row.youtube_link),
        main: passcodes(row.main_deck),
        extra: passcodes(row.extra_deck),
        side: passcodes(row.side_deck)
    };
}

// What the page shows in a table row (no card lists)
const topRow = l => {
    const row = { id: l.id, deck: l.deck, path: l.path, date: l.date, event: l.event, place: l.place, player: l.player };
    if (l.players) row.players = l.players;
    return row;
};

// ---------- YGOProDeck ----------

class ShapeError extends Error {}
let lastRequest = 0;
let requests = 0;

async function getDecks(query) {
    const wait = lastRequest + PAUSE - Date.now();
    if (wait > 0) await sleep(wait);
    for (let attempt = 0; ; attempt++) {
        lastRequest = Date.now();
        requests++;
        try {
            const res = await fetch(DECK_API + query, { headers: AGENT, signal: AbortSignal.timeout(45000) });
            const body = await res.json().catch(() => null);
            // "No decks matching your query" comes back as a 400 with this message
            if (body && !Array.isArray(body) && /no decks matching/i.test(String(body.error || ''))) return [];
            if (!res.ok) throw new Error(`${res.status} from getDecks.php`);
            if (!Array.isArray(body)) throw new ShapeError('getDecks.php no longer returns a list of decks');
            if (body.length && !['deckNum', 'deck_name', 'main_deck', 'tournamentName', 'tournamentPlacement'].every(k => k in body[0])) {
                throw new ShapeError('getDecks.php lists no longer carry a deck number, name, Main Deck and tournament result');
            }
            return body;
        } catch (error) {
            if (error instanceof ShapeError || attempt >= RETRIES) throw error;
            await sleep(3000 * (attempt + 1));
        }
    }
}

// The newest lists of every archetype, back to SCAN_DAYS. "complete": nothing in those days was left unread.
async function scanNewest() {
    const oldest = daysAgo(SCAN_DAYS);
    const lists = new Map(); // by id: a list uploaded during the scan moves the rest one place along
    let complete = false;
    for (let page = 0; page < SCAN_PAGES; page++) {
        const rows = await getDecks(`&offset=${page * PAGE}`);
        if (!rows.length) { complete = true; break; }
        let inWindow = 0;
        rows.forEach(r => {
            const date = eventDate(r.deck_description);
            if (date && date >= oldest) inWindow++;
            const list = toList(r);
            if (list && list.date >= oldest) lists.set(list.id, list);
        });
        if (!inWindow) { complete = true; break; }
    }
    return { lists: [...lists.values()], oldest, complete };
}

// One archetype's lists: every list that runs its cards, newest uploads first
async function searchPages(tag, offset) {
    const rows = await getDecks(`&_sft_post_tag=${encodeURIComponent(tag)}&offset=${offset}`);
    return { lists: rows.map(toList).filter(Boolean), full: rows.length >= PAGE };
}

// ---------- Archetypes and their names ----------

const RESOURCES_CALL = /renderDeckResourcesCompact\(\s*(['"])[^'"]*\1\s*,\s*(['"])((?:\\.|(?!\2).)*)\2/;

function readArchetypes() {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'archetypes-index.js'), 'utf8');
    const index = JSON.parse(src.slice(src.indexOf('['), src.lastIndexOf(']') + 1));
    const indexName = new Map(index.map(a => [path.basename(a.filepath), a.name]));
    const byKey = new Map();
    fs.readdirSync(PAGES_DIR).filter(f => f.endsWith('.html')).sort().forEach(file => {
        const m = RESOURCES_CALL.exec(fs.readFileSync(path.join(PAGES_DIR, file), 'utf8'));
        if (!m) return;
        const name = m[3].replace(/\\(.)/g, '$1').trim();
        const key = fileKey(name);
        if (!name || !key) return;
        const entry = byKey.get(key) || { name, key, names: [], home: null };
        const listed = indexName.get(file);
        [name, listed].forEach(n => { if (n && !entry.names.includes(n)) entry.names.push(n); });
        // Its name on the homepage; when two pages share a tag, the page the tag is named after
        if (listed && (!entry.home || fileKey(listed) === key)) entry.home = listed;
        byKey.set(key, entry);
    });
    return [...byKey.values()];
}

// Words of a name: "Blue-Eyes" and "Blue Eyes" read the same; "." and "'" stay ("R.B.", "Gravekeeper's")
const words = s => ' ' + String(s).toLowerCase().replace(/[^a-z0-9@.']+/g, ' ').trim() + ' ';
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// deck name -> the archetypes it names, in the order they appear. Longest names first, and each match is used
// up, so "Dark Magician" isn't also "Magician". A trailing "s" is allowed ("Sacred Beasts").
function deckNamer(archetypes) {
    const keys = [];
    archetypes.forEach(a => [...a.names, ...(DECK_NAMES[a.key] || [])].forEach(n => {
        const core = words(n).trim();
        if (core) keys.push({ a, core, re: new RegExp(`(?<= )${escapeRe(core)}s?(?= )`) });
    }));
    keys.sort((x, y) => y.core.length - x.core.length);
    const cache = new Map();
    return deckName => {
        if (cache.has(deckName)) return cache.get(deckName);
        let rest = words(deckName);
        const found = [];
        keys.forEach(k => {
            const m = k.re.exec(rest);
            if (!m) return;
            rest = rest.slice(0, m.index) + ' '.repeat(m[0].length) + rest.slice(m.index + m[0].length);
            if (!found.some(f => f.a === k.a)) found.push({ a: k.a, at: m.index });
        });
        const named = found.sort((x, y) => x.at - y.at).map(f => f.a);
        cache.set(deckName, named);
        return named;
    };
}

// ---------- Cards ----------

function cardBook(cards) {
    const byCode = new Map();
    cards.forEach(c => {
        [c.id, ...(c.card_images || []).map(i => i.id), ...(c.misc_info || []).map(m => m.beta_id)]
            .forEach(id => { if (id && !byCode.has(id)) byCode.set(id, c); });
    });
    // A new set's cards can be filed under their OCG name until the TCG release catches up
    const tcgName = new Map();
    (readJson(path.join(DATA_DIR, 'tcg-card-names.json')).cards || []).forEach(t => {
        [t.passcode, t.prerelease].forEach(code => { if (code) tcgName.set(Number(code), t.name); });
    });
    return code => {
        const c = byCode.get(code);
        if (!c) return { name: tcgName.get(code) || `Card ${code}`, id: code, kind: 'M', archetype: null };
        return {
            name: tcgName.get(code) || tcgName.get(c.id) || c.name,
            id: c.id,
            kind: /Spell/.test(c.type) ? 'S' : /Trap/.test(c.type) ? 'T' : 'M',
            archetype: c.archetype || null
        };
    };
}

// Name fragments the test decks use for "the archetype's own cards" (assets/data/decklists, "match")
function decklistMatches() {
    const out = new Map();
    if (!fs.existsSync(DECK_DIR)) return out;
    fs.readdirSync(DECK_DIR).filter(f => f.endsWith('.json') && !/^(index|packages|report)/.test(f)).forEach(f => {
        try {
            const list = readJson(path.join(DECK_DIR, f));
            if (!list.archetype || !Array.isArray(list.match)) return;
            const key = fileKey(list.archetype);
            out.set(key, [...(out.get(key) || []), ...list.match.map(m => String(m).toLowerCase()).filter(Boolean)]);
        } catch (error) { /* not a test deck */ }
    });
    return out;
}

// archetype -> (card -> is it one of this archetype's?). By YGOProDeck's archetype, by name, or by its test deck's
// "match". A word of the name doesn't count when it belongs to another page's archetype that YGOProDeck files the
// card under: Dark Magician isn't a "Magician" card. Jet Synchron (filed under Junk) is still a "Synchron" one.
function ownTests(archetypes, matches) {
    const pages = new Set(archetypes.flatMap(a => a.names.map(n => n.toLowerCase())));
    const cache = new Map();
    return a => {
        if (cache.has(a.key)) return cache.get(a.key);
        const tags = a.names.map(n => n.toLowerCase());
        const cores = a.names.map(n => words(n).trim()).filter(Boolean);
        const fragments = matches.get(a.key) || [];
        const test = card => {
            const filed = card.archetype ? card.archetype.toLowerCase() : null;
            if (filed && tags.includes(filed)) return true;
            if (fragments.some(f => card.name.toLowerCase().includes(f))) return true;
            const name = words(card.name);
            const elsewhere = filed && pages.has(filed) ? words(filed) : '';
            return cores.some(core => (name.includes(` ${core} `) || name.includes(` ${core}s `)) && !elsewhere.includes(` ${core} `));
        };
        cache.set(a.key, test);
        return test;
    };
}

// [code, code, code] -> [[code, copies], ...] in the list's order
function tally(codes) {
    const counts = new Map();
    codes.forEach(code => counts.set(code, (counts.get(code) || 0) + 1));
    return [...counts];
}

// ---------- One archetype ----------

function topsResult(a, tops, before, card, ownOf, namer) {
    const featuredList = tops[0];
    const result = { archetype: a.name, state: 'tops', tops: tops.map(topRow) };
    if (featuredList.main && featuredList.main.length) {
        const others = namer(featuredList.deck).filter(x => x !== a);
        const groups = [a, ...others];
        const tests = groups.map(ownOf);
        const section = codes => tally(codes).map(([code, n]) => {
            const c = card(code);
            const row = [c.name, n, c.id, c.kind];
            const g = tests.findIndex(t => t(c));
            if (g >= 0) row.push(g);
            return row;
        });
        result.featured = {
            id: featuredList.id,
            groups: groups.map(g => g.name),
            main: section(featuredList.main),
            extra: section(featuredList.extra),
            side: section(featuredList.side)
        };
        if (featuredList.video) result.featured.video = featuredList.video;
        // The engine's routes for this list (scripts/probe-generic-searchers.mjs --tops, which runs next and
        // checks them again): kept while the same list is featured, so a week without the probe loses nothing
        if (before && before.featured && before.featured.id === featuredList.id && before.featured.routes) {
            result.featured.probed = before.featured.probed;
            result.featured.routes = before.featured.routes;
        }
    } else if (before && before.featured && before.featured.id === featuredList.id) {
        result.featured = before.featured; // the same top as last week: its list doesn't change
    }
    return result;
}

function cardsResult(a, lists, complete, card, ownOf) {
    const test = ownOf(a);
    const seen = lists.map(l => {
        const cards = [];
        ['main', 'extra', 'side'].forEach(where => tally(l[where]).forEach(([code, n]) => {
            const c = card(code);
            if (test(c)) cards.push({ name: c.name, id: c.id, n, where });
        }));
        return { list: l, cards };
    }).filter(s => s.cards.length);
    if (!seen.length) return null;
    seen.sort((x, y) => newestFirst(x.list, y.list));

    // The card most of those lists run
    const byCard = new Map();
    seen.forEach(s => new Set(s.cards.map(c => c.name)).forEach(name => {
        const c = s.cards.find(x => x.name === name);
        const entry = byCard.get(name) || { name, passcode: c.id, lists: 0 };
        entry.lists++;
        byCard.set(name, entry);
    }));
    const top = [...byCard.values()].sort((x, y) => y.lists - x.lists || x.name.localeCompare(y.name))[0];
    const win = seen.find(s => rank(s.list.place) === 1);

    const result = {
        archetype: a.name,
        state: 'cards',
        lists: seen.length,
        complete,
        since: seen.map(s => s.list.date).sort()[0],
        card: top,
        seen: seen.slice(0, SEEN).map(s => Object.assign(topRow(s.list), { cards: s.cards.map(c => [c.name, c.n, c.where]) }))
    };
    if (win) result.win = { date: win.list.date, event: win.list.event, deck: win.list.deck };
    return result;
}

// The homepage's "Topping now": how many of the newest lists name each archetype. The days are counted back from
// the newest list, so the file only changes when a result does.
function toppingNow({ lists, oldest, complete }, namer) {
    const to = lists.map(l => l.date).sort().pop();
    const from = shiftDate(to, 1 - TOPPING_DAYS);
    const beforeFrom = shiftDate(from, -TOPPING_DAYS);
    const now = lists.filter(l => l.date >= from).sort(newestFirst);
    const before = complete && oldest <= beforeFrom ? lists.filter(l => l.date >= beforeFrom && l.date < from) : [];
    const onHome = l => namer(l.deck).filter(a => a.home);

    const decks = new Map();
    now.forEach(l => {
        const named = onHome(l);
        named.forEach(a => {
            if (!decks.has(a.home)) decks.set(a.home, { name: a.home, tops: 0, wins: 0, before: 0, with: new Map() });
            const d = decks.get(a.home);
            d.tops++;
            if (rank(l.place) === 1) d.wins++;
            named.forEach(b => { if (b !== a) d.with.set(b.home, (d.with.get(b.home) || 0) + 1); });
        });
    });
    before.forEach(l => onHome(l).forEach(a => { if (decks.has(a.home)) decks.get(a.home).before++; }));

    return {
        _about: 'Tournament tops per archetype in the newest two weeks of TCG lists, for the homepage. before = the two weeks before that; with = the archetypes it shares at least a fifth of its lists with. Written by scripts/build-tournament-tops.js.',
        from,
        to,
        lists: now.length,
        events: new Set(now.map(l => `${l.date} ${l.event}`)).size,
        before: before.length,
        decks: [...decks.values()]
            .sort((x, y) => y.tops - x.tops || y.wins - x.wins || x.name.localeCompare(y.name))
            .map(d => ({
                ...d,
                with: [...d.with].filter(([, n]) => n > 1 && n >= d.tops / 5).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, 2)
            })),
        winners: now.filter(l => rank(l.place) === 1 && onHome(l).length).slice(0, TOPPING_WINNERS)
            .map(l => ({ name: onHome(l)[0].home, deck: l.deck, event: l.event, date: l.date }))
    };
}

// ---------- Main ----------

// Reads the newest lists and writes topping-now.json from them; null when YGOProDeck can't be reached
async function scanAndCount(namer) {
    let scan;
    try {
        scan = await scanNewest();
    } catch (error) {
        console.warn(`::warning::YGOProDeck tournament lists unavailable (${error.message}); tournament-tops left as they were.`);
        return null;
    }
    console.log(`${scan.lists.length} TCG tops from the last ${SCAN_DAYS} days.`);
    if (scan.lists.length < TOPPING_MIN) {
        console.warn(`::warning::Too few recent lists for "Topping now"; topping-now.json left as it was.`);
        return scan.lists;
    }
    const topping = toppingNow(scan, namer);
    const written = writeIfChanged(TOPPING_FILE, format(topping));
    console.log(`Topping now: ${topping.decks.length} archetypes in ${topping.lists} lists, ${topping.from} to ${topping.to}${written ? '' : ' (no change)'}.`);
    return scan.lists;
}

async function main() {
    if (args.includes('--topping')) {
        await scanAndCount(deckNamer(readArchetypes()));
        return;
    }
    let cards;
    try {
        if (dataFile) cards = readJson(dataFile).data;
        else {
            const res = await fetch(CARD_API, { headers: { 'User-Agent': 'ArcheTypeNexus-tournament-tops' }, signal: AbortSignal.timeout(120000) });
            if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
            cards = (await res.json()).data;
        }
    } catch (error) {
        console.warn(`::warning::Card data unavailable (${error.message}); tournament-tops left as they were.`);
        return;
    }
    const card = cardBook(cards);
    const archetypes = readArchetypes();
    const ownOf = ownTests(archetypes, decklistMatches());
    const namer = deckNamer(archetypes);
    const targets = ONLY ? archetypes.filter(a => a.names.some(n => n.toLowerCase() === ONLY.toLowerCase()) || a.key === fileKey(ONLY)) : archetypes;
    if (ONLY && !targets.length) throw new Error(`No deck page is about "${ONLY}"`);
    console.log(`${archetypes.length} archetype pages; looking up ${targets.length}.`);

    // The newest lists of every archetype (and a check that YGOProDeck answers before 500 more requests)
    const named = new Map(); // key -> Map(id -> list)
    const addNamed = (a, list) => {
        if (!named.has(a.key)) named.set(a.key, new Map());
        named.get(a.key).set(list.id, list);
    };
    const newest = ONLY ? [] : await scanAndCount(namer);
    if (!newest) return;
    newest.forEach(l => namer(l.deck).forEach(a => addNamed(a, l)));

    const results = new Map();
    const failed = [];
    let done = 0;
    for (const a of targets) {
        const file = path.join(OUT_DIR, `${a.key}.json`);
        let before = null;
        try { if (fs.existsSync(file)) before = readJson(file); } catch (error) { before = null; }
        try {
            const engine = new Map(); // lists that run its cards without naming it
            const take = lists => lists.forEach(l => {
                if (namer(l.deck).includes(a)) addNamed(a, l);
                else engine.set(l.id, l);
            });
            const lastPage = new Map(); // tag -> its search has no more pages
            for (const tag of a.names) {
                const page = await searchPages(tag, 0);
                take(page.lists);
                lastPage.set(tag, !page.full);
            }
            // Tops from earlier weeks: still tops, as long as their name still reads as this archetype
            const known = (before && before.state === 'tops' ? before.tops : []).filter(t => namer(t.deck).includes(a));
            if (!named.has(a.key) && !known.length) {
                for (const tag of a.names) {
                    for (let page = 1; page < DEEP_PAGES && !lastPage.get(tag); page++) {
                        const more = await searchPages(tag, page * PAGE);
                        take(more.lists);
                        lastPage.set(tag, !more.full);
                    }
                    if (named.has(a.key)) break;
                }
            }
            const complete = a.names.every(tag => lastPage.get(tag));

            const tops = new Map(known.map(t => [t.id, t]));
            (named.get(a.key) || new Map()).forEach((l, id) => tops.set(id, l));
            if (tops.size) {
                const sorted = [...tops.values()].sort(newestFirst).slice(0, KEEP);
                results.set(a.key, topsResult(a, sorted, before, card, ownOf, namer));
            } else {
                results.set(a.key, cardsResult(a, [...engine.values()], complete, card, ownOf));
            }
        } catch (error) {
            if (error instanceof ShapeError) {
                console.warn(`::warning::${error.message}; tournament-tops left as they were.`);
                return;
            }
            failed.push({ a, message: error.message });
        }
        if (++done % 50 === 0) console.log(`  ${done}/${targets.length} archetypes, ${requests} requests`);
    }

    const failedText = failed.map(f => `${f.a.name} (${f.message})`).join(', ');
    if (failed.length > Math.max(3, targets.length * MAX_FAILED)) {
        console.warn(`::warning::${failed.length} of ${targets.length} archetype lookups failed, e.g. ${failedText.slice(0, 300)}; tournament-tops left as they were.`);
        return;
    }
    if (failed.length) console.warn(`::warning::${failed.length} archetype lookup(s) failed and keep last week's file: ${failedText}`);

    const states = { tops: 0, cards: 0, none: 0 };
    results.forEach(r => { states[r ? r.state : 'none']++; });
    console.log(`${requests} requests. ${states.tops} archetypes with tops, ${states.cards} with their cards in other decks' tops, ${states.none} with neither.`);

    if (ONLY) {
        targets.forEach(a => {
            const r = results.get(a.key);
            if (!r) return console.log(`${a.name}: ${failed.length ? 'lookup failed' : 'no record (no section)'}`);
            console.log(`${a.name}: ${r.state}`);
            if (r.state === 'tops') {
                r.tops.forEach(t => console.log(`  ${t.date}  ${t.place.padEnd(10)} ${t.deck} | ${t.event} | ${t.player} | ${t.players || '?'}`));
                if (r.featured) console.log(`  featured ${r.featured.id}: groups ${r.featured.groups.join(', ')}; main ${r.featured.main.reduce((s, c) => s + c[1], 0)}`);
            } else {
                console.log(`  ${r.lists} lists${r.complete ? ' (all)' : ''} since ${r.since}; ${r.card.name} in ${r.card.lists}`);
                r.seen.forEach(t => console.log(`  ${t.date}  ${t.place.padEnd(10)} ${t.deck} | ${t.event} | ${t.cards.map(c => `${c[1]} ${c[0]}`).join(', ')}`));
            }
        });
        return;
    }

    // Write: a file per archetype with a result; none for the rest (their page hides the section)
    let changed = 0, removed = 0;
    const index = {};
    const failedKeys = new Set(failed.map(f => f.a.key));
    archetypes.forEach(a => {
        const file = path.join(OUT_DIR, `${a.key}.json`);
        if (failedKeys.has(a.key)) {
            if (fs.existsSync(file)) index[a.key] = readJson(file).state;
            return;
        }
        const r = results.get(a.key);
        if (r) {
            if (writeIfChanged(file, format(r))) changed++;
            index[a.key] = r.state;
        } else if (fs.existsSync(file)) {
            fs.unlinkSync(file);
            removed++;
        }
    });
    // Files of archetypes no page is about any more
    if (fs.existsSync(OUT_DIR)) {
        fs.readdirSync(OUT_DIR).filter(f => f.endsWith('.json') && f !== 'index.json').forEach(f => {
            if (!(f.slice(0, -5) in index)) { fs.unlinkSync(path.join(OUT_DIR, f)); removed++; }
        });
    }
    const sorted = Object.fromEntries(Object.keys(index).sort().map(k => [k, index[k]]));
    const indexText = `{\n "_about": "Archetypes with a Recent Tournament Tops section: tops = lists named after it, cards = only its cards in other decks' tops. Written by scripts/build-tournament-tops.js.",\n "files": {\n${Object.entries(sorted).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n }\n}\n`;
    if (writeIfChanged(path.join(OUT_DIR, 'index.json'), indexText)) changed++;
    console.log(`${changed} file(s) written, ${removed} removed.`);
}

main().catch(error => {
    console.error(error);
    process.exit(1);
});
