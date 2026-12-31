/**
 * search-map-inside.js — the six steps of the Search map (pages/Search-Map.html) in an opened archetype.
 *
 * The step is that of the big map: see search-map-paths.js. The first one, the strict searchers, is the archetype as
 * search-map.js draws it. From the second one on, the other archetypes stand at the sides per step: those this one reaches
 * on the right, those that reach it on the left. One side is on show, and has the cards in between in a column of their
 * own: the constellation slides aside for them. They float a bit closer to the viewer than the constellation, and stay in
 * their column when it's turned. The lines run from the archetype's own cards over those in between to the names. An own
 * card that's in between stays where it is.
 *
 * Up to 900px wide the cards have rows, as always there: the own cards that start a path, then those in between, and the
 * archetypes of the chosen step in the row at the edge. The list beside the map has every path, in words too.
 *
 * A very wide search, "add 1 Field Spell from your Deck to your hand", leads to more than 200 archetypes. Those are one entry,
 * "Any Field Spell", after the names and the cards that lead somewhere in particular. It opens a list of all the cards that
 * the search finds, with the filters of "Find a route" over it: those are in search-map.js, which asks list() for what's in
 * the list. The names at the side are those of the cards that the filters leave, and a card of the list shows the path to it.
 * Some of those cards search too: Madolche Butlerusk finds any Field Spell, and Megaroid City is one that finds a Speedroid
 * card. What they lead to belongs to the entry as well, and in its list they come first, each with the archetypes it leads on to.
 * On the map such an entry has one line, from the card that does the search; the cards that lead on are there once it's opened.
 * On the other side there's an entry for the archetypes that reach this one with such a search, "Find any Field Spell". It
 * opens the cards that do so, each with its archetypes.
 *
 * The paths that go over Polymerization, or over Fusion Deployment, are one entry in the same way: "Via Polymerization". Every
 * one of them goes on with another card, a Fusion Monster of the archetype that it leads to. This entry opens the list of
 * those archetypes from A to Z, each with that card, or with the card that gets Polymerization on the other side.
 *
 * The data comes from scripts/build-search-paths.js, which describes it: assets/data/search-links/paths/archetypes/<slug>.json,
 * loaded with the archetype, and paths/wide/<slug>.json with what the very wide searches find, for when one is opened. The
 * names of those cards are in routes.json, that of "Find a route". At an earlier moment of the time slider, while browsing what finds its cards and on a route
 * there are no steps.
 *
 * window.SearchMapInside(host) returns what search-map.js calls; host is what this file needs of it.
 *
 * Addresses: #blue-eyes/one-bridge is a step, and #blue-eyes the one the big map opens on. #blue-eyes/one-bridge/reached-by
 * has the other side on show, and what's picked comes last: a passcode, or the name of the other archetype. For a very wide
 * search that's #crystal-beast/needs-setup/any-field-spell, then its filter as in the address of a route, and then the passcode
 * of the card that's chosen from its list. For Polymerization it's #lunalight/needs-setup/via-polymerization.
 */
window.SearchMapInside = function (host) {
    'use strict';

    const { stage, side, esc, count, still } = host;
    const STEPS = host.steps.map(s => ({ text: s.ink, ...s })); // text: the same colour where it's written with
    const TITLES = ['It reaches', 'Reached by'], WAYS = ['reaches', 'reached-by']; // out of this archetype, and to it
    const TO = { h: 'to the hand', f: 'to the field', s: 'Set or placed on the field', g: 'to the GY', b: 'banished', e: 'to the Extra Deck', x: 'made from the Extra Deck' };
    const SAYS = ['The strict lines: cards that name what they search, or find 40 cards or fewer.', 'Adds cards with a wide choice.', 'Adds paths with one card in between.', 'Adds paths with two cards in between.', 'Adds paths with three cards in between.', 'Adds paths that one card can’t start alone.'];
    const OWN = 0;              // as in search-map.js: a card of the archetype itself
    const FUSION = 3;           // the kind of a Fusion Monster
    const SETUP = 5;
    const ROW = 24, HEAD = 1.35; // the height of a name at the side, as in the CSS, and that of a step's name in such rows
    const SLIM = 860;           // on a map less wide than this only the side on show has names
    const CLOSER = 0.12;        // how much closer than the constellation the cards in between are, of its distance
    // Room for one, two or three columns of cards in between; where they are, from the names; and how wide a card's name can be
    const COLUMNS = [null, { room: 142, at: [96], most: 112 }, { room: 262, at: [96, 212], most: 112 }, { room: 334, at: [80, 184, 288], most: 98 }];
    const NAMES = 8, CARRIERS = 4; // names and cards listed before "more"
    const STRIP = 30;           // names in the row of a small map
    const FEW = 4;              // archetypes of a very wide search that keep their names, when only so many are left of it

    const $ = id => document.getElementById(id);
    const box = $('sm-paths'), stepBox = $('sm-paths-steps'), say = $('sm-paths-say'), gateBox = $('sm-gates');
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const number = n => n.toLocaleString('en-US');

    let step = host.step();     // the same one as on the big map
    let way = 0, chosen = false; // the side on show, and whether someone chose it
    let sel = null;             // what's picked besides an own card: { type: 'card', id: a place in file.cards }, { type: 'star', id, side } or a very wide search, see openAny()
    let want = null;            // what to pick once it's all there: { slug }, { passcode } or { any, sift, goal }
    let finds = null;           // what the very wide searches find, once it's asked for
    let file = null, failed = false, asked = 0;
    let world = null;           // the cards on the map, once the paths are there too
    let rows = [[], []];        // per side the paths: { side, star, step, via, mids, through, owns, route, more, wide, hub, past }
    let nodeOf = new Map();     // per passcode of its own cards the place on the map
    let foot = 0;               // the room the steps take at the bottom of the map
    let whole = new Set();      // the parts of the list that are unfolded all the way
    let flips = new Map();      // per step of the list whether someone opened or closed it
    let opened = new Set();     // the cards of the list whose names are on show: they start folded away
    let scrolled = null;        // where the list was before something in it was picked

    // ---------- The paths ----------

    const counted = new WeakMap(); // per side its paths up to each step: they're asked for in every picture
    function upTo(on, last = step) {
        const all = rows[on], had = counted.get(all) || [];
        if (!had.length) counted.set(all, had);
        return had[last] || (had[last] = all.filter(r => r.step <= last));
    }
    const card = c => file.cards[c];
    const nameOf = c => card(c)[1];
    const starName = i => host.map().stars[i].name;
    const isOwn = c => nodeOf.has(card(c)[0]);
    /** What a path needs, with the names of its cards: a name once, and "it" after that. */
    const fill = (need, name) => { let before = ''; return need.replace(/\{(\d)\}/g, (_, i) => { const again = i === before; before = i; return again ? 'it' : name(Number(i)); }); };
    const needOf = r => (r.route[0] > 0 ? fill(file.needs[r.route[0]], i => nameOf(r.route[3 + i])) : '');

    // What an entry is of: what a very wide search looks for, or a card that its paths go over, by its place in file.cards
    const isHub = of => typeof of === 'number';
    const labelOf = of => (isHub(of) ? nameOf(of) : of);
    const hubOf = wide => (file ? file.wide.find(of => isHub(of) && nameOf(of) === wide) : undefined);
    const isVia = wide => hubOf(wide) !== undefined;

    /** The paths of the file, for the cards that are on the map. */
    function read() {
        world = host.world();
        nodeOf = new Map(world.nodes.filter(n => n.part === OWN).map(n => [n.card.id, n.id]));
        rows = [file.out, file.in].map((list, on) => list.map(([star, step, via, owns, route, more, wide, at]) => ({
            side: on, star, step, via, route, more, wide: wide === undefined ? '' : labelOf(file.wide[wide]), // "Field Spell", or "Polymerization"
            hub: wide !== undefined && isHub(file.wide[wide]) ? route.indexOf(file.wide[wide], 3) - 3 : -1, // the place of Polymerization in the route
            past: at || 0, // for one that goes on from a card which that search finds, the place of that card in the route
            mids: via.filter(c => !isOwn(c)),
            through: via.filter(isOwn).map(c => nodeOf.get(card(c)[0])), // the ones in between that are its own
            owns: owns.map(c => nodeOf.get(card(c)[0])).filter(i => i !== undefined)
        })).filter(r => r.owns.length));
    }
    const allowed = () => !host.past() && !host.route() && !host.seek();
    const ready = () => !!world && world === host.world() && !!file;
    /** The other archetypes stand there per step. In the first one it's all as it always was. */
    const on = () => step > 0 && ready() && allowed();
    const fits = () => host.stacked() || host.view().H >= 420;
    /** They're on the map too: it has the room. */
    const shows = () => on() && !host.low() && fits();

    /** The side to have on show: the one this step adds the most to. */
    function wayFor(s) {
        const added = [0, 1].map(d => rows[d].filter(r => r.step === s).length), all = [0, 1].map(d => upTo(d, s).length);
        return added[0] + added[1] ? (added[1] > added[0] ? 1 : 0) : all[1] > all[0] ? 1 : 0;
    }

    /** Some paths in two parts: { names: the ones to name, any: [{ wide, rows }] for the very wide searches and Polymerization, the widest first }. */
    function condense(list) {
        const per = new Map();
        list.forEach(r => { if (r.wide) per.set(r.wide, [...(per.get(r.wide) || []), r]); });
        // Those that go on from a found card are named when that card is what's picked, and those over Polymerization when that is
        const isPicked = c => c !== undefined && (sel ? sel.type === 'card' && sel.id === c : isOwn(c) && nodeOf.get(card(c)[0]) === host.picked());
        per.forEach((its, wide) => { if (its.every(r => r.past) || isPicked(hubOf(wide)) || (its.length <= FEW && its.length < upTo(its[0].side).filter(r => r.step === its[0].step && r.wide === wide).length)) per.delete(wide); });
        return { names: list.filter(r => !per.has(r.wide)), any: [...per].map(([wide, its]) => ({ wide, rows: its })).sort((a, b) => b.rows.length - a.rows.length) };
    }
    /** The same, but while the list of a very wide search is open its names stand there by themselves. */
    const split = list => (listing() && list.length && list[0].side === sel.side ? { names: list, any: [] } : condense(list));
    const anyName = (wide, d) => `${isVia(wide) ? 'Via' : d ? 'Find any' : 'Any'} ${wide}`;
    const finderOf = r => (r.past ? r.route[2 + r.past] : r.route.at(-2)); // the card that gets one of the other archetype, or does the very wide search
    const foundOf = r => (r.past ? r.route[3 + r.past] : r.route.at(-1));
    const direct = list => list.filter(r => !r.past);
    /** Of a path over Polymerization: the card after it, or on the other side the one that gets it. Without one it's the first card itself. */
    const besideHub = r => r.route[3 + (r.side ? Math.max(0, r.hub - 1) : r.hub + 1)];

    /**
     * Who carries the paths of one step: a few cards of its own for the searchers, the cards in between for the rest. The very
     * wide searches come last, by themselves: { own, via, need, rows, wide }.
     */
    function carriers(d, s) {
        const { names, any } = condense(rows[d].filter(r => r.step === s));
        return [...carry(names, s), ...any.map(({ wide, rows: its }) => ({ ...carry(direct(its), s)[0], rows: its, wide }))];
    }
    function carry(list, s) {
        const found = [];
        if (s < 2) {
            const left = new Set(list);
            while (left.size) {
                const per = new Map();
                left.forEach(r => r.owns.forEach(o => { if (!per.has(o)) per.set(o, []); per.get(o).push(r); }));
                const [own, its] = [...per].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])[0];
                its.forEach(r => left.delete(r));
                found.push({ own, via: [], need: '', rows: its });
            }
            return found;
        }
        const per = new Map();
        list.forEach(r => {
            const need = needOf(r), key = `${r.via.join()} ${need} ${r.via.length ? '' : r.owns[0]}`;
            if (!per.has(key)) per.set(key, { own: r.owns[0], via: r.via, need, rows: [] });
            per.get(key).rows.push(r);
        });
        return [...per.values()].sort((a, b) => b.rows.length - a.rows.length);
    }

    const uses = (r, i) => r.owns.includes(i) || r.through.includes(i); // of an own card
    const matches = (r, what) => (what.rows ? what.rows.includes(r) : what.type === 'own' ? uses(r, what.id) : what.type === 'card' ? r.side === way && r.via.includes(what.id) : r.star === what.id && r.side === what.side);
    /** What the names at the sides are limited to: the paths of the picked card, or those to what's left in the list of a very wide search. */
    function filterFor(list) {
        if (listing() && list.length && list[0].side === sel.side) return sel.names;
        const own = host.picked(), what = sel && sel.type === 'card' ? sel : own >= 0 ? { type: 'own', id: own } : null;
        const hit = what ? list.filter(r => matches(r, what)) : [];
        return hit.length ? hit : list; // one without a path here changes nothing
    }

    // ---------- What's pointed at or picked ----------

    let quietly = false;        // the focus only comes back to where it was
    let hover = null;           // one of the cards in between or an archetype that's pointed at, as in sel, or an entry of the list
    let pointed = null;         // the same when it's in the list, a moment later: the map has its cards and names then
    let soon = 0;
    /** What's lit now: { type: 'own', id } for a card of its own, { type: 'path' or 'any', id, rows } for an entry of the list or a very wide search, or as in sel. */
    function focus() {
        if (host.chain()) return null;
        if (hover) return hover;
        const hot = host.hovered(), own = host.picked();
        return hot >= 0 ? { type: 'own', id: hot } : sel || (own >= 0 ? { type: 'own', id: own } : null);
    }
    const keyOf = what => (what ? `${what.type} ${what.id} ${what.side} ${what.turn || ''}` : '');

    // ---------- What a very wide search finds ----------

    const PER_LIST = 15;        // cards listed before "Show all", as in the list of a route
    const FINDERS = 3;          // ways to such a search that stand over its list
    const listing = () => !!sel && sel.type === 'any';
    const slugOf = wide => `${isVia(wide) ? 'via' : 'any'}-${window.CardNameSearch.plain(wide).replace(/ /g, '-')}`;
    /** The archetype to have among the names in any case: the picked one, or that of the card that's chosen from the list. */
    const aimed = () => (!sel ? -1 : sel.type === 'star' ? sel.id : listing() ? sel.star : -1);

    /**
     * Opens what a very wide search finds. In sel are then: step and wide, which say which one it is; base, its paths; names,
     * the paths to what the filters leave; rows, the ones that are lit; per, what's left per archetype: { card, n, past }, past
     * for one that the card only leads on to; onward, per card that leads on (its passcode) the paths over it, and others, those of
     * its own very wide searches, which have an entry themselves: [[wide, paths], ...]; list, as
     * listNow() in search-map.js wants it, once it's loaded, and until then text, its filter as in the address; goal, the
     * passcode of the chosen card, or 0, and star, its archetype; turn goes up with every change. For the archetypes that
     * reach this one with such a search there's no list, nor for the paths over Polymerization: those are plain, and all that's
     * there is in base.
     */
    function openAny(d, s, wide, text, goal = 0) {
        const base = rows[d].filter(r => r.step === s && r.wide === wide), key = `${host.map().stars[host.star()].slug}/${slugOf(wide)}`;
        if (way !== d) {
            way = d;
            chosen = true;
        }
        const mine = sel = { type: 'any', id: `${s}:${wide}`, side: d, step: s, wide, base, names: base, rows: base, per: new Map(), onward: new Map(), others: new Map(), key, text: text === undefined ? host.keptSift(key) : text, goal, star: -1, list: null, plain: !!d || isVia(wide), failed: false, at: null, turn: 1 };
        if (mine.plain) return;
        if (finds && host.routes()) {
            fillAny(mine);
            return;
        }
        Promise.all([host.loadRoutes(), finds || host.getJson(`paths/wide/${host.map().stars[host.star()].slug}.json`)]).then(([, data]) => {
            if (sel !== mine) return;
            finds = data;
            fillAny(mine);
            host.changed();
        }).catch(err => {
            if (sel !== mine) return;
            console.warn('Search map:', err);
            mine.failed = true;
            host.changed();
        });
    }
    function fillAny(mine) {
        const { byId } = host.routes(), found = finds.finds.find(([s, wide]) => s === mine.step && wide === mine.wide);
        const reach = (found ? found[2] : []).flatMap(([need, landed, besides, before, ids]) => {
            const ends = direct(mine.base), base = ends.find(r => r.route.slice(3, -1).map(c => card(c)[0]).join() === before.join()) || ends[0], cards = before.map(id => byId.get(id));
            return ids.map(id => byId.get(id)).filter(i => i !== undefined).map(i => ({
                card: i,
                ways: [{ cards: [...cards, i], links: before, need: fill(need, n => cardAt([...cards, i][n]).name), land: landed.at(-1), landed, besides: besides || '', base }]
            }));
        });
        mine.base.filter(r => r.past).forEach(r => { const id = card(foundOf(r))[0]; mine.onward.set(id, [...(mine.onward.get(id) || []), r]); });
        const finders = new Set(direct(mine.base).map(finderOf)), had = new Set(reach.map(x => cardAt(x.card).id));
        rows[0].filter(r => r.step === mine.step && r.wide && r.wide !== mine.wide && !r.past && r.hub < 0).forEach(r => {
            const between = r.route.slice(3, -1), id = between.map((c, i) => (i && finders.has(between[i - 1]) ? card(c)[0] : 0)).find(x => had.has(x));
            if (!id) return;
            const its = mine.others.get(id) || new Map();
            mine.others.set(id, its.set(r.wide, [...(its.get(r.wide) || []), r]));
        });
        mine.others.forEach((its, id) => mine.others.set(id, new Map([...its].sort((a, b) => b[1].length - a[1].length))));
        mine.list = { key: mine.key, reach, sift: host.readSift(mine.text), unfolded: new Set(), every: new Set(), sought: '' };
        mine.alike = new Set(reach.map(x => cardAt(x.card).line)).size < 2; // all of them are a "Field Spell": it needn't be said
        mine.apart = new Set(reach.map(x => x.ways[0].besides)).size > 1; // each needs another card in the Deck
        host.openList(mine.list);
        const { choices, sift } = mine.list; // every path can go through the same cards: then there's nothing to choose
        if ([...choices.through.values()].every(n => n === reach.length)) [choices.through, sift.through] = [new Map(), []];
        if (!reach.some(x => cardAt(x.card).id === mine.goal)) mine.goal = 0;
        sieve();
    }
    const cardAt = i => host.routes().cards[i];
    const homesOf = i => { const { home, archetypes } = cardAt(i); return [...new Set([home, ...archetypes])].filter(Boolean); }; // the archetypes a card is in
    /** Those that have a star on the map, but for the one that's open. */
    const starsOf = i => [...new Set(homesOf(i).map(name => host.map().byName.get(name)))].filter(star => star !== undefined && star !== host.star());
    /** What the filters leave, and which archetypes those cards are of. One that's in reach in fewer steps too is here with this path. */
    function sieve() {
        const { list, base, onward } = sel, ends = direct(base);
        Object.assign(list, host.routes().sieve(list.reach, list.sift));
        sel.per = new Map();
        const names = new Map();
        list.levels.forEach(level => level.list.forEach(({ card: i, way: w }) => starsOf(i).forEach(star => {
            const its = sel.per.get(star);
            if (its) {
                its.n++;
                return;
            }
            sel.per.set(star, { card: i, n: 1 });
            names.set(star, ends.find(r => r.star === star) || { ...w.base, star, more: 0 });
        })));
        list.levels.forEach(level => level.list.forEach(({ card: i }) => (onward.get(cardAt(i).id) || []).forEach(r => {
            if (sel.per.has(r.star)) return;
            sel.per.set(r.star, { card: i, n: 1, past: true });
            names.set(r.star, r);
        })));
        sel.names = [...names.values()];
        aimAt(sel.goal);
    }
    /** The names of a card in the list: its archetypes, and those it leads on to. */
    const leadsTo = id => { const its = starsOf(host.routes().byId.get(id)), on = sel.onward.get(id) || []; return sel.names.filter(r => its.includes(r.star) || on.includes(r)); };
    function aimAt(goal) {
        const lit = goal ? leadsTo(goal) : [];
        Object.assign(sel, { goal, star: lit.length ? lit[0].star : -1, rows: lit.length ? lit : sel.names, turn: sel.turn + 1 });
    }
    /** Shows the path to a card of the list. */
    function choose(goal) {
        if (!sel.goal) sel.at = host.scrolled();
        aimAt(goal);
        unpoint();
        host.tip('');
        host.changed();
    }
    /** From a card back to the list, at that card, or from an archetype to those that find any Field Spell too. False when there's nothing to go back from. */
    function back() {
        if (on() && sel && sel.group) {
            const { id, group } = sel;
            sel = group;
            unpoint();
            host.changed();
            const name = side.querySelector(`[data-in-star="${id}"]`);
            if (name) name.focus({ preventScroll: true });
            return true;
        }
        if (!on() || !listing() || !sel.goal || !sel.list) return false;
        const was = sel.goal;
        aimAt(0);
        unpoint();
        host.changed();
        const row = side.querySelector(`[data-in-goal="${was}"]`);
        if (row) row.focus({ preventScroll: true });
        return true;
    }
    /** The list, for its filters; null while it isn't there. */
    const listNow = () => (on() && listing() && !sel.goal ? sel.list : null);
    const wayTo = goal => sel.list.reach.find(x => cardAt(x.card).id === goal).ways[0];

    // ---------- One line for a very wide search ----------

    let folded = { key: '', of: null, rows: new Set() };
    /**
     * Whether a path only stands for an entry now: "Any Field Spell" has one line, from the card that finds them, whatever those
     * lead on to, and "Find any Field Spell" has one to what it gets. "Via Polymerization" has one that ends at that card, or on
     * the other side goes on from it. When the names are there each path is drawn by itself.
     */
    function isFolded(r) {
        const key = stateKey();
        if (folded.key !== key || folded.of !== rows) {
            const perStep = (list, use) => STEPS.flatMap((_, s) => use(list.filter(x => x.step === s)));
            const named = new Set([0, 1].flatMap(d => perStep(filterFor(upTo(d)), list => split(list).names)));
            const its = [0, 1].flatMap(d => perStep(upTo(d), list => condense(list).any.flatMap(a => a.rows)));
            folded = { key, of: rows, rows: new Set(its.filter(x => !named.has(x) && !(sel && sel.type === 'star' && sel.id === x.star && sel.side === x.side))) };
        }
        return folded.rows.has(r);
    }
    /** The cards in between that a path is drawn over, and those of them that aren't its own. */
    const viaOf = r => (!isFolded(r) ? r.via : r.hub >= 0 ? r.via.slice(0, r.side ? r.route.length - 4 - r.hub : r.hub) : r.side ? [] : r.past ? r.via.slice(0, r.past - 1) : r.via);
    const midsOf = r => (isFolded(r) ? viaOf(r).filter(c => !isOwn(c)) : r.mids);

    // ---------- The names at the sides ----------

    let dots = new Map();       // per name on the map where its star is: { x, y, button, rows, step, side }
    let drawnFor = '';          // what the names were last drawn for
    const stateKey = () => `${step} ${way} ${keyOf(sel)} ${host.picked()}`;

    /** The names that a side has room for: per step a head and some of its archetypes, the most of the chosen step. */
    function column(d, room) {
        const groups = STEPS.map((_, s) => ({ step: s, all: filterFor(upTo(d)).filter(r => r.step === s) })).filter(g => g.all.length)
            .map(g => ({ ...g, ...split(g.all) }));
        // The very wide searches get a part of the room, those of the chosen step first, and then the paths over Polymerization,
        // which are fewer; the others are among "7 more"
        let left = Math.min(room * WIDE_PART, room - groups.reduce((sum, g) => sum + HEAD + (g.names.length ? 2 : 1), 0)); // a name and "7 more" are always there
        groups.forEach(g => { g.any = g.any.map((a, i) => ({ ...a, i, high: linesOf(a) })); });
        [false, true].forEach(via => [...groups].reverse().forEach(g => {
            g.any = g.any.filter(({ wide, high, i }) => {
                if (isVia(wide) !== via) return true;
                const more = ROWS[high] - (i || g.names.length ? 0 : 1); // without names it's there instead of "7 more"
                if (more > Math.max(0, left)) return false;
                left -= more;
                return true;
            });
        }));
        groups.forEach(g => {
            g.hidden = g.all.filter(r => !g.names.includes(r) && !g.any.some(a => a.rows.includes(r)));
        });
        groups.forEach(g => { // the ones a card leads to stand together, the busiest card first
            const by = r => r.via.join() || `own ${r.owns[0]}`, n = new Map();
            g.names.forEach(r => n.set(by(r), (n.get(by(r)) || 0) + 1));
            g.by = by;
            g.sorted = [...g.names].sort((a, b) => n.get(by(b)) - n.get(by(a)) || (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
            g.n = 0;
        });
        const cost = (g, n) => HEAD + (n >= g.names.length && !g.hidden.length ? n : n + 1) + g.any.reduce((sum, a) => sum + ROWS[a.high], 0); // with "+7 more"
        let used = groups.reduce((sum, g) => sum + cost(g, 0), 0);
        const grow = g => {
            const more = cost(g, g.n + 1) - cost(g, g.n);
            if (g.n >= g.names.length || used + more > room) return false;
            g.n++;
            used += more;
            return true;
        };
        for (let i = 0; i < 3; i++) groups.forEach(grow);
        const main = groups.find(g => g.step === step);
        while (main && grow(main));
        while (groups.filter(grow).length);
        return groups.map(({ step: s, all, sorted, any, hidden, by, n }) => {
            let shown = sorted;
            if (n < sorted.length - (hidden.length ? 0 : 1)) {
                // Every card that leads somewhere keeps one name, for as far as there's room
                const seen = new Set(), first = sorted.filter(r => !seen.has(by(r)) && seen.add(by(r))).slice(0, Math.max(1, Math.ceil(n / 2))), take = new Set(first);
                sorted.forEach(r => { if (take.size < n) take.add(r); });
                shown = sorted.filter(r => take.has(r));
            }
            const wanted = aimed() >= 0 && sel.side === d && all.find(r => r.star === aimed()); // one of a very wide search has a name now too
            if (wanted && !shown.includes(wanted)) shown = [...(shown.length < sorted.length || wanted.wide ? shown.slice(0, -1) : shown), wanted];
            if (pointed) { // the others stay where they are
                const free = shown.map((_, i) => i).filter(i => !matches(shown[i], pointed));
                shown = [...shown];
                (pointed.type === 'star' ? all : sorted).filter(r => matches(r, pointed) && !shown.includes(r)).slice(0, free.length).forEach(r => { shown[free.pop()] = r; });
            }
            return { step: s, count: all.length, shown, rest: [...sorted, ...hidden].filter(r => !shown.includes(r)), any };
        });
    }
    const WIDE_PART = 0.4;      // of the room at a side, for the very wide searches
    const ROWS = [0, 1, 1.75, 2.5, 3.3]; // the height of a name in so many lines, as in the CSS
    const BADGE = 11;           // what the number after them is wider than as plain text
    /** How many lines "Any Level 4 or lower Fiend monster 71" takes at the side. */
    function linesOf({ wide, rows: its }) {
        host.setFont(`600 14px ${FONT}`);
        const [first, ...others] = `${anyName(wide, its[0].side)}\u00a0${number(its.length)}`.split(' ');
        let n = 1, line = first;
        others.forEach((word, i, words) => {
            const next = `${line} ${word}`, fits_ = host.widthOf(next) + (i === words.length - 1 ? BADGE : 0) <= sideWidth() - 32;
            if (!fits_) n++;
            line = fits_ ? next : word;
        });
        return Math.min(4, n);
    }
    /** On a small map: the archetypes of the chosen step, or all when it adds none. */
    function strip() {
        const all = filterFor(upTo(way)), added = all.filter(r => r.step === step), list = added.length ? added : all;
        const { names, any } = split(list), [group] = [names].map(all => {
            const n = new Map(), by = r => r.via.join() || `own ${r.owns[0]}`;
            all.forEach(r => n.set(by(r), (n.get(by(r)) || 0) + 1));
            return [...all].sort((a, b) => n.get(by(b)) - n.get(by(a)) || (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
        });
        const picked = aimed() >= 0 && list.find(r => r.star === aimed() && r.side === sel.side);
        const shown = group.length > STRIP + 1 ? group.slice(0, STRIP) : [...group];
        if (picked && !shown.includes(picked)) shown.splice(picked.wide ? shown.length : -1, 1, picked);
        return { step: listing() ? sel.step : added.length ? step : -1, list: [...group, ...any.flatMap(a => a.rows)], shown, rest: group.filter(r => !shown.includes(r)), any };
    }

    const sideWidth = () => { const { W } = host.view(); return W >= 1200 ? 190 : W >= 1000 ? 178 : 160; };
    const slim = () => host.view().W < SLIM;
    const starInk = r => host.map().stars[r.star].ink;
    const starDot = r => `<i style="--ink: ${starInk(r)}"></i>`;

    const anyHtml = ({ wide, rows: its, high = 1 }, s, d) => `
                <button type="button" class="sm-gate-any"${high > 1 ? ` data-lines="${high}"` : ''} data-in-any="${esc(wide)}" data-in-at="${s}" data-in-side="${d}" style="--ink: ${STEPS[s].text}"><i></i><span>${anyName(esc(wide), d)}&nbsp;<b>${number(its.length)}</b></span></button>`;
    function gatesHtml() {
        if (host.stacked()) {
            const { step: s, list, shown, rest, any } = strip(), word = way ? 'reached by' : 'reaches';
            return `<div class="sm-gate-side ${way ? 'is-finder' : 'is-found'}"><p style="--ink: ${s < 0 ? 'var(--cb-text)' : STEPS[s].text}">${s < 0 ? `At this step<br>${list.length ? `${word} ${number(list.length)}` : 'none'}` : `${STEPS[s].name}<br>${word} ${number(list.length)}`}</p>${shown.map(r => `
                <button type="button" data-in-star="${r.star}" data-in-side="${way}">${starDot(r)}<span>${esc(starName(r.star))}</span></button>`).join('')}
                ${rest.length ? `<button type="button" class="sm-gate-more" data-in-more="${s < 0 ? step : s}" data-in-side="${way}">${number(rest.length)} more</button>` : ''}${any.map(a => anyHtml(a, s < 0 ? a.rows[0].step : s, way)).join('')}</div>`;
        }
        const { H } = host.view(), high = H - 74 - foot;
        return [1, 0].map(d => {
            const all = upTo(d), here = d === way;
            if (!all.length) return '';
            const room = (high - 46 - (d ? 0 : Math.max(0, 192 - foot))) / ROW;
            return `<div class="sm-gate-side ${d ? 'is-finder' : 'is-found'}${here ? ' is-way' : ''}">
                <button type="button" class="sm-gate-title" data-in-way="${d}" aria-pressed="${here}">${TITLES[d]} ${number(all.length)}</button>
                ${slim() && !here ? '' : `<div class="sm-gate-names">${column(d, room).map(g => `
                <p style="--ink: ${STEPS[g.step].text}">${STEPS[g.step].name} ${number(g.count)}</p>${g.shown.map(r => `
                <button type="button" data-in-star="${r.star}" data-in-side="${d}">${starDot(r)}<span>${esc(starName(r.star))}</span></button>`).join('')}
                ${g.rest.length ? `<button type="button" class="sm-gate-more" data-in-more="${g.step}" data-in-side="${d}"><i></i><span>${number(g.rest.length)} more</span></button>` : ''}${g.any.map(a => anyHtml(a, g.step, d)).join('')}`).join('')}</div>`}</div>`;
        }).join('');
    }

    /** Draws the names at the sides. What had the focus gets it back. */
    function renderGates() {
        const was = document.activeElement, had = gateBox.contains(was) ? ['inStar', 'inWay', 'inMore', 'inAny'].map(k => [k, was.dataset[k]]).find(([, v]) => v !== undefined) : null, hadSide = had && was.dataset.inSide;
        drawnFor = stateKey();
        gateBox.innerHTML = shows() ? gatesHtml() : '';
        gateBox.style.setProperty('--side', `${sideWidth()}px`);
        const again = had && [...gateBox.querySelectorAll('button')].find(b => b.dataset[had[0]] === had[1] && b.dataset.inSide === hadSide);
        if (again) {
            quietly = true; // it isn't pointed at now
            again.focus({ preventScroll: true });
            quietly = false;
        }
        if (host.stacked() && aimed() >= 0) {
            const mine = gateBox.querySelector(`[data-in-star="${aimed()}"]`), row = mine && mine.parentElement;
            if (row) row.scrollLeft = Math.max(0, mine.offsetLeft - row.clientWidth / 2 + mine.offsetWidth / 2);
        }
        place();
        arrange();
    }
    /** Only the names that are other ones now, for what's pointed at in the list. */
    function swapNames() {
        const next = document.createElement('div');
        next.innerHTML = gatesHtml();
        const names = [gateBox, next].map(x => [...x.querySelectorAll('[data-in-star]')]);
        if (names[0].length !== names[1].length) {
            renderGates();
            return;
        }
        names[0].forEach((button, i) => { if (button.dataset.inStar !== names[1][i].dataset.inStar) button.replaceWith(names[1][i]); });
        place();
        arrange();
    }
    const anyKey = (d, s, wide) => `a${d}:${s}:${wide}`;
    /** Looks up where the stars of the names are, for the lines. */
    function place() {
        dots = new Map();
        if (!shows()) return;
        const at = $('sm-sky').getBoundingClientRect();
        gateBox.querySelectorAll('[data-in-star], [data-in-more], [data-in-any]').forEach(button => {
            const { inStar, inMore, inAny, inAt, inSide } = button.dataset, d = Number(inSide), dot = button.querySelector('i'), b = (dot && dot.offsetWidth ? dot : button).getBoundingClientRect();
            const s = Number(inMore), all = inStar === undefined && host.stacked() ? strip() : null;
            dots.set(inStar !== undefined ? `g${d}:${inStar}` : inAny !== undefined ? anyKey(d, inAt, inAny) : `m${d}:${s}`, {
                button, side: d, x: b.left - at.left + b.width / 2, y: b.top - at.top + b.height / 2,
                rows: inStar !== undefined ? (listing() && d === sel.side ? sel.names : rows[d]).filter(r => r.star === Number(inStar)) : inAny !== undefined ? (all ? all.list : filterFor(upTo(d)).filter(r => r.step === Number(inAt))).filter(r => r.wide === inAny) : all ? all.rest : filterFor(upTo(d)).filter(r => r.step === s)
            });
        });
        // "+7 more" stands for the ones that aren't there, and so does "Any Field Spell"
        dots.forEach((dot, key) => { if (key[0] !== 'g') dot.rows = dot.rows.filter(r => !dots.has(`g${dot.side}:${r.star}`) && (key[0] === 'a' || !dots.has(anyKey(dot.side, r.step, r.wide)))); });
        litFor = null;
    }

    // ---------- The cards in between ----------

    let items = new Map();      // { c: its place in file.cards, i: which one from here, rows, seat: { x, y, w, most }, now, slot, at, box, show }
    let rest = [];              // per column the ones there's no room for: { cards, seat, now, ... }
    let kept = [];              // where they stood before something was picked: they don't jump about then
    let laid = [];              // and before something in the list was pointed at
    let home = null;            // the camera's place that the seats are for

    /** The paths that are drawn over cards in between: on a small map only those of the row. */
    function flow() {
        if (!host.stacked()) return upTo(way);
        const { list } = strip();
        if (listing()) return sel.rows.length ? sel.rows : sel.base;
        return sel && sel.type === 'star' ? list.filter(r => r.star === sel.id) : list;
    }
    /** The cards in between that are needed now, each with its paths. */
    function between(list) {
        const found = new Map(), seen = new Set(), small = host.stacked();
        list.forEach(r => midsOf(r).forEach((c, i) => {
            const key = small ? `b:${c}` : `b${i}:${c}`; // a row has a card only once
            if (small && !found.has(key) && seen.has(c)) return;
            seen.add(c);
            if (!found.has(key)) found.set(key, { key, c, i, rows: [] });
            found.get(key).rows.push(r);
        }));
        return [...found.values()];
    }
    function itemFor({ key, c, i, rows: its }) {
        let item = items.get(key);
        if (!item) {
            const [id, name, kind] = card(c);
            items.set(key, item = { key, c, i, card: { id, name, kind }, seat: null, slot: null, now: null, at: null, box: null });
        }
        const n = upTo(way).filter(r => (host.stacked() ? r.mids.includes(c) : r.mids[i] === c)).length; // also of the paths that have no line of their own
        return Object.assign(item, { rows: its, n, step: Math.min(...its.map(r => r.step)), fresh: step === SETUP || its.some(r => r.step === step) });
    }
    const depths = new WeakMap();
    /** How many columns there are. */
    function deep(list) {
        if (!depths.has(list)) depths.set(list, Math.max(0, ...list.map(r => r.mids.length)));
        return depths.get(list);
    }
    const scale = () => { const { W, H } = host.view(); return clamp(Math.min(W / 1060, H / 840), 0.9, 1.3); };

    /** Gives the cards in between their places beside the names, and works out the lines. */
    function arrange() {
        const small = host.stacked();
        items.forEach(item => { item.seat = null; if (!small) item.slot = null; });
        rest = rest.map(r => ({ ...r, seat: null }));
        if (!shows()) {
            litFor = null;
            return;
        }
        home = host.home();
        if (!small) seats();
        litFor = null; // the lines are worked out again
        const pile = rest.filter(r => r.seat).flatMap(r => r.cards.slice(0, 3)).map(card);
        host.want([...[...items.values()].filter(x => x.seat || x.slot).map(x => x.card), ...pile.map(([id, name, kind]) => ({ id, name, kind }))]);
        host.wake();
    }
    function seats() {
        const { H } = host.view(), list = upTo(way), all = between(list), k = scale(), { at: columns, most: wide } = COLUMNS[deep(list) || 1];
        const top = 74, floor = H - foot - 8, columnX = dotX(way);
        const picked = sel || (host.picked() >= 0 ? { type: 'own', id: host.picked() } : null);
        /** On how many of its paths a card is; the most for the card itself. */
        const pathsOf = (b, what) => (!what ? 0 : what.type === 'card' && what.id === b.c ? 1e4 : b.rows.filter(r => (what.base ? what.base.includes(r) : matches(r, what))).length);
        const fresh = b => b.rows.filter(r => r.step === step).length;
        columns.forEach((_, i) => {
            const here = all.filter(b => b.i === i).map(b => ({ ...b, hot: pathsOf(b, pointed) * 1e5 + pathsOf(b, picked) })).sort((a, b) => b.hot - a.hot || fresh(b) - fresh(a) || b.rows.length - a.rows.length || a.c - b.c);
            if (!here.length) return;
            const most = Math.max(2, Math.floor((floor - top - 40) / (128 * k))), keep = here.length > most ? here.slice(0, most - 1) : here, left = here.slice(keep.length);
            const beside = b => { // the height of the names it leads to
                const ys = b.rows.map(r => dots.get(`g${way}:${r.star}`) || dots.get(anyKey(way, r.step, r.wide)) || dots.get(`m${way}:${r.step}`)).filter(Boolean).map(d => d.y);
                return ys.length ? ys.reduce((a, y) => a + y, 0) / ys.length : (top + floor) / 2;
            };
            const cells = keep.map((b, n) => ({ id: b.key, item: itemFor(b), w: ((n === 0 && b.rows.length > 1) || b.rows.length > 4 ? 60 : 46) * k, y: beside(b) }));
            if (left.length) cells.push({ id: 'rest', left, w: 34 * k, y: floor });
            const tall = c => c.w * 1.46 + (c.left ? 32 : 60);
            cells.sort((a, b) => a.y - b.y);
            let y = top;
            cells.forEach(c => {
                c.top = Math.max(y, c.y - c.w * 0.73);
                y = c.top + tall(c) + 6;
            });
            let end = floor;
            [...cells].reverse().forEach(c => {
                c.top = Math.max(top, Math.min(c.top, end - tall(c)));
                end = c.top - 4;
            });
            cells.forEach(c => { c.y = c.top + c.w * 0.73; });
            // Picking or pointing moves none of them: those that come out of the pile for it take the places of the ones that go in
            const sign = `${host.star()} ${step} ${way} ${host.view().W} ${H}`, was = pointed ? laid[i] : picked ? kept[i] : null;
            if (was && was.sign === sign && Math.abs(was.foot - foot) < 8 && was.at.size === cells.length) { // the steps can get a bit less high once their font is there
                const free = [...was.at].filter(([id]) => !cells.some(c => c.id === id)).map(([, place]) => place).sort((a, b) => a.y - b.y);
                cells.forEach(c => {
                    const old = was.at.get(c.id), place = old || free.shift();
                    c.y = place.y;
                    c.w = old ? old.w : Math.min(c.w, place.w);
                });
            }
            if (!pointed) laid[i] = { sign, foot, at: new Map(cells.map(({ id, y, w }) => [id, { y, w }])) };
            if (!pointed && !picked) kept[i] = laid[i];
            const x = columnX + (way ? 1 : -1) * columns[columns.length - 1 - i] * k;
            cells.forEach(c => {
                const seat = { x, y: c.y, w: c.w, most: wide * k };
                if (c.item) c.item.seat = seat;
                else rest[i] = { ...(rest[i] || { now: null }), key: `r${i}`, i, cards: c.left.map(b => b.c), rows: [...new Set(c.left.flatMap(b => b.rows))], short: columns.length > 2, seat };
            });
        });
    }
    /** Where the stars of the names at a side are, from left to right. */
    function dotX(d) {
        const dot = [...dots.values()].find(x => x.side === d);
        return dot ? dot.x : d ? sideWidth() + 3 : host.view().W - sideWidth() - 3;
    }

    /** The room for the constellation, or null when it has all of it. */
    function room() {
        if (!shows()) return null;
        const top = 0, small = host.stacked();
        if (small) return host.chain() ? { left: 0, right: 0, top, bottom: foot } : { left: 0, right: 0, top: way ? host.rowHeight : 0, bottom: foot + (way ? 0 : host.rowHeight) };
        const list = upTo(way), k = scale(), names = sideWidth() + 3, columns = COLUMNS[deep(list)], beside = names + (columns ? columns.room * k : 24);
        const other = slim() ? 14 : upTo(1 - way).length ? names + 24 : 40;
        return { left: way ? beside : other, right: way ? other : beside, top, bottom: foot };
    }

    /** The rows of a small map, from what finds to what's found: own cards by their place on the map, those in between as -1, -2 ... */
    let seated = [];
    function layers(most) {
        const list = flow(), has = new Map(), place = new Map(), put = (level, id) => {
            if (place.has(id)) return;
            place.set(id, level);
            if (!has.has(level)) has.set(level, []);
            has.get(level).push(id);
        };
        const n = new Map(), add = id => n.set(id, (n.get(id) || 0) + 1);
        items.forEach(item => { item.slot = null; });
        const all = between(list);
        seated = all.map(itemFor);
        const idOf = c => (isOwn(c) ? nodeOf.get(card(c)[0]) : -1 - seated.findIndex(x => x.c === c));
        const starts = r => r.owns.slice(0, sel || host.picked() >= 0 ? 8 : 3);
        list.forEach(r => {
            starts(r).forEach(add);
            viaOf(r).forEach(c => add(idOf(c)));
        });
        list.forEach(r => {
            starts(r).forEach(id => put(0, id));
            viaOf(r).forEach((c, i) => put(i + 1, idOf(c)));
        });
        const own = host.picked();
        if (own >= 0) put(0, own);
        const levels = [...has].sort((a, b) => (way ? b[0] - a[0] : a[0] - b[0])).map(([, ids]) => {
            const sorted = ids.sort((a, b) => (b === own) - (a === own) || n.get(b) - n.get(a));
            return { ids: sorted.slice(0, most), more: Math.max(0, sorted.length - most) };
        });
        return levels;
    }

    // ---------- Drawing ----------

    let lines = new Map();      // { a, b, step, n, lit, hot, side, alpha, to, width }
    let litFor = null;          // what the lines are worked out for
    let starts = new Map();     // its own cards that start a path of this step or are in between, or on one that's lit: { n: how many, step }
    let litNodes = null, litItems = new Set(), linkLight = 1;

    const stopKey = (c, i) => {
        if (isOwn(c)) return `n${nodeOf.get(card(c)[0])}`;
        const key = host.stacked() ? `b:${c}` : `b${i}:${c}`, item = items.get(key);
        return item && (item.seat || item.slot) ? key : rest[i] && rest[i].seat ? `r${i}` : '';
    };
    /** Works out which lines there are, and what's lit, for what's pointed at or picked. */
    function relight() {
        const what = focus(), quiet = !!host.chain(), key = `${keyOf(what)} ${quiet}`;
        if (key === litFor) return;
        litFor = key;
        const found = new Map(), list = flow(), spread = list.some(r => r.mids.length);
        starts = new Map();
        litItems = new Set();
        const nodes = new Set();
        const join = (a, b, r, share, isLit) => {
            if (!a || !b || a === b) return;
            const id = `${a}|${b}`, had = found.get(id), hot = r.step === step;
            if (had) {
                had.n += share;
                had.lit = had.lit || isLit;
                had.hot = had.hot || hot;
                had.step = Math.min(had.step, r.step);
            } else found.set(id, { a, b, side: r.side, step: r.step, n: share, lit: isLit, hot });
        };
        dots.forEach((dot, end) => dot.rows.forEach(r => {
            const isLit = !!what && matches(r, what), here = r.side === way;
            let i = 0;
            const stops = here ? viaOf(r).map(c => stopKey(c, isOwn(c) ? 0 : i++)) : [];
            if (stops.some(s => !s)) return;
            const owns = what && what.type === 'own' && r.owns.includes(what.id) ? [what.id] : r.owns.slice(0, isLit && (what.type === 'star' || what.rows) ? 10 : stops.length ? 6 : 2);
            const path = [...stops, end], share = 1 / dot.rows.length;
            const mark = o => { if (isLit || (!what && r.step === step && here)) starts.set(o, { n: (starts.has(o) ? starts.get(o).n : 0) + 1, step: r.step }); };
            viaOf(r).filter(isOwn).forEach(c => mark(nodeOf.get(card(c)[0])));
            owns.forEach(o => {
                join(`n${o}`, path[0], r, share, isLit);
                mark(o);
                if (isLit) nodes.add(o);
            });
            path.slice(1).forEach((p, n) => join(path[n], p, r, share, isLit));
            if (isLit) stops.forEach(s => (s[0] === 'n' ? nodes.add(Number(s.slice(1))) : litItems.add(s)));
        }));
        if (what && what.type === 'card') items.forEach(item => { if (item.c === what.id) litItems.add(item.key); });
        if (what && what.base && !what.rows.length && what.list && what.list.total) { // none of the cards that are left is in an archetype
            const [r] = what.base;
            r.owns.slice(0, 10).forEach(o => nodes.add(o));
            r.via.forEach(c => { if (isOwn(c)) nodes.add(nodeOf.get(card(c)[0])); else items.forEach(item => { if (item.c === c) litItems.add(item.key); }); });
        }
        litNodes = what && what.type !== 'own' ? nodes : null;
        linkLight = step >= 2 && !what ? 0.5 : 1;
        lines.forEach(l => { l.to = 0; });
        found.forEach((l, id) => {
            const was = lines.get(id), to = quiet ? 0.03 : what ? (l.lit ? 0.95 : 0.05) : l.hot ? (spread && l.side !== way ? 0.26 : 0.6) : 0.16;
            lines.set(id, { alpha: 0, ...was, ...l, to, width: clamp(0.9 + 0.35 * Math.sqrt(l.n), 1, 2.6) + (l.lit ? 0.8 : 0) });
        });
        dots.forEach(({ button, rows: its, side: d }) => {
            button.classList.toggle('is-dim', quiet || (!!what && !its.some(r => matches(r, what))));
            button.classList.toggle('is-on', aimed() >= 0 && button.dataset.inStar === String(aimed()) && sel.side === d);
            button.classList.toggle('is-soft', !what && !quiet && its.every(r => r.step !== step));
        });
    }

    /** Where a card in between is on the canvas: at its seat as the camera first saw it, a bit closer than the constellation. */
    function spot(now, o) {
        const { cam, focal } = host.view(), lift = host.stacked() ? 0 : home.d * CLOSER, far = home.d - lift;
        const x = home.x - cam.x, y = home.y - cam.y, z = home.z - cam.z; // of what the camera looked at then
        const across = x * o.cy + z * o.sy, depth = z * o.cy - x * o.sy, up = y * o.cp - depth * o.sp, away = y * o.sp + depth * o.cp + cam.d - lift;
        if (away < 0.05) return null;
        const k = focal / away, by = far / focal;
        const swing = host.stacked() ? 0 : clamp(o.sy * lift * 0.5 * k, -9, 9); // it's closer, so it moves a little with the turning
        return { x: o.mx + (across + (now.x - home.mx) * by) * k - swing, y: o.my + (up + (now.y - home.my) * by) * k, w: now.w * by * k, clear: clamp((away - 0.45) / 0.6, 0, 1) };
    }
    /** Moves everything on towards where it's meant to be; before the cards are drawn. */
    function pass(o, ms, bloom) {
        const part = still.matches ? 1 : 1 - Math.exp(-ms / 150), quick = still.matches ? 1 : 1 - Math.exp(-ms / 90), small = host.stacked(), { W, H } = host.view();
        if (shows()) relight();
        else {
            lines.forEach(l => { l.to = 0; });
            items.forEach(item => { item.seat = item.slot = null; });
            starts = new Map();
            litNodes = null;
            linkLight = 1;
        }
        const go = (thing, seat) => {
            if (!seat) {
                if (thing.now) thing.now.show *= 1 - quick;
                return;
            }
            if (!thing.now || thing.now.show < 0.02) { // it comes out of the card that leads to it
                const start = thing.rows && thing.rows[0].owns.map(i => world.nodes[i]).find(n => n && n.at);
                thing.now = { x: seat.x, y: seat.y, w: seat.w, show: 0 };
                if (start && !still.matches) Object.assign(thing.now, { x: start.at.x, y: start.at.y, w: seat.w * 0.45 });
            }
            ['x', 'y', 'w'].forEach(k => { thing.now[k] += (seat[k] - thing.now[k]) * part; });
            thing.now.show += (1 - thing.now.show) * part;
        };
        const unit = small ? host.rowsHalf / (W / 2) : 1;
        items.forEach(item => {
            const s = item.slot;
            go(item, small ? s && !host.chain() && { x: home.mx + s.x / unit, y: home.my + s.y / unit, w: s.w / unit } : item.seat);
            if (!item.seat && !item.slot && (!item.now || item.now.show < 0.02)) items.delete(item.key);
        });
        rest.forEach(r => go(r, r.seat));
        [...items.values(), ...rest.filter(Boolean)].forEach(x => {
            x.at = home && x.now && x.now.show > 0.02 && bloom > 0 ? spot(x.now, o) : null;
            if (x.at && (x.at.x < -200 || x.at.x > W + 200 || x.at.y < -200 || x.at.y > H + 200)) x.at = null;
            if (!x.at) x.box = null;
        });
        lines.forEach((l, id) => {
            l.alpha += (l.to - l.alpha) * (l.to ? part : quick);
            if (!l.to && l.alpha < 0.01) lines.delete(id);
        });
    }

    /** One end of a line: the middle of what's there and half its size. */
    function endOf(key) {
        if (key[0] === 'n') {
            const n = world.nodes[key.slice(1)];
            return n && n.at ? { x: n.at.x, y: n.at.y, half: n.wide * n.at.scale / 2, show: n.clear, card: true } : null;
        }
        if ('gma'.includes(key[0])) {
            const d = dots.get(key), { W } = host.view();
            return d && d.x > 0 && d.x < W ? { x: d.x, y: d.y, half: 5, show: host.gateFade(), card: false } : null;
        }
        const it = key[0] === 'r' ? rest[key.slice(1)] : items.get(key);
        return it && it.at ? { x: it.at.x, y: it.at.y, half: it.at.w / 2 * (key[0] === 'r' ? 2.1 : 1), show: it.now.show * it.at.clear, card: true } : null;
    }
    /** Draws the lines, each bent twice so it leaves and arrives straight. */
    function drawLines(time, bloom) {
        const pen = host.pen(), small = host.stacked(), sparks = [];
        [...lines.values()].sort((a, b) => a.alpha - b.alpha).forEach(l => {
            const from = endOf(l.a), to = endOf(l.b);
            if (!from || !to) return;
            const alpha = l.alpha * bloom * Math.min(from.show, to.show), { ink } = STEPS[l.step];
            if (alpha < 0.01) return;
            let a, b, c, e;
            if (small) {
                const d = to.y > from.y ? 1 : -1, tall = end => (end.card ? end.half * 1.46 : 18), under = d > 0 && from.card ? 18 : 0;
                a = { x: from.x, y: from.y + d * (tall(from) + under) };
                b = { x: to.x, y: to.y - d * (tall(to) + (d < 0 && to.card ? 18 : 0)) };
                const bend = (b.y - a.y) * 0.45;
                c = { x: a.x, y: a.y + bend };
                e = { x: b.x, y: b.y - bend };
            } else {
                const d = to.x > from.x ? 1 : -1;
                a = { x: from.x + d * from.half, y: from.y };
                b = { x: to.x - d * to.half, y: to.y };
                const bend = Math.max(12, Math.abs(b.x - a.x) * 0.3) * d;
                c = { x: a.x + bend, y: a.y };
                e = { x: b.x - bend, y: b.y };
            }
            const mid = { x: (c.x + e.x) / 2, y: (c.y + e.y) / 2 }, style = { width: l.width, dashed: l.step === SETUP };
            pen.line(style, ink, alpha, a, c, mid);
            pen.line(style, ink, alpha, mid, e, b);
            if (l.alpha > 0.4 && sparks.length < 60) sparks.push({ a, c, mid, e, b, alpha, lit: l.lit, n: sparks.length, back: l.side === 1 });
        });
        if (still.matches) return;
        // From the card that starts the path to what it gets
        sparks.forEach(({ a, c, mid, e, b, alpha, lit, n, back }) => {
            const t = (time / (lit ? 2000 : 4000) + n * 0.618) % 1, u = back ? 1 - t : t;
            const p = u < 0.5 ? host.onCurve(a, c, mid, u * 2) : host.onCurve(mid, e, b, u * 2 - 1);
            host.spark(p.x, p.y, lit ? 7 : 5, '#dfe5ff', Math.sin(Math.PI * t) * Math.min(1, alpha * 1.3));
        });
    }

    const EDGE = {};
    /** An outline in a step's colour: the pen only has white ones. */
    function outline(ink, x, y, w, h, alpha, width = 2) {
        const pen = host.pen(), by = width / 2, style = EDGE[width] = EDGE[width] || { width, dashed: false };
        const [l, t, r, b] = [x - by, y - by, x + w + by, y + h + by];
        [[l - by, t, r + by, t], [r, t, r, b], [r + by, b, l - by, b], [l, b, l, t]].forEach(([x1, y1, x2, y2]) => pen.line(style, ink, alpha, { x: x1, y: y1 }, null, { x: x2, y: y2 }));
    }
    /** Around an own card that starts a path of this step, or is in between. */
    function ring(n, bloom) {
        if (n.box && starts.has(n.id) && !host.chain()) outline(STEPS[starts.get(n.id).step].ink, n.box.x, n.box.y, n.box.w, n.box.h, bloom * 0.95);
    }

    const FONT = 'Inter, sans-serif';
    /** A name in two lines at most. */
    function wrap(text, room) {
        const out = [''];
        text.split(' ').forEach(word => {
            const next = out.at(-1) ? `${out.at(-1)} ${word}` : word;
            if (host.widthOf(next) <= room || !out.at(-1)) out[out.length - 1] = next;
            else out.push(word);
        });
        return out.length > 2 ? [out[0], host.shorten(out.slice(1).join(' '), room)] : out.map(line => host.shorten(line, room));
    }
    function write(line, x, y, ink) {
        const { cx } = host;
        cx.lineJoin = 'round';
        cx.lineWidth = 4;
        cx.strokeStyle = '#070b17';
        cx.strokeText(line, x, y);
        cx.fillStyle = ink;
        cx.fillText(line, x, y);
        host.wrote();
    }
    /** Draws the cards in between, over everything else. */
    function drawItems(bloom) {
        const pen = host.pen(), { cx } = host, small = host.stacked(), what = focus(), quiet = !!host.chain();
        const ratio = host.ratio;
        rest.forEach(r => {
            if (!r.at) return;
            const { x, y, w, clear } = r.at, h = w * ratio, alpha = r.now.show * clear * bloom, lit = !what || r.rows.some(p => matches(p, what));
            r.cards.slice(0, 3).forEach((c, n) => {
                const [id, name, kind] = card(c);
                pen.card(host.look({ id, name, kind }), x + (n - 1) * w * 0.55 - w / 2, y - h / 2, w, h, alpha, quiet || !lit ? 0.25 : 1, 0);
            });
            r.box = { x: x - w * 1.1, y: y - h / 2, w: w * 2.2, h: h + 22 };
        });
        const all = [...items.values()].filter(x => x.at);
        all.forEach(item => {
            const { x, y, clear } = item.at, on = !!what && what.type === 'card' && what.id === item.c, w = item.at.w * (on && !small ? 1.08 : 1), h = w * ratio;
            const alpha = item.now.show * clear * bloom, lit = quiet ? false : what ? litItems.has(item.key) : true, { ink } = STEPS[item.step];
            item.bright = quiet || !lit ? 0.25 : item.fresh || what ? 1 : 0.6;
            if (item.bright > 0.5) pen.glow(ink, x, y, w * 1.75, alpha * 0.55);
            pen.card(host.look(item.card), x - w / 2, y - h / 2, w, h, alpha, item.bright, on ? 3 : 0);
            if (!on) outline(ink, x - w / 2, y - h / 2, w, h, alpha * item.bright);
            item.box = { x: x - w / 2, y: y - h / 2, w, h };
        });
        if (bloom < 1) return;
        cx.textAlign = 'center';
        cx.textBaseline = 'top';
        all.forEach(item => {
            const { x, y, w, h } = item.box, mid = x + w / 2;
            cx.globalAlpha = item.now.show * item.at.clear * Math.max(0.4, item.bright);
            if (small) {
                host.setFont(`600 12px ${FONT}`);
                const space = item.slot ? item.slot.space * item.at.w / item.slot.w : 0;
                if (item.slot && item.slot.more) {
                    cx.textAlign = 'left';
                    write(`+${item.slot.more}`, x + w + 5, y + h / 2 - 6, '#eef2fb');
                    cx.textAlign = 'center';
                }
                if (space >= 68) write(host.shorten(item.card.name, space - 6), mid, y + h + 3, '#eef2fb');
                return;
            }
            host.setFont(`600 13px ${FONT}`);
            const names = wrap(item.card.name, item.seat ? item.seat.most : 112), { n } = item;
            names.forEach((line, i) => write(line, mid, y + h + 6 + i * 16, '#ffffff'));
            host.setFont(`500 13px ${FONT}`);
            write(way ? `carries ${n}` : `leads to ${n}`, mid, y + h + 6 + names.length * 16, '#c3cddc');
            item.box = { x: mid - Math.max(w, 104) / 2, y, w: Math.max(w, 104), h: h + 10 + names.length * 16 + 16 };
        });
        rest.forEach(r => {
            if (!r.at) return;
            cx.globalAlpha = r.now.show * r.at.clear * (quiet ? 0.4 : 1);
            host.setFont(`600 13px ${FONT}`);
            write(r.short ? `+${number(r.cards.length)} more` : `+${count(r.cards.length, 'more card')}`, r.at.x, r.at.y + r.at.w * ratio / 2 + 6, '#dbe2ec');
        });
    }

    /** Its own cards whose names stand on the map: the ones on the most of this step's paths. */
    function named() {
        const main = [...starts].sort((a, b) => b[1].n - a[1].n).map(([i]) => i);
        return shows() && !focus() && !host.chain() ? main.slice(0, main.length <= 3 ? 3 : 1) : [];
    }

    // The stars in the back that the archetype is linked with in this step are a bit brighter
    let warmAt = new Set();
    const warmth = new Map();   // how far each of them is
    function warm(i) {
        const was = warmth.get(i) || 0, to = warmAt.has(i) ? 1 : 0;
        if (!was && !to) return 0;
        const now = still.matches ? to : was + (to - was) * 0.06;
        if (now < 0.01) warmth.delete(i);
        else warmth.set(i, now);
        return now;
    }

    // ---------- The steps under the map ----------

    /** The sentence under the steps. */
    function sentence() {
        const name = starName(host.star());
        if (failed) return 'The paths could not be loaded. Open the archetype again to try once more.';
        if (!ready()) return 'Loading the paths…';
        if (sel) {
            const [title, text] = tipFor(sel);
            return `${title}: ${text}.`;
        }
        if (!step) return SAYS[0];
        const added = [0, 1].map(d => rows[d].filter(r => r.step === step));
        if (!added[0].length && !added[1].length) return `${SAYS[step]} ${name} has none.`;
        const [top] = carriers(way, step).sort((a, b) => b.rows.length - a.rows.length), lead = !top || added[way].length < 2 ? '' : top.via.length ? nameOf(top.via[0]) : world.nodes[top.own].card.name;
        const n = lead ? added[way].filter(r => (top.via.length ? r.via.includes(top.via[0]) : r.owns.includes(top.own))).length : 0;
        const over = top && top.wide ? `, ${top.rows.length === added[way].length ? 'all' : number(top.rows.length)} of them ${isVia(top.wide) ? `over ${top.wide}` : way ? `by finding any ${top.wide}` : `because ${nameOf(finderOf(top.rows[0]))} finds any ${top.wide}`}` : n > 1 ? `, ${n === added[way].length ? 'all' : n} of them ${top.via.length ? 'over' : way ? 'by getting' : 'with'} ${lead}` : '';
        const [out, into] = added.map(l => l.length), more = m => `${m ? number(m) : 'no'} more ${m === 1 ? 'archetype' : 'archetypes'}`, first = text => text[0].toUpperCase() + text.slice(1);
        return `${SAYS[step]} ${way ? `${first(more(into))} ${into === 1 ? 'reaches' : 'reach'} ${name}${over}.${out ? ` It reaches ${number(out)} more.` : ''}` : `${name} reaches ${more(out)}${over}.${into ? ` ${number(into)} more ${into === 1 ? 'reaches' : 'reach'} it.` : ''}`}`;
    }
    /** Shows the steps, or hides them where they have no business. */
    function renderBox() {
        const there = host.star() >= 0 && allowed() && !host.low() && fits();
        box.hidden = !there;
        stage.classList.remove('has-paths'); // that's for the big map
        stage.classList.toggle('has-steps', there);
        if (there) {
            stepBox.innerHTML = STEPS.map((s, i) => `<button type="button" data-paths-step="${i}" aria-pressed="${i === step}"${ready() ? '' : ' disabled'}${i <= step ? ' class="is-in"' : ''} style="--ink: ${s.ink}">
                <span>${s.label}</span><b>${ready() ? number(upTo(0, i).length + upTo(1, i).length) : '…'}</b></button>`).join('');
            const text = sentence();
            if (say.textContent !== text) say.textContent = text;
        }
        foot = there ? Math.max(0, host.view().H - box.offsetTop) + (host.stacked() ? 2 : 8) : 0;
        stage.style.setProperty('--foot', `${foot}px`);
    }
    stepBox.addEventListener('click', e => {
        const button = e.target.closest('[data-paths-step]');
        if (!button || host.star() < 0 || !ready()) return;
        setStep(Number(button.dataset.pathsStep));
        stepBox.children[step].focus({ preventScroll: true });
    });

    // ---------- Choosing ----------

    function setStep(to) {
        step = to;
        host.setStep(to);
        const added = [0, 1].map(d => rows[d].some(r => r.step === step));
        way = !chosen ? wayFor(step) : !added[way] && added[1 - way] ? 1 - way : way;
        afresh();
    }
    function setWay(to) {
        chosen = true;
        way = to;
        afresh();
    }
    /** Another step or side: nothing is picked, and the list is where it was unless it had something else. */
    function afresh() {
        const had = !!sel || host.picked() >= 0, was = host.scrolled();
        whole = new Set();
        flips = new Map();
        opened = new Set();
        scrolled = null;
        host.unpick();
        if (!had) host.scrollTo(was);
    }
    /** The other archetypes of this step. */
    function stars() { warmAt = new Set(on() ? [...upTo(0), ...upTo(1)].map(r => r.star) : []); }
    /** Picks a card in between or another archetype; a second time unpicks it. */
    function select(what) {
        if (sel && keyOf(sel) === keyOf(what)) {
            host.unpick();
            return;
        }
        if (!sel && host.picked() < 0) scrolled = host.scrolled();
        host.drop();
        if (what.type === 'star') way = what.side;
        if (listing() && (sel.plain || sel.list) && what.type === 'star' && what.side === sel.side) { // it goes back to there
            if (!sel.goal) sel.at = host.scrolled();
            what = { ...what, group: sel };
        }
        sel = what;
        unpoint();
        host.tip('');
        host.changed();
    }
    /** All cards of a step, in the list, or all its names under them. */
    function unfold(s, d, names) {
        if (d !== way) {
            way = d;
            chosen = true;
        }
        flips = new Map([[s, true]]);
        opened = new Set(names ? carriers(d, s).map((_, n) => `${d} ${s} ${n}`) : []);
        whole = new Set([`${d} ${s}`, ...opened]);
        scrolled = null;
        host.unpick();
        const fold = side.querySelector(`[data-in-fold="${s}"]`);
        if (!fold) return;
        if (host.stacked()) fold.scrollIntoView({ block: 'start' });
        else side.scrollTop += fold.getBoundingClientRect().top - side.getBoundingClientRect().top - 12;
        fold.querySelector('summary').focus({ preventScroll: true });
    }
    /** "Any Field Spell", at the side or in the list: opens the list of what it finds. */
    function selectAny(d, s, wide) {
        const had = gateBox.contains(document.activeElement);
        if (!sel && host.picked() < 0) scrolled = host.scrolled();
        host.drop();
        openAny(d, s, wide);
        unpoint();
        host.tip('');
        host.changed();
        if (had && !gateBox.contains(document.activeElement)) $('sm-title').focus({ preventScroll: true }); // the button isn't there now
    }
    /** "128 more" under the names, while the list has all of them. */
    function restOfList() {
        if (sel.plain) {
            side.querySelector('.sm-inside-finders button').focus();
            return;
        }
        back();
        const all = side.querySelector('#sm-found [data-unfold]');
        if (all) while (side.querySelector('#sm-found [data-unfold]')) side.querySelector('#sm-found [data-unfold]').click();
        else side.querySelector('#sm-found button').focus({ preventScroll: true });
        document.activeElement.scrollIntoView({ block: 'nearest' });
    }
    /** All names of a list, or its first ones again. */
    function foldNames(button, key) {
        const now = button.parentElement, holder = now.parentElement, at = [...holder.children].indexOf(now), all = !whole.delete(key);
        if (all) whole.add(key);
        now.outerHTML = namesHtml(namesOf.get(key), key);
        const next = holder.children[at];
        next.querySelector(all ? 'li button' : '.sm-up').focus({ preventScroll: true });
        // What went was above the button: back to where the list begins
        if (all) return;
        const edge = host.stacked() ? $('sm-grip').getBoundingClientRect().bottom : side.getBoundingClientRect().top, over = edge + 12 - next.previousElementSibling.getBoundingClientRect().top;
        if (over > 0) (host.stacked() ? window : side).scrollBy(0, -over);
    }
    /** The names under a card of the list come, or go away again. */
    function foldCard(button, key) {
        const open = !opened.delete(key);
        if (open) opened.add(key);
        button.setAttribute('aria-expanded', open);
        button.closest('.sm-inside-carrier').classList.toggle('is-shut', !open);
    }
    /** A button at the sides or in the list; false when it isn't one of these. */
    function press(button) {
        const { inStar, inSide, inCard, inWay, inMore, inAny, inAt, inAll, inNames, inShut, inGoal, inBack } = button.dataset, listed = side.contains(button);
        const ofList = listing() && sel.list && !listed && Number(inSide) === sel.side && !sel.per.get(Number(inStar))?.past; // a name at the side is there for its cards in the list
        if (inGoal !== undefined) choose(Number(inGoal));
        else if (inBack !== undefined) back();
        else if (inStar !== undefined && ofList) choose(cardAt(sel.per.get(Number(inStar)).card).id);
        else if (inMore !== undefined && (ofList || (listing() && sel.plain && !listed && Number(inSide) === sel.side))) restOfList();
        else if (inStar !== undefined) select({ type: 'star', id: Number(inStar), side: Number(inSide) });
        else if (inCard !== undefined) select({ type: 'card', id: Number(inCard) });
        else if (inWay !== undefined) {
            if (Number(inWay) !== way) setWay(Number(inWay));
            if (listed) side.querySelector(`[data-in-way="${inWay}"]`).focus({ preventScroll: true });
        } else if (inMore !== undefined) unfold(Number(inMore), Number(inSide), true);
        else if (inAny !== undefined) selectAny(Number(inSide), Number(inAt), inAny);
        else if (inAll !== undefined) { // the rest is there already
            const more = [...button.parentElement.children].filter(x => x.hidden);
            more.forEach(x => { x.hidden = false; });
            whole.add(inAll);
            button.remove();
            more[0].querySelector('button').focus({ preventScroll: true });
        } else if (inNames !== undefined) foldNames(button, inNames);
        else if (inShut !== undefined) foldCard(button, inShut);
        else return false;
        return true;
    }
    side.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (button && on()) press(button);
    });
    side.addEventListener('toggle', e => {
        const fold = e.target.closest('[data-in-fold]');
        if (fold && fold === e.target) flips.set(Number(fold.dataset.inFold), fold.open);
    }, true);

    // Pointing at a name, on the map or in the list, or at an entry of the list lights up its paths
    const under = target => {
        const button = on() && target.closest('[data-in-star], [data-in-path], [data-in-any], [data-in-goal]');
        if (!button) return null;
        const { inStar, inSide, inPath, inAny, inAt, inGoal } = button.dataset;
        if (inGoal !== undefined) { // the archetypes of a card in the list
            const its = leadsTo(Number(inGoal));
            return !its.length ? null : its.length < 2 ? { type: 'star', id: its[0].star, side: sel.side, button } : { type: 'path', id: `goal ${inGoal}`, rows: its, button };
        }
        if (inAny !== undefined) return { type: 'any', id: anyKey(Number(inSide), inAt, inAny), side: Number(inSide), rows: filterFor(upTo(Number(inSide))).filter(r => r.step === Number(inAt) && r.wide === inAny), wide: inAny, button };
        return inPath === undefined ? { type: 'star', id: Number(inStar), side: Number(inSide), button } : { type: 'path', id: inPath, rows: namesOf.get(inPath) };
    };
    const PAUSE = 90;           // the map doesn't follow a mouse that only passes over the list
    /** What's pointed at on a wide map; inList: its cards that have no place there get one, and so do its names. */
    const point = (what, inList) => {
        if (keyOf(what) === keyOf(hover)) return;
        hover = what;
        host.wake();
        clearTimeout(soon);
        soon = setTimeout(() => {
            const next = inList && !host.stacked() ? what : null;
            if (keyOf(next) === keyOf(pointed)) return;
            pointed = next;
            if (shows()) swapNames();
        }, PAUSE);
    };
    function unpoint() {
        clearTimeout(soon);
        hover = pointed = null;
    }
    [gateBox, side].forEach(place => {
        const tell = what => { // beside the name
            if (place !== gateBox) return;
            if (!what || host.stacked()) {
                host.tip('');
                return;
            }
            const b = what.button.getBoundingClientRect(), at = $('sm-sky').getBoundingClientRect();
            host.tip(tipHtml(what), { x: (what.side ? b.right : b.left) - at.left, y: b.top - at.top - 14, left: !what.side });
        };
        place.addEventListener('pointermove', e => {
            if (e.pointerType !== 'mouse' || !on()) return;
            const what = under(e.target);
            if (keyOf(what) !== keyOf(hover)) tell(what);
            point(what, place === side);
        });
        place.addEventListener('focusin', e => {
            if (quietly || !on() || !e.target.matches(':focus-visible')) return;
            const what = under(e.target);
            tell(what);
            point(what, place === side);
        });
        ['pointerleave', 'focusout'].forEach(type => place.addEventListener(type, () => {
            if (!hover) return;
            tell(null);
            point(null);
        }));
    });

    /** What's at this point of the map: one of the cards in between, or the ones there was no room for. */
    function at({ x, y }) {
        if (!shows() || host.chain()) return null;
        const hit = [...items.values(), ...rest.filter(Boolean)].reverse().find(i => i.at && i.box && i.now.show > 0.4 && x >= i.box.x - 3 && x <= i.box.x + i.box.w + 3 && y >= i.box.y - 3 && y <= i.box.y + i.box.h + 3);
        return !hit ? null : hit.cards ? { type: 'rest', id: hit.i } : { type: 'card', id: hit.c };
    }

    // ---------- The list beside the map ----------

    /** What the bubble says: [name, text]. */
    function tipFor(what) {
        if (what.type === 'rest') return ['More cards in between', 'Show them all in the list'];
        if (what === sel && sel.goal && sel.list) return [cardAt(host.routes().byId.get(sel.goal)).name, wayTo(sel.goal).cards.map(i => cardAt(i).name).join(' → ')];
        if (what === sel && sel.list) {
            const { total, reach } = sel.list, all = count(reach.length, 'card');
            const on = [...sel.per.values()].filter(x => x.past).length;
            return [`Any ${sel.wide}`, `${total < reach.length ? `${number(total)} of ${all}` : all}, in ${count(sel.per.size - on, 'archetype')}${on ? ` and leading on to ${number(on)} more` : ''}`];
        }
        if (what.type === 'star' && listing() && what.side === sel.side && sel.per.has(what.id)) {
            const { card: i, n, past } = sel.per.get(what.id);
            if (past) return [starName(what.id), sel.names.find(r => r.star === what.id).route.slice(3).map(nameOf).join(' → ')];
            return [starName(what.id), `${cardAt(i).name}${n > 1 ? ` and ${count(n - 1, 'other card')}` : ''}`];
        }
        if (what.type === 'any' && isVia(what.wide)) {
            const n = what.rows.length, others = [...new Set(what.rows.map(besideHub))].map(nameOf), one = others.length < 2;
            const text = `${count(n, 'archetype')} ${what.side ? `${n === 1 ? 'reaches' : 'reach'} ${starName(host.star())}` : `${n === 1 ? 'is' : 'are'} in reach`} this way`;
            return [anyName(what.wide, what.side), `${text}, with ${others[0]}${one ? '' : ` or ${count(others.length - 1, 'other card')}`}`];
        }
        if (what.type === 'any') {
            const finders = [...new Set(what.rows.map(finderOf))].map(nameOf), one = finders.length < 2;
            if (what.side) return [anyName(what.wide, 1), `${count(what.rows.length, 'archetype')} ${what.rows.length === 1 ? 'reaches' : 'reach'} ${starName(host.star())} this way, with ${finders[0]}${one ? '' : ` or ${count(finders.length - 1, 'other card')}`}`];
            return [`Any ${what.wide}`, `${one ? finders[0] : `${finders[0]} and ${count(finders.length - 1, 'other card')}`} ${one ? 'finds' : 'find'} any of them, so ${count(what.rows.length, 'archetype')} ${what.rows.length === 1 ? 'is' : 'are'} in reach`];
        }
        if (what.type === 'card') {
            const n = upTo(way).filter(r => r.via.includes(what.id)).length;
            return [nameOf(what.id), way ? `${count(n, 'archetype')} ${n === 1 ? 'reaches' : 'reach'} ${starName(host.star())} through this card` : `Leads ${starName(host.star())} to ${count(n, 'archetype')}`];
        }
        const r = upTo(what.side).find(p => p.star === what.id);
        return [starName(what.id), r ? r.route.slice(3).map(nameOf).join(' → ') : ''];
    }
    const tipHtml = what => {
        const [name, text] = tipFor(what);
        return `<b>${esc(name)}</b><span>${esc(text)}</span>`;
    };
    /** How many paths an own card is on, for its bubble. */
    function ownSay(i) {
        const [out, into] = [0, 1].map(d => upTo(d).filter(r => uses(r, i)).length);
        return [out ? `leads to ${count(out, 'archetype')}` : '', into ? `${count(into, 'archetype')} can get it` : ''].filter(Boolean).join(', ');
    }

    const artOf = id => `<span class="sm-bridge-art"><img src="${host.smallImage(id)}" data-full="${host.fullImage(id)}" alt="" width="60" height="88" loading="lazy"></span>`;
    const artHtml = c => artOf(card(c)[0]), ownArt = i => artOf(world.nodes[i].card.id);
    const namesOf = new Map();  // per list of names its paths
    /** The archetypes of some paths: the first ones, with a button for all of them from A to Z. */
    function namesHtml(list, key) {
        namesOf.set(key, list);
        const long = list.length > NAMES + 1, all = whole.has(key);
        const shown = !long ? list : all ? [...list].sort((a, b) => starName(a.star).localeCompare(starName(b.star), 'en', { numeric: true })) : list.slice(0, NAMES);
        return `<div class="sm-inside-names"><ul>${shown.map(r => `<li><button type="button" data-in-star="${r.star}" data-in-side="${r.side}">${starDot(r)}<span>${esc(starName(r.star))}</span></button></li>`).join('')}</ul>
            ${long ? `<button type="button" class="sm-up" data-in-names="${key}" aria-expanded="${all}">${all ? 'Show fewer' : `Show all ${number(list.length)}`}</button>` : ''}</div>`;
    }
    const fewNames = list => (list.length > 2 ? `${list[0]} and ${list.length - 1} more of its cards` : list.join(' and '));
    const ownNames = list => fewNames([...new Set(list.flatMap(r => r.owns))].map(i => world.nodes[i].card.name));

    /** What a very wide search leads to, as one entry: "Any Field Spell". It opens the list of the cards. */
    const anyEntry = (its, wide, about = viaAbout(its, wide)) => `<button type="button" class="sm-inside-carrier is-any" data-in-any="${esc(wide)}" data-in-at="${its[0].step}" data-in-side="${its[0].side}">
            <span class="sm-inside-card">${artHtml(isVia(wide) ? hubOf(wide) : finderOf(its[0]))}<span><b>${anyName(esc(wide), its[0].side)}</b><span>${esc(about)}</span></span></span><span class="sm-inside-go" aria-label="${count(its.length, 'archetype')}">${number(its.length)}</span></button>`;
    /** What the paths over Polymerization need: in all of them the same but for the name of the Fusion Monster. */
    function viaNeed(its) {
        const each = new Set(its.map(r => r.route[3 + r.hub + 1])).size > 1;
        const theirs = new Set(its.map(r => (r.route[0] > 0 ? fill(file.needs[r.route[0]], i => (each && i === r.hub + 1 ? (card(r.route[3 + i])[2] === FUSION ? 'the Fusion Monster' : 'the card it gets') : nameOf(r.route[3 + i]))) : '')));
        return theirs.size > 1 ? 'a setup that differs per path' : [...theirs][0];
    }
    /** How you get to Polymerization: "Dark City at Midnight and Destiny HERO - Dreadnought Servant"; '' when it's one of its own cards. */
    const viaStart = its => (its[0].hub ? [ownNames(its), ...its[0].route.slice(4, 3 + its[0].hub).map(nameOf)].join(' and ') : '');
    function viaAbout(its) {
        const need = viaNeed(its), others = [...new Set(its.map(besideHub))], start = its[0].side ? '' : viaStart(its);
        const text = its[0].side ? `${nameOf(others[0])}${others.length > 1 ? ` and ${count(others.length - 1, 'other card')} get` : ' gets'} it. It leads to ${ownNames(its)}`
            : `${start ? `You get it with ${start}. ` : ''}Goes on with ${count(others.length, others.every(c => card(c)[2] === FUSION) ? 'Fusion Monster' : 'card')}`;
        return `${text}.${need ? ` Also needs ${need}` : ''}`;
    }
    /** Of the archetypes that reach this one with a very wide search: the cards that do it, and what they get. */
    const reachedAbout = its => {
        const finders = byFinder(its).map(([c]) => nameOf(c));
        return `${finders[0]}${finders.length > 1 ? ` and ${count(finders.length - 1, 'other card')} get` : ' gets'} ${ownNames(its)}`;
    };
    /** Paths by the card that ends them with its search, the one of the most archetypes first. */
    const byFinder = its => {
        const per = new Map();
        its.forEach(r => per.set(finderOf(r), [...(per.get(finderOf(r)) || []), r]));
        return [...per].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
    };
    const buttonOf = c => (isOwn(c) ? `data-card="${nodeOf.get(card(c)[0])}"` : `data-in-card="${c}"`);
    function carrierHtml(c, key, hidden) {
        if (c.wide && isVia(c.wide)) return anyEntry(c.rows, c.wide);
        if (c.wide && way) return anyEntry(c.rows, c.wide, reachedAbout(c.rows));
        if (c.wide) {
            const finder = finderOf(c.rows[0]), before = c.via.filter(x => x !== finder).map(nameOf);
            const by = `Found by ${nameOf(finder)}${c.via.length ? `, which you get with ${ownNames(c.rows)}${before.length ? ` and ${before.join(' and ')}` : ''}` : ''}`;
            const on = c.rows.filter(r => r.past).length;
            return anyEntry(c.rows, c.wide, `${by}.${on ? ` Some of them lead on to ${count(on, 'more archetype')}.` : ''}${c.need ? ` Also needs ${c.need}` : ''}`);
        }
        const names = ownNames(c.rows), over = way ? [...c.via].reverse() : c.via; // in the order they're played
        const about = [
            c.via.length ? (way ? `Gets you ${names}` : `You get it with ${names}`) : c.need ? '' : way ? `${count(c.rows.length, 'archetype')} can get it` : `Leads to ${count(c.rows.length, 'archetype')}`,
            c.need ? `Also needs ${c.need}` : ''
        ].filter(Boolean).join('. ');
        const button = c.via.length ? buttonOf(c.via[0]) : `data-card="${c.own}"`;
        const title = esc(c.via.length ? over.map(nameOf).join(' → ') : world.nodes[c.own].card.name), isShut = !opened.has(key);
        const isLong = over.length === 2 && about.length > 90; // too much to read in the narrow column beside two pictures
        return `<div class="sm-inside-carrier${isShut ? ' is-shut' : ''}" data-in-path="${key}"${hidden ? ' hidden' : ''}><div class="sm-inside-top"><button type="button" class="sm-inside-card${isLong ? ' is-long' : ''}" ${button}>${c.via.length ? over.map(artHtml).join('') : ownArt(c.own)}<span><b>${title}</b><span>${esc(about)}</span></span></button>
            <button type="button" class="sm-inside-shut" data-in-shut="${key}" aria-expanded="${!isShut}" aria-label="${title}: ${count(c.rows.length, 'archetype')}"><span>${number(c.rows.length)}</span></button></div>${namesHtml(c.rows, key)}</div>`;
    }
    const waysHtml = () => `<div class="sm-ways-of" role="group" aria-label="Direction">${TITLES.map((title, d) => `<button type="button" data-in-way="${d}" aria-pressed="${way === d}">${title} ${number(upTo(d).length)}</button>`).join('')}</div>`;

    /** The other archetypes, per step and per card that leads to them. */
    function listHtml() {
        const name = starName(host.star()), groups = STEPS.map((s, i) => ({ ...s, i, list: i <= step ? carriers(way, i) : [] })).filter(g => g.list.length);
        const newest = groups.some(g => g.i === step) ? step : groups.length ? groups.at(-1).i : -1;
        return `<h3>Other archetypes</h3>${waysHtml()}
            ${groups.length ? '' : `<p>${way ? `No card of another archetype gets one of ${esc(name)}` : `No ${esc(name)} card gets one of another archetype`} at this step.</p>`}
            ${groups.map(g => {
                const cards = g.list.filter(c => !c.wide).length, entries = g.list.slice(cards); // those are the last ones
                const [via, any] = [true, false].map(is => entries.filter(c => isVia(c.wide) === is)); // the ones over a card stand with the cards
                const key = `${way} ${g.i}`, most = whole.has(key) || cards <= CARRIERS + 1 ? cards : CARRIERS, open = flips.has(g.i) ? flips.get(g.i) : g.i === newest;
                return `<details class="sm-fold sm-inside-fold" data-in-fold="${g.i}"${open ? ' open' : ''} style="--ink: ${g.ink}"><summary><i></i><h3>${g.name}</h3><span>${number(g.list.reduce((n, c) => n + c.rows.length, 0))}</span></summary>
                <div>${via.map(c => carrierHtml(c)).join('')}${g.list.slice(0, cards).map((c, n) => carrierHtml(c, `${key} ${n}`, n >= most)).join('')}${most < cards ? `<button type="button" class="sm-up sm-all" data-in-all="${key}">Show ${count(cards - most, 'more card')}</button>` : ''}
                ${any.length ? `${cards || via.length ? '<p class="sm-inside-any">Very wide searches</p>' : ''}${any.map(c => carrierHtml(c)).join('')}` : ''}</div></details>`;
            }).join('')}`;
    }
    /** Under an own card that's picked: the archetypes it leads to, and those that can get it. */
    function ownHtml(i) {
        return [0, 1].map(d => {
            const list = upTo(d).filter(r => uses(r, i));
            return !list.length ? '' : `<h3>${d ? `${count(list.length, 'archetype')} can get it` : `It leads to ${count(list.length, 'archetype')}`}</h3>${groupsHtml(list, `own ${i} ${d}`)}`;
        }).join('');
    }
    const groupsHtml = (list, key) => STEPS.map((s, i) => ({ ...s, i, of: list.filter(r => r.step === i) })).filter(g => g.of.length).map(g => `
            <p class="sm-path-step" style="--ink: ${g.ink}"><i></i>${g.name}<span>${number(g.of.length)}</span></p>${partsHtml(condense(g.of), `${key} ${g.i}`)}`).join('');
    const partsHtml = ({ names, any }, key) => `${names.length ? namesHtml(names, key) : ''}${any.map(({ wide, rows: its }) => {
        const finders = [...new Set(its.map(finderOf))];
        return isVia(wide) ? anyEntry(its, wide) : anyEntry(its, wide, its[0].side ? reachedAbout(its) : `Found by ${nameOf(finders[0])}${finders.length > 1 ? ` and ${count(finders.length - 1, 'other card')}` : ''}`);
    }).join('')}`;

    const backHtml = () => (sel.group ? `<button type="button" class="sm-up" data-in-back>Back to ${esc(sel.group.goal ? cardAt(host.routes().byId.get(sel.group.goal)).name : anyName(sel.group.wide, sel.side).replace(/^\w/, c => c.toLowerCase()))}</button>` : `<button type="button" class="sm-up" data-up>Back to ${esc(starName(host.star()))}</button>`);
    /** The cards of a path, from the first to the last: [{ id, name, from }], with how each next one comes between them. */
    const pathHtml = (s, cards, landed, notes) => `<div class="sm-inside-path" style="--ink: ${STEPS[s].ink}"><p class="sm-path-step"><i></i>${STEPS[s].name}</p>
            <ol>${cards.map(({ id, name, from }, i) => `<li>${i ? `<p>${landed[i - 1] ? TO[landed[i - 1]] || '' : 'finds'}</p>` : ''}<div>${artOf(id)}<span><b>${esc(name)}</b><span>${esc(from)}</span></span></div></li>`).join('')}</ol>
            ${notes ? `<p>${esc(notes)}</p>` : ''}</div>`;
    const needSay = (needs, besides) => [needs ? `You also need ${needs}.` : '', besides ? `Keep ${besides} in your Deck or Extra Deck too.` : ''];

    /** A very wide search: what gets you to it, and the cards it finds. */
    function anyOneHtml() {
        const { list, wide, step: s, base, failed: isLost } = sel;
        const finders = carry(direct(base), s), more = finders.length - FINDERS;
        return `${backHtml()}
            ${host.title('h1', `Any ${wide}`)}
            <div class="sm-inside-finders" style="--ink: ${STEPS[s].ink}">${finders.slice(0, FINDERS).map(({ own, via, need, rows: its }) => `<div class="sm-inside-carrier"><button type="button" class="sm-inside-card" ${via.length ? buttonOf(via.at(-1)) : `data-card="${own}"`}>${via.length ? artHtml(via.at(-1)) : ownArt(own)}<span><b>${esc(via.length ? nameOf(via.at(-1)) : world.nodes[own].card.name)}</b><span>${esc([
                via.length ? `Finds them. You get it with ${ownNames(its)}${via.length > 1 ? ` and ${via.slice(0, -1).map(nameOf).join(' and ')}` : ''}` : 'Finds them',
                need ? `Also needs ${need}` : ''].filter(Boolean).join('. '))}</span></span></button></div>`).join('')}
            ${more > 0 ? `<p>${count(more, 'more card')} can find them too.</p>` : ''}</div>
            ${isLost ? '<p>These cards could not be loaded. Check your connection and open this search again.</p>' : !list ? '<p role="status">Loading the cards…</p>' : `${host.listHead()}
            <div id="sm-found">${foundHtml()}</div>`}`;
    }
    /** The archetypes that reach this one with a very wide search: per card that does it. */
    function reachedHtml() {
        const { base, wide, step: s } = sel, here = starName(host.star());
        return `${backHtml()}
            ${host.title('h1', anyName(wide, 1))}
            <p>${count(base.length, 'archetype')} ${base.length === 1 ? 'reaches' : 'reach'} ${esc(here)} with a card that finds any ${esc(wide)}. What it gets here: ${esc(ownNames(base))}.</p>
            <div class="sm-inside-finders" style="--ink: ${STEPS[s].ink}">${byFinder(base).map(([c, its]) => {
                const inner = `${artHtml(c)}<span><b>${esc(nameOf(c))}</b><span>${count(its.length, 'archetype')}</span></span>`;
                return `<div class="sm-inside-carrier"><div class="sm-inside-top">${isOwn(c) || its.some(r => r.via.includes(c)) ? `<button type="button" class="sm-inside-card" ${buttonOf(c)}>${inner}</button>` : `<div class="sm-inside-card">${inner}</div>`}</div>${namesHtml(its, `find ${s} ${c}`)}</div>`;
            }).join('')}</div>`;
    }
    /** The paths over Polymerization: the archetypes from A to Z, each with the Fusion Monster that leads to it, or with the card that gets Polymerization. */
    function viaHtml() {
        const { base, wide, side: d } = sel, here = starName(host.star()), n = count(base.length, 'archetype'), start = d ? '' : viaStart(base);
        const text = d ? `${n} ${base.length === 1 ? 'reaches' : 'reach'} ${here} over this card. What it leads to here: ${ownNames(base)}.`
            : `${here} reaches ${n} over this card${start ? `, which you get with ${start}` : ''}.`;
        const sorted = [...base].sort((a, b) => starName(a.star).localeCompare(starName(b.star), 'en', { numeric: true }));
        return `${backHtml()}
            ${host.title('h1', anyName(wide, d))}
            <p>${esc([text, ...needSay(viaNeed(base), '')].filter(Boolean).join(' '))}</p>
            <ul class="sm-others sm-inside-finders">${sorted.map(r => {
                const [id, name] = card(besideHub(r));
                return `<li><button type="button" data-in-star="${r.star}" data-in-side="${d}">${host.thumbHtml(id)}<span><b>${esc(starName(r.star))}</b>with ${esc(name)}</span></button></li>`;
            }).join('')}</ul>`;
    }
    const both = list => (list.length < 2 ? list.join() : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
    const LEADING = 6;          // cards that lead on listed before "Show all"
    /** The cards that the filters leave, the most played first, but those that lead on to other archetypes before the rest. */
    function foundHtml() {
        const { list: { levels, reach, unfolded }, alike, apart, onward, others: further } = sel;
        if (!levels.length) return `<p>None of the ${count(reach.length, 'card')} fit.</p>`;
        const row = ({ card: i, way: w }) => {
            const { id, name, line } = cardAt(i), about = [alike ? '' : line, homesOf(i).join(', ') || (alike ? 'No archetype' : ''), apart && w.besides ? `needs ${w.besides} too` : ''].filter(Boolean).join(', ');
            const on = [...[...(further.get(id) || new Map()).keys()].map(wide => `any ${wide}`), ...(onward.get(id) || []).map(r => starName(r.star))], most = on.length > 3 ? 2 : 3;
            return `<li><button type="button" data-in-goal="${id}">${host.thumbHtml(id)}<span><b>${esc(name)}</b>${esc(about)}${on.length ? `<span class="sm-inside-on">Leads on to ${esc(both(on.length > most ? [...on.slice(0, most), `${on.length - most} more`] : on))}</span>` : ''}</span></button></li>`;
        };
        const part = (key, title, list, most) => {
            const shown = unfolded.has(key) || list.length <= most + 1 ? list : list.slice(0, most);
            return `${title ? `<div class="sm-way"><h3>${title}</h3><span>${count(list.length, 'card')}</span></div>` : ''}
            <ul class="sm-others">${shown.map(row).join('')}</ul>
            ${shown.length < list.length ? `<button type="button" class="sm-up sm-all" data-unfold="${key}">Show all ${number(list.length)}</button>` : ''}`;
        };
        const leads = levels.flatMap(({ list }) => list.filter(({ card: i }) => onward.has(cardAt(i).id) || further.has(cardAt(i).id)));
        const others = levels.map(({ steps, list }) => ({ steps, list: list.filter(x => !leads.includes(x)) })).filter(({ list }) => list.length);
        return `${leads.length ? part('onward', 'Lead on to more archetypes', leads, LEADING) : ''}${others.map(({ steps, list }) =>
            part(steps, others.length > 1 ? count(steps, 'step') : leads.length ? 'The others' : '', list, PER_LIST)).join('')}`;
    }
    /** A card of that list, with the path to it. */
    function goalHtml() {
        const routes = host.routes(), i = routes.byId.get(sel.goal), { id, name, line } = cardAt(i), { cards, landed, need, besides } = wayTo(id);
        const here = starName(host.star()), home = homesOf(i).join(', '), stars = starsOf(i), on = sel.onward.get(id) || [], others = [...(sel.others.get(id) || [])], leads = others.reduce((n, [, its]) => n + its.length, on.length), last = cards.length - 1, theirs = c => nodeOf.has(cardAt(c).id);
        const from = c => (c === cards[0] || theirs(c) ? here : 'In between'), notes = needSay(need, besides).filter(Boolean).join(' ');
        const routed = [routes.ends.includes(i) ? `<button type="button" data-route-to="${id}">How to get to it</button>` : '', routes.starts.includes(i) ? `<button type="button" data-route-from="${id}">What it gets you to</button>` : ''].join('');
        return `<button type="button" class="sm-up" data-in-back>Back to any ${esc(sel.wide)}</button>
            <div class="sm-card">
                <img src="${host.smallImage(id)}" data-full="${host.fullImage(id)}" alt="" width="92" height="134">
                <div>${host.title('h1', name)}<p>${esc([line, home].filter(Boolean).join(', '))}</p></div>
            </div>
            ${pathHtml(sel.step, cards.map((c, n) => ({ id: cardAt(c).id, name: cardAt(c).name, from: n === last ? home || line : from(c) })), landed, notes)}
            ${leads ? `<h3>Leads on to ${count(leads, 'archetype')}</h3><div style="--ink: ${STEPS[sel.step].ink}">${partsHtml({ names: on, any: others.map(([wide, its]) => ({ wide, rows: its })) }, `on ${id}`)}</div>` : ''}
            ${routed ? `<div class="sm-routes">${routed}</div>` : ''}
            ${stars.length > 1 ? `<h3>Its archetypes</h3><div class="sm-row">${stars.map(star => `<button type="button" class="sm-pill" data-star="${star}">${esc(starName(star))}</button>`).join('')}</div>` : stars.length ? `<button type="button" class="sm-play" data-star="${stars[0]}">Open ${esc(starName(stars[0]))}</button>` : ''}
            <div class="sm-text is-loading" id="sm-text"><p>Loading the card text…</p></div>
            <a href="All-Cards.html?card=${id}">Banlist status and who plays it</a>`;
    }
    /** What's picked: a card in between, another archetype with the path to it, or a very wide search. */
    function oneHtml() {
        if (listing()) return isVia(sel.wide) ? viaHtml() : sel.side ? reachedHtml() : sel.goal && sel.list ? goalHtml() : anyOneHtml();
        const here = starName(host.star());
        if (sel.type === 'card') {
            const [id, name] = card(sel.id), list = upTo(way).filter(r => r.via.includes(sel.id)), names = ownNames(list);
            return `${backHtml()}
            <div class="sm-card">
                <img src="${host.smallImage(id)}" data-full="${host.fullImage(id)}" alt="" width="92" height="134">
                <div>${host.title('h1', name)}<p>${way ? `${count(list.length, 'archetype')} can get this card, and it gets ${esc(names)}.` : `You get it with ${esc(names)}. It leads to ${count(list.length, 'archetype')}.`}</p></div>
            </div>
            ${groupsHtml(list, `card ${sel.id} ${way}`)}
            <div class="sm-text is-loading" id="sm-text"><p>Loading the card text…</p></div>
            <a href="All-Cards.html?card=${id}">Banlist status and who plays it</a>`;
        }
        const r = upTo(sel.side).find(p => p.star === sel.id), there = starName(sel.id), [need, landed, besides, ...way_] = r.route, last = way_.length - 1;
        const back = upTo(1 - sel.side).find(p => p.star === sel.id), needs = needOf(r);
        const forbidden = way_.some(c => world.nodes.some(n => n.card.id === card(c)[0] && n.card.forbidden));
        const notes = [
            r.wide && r.hub < 0 ? `${nameOf(finderOf(r))} can find any ${r.wide}.` : '',
            ...needSay(needs, besides),
            need < 0 ? (forbidden ? 'One of these cards is Forbidden in the TCG.' : 'A search from the card’s text. The duel engine found no way to play it out in one turn.') : '',
            r.more ? (r.more === 1 ? 'One more path is as short as this one.' : `${number(r.more)} more paths are as short as this one.`) : ''
        ].filter(Boolean).join(' ');
        const from = (c, i) => (i === 0 ? (sel.side ? there : here) : i === last ? (sel.side ? here : there) : isOwn(c) ? here : 'In between');
        return `${backHtml()}
            ${host.title('h1', there)}
            <p>${sel.side ? `Can get you a ${esc(here)} card.` : `${esc(here)} can get you a card of it.`}</p>
            ${pathHtml(r.step, way_.map((c, i) => ({ id: card(c)[0], name: nameOf(c), from: from(c, i) })), landed, notes)}
            ${need < 0 ? '' : `<div class="sm-routes"><button type="button" data-route-from="${card(way_[0])[0]}">What ${esc(nameOf(way_[0]))} gets you to</button></div>`}
            <button type="button" class="sm-play" data-star="${sel.id}">Open ${esc(there)}</button>
            ${back ? `<h3>The other way round</h3><div class="sm-row"><button type="button" class="sm-pill" data-in-star="${sel.id}" data-in-side="${1 - sel.side}">${sel.side ? `${esc(here)} reaches ${esc(there)}` : `${esc(there)} reaches ${esc(here)}`}</button></div>` : ''}`;
    }

    // ---------- Coming and going ----------

    /** Leaves for an archetype (its place on the big map) or for something else (-1): its paths are fetched. */
    function depart(star) {
        const mine = ++asked;
        file = world = finds = null;
        failed = false;
        rows = [[], []];
        items = new Map();
        rest = [];
        kept = [];
        lines = new Map();
        dots = new Map();
        starts = new Map();
        litNodes = litFor = null;
        unpoint();
        warmAt = new Set();
        linkLight = 1;
        if (star < 0) return;
        host.getJson(`paths/archetypes/${host.map().stars[star].slug}.json`).then(raw => {
            if (mine !== asked) return;
            file = raw;
            if (!host.world()) return; // its cards are still on their way
            arrive();
            host.changed(true);
        }).catch(err => {
            if (mine !== asked) return;
            console.warn('Search map:', err);
            failed = true;
            renderBox();
        });
    }
    /** The cards are there, or others than before. */
    function arrive() {
        if (!file || !host.world()) return;
        if (listing()) { // its paths are other ones after read()
            want = want || { any: slugOf(sel.wide), sift: siftNow(), goal: sel.goal };
            sel = null;
        }
        read();
        items = new Map();
        rest = [];
        lines = new Map();
        const most = new Set(rows.flat().flatMap(r => r.mids));
        host.roomFor(most.size);
        if (!chosen) way = wayFor(step);
        if (want && on()) {
            const { slug, passcode, any, sift, goal } = want, wide = any && [way, 1 - way].flatMap(d => rows[d].filter(r => r.wide && r.step <= step && slugOf(r.wide) === any).sort((a, b) => b.step - a.step))[0], other = slug && host.map().bySlug.get(slug);
            const side_ = [way, 1 - way].find(d => upTo(d).some(r => r.star === other));
            if (slug && side_ !== undefined && (!chosen || side_ === way)) {
                way = side_;
                sel = { type: 'star', id: other, side: side_ };
            } else if (passcode) takePasscode(passcode);
            else if (wide) openAny(wide.side, wide.step, wide.wide, sift, goal);
        }
        want = null;
        stars();
    }
    /** Picks the card in between with this passcode. False when there's none. */
    function takePasscode(passcode) {
        if (step && !file && passcode) want = { passcode };
        if (!on() || nodeOf.has(passcode)) return false;
        const d = [way, 1 - way].find(s => upTo(s).some(r => r.mids.some(c => card(c)[0] === passcode)));
        if (d === undefined) return false;
        way = d;
        sel = { type: 'card', id: file.cards.findIndex(([id]) => id === passcode) };
        return true;
    }

    /** The filter of the list, as in an address. */
    const siftNow = () => (sel.list ? host.siftText(sel.list.sift) : sel.text);

    return {
        list: listNow, sieve, foundHtml, back,
        on, shows, room, layers, press, depart, arrive, renderGates, place, listHtml, ownHtml, oneHtml, ownSay, ring, named, takePasscode, box: renderBox,
        foot: () => foot,
        sel: () => sel,
        /** The names at the sides are of something else than what's picked now. */
        stale: () => shows() && drawnFor !== stateKey(),
        /** A new archetype: nothing is chosen there yet. */
        enter() {
            step = host.step();
            way = 0;
            chosen = false;
            want = null;
            sel = null;
            whole = new Set();
            flips = new Map();
            opened = new Set();
            scrolled = null;
        },
        clear() {
            if (sel) sel = null;
            unpoint();
        },
        /** Where the list goes back to, now that nothing's picked any more; null for its top. */
        scroll() {
            if (listing() && !sel.goal && sel.at) {
                const to = sel.at;
                sel.at = null;
                return to;
            }
            if (sel || host.picked() >= 0) return null;
            const to = scrolled;
            scrolled = null;
            return to;
        },
        /** What comes after the archetype's name in the address. */
        address() {
            const other = chosen || (sel && sel.type !== 'card') ? !ready() || way !== wayFor(step) : false;
            const mine = !listing() ? '' : [slugOf(sel.wide), siftNow(), sel.goal].filter(Boolean).join('/');
            return `${step === host.first && !other && !sel ? '' : `/${STEPS[step].slug}`}${other ? `/${WAYS[way]}` : ''}${!sel || !ready() ? '' : `/${mine || (sel.type === 'card' ? card(sel.id)[0] : host.map().stars[sel.id].slug)}`}`;
        },
        /** Takes the step and the side out of what an address says after the name of an archetype, and returns the rest. */
        follow(star, path) {
            const s = STEPS.findIndex(x => x.slug === path[0]), left = s < 0 ? [...path] : path.slice(1);
            host.setStep(s < 0 ? host.first : s);
            this.enter();
            if (step) {
                const d = WAYS.indexOf(left[0]);
                if (d >= 0) {
                    way = d;
                    chosen = true;
                    left.shift();
                }
                if (left[0] && !/^\d+$/.test(left[0]) && host.map().bySlug.has(left[0])) want = { slug: left.shift() };
                else if (/^(any|via)-/.test(left[0])) want = { any: left.shift(), sift: /=/.test(left[0]) ? left.shift() : '', goal: Number(left.shift()) || 0 };
            }
            if (star === host.star() && ready()) arrive(); // it's open already
            return left;
        },
        /** A card from elsewhere in the constellation that's now one of those in between: it moves out. */
        takes: n => n.part !== OWN && shows() && !host.stacked() && [...items.values()].some(x => x.seat && x.card.id === n.card.id),
        bridge: k => seated[k],
        items: () => items.values(),
        pass, drawLines, drawItems,
        lit: () => (shows() ? litNodes : null),
        starts: i => shows() && starts.has(i),
        /** How bright an own card is: the ones on no path of this step step back. */
        light: n => (shows() && step >= 2 && !focus() && !host.chain() && !starts.has(n.id) ? 0.66 : 1),
        links: () => linkLight,
        warm, at,
        /** The mouse is at a card in between, or no longer. */
        over(what) { point(what && what.type === 'card' ? what : hover && hover.button ? hover : null); },
        tipHtml,
        tap(what) {
            if (what.type === 'card') select(what);
            else unfold(step, way);
        },
        /** The picked card in between, or of the list, for its text. */
        card: () => (listing() ? cardAt(host.routes().byId.get(sel.goal)) : sel && sel.type === 'card' ? { id: card(sel.id)[0], kind: card(sel.id)[2] } : null),
        nowHtml: () => (on() ? `<p class="sm-paths-now sm-inside-now">${esc(sentence())}</p>` : '')
    };
};
