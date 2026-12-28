/**
 * search-map-routes.js — "Find a route" on the Search map (pages/Search-Map.html): how one card gets you to another in
 * one turn. This file reads the routes and decides where their cards stand; search-map.js draws and lists them.
 *
 * assets/data/search-links/routes.json comes from scripts/build-search-links.js: every route in it was played to the
 * end in the duel engine (scripts/probe-search-routes.mjs), from turn one's opening hand, with cards from tournament
 * top-cut lists. Best routes first.
 *   needs    what a route can need besides its first card; the first one is '': it works on its own
 *   cards    [passcode, name, kind, "FIRE Level 1 Pyro", tops, archetype], most played first
 *   says     sentences from the card texts
 *   steps    [from card, to card, kind of link, sentence]
 *   routes   [need, where the last card ends up, step, step, ...]
 */
window.SearchMapRoutes = (function () {
    'use strict';

    const RATIO = 292 / 200;            // of a card's height to its width
    const MOST = 15;                    // cards of one number of steps that stand on the map; the list has them all
    const MOST_BESIDE = 4;              // other cards for the same step
    const SMALL = 0.3, GAP = 0.07;      // sizes are in the units of a constellation, as in search-map.js
    const ABOVE = 0.22, BELOW = 0.38;   // room for the words over and under a large card

    const push = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };
    const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

    /** Where a card is after it's found. */
    function whereSay(end, card) {
        if (end === 's' && card.line.startsWith('Field ')) return 'in your Field Zone';
        return { h: 'in your hand', f: 'on your field', s: 'in your Spell & Trap Zone', g: 'in your GY', b: 'banished' }[end];
    }

    function read(data) {
        const cards = data.cards.map(([id, name, kind, line, tops, home], i) => ({ i, id, name, kind, line, tops, home }));
        const pairs = new Map(), to = new Map(), from = new Map();
        data.routes.forEach(([need, end, ...steps]) => {
            const links = steps.map(n => data.steps[n]), first = links[0][0], last = links[links.length - 1][1];
            const way = {
                cards: [first, ...links.map(l => l[1])], links: links.map(([, , kind, say]) => ({ kind, say: data.says[say] })),
                need: data.needs[need], end: whereSay(end, cards[last])
            };
            const key = `${first} ${last}`;
            if (!pairs.has(key)) {
                push(to, last, first);
                push(from, first, last);
            }
            push(pairs, key, way);
        });
        const ways = (a, b) => pairs.get(`${a} ${b}`) || [];
        /** What leads to a card, or what it leads to: { steps, list: [{ card, way }] } per number of steps of the best way. */
        const levels = (others, wayOf) => [1, 2, 3].map(steps => ({
            steps, list: others.map(card => ({ card, way: wayOf(card) })).filter(({ way }) => way.links.length === steps)
                .sort((a, b) => !!a.way.need - !!b.way.need || a.card - b.card)
        })).filter(level => level.list.length);
        return {
            cards, byId: new Map(cards.map(c => [c.id, c.i])), ways,
            starts: [...from.keys()].sort((a, b) => a - b), ends: [...to.keys()].sort((a, b) => a - b),
            to: b => levels(to.get(b) || [], a => ways(a, b)[0]),
            from: a => levels(from.get(a) || [], b => ways(a, b)[0])
        };
    }

    /**
     * A route from left to right, and under each of its cards the ones that do the same step in the other ways with as
     * many steps. Seats: { card, column, x, y, z, size, main }; wide and high: half of the room it takes. On a tall
     * map it runs down instead, and x and y are stretched by "down", as cards are higher than they are wide.
     */
    function planRoute(ways, at) {
        const { cards, need } = ways[at], n = cards.length;
        const size = n > 3 ? 0.6 : 0.68, pitch = [0, 0, 1.9, 1.5, 1.2][n], deeper = (n - 1) * 0.07, small = SMALL * RATIO;
        const peers = ways.filter(way => way.cards.length === n);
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
            extra: need ? { say: need, x: seats[0].x, y: under, z: 0.3, size: SMALL } : null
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
            heads.push({ x: middle, y: -b.height / 2 - 0.05, z: 0, lines: [count(b.steps, 'step'), b.total > b.shown.length ? `${b.shown.length} of ${b.total} cards` : count(b.total, 'card')] });
            x -= away * (apart + b.width);
        });
        const highest = Math.max(big * RATIO + BELOW * 2, ...blocks.map(b => b.height));
        return { seats, peers: [], wide: all / 2 + 0.12, high: highest / 2 + 0.34, down: [RATIO, 1 / RATIO], heads, extra: null };
    }

    return { read, planRoute, planLevels };
})();
