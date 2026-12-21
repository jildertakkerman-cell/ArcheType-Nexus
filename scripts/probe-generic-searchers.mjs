// scripts/probe-generic-searchers.mjs
// Checks every generic searcher against every test deck in ocgcore: from which opening positions the engine lets it
// fetch something, and what it offers. The card's own script decides, so a searcher with a cost, a condition or a
// fetch that depends on another card ("Tribute 1 Winged Beast monster; add 1 Winged Beast monster with the same
// Level") is checked as written, where a Type/Level rule can't describe it.
//
//   node scripts/probe-generic-searchers.mjs                         every searcher, every test deck (cached pairs skipped)
//   node scripts/probe-generic-searchers.mjs --only=harpie,umi       these test decks (list file or index key)
//   node scripts/probe-generic-searchers.mjs --searcher="Swallow's Cowrie"
//   node scripts/probe-generic-searchers.mjs --fresh                 rerun every pair this run covers (with --searcher or --only: just those)
//   node scripts/probe-generic-searchers.mjs --all-decks             no Type/Attribute pre-filter
//   node scripts/probe-generic-searchers.mjs --verbose               every probe's log
//   node scripts/probe-generic-searchers.mjs --check-hands=10        check the routes against 10 real hands per pair
//   node scripts/probe-generic-searchers.mjs --tops                  the featured tournament lists instead (see below);
//                                                                    takes --only, --fresh, --verbose and --check-hands
//
// Searchers: assets/data/generic-searchers.json (the ones on the site, except Pot of Prosperity, which excavates)
// and assets/data/generic-searcher-candidates.json (waiting for review on the admin page).
// Decks: assets/data/decklists/, assembled as the Small World scores assemble them.
//
// Opening positions, tried in this order until one works (each is a duel on turn 1, going first, with the whole test
// deck in the Deck and a spare Trap Hole in hand for "discard 1 card" costs; the cards a position adds are extra
// copies, so a card the list runs once can still be fetched: the hand simulation counts the copies left):
//   1. none     the searcher in hand
//   2. hand     plus one copy of every monster in the list in hand: the cards it pays with, reveals or Tributes
//   3. field    plus deck monsters face-up on the field, five at a time: the cards it needs you to control or targets.
//               Each one found is then Normal Summoned from the hand first ("summon"); if that works too, it's an
//               opening, otherwise it's a "field" route (later in a combo)
//   4. gy       one copy of every monster in the list in the GY (banish costs)
//   5. self-gy  the searcher in the GY (an effect that banishes itself from there)
// Every prompt the engine leaves to the player before the fetch (which cost, which mode, which target) is branched,
// so a route lists each card that enables it and what it fetches then.
//
// Output:
//   scripts/data/generic-searcher-routes.json  per searcher, the decks it can fetch something in:
//     { use: null|'hand'|'summon'|'field'|'gy'|'self-gy', with: [[card, ...], ...], verb: 'add'|'summon', fetches: [card, ...] }
//     `with` lists the card sets that enable the route (any one set will do); names are the test deck's own.
//   scripts/data/searcher-probe-cache.json     per searcher, its script hash and the hash of each deck it was tried
//                                              in, so a pair whose searcher and deck are unchanged isn't run again
// --tops: the featured list of every archetype with a tournament top (assets/data/tournament-tops), for the opening
// hands in the page's "Recent Tournament Tops" section. Only the searchers on the site that the list runs are tried,
// without the pre-filter. The result goes into the archetype's own file:
//   featured.routes  { searcher: routes as above, [] when it fetches nothing in this list }
//   featured.probed  a hash of the list, its searchers and their scripts; while it matches, the list isn't run again
// A searcher the engine couldn't run stays out of routes (the page then goes by its rule) and is tried again next time.
// Type/Attribute pre-filter: a deck is only probed when its Main Deck (and Extra Deck, for a card whose text names
// the Extra Deck) holds a card of the Type, Attribute and frame the searcher's rule names (Level left out, since a
// fetch can depend on another card's Level). It only skips; the engine decides every fit.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { probeSearcher } from './lib/searcher-probe.mjs';
import { getCardByCode, getCardByName, resolveCardAsync, inCardsDb } from './lib/card-engine.mjs';

const require = createRequire(import.meta.url);
const DeckList = require('../assets/js/decklist.js');
const { format: formatTops } = require('./lib/tournament-tops-format.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'assets', 'data');
const DECK_DIR = path.join(DATA_DIR, 'decklists');
const SEARCHERS_FILE = path.join(DATA_DIR, 'generic-searchers.json');
const CANDIDATES_FILE = path.join(DATA_DIR, 'generic-searcher-candidates.json');
const ROUTES_FILE = path.join(ROOT, 'scripts', 'data', 'generic-searcher-routes.json');
const CACHE_FILE = path.join(ROOT, 'scripts', 'data', 'searcher-probe-cache.json');
const SCRIPT_DIR = path.join(DATA_DIR, 'cardscripts');
const TOPS_DIR = path.join(DATA_DIR, 'tournament-tops');

// Bump to run every pair again (a change to the probe or to this file's route rules)
const METHOD = 'probe-2026-12-16.2'; // .2: only the searcher's own chain link counts
const FILLER = 4206964; // Trap Hole: a card to discard or send that matches no monster rule
const FIELD_GROUP = 5;
const TREE_BUDGET = 48; // probes per opening position
const PAIR_BUDGET = 300; // two-card costs: at most this many pairs of monsters tried one by one

const args = process.argv.slice(2);
const arg = (name, def) => {
    const a = args.find(x => x.startsWith(`--${name}=`));
    return a ? a.slice(name.length + 3) : def;
};
const flag = name => args.includes(`--${name}`);
const ONLY = arg('only', '') ? arg('only', '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;
const ONLY_SEARCHER = arg('searcher', '') ? arg('searcher', '').toLowerCase() : null;
const FRESH = flag('fresh');
const ALL_DECKS = flag('all-decks');
const VERBOSE = flag('verbose');
const TOPS = flag('tops');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

// ---------- Card data ----------

const RACE_BITS = {
    warrior: 0x1n, spellcaster: 0x2n, fairy: 0x4n, fiend: 0x8n, zombie: 0x10n, machine: 0x20n, aqua: 0x40n, pyro: 0x80n,
    rock: 0x100n, wingedbeast: 0x200n, plant: 0x400n, insect: 0x800n, thunder: 0x1000n, dragon: 0x2000n, beast: 0x4000n,
    beastwarrior: 0x8000n, dinosaur: 0x10000n, fish: 0x20000n, seaserpent: 0x40000n, reptile: 0x80000n, psychic: 0x100000n,
    divinebeast: 0x200000n, creatorgod: 0x400000n, wyrm: 0x800000n, cyberse: 0x1000000n, illusion: 0x2000000n
};
const ATTRIBUTE_BITS = { EARTH: 1, WATER: 2, FIRE: 4, WIND: 8, LIGHT: 16, DARK: 32, DIVINE: 64 };
const TYPE = { MONSTER: 0x1, SPELL: 0x2, NORMAL: 0x10, EFFECT: 0x20, RITUAL: 0x80, FIELD: 0x80000 };

const codeCache = new Map();
async function codeOf(name) {
    if (codeCache.has(name)) return codeCache.get(name);
    let card = getCardByName(name);
    if (!card) {
        try { card = await resolveCardAsync(name); } catch { card = null; }
        if (card && !inCardsDb(card.code)) card = null;
    }
    const code = card ? card.code : null;
    codeCache.set(name, code);
    return code;
}

// Whether a card could be what the rule fetches, Level left out (the pre-filter)
function looseFit(target, card) {
    if (!target || !card) return true;
    if (target.spell) return (card.type & TYPE.SPELL) !== 0 && (card.type & TYPE.FIELD) !== 0;
    if (target.monster && !(card.type & TYPE.MONSTER)) return false;
    if (target.race) {
        const bit = RACE_BITS[String(target.race).toLowerCase().replace(/[^a-z]/g, '')];
        if (bit && !(BigInt(card.race || 0) & bit)) return false;
    }
    if (target.attribute) {
        const bit = ATTRIBUTE_BITS[String(target.attribute).toUpperCase()];
        if (bit && !(card.attribute & bit)) return false;
    }
    if (target.frame === 'Normal' && !((card.type & TYPE.NORMAL) && !(card.type & TYPE.EFFECT))) return false;
    if (target.frame === 'Ritual' && !(card.type & TYPE.RITUAL)) return false;
    return true;
}

// ---------- Searchers and decks ----------

function loadSearchers() {
    const listed = readJson(SEARCHERS_FILE).searchers
        .filter(s => !s.excavate)
        // `scope`: what the card's own text reads, when its approved rule is narrower (Fish Sonar also adds monsters
        // that mention "Umi"); the pre-filter goes by that, so the engine tries every deck the card could fetch in
        .map(s => ({ name: s.name, passcode: Number(s.passcode), target: s.scope || s.target || null, status: 'listed', extraDeck: !!s.extraDeck }));
    const names = new Set(listed.map(s => s.name));
    const candidates = fs.existsSync(CANDIDATES_FILE)
        ? readJson(CANDIDATES_FILE).candidates
            .filter(c => !names.has(c.name))
            .map(c => ({ name: c.name, passcode: Number(c.passcode), target: c.target || null, status: 'candidate', extraDeck: /\bExtra Deck\b/i.test(c.text || '') }))
        : [];
    let all = listed.concat(candidates);
    if (ONLY_SEARCHER) all = all.filter(s => s.name.toLowerCase() === ONLY_SEARCHER);
    return all;
}

// The featured tournament lists: { file, path, data, list }
function loadTops() {
    return fs.readdirSync(TOPS_DIR).filter(f => f.endsWith('.json') && f !== 'index.json').sort()
        .filter(f => !ONLY || ONLY.includes(f.toLowerCase()) || ONLY.includes(f.replace(/\.json$/, '').toLowerCase()))
        .map(f => ({ file: f, path: path.join(TOPS_DIR, f), data: readJson(path.join(TOPS_DIR, f)) }))
        .filter(t => t.data.featured && (t.data.featured.main || []).length)
        .map(t => {
            const rows = cards => (cards || []).map(c => ({ name: c[0], count: c[1], code: Number(c[2]) }));
            return { ...t, list: { main: rows(t.data.featured.main), extra: rows(t.data.featured.extra) } };
        });
}

function loadDecks() {
    const index = readJson(path.join(DECK_DIR, 'index.json'));
    const packagesFile = readJson(path.join(DECK_DIR, 'packages.json'));
    const generatedFile = path.join(DECK_DIR, 'packages.generated.json');
    const generated = fs.existsSync(generatedFile) ? readJson(generatedFile) : { packages: {} };
    const profilesFile = path.join(DECK_DIR, 'profiles.json');
    const profiles = fs.existsSync(profilesFile) ? readJson(profilesFile) : {};
    const banMap = DeckList.banMapFromJson(readJson(path.join(DATA_DIR, 'banlist.json')));
    const packages = Object.assign({}, generated.packages, packagesFile.packages);
    let files = [...new Set(Object.values(index))].sort();
    if (ONLY) files = files.filter(f => ONLY.includes(f.toLowerCase()) || ONLY.includes(f.replace(/\.json$/, '').toLowerCase()) ||
        Object.keys(index).some(k => index[k] === f && ONLY.includes(k.toLowerCase())));
    const decks = [];
    for (const file of files) {
        try {
            const deck = readJson(path.join(DECK_DIR, file));
            const list = DeckList.assemble(deck, packages, banMap, profiles[file]);
            decks.push({ file, list });
        } catch (err) {
            console.warn(`  ${file}: could not assemble (${err.message})`);
        }
    }
    return decks;
}

// Passcodes of a list, and each passcode's name in the list
async function deckCodes(list) {
    const nameOf = new Map();
    const unknown = [];
    const expand = async rows => {
        const out = [];
        for (const e of rows) {
            // A tournament list has its passcodes; a test deck only names
            const code = e.code && inCardsDb(e.code) ? e.code : await codeOf(e.name);
            if (!code) { unknown.push(e.name); continue; }
            if (!nameOf.has(code)) nameOf.set(code, e.name);
            for (let i = 0; i < e.count; i++) out.push(code);
        }
        return out;
    };
    return { main: await expand(list.main), extra: await expand(list.extra || []), nameOf, unknown };
}

// ---------- Exploring one opening position ----------

let probes = 0;

// Every answer to the prompts the probe can't judge, breadth first, up to the budget. A 'fetch' choice point is only
// branched when a second fetch followed it in the same duel (Pre-Preparation of Rites: the Ritual Monster depends on
// the Ritual Spell picked). Alternatives offering the same card in the same place as an earlier one aren't run.
async function exploreTree(setup) {
    const runs = [];
    const queue = [[]];
    const seen = new Set();
    while (queue.length && runs.length < TREE_BUDGET) {
        const prefix = queue.shift();
        const key = prefix.join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        const r = await probeSearcher({ ...setup, choices: prefix, debug: VERBOSE });
        probes++;
        runs.push(r);
        for (let k = prefix.length; k < r.choicePoints.length; k++) {
            const cp = r.choicePoints[k];
            if (cp.kind === 'fetch' && !(r.fetches.length > cp.at)) continue;
            const before = r.choicePoints.slice(0, k).map(c => c.pick);
            const firstOf = new Set();
            (cp.offered || []).forEach((o, i) => {
                const id = typeof o === 'object' ? `${o.code}@${o.location}` : String(o);
                if (!firstOf.has(id)) { firstOf.add(id); if (i !== cp.pick) queue.push([...before, i]); }
            });
            if (!cp.offered) for (let alt = 0; alt < cp.n; alt++) if (alt !== cp.pick) queue.push([...before, alt]);
        }
    }
    return runs;
}

// The routes a set of runs found: per run that fetched, the cards it used from `where` before the first fetch
function routesOf(runs, where, use) {
    const out = [];
    for (const r of runs) {
        if (!r.fetches.length) continue;
        const used = [...new Set(r.picked.filter(p => p.at === 0 && where.includes(p.location) && p.code !== FILLER).map(p => p.code))].sort((a, b) => a - b);
        out.push({
            use,
            with: used,
            verb: r.fetches[0].hint === 'spsummon' ? 'summon' : 'add',
            fetches: [...new Set(r.fetches.flatMap(f => f.codes))]
        });
    }
    return out;
}

const LOC = { DECK: 0x01, HAND: 0x02, MZONE: 0x04, SZONE: 0x08, GRAVE: 0x10 };

async function probePair(searcher, deck) {
    const S = searcher.engineCode ?? searcher.passcode;
    const sCard = getCardByCode(S);
    const isS = c => c === S || (sCard && getCardByCode(c)?.alias === S);
    const main = deck.main.filter(c => !isS(c));
    const extra = deck.extra;
    const monsters = [...new Set(main)].filter(c => (getCardByCode(c)?.type & TYPE.MONSTER) !== 0);
    const base = { searcher: S, main, extra, hand: [FILLER] };

    // 1. Nothing else needed
    let runs = await exploreTree(base);
    let routes = routesOf(runs, [], null).map(r => ({ ...r, with: [] }));
    if (routes.length) return routes;

    // 2. A card in hand
    runs = await exploreTree({ ...base, hand: [FILLER, ...monsters] });
    routes = routesOf(runs, [LOC.HAND], 'hand');
    // A route that used no hand card: one of them made it possible some other way; try them one at a time
    if (routes.some(r => !r.with.length)) {
        routes = routes.filter(r => r.with.length);
        for (const x of monsters) {
            const rr = routesOf(await exploreTree({ ...base, hand: [FILLER, x] }), [LOC.HAND], 'hand');
            routes.push(...rr.map(r => ({ ...r, with: r.with.length ? r.with : [x] })));
        }
    }
    // A two-card cost (Beta Evolution Pill: Tribute 2 whose total ATK a Deck monster beats): a pick of 2 is answered
    // with neighbouring cards, so from a hand of every monster only some pairs get tried. Each pair is tried on its own.
    if (routes.some(r => r.with.length === 2)) {
        const pairs = [];
        for (let i = 0; i < monsters.length; i++) for (let j = i + 1; j < monsters.length; j++) pairs.push([monsters[i], monsters[j]]);
        // and two copies of one card, when the list runs two
        for (const x of monsters) if (main.filter(c => c === x).length >= 2) pairs.push([x, x]);
        if (pairs.length <= PAIR_BUDGET) {
            const found = new Set(routes.map(r => r.with.join(',')));
            for (const pair of pairs) {
                if (found.has([...pair].sort((a, b) => a - b).join(','))) continue;
                const rr = routesOf(await exploreTree({ ...base, hand: [FILLER, ...pair] }), [LOC.HAND], 'hand');
                // routesOf lists each card once: two copies of one card stay two
                routes.push(...rr.filter(r => r.with.length).map(r => (pair[0] === pair[1] ? { ...r, with: pair } : r)));
            }
        }
    }
    if (routes.length) return routes;

    // 3. A card on the field
    const fieldRoutes = [];
    for (let i = 0; i < monsters.length; i += FIELD_GROUP) {
        const group = monsters.slice(i, i + FIELD_GROUP);
        const rr = routesOf(await exploreTree({ ...base, field: group }), [LOC.MZONE, LOC.SZONE], 'field');
        if (!rr.length) continue;
        if (rr.some(r => !r.with.length)) {
            // A condition, not a target: which member of the group meets it
            fieldRoutes.push(...rr.filter(r => r.with.length));
            for (const x of group) {
                const one = routesOf(await exploreTree({ ...base, field: [x] }), [LOC.MZONE, LOC.SZONE], 'field');
                fieldRoutes.push(...one.map(r => ({ ...r, with: r.with.length ? r.with : [x] })));
            }
        } else fieldRoutes.push(...rr);
    }
    if (fieldRoutes.length) {
        // Can the card get there on turn 1 by a Normal Summon from the hand?
        const summonable = new Map();
        for (const x of [...new Set(fieldRoutes.filter(r => r.with.length === 1).map(r => r.with[0]))]) {
            const rr = routesOf(await exploreTree({ ...base, hand: [FILLER, x], normalSummon: x }), [LOC.MZONE, LOC.SZONE, LOC.HAND], 'summon');
            if (rr.length) summonable.set(x, rr);
        }
        return fieldRoutes.filter(r => !(r.with.length === 1 && summonable.has(r.with[0])))
            .concat([...summonable.entries()].flatMap(([x, rr]) => rr.map(r => ({ ...r, with: [x] }))));
    }

    // 4. Cards in the GY
    runs = await exploreTree({ ...base, gy: monsters });
    routes = routesOf(runs, [LOC.GRAVE], 'gy');
    if (routes.length) return routes;

    // 5. The searcher in the GY
    runs = await exploreTree({ ...base, from: 'gy', hand: [FILLER, FILLER] });
    return routesOf(runs, [], 'self-gy').map(r => ({ ...r, with: [] }));
}

// Merges routes that fetch the same cards the same way: `with` becomes the list of card sets that enable it
function mergeRoutes(routes, nameOf) {
    const name = c => nameOf.get(c) || getCardByCode(c)?.name || `#${c}`;
    const order = { null: 0, hand: 1, summon: 2, field: 3, gy: 4, 'self-gy': 5 };
    const byKey = new Map();
    for (const r of routes) {
        const fetches = [...new Set(r.fetches.map(name))].sort();
        const key = `${r.use}|${r.verb}|${fetches.join('|')}`;
        if (!byKey.has(key)) byKey.set(key, { use: r.use, with: [], verb: r.verb, fetches });
        const entry = byKey.get(key);
        const set = r.with.map(name).sort(); // a name twice: two copies of it
        if (set.length && !entry.with.some(s => s.join('|') === set.join('|'))) entry.with.push(set);
    }
    return [...byKey.values()]
        .map(r => ({ ...r, with: r.with.sort((a, b) => a.join('|').localeCompare(b.join('|'))) }))
        .sort((a, b) => order[a.use] - order[b.use] || b.fetches.length - a.fetches.length || a.fetches.join().localeCompare(b.fetches.join()));
}

// ---------- Main ----------

function scriptHash(searcher) {
    const code = searcher.engineCode ?? searcher.passcode;
    const card = getCardByCode(code);
    const read = c => {
        const file = path.join(SCRIPT_DIR, `c${c}.lua`);
        return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    };
    return sha([METHOD, code, read(code), card?.alias ? read(card.alias) : '', JSON.stringify(searcher.target || null)].join('\n'));
}

// The searcher's card in the duel engine, or null. A card newer than cards.cdb (a pre-release passcode): the site's
// card table has it, and resolveCardAsync caches it into cards.cdb; else its TCG name may already be there under
// another code (the results keep the listed passcode; `engineCode` is the one the duel uses).
async function engineCard(s) {
    s.engineCode = s.passcode;
    if (!inCardsDb(s.engineCode)) {
        try { await resolveCardAsync(s.engineCode); } catch { /* not in the card table either */ }
        if (!inCardsDb(s.engineCode)) {
            const byName = await codeOf(s.name);
            if (byName) s.engineCode = byName;
        }
    }
    const card = inCardsDb(s.engineCode) ? getCardByCode(s.engineCode) : null;
    if (!card) console.warn(`  ${s.name}: passcode ${s.passcode} not in cards.cdb or the card table, skipped`);
    return card;
}

const listHash = codes => sha([...codes.main].sort((a, b) => a - b).join(',') + '|' + [...codes.extra].sort((a, b) => a - b).join(','));

async function mainTops() {
    const byName = new Map();
    for (const s of loadSearchers().filter(x => x.status === 'listed')) if (await engineCard(s)) byName.set(s.name, s);
    const tops = loadTops();
    const started = Date.now();
    const done = new Map(); // one list can be featured on several pages ("Tri-Brigade Toon")
    let ran = 0, reused = 0, written = 0, withSearchers = 0;
    for (const t of tops) {
        const { probed, routes: oldRoutes, ...featured } = t.data.featured;
        const searchers = t.list.main.map(e => byName.get(e.name)).filter(Boolean);
        let result = {};
        if (searchers.length) {
            withSearchers++;
            const codes = await deckCodes(t.list);
            if (codes.unknown.length) console.log(`  ${t.file}: not in cards.cdb: ${codes.unknown.join(', ')}`);
            const hash = sha([listHash(codes), ...searchers.map(s => `${s.name}:${scriptHash(s)}`).sort()].join('\n'));
            if (!FRESH && probed === hash && oldRoutes) {
                result = { probed, routes: oldRoutes };
                reused++;
            } else if (done.has(hash)) {
                result = done.get(hash);
            } else {
                const routes = {};
                let failed = false;
                for (const s of searchers) {
                    try {
                        routes[s.name] = mergeRoutes(await probePair(s, codes), codes.nameOf);
                        ran++;
                    } catch (err) {
                        failed = true;
                        console.warn(`  ${s.name} / ${t.file}: ${err.message}`);
                    }
                }
                result = failed ? { routes } : { probed: hash, routes };
                done.set(hash, result);
                console.log(`  ${t.file}: ${Object.entries(routes).map(([n, r]) => `${n} (${r.length ? [...new Set(r.map(x => x.use || 'alone'))].join(', ') : 'fetches nothing'})`).join('; ')}`);
            }
        }
        t.data.featured = { ...featured, ...result };
        const text = formatTops(t.data);
        if (fs.readFileSync(t.path, 'utf8').replace(/\r\n/g, '\n') !== text) {
            fs.writeFileSync(t.path, text);
            written++;
        }
    }
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(0)}s: ${tops.length} featured list(s), ${withSearchers} with a generic searcher; ${ran} pair(s) probed (${probes} duels), ${reused} list(s) unchanged, ${written} file(s) written.`);
}

async function main() {
    const searchers = loadSearchers();
    const decks = loadDecks();
    console.log(`${searchers.length} searcher(s), ${decks.length} test deck(s).`);

    // Cache: { method, searchers: { passcode: { hash, decks: { file: deckHash } } } }, one key per pair, so a
    // --only or --searcher run never vouches for a pair it didn't run
    // (--fresh reruns this run's pairs but keeps the stored keys of the pairs it doesn't run)
    const stored = fs.existsSync(CACHE_FILE) ? readJson(CACHE_FILE) : {};
    const storedOk = stored.method === METHOD && stored.searchers && !stored.decks;
    const cache = storedOk && !FRESH ? stored : { searchers: {} };
    const previous = fs.existsSync(ROUTES_FILE) ? readJson(ROUTES_FILE) : { searchers: [] };
    const prevRoutes = new Map((previous.searchers || []).map(s => [s.passcode, s]));
    const nextCache = { method: METHOD, searchers: {} };
    for (const [code, c] of Object.entries(storedOk ? stored.searchers : {})) nextCache.searchers[code] = { hash: c.hash, decks: { ...c.decks } };

    // Deck passcodes and hashes
    const deckData = [];
    for (const d of decks) {
        const codes = await deckCodes(d.list);
        if (codes.unknown.length) console.log(`  ${d.file}: not in cards.cdb: ${codes.unknown.slice(0, 6).join(', ')}${codes.unknown.length > 6 ? ', ...' : ''}`);
        deckData.push({ file: d.file, ...codes, hash: listHash(codes) });
    }

    const out = [];
    const started = Date.now();
    let ran = 0;
    let reused = 0;
    let skipped = 0;
    for (const s of searchers) {
        if (!await engineCard(s)) continue;
        const sHash = scriptHash(s);
        const cached = cache.searchers[s.passcode]?.hash === sHash ? cache.searchers[s.passcode].decks : {};
        const nextPairs = nextCache.searchers[s.passcode]?.hash === sHash ? nextCache.searchers[s.passcode].decks : {};
        nextCache.searchers[s.passcode] = { hash: sHash, decks: nextPairs };
        const prev = prevRoutes.get(s.passcode);
        const entry = { name: s.name, passcode: s.passcode, status: s.status, probed: 0, decks: {} };
        const t0 = Date.now();
        for (const d of deckData) {
            const pile = s.extraDeck ? [...d.main, ...d.extra] : d.main;
            const fits = ALL_DECKS || !s.target || [...new Set(pile)].some(c => looseFit(s.target, getCardByCode(c)));
            if (!fits) { skipped++; continue; }
            entry.probed++;
            if (cached[d.file] === d.hash) {
                const old = prev?.decks?.[d.file];
                if (old) entry.decks[d.file] = old;
                reused++;
                continue;
            }
            let routes = [];
            try {
                routes = mergeRoutes(await probePair(s, d), d.nameOf);
            } catch (err) {
                console.warn(`  ${s.name} / ${d.file}: ${err.message}`);
            }
            ran++;
            nextPairs[d.file] = d.hash;
            if (routes.length) entry.decks[d.file] = routes;
        }
        const n = Object.keys(entry.decks).length;
        console.log(`  ${s.name}: fetches in ${n} of ${entry.probed} deck(s) probed (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
        out.push(entry);
    }

    // --only / --searcher runs: keep the other searchers' and decks' results from last time
    if (ONLY || ONLY_SEARCHER) {
        const probedFiles = new Set(deckData.map(d => d.file));
        for (const e of out) {
            const prev = prevRoutes.get(e.passcode);
            if (!prev) continue;
            for (const [file, routes] of Object.entries(prev.decks || {})) if (!probedFiles.has(file)) e.decks[file] = routes;
        }
        const done = new Set(out.map(e => e.passcode));
        for (const prev of previous.searchers || []) if (!done.has(prev.passcode)) out.push(prev);
    }
    // Searchers no longer on either list drop out
    const current = new Set(loadSearchersAll().map(s => s.passcode));
    const final = out.filter(e => current.has(e.passcode))
        .map(e => ({ ...e, decks: Object.fromEntries(Object.entries(e.decks).sort(([a], [b]) => a.localeCompare(b))) }))
        .sort((a, b) => a.name.localeCompare(b.name));

    const body = {
        _about: 'Written by scripts/probe-generic-searchers.mjs: every generic searcher (listed and pending review) tried in ocgcore against every test deck from opening positions. Per searcher, the test decks it can fetch something in, as routes: use (null: nothing else needed; hand: a card in hand it pays with, reveals or Tributes; summon: a card you Normal Summon first; field: a card you control, which a Normal Summon from the hand doesn\'t get there; gy: cards in the GY; self-gy: from the GY), with (the card sets that enable it, any one will do), verb (add or summon) and fetches (every card the engine offered). probed: decks holding a card of the Type/Attribute the searcher\'s rule names. decks: the test decks covered.',
        method: METHOD,
        // The test decks these results cover: for any other deck, the searchers go by their rules
        decks: [...new Set([...(ONLY || ONLY_SEARCHER ? previous.decks || [] : []), ...deckData.map(d => d.file)])].sort(),
        searchers: final
    };
    fs.writeFileSync(ROUTES_FILE, JSON.stringify(body, null, 1) + '\n');
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    const sortKeys = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(CACHE_FILE, JSON.stringify({
        method: METHOD,
        searchers: Object.fromEntries(Object.entries(nextCache.searchers)
            .filter(([code]) => current.has(Number(code)))
            .sort(([a], [b]) => Number(a) - Number(b))
            .map(([code, c]) => [code, { hash: c.hash, decks: sortKeys(c.decks) }]))
    }) + '\n');
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(0)}s: ${ran} pair(s) probed (${probes} duels), ${reused} from the cache, ${skipped} skipped by the pre-filter. Wrote ${path.relative(ROOT, ROUTES_FILE)}.`);
}

// ---------- --check-hands: the routes against real opening hands ----------
// For each searcher and test deck with a turn-one route, deals N hands (the searcher plus 4 cards of the list,
// nothing added) and compares two answers: the routes' (a route whose cards are in hand fetches a card with a copy
// left in the Deck) and the engine's (that exact hand, the rest of the list as the Deck, the searcher activated,
// after a Normal Summon of a 'summon' route's card if needed). Nothing is written; disagreements are listed.

function mulberry32(seed) {
    return function () {
        seed |= 0; seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

async function checkHands(perPair) {
    const searchers = loadSearchers().filter(s => !TOPS || s.status === 'listed');
    const decks = TOPS ? loadTops() : loadDecks();
    const byCode = TOPS
        ? new Map(searchers.map(s => [s.passcode, { decks: Object.fromEntries(decks.map(d => [d.file, (d.data.featured.routes || {})[s.name]])) }]))
        : new Map(readJson(ROUTES_FILE).searchers.map(s => [s.passcode, s]));
    const count = names => names.reduce((m, n) => m.set(n, (m.get(n) || 0) + 1), new Map());
    const started = Date.now();
    let total = 0, agree = 0;
    const tally = { yesYes: 0, noNo: 0, simOnly: 0, engineOnly: 0 };
    const mismatches = [];
    for (const s of searchers) {
        const entry = byCode.get(s.passcode);
        if (!entry || !inCardsDb(s.passcode)) continue;
        const sTally = { n: 0, agree: 0 };
        for (const d of decks) {
            const routes = (entry.decks[d.file] || []).filter(r => r.use === null || r.use === 'hand' || r.use === 'summon');
            if (!routes.length) continue;
            const codes = await deckCodes(d.list);
            const isS = c => c === s.passcode || getCardByCode(c)?.alias === s.passcode;
            const main = codes.main.filter(c => !isS(c));
            const name = c => codes.nameOf.get(c);
            const rng = mulberry32(s.passcode ^ [...d.file].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261));
            for (let h = 0; h < perPair; h++) {
                const deck = main.slice();
                for (let i = 0; i < 4; i++) {
                    const j = i + Math.floor(rng() * (deck.length - i));
                    [deck[i], deck[j]] = [deck[j], deck[i]];
                }
                const hand = deck.slice(0, 4);
                const rest = deck.slice(4);
                const inHand = count(hand.map(name));
                const left = count(rest.map(name));
                // The Extra Deck isn't drawn from: what it holds is always there to fetch
                for (const n of new Set(codes.extra.map(name))) left.set(n, Infinity);
                const ready = r => r.use === null || (r.with || []).some(set => [...count(set)].every(([n, k]) => (inHand.get(n) || 0) >= k));
                const sim = routes.some(r => ready(r) && r.fetches.some(f => (left.get(f) || 0) > 0));
                const base = { searcher: s.passcode, main: rest, extra: codes.extra, hand };
                let engine = (await exploreTree(base)).some(r => r.fetches.length);
                if (!engine) {
                    const summonCards = [...new Set(routes.filter(r => r.use === 'summon').flatMap(r => r.with.flat()))];
                    for (const c of [...new Set(hand)].filter(c => summonCards.includes(name(c)))) {
                        if ((await exploreTree({ ...base, normalSummon: c })).some(r => r.fetches.length)) { engine = true; break; }
                    }
                }
                total++; sTally.n++;
                if (sim === engine) { agree++; sTally.agree++; tally[sim ? 'yesYes' : 'noNo']++; } else {
                    tally[sim ? 'simOnly' : 'engineOnly']++;
                    if (mismatches.length < 40) mismatches.push(`${s.name} / ${d.file}: routes say ${sim ? 'yes' : 'no'}, engine ${engine ? 'yes' : 'no'}; hand ${hand.map(name).join(', ')}`);
                }
            }
        }
        if (sTally.n) console.log(`  ${s.name}: ${sTally.agree}/${sTally.n} hands agree`);
    }
    console.log(`Done in ${((Date.now() - started) / 1000).toFixed(0)}s: ${agree}/${total} hands agree (both yes ${tally.yesYes}, both no ${tally.noNo}, routes only ${tally.simOnly}, engine only ${tally.engineOnly}).`);
    for (const m of mismatches) console.log(`  ${m}`);
}

function loadSearchersAll() {
    const listed = readJson(SEARCHERS_FILE).searchers.filter(s => !s.excavate).map(s => ({ passcode: Number(s.passcode) }));
    const candidates = fs.existsSync(CANDIDATES_FILE) ? readJson(CANDIDATES_FILE).candidates.map(c => ({ passcode: Number(c.passcode) })) : [];
    return listed.concat(candidates);
}

const CHECK_HANDS = parseInt(arg('check-hands', '0'), 10) || 0;
(CHECK_HANDS ? checkHands(CHECK_HANDS) : TOPS ? mainTops() : main()).catch(err => {
    console.error(err);
    process.exitCode = 1;
});
