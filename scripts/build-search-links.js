// scripts/build-search-links.js
// The data behind the Search map (pages/Search-Map.html) and the "What it finds" and "What finds it" lists on the
// All cards page: which cards can get which other cards out of the Deck.
//
//   node scripts/build-search-links.js           read everything and rebuild
//   node scripts/build-search-links.js --check   the same, but only report what would change
//
// Runs every week after scripts/build-all-cards.js, from files only (no database):
// 1. Reads each card's searches from its text (scripts/lib/search-links.js explains what counts as a link).
//    Archetype membership comes from the duel engine's data: cards.cdb and archetype_setcode_constants.lua.
//    Checked on 2026-12-27 against the engine itself, by running the scripts of 2,649 searching cards over every
//    Main Deck card: it confirmed 97% of the links read here. Most of the rest depend on the game ("a different Type
//    than the equipped monster").
// 2. Writes to assets/data/search-links/:
//      map.json                       every archetype with a deck page: its place in the map, and the links between them
//      archetypes/<archetype>.json    its cards, the cards from elsewhere they're linked with, and every link
//      cards/<passcode % 64>.json     per card what it finds and what finds it, for the All cards page
//
// The files carry no build date, so they only change, and get committed, when a link changes.
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { reader, plain, KINDS } = require('./lib/search-links');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'assets', 'data');
const CARDS_DIR = path.join(DATA_DIR, 'all-cards');
const OUT_DIR = path.join(DATA_DIR, 'search-links');
const CHECK_ONLY = process.argv.includes('--check');

const CARD_FILES = 64;      // all-cards.js has the same number (LINK_FILES)
const MAX_OWN = 56;         // cards of one archetype in its constellation: the best linked, then the most played
const MAX_FINDERS = 7;      // cards from elsewhere that find them
const MAX_FOUND = 5;        // cards from elsewhere they find
const MAX_NEAR = 12;        // linked archetypes listed with the card that links them
const WIDE = 10;            // a search that reaches more archetypes than this ("Fusion" Spells) links none of them
const LISTED = 24;          // cards listed per search on the All cards page, the rest is a number
const FINDERS_LISTED = 36;
const FORBIDDEN = 1;

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const slug = name => plain(name).replace(/ /g, '-');
const push = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };

// ---------- Cards and archetypes ----------

function readCards() {
    const index = readJson(path.join(CARDS_DIR, 'index.json'));
    const texts = {};
    for (let i = 0; i < index.textFiles; i++) Object.assign(texts, readJson(path.join(CARDS_DIR, `text-${i}.json`)));
    // The columns are listed in scripts/build-all-cards.js (COLUMNS)
    const cards = index.cards.map(r => ({
        id: r[0], name: r[1], plain: plain(r[1]), kind: r[2], attribute: index.attributes[r[3]] || '', type: index.types[r[4]] || '',
        level: r[5], atk: r[6], def: r[7], property: index.properties[r[8]] || '',
        subtypes: r[9].map(i => index.subtypes[i]).concat(r[17] >= 0 && !r[9].some(i => index.subtypes[i] === 'Pendulum') ? 'Pendulum' : []),
        forbidden: !!r[11] && r[11][0] === FORBIDDEN, archetypes: r[15], decks: r[16], tops: r[18], text: texts[r[0]] || ''
    }));
    return { index, cards };
}

/** The duel engine's archetypes: { names: Map(name -> Set(passcodes)), known: Set(passcodes it has) }. */
function readSets() {
    const db = new DatabaseSync(path.join(DATA_DIR, 'cards.cdb'), { readOnly: true });
    const rows = db.prepare('SELECT id, CAST(setcode AS TEXT) AS setcode FROM datas').all();
    db.close();
    const carriers = new Map();
    for (const row of rows) {
        for (let codes = BigInt.asUintN(64, BigInt(row.setcode)); codes; codes >>= 16n) {
            const code = Number(codes & 0xffffn);
            if (code) push(carriers, code, row.id);
        }
    }
    const names = new Map();
    const constants = fs.readFileSync(path.join(DATA_DIR, 'cardscripts', 'archetype_setcode_constants.lua'), 'utf8');
    for (const [, name, code] of constants.matchAll(/^\s*SET_(\w+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/gm)) {
        const wanted = Number(code);
        // "Elemental HERO" (0x3008) cards are "HERO" (0x8) cards too: same family, and at least its sub-code
        const members = [...carriers].filter(([c]) => (c & 0xfff) === (wanted & 0xfff) && (c & wanted & 0xf000) === (wanted & 0xf000));
        names.set(name.toLowerCase().replace(/_/g, ' '), new Set(members.flatMap(([, ids]) => ids)));
    }
    // The engine files every "Fusion" Spell under this one; card texts mean the card or name "Fusion" as well
    names.delete('polymerization');
    // ... and "Trap Hole" cards apart from the other "Hole" cards
    if (names.has('hole') && names.has('trap hole')) names.set('hole', new Set([...names.get('hole'), ...names.get('trap hole')]));
    return { names, known: new Set(rows.map(r => r.id)) };
}

/** One star per archetype with a deck page and at least three cards. */
function readStars(index, cards, linksOf) {
    const members = index.archetypes.map(() => []);
    cards.forEach(c => c.archetypes.forEach(a => members[a].push(c)));
    const byPage = new Map();
    const stars = [];
    index.archetypes.forEach((name, a) => {
        const page = index.archetypePages[a];
        if (!page || members[a].length < 3) return;
        if (byPage.has(page)) { // two archetypes can share a page: the second one opens the first one's star
            byPage.get(page).also.push(slug(name));
            return;
        }
        const star = { name, page, slug: slug(name), also: [], cards: members[a] };
        byPage.set(page, star);
        stars.push(star);
    });
    // The homepage's list can call a page something else ("Evilswarm" for Lswarm): that name opens the star too
    require('../assets/js/archetypes-data.js').forEach(({ name, filepath }) => {
        const star = byPage.get(path.basename(filepath || ''));
        if (star && !stars.some(s => s.slug === slug(name) || s.also.includes(slug(name)))) star.also.push(slug(name));
    });
    // A card without an archetype counts for the test deck that plays it, when it names that deck's cards or is
    // named by them (Funny Dark Rabbit in Toon)
    stars.forEach(star => {
        const deck = index.decks.indexOf(star.name);
        if (deck < 0) return;
        const own = new Set(star.cards);
        star.cards = star.cards.concat(cards.filter(c => !c.archetypes.length && c.decks.includes(deck)
            && linksOf(c).some(l => l.named && l.of < 60 && own.has(l.from === c ? l.to : l.from))));
    });
    return stars;
}

// ---------- The map ----------

/** Places the stars: linked archetypes pull together, all push apart, in a flat disc like a galaxy. */
function layOut(count, arcs) {
    let seed = 7;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const at = Array.from({ length: count }, (_, i) => {
        const turn = i * 2.39996, r = 30 * Math.sqrt(i / count) + 4;
        return [Math.cos(turn) * r, (random() - .5) * 16, Math.sin(turn) * r];
    });
    const degree = new Array(count).fill(0);
    arcs.forEach(e => { degree[e.a]++; degree[e.b]++; });
    const ROUNDS = 500;
    for (let round = 0; round < ROUNDS; round++) {
        const heat = 3 * (.9 * (1 - round / ROUNDS) + .03);
        const force = at.map(() => [0, 0, 0]);
        const pull = (i, j, d, f) => { for (let k = 0; k < 3; k++) { force[i][k] += d[k] * f; force[j][k] -= d[k] * f; } };
        for (let i = 0; i < count; i++) {
            for (let j = i + 1; j < count; j++) {
                const d = [at[i][0] - at[j][0], at[i][1] - at[j][1], at[i][2] - at[j][2]];
                pull(i, j, d, 16 / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] + .05));
            }
        }
        for (const e of arcs) {
            const d = [at[e.b][0] - at[e.a][0], at[e.b][1] - at[e.a][1], at[e.b][2] - at[e.a][2]];
            const length = Math.hypot(...d) || 1;
            pull(e.a, e.b, d, .22 * Math.min(1.6, .6 + e.weight * .12) * (length - 5) / length / Math.sqrt(Math.max(1, Math.min(degree[e.a], degree[e.b]))));
        }
        at.forEach((p, i) => {
            const f = [force[i][0] - p[0] * .035, force[i][1] - p[1] * .112, force[i][2] - p[2] * .035];
            const size = Math.hypot(...f) || 1;
            for (let k = 0; k < 3; k++) p[k] += f[k] * Math.min(size, heat) / size;
        });
    }
    const radius = Math.max(...at.map(p => Math.hypot(...p)));
    return at.map(p => p.map(v => Math.round(v / radius * 1000)));
}

// ---------- Files ----------

const FOLDERS = ['.', 'archetypes', 'cards'];
const changed = [];
const kept = new Set();
function write(name, text) {
    kept.add(name);
    const file = path.join(OUT_DIR, name);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
    changed.push(name);
    if (!CHECK_ONLY) fs.writeFileSync(file, text);
}
/** One row per line, so a new link is a new line in git. */
const lines = rows => `[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]`;

function main() {
    const { index, cards } = readCards();
    const { read } = reader(cards, readSets());
    const out = new Map(), into = new Map();
    let total = 0;
    for (const from of cards) {
        for (const l of read(from)) {
            const link = { from, ...l };
            push(out, from, link);
            push(into, l.to, link);
            total++;
        }
    }
    const outOf = c => out.get(c) || [], intoOf = c => into.get(c) || [];
    if (total < 50000) throw new Error(`only ${total} links found: the card texts or cards.cdb are incomplete`);

    const stars = readStars(index, cards, c => [...outOf(c), ...intoOf(c)]);
    const homes = new Map();
    stars.forEach((star, i) => star.cards.forEach(c => push(homes, c, i)));
    const homesOf = c => homes.get(c) || [];

    // Between archetypes: from a card of one to a card of the other, for searches that name what they want or have
    // a short list, by cards that don't belong to half the game
    const pairs = new Map();
    for (const [from, list] of out) {
        const fromStars = homesOf(from);
        if (!fromStars.length || fromStars.length > 3) continue;
        const reached = new Map();
        list.forEach(l => homesOf(l.to).forEach(s => push(reached, l.say, s)));
        for (const l of list) {
            const toStars = homesOf(l.to);
            if ((!l.named && l.of > 40) || !toStars.length || toStars.length > 3 || fromStars.some(s => toStars.includes(s))) continue;
            if (new Set(reached.get(l.say)).size > WIDE) continue;
            for (const a of fromStars) {
                for (const b of toStars) {
                    const key = `${a}>${b}`;
                    if (!pairs.has(key)) pairs.set(key, { a, b, weight: 0, via: new Map() });
                    const pair = pairs.get(key);
                    pair.weight += l.named ? 1 : .25;
                    if (!pair.via.has(from)) pair.via.set(from, new Set());
                    pair.via.get(from).add(l.to);
                }
            }
        }
    }
    const arcs = [...pairs.values()];
    const places = layOut(stars.length, arcs);

    if (!CHECK_ONLY) FOLDERS.forEach(folder => fs.mkdirSync(path.join(OUT_DIR, folder), { recursive: true }));

    // One archetype's constellation
    const line = c => (c.kind >= 7 ? `${c.property} ${index.kinds[c.kind]}`
        : [c.attribute, c.kind === 6 ? `Link-${c.level}` : c.level >= 0 ? `${c.kind === 5 ? 'Rank' : 'Level'} ${c.level}` : '', c.type].filter(Boolean).join(' ')).trim();
    const mainStar = c => { const h = homesOf(c); return h.length && h.length < 4 ? stars[h[0]].name : ''; };
    const shownIn = new Map(); // card -> the archetype whose constellation has it
    stars.forEach((star, i) => {
        const own = new Set(star.cards);
        const inside = star.cards.flatMap(c => outOf(c).filter(l => own.has(l.to)));
        const degree = new Map();
        inside.forEach(l => [l.from, l.to].forEach(c => degree.set(c, (degree.get(c) || 0) + 1)));
        const worth = c => (degree.has(c) ? 1000 : 0) + c.tops * 3 + c.decks.length * 5 + (degree.get(c) || 0);
        const shown = star.cards.slice().sort((a, b) => worth(b) - worth(a) || a.id - b.id).slice(0, MAX_OWN);
        const isShown = new Set(shown);
        shown.forEach(c => { if (!shownIn.has(c)) shownIn.set(c, star.slug); });

        // From elsewhere: the most played and most precise first, no Forbidden cards
        const finders = new Map(), found = new Map();
        shown.forEach(c => intoOf(c).forEach(l => { if (!own.has(l.from) && !l.from.forbidden) push(finders, l.from, l); }));
        const finderWorth = ([c, ls]) => c.tops * 3 + Math.min(40, c.decks.length) + (ls[0].named ? 40 : 0) + 6 * ls.length - ls[0].of / 20;
        const topFinders = [...finders].sort((a, b) => finderWorth(b) - finderWorth(a) || a[0].id - b[0].id).slice(0, MAX_FINDERS);
        const isFinder = new Set(topFinders.map(f => f[0]));
        shown.forEach(c => outOf(c).forEach(l => { if (!own.has(l.to) && !l.to.forbidden && !isFinder.has(l.to)) push(found, l.to, l); }));
        const foundWorth = ([c, ls]) => c.tops * 4 + c.decks.length * .5 + (ls[0].named ? 30 : 0) - ls[0].of / 20;
        const topFound = [...found].filter(f => foundWorth(f) > 4).sort((a, b) => foundWorth(b) - foundWorth(a) || a[0].id - b[0].id).slice(0, MAX_FOUND);

        const list = [...shown, ...isFinder, ...topFound.map(f => f[0])];
        const number = new Map(list.map((c, n) => [c, n]));
        const says = [];
        const say = text => { const s = text[0].toUpperCase() + text.slice(1); if (!says.includes(s)) says.push(s); return says.indexOf(s); };
        const links = [...inside.filter(l => isShown.has(l.from) && isShown.has(l.to)), ...topFinders.flatMap(f => f[1]), ...topFound.flatMap(f => f[1])]
            .map(l => [number.get(l.from), number.get(l.to), KINDS.indexOf(l.kind), say(l.say)]);

        // Linked archetypes, with the card that links them
        const near = arcs.filter(e => e.a === i || e.b === i).sort((x, y) => y.weight - x.weight).map(e => {
            const [card, targets] = [...e.via].sort((x, y) => y[0].tops - x[0].tops || y[1].size - x[1].size || x[0].id - y[0].id)[0];
            return [stars[e.a === i ? e.b : e.a].name, e.a === i ? 1 : 0, card.name, targets.size];
        }).filter((n, at, all) => all.findIndex(o => o[0] === n[0]) === at).slice(0, MAX_NEAR);

        const count = {};
        shown.forEach(c => { if (c.attribute) count[c.attribute] = (count[c.attribute] || 0) + 1; });
        star.attribute = (Object.entries(count).sort((x, y) => y[1] - x[1])[0] || ['LIGHT'])[0];
        star.linked = degree.size;

        write(`archetypes/${star.slug}.json`, `{\n"own": ${shown.length},\n"finders": ${isFinder.size},\n"cards": ${lines(list.map(c => [c.id, c.name, c.kind, line(c), c.tops, own.has(c) ? '' : mainStar(c), c.forbidden ? 1 : 0]))},\n"says": ${lines(says)},\n"links": ${lines(links)},\n"near": ${lines(near)}\n}\n`);
    });
    write('map.json', `{\n"stars": ${lines(stars.map((s, i) => [s.name, s.slug, s.page, s.attribute, s.cards.length, s.linked, ...places[i]]))},\n"also": ${JSON.stringify(Object.fromEntries(stars.flatMap((s, i) => s.also.map(name => [name, i]))))},\n"arcs": ${lines(arcs.map(e => [e.a, e.b, Math.round(e.weight * 4) / 4]))}\n}\n`);

    // Per card, for the All cards page
    const files = Array.from({ length: CARD_FILES }, () => []);
    const played = (a, b) => b.tops - a.tops || b.decks.length - a.decks.length || a.id - b.id;
    for (const c of cards) {
        const searches = new Map();
        outOf(c).forEach(l => push(searches, `${l.kind}|${l.say}`, l));
        const finds = [...searches.values()].map(ls => [KINDS.indexOf(ls[0].kind), ls[0].say[0].toUpperCase() + ls[0].say.slice(1), ls.length,
            ls.map(l => l.to).sort(played).slice(0, LISTED).map(t => t.id)]);
        const by = new Map();
        intoOf(c).forEach(l => { const o = by.get(l.from); if (!o || (l.named && !o.named)) by.set(l.from, l); });
        const finders = [...by].sort((a, b) => (b[1].named ? 1 : 0) - (a[1].named ? 1 : 0) || played(a[0], b[0]));
        if (!finds.length && !finders.length) continue;
        files[c.id % CARD_FILES].push(`"${c.id}": ${JSON.stringify([finds, finders.length, finders.slice(0, FINDERS_LISTED).map(f => f[0].id), shownIn.get(c) || ''])}`);
    }
    files.forEach((rows, n) => write(`cards/${n}.json`, `{\n${rows.join(',\n')}\n}\n`));

    // Archetypes that no longer have a page
    const old = FOLDERS.filter(folder => fs.existsSync(path.join(OUT_DIR, folder)))
        .flatMap(folder => fs.readdirSync(path.join(OUT_DIR, folder)).map(f => path.posix.join(folder, f)))
        .filter(f => f.endsWith('.json') && !kept.has(f));
    old.forEach(f => { changed.push(`${f} (removed)`); if (!CHECK_ONLY) fs.unlinkSync(path.join(OUT_DIR, f)); });

    console.log(`${total} links from ${out.size} cards; ${stars.length} archetypes, ${arcs.length} links between them, ${stars.length - new Set(arcs.flatMap(e => [e.a, e.b])).size} without any.`);
    console.log(changed.length ? `${CHECK_ONLY ? 'Would change' : 'Changed'}: ${changed.length > 12 ? `${changed.length} files` : changed.join(', ')}` : 'Nothing changed.');
}

main();
