// scripts/build-search-paths.js
// The lines of the big Search map in six steps, for assets/js/search-map-paths.js, and the paths of every archetype
// with their cards, for assets/js/search-map-inside.js. Run it after scripts/build-search-links.js: it reads that map, and the
// routes that scripts/probe-search-routes.mjs played in the duel engine. The weekly data workflow runs it.
//
//   node scripts/build-search-paths.js            write the files
//   node scripts/build-search-paths.js --check    only say whether they would change
//
// The map's own lines only count searches that name what they find or find 40 cards or fewer. Every step adds more, up to
// the last one:
//   0  strict searchers: the lines of map.json
//   1  broad searchers: any other search that gets a card of the other archetype
//   2  one bridge: a route over one card in between
//   3  two bridges: over two
//   4  three bridges: over three, the last of them an Extra Deck monster
//   5  needs setup: a route that one card can't start alone
// A line's step is that of its best route: one that needs nothing else, or else as little as possible, then the shortest, then
// the most played. Routes that end in the GY or banishment add no lines.
//
// A card in between can be an Extra Deck monster that the cards before it make: "Ryko, Lightsworn Hunter makes
// Yummy★Snatchy, which gets Yummyusment☆Mignon", or send to the GY: "Nadir Servant sends El Shaddoll Apkallone, which gets
// Shaddoll Fusion". Only when it's of one of the two archetypes: there are monsters that any
// deck makes and that get nearly anything, and with those every archetype would be linked to every other.
//
// It writes assets/data/search-links/paths/steps.json, in a folder of its own because build-search-links.js removes what it
// didn't write itself:
//   stars    the slugs in map.json's order, so the page can tell when the two files aren't of the same map
//   cards    [passcode, name, kind], the ones below by their place in here
//   lines    [from star, to star, step]; without those of the very wide searches, which would add 10,000 of them
//   bridges  the cards that stand between the most archetypes: [card, [place in lines, ...]]
//   wide     instead of those lines: [star, step, what the search looks for, to how many archetypes it leads], the widest first
//
// And paths/archetypes/<slug>.json, for when that archetype is opened:
//   cards    [passcode, name, kind], the ones below by their place in here
//   needs    what a route needs besides its first card, with "{0}" for its first card; the first one is '': nothing. "A way to
//            send it to the GY" names a card of the first one's archetype that does so, when there is one
//   wide     what the very wide searches look for: "Field Spell". A number is a place in cards instead: that of Polymerization
//            or Fusion Deployment, for the paths that go over it
//   out, in  the paths from it to other archetypes, and those from others to it. A path is [other star, step, the cards in
//            between, its own cards, route, more, wide, at], first those of the first step, and then those to the archetypes with
//            the most lines.
//            The cards in between are few on purpose: the ones that lead to the most archetypes together, the nearest to this
//            archetype first. Its own cards are those that start (or end) a path over them, that of the route first. A route is
//            [place in needs, or -1 for a strict search that has no route; where its cards went, a letter each; the cards that
//            have to be in the Deck too, or 0; card, card, ...], and "more" is how many others are as good.
//            "wide", a place in that list, is there when it ends with a very wide search, and at least MANY paths of its step
//            do, or do with another search of the same card: the page has one entry for all of those. A path that can end with
//            a narrower search isn't among them. "at" is there for one in "out" that goes on from a card of such an entry, with
//            the searches of that card: its place in the route, 1 for the second card.
//            At least MANY paths of a step that go over Polymerization or Fusion Deployment have an entry too, when they aren't in
//            one already. That's only for an opened archetype: their lines are on the big map.
//
// And paths/wide/<slug>.json for an archetype with such entries in "out", for when one is opened: every card that the search
// gets, also the ones of no archetype:
//   finds    [step, what it looks for as in "wide", [way, ...]]. A way is [need, where its cards went, the cards that have to be
//            in the Deck too, or 0; the passcodes before the last card, those of every last card it was played with]
'use strict';

const fs = require('fs');
const path = require('path');
const { readCards, readLinks, readJson, eachRoute, readVerdict, readLacks, needsAfter, SENT, push, DATA_DIR } = require('./lib/search-data');
const { weightOf, senderFinder, shiftSay, suchAs } = require('./lib/search-needs');
const { wideFinder, HUBS } = require('./lib/search-wide');

const CHECK_ONLY = process.argv.includes('--check');
const LINKS_DIR = path.join(DATA_DIR, 'search-links'), OUT_DIR = path.join(LINKS_DIR, 'paths');
const STEPS = 6, SETUP = 5;
const BRIDGES = 24;         // cards listed
const MOST_HOMES = 3;       // a card in more archetypes than this links none of them, as in build-search-links.js
const isExtra = card => card.kind >= 3 && card.kind <= 6, FUSION = 3;
const MOST_STEPS = 4;       // of a route over an Extra Deck monster; others have 3 at most, as in probe-search-routes.mjs
const AWAY = 'gb';          // in the GY or banished
const MANY = 5;             // a very wide search that leads to this many archetypes is one entry, and so is a card of HUBS

/**
 * Every line, [{ a, b, strict, step, best, all, over }]: its best route, per length the ones that need nothing else, or as
 * "setup" those that do, and per length the cards in between. The routes that end with a very wide search are put in
 * wideEnds too, whatever archetype the last card is of: keyOf(the route before that card) -> [{ to, landed, besides, materials }].
 */
function findLines(map, cards, { routes, needs, lacks }, homesOf, wideOf, wideEnds) {
    const byId = new Map(cards.map(c => [c.id, c]));

    const lines = new Map();
    const newLine = (a, b, strict) => ({ a, b, strict, best: null, all: new Map(), over: new Map() });
    map.arcs.forEach(([a, b]) => lines.set(`${a} ${b}`, newLine(a, b, true)));
    let total = 0;
    const better = (route, than) => !than || (route.rank.map((v, i) => v - than.rank[i]).find(Boolean) || 0) < 0;
    /** Puts a route on the lines between the archetypes at its ends; fits(a, b) says whether it's one for those two. */
    const add = ({ way, need, landed, besides, materials = [] }, fits = () => true) => {
        const first = way[0], last = way.at(-1), from = homesOf(first), to = homesOf(last);
        if (from.length && !AWAY.includes(landed.at(-1)) && wideOf(way.at(-2), last)) push(wideEnds, keyOf(way, need), { to: last, landed, besides, materials });
        if (!from.length || !to.length || from.length > MOST_HOMES || to.length > MOST_HOMES) return;
        const between = way.slice(1, -1), length = way.length - 1, away = AWAY.includes(landed.at(-1));
        const played = 2 * between.reduce((sum, c) => sum + c.tops, 0) / Math.max(1, between.length) + first.tops + last.tops;
        const route = { need, landed, besides, materials, way, length, rank: [weightOf(needs[need]), length, besides.length ? 1 : 0, -played] };
        for (const a of from) {
            for (const b of to) {
                const key = `${a} ${b}`;
                let line = lines.get(key);
                // A card of both archetypes that finds another one of them isn't a link between the two
                if (a === b || (!(line && line.strict) && (away || from.includes(b) || to.includes(a))) || !fits(a, b)) continue;
                if (!line) lines.set(key, line = newLine(a, b, false));
                if (better(route, line.best)) line.best = route;
                push(line.all, need ? 'setup' : length, route);
                if (!need) between.forEach(c => push(line.over, length, c));
            }
        }
    };

    const makes = [], finds = new Map(), helped = new Map(); // what makes an Extra Deck monster, what those get, and per route its partners
    eachRoute(routes, (ids, verdict) => {
        if (!verdict) return;
        const way = ids.map(id => byId.get(id)), { need, landed, partners } = readVerdict(verdict), besides = partners.map(id => byId.get(id));
        if ([...way, ...besides].some(c => !c || c.forbidden)) return;
        const route = { ids, way, need, landed, besides }, fromExtra = isExtra(way[0]);
        if (besides.length) helped.set(ids.join(' '), besides);
        if (isExtra(way.at(-1))) {
            if (!fromExtra && ids.length <= MOST_STEPS && homesOf(way.at(-1)).length) makes.push(route);
        } else if (fromExtra) {
            if (ids.length === 2 && !AWAY.includes(landed)) push(finds, way[0], route);
        } else {
            total++;
            add(route);
        }
    });
    // Over an Extra Deck monster the two halves were played, and what it doesn't get after some of them; the page's join()
    // in assets/js/search-map-routes.js puts them together in the same way
    const after = needsAfter(needs), sent = needs.indexOf(SENT), lacking = readLacks(lacks), placeOf = new Map(needs.map((say, i) => [say, i]));
    /** What's left of a need for the monster, which is the card in that place of the longer route: "{0}" was its own. */
    const needAt = (need, at) => {
        const say = shiftSay(needs[need], at);
        if (!placeOf.has(say)) placeOf.set(say, needs.push(say) - 1);
        return placeOf.get(say);
    };
    makes.forEach(({ ids, way, need, landed, besides }) => {
        const monster = way.at(-1), its = homesOf(monster), lack = lacking.get(ids.join(' ')) || [], before = helped.get(ids.slice(0, -1).join(' ')) || [];
        const materials = monster.kind === FUSION && landed.at(-1) === 'f' ? besides.filter(c => !before.includes(c)) : []; // from the Deck
        (finds.get(monster) || []).forEach(next => {
            // In the GY it gets what it needed a way to get there for, and nothing else
            const goal = next.way[1], left = landed.at(-1) !== 'g' ? after[next.need] : next.need === sent ? 0 : -1;
            if (left < 0 || (left && need) || way.includes(goal) || lack.includes(goal.id)) return;
            add({ way: [...way, goal], need: left ? needAt(left, way.length - 1) : need, landed: landed + next.landed, besides: [...new Set([...besides, ...next.besides])], materials }, (a, b) => its.includes(a) || its.includes(b));
        });
    });
    if (total < 20000) throw new Error(`only ${total} routes: scripts/data/search-routes.json is incomplete`);
    return [...lines.values()].map(line => ({ ...line, step: line.strict ? 0 : line.best.need ? SETUP : line.best.length }))
        .sort((x, y) => x.step - y.step || x.a - y.a || x.b - y.b);
}

const keyOf = (way, need) => `${way.slice(0, -1).map(c => c.id).join(' ')}|${need}`;

/** As few keys as cover everything that's wanted, the one that covers the most first: [[key, what it's for], ...]. */
function fewest(wanted, covers, had, worth) {
    const left = new Set(wanted), found = [];
    while (left.size) {
        const gain = key => [...covers.get(key)].filter(w => left.has(w)).length;
        const [best] = [...covers.keys()].map(key => ({ key, n: gain(key) })).filter(x => x.n)
            .sort((x, y) => (had.has(y.key) ? 1 : 0) - (had.has(x.key) ? 1 : 0) || y.n - x.n || worth(y.key) - worth(x.key));
        const mine = [...covers.get(best.key)].filter(w => left.has(w));
        mine.forEach(w => left.delete(w));
        found.push([best.key, mine]);
    }
    return found;
}
const cover = pairs => pairs.reduce((map, [key, value]) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(value); return map; }, new Map());

/**
 * The paths of one archetype in one direction, [{ star, step, via, owns, route, more, wide, at, over }]; side: 0 those from it,
 * 1 those to it. The last argument is what wideFinder() returned.
 */
function pathsOf(star, side, lines, file, map, byId, degree, { wideOf, levelOf }) {
    const order = way => (side ? [...way].reverse() : way); // from this archetype on
    const between = r => order(r.way).slice(1, -1), mine = r => order(r.way)[0], tops = c => c.tops;
    const strict = new Map(file.near.filter(([, finds]) => finds === (side ? 0 : 1)).map(([name, , rows]) => [name, rows]));
    const all = lines.map(l => ({ l, other: side ? l.a : l.b, step: l.step })).map(p => {
        let routes = p.l.all.get(p.step === SETUP ? 'setup' : p.step || 1) || [];
        // One that needs more than another has no business here, nor a longer one, nor one that ends with a wider search
        [r => r.rank[0], r => r.length, r => levelOf(...r.way.slice(-2))].forEach(of => { const least = Math.min(...routes.map(of)); routes = routes.filter(r => of(r) === least); });
        routes = routes.sort((x, y) => x.rank.map((v, i) => v - y.rank[i]).find(Boolean) || 0);
        return { ...p, routes, via: [] };
    });
    // The cards in between: per step the fewest, and rather one that's there already. Over more than one: first the few that
    // are next to the other archetypes, then those that get them
    const had = new Set();
    const choose = (paths, at, after) => {
        const its = p => p.routes.map(between).filter(cards => after.every((c, i) => cards[at + 1 + i] === c)).map(cards => cards[at]);
        fewest(paths, cover(paths.flatMap(p => its(p).map(card => [card, p]))), at ? new Set() : had, tops).forEach(([card, ps]) => {
            const via = [card, ...after];
            if (at) {
                choose(ps, at - 1, via);
                return;
            }
            had.add(card);
            ps.forEach(p => { p.via = via; });
        });
    };
    for (let step = 2; step <= SETUP; step++) {
        const here = all.filter(p => p.step === step);
        for (let n = 1; n < MOST_STEPS; n++) choose(here.filter(p => p.routes[0].length === n + 1), n - 1, []);
    }
    const paths = all.map(({ other, step, routes, via }) => {
        if (via.length) routes = routes.filter(r => between(r).every((c, i) => c === via[i]));
        let [route] = routes, owns = [...new Set(routes.map(mine))];
        if (!step) { // the search of the card's text, also when the engine found no way to play it
            const every = strict.get(map.stars[other][0]).flatMap(([from, found]) => found.map(to => [from, to].map(n => byId.get(file.cards[n][0]))));
            const legal = every.filter(pair => !pair.some(c => c.forbidden)), pairs = legal.length ? legal : every;
            route = routes.find(r => pairs.some(([from, to]) => from === r.way[0] && to === r.way[1]));
            owns = [...new Set(pairs.map(pair => pair[side]))];
            if (!route) route = { need: -1, way: pairs[0] };
        }
        const first = mine(route);
        return { star: other, step, via, owns: [first, ...owns.filter(c => c !== first)], route, more: Math.max(0, routes.length - 1), wide: step ? wideOf(...route.way.slice(-2)) : '' };
    });
    const together = new Map();
    paths.filter(p => p.wide).forEach(p => push(together, `${p.step} ${p.wide}`, p));
    // Ryu-Ge War Zone finds any Dinosaur, any Sea Serpent and any Wyrm: when one of those has an entry, the others get one too
    const finderOf = p => `${p.step} ${p.route.way.at(-2).id}`, known = new Set([...together.values()].filter(ps => ps.length >= MANY).flat().map(finderOf));
    together.forEach(ps => { if (ps.length < MANY && !ps.some(p => known.has(finderOf(p)))) ps.forEach(p => { p.wide = ''; }); });
    // Butlerusk finds any Field Spell, and Union Hangar is one: what that one finds belongs to the entry of the Field Spells too
    const entries = new Set(paths.filter(p => p.wide).map(p => `${p.step} ${p.wide}`));
    if (!side) paths.filter(p => p.step && !p.wide).forEach(p => {
        const { way } = p.route, at = way.findIndex((c, i) => i && i < way.length - 1 && entries.has(`${p.step} ${wideOf(way[i - 1], c)}`));
        if (at > 0) Object.assign(p, { wide: wideOf(way[at - 1], way[at]), at });
    });
    // Polymerization makes any Fusion Monster, and each of those finds cards of another archetype. The last one of HUBS counts
    const hubs = new Map();
    paths.filter(p => p.step && !p.wide).forEach(p => {
        const hub = p.route.way.slice(0, -1).reverse().find(c => HUBS.includes(c.id));
        if (hub) push(hubs, `${p.step} ${hub.id}`, { p, hub });
    });
    hubs.forEach(its => { if (its.length >= MANY) its.forEach(({ p, hub }) => { p.over = hub; }); });
    return paths.sort((x, y) => x.step - y.step || degree[y.star] - degree[x.star] || x.star - y.star);
}

/**
 * What the very wide searches of one archetype's paths get, [{ step, wide, ways: [{ route, to: cards }] }]: a card once, by the
 * route that most of the paths take. route is one of those with that need, landing and cards besides.
 */
function wideFinds(paths, wideOf, wideEnds) {
    const entries = new Map();
    paths.filter(p => p.wide && !p.at).forEach(p => push(entries, `${p.step} ${p.wide}`, p));
    return [...entries.values()].map(ps => {
        const [{ step, wide }] = ps, starts = new Map(), had = new Set(), ways = new Map();
        ps.forEach(p => push(starts, keyOf(p.route.way, p.route.need), p.route));
        [...starts].sort((x, y) => y[1].length - x[1].length).forEach(([key, [{ way, need }]]) => (wideEnds.get(key) || []).forEach(({ to, landed, besides, materials }) => {
            if (had.has(to) || way.slice(0, -1).includes(to) || wideOf(way.at(-2), to) !== wide) return;
            had.add(to);
            const route = { way: [...way.slice(0, -1), to], need, landed, besides, materials }, kind = `${key}|${landed}|${besideSay(route)}`;
            if (!ways.has(kind)) ways.set(kind, { route, to: [] });
            ways.get(kind).to.push(to);
        }));
        return { step, wide, ways: [...ways.values()].sort((x, y) => y.to.length - x.to.length) };
    });
}

/** What else has to be in the Deck. Fusion Materials are only an example: others will do. */
function besideSay({ way, besides, materials }) {
    const names = cards => cards.map(c => c.name).join(' and '), others = names(besides.filter(c => !materials.includes(c)));
    if (!materials.length) return others;
    return `${others ? `${others}, and ` : ''}Fusion Materials for ${way.find(c => isExtra(c)).name}, such as ${names(materials)},`;
}

/** A function that gives the archetypes on the map that a card is in. */
function homesFinder(map) {
    const homes = new Map();
    map.stars.forEach(([, slug], i) => {
        const file = readJson(path.join(LINKS_DIR, 'archetypes', `${slug}.json`));
        file.cards.slice(0, file.own).forEach(([id]) => push(homes, id, i));
    });
    return card => homes.get(card.id) || [];
}

function main() {
    const { cards } = readCards(), map = readJson(path.join(LINKS_DIR, 'map.json'));
    const played = readJson(path.join(__dirname, 'data', 'search-routes.json')), { needs } = played;
    if (needs[0] !== '') throw new Error('the first need in search-routes.json is not "nothing"');
    const homesOf = homesFinder(map), wideSearches = wideFinder(readLinks(cards, readJson(path.join(__dirname, 'data', 'search-links-engine.json'))), homesOf);
    const { wideOf } = wideSearches, wideEnds = new Map(), lines = findLines(map, cards, played, homesOf, wideOf, wideEnds), senderOf = senderFinder(played.senders, new Map(cards.map(c => [c.id, c])));

    /** The cards and needs of one file, which the rest of it calls by their places. */
    const lists = () => ({ cardAt: new Map(), needAt: new Map([['', 0]]) });
    const place = (list, value) => { if (!list.has(value)) list.set(value, list.size); return list.get(value); };
    const row = ({ cardAt, needAt }, r) => (r.need < 0 ? [-1, '', 0] : [place(needAt, suchAs(needs[r.need], senderOf(needs[r.need], r.way, r.landed))), r.landed, besideSay(r) || 0]).concat(r.way.map(c => place(cardAt, c)));
    const byId = new Map(cards.map(c => [c.id, c])), degree = new Array(map.stars.length).fill(0), linesOf = [new Map(), new Map()];
    lines.forEach(l => {
        [l.a, l.b].forEach((star, side) => { push(linesOf[side], star, l); if (l.step < SETUP) degree[star]++; });
    });
    const near = map.stars.map(([, slug]) => readJson(path.join(LINKS_DIR, 'archetypes', `${slug}.json`)));
    const pathsAt = near.map((file, star) => [0, 1].map(side => pathsOf(star, side, linesOf[side].get(star) || [], file, map, byId, degree, wideSearches)));

    // The big map has no line for what a very wide search leads to, only the name of the search
    const wides = new Map();
    pathsAt.forEach(([out], star) => out.filter(p => p.wide).forEach(p => push(wides, `${star} ${p.step} ${p.wide}`, p.star)));
    const wideRows = [...wides].map(([key, to]) => { const [star, step, ...wide] = key.split(' '); return [Number(star), Number(step), wide.join(' '), to.length]; }).sort((x, y) => x[0] - y[0] || y[3] - x[3]);
    const undrawn = new Set([...wides].flatMap(([key, to]) => to.map(star => `${key.split(' ')[0]} ${star}`))), drawn = lines.filter(l => !undrawn.has(`${l.a} ${l.b}`));

    const big = lists();
    const rows = drawn.map(l => [l.a, l.b, l.step]);
    // The cards in between, of routes as short as the line's step: a line that's already there has no bridge
    const carried = new Map();
    drawn.forEach((l, i) => { if (l.step >= 2 && l.step < SETUP) new Set(l.over.get(l.step)).forEach(c => push(carried, c, i)); });
    const bridges = [...carried].sort((x, y) => y[1].length - x[1].length || x[0].id - y[0].id).slice(0, BRIDGES).map(([c, at]) => [place(big.cardAt, c), at]);

    const list = items => `[\n${items.map(item => JSON.stringify(item)).join(',\n')}\n]`;
    const cardRows = ({ cardAt }) => list([...cardAt.keys()].map(c => [c.id, c.name, c.kind]));
    const files = new Map([['steps.json', `{\n"stars": ${JSON.stringify(map.stars.map(s => s[1]))},\n"cards": ${cardRows(big)},\n"lines": ${list(rows)},\n"bridges": ${list(bridges)},\n"wide": ${list(wideRows)}\n}\n`]]);

    // Every archetype's own paths
    map.stars.forEach(([, slug], star) => {
        const names = lists(), wide = new Map(), at = c => place(names.cardAt, c), found = pathsAt[star];
        const entryOf = p => (p.wide ? [place(wide, p.wide)] : p.over ? [place(wide, at(p.over))] : []);
        const [out, into] = found.map(paths => list(paths.map(p => [p.star, p.step, p.via.map(at), p.owns.map(at), row(names, p.route), p.more, ...entryOf(p), ...(p.at ? [p.at] : [])])));
        if (found[0].some(p => p.wide)) {
            const finds = wideFinds(found[0], wideOf, wideEnds).map(e => [e.step, e.wide, e.ways.map(({ route: r, to }) =>
                [suchAs(needs[r.need], senderOf(needs[r.need], r.way, r.landed)), r.landed, besideSay(r) || 0, r.way.slice(0, -1).map(c => c.id), to.map(c => c.id)])]);
            files.set(`wide/${slug}.json`, `{\n"finds": ${list(finds)}\n}\n`);
        }
        files.set(`archetypes/${slug}.json`, `{\n"cards": ${cardRows(names)},\n"needs": ${JSON.stringify([...names.needAt.keys()])},\n"wide": ${JSON.stringify([...wide.keys()])},\n"out": ${out},\n"in": ${into}\n}\n`);
    });

    const gone = ['archetypes', 'wide'].filter(folder => fs.existsSync(path.join(OUT_DIR, folder)))
        .flatMap(folder => fs.readdirSync(path.join(OUT_DIR, folder)).map(f => `${folder}/${f}`)).filter(f => !files.has(f));
    const changed = [...files].filter(([file, text]) => { const to = path.join(OUT_DIR, file); return !fs.existsSync(to) || fs.readFileSync(to, 'utf8') !== text; });
    if (!CHECK_ONLY) {
        ['archetypes', 'wide'].forEach(folder => fs.mkdirSync(path.join(OUT_DIR, folder), { recursive: true }));
        changed.forEach(([file, text]) => fs.writeFileSync(path.join(OUT_DIR, file), text));
        gone.forEach(file => fs.unlinkSync(path.join(OUT_DIR, file)));
    }
    const upTo = Array.from({ length: STEPS }, (_, s) => drawn.filter(l => l.step <= s));
    console.log(`${lines.length} lines, ${lines.length - drawn.length} of them by the ${wideRows.length} very wide searches, which the big map only names. Its lines per step: ${upTo.map(ls => `${ls.length} (${map.stars.length - new Set(ls.flatMap(l => [l.a, l.b])).size} archetypes without any)`).join(', ')}.`);
    const size = [...files.values()].reduce((sum, text) => sum + text.length, 0);
    console.log(!changed.length && !gone.length ? 'Nothing changed.' : `${CHECK_ONLY ? 'Would change' : 'Changed'}: ${changed.length} of ${files.size} files in paths/${gone.length ? `, ${gone.length} removed` : ''}; ${Math.round(size / 1024)} KB together.`);
}

main();
