/**
 * search-map-routes.js — "Find a route" on the Search map (pages/Search-Map.html): how one card gets you to another in
 * one turn. This file reads the routes, filters them and decides where their cards stand; search-map.js draws and
 * lists them.
 *
 * The data comes from scripts/build-search-links.js, in assets/data/search-links/: every route in it was played to the
 * end in the duel engine (scripts/probe-search-routes.mjs), from turn one's opening hand. Of the routes over an Extra
 * Deck monster only the halves are there, what makes it or sends it to the GY and what it gets then: join() puts them
 * together, but for what the engine found that it doesn't get there ("lacks").
 *   routes.json      needs: what a route can need besides its first card, with "{1}" for its second card; the first one
 *                    is '': it works on its own
 *                    after: per one of those what's left of it when other cards make the Extra Deck monster that a
 *                    route starts with, as a place in needs; -1 when it isn't about that
 *                    sent: the place in needs of "a way to send {0} to the GY": what such a monster gets with that, it
 *                    also gets when the card before it does so
 *                    cards: [passcode, name, kind, "FIRE Level 1 Pyro", place of its archetype in map.json's stars or
 *                    -1, 1 when a route leads to it, 2 when one starts with it or 3 for both, 4 and 8 when that's only
 *                    so later in the game, and when it has them its
 *                    labels: "Pendulum Tuner", its places in "archetypes", and those in "roles"], most played first
 *                    archetypes: names, A-Z: the map's, and those without a star that the game has too ("HERO")
 *                    roles: what a card does, the gameplay tags of the All cards page: "Negate", "Bounce"
 *                    later: why a card can't find another one on turn one, by the names in LATER
 *                    examples: [from passcode, to passcode], 0 for any card
 *                    climbs: from a card to others that have no route which needs nothing else, over a few Extra Deck
 *                    monsters: [place in cards, which one it is in climbs/<passcode>.json, where the last card goes, the monsters in
 *                    between, the cards it leads to]. They were played with the test decks (scripts/probe-search-climbs.mjs),
 *                    and are shown as stairs: see search-map-climbs.js
 *                    files: how many of these there are:
 *   routes/<n>.json  the cards whose passcode divided by "files" leaves n
 *                    cards: per passcode [every route to it, every route that starts with it], best first; a route is
 *                    [need, where the last card ends up, step, step, ...]; its need is [need, place in besides] when
 *                    something else has to be in the Deck, and where it ends up is [where, place in lacks] when it's a
 *                    monster that doesn't get all of its cards there
 *                    steps: [from passcode, to passcode, kind of link, or 4 when the next card is made with the cards
 *                    that are there, sentence]; says: sentences from the card texts;
 *                    besides: "Black Luster Ritual in your Deck"; lacks: lists of passcodes
 *                    later: per passcode what finds it without a route, in rows of [place in later in routes.json, where it
 *                    ends up, passcode, passcode, ...], and what it finds itself, with the place in says of what the
 *                    card says before the passcodes
 *   routes/extra.json  the same for all Extra Deck monsters, with only what they get themselves
 */
window.SearchMapRoutes = (function () {
    'use strict';

    const { plain, ranker } = window.CardNameSearch;
    const RATIO = 292 / 200;            // of a card's height to its width
    const MOST = 15;                    // cards of one number of steps that stand on the map; the list has them all
    const MOST_BESIDE = 4;              // other cards for the same step
    const MOST_STEPS = 4;               // over an Extra Deck monster; other routes have 3 at most
    const CLIMB = MOST_STEPS + 1;       // the climbs come after those, all together
    const MOST_OVER = 40;               // ways from one card to another over an Extra Deck monster
    const EXTRA_FILE = 'extra';
    const SMALL = 0.3, GAP = 0.07;      // sizes are in the units of a constellation, as in search-map.js
    const ABOVE = 0.22, BELOW = 0.38;   // room for the words over and under a large card

    const isExtra = card => card.kind >= 3 && card.kind <= 6;
    const push = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };
    const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
    const stepsOf = way => (way.climb ? CLIMB : way.links.length), stepsSay = steps => (steps === CLIMB ? 'Climbs' : count(steps, 'step'));

    /** Where a card is after it's found. */
    function whereSay(end, card) {
        if (end === 's' && card.line.startsWith('Field ')) return 'in your Field Zone';
        return { h: 'in your hand', f: 'on your field', s: 'in your Spell & Trap Zone', g: 'in your GY', b: 'banished', e: 'face-up in your Extra Deck' }[end];
    }

    // A filter is { find: the words that were typed, alone: without needing other cards } and lists of which one has to
    // fit, or none for any. About the card: kinds (one at most), archetypes and roles by their slug, attrs, levels, types,
    // traits, and props for a Spell or Trap. About the way to it: ends, where the card ends up, and through, passcodes of cards it goes through.
    const ENDS = [['h', 'Hand'], ['f', 'Field'], ['g', 'GY'], ['b', 'Banished'], ['s', 'Spell & Trap Zone'], ['e', 'Extra Deck']];
    const SORTS = [['monsters', 'Monsters'], ['spells', 'Spells'], ['traps', 'Traps'], ['extra', 'Extra Deck']];
    const ATTRIBUTES = ['LIGHT', 'DARK', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE'];
    const TRAITS = ['Normal', 'Effect', 'Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link', 'Tuner', 'Pendulum', 'Flip', 'Gemini', 'Spirit', 'Toon', 'Union'];
    const PROPS = ['Normal', 'Quick-Play', 'Field', 'Continuous', 'Equip', 'Ritual', 'Counter'];
    /** What a card does, by what someone may be looking for: [group, { tag: what it's called there }]. A tag that isn't here comes at the end. */
    const same = (...names) => Object.fromEntries(names.map(name => [name, name]));
    const ROLES = [
        ['Stops or removes', same('Negate', 'Banishment', 'Bounce', 'Spin', 'Send to GY', 'Control Change', 'Discard', 'Floodgate', 'Hand Trap')],
        ['Destroys', { 'Monster Destruction': 'Monsters', 'Spell Destruction': 'Spells', 'Trap Destruction': 'Traps' }],
        ['Gets you cards', same('Starter', 'Searcher', 'Extender', 'Draw Power', 'Recur', 'Foolish', 'Miller')],
        ['Supports', { 'Fusion Support': 'Fusion', 'Synchro Support': 'Synchro', 'Xyz Support': 'Xyz', 'Link Support': 'Link', 'Pendulum Support': 'Pendulum' }],
        ['Protects from', { 'Destruction Protection': 'Destruction', 'Targeting Protection': 'Targeting', 'Effect Protection': 'Effects', 'Battle Protection': 'Battle' }],
        ['Attacks and LP', same('Burn', 'Direct Attack', 'Multiple Attacks', 'LP Gain')]
    ];
    /** Why a card finds another one, but not in a route: as scripts/lib/search-later.js calls it, and as the page does. */
    const LATER = {
        battle: 'In the Battle Phase', trap: 'With a Trap that you Set a turn earlier', opponent: 'It depends on your opponent',
        later: 'On a later turn', chance: 'By chance', unknown: 'No way found in the test'
    };
    const LISTS = { kinds: 'is', archetypes: 'arch', roles: 'does', attrs: 'attr', levels: 'lv', types: 'type', traits: 'trait', props: 'prop', ends: 'in', through: 'via' }; // in the address
    const OF_MONSTERS = ['attrs', 'levels', 'types', 'traits'], OF_CARDS = ['kinds', 'archetypes', 'roles', ...OF_MONSTERS, 'props'];
    const sortOf = card => (card.kind === 7 ? 'spells' : card.kind === 8 ? 'traps' : isExtra(card) ? 'extra' : 'monsters');
    const isOpen = sift => !sift.find && !sift.alone && Object.keys(LISTS).every(key => !sift[key].length);

    /** A filter as it stands in the address: "lv=4&in=h.g&find=blue+eyes"; '' for none. */
    function siftText(sift) {
        const parts = [...Object.entries(LISTS).map(([key, name]) => [name, sift[key].join('.')]), ['alone', sift.alone ? '1' : ''], ['find', sift.find]];
        return new URLSearchParams(parts.filter(([, value]) => value)).toString();
    }
    /** What isn't there is dropped later on, by what the list has to choose from. */
    function readSift(text) {
        const parts = new URLSearchParams(text || ''), sift = { find: (parts.get('find') || '').slice(0, 60), alone: parts.has('alone') };
        Object.entries(LISTS).forEach(([key, name]) => {
            const list = [...new Set((parts.get(name) || '').split('.').filter(Boolean))];
            sift[key] = key === 'levels' || key === 'through' ? list.map(Number).filter(Boolean) : key === 'kinds' ? list.slice(0, 1) : list;
        });
        return sift;
    }
    const slugOf = name => plain(name).replace(/ /g, '-'); // "D/D/D" is d-d-d, as in map.json
    /** What a card has to offer each of the lists about cards. */
    function marksOf({ kind, line, labels, archetypes, roles }) {
        const [, attribute, level, type] = /^(\w+) (?:Level |Rank |Link-)(\d+) (.+)$/.exec(line) || [];
        const marks = { kinds: [sortOf({ kind })], archetypes: archetypes.map(slugOf), roles: roles.map(slugOf), attrs: [], levels: [], types: [], traits: [], props: [] };
        if (kind >= 7) marks.props.push(line.replace(/ \S+$/, ''));
        else if (attribute) Object.assign(marks, { attrs: [attribute], levels: [Number(level)], types: [type], traits: [TRAITS[kind], ...labels.split(' ')].filter(Boolean) });
        return marks;
    }

    /** `data` is routes.json, stars the archetypes' names. Cards are places in "cards" from here on. */
    function read(data, stars) {
        const cards = data.cards.map(([id, name, kind, line, star, , labels = '', mine = [], does = []], i) => ({ i, id, name, kind, line, labels, home: star < 0 ? '' : stars[star], archetypes: mine.map(n => data.archetypes[n]), roles: does.map(n => data.roles[n]) }));
        const byId = new Map(cards.map(c => [c.id, c.i])), into = new Map(), outOf = new Map(), found = new Map(), none = new Map(), lateInto = new Map(), lateFrom = new Map();
        const fileOf = id => id % data.files, has = id => into.has(byId.get(id));
        /** Which card of a route a need is about, and the need with the names of its cards: "a way to send Nadir Servant to the GY, and a way to Special Summon it". */
        const placeIn = say => Number((/\{(\d)\}/.exec(say) || [])[1] || 0);
        const fill = (say, own) => { let before = ''; return say.replace(/\{(\d)\}/g, (_, n) => { const again = n === before; before = n; return again ? 'it' : cards[own[n]].name; }); };
        /** The content of routes/<file>.json. */
        function add({ cards: rows, steps, says, besides, lacks, later = {} }, file) {
            const wayOf = ([need, ending, ...hops]) => {
                const links = hops.map(n => steps[n]), last = byId.get(links[links.length - 1][1]);
                const [what, beside] = [].concat(need), [end, lack] = [].concat(ending), needs = data.needs[what], own = [byId.get(links[0][0]), ...links.map(l => byId.get(l[1]))];
                const at = placeIn(needs), isSummon = /^a way to (?!Ritual)\w+ Summon \{0\}/.test(needs);
                return {
                    cards: own, links: links.map(([, , kind, say]) => ({ kind, say: says[say] })),
                    // what: its place in needs; needAt: the card of the route it's for
                    // rest: what's left of it once the Extra Deck monster that it starts with is Summoned
                    what, rest: !isSummon || data.after[what] < 0 ? undefined : fill(data.needs[data.after[what]], own), need: fill(needs, own), needAt: at, beside: beside === undefined ? '' : besides[beside], end: whereSay(end, cards[last]), land: end,
                    lacks: lack === undefined ? null : new Set(lacks[lack].map(id => byId.get(id)))
                };
            };
            Object.entries(rows).forEach(([id, lists]) => {
                const [to, from] = lists.map(list => list.map(wayOf).filter(way => way.cards.every(i => i !== undefined))), i = byId.get(Number(id));
                if (i === undefined) return;
                if (file === EXTRA_FILE) {
                    found.set(i, from);
                    return;
                }
                const [lateTo = [], late = []] = later[id] || [], seen = ids => ids.map(id => byId.get(id)).filter(card => card !== undefined);
                lateInto.set(i, lateTo.flatMap(([reason, land, ...ids]) => seen(ids).map(card => ({ card, reason, land }))));
                lateFrom.set(i, late.flatMap(([reason, land, say, ...ids]) => seen(ids).map(card => ({ card, reason, land, say: says[say] }))));
                [[into, to, way => way.cards[0]], [outOf, from, way => way.cards[way.cards.length - 1]]].forEach(([map, ways, other]) => {
                    map.set(i, new Map());
                    ways.forEach(way => push(map.get(i), other(way), way));
                });
            });
        }

        /**
         * A route that makes an Extra Deck monster, or sends it to the GY, and then a step from there; null when that can't be: it doesn't get the
         * card there, there are too many steps, or each of them needs something.
         */
        function join(first, second) {
            // In the GY it gets what it needed a way to get there for, and nothing else
            const goal = second.cards[1], left = first.land !== 'g' ? data.after[second.what] : second.what === data.sent ? 0 : -1;
            if (left < 0 || (left && first.what) || first.links.length >= MOST_STEPS || first.cards.includes(goal) || (first.lacks && first.lacks.has(goal))) return null;
            const monster = first.cards.length - 1, says = data.needs[left]; // "{0}" in there is the monster
            return {
                cards: [...first.cards, goal], links: [...first.links, ...second.links], ...(left ? { what: left, need: fill(says, second.cards), needAt: /\{\d\}/.test(says) ? monster : 0 } : { what: first.what, need: first.need, needAt: first.needAt, rest: first.rest }),
                beside: [...new Set([first.beside, second.beside].filter(Boolean))].join(', and '), end: second.end, land: second.land, lacks: null
            };
        }
        const known = way => way.cards.slice(1, -1).reduce((sum, i) => sum + i, 0) / Math.max(1, way.cards.length - 2); // the most played cards come first
        // A climb is a way too; its links don't say anything
        const LANDS = { h: ['h', 0], f: ['f', 1], F: ['f', 1], g: ['g', 3] }, climbsFrom = new Map(), climbsTo = new Map(); // place -> [[the other card, way], ...]
        (data.climbs || []).forEach(([start, at, to, over, goals]) => goals.forEach(goal => {
            const [land, kind] = LANDS[to] || ['s', 2], made = { kind: 4, say: '' };
            const way = { cards: [start, ...over, goal], links: [...over.map(() => made), { kind, say: '' }], what: 0, need: '', needAt: 0, beside: '', end: whereSay(land, cards[goal]), land, lacks: null, climb: { start: cards[start].id, at } };
            push(climbsFrom, start, [goal, way]);
            push(climbsTo, goal, [start, way]);
        }));
        const climbsOf = (a, b) => (climbsFrom.get(a) || []).filter(([goal]) => goal === b).map(([, way]) => way);

        const byWorth = (a, b) => !!a.need - !!b.need || a.links.length - b.links.length || !!a.beside - !!b.beside || known(a) - known(b);
        /** The Extra Deck monsters that a card makes, with the ways to do it. */
        const makes = a => [...(outOf.get(a) || none)].filter(([card]) => isExtra(cards[card]));
        /** All ways from a to b, a climb after the others. */
        function waysOf(a, b) {
            const climbs = climbsOf(a, b), direct = (into.get(b) || none).get(a) || [];
            const over = makes(a).flatMap(([middle, firsts]) => ((into.get(b) || none).get(middle) || []).filter(way => way.links.length === 1)
                .flatMap(second => firsts.map(first => join(first, second)).filter(Boolean)));
            return [...(over.length ? [...direct, ...over.sort(byWorth).slice(0, MOST_OVER)].sort((x, y) => !!x.need - !!y.need || x.links.length - y.links.length) : direct), ...climbs];
        }
        /** Everything that a gets you to; over an Extra Deck monster the best way with each of those. */
        function waysFrom(a) {
            const all = new Map([...(outOf.get(a) || none)].map(([card, ways]) => [card, [...ways]])), over = new Set();
            makes(a).forEach(([middle, firsts]) => (found.get(middle) || []).forEach(second => {
                const goal = second.cards[1];
                if (goal === a) return;
                const best = firsts.map(first => join(first, second)).filter(Boolean).sort(byWorth)[0];
                if (!best) return;
                push(all, goal, best);
                over.add(goal);
            }));
            over.forEach(goal => all.get(goal).sort(byWorth));
            (climbsFrom.get(a) || []).forEach(([goal, way]) => push(all, goal, way));
            return all;
        }
        /** Everything that gets you to b. */
        function waysTo(b) {
            const all = new Map([...(into.get(b) || none)].map(([card, ways]) => [card, [...ways]]));
            (climbsTo.get(b) || []).forEach(([start, way]) => push(all, start, way));
            return all;
        }

        /** What's read when someone types: "Level 4 DARK Tuner", "field spells" and archetypes work as well as names. */
        const wordsOf = card => card.words || (card.words = ` ${plain(`${card.name} ${card.archetypes.join(' ')} ${card.line} ${card.labels} ${isExtra(card) ? 'extra deck monsters' : sortOf(card)}`)} `);
        const NO_NAME = 4, INSIDE = 5; // after the ranks for a name: it's in the other words, or in the middle of a word
        function finder(typed) {
            const words = plain(typed).split(' ').filter(Boolean).map(word => (word.length > 1 ? ` ${word}` : ` ${word} `)), rank = ranker(typed);
            return card => {
                const named = rank(plain(card.name));
                return named >= 0 && named < 4 ? named : words.every(word => wordsOf(card).includes(word)) ? NO_NAME : named < 0 ? -1 : INSIDE;
            };
        }
        /**
         * What gets through a filter, of [{ card, ways }]: { total, levels: { steps, list: [{ card, way }] } per number of
         * steps of the best way that does, CLIMB for a climb, tally }. tally says for each of the lists how many cards there would be with
         * a choice, Map(choice -> cards), and for alone the number.
         */
        function sieve(list, sift) {
            const middle = way => way.cards.slice(1, -1).map(i => cards[i].id);
            const tests = {
                ends: way => !sift.ends.length || sift.ends.includes(way.land),
                through: way => !sift.through.length || middle(way).some(id => sift.through.includes(id)),
                alone: way => !sift.alone || !way.need
            };
            const passing = (ways, but) => ways.filter(way => Object.keys(tests).every(key => key === but || tests[key](way)));
            const tally = { alone: 0 }, hits = [];
            Object.keys(LISTS).forEach(key => { tally[key] = new Map(); });
            const add = (key, choices) => new Set(choices).forEach(choice => tally[key].set(choice, (tally[key].get(choice) || 0) + 1));
            const rank = plain(sift.find) ? finder(sift.find) : () => 0, ranked = list.map(x => ({ ...x, rank: rank(cards[x.card]) }));
            const last = ranked.some(x => x.rank >= 0 && x.rank < INSIDE) ? NO_NAME : INSIDE;
            ranked.filter(x => x.rank >= 0 && x.rank <= last).forEach(({ card, ways, rank: at }) => {
                const marks = cards[card].marks || (cards[card].marks = marksOf(cards[card])), good = passing(ways);
                const misses = OF_CARDS.filter(key => sift[key].length && !marks[key].some(mark => sift[key].includes(mark)));
                if (good.length) {
                    if (!misses.includes('archetypes') && !misses.includes('roles')) add('kinds', marks.kinds); // choosing another kind drops the choices that only go with this one
                    OF_CARDS.slice(1).forEach(key => { if (misses.every(miss => miss === key)) add(key, marks[key]); });
                }
                if (misses.length) return;
                if (good.length) hits.push({ card, way: good[0], rank: at });
                add('ends', passing(ways, 'ends').map(way => way.land));
                add('through', passing(ways, 'through').flatMap(middle));
                if (passing(ways, 'alone').some(way => !way.need)) tally.alone++;
            });
            const levels = Array.from({ length: CLIMB }, (_, i) => i + 1).map(steps => ({
                steps, list: hits.filter(({ way }) => stepsOf(way) === steps).sort((a, b) => a.rank - b.rank || !!a.way.need - !!b.way.need || a.card - b.card)
            })).filter(level => level.list.length);
            return { total: hits.length, levels, tally };
        }
        /**
         * What finds b without a route, or what a finds, as [{ card, reason, land, say }]; not the ones in `list`, which have
         * one. say: what the card says, only for what a finds.
         */
        function laterOf(a, b, list = []) {
            const reached = new Set(list.map(x => x.card));
            return ((b >= 0 ? lateInto.get(b) : lateFrom.get(a)) || []).filter(x => !reached.has(x.card));
        }
        /** Those that get through a filter, per reason: [{ reason, title, list }]. A way through other cards isn't one of them. */
        function siftLater(list, sift) {
            const rank = plain(sift.find) ? finder(sift.find) : () => 0;
            const fits = ({ card, land }) => {
                const marks = cards[card].marks || (cards[card].marks = marksOf(cards[card]));
                return rank(cards[card]) >= 0 && (!sift.ends.length || sift.ends.includes(land)) && OF_CARDS.every(key => !sift[key].length || marks[key].some(mark => sift[key].includes(mark)));
            };
            const left = sift.alone || sift.through.length ? [] : list.filter(fits);
            return (data.later || []).map((name, reason) => ({ reason, name, title: LATER[name], list: left.filter(x => x.reason === reason) })).filter(group => group.list.length);
        }
        const reach = map => [...(map || none)].map(([card, ways]) => ({ card, ways }));
        const ends = bit => data.cards.flatMap((row, i) => (row[5] & bit ? [i] : []));
        return {
            cards, byId, add, starts: ends(2 | 8), ends: ends(1 | 4),
            archetypes: new Map((data.archetypes || []).map(name => [slugOf(name), name])),
            /** [group, [[slug, name, what it's called in that group], ...]] */
            roles: [...ROLES, ['Other', same(...(data.roles || []).filter(name => !ROLES.some(([, names]) => names[name])))]].map(([group, names]) => [group, Object.entries(names).map(([name, short]) => [slugOf(name), name, short])]),
            examples: data.examples.map(ids => ids.map(id => (id ? byId.get(id) : -1))),
            /** The files with the routes from one card to another that aren't here yet; 0 for any card. Ask again when they are. */
            missing(from, to) {
                const files = [...new Set([from, to].filter(id => byId.has(id) && !has(id)).map(fileOf))];
                return files.length || to || !byId.has(from) || found.size || !makes(byId.get(from)).length ? files : [EXTRA_FILE];
            },
            // Of the cards whose files are here
            ways: waysOf,
            /** What leads to a card, or what it leads to: [{ card, ways }], the best way first. */
            to: b => reach(waysTo(b)), from: a => reach(waysFrom(a)), sieve,
            later: laterOf, siftLater, lands: (land, card) => whereSay(land, cards[card]),
            /** Why there's no route from a to b, when a does find it: { reason, name, title, say }. */
            why(a, b) {
                const found = laterOf(a, -1).find(x => x.card === b);
                return found ? { ...found, name: data.later[found.reason], title: LATER[data.later[found.reason]] } : null;
            }
        };
    }

    /**
     * A route from left to right, and under each of its cards the ones that do the same step in the other ways with as
     * many steps. Seats: { card, column, x, y, z, size, main }; wide and high: half of the room it takes. On a tall
     * map it runs down instead, and x and y are stretched by "down", as cards are higher than they are wide.
     */
    function planRoute(ways, at) {
        const { cards, need, needAt } = ways[at], n = cards.length;
        const size = n > 4 ? 0.54 : n > 3 ? 0.6 : 0.68, pitch = [0, 0, 1.9, 1.5, 1.2, 1.02][n], deeper = (n - 1) * 0.07, small = SMALL * RATIO;
        const peers = ways.filter(way => !way.climb && way.cards.length === n);
        const beside = cards.map((card, i) => [...new Set(peers.map(way => way.cards[i]))].filter(c => c !== card).slice(0, MOST_BESIDE));
        const deep = Math.max(need ? 1.5 : 0, ...beside.map(list => list.length));
        const total = ABOVE + size * RATIO + BELOW + deep * (small + GAP), middle = ABOVE + size * RATIO / 2 - total / 2;
        const under = middle + size * RATIO / 2 + BELOW + small / 2;
        const seats = cards.flatMap((card, i) => {
            const x = (i - (n - 1) / 2) * pitch, lift = i % 2 ? -0.12 : 0;
            return [
                { card, column: i, x, y: middle + lift, z: i % 2 ? -deeper : deeper, size, main: true },
                ...beside[i].map((other, k) => ({ card: other, column: i, x, y: under + k * (small + GAP), z: 0.3 - k * 0.2, size: SMALL, main: false }))
            ];
        });
        return {
            seats, peers, wide: Math.max(1.7, (n - 1) / 2 * pitch + size / 2 + 0.12), high: total / 2 + 0.12, down: [1.3, 1], heads: [],
            extra: need ? { say: need, x: seats.find(seat => seat.main && seat.column === needAt).x, y: under, z: 0.3, size: SMALL } : null
        };
    }

    /** One card, and beside it in blocks what leads to it (toward) or what it leads to, by the number of steps. */
    function planLevels(card, levels, toward) {
        const most = Math.min(MOST, Math.max(...levels.map(l => l.list.length))), size = most > 8 ? 0.27 : 0.34, tall = most > 8 ? 5 : 4, high = size * RATIO;
        const big = 0.62, apart = 0.42;
        // The first ones of each block, but always those that the cards one step further go through
        const passed = new Set(), firsts = [...levels].reverse().map(({ list }) => {
            const some = new Set([...new Set([...list.filter(({ card: other }) => passed.has(other)), ...list])].slice(0, MOST)), shown = list.filter(x => some.has(x));
            shown.forEach(({ way }) => passed.add(toward ? way.cards[1] : way.cards[way.cards.length - 2]));
            return shown;
        }).reverse();
        const blocks = levels.map(({ steps, list }, n) => {
            const shown = firsts[n], columns = Math.ceil(shown.length / tall), rows = Math.ceil(shown.length / columns);
            return { steps, total: list.length, shown, columns, rows, width: columns * size + (columns - 1) * GAP, height: rows * high + (rows - 1) * GAP };
        });
        const all = blocks.reduce((sum, b) => sum + b.width + apart, big), away = toward ? 1 : -1;
        let x = away * (all / 2);
        const seats = [{ card, column: 0, x: x - away * big / 2, y: 0, z: 0.1, size: big, main: true }], heads = [];
        x -= away * big;
        blocks.forEach(b => {
            const middle = x - away * (apart + b.width / 2);
            b.shown.forEach(({ card: other, way }, k) => {
                const column = Math.floor(k / b.rows);
                seats.push({
                    card: other, way, column: b.steps, size, main: false, z: 0.14 * Math.sin(k % b.rows * 0.9 + column * 0.8 + b.steps * 2), // a slow wave, so neighbours don't overlap
                    x: middle + (column - (b.columns - 1) / 2) * (size + GAP), y: (k % b.rows - (b.rows - 1) / 2) * (high + GAP)
                });
            });
            heads.push({ x: middle, y: -b.height / 2 - 0.05, z: 0, lines: [stepsSay(b.steps), b.total > b.shown.length ? `${b.shown.length} of ${count(b.total, 'card')}` : count(b.total, 'card')] });
            x -= away * (apart + b.width);
        });
        const highest = Math.max(big * RATIO + BELOW * 2, ...blocks.map(b => b.height));
        return { seats, peers: [], wide: all / 2 + 0.12, high: highest / 2 + 0.34, down: [RATIO, 1 / RATIO], heads, extra: null };
    }

    return { read, planRoute, planLevels, stepsSay, CLIMB, ENDS, SORTS, ATTRIBUTES, TRAITS, PROPS, LISTS, OF_MONSTERS, isOpen, siftText, readSift };
})();
