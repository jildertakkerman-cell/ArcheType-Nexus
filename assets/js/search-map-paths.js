/**
 * search-map-paths.js — the lines of the big map on the Search map (pages/Search-Map.html), in six steps.
 *
 * The strict searchers are the lines of map.json: cards that name what they find, or find 40 cards or fewer. Each step adds
 * lines: broad searches, then the routes over one, two and three cards in between, then those that need more than one card. The
 * map opens on the second one. Lines between the same groups of stars run together, and the stars stay where they are.
 *
 * A very wide search, such as "add 1 Field Spell from your Deck to your hand", has no lines here: it would have one to more than
 * 200 stars. The bubble at a star says that it has one, and in the opened archetype it's an entry with a list of all it finds.
 *
 * The data comes from scripts/build-search-paths.js, which describes it: assets/data/search-links/paths/steps.json, loaded
 * with the big map. Until it's there, and while the time slider is open, the map has its own lines.
 *
 * window.SearchMapPaths(host) returns what search-map.js calls; host is what this file needs of it. An opened archetype has
 * the same steps in the same box, but with its cards: see search-map-inside.js.
 *
 * Addresses: #paths/one-bridge is a step; the one it opens on needs none.
 */
window.SearchMapPaths = function (host) {
    'use strict';

    const STEPS = [
        { slug: 'strict-searchers', name: 'Strict searchers', ink: '#7f92e8', say: 'Only the strict lines: cards that name what they search, or find 40 cards or fewer.' },
        { slug: 'broad-searchers', name: 'Broad searchers', ink: '#37c8b4', say: 'Adds cards with a wide choice. The very widest, such as “any Field Spell”, aren’t drawn: open an archetype to see those.' },
        { slug: 'one-bridge', name: 'One bridge', ink: '#f2b84b', say: 'Adds paths with one card in between: you get or make a card that gets you the one you want.' },
        { slug: 'two-bridges', name: 'Two bridges', ink: '#f4738f', say: 'Adds paths with two cards in between. You still start with one card in hand.' },
        { slug: 'three-bridges', name: 'Three bridges', ink: '#c77dff', say: 'Adds paths with three cards in between. The last of them is an Extra Deck monster that the cards before it make or send to the GY.' },
        { slug: 'needs-setup', name: 'Needs setup', ink: '#8d9ab3', text: '#a3b0c8', say: 'Adds paths that one card can’t do alone: you also need another card, a Trap you can activate, or something that sends a card to the GY, destroys it, Tributes it or Summons it.' }
    ].map(s => ({ ...s, label: s.name.replace(' searchers', '<i> searchers</i>') })); // on a phone there's no room for that word
    const FIRST = 1;            // the step it opens with
    const GROUPS = 26;          // lines between two groups of stars run together through the middles of both
    const BUNDLED = 0.82;       // how much, of 1
    const LINKED = 6;           // archetypes listed with the most lines
    const CARDS = 6, CARDS_ALL = 18; // bridges listed
    const LINE = { width: 1, dashed: false, faint: true }, LIT_LINE = { width: 1.6, dashed: false }; // for the pen

    const { stage, side, esc, count, still } = host;
    const $ = id => document.getElementById(id);
    const box = $('sm-paths'), stepBox = $('sm-paths-steps'), say = $('sm-paths-say');
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const number = n => n.toLocaleString('en-US');

    let data = null, loading = false, failed = false;
    let on = true;              // the steps are there; not while the time slider is open
    let shows = false;          // its lines are drawn: once they're loaded, and also on the way back to the map's own
    let step = FIRST;
    let allCards = false;       // of the list
    let bridge = -1;            // the card whose lines are lit, as a place in data.cards
    let shift = 0;              // half the height of the box, which the middle of the map goes up by

    // What's drawn is always on its way to what's meant
    let at = null, sizes = null; // per star where it is and how big
    let moving = false;
    const STRICT = STEPS.map((_, s) => (s ? 0 : 1)); // how much of each step's lines is there on the map's own
    const now = { show: STRICT, bundle: 0, focus: 0, alpha: 0.2 };

    // ---------- The data ----------

    const stepOf = line => line[2];
    let sums = [];              // per step: { lines, degree per star, loose: stars without a line, top: the star with the most }
    function prepare(raw) {
        const { stars } = host.map();
        if (raw.stars.length !== stars.length || raw.stars.some((slug, i) => slug !== stars[i].slug)) throw new Error('steps.json is of another map');
        sums = STEPS.map((_, s) => {
            const degree = new Array(stars.length).fill(0);
            let lines = 0;
            raw.lines.forEach(l => {
                if (stepOf(l) > s) return;
                lines++;
                degree[l[0]]++;
                degree[l[1]]++;
            });
            return { lines, degree, loose: degree.filter(d => !d).length, top: degree.indexOf(Math.max(...degree)) };
        });
        const home = stars.map(s => s.home);
        // The ends and the step of every line by themselves: they're read for every picture
        const [from, to, of] = [0, 1, 2].map(k => Uint16Array.from(raw.lines, l => l[k]));
        return { ...raw, home, middles: groupsOf(home), from, to, of };
    }
    const sum = () => sums[step];

    /** Per star the middle of the group it stands in: stars that are close together. */
    function groupsOf(places) {
        const mid = Array.from({ length: GROUPS }, (_, i) => places[Math.floor((i + 0.5) * places.length / GROUPS)].slice());
        let of = [];
        for (let round = 0; round < 24; round++) {
            of = places.map(p => {
                let best = 0, least = Infinity;
                mid.forEach((m, i) => {
                    const d = (p[0] - m[0]) ** 2 + (p[1] - m[1]) ** 2 + (p[2] - m[2]) ** 2;
                    if (d < least) { least = d; best = i; }
                });
                return best;
            });
            mid.forEach((m, i) => {
                const mine = places.filter((_, n) => of[n] === i);
                if (mine.length) for (let k = 0; k < 3; k++) m[k] = mine.reduce((total, p) => total + p[k], 0) / mine.length;
            });
        }
        return places.map((_, n) => mid[of[n]]);
    }

    // ---------- What's lit ----------

    /** The cards in between that carry the most of the lines that are there now, the most lines first: [{ card, lines }]. */
    const bridgesNow = () => data.bridges.map(([card, lines]) => ({ card, lines: lines.filter(i => stepOf(data.lines[i]) <= step) }))
        .filter(b => b.lines.length).sort((a, b) => b.lines.length - a.lines.length);
    let lit = { key: '', lines: new Set(), stars: null };
    /**
     * What's lit: the paths of a star, or else those of the chosen card. star is the one that's pointed at or tapped, or -1.
     * { lines, stars: the ones at their ends, those with the most lines first, or null for nothing }.
     */
    function litBy(star) {
        const key = `${star} ${bridge} ${step}`;
        if (key === lit.key) return lit;
        const all = data.lines, { degree } = sum();
        const lines = star >= 0 ? all.map((_, i) => i).filter(i => (all[i][0] === star || all[i][1] === star) && stepOf(all[i]) <= step)
            : bridge >= 0 ? (bridgesNow().find(b => b.card === bridge) || { lines: [] }).lines : null;
        const stars = lines && new Set([...new Set(lines.flatMap(i => [all[i][0], all[i][1]]))].filter(i => i !== star).sort((a, b) => degree[b] - degree[a]));
        lit = { key, lines: new Set(lines || []), stars };
        return lit;
    }

    // ---------- Drawing ----------

    /** Draws the lines; hot is the star that's pointed at or tapped, or -1. */
    function draw(o, time, fade, hot) {
        const pen = host.pen(), { lines: chosen } = litBy(hot), strong = [];
        busyLit = chosen.size > 0;
        // Right in front of the camera a line fades, and a group's middle there no longer pulls at it
        const seen = at.map(p => host.project(p[0], p[1], p[2], o)), mids = data.middles.map(p => host.project(p[0], p[1], p[2], o));
        const clear = seen.map(p => (p ? clamp((p.away - 40) / 120, 0, 1) : 0)), pull = mids.map(p => (p ? now.bundle * clamp((p.away - 60) / 240, 0, 1) : 0));
        const each = host.lean() ? 2 : 1, faint = now.alpha * Math.sqrt(each) * (1 - 0.86 * now.focus) * fade;
        // Thousands of lines per picture, so this makes nothing new for a line that isn't lit
        const { from, to, of } = data, { W, H } = host.view(), bent = { x: 0, y: 0 };
        for (let i = 0; i < from.length; i++) {
            const f = from[i], t = to[i], show = now.show[of[i]] * Math.min(clear[f], clear[t]);
            if (show < 0.02) continue;
            const isLit = chosen.has(i);
            if (i % each && !isLit) continue;
            const a = seen[f], b = seen[t], u = pull[f], v = pull[t], ma = mids[f] || a, mb = mids[t] || b, isBent = u + v > 0.02;
            // The curve through the middles of both groups, as one with a single bend
            bent.x = isBent ? 0.75 * (a.x + (ma.x - a.x) * u + b.x + (mb.x - b.x) * v) - 0.25 * (a.x + b.x) : a.x;
            bent.y = isBent ? 0.75 * (a.y + (ma.y - a.y) * u + b.y + (mb.y - b.y) * v) - 0.25 * (a.y + b.y) : a.y;
            if ((a.x < 0 && b.x < 0 && bent.x < 0) || (a.y < 0 && b.y < 0 && bent.y < 0) || (a.x > W && b.x > W && bent.x > W) || (a.y > H && b.y > H && bent.y > H)) continue;
            const { ink } = STEPS[of[i]];
            if (isLit) strong.push([LIT_LINE, ink, 0.62 * fade * show, a, isBent ? { ...bent } : null, b, i]);
            else pen.line(LINE, ink, faint * show, a, isBent ? bent : null, b);
        }
        pen.flush();
        strong.forEach(([style, ink, alpha, a, c, b]) => pen.line(style, ink, alpha, a, c, b));
        // Sparks go from the card that starts a path to the one it gets
        if (still.matches) return;
        strong.forEach(([, , alpha, a, c, b, i]) => {
            const t = (time / 2600 + i * 0.618) % 1, spot = host.onCurve(a, c || { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, b, t);
            host.spark(spot.x, spot.y, 5, '#dfe5ff', Math.sin(Math.PI * t) * Math.min(1, alpha * 1.6));
        });
    }

    let busyLit = false;
    const sizeOf = lines => 8 + 2.3 * Math.sqrt(Math.min(lines, 200));
    /** Every frame: what's drawn goes on towards what's meant. */
    function pass(seconds) {
        if (!shows) return;
        if (!on && host.past()) { // the time slider has the stars now
            land();
            return;
        }
        const { stars } = host.map(), { W, H } = host.view(), { degree, lines } = sum();
        const part = ms => (still.matches ? 1 : 1 - Math.exp(-seconds * 1000 / ms)), soon = part(240), slow = part(420);
        const towards = (v, aim, by, enough) => (Math.abs(aim - v) < enough ? aim : v + (aim - v) * by);
        const strict = !on || !step;
        moving = false;
        const go = (key, aim, by = soon) => {
            const was = now[key];
            now[key] = towards(was, aim, by, 0.003);
            if (now[key] !== was) moving = true;
        };
        now.show = now.show.map((v, s) => {
            const next = towards(v, !s || (on && s <= step) ? 1 : 0, soon, 0.003);
            if (next !== v) moving = true;
            return next;
        });
        go('bundle', strict ? 0 : BUNDLED);
        go('alpha', strict ? 0.2 : clamp(0.34 * Math.sqrt(774 / lines), 0.1, 0.34) * clamp(Math.sqrt(W * H / 850000), 0.5, 1.1));
        go('focus', busyLit ? 1 : 0, part(110));
        stars.forEach((s, i) => {
            for (let k = 0; k < 3; k++) {
                const a = at[i][k];
                at[i][k] = towards(a, s.home[k], slow, 0.3); // they come back from the time slider's places
                if (at[i][k] !== a) moving = true;
                s.at[k] = at[i][k];
            }
            const size = sizes[i];
            sizes[i] = towards(size, on ? sizeOf(degree[i]) : host.sizeOf(s.linked), soon, 0.05);
            if (sizes[i] !== size) moving = true;
            s.size = sizes[i];
        });
        if (!moving && !on) land();
    }
    /** The map is as it was. */
    function land() {
        shows = moving = false;
        if (host.past()) return;
        host.map().stars.forEach(s => {
            s.at = [...s.home];
            s.size = host.sizeOf(s.linked);
        });
    }
    /** The stars stand still at once: the camera is on its way to one of them. */
    function hold() {
        if (!shows || !moving) return;
        host.map().stars.forEach((s, i) => {
            at[i] = [...s.home];
            s.at = [...at[i]];
        });
    }

    // ---------- Coming, going and choosing ----------

    /** What the address says of the step: nothing for the one it opens on. */
    const address = () => (step === FIRST ? '' : `#${host.slug}/${STEPS[step].slug}`);

    /** Shows its lines, as soon as they're there. */
    function start() {
        if (!data) {
            load().then(done => {
                if (!on || !host.isMap()) return;
                if (done) start();
                else renderSteps();
                host.render();
            });
            return;
        }
        const { stars } = host.map();
        if (!shows) {
            at = stars.map(s => [...s.at]);
            sizes = stars.map(s => s.size);
            Object.assign(now, { show: STRICT, bundle: 0, focus: 0, alpha: 0.2 });
            shows = true;
        }
        renderSteps();
        order();
        host.wake();
    }
    function load() {
        if (loading) return loading;
        failed = false;
        loading = host.getJson('paths/steps.json').then(raw => {
            data = prepare(raw);
            return true;
        }).catch(err => {
            console.error('Search map:', err);
            failed = true;
            return false;
        }).finally(() => { loading = false; });
        return loading;
    }
    /** Makes room for the time slider, or comes back after it: the map goes to its own lines in the meantime. */
    function turn(to) {
        if (on === to) return;
        on = to;
        bridge = -1;
        busyLit = false;
        renderBox();
        order();
        host.wake();
    }
    /** The names of the stars with the most lines get written first. */
    function order() {
        if (!on || !data) {
            host.order(null);
            return;
        }
        const { degree } = sum();
        host.order(degree.map((_, i) => i).sort((a, b) => degree[b] - degree[a]));
    }
    /** Another step, here or in an opened archetype. */
    function take(to) {
        step = to;
        if (data && bridge >= 0 && !bridgesNow().some(b => b.card === bridge)) bridge = -1;
        if (on) order();
    }

    let taken = null;           // what the box covers of the map
    function measure() {
        if (!on || !host.isMap() || !box.offsetHeight) return;
        const { H } = host.view(), { offsetLeft: left, offsetTop: top } = box, right = left + box.offsetWidth, years = $('sm-time-open'), over = Math.max(0, -years.parentElement.offsetTop);
        shift = Math.min(box.offsetHeight, H / 3) / 2;
        taken = { left: left - 45, right: right + 45, top: top - 24, years: right - years.offsetWidth - 45, yearsTop: top - over - 24 }; // a name is wider than its star; the button to the years is over the box on a phone
        stage.style.setProperty('--foot', `${H - top + 8}px`);
    }

    // ---------- The steps under the map ----------

    /** The steps under the big map, or nothing there. */
    function renderBox() {
        box.hidden = !on;
        stage.classList.remove('has-steps'); // that's for an opened archetype
        stage.classList.toggle('has-paths', on);
        if (!on) return;
        if (shows && data) renderSteps();
        else {
            renderSteps();
            start();
        }
    }
    function renderSteps() {
        if (!host.isMap()) return; // an opened archetype has the box now
        stepBox.innerHTML = STEPS.map((s, i) => `<button type="button" data-paths-step="${i}" aria-pressed="${i === step}"${data ? '' : ' disabled'}${i <= step ? ' class="is-in"' : ''} style="--ink: ${s.ink}">
            <span>${s.label}</span><b>${data ? number(sums[i].lines) : '…'}</b></button>`).join('');
        const text = data ? STEPS[step].say : failed ? 'The other lines could not be loaded. Reload the page to try again.' : 'Loading the paths…';
        if (say.textContent !== text) say.textContent = text;
        measure();
    }
    stepBox.addEventListener('click', e => {
        const button = e.target.closest('[data-paths-step]');
        if (!button || !data || !host.isMap()) return;
        take(Number(button.dataset.pathsStep));
        host.go(address(), true);
        renderSteps();
        redraw();
        host.wake();
        stepBox.children[step].focus({ preventScroll: true });
    });

    // ---------- The list beside the map ----------

    function html() {
        const { stars } = host.map(), was = sums[0], is = sum(), list = bridgesNow(), most = list.length ? list[0].lines.length : 1;
        const facts = [
            ['Lines', number(was.lines), number(is.lines)],
            ['Archetypes without a line', number(was.loose), number(is.loose)]
        ];
        const linked = is.degree.map((n, i) => ({ n, i })).sort((a, b) => b.n - a.n || a.i - b.i).slice(0, LINKED);
        return `${host.head()}
            <p class="sm-paths-now">${STEPS[step].say}</p>
            ${host.intro()}
            <h3>Linked to the most archetypes</h3>
            <ul class="sm-rank">${linked.map(({ i, n }) => `<li><button type="button" data-star="${i}" style="--w: ${Math.round(n / linked[0].n * 100)}%">${esc(stars[i].name)}<span>${number(n)}</span></button></li>`).join('')}</ul>
            ${step ? `<h3>What the added lines change</h3>
            <table class="sm-facts"><thead><tr><td></td><th scope="col">Strict</th><th scope="col">Now shown</th></tr></thead><tbody>${facts.map(([what, a, b]) => `
                <tr><th scope="row">${what}</th><td>${a}</td><td>${b}</td></tr>`).join('')}</tbody></table>` : ''}
            ${list.length ? `<h3>Cards that carry the most added lines</h3>
            <ul class="sm-bridges">${list.slice(0, allCards ? CARDS_ALL : CARDS).map(({ card, lines }) => {
                const [id, name] = data.cards[card];
                return `<li><button type="button" data-paths-card="${card}" aria-pressed="${card === bridge}"><span class="sm-bridge-art"><img src="${host.smallImage(id)}" data-full="${host.fullImage(id)}" alt="" width="60" height="88" loading="lazy"></span><span><b>${esc(name)}</b><i style="--w: ${(lines.length / most * 100).toFixed(1)}%"></i></span><span>${number(lines.length)}</span></button></li>`;
            }).join('')}</ul>
            ${list.length > CARDS ? `<button type="button" class="sm-up sm-all" data-paths-cards>${allCards ? 'Show fewer' : 'Show more cards'}</button>` : ''}` : ''}
            <h3>Reading the map</h3>
            <p>Bigger stars have more lines. The colour is the archetype’s main Attribute.</p>
            <p>A search as wide as “any Field Spell” has no lines here: it would have one to over 200 stars. Point at a star, or tap it, to see if it has such a search. When you open the archetype, you get the list of what it finds.</p>
            ${host.inks()}
            <p class="sm-note">${count(stars.length, 'archetype')}. The strict lines come from the card texts. The added ones were all played out in the duel engine and work in a single turn. A card in between can be an Extra Deck monster, if it’s of one of the two archetypes; paths that only send a card to the GY or banish it are left out. Refreshed every Sunday.</p>`;
    }

    /** Draws the list again where it was scrolled to, and puts the focus back on what was pressed. */
    function redraw(focus) {
        if (!host.isMap()) return;
        const { scrollTop } = side;
        side.innerHTML = html();
        side.scrollTop = scrollTop;
        const target = focus && side.querySelector(focus);
        if (target) target.focus({ preventScroll: true });
    }

    side.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (!button || !on || !data || !host.isMap()) return;
        const { pathsCard, pathsCards } = button.dataset;
        if (pathsCard !== undefined) {
            bridge = bridge === Number(pathsCard) ? -1 : Number(pathsCard);
            redraw(`[data-paths-card="${pathsCard}"]`);
        } else if (pathsCards !== undefined) {
            allCards = !allCards;
            redraw('[data-paths-cards]');
        } else return;
        host.wake();
    });
    /** The very wide searches of a star in this step: they have no lines. */
    const wideOf = i => data.wide.filter(([star, s]) => star === i && s <= step).map(w => w[2]);
    /** How many archetypes a star reaches in this step, and how many reach it. */
    const reaches = i => [0, 1].map(side => data.lines.filter(l => l[side] === i && stepOf(l) <= step).length);

    return {
        steps: STEPS,
        step: () => step,
        /** The steps are there, also while an archetype is opened from it. */
        on: () => on,
        shows: () => shows,
        busy: () => shows && moving,
        ready: () => on && !!data,
        near: star => litBy(star).stars,
        draw, pass, hold, turn, take, html, measure, address,
        box: renderBox,
        shift: () => (on ? shift : 0),
        /** The name of a star here would be under the box. */
        covers: ({ x, y }) => on && !!taken && x > taken.left && x < taken.right && y > (x > taken.years ? taken.yearsTop : taken.top),
        /** What the bubble at a star says, and the bar when it's tapped. */
        say(i) {
            const [out, into] = reaches(i), wide = [...new Set(wideOf(i))];
            const also = wide.length ? `. Also finds any ${wide[0]}${wide.length > 1 ? ` and ${wide.length - 1} more very wide ${wide.length > 2 ? 'searches' : 'search'}` : ''}` : '';
            return `${out + into ? `Reaches ${out || 'none'}, reached by ${into || 'none'}` : 'No lines in this step'}${also}`;
        },
        /** For the address: the name of a step, or nothing. */
        follow([slug]) {
            const to = STEPS.findIndex(s => s.slug === slug);
            take(to < 0 ? FIRST : to);
        },
        first: FIRST,
        /** Unpicks the chosen card; false when there was none. */
        back() {
            if (!on || bridge < 0) return false;
            bridge = -1;
            redraw();
            host.wake();
            return true;
        }
    };
};
