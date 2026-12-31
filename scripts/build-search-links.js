// scripts/build-search-links.js
// The data behind the Search map (pages/Search-Map.html) and the "What it finds" and "What finds it" lists on the
// All cards page: which cards can get which other cards out of the Deck.
//
//   node scripts/build-search-links.js           read everything and rebuild
//   node scripts/build-search-links.js --check   the same, but only report what would change
//
// Runs every week after scripts/build-all-cards.js, scripts/probe-search-links.mjs, scripts/probe-search-routes.mjs and
// scripts/probe-search-climbs.mjs, from files only (no database):
// 1. Reads each card's searches from its text (scripts/lib/search-links.js explains what counts as a link).
//    Archetype membership comes from the duel engine's data: cards.cdb and archetype_setcode_constants.lua.
// 2. Applies the duel engine's verdicts (scripts/data/search-links-engine.json, renewed every week by
//    probe-search-links.mjs, which runs the cards' own scripts): links the engine refuses are left out, links only
//    the engine knows are added, and new cards get their archetype codes from it.
// 3. Writes to assets/data/search-links/:
//      map.json                       every archetype with a deck page: its place in the map (scripts/lib/search-layout.js),
//                                     and the links between them
//      archetypes/<archetype>.json    its cards, the cards from elsewhere they're linked with, and every link; also
//                                     those that mattered earlier, and the ones that link other archetypes
//      finders/<archetype>.json       every card from elsewhere that finds its cards, grouped by what they look for: for
//                                     browsing them, so it's only fetched then
//      time.json                      how the map grew, for its time slider: when every archetype and link came, by
//                                     the month its cards were released in the TCG, and where the stars stood each year
//      find.json                      the cards on the map with their archetype, most played first, for the map's search
//      routes.json, routes/<n>.json, routes/extra.json
//                                     the routes from card to card that work in one turn, for "Find a route": the cards
//                                     that are on one, then per card its routes, in ROUTE_FILES files by passcode
//                                     (scripts/data/search-routes.json, renewed every week by probe-search-routes.mjs).
//                                     Also what a card finds without a route: in the Battle Phase, on a later turn, or
//                                     in a way that no route was found for (scripts/lib/search-later.js reads the reason)
//      climbs/<passcode>.json         the climbs that start with a card, move by move: over a few Extra Deck monsters to a card
//                                     that has no route which needs nothing else (scripts/data/search-climbs.json, renewed every
//                                     week by probe-search-climbs.mjs). routes.json says where they lead to
//      pages.json                     per deck page the address of its archetype on the map, for the links to it; also
//                                     other names an archetype goes by ("evilswarm")
//      cards/<passcode % 64>.json     per card what it finds and what finds it, for the All cards page
//
// The files carry no build date, so they only change, and get committed, when a link changes.
'use strict';

const fs = require('fs');
const path = require('path');
const { plain, KINDS, BY_NAME, OTHER } = require('./lib/search-links');
const { readCards, readSets, readLinks, readJson, eachRoute, readVerdict, readLacks, needsAfter, SENT, push, DATA_DIR } = require('./lib/search-data');
const { layOut, layOutPast } = require('./lib/search-layout');

const { toGy, weightOf, senderFinder, suchAs, ownWayOf } = require('./lib/search-needs');
const { REASONS, whyLater } = require('./lib/search-later');
const { climbWriter, readClimbs, sayLock } = require('./lib/search-climbs');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(DATA_DIR, 'search-links');
const ENGINE_FILE = path.join(ROOT, 'scripts', 'data', 'search-links-engine.json');
const ROUTES_FILE = path.join(ROOT, 'scripts', 'data', 'search-routes.json');
const CLIMBS_FILE = path.join(ROOT, 'scripts', 'data', 'search-climbs.json');
const CHECK_ONLY = process.argv.includes('--check');

const CARD_FILES = 64;      // all-cards.js has the same number (LINK_FILES)
const ROUTE_FILES = 256;    // routes.json tells the page
/** What "Find a route" offers someone who has nothing in mind yet; '' is any card. */
const EXAMPLES = [['Bonfire', 'Snake-Eyes Flamberge Dragon'], ['', 'Fallen of Albaz'], ['Aluber the Jester of Despia', 'Fallen of Albaz'], ['Diabellstar the Black Witch', '']];
const MAX_FINDERS = 7;      // cards from elsewhere that find them
const MAX_FOUND = 5;        // cards from elsewhere they find
const WIDE = 10;            // a search that reaches more archetypes than this ("Fusion" Spells) links none of them
const LISTED = 24;          // cards listed per search on the All cards page, the rest is a number
const FINDERS_LISTED = 36;
const STAR_CARDS = 3;       // an archetype with fewer cards has no star, and isn't in the routes' filter
const GROUP_CARDS = 3;      // cards named per group of finders in the archetype's own file
const MOST_WAYS = 3;        // from a card to an Extra Deck monster, or from one of those to a card
const NOTE_NAMES = 3;       // cards a note names, the rest is a number

const slug = name => plain(name).replace(/ /g, '-');

// ---------- Archetypes ----------

/** One star per archetype with a deck page and at least three cards. */
function readStars(index, cards, linksOf) {
    const members = index.archetypes.map(() => []);
    cards.forEach(c => c.archetypes.forEach(a => members[a].push(c)));
    const byPage = new Map();
    const stars = [];
    index.archetypes.forEach((name, a) => {
        const page = index.archetypePages[a];
        if (!page || members[a].length < STAR_CARDS) return;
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

/**
 * The archetypes a card counts for in the filter of "Find a route", by name: the stars it belongs to, and the ones
 * without a deck page that the duel engine has too ("HERO", "Photon"). The database also has names that no card means,
 * such as "Recolored counterpart" and second spellings.
 */
function archetypeReader(index, cards, engine, starsOf) {
    const tight = name => plain(name).replace(/ /g, ''), inGame = new Set([...readSets(engine).names.keys()].map(tight)); // DDD is "D/D/D"
    const size = index.archetypes.map(() => 0);
    cards.forEach(c => c.archetypes.forEach(a => { size[a]++; }));
    const counts = index.archetypes.map((name, a) => size[a] >= STAR_CARDS && inGame.has(tight(name)));
    return c => [...new Set([...starsOf(c).map(s => s.name), ...c.archetypes.filter(a => counts[a]).map(a => index.archetypes[a])])];
}

// ---------- The map through the years ----------

/**
 * Months are counted from the first release on, up to the last month with a new card, which is the map as it is now.
 * A card that isn't out in the TCG comes in that last month: it is on today's map.
 */
const monthOf = c => (c.tcg ? Math.floor(c.tcg / 10000) * 12 + Math.floor(c.tcg / 100) % 100 - 1 : 0);
function calendar(cards) {
    const out = cards.filter(c => c.tcg).map(monthOf);
    const first = out.reduce((a, b) => Math.min(a, b)), last = out.reduce((a, b) => Math.max(a, b)) - first;
    return { first, last, month: c => (c.tcg ? monthOf(c) - first : last) };
}

/** time.json; what's in it is explained at the top of assets/js/search-map.js. */
function through(stars, arcs, cards, decks, today, linksIn) {
    const { first, last, month } = calendar(stars.flatMap(s => s.cards));
    const inOrder = list => list.sort((a, b) => a - b);
    const born = stars.map(s => inOrder(s.cards.map(month))[STAR_CARDS - 1]);
    const arcBorn = arcs.map(e => Math.max(born[e.a], born[e.b], Math.min(...e.events.map(([m]) => m))));

    // The end of every year; the last one is today
    const ends = [];
    for (let m = 11 - first % 12; m < last; m += 12) ends.push(m);
    const moments = ends.slice().reverse().map(end => ({
        cards: stars.map((s, i) => (born[i] <= end ? s.cards.filter(c => month(c) <= end) : [])),
        arcs: arcs.filter((_, n) => arcBorn[n] <= end).map(e => ({ a: e.a, b: e.b, weight: e.events.reduce((sum, [m, weight]) => sum + (m <= end ? weight : 0), 0) }))
    }));
    const past = layOutPast(stars, today, moments, cards, decks).reverse();
    return {
        first, ends: [...ends, last], arcs: arcBorn,
        stars: stars.map((s, i) => {
            const linked = new Map(); // a card counts from its first link on
            linksIn[i].forEach(l => {
                const m = Math.max(month(l.from), month(l.to));
                [l.from, l.to].forEach(c => linked.set(c, Math.min(m, linked.has(c) ? linked.get(c) : last)));
            });
            return [born[i], inOrder(s.cards.map(month)), inOrder([...linked.values()]), past.filter(at => at[i]).flatMap(at => at[i])];
        })
    };
}

/**
 * The cards from elsewhere that an archetype's map had at any moment: { finders, found }, best first. Both lists come
 * best first, [card, its links with the archetype]; at every moment the first MAX_FINDERS and MAX_FOUND count that are
 * out by then and linked with a card that is. search-map.js picks them from these in the same way.
 */
function everShown(finders, found) {
    const since = ls => Math.min(...ls.map(l => Math.max(monthOf(l.from) || Infinity, monthOf(l.to) || Infinity)));
    const dated = list => list.map(([card, ls]) => ({ card, ls, since: since(ls) })).filter(e => e.since < Infinity);
    const a = dated(finders), b = dated(found), used = { a: new Set(), b: new Set() };
    const pick = (list, m, most, not) => {
        const first = [];
        for (const e of list) {
            if (first.length === most) break;
            if (e.since <= m && !not.has(e.card)) first.push(e);
        }
        return first;
    };
    for (const m of new Set([...a, ...b].map(e => e.since))) {
        const now = pick(a, m, MAX_FINDERS, new Set());
        now.forEach(e => used.a.add(e));
        pick(b, m, MAX_FOUND, new Set(now.map(e => e.card))).forEach(e => used.b.add(e));
    }
    return { finders: a.filter(e => used.a.has(e)), found: b.filter(e => used.b.has(e)) };
}

// ---------- Routes ----------

const FUSION = 3;           // a card's kind
const inExtra = card => card.kind >= 3 && card.kind <= 6;
/** What an Extra Deck monster is made of, as it says: its first line, or how it's Summoned by a rule of its own when it was (own). */
function materialsOf(card, own) {
    const text = card.text.replace(/^[^]*\[ ?Monster Effect ?\]\s*/, '');
    return ((own && ownWayOf(card)) || text.split('\n')[0]).replace(/\.$/, '').trim();
}
/** The part of a card's text that Summons from the Extra Deck. */
function summonOf(card) {
    const parts = card.text.replace(/^[^]*\[ ?Monster Effect ?\]\s*/, '').split(/[:;●\n]|\.(?=\s|$)/).slice(inExtra(card) ? 1 : 0).map(part => part.trim());
    const part = [/\bSummon\b.*\bfrom your Extra Deck\b/, /\b(?:Fusion|Synchro|Xyz|Link) Summon (?:1|a|an|any|that|it|using)\b/, /\bExtra Deck\b/, /\bSummon\b/].map(fits => parts.find(p => fits.test(p))).find(Boolean) || parts[0];
    return part.replace(/^(?:(?:then|also|and),? )?(?:immediately after this effect resolves, )?(?:you can )?/i, '').replace(/^\((?:Quick Effect)\)\s*/i, '');
}
/** The part of a card's text that sends something from the Extra Deck to the GY, up to what happens then. */
function burialOf(card) {
    const [part] = /\bsend(?:ing)?\b[^.;:●]*?\bExtra Deck\b[^.;:●]*?\b(?:GY|Graveyard)\b/i.exec(card.text.replace(/\s+/g, ' ')) || [''];
    return part.replace(/^sending\b/i, 'send');
}
const LANDS = { h: 'add', f: 'summon', s: 'set', g: 'gy', b: 'gy' }; // where a card went -> the kind of link that did it
/**
 * The routes that work, the best first: on their own or with as little as possible, then the shortest, then with the most
 * played cards. What needs "a way to send it to the GY" names a card of the first one's archetype that does so, and then
 * the route up to there is one as well: it ends with that card in the GY.
 * [{ cards, steps: the links they go by, need: a place in needs, beside: "Black Luster Ritual in your Deck", what has to
 * be there as well, end: where the last card went }]
 */
function readRoutes(byId, outOf) {
    if (!fs.existsSync(ROUTES_FILE)) return { needs: [], after: [], routes: [] };
    const { needs: played, routes: verdicts, lacks, senders } = readJson(ROUTES_FILE), routes = [], known = new Map(), lacking = readLacks(lacks);
    const senderOf = senderFinder(senders, byId), needs = [...played], placeOf = new Map(needs.map((say, i) => [say, i]));
    /** The place of a need in needs, with the name of the card that can do it. */
    const needAt = (need, sender) => {
        const say = suchAs(played[need], sender);
        if (!placeOf.has(say)) placeOf.set(say, needs.push(say) - 1);
        return placeOf.get(say);
    };
    const linksTo = (from, to) => {
        if (!known.has(from)) {
            const by = new Map();
            outOf(from).forEach(l => push(by, l.to, l));
            known.set(from, by);
        }
        return known.get(from).get(to) || [];
    };
    const besideSay = cards => [['Deck', c => !inExtra(c)], ['Extra Deck', inExtra]]
        .map(([where, fits]) => [where, cards.filter(fits).map(c => c.name)]).filter(([, names]) => names.length)
        .map(([where, names]) => `${names.join(' and ')} in your ${where}`).join(', and ');
    const helped = new Map(); // route -> what else has to be in the Deck
    eachRoute(verdicts, (ids, verdict) => { if (verdict.includes('+')) helped.set(ids.join(' '), readVerdict(verdict).partners); });
    /** Of a Fusion Summon with materials from the Deck, they're only an example. */
    const withSay = (ids, cards, landed, beside) => {
        const last = cards.at(-1), before = helped.get(ids.slice(0, -1).join(' ')) || [], materials = [...new Set(beside.filter(c => !before.includes(c.id)))];
        if (last.kind !== FUSION || landed.at(-1) !== 'f' || !materials.length) return besideSay(beside);
        const own = `Fusion Materials for ${last.name} in your Deck, such as ${materials.map(c => c.name).join(' and ')}`;
        return [besideSay(beside.filter(c => before.includes(c.id))), own].filter(Boolean).join(', and ');
    };
    const inGy = new Map(); // route up to a card that's sent to the GY then -> what that takes
    const add = (ids, { need, landed, partners, own }, end) => {
        const cards = ids.map(id => byId.get(id)), beside = partners.map(id => byId.get(id));
        if ([...cards, ...beside].some(c => !c || c.forbidden)) return;
        const steps = cards.slice(1).map((to, i) => {
            if (inExtra(to) && landed[i] === 'g') return { from: cards[i], to, kind: 'gy', say: burialOf(cards[i]) };
            if (inExtra(to)) return { from: cards[i], to, ...(landed[i] === 'x' ? { kind: 'material', say: materialsOf(to, own) } : { kind: 'summon', say: summonOf(cards[i]) }) };
            const links = linksTo(cards[i], to);
            return links.find(l => l.kind === LANDS[landed[i]]) || links[0];
        });
        if (!steps.every(Boolean)) return;
        const sender = senderOf(played[need], cards, landed), { at } = toGy(played[need]) || {};
        routes.push({ cards, steps, need: needAt(need, sender), beside: withSay(ids, cards, landed, beside), end: end || landed.at(-1).replace('x', 'f'), ...(!end && { lacks: lacking.get(ids.join(' ')) }) });
        if (end || !sender || !at || at !== ids.length - 2) return;
        const upTo = ids.slice(0, -1), key = upTo.join(' '), its = inGy.get(key);
        if (!its || need < its.need) inGy.set(key, { need, landed: landed.slice(0, -1), partners: helped.get(key) || [] });
    };
    eachRoute(verdicts, (ids, verdict) => { if (verdict) add(ids, readVerdict(verdict)); });
    inGy.forEach((how, key) => add(key.split(' ').map(Number), how, 'g'));
    const tops = r => r.cards.slice(1, -1).reduce((sum, c) => sum + c.tops, 0) / Math.max(1, r.cards.length - 2);
    routes.forEach(r => Object.assign(r, { tops: tops(r), ids: r.cards.map(c => c.id).join(' ') }));
    const weights = needs.map(weightOf);
    routes.sort((a, b) => weights[a.need] - weights[b.need] || a.steps.length - b.steps.length || !!a.beside - !!b.beside || b.tops - a.tops || (a.ids === b.ids ? a.need - b.need : a.ids < b.ids ? -1 : 1));
    // Many cards make the same Extra Deck monster in a lot of ways: the best ones will do
    const ways = new Map();
    const kept = routes.filter(({ cards, end }) => {
        if (!inExtra(cards[0]) && !inExtra(cards.at(-1))) return true;
        // Making it and sending it to the GY aren't the same: what it gets then isn't either
        const ends = `${cards[0].id} ${cards.at(-1).id}${end === 'g' ? ' g' : ''}`, n = ways.get(ends) || 0;
        ways.set(ends, n + 1);
        return n < MOST_WAYS;
    });
    return { needs, after: needsAfter(needs), routes: kept };
}

/**
 * What a card finds without a route to it, such as in the Battle Phase: card -> found card -> { reason: a place in
 * REASONS, end: where it lands, a letter as in the routes, quote: what the card says }. `played` has "passcode passcode" for
 * the pairs with a route. Of several searches for the same card, the one that says why it can't.
 */
function readLater(links, played) {
    const ENDS = { add: 'h', summon: 'f', set: 's', gy: 'g' }, later = new Map();
    for (const [from, list] of links) {
        if (from.forbidden) continue;
        const known = new Map(), finds = new Map();
        for (const { to, kind, say } of list) {
            if (to === from || to.forbidden || played.has(`${from.id} ${to.id}`)) continue;
            if (!known.has(`${kind} ${say}`)) known.set(`${kind} ${say}`, { ...whyLater(from, say), end: kind === 'gy' && /\bbanish/i.test(say) ? 'b' : ENDS[kind] });
            const why = known.get(`${kind} ${say}`), had = finds.get(to);
            if (!had || why.reason < had.reason) finds.set(to, why);
        }
        if (finds.size) later.set(from, finds);
    }
    return later;
}

/**
 * Says of two cards whether the first one gets you to the second without needing anything else, also over an Extra Deck monster. Of those routes
 * there are only the halves here; search-map-routes.js puts them together by the same rules, in join().
 */
function loneRoutes({ needs, after, routes }) {
    const found = new Set(), makes = new Map(), summoned = new Map(), buried = new Map(), sent = needs.indexOf(SENT), pair = (a, b) => `${a.id} ${b.id}`;
    routes.forEach(r => {
        const [first, last] = [r.cards[0], r.cards.at(-1)];
        if (!r.need) found.add(pair(first, last));
        if (inExtra(last) && !r.need && r.steps.length < 4) push(makes, first, r);
        if (inExtra(first) && r.steps.length === 1 && after[r.need] === 0) push(summoned, first, last);
        if (inExtra(first) && r.steps.length === 1 && r.need === sent) push(buried, first, last);
    });
    makes.forEach((rs, first) => rs.forEach(r => ((r.end === 'g' ? buried : summoned).get(r.cards.at(-1)) || []).forEach(goal => {
        if (!r.cards.includes(goal) && !(r.lacks || []).includes(goal.id)) found.add(pair(first, goal));
    })));
    return (from, to) => found.has(pair(from, to));
}

// ---------- Files ----------

const FOLDERS = ['.', 'archetypes', 'finders', 'cards', 'routes', 'climbs'];
const changed = [];
const kept = new Set();
function write(name, text) {
    kept.add(name);
    const file = path.join(OUT_DIR, name);
    // Git on Windows checks the files out with \r\n
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === text) return;
    changed.push(name);
    if (!CHECK_ONLY) fs.writeFileSync(file, text);
}
/** One row per line, so a new link is a new line in git. */
const lines = rows => `[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]`;

/**
 * Writes climbs/<passcode>.json for every card that climbs start with; assets/js/search-map-climbs.js describes it. Returns where they lead to,
 * [{ start, at: which one of its file, land: where the last card goes, over: the Extra Deck monsters, targets }]. onMap has the
 * names of the archetypes there.
 */
function writeClimbs(climbs, byId, deckFiles, onMap) {
    const { write: tell } = climbWriter(byId), names = new Map(), all = [];
    Object.entries(deckFiles).forEach(([name, file]) => push(names, file.replace('.json', ''), name));
    const deckName = deck => { const its = names.get(deck) || [deck]; return its.find(name => onMap.has(name)) || its[0]; };
    climbs.forEach((its, start) => {
        const places = new Map(), place = id => { if (!byId.has(id)) return -1; if (!places.has(id)) places.set(id, places.size); return places.get(id); };
        const known = ids => ids.filter(id => byId.has(id)).map(place);
        const rows = its.map(({ deck, way, tail, lock, targets }, at) => {
            const { stairs, moves, last, normal } = tell(start.id, way, tail), land = /m\*d(\w)/.exec(tail)[1];
            all.push({ start, at, land, over: stairs.slice(1).map(s => byId.get(s.card)), targets });
            return {
                deck: deckName(deck), stairs: stairs.map(s => [place(s.card), known(s.made), place(s.by), known(s.deck), known(s.gy)]),
                moves: moves.map(([id, stair, say]) => [place(id), stair, say]), last, land, normal: normal ? 1 : 0, lock: sayLock(lock)
            };
        });
        write(`climbs/${start.id}.json`, `{\n"cards": ${lines([...places.keys()].map(id => [id, byId.get(id).name]))},\n"climbs": ${lines(rows)}\n}\n`);
    });
    return all;
}

function main() {
    const { index, cards } = readCards();
    const engine = readJson(ENGINE_FILE);
    const { out, into, total, treatedAs, lookingFor } = readLinks(cards, engine);
    const outOf = c => out.get(c) || [], intoOf = c => into.get(c) || [];

    const stars = readStars(index, cards, c => [...outOf(c), ...intoOf(c)]);
    const homes = new Map();
    stars.forEach((star, i) => star.cards.forEach(c => push(homes, c, i)));
    const homesOf = c => homes.get(c) || [];

    /**
     * Whether a card stands for this archetype. One of several does when it finds, or is found by, a card that has only
     * this one in common with it: Tri-Brigade Mercourier is a "Fallen of Albaz" card too, but Tri-Brigade Kitt sends it.
     * Gem-Knight Phantom Quartz is a Phantom Knights card in name only.
     */
    const standing = new Map();
    const standsFor = (c, star) => {
        const mine = homesOf(c), key = `${c.id} ${star}`;
        if (!standing.has(key)) {
            const tied = other => other !== c && homesOf(other).includes(star) && !homesOf(other).some(s => s !== star && mine.includes(s));
            standing.set(key, mine.length === 1 || outOf(c).some(l => l.named && tied(l.to)) || intoOf(c).some(l => l.named && tied(l.from)));
        }
        return standing.get(key);
    };

    // Between archetypes: from a card of one to a card of the other, for searches that name what they want or have
    // a short list, by cards that don't belong to half the game. When the two cards have an archetype in common, each
    // has to stand for its side of the link.
    const { month: released } = calendar(stars.flatMap(s => s.cards));
    const month = (a, b) => Math.max(released(a), released(b));
    const pairs = new Map();
    for (const [from, list] of out) {
        const fromStars = homesOf(from);
        if (!fromStars.length || fromStars.length > 3) continue;
        const reached = new Map();
        list.forEach(l => homesOf(l.to).forEach(s => push(reached, l.say, s)));
        for (const l of list) {
            const toStars = homesOf(l.to);
            if ((!l.named && l.of > 40) || !toStars.length || toStars.length > 3) continue;
            if (new Set(reached.get(l.say)).size > WIDE) continue;
            const related = fromStars.some(s => toStars.includes(s));
            for (const a of fromStars) {
                if (toStars.includes(a)) continue; // a search within the archetype
                for (const b of toStars) {
                    if (related && !(standsFor(from, a) && standsFor(l.to, b))) continue;
                    const key = `${a}>${b}`;
                    if (!pairs.has(key)) pairs.set(key, { a, b, weight: 0, via: new Map(), events: [], links: [] });
                    const pair = pairs.get(key);
                    pair.weight += l.named ? 1 : .25;
                    pair.events.push([month(from, l.to), l.named ? 1 : .25]);
                    pair.links.push(l);
                    if (!pair.via.has(from)) pair.via.set(from, new Set());
                    pair.via.get(from).add(l.to);
                }
            }
        }
    }
    const arcs = [...pairs.values()];
    const today = layOut(stars, arcs, cards, index.decks), { places } = today;

    if (!CHECK_ONLY) FOLDERS.forEach(folder => fs.mkdirSync(path.join(OUT_DIR, folder), { recursive: true }));

    const played = (a, b) => b.tops - a.tops || b.decks.length - a.decks.length || a.id - b.id;
    /** 'Blaze Cannon is always treated as a "Blaze Accelerator" card.', for the cards whose own name doesn't say why a search finds them. */
    const noteOn = (say, found) => {
        const groups = new Map();
        [...new Set(found)].sort(played).forEach(c => { const as = treatedAs(c, say); if (as) push(groups, as, c.name); });
        return [...groups].map(([as, names]) => {
            if (names.length === 1) return `${names[0]} is always treated as ${as}.`;
            const first = names.slice(0, names.length > NOTE_NAMES + 1 ? NOTE_NAMES : names.length), rest = names.length - first.length;
            const last = rest ? `${rest} more` : first.pop();
            return `${first.join(', ')} and ${last} are always treated as ${as.replace(/^an? /, '').replace(/ card$/, ' cards')}.`;
        }).join(' ');
    };

    /**
     * Everything from elsewhere that finds this archetype's cards, for finders/<archetype>.json: grouped by what the
     * searches look for, the ones that name it first and then those that find the most of its cards. A card can be in
     * more groups. Many searches find the same cards, so those lists ("sets") are written once.
     */
    const allFinders = (own, finders) => {
        const cast = [...finders.keys()].sort(played), found = own.filter(c => cast.some(f => finders.get(f).some(l => l.to === c)));
        const groups = new Map(), says = [], sets = [], searches = [];
        const place = (list, value) => { const at = list.indexOf(value); return at < 0 ? list.push(value) - 1 : at; };
        cast.forEach(c => finders.get(c).forEach(l => {
            const name = lookingFor(l), key = `${l.kind}|${l.say}`;
            if (!groups.has(name)) groups.set(name, new Map());
            const group = groups.get(name);
            if (!group.has(c)) group.set(c, new Map());
            push(group.get(c), key, l);
        }));
        const rank = name => (name === BY_NAME ? 0 : name === OTHER ? 2 : 1);
        const today = [...groups].map(([name, group]) => {
            const now = [...group].filter(([c]) => !c.forbidden);
            return { name, group, cards: now.map(([c]) => c), reach: new Set(now.flatMap(([, by]) => [...by.values()].flat().map(l => l.to))).size };
        }).sort((a, b) => rank(a.name) - rank(b.name) || b.reach - a.reach || b.cards.length - a.cards.length || (a.name < b.name ? -1 : 1));
        today.forEach(({ group }, g) => group.forEach((by, c) => by.forEach(ls => {
            searches.push([cast.indexOf(c), KINDS.indexOf(ls[0].kind), place(says, ls[0].say[0].toUpperCase() + ls[0].say.slice(1)), g,
                place(sets, ls.map(l => found.indexOf(l.to)).sort((a, b) => a - b).join(','))]);
        })));
        return {
            total: cast.filter(c => !c.forbidden).length, cast, own: found.map(c => c.id), says, searches,
            groups: today.map(g => g.name), sets: sets.map(set => set.split(',').map(Number)),
            short: today.filter(g => g.cards.length).map(g => [g.name, g.cards.length, g.reach, g.cards.slice(0, GROUP_CARDS).map(c => c.id)])
        };
    };

    // One archetype's constellation
    const line = c => (c.kind >= 7 ? `${c.property} ${index.kinds[c.kind]}`
        : [c.attribute, c.kind === 6 ? `Link-${c.level}` : c.level >= 0 ? `${c.kind === 5 ? 'Rank' : 'Level'} ${c.level}` : '', c.type].filter(Boolean).join(' ')).trim();
    const mainStar = c => { const h = homesOf(c); return h.length && h.length < 4 ? stars[h[0]].name : ''; };
    const shownIn = new Map(); // card -> the archetype whose constellation has it; of several, where it has the most links
    const showIn = (c, star, own, links) => {
        const best = shownIn.get(c);
        if (!best || (own && !best.own) || (own === best.own && links > best.links)) shownIn.set(c, { star, own, links });
    };
    // In a card's row: 1 when a route leads to it, 2 when one starts with it, 3 for both. Without such a route: 4 when a card
    // finds it later in the game, 8 when it finds one then
    const { needs, after, routes } = readRoutes(new Map(cards.map(c => [c.id, c])), outOf);
    const onRoute = new Map();
    const markRoute = (c, bit) => onRoute.set(c, (onRoute.get(c) || 0) | bit);
    routes.forEach(r => { markRoute(r.cards.at(-1), 1); markRoute(r.cards[0], 2); });
    const byId = new Map(cards.map(c => [c.id, c])), deckFiles = readJson(path.join(DATA_DIR, 'decklists', 'index.json'));
    const climbs = fs.existsSync(CLIMBS_FILE) ? readClimbs(readJson(CLIMBS_FILE), byId, deckFiles, loneRoutes({ needs, after, routes })) : new Map();
    climbs.forEach((its, c) => { markRoute(c, 2); its.forEach(climb => climb.targets.forEach(to => markRoute(to, 1))); });
    const later = readLater(out, new Set(routes.map(r => `${r.cards[0].id} ${r.cards.at(-1).id}`))), foundLater = new Map();
    later.forEach((finds, from) => finds.forEach((why, to) => push(foundLater, to, { card: from, ...why })));
    const has = (c, bit) => (onRoute.get(c) || 0) & bit;
    foundLater.forEach((_, c) => { if (!has(c, 1)) markRoute(c, 4); });
    later.forEach((_, c) => { if (!has(c, 2)) markRoute(c, 8); });
    const cardRow = (c, home) => [c.id, c.name, c.kind, line(c), c.tops, home, c.forbidden ? 1 : 0, monthOf(c)];

    const linksIn = [];
    stars.forEach((star, i) => {
        const own = new Set(star.cards);
        const inside = star.cards.flatMap(c => outOf(c).filter(l => own.has(l.to)));
        linksIn.push(inside);
        const degree = new Map();
        inside.forEach(l => [l.from, l.to].forEach(c => degree.set(c, (degree.get(c) || 0) + 1)));
        const worth = c => (degree.has(c) ? 1000 : 0) + c.tops * 3 + c.decks.length * 5 + (degree.get(c) || 0);
        const shown = star.cards.slice().sort((a, b) => worth(b) - worth(a) || a.id - b.id); // the best linked, then the most played
        shown.forEach(c => showIn(c, i, true, degree.get(c) || 0));

        // From elsewhere: the most played and most precise first, no Forbidden cards
        const finders = new Map(), found = new Map();
        shown.forEach(c => intoOf(c).forEach(l => { if (!own.has(l.from)) push(finders, l.from, l); }));
        const finderWorth = ([c, ls]) => c.tops * 3 + Math.min(40, c.decks.length) + (ls[0].named ? 40 : 0) + 6 * ls.length - ls[0].of / 20;
        const bestFinders = [...finders].sort((a, b) => finderWorth(b) - finderWorth(a) || a[0].id - b[0].id);
        const topFinders = bestFinders.filter(([c]) => !c.forbidden).slice(0, MAX_FINDERS);
        const isFinder = new Set(topFinders.map(f => f[0]));
        shown.forEach(c => outOf(c).forEach(l => { if (!own.has(l.to)) push(found, l.to, l); }));
        const foundWorth = ([c, ls]) => c.tops * 4 + c.decks.length * .5 + (ls[0].named ? 30 : 0) - ls[0].of / 20;
        const allFound = [...found].filter(f => foundWorth(f) > 4).sort((a, b) => foundWorth(b) - foundWorth(a) || a[0].id - b[0].id);
        const topFound = allFound.filter(([c]) => !c.forbidden && !isFinder.has(c)).slice(0, MAX_FOUND);
        // In earlier years banlists don't count, and other cards were the best
        const ever = everShown(bestFinders, allFound);
        const mine = arcs.filter(e => e.a === i || e.b === i).sort((x, y) => y.weight - x.weight);

        [...topFinders, ...topFound].forEach(([c, ls]) => showIn(c, i, false, ls.length));
        const list = [...new Set([...shown, ...isFinder, ...topFound.map(f => f[0]), ...ever.finders.map(e => e.card), ...ever.found.map(e => e.card), ...mine.flatMap(e => e.links.flatMap(l => [l.from, l.to]))])];
        const number = new Map(list.map((c, n) => [c, n]));
        const says = [];
        const say = text => { const s = text[0].toUpperCase() + text.slice(1); if (!says.includes(s)) says.push(s); return says.indexOf(s); };
        const row = l => [number.get(l.from), number.get(l.to), KINDS.indexOf(l.kind), say(l.say)];
        const links = [...inside, ...topFinders.flatMap(f => f[1]), ...topFound.flatMap(f => f[1])].map(row);
        const listed = new Set(links.map(String));
        const more = [...ever.finders, ...ever.found].flatMap(e => e.ls).concat(mine.flatMap(e => e.links)).map(row)
            .filter(r => !listed.has(String(r)) && listed.add(String(r)));
        const searches = new Map(), others = new Map();
        links.forEach(([from, to, , said]) => push(searches, `${from} ${said}`, list[to]));
        more.forEach(([from, to, , said]) => { if (!searches.has(`${from} ${said}`)) push(others, `${from} ${said}`, list[to]); });
        const notes = [...searches, ...others].map(([key, found]) => [...key.split(' ').map(Number), noteOn(says[key.split(' ')[1]], found)]).filter(note => note[2]);

        // Linked archetypes, the strongest link first: one row per direction, with the cards that link them, the best one
        // first, and what each of those finds
        const near = mine.map(e => {
            const via = [...e.via].sort(([a, x], [b, y]) => !!a.forbidden - !!b.forbidden || b.tops - a.tops || y.size - x.size || a.id - b.id);
            return [stars[e.a === i ? e.b : e.a].name, e.a === i ? 1 : 0, via.map(([c, to]) => [number.get(c), [...to].map(t => number.get(t))])];
        });

        const count = {};
        shown.forEach(c => { if (c.attribute) count[c.attribute] = (count[c.attribute] || 0) + 1; });
        star.attribute = (Object.entries(count).sort((x, y) => y[1] - x[1])[0] || ['LIGHT'])[0];
        star.linked = degree.size;

        const every = allFinders(shown, finders);
        write(`finders/${star.slug}.json`, `{\n"groups": ${JSON.stringify(every.groups)},\n"own": ${JSON.stringify(every.own)},\n"cards": ${lines(every.cast.map(c => cardRow(c, mainStar(c))))},\n"says": ${lines(every.says)},\n"sets": ${lines(every.sets)},\n"searches": ${lines(every.searches)}\n}\n`);
        write(`archetypes/${star.slug}.json`, `{\n"all": ${every.total},\n"groups": ${JSON.stringify(every.short)},\n"own": ${shown.length},\n"finders": ${isFinder.size},\n"found": ${topFound.length},\n"past": ${JSON.stringify([ever.finders, ever.found].map(es => es.map(e => number.get(e.card))))},\n"cards": ${lines(list.map(c => [...cardRow(c, own.has(c) ? '' : mainStar(c)), ...(onRoute.has(c) ? [onRoute.get(c)] : [])]))},\n"says": ${lines(says)},\n"links": ${lines(links)},\n"more": ${lines(more)},\n"notes": ${lines(notes)},\n"near": ${lines(near)}\n}\n`);
    });
    write('map.json', `{\n"stars": ${lines(stars.map((s, i) => [s.name, s.slug, s.page, s.attribute, s.cards.length, s.linked, ...places[i]]))},\n"also": ${JSON.stringify(Object.fromEntries(stars.flatMap((s, i) => s.also.map(name => [name, i]))))},\n"arcs": ${lines(arcs.map(e => [e.a, e.b, Math.round(e.weight * 4) / 4]))}\n}\n`);

    const time = through(stars, arcs, cards, index.decks, today, linksIn);
    write('time.json', `{\n"first": ${time.first},\n"ends": ${JSON.stringify(time.ends)},\n"arcs": ${JSON.stringify(time.arcs)},\n"stars": ${lines(time.stars)}\n}\n`);

    // Deck pages by their address in lower case with dashes, as card-loader.js reads it: the live site has no ".html"
    const pageKey = file => file.replace(/\.html$/i, '').toLowerCase().replace(/[\s-]+/g, '-');
    write('pages.json', `{\n${stars.flatMap(s => [pageKey(s.page), ...s.also].map(key => `${JSON.stringify(key)}: ${JSON.stringify(s.slug)}`)).join(',\n')}\n}\n`);

    write('find.json', `${lines([...shownIn.keys()].sort(played).map(c => [c.id, c.name, c.kind, shownIn.get(c).star]))}\n`);

    // The routes. All of them would be too much to load at once, so a card's file has what one of its pages needs: every
    // route to it, and every route that starts with it.
    const climbRows = writeClimbs(climbs, byId, deckFiles, new Set(stars.map(s => s.name)));
    const travellers = [...new Set([...routes.flatMap(r => r.cards), ...later.keys(), ...foundLater.keys(), ...climbRows.flatMap(r => [r.start, ...r.over, ...r.targets])])].sort(played), toCard = new Map(), fromCard = new Map(), pairsPlayed = new Set();
    routes.forEach(r => {
        const first = r.cards[0], last = r.cards.at(-1);
        push(toCard, last, r);
        push(fromCard, first, r);
        pairsPlayed.add(`${first.id} ${last.id}`);
    });
    const starNumber = new Map(stars.map((s, i) => [s.name, i])), travellerNumber = new Map(travellers.map((c, i) => [c, i]));
    const archetypesOf = archetypeReader(index, cards, engine, c => homesOf(c).map(i => stars[i]));
    const archetypes = [...new Set(travellers.flatMap(archetypesOf))].sort((a, b) => a.localeCompare(b, 'en')), archetypeNumber = new Map(archetypes.map((name, i) => [name, i]));
    const offered = EXAMPLES.map(names => names.map(name => (name ? travellers.find(c => c.name === name) : null)))
        .filter(([a, b]) => a !== undefined && b !== undefined && (!a ? toCard.has(b) : !b ? fromCard.has(a) : pairsPlayed.has(`${a.id} ${b.id}`)));
    write('routes.json', `{\n"files": ${ROUTE_FILES},\n"needs": ${JSON.stringify(needs)},\n"after": ${JSON.stringify(after)},\n"sent": ${needs.indexOf(SENT)},\n"examples": ${JSON.stringify(offered.map(ends => ends.map(c => (c ? c.id : 0))))},\n"archetypes": ${JSON.stringify(archetypes)},\n"roles": ${JSON.stringify(index.roles)},\n"later": ${JSON.stringify(REASONS)},\n"cards": ${lines(travellers.map(c => {
        const home = starNumber.get(mainStar(c)), labels = c.subtypes.join(' '), mine = archetypesOf(c).map(name => archetypeNumber.get(name)).sort((a, b) => a - b);
        return [c.id, c.name, c.kind, line(c), home === undefined ? -1 : home, onRoute.get(c) || 0, ...(c.roles.length ? [labels, mine, c.roles] : mine.length ? [labels, mine] : labels ? [labels] : [])];
    }))},\n"climbs": ${lines(climbRows.map(r => [travellerNumber.get(r.start), r.at, r.land, r.over.map(c => travellerNumber.get(c)), r.targets.map(c => travellerNumber.get(c))]))}\n}\n`);
    const routeFiles = Array.from({ length: ROUTE_FILES }, () => []);
    travellers.forEach(c => routeFiles[c.id % ROUTE_FILES].push(c));
    /** What finds a card later, or what it finds then: a row per reason and place, [reason, end, ...passcodes], with the quote before those. */
    const laterRows = (list, sayOf) => {
        const rows = new Map();
        list.sort((a, b) => a.reason - b.reason || played(a.card, b.card)).forEach(({ card, reason, end, quote }) => push(rows, JSON.stringify([reason, end, ...sayOf(quote)]), card.id));
        return [...rows].map(([key, ids]) => [...JSON.parse(key), ...ids]);
    };
    const writeRoutes = (name, list, toOf, fromOf, withLater = true) => {
        const says = new Map(), steps = new Map(), besides = new Map(), lacks = new Map();
        const place = (map, value) => { if (!map.has(value)) map.set(value, map.size); return map.get(value); };
        const step = l => place(steps, JSON.stringify([l.from.id, l.to.id, [...KINDS, 'material'].indexOf(l.kind), place(says, l.say[0].toUpperCase() + l.say.slice(1))]));
        const ways = rs => (rs || []).map(r => [r.beside ? [r.need, place(besides, r.beside)] : r.need, r.lacks ? [r.end, place(lacks, JSON.stringify(r.lacks))] : r.end, ...r.steps.map(step)]);
        const upper = text => text[0].toUpperCase() + text.slice(1);
        const lateOf = c => {
            const to = laterRows((withLater && foundLater.get(c)) || [], () => []), from = laterRows(withLater && later.has(c) ? [...later.get(c)].map(([card, why]) => ({ card, ...why })) : [], quote => [place(says, upper(quote))]);
            return from.length ? [to, from] : to.length ? [to] : null;
        };
        const rows = list.sort((a, b) => a.id - b.id).map(c => `"${c.id}": ${JSON.stringify([ways(toOf(c)), ways(fromOf(c))])}`);
        const late = list.map(c => [c.id, lateOf(c)]).filter(([, rows]) => rows).map(([id, rows]) => `"${id}": ${JSON.stringify(rows)}`);
        write(`routes/${name}.json`, `{\n"cards": {\n${rows.join(',\n')}\n},\n"steps": [\n${[...steps.keys()].join(',\n')}\n],\n"says": ${lines([...says.keys()])},\n"besides": ${JSON.stringify([...besides.keys()])},\n"lacks": [${[...lacks.keys()].join(',')}]${late.length ? `,\n"later": {\n${late.join(',\n')}\n}` : ''}\n}\n`);
    };
    routeFiles.forEach((list, n) => writeRoutes(n, list, c => toCard.get(c), c => fromCard.get(c)));
    // What the Extra Deck monsters find, all together: the page puts it after every route that makes one
    const found = c => (fromCard.get(c) || []).filter(r => r.steps.length === 1 && after[r.need] >= 0 && !inExtra(r.cards[1]));
    writeRoutes('extra', travellers.filter(c => inExtra(c) && found(c).length), () => [], found, false);

    // Per card, for the All cards page
    const files = Array.from({ length: CARD_FILES }, () => []);
    for (const c of cards) {
        const searches = new Map();
        outOf(c).forEach(l => push(searches, `${l.kind}|${l.say}`, l));
        const finds = [...searches.values()].map(ls => {
            const found = ls.map(l => l.to).sort(played), note = noteOn(ls[0].say, found);
            if (ls[0].open) return [KINDS.indexOf(ls[0].kind), ls[0].say[0].toUpperCase() + ls[0].say.slice(1), ls[0].of, found.slice(0, LISTED).map(t => t.id), 'These get another card out of the Deck, and have an effect in the GY.'];
            return [KINDS.indexOf(ls[0].kind), ls[0].say[0].toUpperCase() + ls[0].say.slice(1), ls.length, found.slice(0, LISTED).map(t => t.id), ...(note ? [note] : [])];
        });
        const by = new Map();
        intoOf(c).forEach(l => { const o = by.get(l.from); if (!o || (l.named && !o.named)) by.set(l.from, l); });
        const finders = [...by].sort((a, b) => (b[1].named ? 1 : 0) - (a[1].named ? 1 : 0) || played(a[0], b[0]));
        if (!finds.length && !finders.length) continue;
        const home = shownIn.get(c);
        files[c.id % CARD_FILES].push(`"${c.id}": ${JSON.stringify([finds, finders.length, finders.slice(0, FINDERS_LISTED).map(f => f[0].id), home && home.own ? stars[home.star].slug : ''])}`);
    }
    files.forEach((rows, n) => write(`cards/${n}.json`, `{\n${rows.join(',\n')}\n}\n`));

    // Archetypes that no longer have a page
    const old = FOLDERS.filter(folder => fs.existsSync(path.join(OUT_DIR, folder)))
        .flatMap(folder => fs.readdirSync(path.join(OUT_DIR, folder)).map(f => path.posix.join(folder, f)))
        .filter(f => f.endsWith('.json') && !kept.has(f));
    old.forEach(f => { changed.push(`${f} (removed)`); if (!CHECK_ONLY) fs.unlinkSync(path.join(OUT_DIR, f)); });

    console.log(`${total} links from ${out.size} cards; ${stars.length} archetypes, ${arcs.length} links between them, ${stars.length - new Set(arcs.flatMap(e => [e.a, e.b])).size} without any.`);
    console.log(`${routes.length} routes that work in one turn, to ${new Set(routes.map(r => r.cards.at(-1))).size} cards.`);
    console.log(`${climbRows.length} climbs from ${climbs.size} cards to ${new Set(climbRows.flatMap(r => r.targets)).size}, for ${climbRows.reduce((n, r) => n + r.targets.length, 0)} pairs without a route that needs nothing else.`);
    const reasons = REASONS.map((name, i) => `${name} ${[...later.values()].reduce((sum, finds) => sum + [...finds.values()].filter(why => why.reason === i).length, 0)}`);
    console.log(`${later.size} cards find others later in the game or in a way that the test didn't find: ${reasons.join(', ')}.`);
    console.log(changed.length ? `${CHECK_ONLY ? 'Would change' : 'Changed'}: ${changed.length > 12 ? `${changed.length} files` : changed.join(', ')}` : 'Nothing changed.');
}

main();
