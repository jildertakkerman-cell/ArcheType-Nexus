// scripts/build-small-world-scores.js
// Small World scores for the card browser: for every test deck (assets/data/decklists/) how much three
// copies of Small World add to the chance of opening a starter, and how well its monsters connect.
// The card browser (assets/js/card-browser.js) shows the deck it finds for the archetype it lists.
//
//   node scripts/build-small-world-scores.js                       every test deck
//   node scripts/build-small-world-scores.js --only=Madolche,Firewall   these decks (index key or file)
//   node scripts/build-small-world-scores.js --hands=40000         opening hands per deck and version
//
// Output, assets/data/small-world-scores/:
//   index.json      { decks: { "<list file>": summary }, names: { "<archetype or alias>": "<list file>" } }
//   <list file>     one deck: summary ("monsters" is the count), the starters counted, and "pool", its
//                   Main Deck monsters with the stats Small World compares (the card browser works out
//                   per-card numbers from these)
// No timestamps, so a weekly run only changes the files when a result changes.
//
// Starters and hand traps come from the Supabase card tags (docs/supabase-tags.md), read through
// get_card_tags_by_passcodes:
//   - "Starter": one of the card's effects takes a card from the Deck on your first turn with nothing
//     else needed (yugioh-archetype-db sql/create_cardtags_starters.sql works it out per effect);
//   - "Hand Trap": hand traps are never starters here, and they are what a Small World save can cost.
// Two things need the deck around the card, so they stay here:
//   - generic searchers (assets/data/generic-searchers.json: Reinforcement of the Army, Terraforming,
//     Pot of Prosperity, ...) are only as good as what they find: one counts in a hand when a starter it
//     can fetch is still in the Deck (One for One also needs another monster in hand to send), and Pot
//     of Prosperity when a starter is among the 6 cards it excavates. Where the game engine has tried a
//     searcher in the deck (scripts/data/generic-searcher-routes.json, scripts/probe-generic-searchers.mjs),
//     its routes decide instead of its rule: what it fetches, and what each turn-one route needs in hand
//     (a card it pays with, reveals or Tributes, or a monster to Normal Summon first);
//   - a test deck can correct its starters, for decks that open some other way (Lswarm: two Level 4s,
//     with Evilswarm Castor's extra Normal Summon):
//     "smallWorld": { "starters": { "add": ["Card"], "remove": ["Card"], "addMatching": ["name fragment"] }, "note": "why" }
//     "addMatching" counts every card in the list whose name holds the fragment, in any case. A correction
//     that changes nothing (the tag already agrees) is reported and its note isn't shown.
//
// The opening odds: HANDS five-card hands from a seeded shuffle, once with the list as it is (any
// Small World taken out) and once with three Small World in place of three Spells or Traps that aren't
// starters. A hand counts when it holds a starter, or Small World plus a monster that reaches a monster
// starter through a bridge still in the Deck. "uplift" is the difference in percentage points.
// "cost" comes from the same hands: of those holding Small World, the share it rescues, the share that
// had a starter anyway and the share where it has nothing to do; of its rescues, the share where every
// monster you could reveal has the Hand Trap tag, so you give one up to start.
// Small World and the revealed monster leave the hand for one card, so it's always -1 in hand.
//
// "searchers": each generic searcher whose target rule takes in a card of the list (Pot of Prosperity:
// any list with a starter), tried at the copies the TCG banlist allows (more copies of one already in
// the list, or new ones) in place of cards that can't start a hand, with the same seeded hands as the
// list without it. Per staple: the uplift, the starters it reaches and the other cards it could fetch;
// for an engine-tried one also `engine`, `needs` (what the openings that reach a starter need in hand)
// and `later` (starters it reaches only from the field or the GY). "searchersChecked" names the
// engine-tried ones. The searchers waiting for review (generic-searcher-candidates.json) are scored the
// same way where the engine found a route, into assets/data/generic-searcher-reach.json for the admin page.
//
// Needs the network (Supabase). When Supabase can't be reached, or returns no Starter tags at all, the
// files stay as they are (exit 0).

'use strict';

const fs = require('fs');
const path = require('path');
const DeckList = require('../assets/js/decklist.js');
// The starter rule is the one the test deck's hand report uses
const { SMALL_WORLD, STARTER_TAG, fitsTarget } = DeckList;

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'assets', 'data');
const DECK_DIR = path.join(DATA_DIR, 'decklists');
const OUT_DIR = path.join(DATA_DIR, 'small-world-scores');
const PAGES_DIR = path.join(ROOT, 'pages');

const args = process.argv.slice(2);
const arg = (name, def) => {
    const a = args.find(x => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : def;
};
const HANDS = parseInt(arg('hands', '40000'), 10) || 40000;
const ONLY = arg('only', '') ? arg('only', '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;

const METHOD = '2026-12-16.1'; // Starter and Hand Trap tags; generic searchers by their engine routes
const SW_COPIES = 3;
const HAND_SIZE = 5;
const SEARCHERS_FILE = path.join(DATA_DIR, 'generic-searchers.json');
const CANDIDATES_FILE = path.join(DATA_DIR, 'generic-searcher-candidates.json');
const ROUTES_FILE = path.join(ROOT, 'scripts', 'data', 'generic-searcher-routes.json');
const REACH_FILE = path.join(DATA_DIR, 'generic-searcher-reach.json');
// Uplift in percentage points -> label
const BANDS = [
    { min: 12, label: 'Core' },
    { min: 7, label: 'Strong' },
    { min: 3, label: 'Useful' },
    { min: -Infinity, label: 'Minor' }
];

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

// ---------- Supabase ----------

function supabaseConfig() {
    const text = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supabase-config.js'), 'utf8');
    const url = /url:\s*'([^']+)'/.exec(text);
    const key = /anonKey:\s*'([^']+)'/.exec(text);
    if (!url || !key) throw new Error('No Supabase url/anonKey in assets/js/supabase-config.js');
    return { url: url[1], key: key[1] };
}

let SB = null;
async function rest(query, init = {}) {
    const res = await fetch(`${SB.url}/rest/v1/${query}`, {
        ...init,
        headers: { apikey: SB.key, Authorization: `Bearer ${SB.key}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000)
    });
    if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json();
}

// Supabase returns at most this many rows per request and cuts the rest silently (with no order,
// a different part each time), so a batch that comes back full is split in two and asked again.
const MAX_ROWS = 1000;
async function allRows(batch, fetchRows) {
    const rows = await fetchRows(batch);
    if (rows.length < MAX_ROWS || batch.length === 1) return rows;
    const mid = Math.ceil(batch.length / 2);
    return [...await allRows(batch.slice(0, mid), fetchRows), ...await allRows(batch.slice(mid), fetchRows)];
}

// Runs fn over chunks with a few requests in flight
async function inChunks(items, size, fn, parallel = 4) {
    const chunks = [];
    for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
    let next = 0;
    const worker = async () => {
        while (next < chunks.length) await fn(chunks[next++]);
    };
    await Promise.all(Array.from({ length: Math.min(parallel, chunks.length) }, worker));
}

const CARD_COLUMNS = 'cardid,cardname,passcode,cardtype,attribute,types,level,atk,def,description,format';
const quoted = name => '"' + name.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const usable = row => row && row.passcode && !/anime/i.test(row.format || '');

// name -> Supabase card rows (a name can have several: alternate arts), by exact name, then the
// pre-release passcode in tcg-card-names.json, then a case-insensitive name. Rows are sorted by passcode
// so every run picks the same one first.
async function cardRows(names) {
    const rows = new Map();
    const keep = (name, list) => {
        const good = list.filter(usable).sort((a, b) => Number(a.passcode) - Number(b.passcode));
        if (good.length) rows.set(name, good);
    };
    await inChunks(names, 60, async batch => {
        const found = await allRows(batch, b => rest(`cards?select=${CARD_COLUMNS}&cardname=in.(${encodeURIComponent(b.map(quoted).join(','))})&order=cardid.asc`));
        const byName = new Map();
        found.forEach(r => { if (!byName.has(r.cardname)) byName.set(r.cardname, []); byName.get(r.cardname).push(r); });
        byName.forEach((list, name) => keep(name, list));
    });
    const tcgFile = readJson(path.join(DATA_DIR, 'tcg-card-names.json'));
    const tcg = new Map((tcgFile.cards || []).map(c => [c.name, c]));
    for (const name of names.filter(n => !rows.has(n))) {
        const entry = tcg.get(name);
        const code = entry && (entry.passcode || entry.prerelease);
        let found = code ? await rest(`cards?select=${CARD_COLUMNS}&passcode=eq.${Number(code)}`) : [];
        if (!found.some(usable)) {
            found = await rest(`cards?select=${CARD_COLUMNS}&cardname=ilike.${encodeURIComponent(name.replace(/[%_\\]/g, c => '\\' + c))}&limit=3`);
        }
        keep(name, found);
    }
    return rows;
}

// passcode -> tag names (get_card_tags_by_passcodes, which includes the card-level Starter and Hand Trap tags)
async function cardTags(passcodes) {
    const out = new Map();
    await inChunks(passcodes, 60, async batch => {
        const rows = await allRows(batch, b => rest('rpc/get_card_tags_by_passcodes', { method: 'POST', body: JSON.stringify({ passcodes: b }) }));
        rows.forEach(r => {
            const code = Number(r.passcode);
            if (!out.has(code)) out.set(code, new Set());
            out.get(code).add(r.tagname);
        });
    });
    return out;
}

// ---------- Generic searchers (assets/data/generic-searchers.json) ----------

let SEARCHERS = new Map(); // name -> definition, filled in main()
let CANDIDATES = []; // generic-searcher-candidates.json: pending review, scored for the admin page only
let ROUTES = null; // generic-searcher-routes.json: what the engine found (scripts/probe-generic-searchers.mjs)

// The definitions for one test deck: each with its engine routes there when the routes file covers the deck
// (an engine-tried searcher with no routes there fetches nothing in it, whatever its rule says)
function searchersFor(file) {
    return new Map(DeckList.withRoutes([...SEARCHERS.values()], ROUTES, file).map(def => [def.name, def]));
}
function candidatesFor(file) {
    return DeckList.withRoutes(CANDIDATES, ROUTES, file).filter(def => Array.isArray(def.routes) && def.routes.length);
}

// ---------- Small World ----------

const PROPS = ['race', 'attribute', 'level', 'atk', 'def'];
const sharedCount = (a, b) => PROPS.filter(p => a[p] !== null && a[p] !== undefined && a[p] === b[p]).length;

function mulberry32(seed) {
    return function () {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}
const hashString = s => [...s].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0;

const BLANK = -1;
const SW_SLOT = -2;

// Whether a generic searcher in hand (cards[x].searcher) starts this hand: it can still fetch a starter
// from the Deck (One for One also needs another monster in hand to send; an engine route needs its own
// cards in hand), or, for Pot of Prosperity, a starter is among the cards it excavates. Excavating
// shuffles the next cards of the Deck, which keeps the draw uniform.
function searcherStarts(x, deck, n, cards, remaining, rng) {
    const c = cards[x];
    if (c.routes) {
        const inHand = y => {
            let k = 0;
            for (let i = 0; i < HAND_SIZE; i++) if (deck[i] === y) k++;
            return k;
        };
        return c.routes.some(r => DeckList.routeReady(r, inHand) && r.targets.some(t => remaining[t] > 0));
    }
    if (c.excavate) {
        const end = Math.min(n, HAND_SIZE + c.excavate);
        for (let k = HAND_SIZE; k < end; k++) {
            const j = k + Math.floor(rng() * (n - k));
            const t = deck[k]; deck[k] = deck[j]; deck[j] = t;
        }
        for (let k = HAND_SIZE; k < end; k++) if (deck[k] >= 0 && cards[deck[k]].starter) return true;
        return false;
    }
    if (c.cost === 'monster') {
        let other = false;
        for (let i = 0; i < HAND_SIZE && !other; i++) {
            const y = deck[i];
            if (y >= 0 && y !== x && cards[y].kind === 'monster') other = true;
        }
        if (!other) return false;
    }
    return c.targets.some(t => remaining[t] > 0);
}

// Share of hands that hold a starter (or a generic searcher that finds one), or Small World plus a
// monster that reaches a monster starter.
// With `stats`, also sorts every hand that holds Small World: it rescues the hand (no starter without
// it), the hand had a starter already, or it has nothing to do (dead); and counts the rescues where
// every monster you could reveal is a hand trap, so starting costs you one.
function openingOdds(slots, cards, reach, rng, stats) {
    const deck = slots.slice();
    const n = deck.length;
    const remaining = new Int32Array(cards.length);
    const countRemaining = () => {
        remaining.fill(0);
        for (let i = HAND_SIZE; i < n; i++) if (deck[i] >= 0) remaining[deck[i]]++;
    };
    let ok = 0;
    for (let h = 0; h < HANDS; h++) {
        for (let i = 0; i < HAND_SIZE; i++) {
            const j = i + Math.floor(rng() * (n - i));
            const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
        }
        let starter = false;
        let sw = false;
        let searcher = false;
        for (let i = 0; i < HAND_SIZE; i++) {
            const x = deck[i];
            if (x === SW_SLOT) sw = true;
            else if (x >= 0 && cards[x].starter) starter = true;
            else if (x >= 0 && cards[x].searcher) searcher = true;
        }
        let counted = false;
        if (!starter && searcher) {
            countRemaining();
            counted = true;
            for (let i = 0; i < HAND_SIZE && !starter; i++) {
                const x = deck[i];
                if (x >= 0 && cards[x].searcher && searcherStarts(x, deck, n, cards, remaining, rng)) starter = true;
            }
        }
        if (sw && stats) stats.drawn++;
        if (starter) {
            ok++;
            if (sw && stats) stats.started++;
            continue;
        }
        if (!sw) continue;
        if (!counted) countRemaining();
        let hit = false;
        let free = false; // a monster that isn't a hand trap can be the one revealed
        for (let i = 0; i < HAND_SIZE && !free; i++) {
            const m = deck[i];
            if (m < 0 || !reach[m]) continue;
            for (const [t, bridges] of reach[m]) {
                if (remaining[t] > 0 && bridges.some(b => remaining[b] > 0)) {
                    hit = true;
                    if (!cards[m].handTrap) free = true;
                    break;
                }
            }
        }
        if (hit) ok++;
        if (stats) {
            if (!hit) stats.dead++;
            else {
                stats.rescued++;
                if (!free) stats.handTrap++;
            }
        }
    }
    return ok / HANDS;
}

function scoreDeck(file, deck, list, records, banMap) {
    const entries = list.main.filter(e => e.name !== SMALL_WORLD);
    const searchers = searchersFor(file);
    const { cards, anyStarter, corrected, unused, redundant } = DeckList.markStarters(deck, entries, records, searchers);
    // A card a staple or Small World may take the place of: not a starter, and not a searcher that can start
    const replaceable = c => !c.starter && !(c.searcher && c.reaches);

    const pool = cards.map((c, i) => (c.kind === 'monster' && c.known ? i : -1)).filter(i => i >= 0);
    const starterMonsters = pool.filter(i => cards[i].starter);
    const bridgesFor = (m, t) => pool.filter(b => b !== m && b !== t
        && sharedCount(cards[m], cards[b]) === 1 && sharedCount(cards[b], cards[t]) === 1);
    const allowed = (m, t) => m !== t || cards[m].count > 1;

    // Connectivity over every ordered pair of the deck's monsters (one card each, as the finder shows them)
    let pairs = 0, connected = 0, robust = 0;
    for (const m of pool) for (const t of pool) {
        if (!allowed(m, t)) continue;
        pairs++;
        const n = bridgesFor(m, t).length;
        if (n) connected++;
        if (n > 1) robust++;
    }
    // Reach into the monster starters, weighted by copies
    const reach = cards.map(() => null);
    let starterPairs = 0, starterReached = 0;
    for (const m of pool) {
        reach[m] = [];
        for (const t of starterMonsters) {
            if (!allowed(m, t)) continue;
            const w = cards[m].count * cards[t].count;
            starterPairs += w;
            const bs = bridgesFor(m, t);
            if (bs.length) { reach[m].push([t, bs]); starterReached += w; }
        }
    }

    // Slots: the list as it is, then three Small World in place of Spells/Traps that aren't starters
    const slots = [];
    cards.forEach((c, i) => { for (let k = 0; k < c.count; k++) slots.push(c.known ? i : BLANK); });
    while (slots.length < DeckList.SIZE.main) slots.push(BLANK);
    const withSw = slots.slice();
    // Blanks first, then Traps, then Spells that can't start a hand
    const replaceOrder = (cs, base, keep) => [
        ...base.map((x, i) => (x === BLANK ? i : -1)),
        ...base.map((x, i) => (x >= 0 && x !== keep && cs[x].kind === 'trap' && replaceable(cs[x]) ? i : -1)),
        ...base.map((x, i) => (x >= 0 && x !== keep && cs[x].kind === 'spell' && replaceable(cs[x]) ? i : -1))
    ].filter(i => i >= 0);
    const order = replaceOrder(cards, withSw, -1);
    const swaps = order.slice(0, SW_COPIES);
    swaps.forEach(i => { withSw[i] = SW_SLOT; });
    for (let k = swaps.length; k < SW_COPIES; k++) withSw.push(SW_SLOT);

    const seed = hashString(file);
    const without = openingOdds(slots, cards, reach, mulberry32(seed));
    const stats = { drawn: 0, rescued: 0, started: 0, dead: 0, handTrap: 0 };
    const withOdds = openingOdds(withSw, cards, reach, mulberry32(seed), stats);
    const uplift = round(100 * (withOdds - without), 1);
    // What it costs: of the hands that hold Small World, the share it rescues, the share that had a
    // starter anyway (it took the slot of another card), the share where it has nothing to do; and of
    // its rescues, the share where the only monsters you could reveal are hand traps
    const share = (a, b) => (b ? round(a / b, 3) : null);
    const cost = {
        rescued: share(stats.rescued, stats.drawn),
        started: share(stats.started, stats.drawn),
        dead: share(stats.dead, stats.drawn),
        handTrap: share(stats.handTrap, stats.rescued)
    };
    const label = starterMonsters.length ? BANDS.find(b => uplift >= b.min).label : 'None';

    // Each generic searcher that takes in a card of this list (Pot of Prosperity: any list with a
    // starter), tried at the copies the TCG banlist allows in place of cards that can't start a hand.
    // An engine-tried searcher goes by its routes: the cards it fetches, and what each opening needs in hand.
    const trySearcher = (def, cs, map, base) => {
        const name = i => cs[i].name;
        const fits = def.excavate ? [] : DeckList.fetchable(cs, def, map);
        if (def.excavate ? !anyStarter : !fits.length) return null;
        const copies = DeckList.copyLimit(def.name, banMap);
        const status = DeckList.banStatus(def.name, banMap) || null;
        let at = cs.findIndex(c => c.name === def.name);
        const inDeck = at >= 0 ? cs[at].count : 0;
        const routes = def.excavate ? null : DeckList.openingRoutes(cs, def, map);
        const targets = routes ? [...new Set(routes.flatMap(r => r.targets))] : def.excavate ? [] : DeckList.starterTargets(cs, def, map);
        const reachedNames = targets.map(name);
        const entry = {
            name: def.name, verb: def.verb, copies, status, inDeck,
            reaches: reachedNames,
            alsoFetches: fits.filter(i => !targets.includes(i)).map(name),
            uplift: 0, with: round(base, 3)
        };
        if (routes) {
            entry.engine = true;
            // What the openings that reach a starter need in hand, when that's more than the searcher itself
            const reaching = routes.filter(r => r.targets.length);
            if (reaching.length && !reaching.some(r => r.use === null)) {
                entry.needs = reaching.map(r => {
                    const sets = r.with.map(set => set.map(name));
                    // anyMonster: one card each, between them every monster in the list (One for One's cost)
                    return Object.assign({ use: r.use, with: sets, reaches: r.targets.map(name) }, DeckList.anyMonster(sets, cs) ? { anyMonster: true } : {});
                });
            }
            // Routes that reach a starter only later in a combo (from the field or the GY)
            const later = def.routes.filter(r => !DeckList.isOpening(r))
                .map(r => ({ use: r.use, with: r.with || [], reaches: (r.fetches || []).filter(n => { const k = cs.findIndex(c => c.name === n); return k >= 0 && cs[k].starter; }) }))
                .filter(r => r.reaches.length);
            if (later.length) entry.later = later;
        }
        const reaches = def.excavate ? anyStarter : reachedNames.length > 0;
        if (copies > inDeck && reaches) {
            // The list with the staple at its limit: an existing entry gets more copies, or a new one joins
            let trialCards = cs;
            if (at < 0) {
                trialCards = cs.concat([{
                    name: def.name, kind: 'spell', known: true, count: 0, starter: false,
                    searcher: def, cost: routes ? null : def.cost || null, excavate: def.excavate || 0,
                    targets, routes, reaches: true
                }]);
                at = trialCards.length - 1;
            }
            const trial = slots.slice();
            const free = replaceOrder(trialCards, trial, at).slice(0, copies - inDeck);
            free.forEach(i => { trial[i] = at; });
            for (let k = free.length; k < copies - inDeck; k++) trial.push(at);
            const odds = openingOdds(trial, trialCards, reach.concat(trialCards.length > cs.length ? [null] : []), mulberry32(seed));
            entry.uplift = round(100 * (odds - base), 1);
            entry.with = round(odds, 3);
        }
        return entry;
    };
    const searcherEntries = [];
    for (const def of searchers.values()) {
        const entry = trySearcher(def, cards, searchers, without);
        if (entry) searcherEntries.push(entry);
    }
    searcherEntries.sort((a, b) => b.uplift - a.uplift || a.name.localeCompare(b.name));

    // Searchers waiting for review on the admin page, where the engine found a route in this list. One the
    // list already runs is scored as a searcher, against the list's odds with it counted that way.
    const candidateEntries = [];
    for (const def of candidatesFor(file)) {
        let cs = cards, map = searchers, base = without;
        if (cards.some(c => c.name === def.name)) {
            map = new Map(searchers).set(def.name, def);
            cs = DeckList.markStarters(deck, entries, records, map).cards;
            base = openingOdds(slots, cs, reach, mulberry32(seed));
        }
        const entry = trySearcher(def, cs, map, base);
        if (entry) candidateEntries.push(Object.assign({ passcode: def.passcode }, entry));
    }

    const best = searcherEntries.find(s => s.uplift > 0);

    return {
        summary: {
            archetype: deck.archetype,
            label,
            uplift,
            open: { without: round(without, 3), with: round(withOdds, 3) },
            connectivity: { pairs: pairs ? round(connected / pairs, 3) : 0, robust: pairs ? round(robust / pairs, 3) : 0 },
            starterReach: starterPairs ? round(starterReached / starterPairs, 3) : 0,
            cost,
            monsters: pool.reduce((s, i) => s + cards[i].count, 0),
            monsterStarters: starterMonsters.length,
            searcherBest: best ? { name: best.name, uplift: best.uplift } : null
        },
        // Starters, plus generic searchers in the list that can fetch one
        starters: cards.filter(c => c.starter || (c.searcher && c.reaches)).map(c => ({ name: c.name, passcode: c.passcode, kind: c.kind, count: c.count, source: c.searcher ? 'searcher' : c.source })),
        searchers: searcherEntries,
        // The staples the engine tried in this list: for these, what it offered decides. Their routes here are
        // what the test deck's hand report reads (DeckList.withScoreRoutes), not the whole routes file
        searchersChecked: [...searchers.values()].filter(d => Array.isArray(d.routes)).map(d => d.name).sort(),
        searcherRoutes: Object.fromEntries([...searchers.values()].filter(d => Array.isArray(d.routes) && d.routes.length).map(d => [d.name, d.routes])),
        candidates: candidateEntries,
        removed: cards.filter(c => c.source === 'removed').map(c => c.name),
        // Shown as "Corrected by hand" only when the correction changed a starter
        note: corrected ? (deck.smallWorld && deck.smallWorld.note) || null : null,
        pool: pool.map(i => {
            const c = cards[i];
            return { name: c.name, passcode: c.passcode, count: c.count, starter: c.starter, race: c.race, attribute: c.attribute, level: c.level, atk: c.atk, def: c.def };
        }),
        replaced: swaps.length,
        missing: cards.filter(c => !c.known).map(c => c.name),
        unusedOverrides: unused,
        redundantOverrides: redundant
    };
}

// Pages that embed the bridge finder (assets/js/small-world-finder.js): deck name -> { page, anchor }
function finderPages() {
    const out = new Map();
    for (const file of fs.readdirSync(PAGES_DIR).filter(f => f.endsWith('.html'))) {
        const html = fs.readFileSync(path.join(PAGES_DIR, file), 'utf8');
        for (const tag of html.match(/<div\b[^>]*\bdata-small-world-finder\b[^>]*>/g) || []) {
            const deck = /\bdata-deck="([^"]+)"/.exec(tag);
            const id = /\bid="([^"]+)"/.exec(tag);
            if (deck && !out.has(deck[1])) out.set(deck[1], { page: file, anchor: id ? id[1] : null });
        }
    }
    return out;
}

// ---------- Main ----------

async function main() {
    SB = supabaseConfig();
    const index = readJson(path.join(DECK_DIR, 'index.json'));
    const packagesFile = readJson(path.join(DECK_DIR, 'packages.json'));
    const generated = fs.existsSync(path.join(DECK_DIR, 'packages.generated.json')) ? readJson(path.join(DECK_DIR, 'packages.generated.json')) : { packages: {} };
    const profiles = fs.existsSync(path.join(DECK_DIR, 'profiles.json')) ? readJson(path.join(DECK_DIR, 'profiles.json')) : {};
    const banMap = DeckList.banMapFromJson(readJson(path.join(DATA_DIR, 'banlist.json')));
    const packages = Object.assign({}, generated.packages, packagesFile.packages);
    const cache = readJson(path.join(DATA_DIR, 'cards-cache.json'));
    SEARCHERS = new Map(readJson(SEARCHERS_FILE).searchers.map(def => [def.name, def]));
    ROUTES = fs.existsSync(ROUTES_FILE) ? readJson(ROUTES_FILE) : null;
    if (!ROUTES) console.log(`  No ${path.relative(ROOT, ROUTES_FILE)} (scripts/probe-generic-searchers.mjs): every generic searcher goes by its rule.`);
    CANDIDATES = fs.existsSync(CANDIDATES_FILE)
        ? readJson(CANDIDATES_FILE).candidates.filter(c => !SEARCHERS.has(c.name)).map(c => ({ name: c.name, passcode: c.passcode, verb: c.verb, target: c.target }))
        : [];

    const names = {};
    Object.entries(index).forEach(([key, file]) => { names[key] = file; });
    let files = [...new Set(Object.values(index))];
    if (ONLY) files = files.filter(f => ONLY.includes(f.toLowerCase()) || Object.keys(index).some(k => index[k] === f && ONLY.includes(k.toLowerCase())));
    if (!files.length) {
        console.log('No test deck matches --only.');
        return;
    }

    const lists = new Map();
    for (const file of files) {
        try {
            const deck = readJson(path.join(DECK_DIR, file));
            lists.set(file, { deck, list: DeckList.assemble(deck, packages, banMap, profiles[file]) });
        } catch (err) {
            console.warn(`  ${file}: could not assemble (${err.message})`);
        }
    }
    const allNames = [...new Set([...lists.values()].flatMap(({ list }) => list.main.map(e => e.name)))];
    console.log(`${lists.size} test decks, ${allNames.length} Main Deck cards. Reading Supabase...`);

    let rows, tags;
    try {
        rows = await cardRows(allNames);
        const all = [...rows.values()].flat();
        tags = await cardTags([...new Set(all.map(r => Number(r.passcode)))]);
    } catch (err) {
        console.warn(`Supabase could not be read, so the scores stay as they are: ${err.message}`);
        return;
    }
    // A database without Starter tags would turn every deck into "no starters": keep last week's files
    if (![...tags.values()].some(set => set.has(STARTER_TAG))) {
        console.warn(`Supabase returned no "${STARTER_TAG}" tags, so the scores stay as they are.`);
        return;
    }
    // Tags from every row of the name, so an alternate art without them doesn't hide them
    const union = (list, map, key) => new Set(list.flatMap(r => [...(map.get(key(r)) || [])]));
    const records = new Map(allNames.map(name => {
        const list = rows.get(name) || [];
        return [name, DeckList.cardRecord(name, cache[name.toLowerCase()], list[0], union(list, tags, r => Number(r.passcode)))];
    }));
    const noData = allNames.filter(n => !rows.has(n));
    if (noData.length) console.log(`  No Supabase row for ${noData.length} card(s): ${noData.slice(0, 12).join(', ')}${noData.length > 12 ? ', ...' : ''}`);

    const finders = finderPages();
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const indexFile = path.join(OUT_DIR, 'index.json');
    const out = fs.existsSync(indexFile) && ONLY ? readJson(indexFile) : { decks: {} };
    out.method = METHOD;
    out.hands = HANDS;
    out.bands = BANDS.filter(b => Number.isFinite(b.min)).map(b => ({ label: b.label, min: b.min }));
    out.names = names;

    // Pending candidates per test deck, for the admin page (an --only run keeps the other decks' results)
    const reachBefore = fs.existsSync(REACH_FILE) && ONLY ? readJson(REACH_FILE) : { searchers: [] };
    const reach = new Map();
    for (const s of reachBefore.searchers || []) {
        const keep = (s.decks || []).filter(d => !lists.has(d.file));
        if (keep.length && CANDIDATES.some(c => Number(c.passcode) === Number(s.passcode))) reach.set(Number(s.passcode), { name: s.name, passcode: s.passcode, decks: keep });
    }

    for (const [file, { deck, list }] of lists) {
        const result = scoreDeck(file, deck, list, records, banMap);
        for (const c of result.candidates) {
            const key = Number(c.passcode);
            if (!reach.has(key)) reach.set(key, { name: c.name, passcode: key, decks: [] });
            const { name: _n, passcode: _p, verb: _v, ...rest } = c;
            reach.get(key).decks.push(Object.assign({ file, archetype: deck.archetype }, rest));
        }
        const finderKey = [...finders.keys()].find(k => index[k] === file);
        const finder = finderKey ? finders.get(finderKey) : null;
        const body = Object.assign({ method: METHOD, file, hands: HANDS }, result.summary, {
            finder,
            starters: result.starters,
            searchers: result.searchers,
            searchersChecked: result.searchersChecked.length ? result.searchersChecked : undefined,
            searcherRoutes: Object.keys(result.searcherRoutes).length ? result.searcherRoutes : undefined,
            removed: result.removed,
            note: result.note,
            replaced: result.replaced,
            missing: result.missing,
            pool: result.pool
        });
        fs.writeFileSync(path.join(OUT_DIR, file), JSON.stringify(body, null, 1) + '\n');
        out.decks[file] = Object.assign({}, result.summary, finder ? { finder } : {});
        if (result.unusedOverrides.length) console.warn(`  ${file}: smallWorld override names not in the list: ${result.unusedOverrides.join(', ')}`);
        if (result.redundantOverrides.length) console.log(`  ${file}: smallWorld corrections the Starter tag already agrees with: ${result.redundantOverrides.join(', ')}`);
    }
    // Drop decks whose list file is gone
    Object.keys(out.decks).forEach(file => { if (!Object.values(index).includes(file)) delete out.decks[file]; });
    out.decks = Object.fromEntries(Object.entries(out.decks).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(indexFile, JSON.stringify(out, null, 1) + '\n');

    const reachOut = {
        _about: 'Written by scripts/build-small-world-scores.js for the admin page (Generic Searchers): each searcher waiting for review, in the test decks where the engine found it can fetch something (scripts/data/generic-searcher-routes.json). Per candidate: probed (test decks tried), fetchesIn (decks where it fetched anything), then the decks it opens a starter in or reaches one in mid-combo, as in a Small World score file\'s "searchers": reaches (starters an opening can fetch), uplift (percentage points of opening hands with a starter, at the copies the TCG banlist allows), needs (what those openings need in hand, when more than the searcher), later (the first route that reaches a starter only from the field or the GY).',
        method: METHOD,
        // Every candidate the engine tried: probed (test decks it was tried in), fetchesIn (decks where it fetched anything)
        searchers: CANDIDATES.map(c => {
            const probed = ROUTES && (ROUTES.searchers || []).find(x => Number(x.passcode) === Number(c.passcode));
            if (!probed) return null;
            const own = reach.get(Number(c.passcode));
            // Only what the admin page shows: the decks it opens a starter in, and those it reaches one in mid-combo
            // (fetchesIn counts the rest)
            const slim = d => d.reaches.length
                ? { file: d.file, archetype: d.archetype, reaches: d.reaches, uplift: d.uplift, ...(d.needs ? { needs: d.needs } : {}) }
                : d.later ? { file: d.file, archetype: d.archetype, reaches: [], uplift: 0, later: d.later.slice(0, 1) } : null;
            return {
                name: c.name, passcode: Number(c.passcode), probed: probed.probed, fetchesIn: Object.keys(probed.decks || {}).length,
                decks: own ? own.decks.map(slim).filter(Boolean).sort((a, b) => b.uplift - a.uplift || a.file.localeCompare(b.file)) : []
            };
        }).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name))
    };
    fs.writeFileSync(REACH_FILE, JSON.stringify(reachOut, null, 1) + '\n');

    const rowsOut = [...lists.keys()].map(f => [f, out.decks[f]]).filter(([, s]) => s);
    const counts = {};
    rowsOut.forEach(([, s]) => { counts[s.label] = (counts[s.label] || 0) + 1; });
    console.log(`Wrote ${rowsOut.length} deck file(s) and index.json to ${path.relative(ROOT, OUT_DIR)}. Labels: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ')}`);
}

main().catch(err => {
    console.error(err);
    process.exitCode = 1;
});
