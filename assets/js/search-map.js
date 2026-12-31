/**
 * search-map.js — the Search map (pages/Search-Map.html): which cards can get which other cards out of the Deck.
 *
 * One 3D scene on a plain canvas. Far out, every star is an archetype and a line means a card of one finds a card of
 * the other. Open a star and the camera dives into it: its cards float there, joined by the same kind of lines, and a
 * card can play the chain of searches it can start. Archetypes it's linked with stand at the edges as "gates": those that
 * find its cards on the left, those it finds on the right, or all in a strip along the bottom of a small map. The list beside the map has everything as text, so the page also
 * works from the keyboard and with a screen reader.
 *
 * The data comes from scripts/build-search-links.js, in assets/data/search-links/:
 *   map.json                 stars: [name, slug, page, attribute, cards, linked cards, x, y, z], the map's radius is 1000;
 *                            also: other names for a star; arcs: [from star, to star, weight]
 *   archetypes/<slug>.json   own, finders, found: how many of the cards are the archetype's own, then how many from
 *                            elsewhere find them, then how many from elsewhere they find. The rest only show at an
 *                            earlier moment, or where they link another archetype.
 *                            past: the cards from elsewhere for earlier moments, those that find and those that are
 *                            found, best first: the first ones that are out by then count.
 *                            cards: [passcode, name, kind, "FIRE Level 1 Pyro", tops, archetype if from elsewhere,
 *                            Forbidden in the TCG, month of release as year * 12 + the month from 0, or 0, and on a route
 *                            (routes.json): 1 when one leads to it, 2 when one starts with it, 3 for both, 4 and 8
 *                            when that's only later in the game];
 *                            says: sentences from the card texts;
 *                            links: [from card, to card, kind of link, sentence]; more: those of the other cards;
 *                            notes: [from card, sentence, why it finds a card with another name];
 *                            near: linked archetypes, strongest first: [archetype, 1 if this one finds cards of it or 0
 *                            if it finds cards of this one, [[card that finds, [cards it finds]], ...] best first];
 *                            all: how many cards from elsewhere find its cards; groups: what their searches look for:
 *                            [name, how many cards, how many of its cards they find, the first passcodes]
 *   finders/<slug>.json      all of those cards, loaded when someone browses them: see "Browsing what finds them".
 *                            groups: the names; own: passcodes of the archetype's cards that are found; cards: as above;
 *                            says: sentences; sets: lists of places in own; searches: [card, kind of link, sentence,
 *                            group, set]
 *   time.json                loaded when someone opens the time slider. Months count from "first" (a year * 12 + the
 *                            month, from 0); the last of "ends" is the map as it is now. ends: the end of every year;
 *                            arcs: per arc of map.json the month it came; stars: per star [the month it came, the months
 *                            its cards came, the months its cards got their first link, x, y, z at every one of the ends
 *                            since it came, but the last]
 *   find.json                the cards on the map, most played first, loaded when someone searches:
 *                            [passcode, name, kind, place of its archetype in stars]
 *   routes.json, routes/<n>.json  how one card gets you to another in one turn, loaded by "Find a route": see
 *                            search-map-routes.js
 *   climbs/<passcode>.json   the climbs over Extra Deck monsters among those, move by move: see search-map-climbs.js
 *   paths/steps.json         the lines of the big map in six steps: see search-map-paths.js
 *   paths/archetypes/<slug>.json   the same for one archetype, with the cards: see search-map-inside.js
 * On a touch screen one finger moves the map, two fingers move and zoom, and a double tap zooms in. A tap on a star
 * first says what it is, in a bar with a button to open it.
 *
 * Up to 900px wide (stacked) the grip under the map makes it higher or lower, and an opened archetype shows only the
 * cards that matter, in rows that fill the stage, always from what finds down to what's found: its best linked cards, a
 * picked card between what finds it and what it finds, a chain step by step, or the cards that link another archetype.
 * The archetypes that find its cards stand in a row above, those its cards find in a row below. "Show all" has the
 * whole constellation, as on a wide screen; there one finger turns it.
 *
 * The picked card's text comes from the All cards page's files, assets/data/all-cards/text-<n>.json; card-text.js splits
 * it into its effects.
 *
 * Addresses: #snake-eye opens an archetype, #snake-eye/9674034 also picks a card, #snake-eye/found-by browses what finds
 * its cards from elsewhere, and #snake-eye/found-by/<passcode> has one of those chosen. #route/<passcode>/<passcode> is the
 * way from one card to another, with "any" for a card that's left open; what comes after those is the filter of a list, or
 * between two cards where it ends up: see siftText in search-map-routes.js. The browser keeps the filter that someone leaves on a card's list, for when they
 * choose that card again; an address only ever shows its own. #paths/one-bridge is a step of the big map and
 * #snake-eye/one-bridge of an archetype; without one it's the step the page opens with. The trail of visited archetypes is
 * kept with each step in the browser's history (history.state.trail), so Back and a reload bring it back as it was.
 */
(function () {
    'use strict';

    const DATA = '../assets/data/search-links/';
    const IMAGE_BASE = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus';
    // A card's image at the size it's drawn, a tenth of the full one. The weekly job of the card database makes them, so
    // a new card can be without one for some days; then it's the full image.
    const smallImage = id => `${IMAGE_BASE}/cards_small/${id}.webp`, fullImage = id => `${IMAGE_BASE}/cards/${id}.png`;
    const START = ['Snake-Eye', 'Toon', 'Sky Striker', 'Blue-Eyes', 'Dracotail', 'Labrynth', 'Witchcrafter', 'Tearlaments', 'White Forest', 'Dark Magician'];

    // The kinds of links, in the data's order. The colours stay apart for colour-blind eyes on the dark map.
    const KINDS = [
        { name: 'Adds to hand', ink: '#5b9cf5' },
        { name: 'Special Summons', ink: '#2fae7a' },
        { name: 'Sets or places', ink: '#e0793c' },
        { name: 'Sends or banishes', ink: '#a97bea' },
        { name: 'Materials', ink: '#d9b84a' } // only on routes: an Extra Deck monster that's made with the cards on the field
    ];
    const SENDS = 3;
    const ATTRIBUTE_INK = { LIGHT: '#ffe39a', DARK: '#b99bff', EARTH: '#d9ab74', WATER: '#7fc0ff', FIRE: '#ff9068', WIND: '#83e0a6', DIVINE: '#fff3cf' };
    // Card frames: Normal, Effect, Ritual, Fusion, Synchro, Xyz, Link, Spell, Trap
    const FRAME_INK = ['#c8a657', '#b4673a', '#5679bd', '#8653a6', '#c9ced6', '#2b2e38', '#2a6aae', '#1d8a78', '#ab4279'];
    const LIGHT_FRAMES = [0, 4];
    const PLAIN_INK = FRAME_INK.map(ink => (ink === '#2b2e38' ? '#4b5063' : ink)); // an Xyz Monster's black would look like a hole

    const OWN = 0, FINDER = 1, FOUND = 2;   // a card's part in a constellation
    const EXTRA = 3;                        // not in it: only shows where it links another archetype
    const SEEKER = 4;                       // from elsewhere, on the map while someone browses what finds the archetype's cards
    const MAX_FINDERS = 7, MAX_FOUND = 5;   // build-search-links.js has the same numbers
    const LOCAL = 1.5;                      // size of an opened constellation in the big map
    const STEP_MS = 1000;                   // one step of a chain
    const ROW = 26;                         // the most cards without a link in one row
    const CROWD = 56;                       // with more linked cards than this they get smaller and spread out more
    const BIGGER = 1.14;                    // the card that's pointed at or picked
    const CLOSE = 75;                       // camera distance at which the cards start to show
    const FACE_W = 200, FACE_H = 292;       // a card image as it's kept for drawing
    const LOADS = 24;                       // card images loading at a time; they are small, so it is mostly waiting
    const ROOM = 100;                       // so many cards the chip gets room for at least: enough for most archetypes
    const GATES_W = 112;                    // room for the linked archetypes at a side of the map
    const GATE_H = 32;                      // the least height one of them needs
    const TRAIL_MAX = 8;                    // archetypes the trail remembers
    const NEAR_LISTED = 5;                  // linked archetypes listed per direction before "Show all"
    const MANY = 8;                         // a card's lists with more cards than this start closed
    const BEST = 14;                        // cards a small map starts with
    const ROW_MOST = 8;                     // cards on either side of a picked one, twice that on a high map
    const ROWS_HALF = 2;                    // half the width of the rows, in the units of a constellation
    const GATES_H = 50;                     // a row of linked archetypes on a small map
    const TEXT_FILES = 16;                  // build-all-cards.js has the same number
    const FOUND_BY = 'found-by';            // in the address: browsing what finds the archetype's cards
    const WALL_OUT = -3.1, WALL_IN = -1.5;  // where those cards float: left of the constellation, in its units
    const SEEK_RIGHT = 1.5;                 // and how far the picture goes on its other side
    const GROUPS_W = 150;                   // room for the names of their groups
    const GROUPS_LISTED = 5;                // groups on the archetype's own page
    const ROUTE = 1e6;                      // "open" while a route is shown instead of an archetype
    const ROUTE_MS = 650;                   // one step of a route
    const ROUTE_SLUG = 'route', ANY = 'any', PATHS_SLUG = 'paths'; // in the address

    const $ = id => document.getElementById(id);
    const pad = $('sm-move'), stage = $('sm-stage'), canvas = $('sm-sky'), side = $('sm-side'), tip = $('sm-tip'), gateBox = $('sm-gates'), caption = $('sm-caption'), seekBox = $('sm-seek'), trailBox = $('sm-trail'), trailList = $('sm-trail-list'), peekBox = $('sm-peek'), grip = $('sm-grip'), routeButton = $('sm-route-open');
    const cx = canvas.getContext('2d');
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const stacked = window.matchMedia('(max-width: 900px)');
    const saveData = !!(navigator.connection && navigator.connection.saveData);

    const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    const esc = text => String(text).replace(/[&<>"']/g, c => ENTITIES[c]);
    const { plain, ranker } = window.CardNameSearch;
    const count = (n, word) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    /** Tells search-map-music.js where we are and how far a chain is. */
    const tell = (what, detail) => document.dispatchEvent(new CustomEvent(`search-map:${what}`, { detail }));
    /** The same "random" numbers every time, so a constellation always looks the same. */
    const dice = seed => () => (seed = seed * 16807 % 2147483647) / 2147483647;

    // ---------- State ----------

    let map = null;             // { stars, arcs, bySlug, byName }
    let W = 0, H = 0, dpr = 1;
    let focal = 700;            // how strongly near things look bigger
    const cam = { x: 0, y: 0, z: 0, d: 1900, yaw: 0.5, pitch: 0.6, sx: 0, sy: 0 }; // sx, sy: the middle, moved for the gates
    let flight = null;          // the camera's way to somewhere else
    let sway = 0;               // the slow turn while nothing happens
    let flying = false;         // both mouse buttons are down: the camera flies to the pointer
    let pushing = null;         // the arrow of the axes that's held down
    let aim = null;             // where to: { x, y } of the pointer, or { push } of an arrow; it stays while the camera slows down
    let thrust = 0;             // its speed, 0 to 1
    let zooming = null;         // the zoom in the middle of the axes: { way, held, left: what a short press still has to do }
    let lastFrame = 0;
    let open = -1;              // the opened star
    let worldData = null;       // the file it's from
    let world = null;           // its cards and links, once loaded
    let picked = -1;            // the chosen card (an index in world.nodes)
    let chain = null;           // the chain being played
    let hoverCard = -1, hoverStar = -1;
    let peek = -1;              // the star that was tapped on a touch screen, not opened yet
    let nearOpen = -1;          // the linked archetype whose cards a small map shows (an index in world.near)
    let whole = false;          // a small map shows the whole constellation
    let walk = [];              // the cards the arrows in a card's panel go through
    let low = false;            // the map is so low that there's no room for the linked archetypes
    let hoverNear = -1;         // the linked archetype pointed at (an index in world.near)
    let seek = null;            // what finds its cards is being browsed: see "Browsing what finds them"
    let trail = [];             // the archetypes visited, in order, the opened one last
    let gates = [];             // where the linked archetypes stand: { near, button, x, y }
    let gateFade = 0;           // they show once the camera is nearly there
    let route = null;           // the route that's looked for: { from, to } as passcodes, 0 for any card, and which way
    let routes = null;          // the cards that are on one, once loaded, and the routes of those that were chosen
    let time = null;            // the time slider's data, once it's opened: see "Through the years"
    let dust = [], labelOrder = [];
    let starNames = [];         // for the search: { star, keys }, the archetypes with the most linked cards first
    const shown = KINDS.map(() => true);
    // A route stands near the middle of the map, in a spot between the stars
    const crossroads = { name: 'Find a route', at: [0, 0, 0], then: { finders: 0, found: 0 } };
    const opened = () => (open === ROUTE ? crossroads : map.stars[open]);

    // ---------- Pictures ----------

    const glows = new Map();
    function glow(ink) {
        if (!glows.has(ink)) {
            const c = document.createElement('canvas');
            c.width = c.height = 64;
            const g = c.getContext('2d');
            const light = g.createRadialGradient(32, 32, 0, 32, 32, 32);
            light.addColorStop(0, '#fff');
            light.addColorStop(0.16, ink);
            light.addColorStop(0.4, `${ink}55`);
            light.addColorStop(1, `${ink}00`);
            g.fillStyle = light;
            g.fillRect(0, 0, 64, 64);
            glows.set(ink, c);
        }
        return glows.get(ink);
    }

    // ---------- The cards' pictures ----------

    const { cut, load } = window.SearchMapFaces;
    const solid = ink => {
        const c = document.createElement('canvas');
        c.width = FACE_W;
        c.height = FACE_H;
        const g = c.getContext('2d');
        g.fillStyle = ink;
        g.fillRect(0, 0, FACE_W, FACE_H);
        return [c, g];
    };
    const DARK = cut(solid('#0a1020')[0], FACE_W, FACE_H).half; // behind a card that's dimmed

    // Per kind of card what's drawn until its picture is there: its frame, with places for the picture and the text
    const plains = new Map();
    function plainCard(kind) {
        if (!plains.has(kind)) {
            const [c, g] = solid(PLAIN_INK[kind]);
            // Muted as a whole, so it lights up when its picture comes; then the picture, the text and the name
            [[0, 0, FACE_W, FACE_H, 0.45], [25, 54, 150, 150, 0.3], [14, 220, 172, 54, 0.16], [12, 12, 176, 25, 0.1]].forEach(([x, y, w, h, dark]) => {
                g.fillStyle = `rgba(16, 22, 48, ${dark})`;
                g.fillRect(x, y, w, h);
            });
            plains.set(kind, { id: `plain ${kind}`, face: cut(c, FACE_W, FACE_H) });
        }
        return plains.get(kind);
    }
    /** For a card without a picture: its name on its colour. */
    function namedCard(card) {
        const [c, g] = solid(PLAIN_INK[card.kind]);
        g.fillStyle = 'rgba(0, 0, 0, 0.18)';
        g.fillRect(15, 122, FACE_W - 30, FACE_H - 137);
        g.fillStyle = LIGHT_FRAMES.includes(card.kind) ? '#161b27' : '#fff';
        g.font = '700 26px Inter, sans-serif';
        g.textBaseline = 'top';
        let line = '', y = 15;
        for (const word of `${card.name} `.split(/(?<=[ -])/)) {
            if (line && g.measureText(line + word).width > FACE_W - 28) {
                g.fillText(line.trim(), 15, y);
                y += 30;
                line = '';
            }
            line += word;
        }
        g.fillText(line.trim(), 15, y);
        return cut(c, FACE_W, FACE_H);
    }

    const faces = new Map();    // per passcode its picture, in three sizes
    const missing = new Set();  // the ones that couldn't be loaded
    let naming = 0;             // names written for this frame; more would take too long
    /** What the pen needs of a card. */
    function look(card) {
        if ((saveData || missing.has(card.id)) && !faces.has(card.id)) {
            if (naming++ < 2) faces.set(card.id, namedCard(card));
            else refresh();
        }
        return { id: card.id, face: faces.get(card.id) || null, plain: plainCard(card.kind) };
    }

    const asked = new Set();
    let queue = [], loading = 0;
    let arrived = [];           // the ones the chip can have before they're in sight
    /** Fetches the real images of these cards, a few at a time; the ones asked for last go first, unless they can wait. */
    function wantImages(cards, later) {
        if (saveData) return;
        const fresh = cards.filter(c => !asked.has(c.id));
        queue = later ? [...queue, ...fresh] : [...fresh, ...queue.filter(c => !fresh.includes(c))];
        nextImage();
    }
    function nextImage() {
        while (loading < LOADS && queue.length) {
            const { id, name } = queue.shift();
            if (asked.has(id)) continue;
            asked.add(id);
            loading++;
            load([smallImage(id), fullImage(id)], FACE_W, FACE_H).then(face => {
                faces.set(id, face);
                if (name) arrived.push(id); // not one that's only in the list
                drawThumbs(id);
            }).catch(() => { missing.add(id); }).then(() => {
                refresh();
                loading--;
                nextImage();
            });
        }
    }
    /** Sends pictures to the chip while the camera is still on its way, a few per frame. */
    function sendAhead() {
        while (arrived.length && pen.keep(arrived[0], faces.get(arrived[0]))) arrived.shift();
    }

    // ---------- Drawing ----------

    // Lines: how wide, dashed or not, and faint for the many that are drawn at once
    const ARC = { width: 1, dashed: false, faint: true }, NEW_ARC = { width: 1, dashed: false }, HOT_ARC = { width: 1.6, dashed: false };
    const LINK = [{ width: 1.2, dashed: false, faint: true }, { width: 1.2, dashed: true, faint: true }];
    const STRONG_LINK = [{ width: 2.4, dashed: false }, { width: 2.4, dashed: true }];
    const GATE_LINE = { width: 1.2, dashed: false }, STRONG_GATE_LINE = { width: 2, dashed: false };

    /** Nothing of what's between these points can be in the picture. */
    const outside = (...at) => at.every(p => p.x < 0) || at.every(p => p.y < 0) || at.every(p => p.x > W) || at.every(p => p.y > H);

    /** Draws on the ordinary canvas, for browsers without fast WebGL 2. The calls are described in search-map-gl.js. */
    function plainPen() {
        // A line of one pixel of the screen takes a fraction of the time of a wider one, so on a sharp screen faint lines
        // are brighter instead. In groups they look the same, in fewer and bigger strokes; wider ones take longer that way.
        const thin = () => 1 + 0.45 * (dpr - 1);
        const groups = new Map(), GROUP = 250;
        const since = new Map(), FADE_MS = 280; // when each card's picture was first drawn: it fades in
        let now = 0, fading = false;
        const draw = ({ style, ink, alpha, path }) => {
            cx.strokeStyle = ink;
            cx.globalAlpha = alpha;
            cx.lineWidth = style.faint ? 1 / dpr : style.width;
            if (style.dashed) cx.setLineDash([6, 6]);
            cx.stroke(path);
            if (style.dashed) cx.setLineDash([]);
        };
        const outline = (x, y, w, h, by) => {
            cx.beginPath();
            cx.roundRect(x - by, y - by, w + 2 * by, h + 2 * by, w * 0.03 + by);
            cx.strokeStyle = '#fff';
        };
        return {
            chip: '',
            room() {},
            start() {
                now = performance.now();
                fading = false;
            },
            dot(x, y, size, alpha) {
                cx.fillStyle = '#c9d4ff';
                cx.globalAlpha = alpha;
                cx.fillRect(x, y, size, size);
            },
            glow(ink, x, y, r, alpha) {
                cx.globalAlpha = alpha;
                cx.drawImage(glow(ink), x - r, y - r, r * 2, r * 2);
            },
            ring(ink, x, y, r, alpha) {
                cx.globalAlpha = alpha;
                cx.strokeStyle = ink;
                cx.lineWidth = 1.5;
                cx.beginPath();
                cx.arc(x, y, r, 0, 7);
                cx.stroke();
            },
            line(style, ink, alpha, a, c, b, grown = 1) {
                let group = { style, ink, alpha, path: new Path2D(), lines: 0 };
                if (style.faint) {
                    group.alpha = alpha * thin();
                    const key = `${ink} ${Math.round(group.alpha * 100)} ${style.dashed}`, had = groups.get(key);
                    if (had && had.lines < GROUP) group = had;
                    else {
                        if (had) draw(had);
                        groups.set(key, group);
                    }
                    group.lines++;
                }
                const { path } = group;
                path.moveTo(a.x, a.y);
                if (!c) path.lineTo(b.x, b.y);
                else if (grown === 1) path.quadraticCurveTo(c.x, c.y, b.x, b.y);
                else {
                    const end = onCurve(a, c, b, grown);
                    path.quadraticCurveTo(a.x + (c.x - a.x) * grown, a.y + (c.y - a.y) * grown, end.x, end.y);
                }
                if (!style.faint) draw(group);
            },
            keep: () => true,
            card({ id, face, plain }, x, y, w, h, alpha, bright, edge) {
                if (bright < 1) {
                    cx.globalAlpha = alpha;
                    cx.drawImage(DARK, x, y, w, h);
                }
                if (face && !since.has(id)) since.set(id, now);
                const shown = face ? Math.min(1, (now - since.get(id)) / FADE_MS) : 0, size = w * dpr > FACE_W * 0.55 ? 'full' : 'half';
                cx.globalAlpha = alpha * bright;
                if (shown < 1) cx.drawImage(plain.face[size], x, y, w, h);
                if (face && shown < 1) fading = true;
                cx.globalAlpha *= shown;
                if (shown) cx.drawImage(face[size], x, y, w, h);
                if (!edge) return;
                outline(x, y, w, h, 0);
                cx.globalAlpha = alpha;
                cx.lineWidth = edge;
                cx.stroke();
            },
            frame(x, y, w, h, by, alpha) {
                outline(x, y, w, h, by);
                cx.globalAlpha = alpha;
                cx.lineWidth = 2;
                cx.stroke();
            },
            /** Faint lines wait until here, so what follows comes on top. */
            flush() {
                groups.forEach(draw);
                groups.clear();
            },
            end: () => fading,
            calls: () => 0
        };
    }

    // The graphics chip draws on a canvas of its own, under the ordinary one, which then only has the names
    const chipCanvas = document.createElement('canvas');
    let pen = null, written = true; // written: there's something on the ordinary canvas
    try { pen = window.SearchMapGL(chipCanvas, FACE_W, FACE_H); } catch (err) { console.warn('Search map:', err); }
    if (pen) {
        chipCanvas.className = 'sm-chip';
        chipCanvas.setAttribute('aria-hidden', 'true');
        canvas.before(chipCanvas);
        chipCanvas.addEventListener('webglcontextlost', () => { // the chip was needed elsewhere, or its driver restarted
            chipCanvas.remove();
            pen = plainPen();
            if (map) wake();
        });
    } else pen = plainPen();

    // ---------- Looking ----------

    const narrow = () => W < 700;
    const topStrip = () => (stacked.matches || narrow() ? 60 : 0); // the buttons' strip on a phone
    const tall = () => H - topStrip() > W * 1.25;
    const gateStrip = () => stacked.matches || narrow() || tall() || H < 420; // too little room at the sides
    /** The room the linked archetypes take from the opened constellation, in pixels. */
    function gateRoom() {
        if (seek) { // the names of the groups, the way back above the cards and the bar with the chosen one below them
            if (stacked.matches) return { left: 0, right: 0, top: low ? 0 : GATES_H, bottom: 0 };
            return { left: gateStrip() ? 20 : GROUPS_W, right: 20, top: (gateStrip() ? 108 : 56) - topStrip(), bottom: 92 };
        }
        if (open === ROUTE) return routeRoom();
        const steps = inside.room(), foot = inside.foot(); // the steps along the bottom, and what they add at the sides
        if (steps) return steps;
        const { then } = map.stars[open], some = outward => !!world && (world.near.some(n => n.outward === outward) || (!outward && world.isFound)); // only known once it's loaded
        const finders = then.finders || some(false), found = then.found || some(true), strip = gateStrip(), rows = stacked.matches;
        return {
            left: !strip && finders ? GATES_W : 0,
            right: !strip && found ? GATES_W : 0,
            top: rows && !low && !chain && finders ? GATES_H : 0,
            bottom: low ? 0 : rows ? foot + (found && !chain ? GATES_H : 0) : strip && finders + found ? Math.max(130, foot + 54) : foot
        };
    }
    /** Where the middle of an opened constellation is, seen from the middle of the stage. */
    function middle() {
        const { left, right, top, bottom } = gateRoom();
        return { sx: (left - right) / 2, sy: (top - bottom) / 2 };
    }
    const mapTilt = () => (H > W ? 0.95 : 0.6);
    const mapDistance = () => (narrow() ? 1500 : 1150) * focal / Math.min(W, H * 1.25) * 1.08 * mapScale();

    /** The camera's angles, worked out once per frame. */
    function lens() {
        const yaw = cam.yaw + sway;
        return { cy: Math.cos(yaw), sy: Math.sin(yaw), cp: Math.cos(cam.pitch), sp: Math.sin(cam.pitch), mx: W / 2 + cam.sx, my: (H + topStrip()) / 2 + cam.sy };
    }

    /** Where a point in space is on the canvas: x, y, how big things are there and how far away it is. */
    function project(x, y, z, o) {
        x -= cam.x;
        y -= cam.y;
        z -= cam.z;
        const across = x * o.cy + z * o.sy;
        const depth = z * o.cy - x * o.sy;
        const up = y * o.cp - depth * o.sp;
        const away = y * o.sp + depth * o.cp + cam.d;
        if (away < 0.02) return null;
        const scale = focal / away;
        return { x: o.mx + across * scale, y: o.my + up * scale, scale, away };
    }

    // ---------- One archetype's constellation ----------

    /** Which part each card of the file has at the time slider's moment; the ones that aren't out yet have none. */
    function partsOf(data) {
        const rows = [...data.links, ...data.more], { own, finders, found } = data;
        if (!past()) return data.cards.map((_, i) => (i < own ? OWN : i < own + finders ? FINDER : i < own + finders + found ? FOUND : EXTRA));
        const era = time.first + time.goal;
        const parts = data.cards.map((card, i) => (!card[7] || card[7] > era ? -1 : i < own ? OWN : EXTRA));
        // A link's one end is always a card of the archetype
        const linked = end => new Set(rows.filter(l => parts[l[0]] >= 0 && parts[l[1]] >= 0 && l[1 - end] < own).map(l => l[end]));
        const finds = linked(0), isFound = linked(1);
        data.past[0].filter(i => finds.has(i)).slice(0, MAX_FINDERS).forEach(i => { parts[i] = FINDER; });
        data.past[1].filter(i => isFound.has(i) && parts[i] === EXTRA).slice(0, MAX_FOUND).forEach(i => { parts[i] = FOUND; });
        return parts;
    }

    function buildWorld(star, data) {
        const parts = partsOf(data), place = new Map();
        parts.forEach((part, i) => { if (part >= 0) place.set(i, place.size); });
        const nodes = [...place].map(([i, id]) => {
            const [passcode, name, kind, line, tops, home, forbidden, , onRoute = 0] = data.cards[i];
            return {
                id, card: { id: passcode, name, kind, line, tops, home, forbidden: !!forbidden && !past(), route: onRoute }, part: parts[i],
                out: [], into: [], x: 0, y: 0, z: 0, at: null, box: null
            };
        });
        const cast = nodes.filter(n => n.part !== EXTRA);
        const links = [...data.links, ...data.more].filter(([from, to]) => place.has(from) && place.has(to)).map(([from, to, kind, say], n) => {
            const a = nodes[place.get(from)], b = nodes[place.get(to)];
            // "aside": not one of the constellation's own lines
            const aside = !((a.part === OWN || a.part === FINDER) && (b.part === OWN || b.part === FOUND));
            return { from: a.id, to: b.id, kind, say, aside, bend: ((n * 37) % 11 - 5) / 26, phase: (n * 0.6180339) % 1, via: null };
        });
        links.forEach(l => {
            const a = nodes[l.from], b = nodes[l.to];
            if (!l.aside || a.part === EXTRA) a.out.push(l);
            if (!l.aside || b.part === EXTRA) b.into.push(l);
        });
        const own = nodes.filter(n => n.part === OWN);
        const core = own.filter(n => n.out.length || n.into.length);
        const loose = own.filter(n => !n.out.length && !n.into.length);
        const size = clamp(1.22 / Math.sqrt(cast.length - Math.max(0, loose.length - ROW) + 3), core.length > CROWD ? 0.125 : 0.15, 0.36);
        nodes.forEach(n => { n.size = size * (n.part !== OWN ? 0.82 : n.out.length || n.into.length ? 1 : 0.6); });

        // Cards from elsewhere stand in a column on either side, unlinked cards in rows along the bottom
        const rows = Math.ceil(loose.length / ROW), each = Math.ceil(loose.length / rows), pitch = size * 0.97;
        const highest = Math.min(1.12, 1.36 - (rows - 1) * pitch);
        arrange(core, nodes, links, rows > 1 || rows && core.length > CROWD ? highest - 0.4 : 0.84);
        const column = (list, x) => list.forEach((n, i) => {
            const t = list.length > 1 ? i / (list.length - 1) * 2 - 1 : 0;
            n.x = x * (1 - t * t * 0.1);
            n.y = t * 0.8;
            n.z = 0.2 - (i % 2) * 0.4;
        });
        column(nodes.filter(n => n.part === FINDER), -1.72);
        column(nodes.filter(n => n.part === FOUND), 1.72);
        loose.forEach((n, i) => {
            const row = Math.floor(i / each), long = Math.min(each, loose.length - row * each);
            const t = (i % each - (long - 1) / 2) / (rows > 1 ? ROW : long) * 2;
            n.x = t * 1.25;
            n.y = highest + row * pitch + Math.abs(t) * 0.05;
            n.z = 0.7;
        });

        const near = [];
        data.near.forEach(([name, outward, rows]) => {
            const other = map.byName.get(name);
            if (other === undefined || (past() && map.stars[other].born > time.goal)) return;
            const via = rows.filter(([i]) => place.has(i)).map(([i, found]) => [place.get(i), found.filter(t => place.has(t)).map(t => place.get(t))]).filter(([, found]) => found.length);
            if (!via.length) return;
            const from = via.map(([i]) => i), to = [...new Set(via.flatMap(([, found]) => found))];
            const theirs = outward ? to : from, inCast = list => list.filter(i => nodes[i].part !== EXTRA);
            near.push({
                id: near.length, star: other, outward: !!outward, card: nodes[from[0]].card.name, found: to.length, more: from.length - 1, from, to, theirs,
                ends: inCast(theirs).length ? inCast(theirs) : inCast(outward ? from : to)
            });
        });
        // The other cards from elsewhere have a search that isn't only for this archetype ("1 Equip Spell"). That's no line
        // on the big map, or nearly everything would be linked, but their archetypes stand here too, as loose links.
        const others = new Map();
        links.forEach(l => {
            const outward = nodes[l.to].part === FOUND, far = nodes[outward ? l.to : l.from], other = map.byName.get(far.card.home);
            if (l.aside || far.part === OWN || other === undefined || other === star || (past() && map.stars[other].born > time.goal)) return;
            if (near.some(n => n.star === other && n.outward === outward)) return;
            const key = `${other} ${outward}`;
            if (!others.has(key)) others.set(key, { other, outward, first: far.id, from: new Map(), to: new Set() });
            const link = others.get(key);
            link.first = Math.min(link.first, far.id);
            if (!link.from.has(l.from)) link.from.set(l.from, l.say);
            link.to.add(l.to);
        });
        [...others.values()].sort((a, b) => a.first - b.first).forEach(({ other, outward, from, to }) => { // the best card first, as in the file
            const [[best, say]] = from, theirs = outward ? [...to] : [...from.keys()];
            near.push({
                id: near.length, star: other, outward, loose: data.says[say], mixed: new Set([...from.values()].map(s => data.says[s])).size > 1, card: nodes[best].card.name, found: to.size, more: from.size - 1, from: [...from.keys()], to: [...to], theirs, ends: theirs
            });
        });
        const notes = new Map((data.notes || []).filter(([from]) => place.has(from)).map(([from, say, note]) => [`${place.get(from)} ${say}`, note]));
        return { star, nodes, base: nodes.length, isFound: nodes.some(n => n.part === FINDER), cast, links, lines: links.filter(l => !l.aside).length, core, near, says: data.says, notes };
    }

    /** Places the archetype's own cards: those that find others drift to one side, what they find to the other. */
    function arrange(core, nodes, links, bottom) {
        if (!core.length) return;
        const random = dice(11);
        core.forEach(n => {
            const finds = n.out.filter(l => nodes[l.to].part === OWN).length;
            const found = n.into.filter(l => nodes[l.from].part === OWN).length;
            n.flow = finds + found ? (found - finds) / (finds + found) : 0;
            n.x = n.flow * 0.9 + (random() - 0.5) * 0.5;
            n.y = (random() - 0.5) * 1.6;
            n.z = (random() - 0.5) * 1.4;
        });
        const inner = links.filter(l => nodes[l.from].part === OWN && nodes[l.to].part === OWN);
        const push = 1.05 * 1.05 / core.length * 1.5;
        const pull = 0.9 * Math.min(1, CROWD / core.length); // a big archetype needs the middle too
        const ROUNDS = 260;
        for (let round = 0; round < ROUNDS; round++) {
            const step = (0.05 * (1 - round / ROUNDS) + 0.004) * 2.2;
            core.forEach(n => { n.force = { x: (n.flow * 1.05 - n.x) * pull, y: -n.y * 0.55, z: -n.z * 0.8 }; });
            for (let a = 0; a < core.length; a++) {
                for (let b = a + 1; b < core.length; b++) {
                    const p = core[a], q = core[b];
                    const dx = p.x - q.x, dy = (p.y - q.y) * 0.8, dz = (p.z - q.z) * 0.35;
                    const k = push / (dx * dx + dy * dy + dz * dz + 0.002);
                    p.force.x += dx * k * 4; p.force.y += dy * k * 5; p.force.z += dz * k * 5;
                    q.force.x -= dx * k * 4; q.force.y -= dy * k * 5; q.force.z -= dz * k * 5;
                }
            }
            inner.forEach(l => {
                const p = nodes[l.from], q = nodes[l.to];
                const k = 0.1 / Math.sqrt(p.out.length + q.into.length);
                const dy = (q.y - p.y) * k, dz = (q.z - p.z) * k;
                p.force.y += dy; q.force.y -= dy;
                p.force.z += dz; q.force.z -= dz;
            });
            core.forEach(n => ['x', 'y', 'z'].forEach(axis => { n[axis] += clamp(n.force[axis] * step, -0.12, 0.12); }));
        }
        const few = core.length < 4;
        fit(core, 'x', few ? 0.6 : 1.12);
        fit(core, 'y', few ? 0.4 : (bottom + 0.84) / 2);
        core.forEach(n => { n.y += (bottom - 0.84) / 2; });
        fit(core, 'z', 0.55, true);
    }

    function fit(list, axis, half, onlyShrink) {
        const values = list.map(n => n[axis]);
        const lo = Math.min(...values), hi = Math.max(...values);
        let k = hi - lo > 0.01 ? half * 2 / (hi - lo) : 1;
        if (onlyShrink) k = Math.min(1, k);
        list.forEach(n => { n[axis] = (n[axis] - (lo + hi) / 2) * k; });
    }

    /** A card's place in the big map. Finders are at the left of a wide stage and at the top of a tall one. */
    function placeOf(n, wide, room = gateRoom()) {
        const [x, y, z] = map.stars[open].at;
        if (tall()) return [x + n.y * 0.84 * wide * LOCAL, y + n.x * 0.92 * LOCAL, z + n.z * LOCAL];
        const { left, right } = room;
        const across = n.part !== OWN && left + right ? n.x * 0.87 : n.x; // closer in, next to the gates
        return [x + across * LOCAL, y + n.y * wide * LOCAL, z + n.z * LOCAL];
    }
    // ---------- A small map: only the cards that matter, in rows ----------

    const busyRows = () => !!seek || !!chain || picked >= 0 || nearOpen >= 0;
    const inRows = () => stacked.matches && (!whole || busyRows() || !!route || inside.shows());
    const ends = (n, way) => [...new Set(n[way].filter(l => shown[l.kind]).map(l => (way === 'out' ? l.to : l.from)))];
    const degree = n => n.out.length + n.into.length;
    const byDegree = (a, b) => degree(b) - degree(a) || b.card.tops - a.card.tops;

    /** The archetype's cards with the most links. */
    function bestCards() {
        const all = world.nodes.filter(n => n.part === OWN);
        const own = world.core.length && all.length > BEST ? world.core : all;
        return [...own].sort(byDegree).slice(0, BEST);
    }
    /** The rows, from what finds to what's found: { ids, more: how many are left out }. The ids below 0 are of search-map-inside.js. */
    function layers(most) {
        const cut = list => ({ ids: list.map(i => world.nodes[i]).sort(byDegree).slice(0, most).map(n => n.id), more: Math.max(0, list.length - most) });
        if (route) return routeRows(most);
        if (chain) {
            return Array.from({ length: chain.steps + 1 }, (_, s) => ({ ids: [...chain.step].filter(([, at]) => at === s).map(([i]) => i), more: 0 }));
        }
        if (inside.shows()) return inside.layers(most);
        if (nearOpen >= 0) {
            const { from, to } = world.near[nearOpen];
            return [cut(from), cut(to.filter(i => !from.includes(i)))];
        }
        if (picked >= 0) {
            const n = world.nodes[picked], into = ends(n, 'into').filter(i => i !== picked);
            return [cut(into), { ids: [picked], more: 0 }, cut(ends(n, 'out').filter(i => i !== picked && !into.includes(i)))];
        }
        return [{ ids: bestCards().sort((a, b) => (a.flow || 0) - (b.flow || 0)).map(n => n.id), more: 0 }];
    }

    /** The largest cards with which the rows fit in w by h pixels. */
    function fitRows(list, w, h) {
        const gap = !route || low ? 14 : route.b >= 0 ? 26 : 40; // with the number of steps over each row, and the first card's name
        const single = route && !route.levels.length; // a route is one row
        for (let c = single ? Math.min(84, Math.floor(w / list[0].ids.length / 1.27)) : 84; ; c--) {
            const across = Math.max(1, Math.floor(w / (c * 1.14)));
            const rows = list.flatMap(({ ids, more }, layer) => {
                const n = Math.ceil(ids.length / across), each = Math.ceil(ids.length / n);
                return Array.from({ length: n }, (_, r) => ({ layer, ids: ids.slice(r * each, (r + 1) * each), more: r === n - 1 ? more : 0 }));
            });
            const space = Math.min(w / Math.max(...rows.map(r => r.ids.length + (r.more ? 0.5 : 0))), c * 2);
            const pitch = c * FACE_H / FACE_W * 1.08 + (space >= 70 ? 16 : 0);
            const high = rows.length * pitch + (list.length - 1) * gap;
            const spare = list.length > 1 || rows.length < 2 ? 0 : clamp((h - high) / (rows.length - 1), 0, 40); // to see the lines
            if (high <= h || c <= 12) return { c, rows, space, spare, pitch: pitch + spare, gap: list.length > 1 ? gap + clamp((h - high) / (list.length - 1), 0, 22) : 0 };
        }
    }

    /** Gives every card its place in the rows, and brings the camera back to where it shows them all. */
    function settle(atOnce) {
        if (!world || !stacked.matches) return;
        world.nodes.forEach(n => { n.slot = null; });
        if (inRows()) {
            const { top, bottom } = gateRoom();
            const h = Math.max(40, H - topStrip() - top - bottom - 12), unit = ROWS_HALF / (W / 2);
            if (seek) seekRows(h, unit);
            const list = seek ? [] : layers(ROW_MOST * (h > 300 ? 2 : 1)).filter(l => l.ids.length);
            const { c, rows, space, spare, pitch, gap } = list.length ? fitRows(list, W - 20, h) : { rows: list };
            const full = rows.length * pitch - spare + (list.length - 1) * gap;
            rows.forEach(({ layer, ids, more }, r) => {
                const y = -full / 2 + r * pitch + layer * gap + c * FACE_H / FACE_W / 2;
                ids.forEach((i, k) => {
                    const x = (k - (ids.length - 1 + (more ? 0.5 : 0)) / 2) * space;
                    (i < 0 ? inside.bridge(-1 - i) : world.nodes[i]).slot = { x: x * unit, y: y * unit, w: c * unit, space: space * unit, more: k === ids.length - 1 ? more : 0 };
                });
            });
        }
        if (atOnce) world.nodes.forEach(n => { n.now = null; });
        const home = { ...overview(), ...middle() };
        if (flight) Object.assign(flight.to, home);
        else if (atOnce) return;
        else flyTo({ ...home, yaw: 0, pitch: 0.06 }, 450);
    }

    /** Where a card is now: on a small map it glides to its place, or fades. */
    function glide(n, wide, part, now, room) {
        if (n.part === SEEKER && !stacked.matches) return float(n, part, now);
        if (route) return glideRoute(n, part);
        const [x, y, z] = placeOf(n, wide, room), size = n.size * Math.sqrt(wide) * LOCAL * (narrow() ? 1.3 : 1);
        const extra = n.part === EXTRA;
        if (!stacked.matches) {
            // While browsing, the other cards from elsewhere make room; one that's a card in between now is with those
            const due = extra || (seek && n.part !== OWN) || inside.takes(n) ? 0 : 1;
            n.fade = n.fade === undefined || Math.abs(due - n.fade) < 0.01 ? due : n.fade + (due - n.fade) * part;
            return { x, y, z, w: size, show: n.fade };
        }
        const [sx, sy, sz] = opened().at;
        const to = !inRows() ? (extra ? null : { x, y, z, w: size, show: 1 }) : n.slot ? { x: sx + n.slot.x, y: sy + n.slot.y, z: sz, w: n.slot.w, show: 1 } : null;
        if (!n.now || (to && n.now.show < 0.03)) n.now = { ...(to || { x, y, z, w: size }), show: n.now || !to ? 0 : 1 };
        if (!to) n.now.show *= 1 - part;
        else Object.keys(to).forEach(key => { n.now[key] += (to[key] - n.now[key]) * part; });
        return n.now;
    }

    /** The camera distance that shows a whole constellation. */
    function starDistance() {
        if (inRows()) return ROWS_HALF * focal / (W / 2);
        if (route) return routeDistance();
        const { left, right, top, bottom } = gateRoom();
        const w = (W - left - right) / 2, h = (H - topStrip() - top - bottom) / 2;
        if (seek) {
            const half = (SEEK_RIGHT - WALL_OUT) / 2;
            return (tall() ? Math.max(1.02 * focal / w, 0.92 * half * focal / h) : Math.max(half * focal / w, 1.32 * focal / h)) * LOCAL;
        }
        return (tall() ? Math.max(1.02 * focal / w, 2.02 * focal / h) : Math.max((inside.shows() ? 1.72 : left + right ? 1.95 : 2.16) * focal / w, 1.32 * focal / h)) * LOCAL;
    }
    /** Where the camera stands to show the whole map, or the whole opened constellation. */
    function overview() {
        const [x, y, z] = open < 0 ? [0, 0, 0] : opened().at;
        const aside = seek && !stacked.matches ? (WALL_OUT + SEEK_RIGHT) / 2 * LOCAL : 0; // the middle of the wall and the constellation
        return { x: tall() ? x : x + aside, y: tall() ? y + aside * 0.92 : y, z, d: open < 0 ? mapDistance() : starDistance() };
    }
    /** How far the shorter way across can stretch to fill the stage. */
    function stretch() {
        const seen = (tall() ? W : H - gateRoom().bottom - gateRoom().top) / 2 * starDistance() / LOCAL / focal;
        return clamp(seen / (tall() ? 1.06 : 1.32), 1, 1.55);
    }

    /** Everything a card can lead to, step by step. What's sent to the GY or Forbidden doesn't carry the chain on. */
    function reach(from) {
        const step = new Map([[from, 0]]);
        const line = [from];
        const used = new Set();
        for (const n of line) {
            for (const l of world.nodes[n].out) {
                if (l.kind === SENDS || !shown[l.kind] || world.nodes[l.to].card.forbidden) continue;
                if (!step.has(l.to)) {
                    step.set(l.to, step.get(n) + 1);
                    line.push(l.to);
                }
                if (step.get(l.to) === step.get(n) + 1) used.add(l);
            }
        }
        return { from, step, used, steps: Math.max(...step.values()) };
    }

    // ---------- Moving around ----------

    function flyTo(to, ms, hop) {
        cam.yaw = Math.atan2(Math.sin(cam.yaw), Math.cos(cam.yaw)); // the short way round, however often it has turned
        wake();
        if (still.matches || !ms) {
            Object.assign(cam, to);
            flight = null;
            return;
        }
        flight = { from: { ...cam }, to: { ...cam, ...to }, began: performance.now(), ms, hop };
    }

    function showMap() {
        open = -1;
        world = seek = route = null;
        showPeek(-1);
        picked = hoverCard = nearOpen = -1;
        chain = null;
        queue = [];
        inside.depart(-1);
        paths.box();
        flyTo({ x: 0, y: 0, z: 0, d: mapDistance(), pitch: mapTilt(), sx: 0, sy: mapShift() }, 1900);
        tell('place', {});
        renderSide();
        renderGates();
        renderTrail();
    }

    /** Brings a star of the big map to the middle of what the search results leave free, near enough to read the names around it. */
    function centreStar(i) {
        meet(i);
        const [x, y, z] = map.stars[i].at, far = mapDistance();
        const free = hitBox.getBoundingClientRect().left - stage.getBoundingClientRect().left;
        const sx = free < W && free > W * 0.4 ? (free - W) / 2 : 0;
        flyTo({ x, y, z, d: clamp((flight ? flight.to : cam).d, far * 0.35, far * 0.65), sx, sy: 0 }, 900);
    }

    /** A tapped star: says what it is and lights up its links. The bar's button, or another tap on the star, opens it. */
    function showPeek(i) {
        peek = i;
        if (i >= 0) holdTime();
        const bar = i >= 0;
        peekBox.hidden = !bar;
        stage.classList.toggle('has-peek', bar);
        if (!bar) return;
        const s = map.stars[i].then;
        $('sm-peek-say').innerHTML = `<b>${esc(map.stars[i].name)}</b><span>${paths.ready() ? paths.say(i) : s.finders || s.found ? `${count(s.finders, 'archetype')} can find its cards, its cards find ${s.found || 'none'}` : 'Not linked to other archetypes'}</span>`;
        centreStar(i);
    }

    /** Leaves for an archetype, or for a route: nothing is chosen there yet, and the camera is on its way. */
    function setOut(i, going = null) {
        const wasOpen = open >= 0;
        paths.hold();
        open = i;
        route = going;
        world = seek = null;
        showPeek(-1);
        picked = hoverCard = hoverStar = nearOpen = -1;
        whole = false;
        chain = null;
        queue = [];
        inside.depart(i === ROUTE ? -1 : i);
        inside.box();
        stoodFor = '';
        pen.room(ROOM); // before it takes off, as these take a moment
        PLAIN_INK.forEach((_, kind) => plainCard(kind));
        const [x, y, z] = opened().at;
        // From one constellation to another the camera rises, crosses and dives
        const hop = wasOpen ? Math.min(500, 60 + Math.hypot(cam.x - x, cam.y - y, cam.z - z) * 0.55) : 0;
        flyTo({ x, y, z, d: starDistance(), yaw: 0, pitch: 0.06, ...middle() }, hop ? 2600 : 2300, hop);
    }

    /** Opens an archetype, and picks one of its cards when a passcode is given; browsing: one of the cards that find it. */
    function showStar(i, passcode, browsing) {
        const star = map.stars[i];
        if (i === open && world) {
            if (browsing) browse({ passcode });
            else {
                if (seek) endBrowse();
                pickPasscode(passcode);
                refit();
            }
            return;
        }
        holdTime();
        meet(i);
        setOut(i);
        tell('place', { name: star.name, attribute: star.attribute });
        renderSide();
        renderGates();
        renderTrail();
        const movedOn = () => open !== i || !!world || !!route;
        getJson(`archetypes/${star.slug}.json`).then(async data => {
            if (movedOn()) return;
            const built = buildWorld(i, data);
            await new Promise(next => { setTimeout(next); }); // the camera is flying: let it go on before the rest
            if (movedOn()) return;
            worldData = data;
            const expected = starDistance();
            world = built;
            inside.arrive();
            inside.box();
            pen.room(data.cards.length + Math.max(0, ...(data.groups || []).map(([, cards]) => cards))); // also for a group that's browsed
            arrived = world.cast.map(n => n.card.id).filter(id => faces.has(id));
            // With only loose links there's a side for them after all, so the middle moves
            if (flight) Object.assign(flight.to, { d: starDistance() }, middle());
            else Object.assign(cam, cam.d === expected ? { d: starDistance() } : null, middle());
            stoodFor = standing();
            wake();
            const best = [...world.cast].sort((a, b) => b.out.length + b.into.length - a.out.length - a.into.length).map(n => n.card);
            wantImages(best);
            if (browsing) browse({ passcode });
            else {
                if (!pickPasscode(passcode)) renderGates();
            }
        }).catch(() => {
            if (open === i) side.insertAdjacentHTML('beforeend', '<p>These cards could not be loaded. Check your connection and open the archetype again.</p>');
        });
    }

    /** Says whether the names at the sides were drawn with it. */
    function pickPasscode(passcode) {
        const node = inside.takePasscode(passcode) ? undefined : world.nodes.find(n => n.card.id === passcode && n.part !== SEEKER);
        if (!node && past() && worldData.cards.some(([id]) => id === passcode)) { // it came later
            toNow(passcode);
            return true;
        }
        picked = -1;
        nearOpen = -1;
        chain = null;
        if (node) {
            setWalk(node.id);
            inside.clear();
        }
        picked = node ? node.id : -1;
        if (node) litImages(node.id);
        return renderSide();
    }

    let stoodFor = '';          // the place the camera last got for the steps of an opened archetype
    const standing = () => JSON.stringify({ ...overview(), ...middle() });
    /** Draws an opened archetype anew after a choice in search-map-inside.js; it slides over when there's other room for it. */
    function refit() {
        if (stacked.matches) inside.box(); // settle() has to know the room; elsewhere it comes with the names
        if (!renderSide()) renderGates();
        if (stacked.matches) return; // settle() has seen to it
        const now = standing();
        if (now === stoodFor) return;
        stoodFor = now;
        const home = { ...overview(), ...middle() };
        if (flight && flight.began + flight.ms - performance.now() > 600) Object.assign(flight.to, home);
        else {
            flyTo(home, 900); // turned as it is
            if (flight) flight.slide = true; // the names stay in sight
        }
    }

    /** From a card to one it's linked with, the arrows go through all of those; else through the best linked cards. */
    function setWalk(i) {
        const from = world.nodes[picked];
        walk = from ? [...new Set([...ends(from, 'into'), ...ends(from, 'out')])] : bestCards().map(n => n.id);
        if (!walk.includes(i)) walk = bestCards().map(n => n.id);
    }
    /** Leaves the time slider's moment, in an opened archetype. */
    function toNow(passcode) {
        setTime(time.last);
        holdTime();
        world = buildWorld(open, worldData);
        inside.arrive();
        wantImages([...world.cast].sort(byDegree).map(n => n.card));
        if (!pickPasscode(passcode)) renderGates();
        if (!stacked.matches) flyTo({ ...overview(), ...middle(), yaw: 0, pitch: 0.06 }, 450);
    }

    function pick(i, walking) {
        if (seek) endBrowse();
        if (!walking && i !== picked) setWalk(i);
        nearOpen = -1;
        inside.clear();
        picked = i;
        chain = null;
        litImages(i);
        remember();
        renderSide();
    }

    function play(i) {
        if (i !== picked) setWalk(i);
        nearOpen = -1;
        inside.clear();
        picked = i;
        chain = { ...reach(i), ms: STEP_MS, began: performance.now() - (still.matches ? 1e6 : 0), told: -1, rung: -1 };
        wantImages([...chain.step.keys()].map(n => world.nodes[n].card));
        remember();
        renderSide();
    }

    /** Shows the cards that link this archetype with another one. */
    function showNear(id) {
        picked = -1;
        chain = null;
        nearOpen = id;
        const { from, to } = world.near[id];
        wantImages([...from, ...to].map(i => world.nodes[i].card));
        remember();
        renderSide();
    }

    function unpick() {
        picked = nearOpen = -1;
        chain = null;
        inside.clear();
        remember();
        renderSide();
    }
    /** Something that's picked, and that Escape and a click beside it unpick. */
    const anyPicked = () => picked >= 0 || nearOpen >= 0 || !!inside.sel();

    /** The picked card and what it's linked with get their real images first. */
    function litImages(i) {
        const n = world.nodes[i];
        wantImages([n.card, ...n.out.map(l => world.nodes[l.to].card), ...n.into.map(l => world.nodes[l.from].card)]);
    }

    // The address: #archetype or #archetype/passcode. Opening an archetype is a step for the back button, a card isn't.
    // Browsing what finds it is a step too, and state.browse says that the step before it is the archetype itself.
    const starAddress = i => `#${map.stars[i].slug}${seek ? '' : inside.address()}`;
    const trailState = () => ({ trail: trail.map(i => map.stars[i].slug) });
    /** Opening an archetype adds it to the trail; opening one that's already on the trail goes back to there. */
    function walkTo(i) {
        const at = trail.indexOf(i);
        trail = at < 0 ? [...trail, i].slice(-TRAIL_MAX) : trail.slice(0, at + 1);
    }
    function goToStar(i, passcode) {
        if (i === open && !passcode) {
            if (seek) leaveBrowse();
            else if (anyPicked()) unpick();
            return;
        }
        if (seek) remember(); // the step back is to the card that's chosen now
        if (i !== open) {
            walkTo(i);
            inside.enter();
            history.pushState(trailState(), '', starAddress(i) + (passcode ? `/${passcode}` : ''));
        }
        showStar(i, passcode);
    }
    function goToMap() {
        if (seek) remember();
        history.pushState(trailState(), '', (paths.on() && paths.address()) || location.pathname + location.search);
        showMap();
    }
    function remember() {
        const chosen = seek ? seek.at : picked;
        history.replaceState(seek ? { ...trailState(), browse: !!(history.state && history.state.browse) } : trailState(), '',
            starAddress(open) + (seek ? `/${FOUND_BY}` : '') + (chosen >= 0 ? `/${world.nodes[chosen].card.id}` : ''));
    }
    /** Shows what the address says. Returns false for an archetype the map doesn't have. */
    function followAddress() {
        const [name, ...path] = location.hash.slice(1).split('/'), i = map.bySlug.get(name), browsing = path[0] === FOUND_BY;
        const rest = i === undefined || browsing ? path : inside.follow(i, path), passcode = rest[browsing ? 1 : 0], onRoute = name === ROUTE_SLUG && i === undefined, onPaths = name === PATHS_SLUG && i === undefined;
        const saved = history.state && history.state.trail, listed = onRoute && history.state && history.state.listed;
        if (Array.isArray(saved)) trail = saved.map(slug => map.bySlug.get(slug)).filter(star => star !== undefined);
        if (i !== undefined) walkTo(i);
        history.replaceState(browsing ? { ...history.state, ...trailState() } : { ...trailState(), ...(listed && { listed }) }, '');
        if (i !== undefined) showStar(i, Number(passcode), browsing);
        else if (onRoute) showRoute(Number(rest[0]) || 0, Number(rest[1]) || 0, { example: !rest.length, sift: rest[2] });
        else {
            if (onPaths) closeTime();
            paths.follow(rest);
            showMap();
        }
        return !name || onRoute || onPaths || i !== undefined;
    }

    // ---------- Every frame ----------

    const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2);

    // The map is only drawn as often as it's worth: up to 60 times a second (or what the screen does up to 90) while
    // something happens, about 30 while it only drifts, and not at all once nobody has touched it for a while. Then the
    // drift slows down first, and one last picture is drawn with all the screen's pixels. wake() starts it again.
    const BUSY_GAP = 11, DRIFT_GAP = 24;    // ms between two pictures, at least; a bit less than meant, as no screen is exact
    const BUSY_MS = 700;                    // this long after a movement or key press something can still be moving
    const REST_MS = 30000, AWAY_MS = 3000;  // when it comes to rest: untouched, and while another window is being used
    let ticking = false;        // frames are being asked for
    let used = 0;               // when someone last did something
    let drift = still.matches ? 0 : 1; // how fast it moves by itself: 1, or on its way to 0 before the rest

    function wake() {
        used = performance.now();
        refresh();
    }
    /** Draws it at least once more, without keeping it awake. */
    function refresh() {
        if (ticking || !map) return;
        ticking = true;
        requestAnimationFrame(frame);
    }
    const busyAt = now => !!(flight || aim || zooming || hands.size || now - used < BUSY_MS || (time && (time.playing || !time.settled)) || paths.busy() || (seek && now - seek.moved < FLOCK_MS) || (chain && now - chain.began < (chain.steps + 1) * chain.ms));

    // A computer that can't keep up gets fewer pixels: the next of these shares of the screen's own, but not less than
    // "least" per pixel of the page. The last level also leaves out part of the faint lines and of the stars behind an
    // archetype. The big map and an opened archetype each have their level, as one can be much heavier than the other.
    const STEPS = [{ share: 1, least: 1 }, { share: 0.75, least: 1 }, { share: 0.6, least: 1 }, { share: 0.5, least: 0.75, lean: true }];
    const SLOW_MS = 22, WATCHED = 30;       // too slow when half of this many pictures take longer than that
    const VERY_SLOW_MS = 40, SOON = 10;     // then this many are enough, and it's two levels at once
    const MOST_TRIES = 2;                   // so often it goes up again and turns out to be too slow after all
    const levels = [0, 1].map(() => ({ at: 0, slow: 0, fast: 0, tries: 0, up: -1e9, off: false, gaps: [] }));
    let sharp = 1, lastTick = 0, drew = false, lean = false;
    const ratioAt = level => Math.max(Math.min(STEPS[level].least, sharp), sharp * STEPS[level].share);
    /** The levels that differ on this screen. */
    const ladder = () => STEPS.map((_, i) => i).filter(i => !i || ratioAt(i) < ratioAt(i - 1));
    function setRatio(ratio) {
        dpr = ratio;
        const fit = (c, by) => {
            const w = Math.round(W * by), h = Math.round(H * by);
            if (c.width === w && c.height === h) return;
            c.width = w;
            c.height = h;
            written = true;
        };
        fit(canvas, textRatio());
        if (pen.chip) fit(chipCanvas, ratio);
    }
    const textRatio = () => (pen.chip ? sharp : dpr); // names alone are quickly drawn, so they stay sharp
    function setLevel(level) {
        lean = !!STEPS[level].lean;
        setRatio(ratioAt(level));
    }
    /**
     * Takes the time a picture took. Too long: a level down. If even the lowest one doesn't help, something else holds
     * it up, such as a battery saver, and it gets all its pixels back for good. With time to spare it goes up again.
     */
    function watchSpeed(gap, now) {
        const level = levels[open < 0 ? 0 : 1];
        if (level.off) return;
        const { gaps } = level;
        gaps.push(gap);
        if (gaps.length < SOON) return;
        const ms = [...gaps].sort((a, b) => a - b)[gaps.length >> 1];
        if (gaps.length < WATCHED && ms < VERY_SLOW_MS) return;
        level.gaps = [];
        level.fast = ms < SLOW_MS * 0.8 ? level.fast + 1 : 0;
        const steps = ladder(), step = steps.indexOf(level.at), last = steps.length - 1;
        if (ms > SLOW_MS) {
            if (!level.at) level.slow = ms;
            if (step < last) {
                if (now - level.up < 10000) level.tries++;
                level.at = steps[Math.min(last, step + (ms > VERY_SLOW_MS ? 2 : 1))];
            } else if (level.at && ms > level.slow * 0.9) {
                level.at = 0;
                level.off = true;
            }
        } else if (level.at && level.fast > 5 && level.tries < MOST_TRIES) {
            level.at = steps[step - 1];
            level.up = now;
            level.fast = 0;
        }
    }

    /** With ?speed in the address: how fast it goes and what draws it. Nothing of it leaves the page. */
    const meter = new URLSearchParams(location.search).has('speed') ? document.createElement('pre') : null;
    const measured = { since: 0, pictures: 0, ms: 0 };
    if (meter) {
        meter.className = 'sm-meter';
        stage.append(meter);
    }
    function tellSpeed(now, ms) {
        const m = measured;
        m.pictures++;
        m.ms += ms;
        if (now - m.since < 500) return;
        const level = levels[open < 0 ? 0 : 1];
        meter.textContent = [
            `${Math.round(m.pictures * 1000 / (now - m.since))} pictures a second${busyAt(now) ? '' : ' (30 is meant while it drifts)'}`,
            `${(m.ms / m.pictures).toFixed(1)} ms of work for each`,
            `drawn by: ${pen.chip || 'the processor (no graphics chip)'}`,
            `${Math.round(W * dpr)} × ${Math.round(H * dpr)} pixels, ${dpr.toFixed(2)} of ${(window.devicePixelRatio || 1).toFixed(2)}, level ${level.at}${level.off ? ' (fixed)' : ''}`,
            world ? `${world.cast.length} cards, ${world.lines} lines` : `${map.stars.length} stars, ${map.arcs.length} lines`
        ].join('\n');
        Object.assign(m, { since: now, pictures: 0, ms: 0 });
    }

    function frame(now) {
        if (climbs.shown() && world && !flight) { // the stairs of a climb lie over it; wake() is called when they're gone
            ticking = drew = false;
            return;
        }
        const busy = busyAt(now), resting = !busy && now - used > (still.matches ? BUSY_MS : document.hasFocus() ? REST_MS : AWAY_MS);
        if (resting && !drift) {
            ticking = drew = lean = false;
            setRatio(sharp);
            if (paint(now, 0)) refresh(); // there are card pictures left to send to the chip
            return;
        }
        requestAnimationFrame(frame);
        if (drew && !flight) watchSpeed(now - lastTick, now);
        lastTick = now;
        drew = now - lastFrame >= (busy ? BUSY_GAP : DRIFT_GAP);
        if (!drew) return;
        const seconds = Math.min(0.05, (now - lastFrame) / 1000);
        lastFrame = now;
        drift = still.matches ? 0 : clamp(drift + (resting ? -seconds / 2 : seconds), 0, 1);
        setLevel(levels[open < 0 ? 0 : 1].at);
        const began = meter ? performance.now() : 0;
        if (flight) moveCamera(now);
        else if (aim) fly(seconds);
        if (zooming) zoomOn(seconds);
        if (time) passTime(seconds);
        paths.pass(seconds);
        showBack();
        showCentre();
        if (!still.matches && !hands.size) {
            if (open < 0) {
                if (peek < 0 && !(touched && astray())) cam.yaw += 0.027 * drift * seconds; // it lies still for a finger that's looking for a star
                sway *= Math.exp(-2.4 * seconds);
            } else sway += (Math.sin(now / 4200) * (inRows() ? 0.05 : seek ? 0.12 : 0.2) - sway) * (1 - Math.exp(-1.2 * drift * seconds));
        }
        paint(now, seconds);
        if (meter) tellSpeed(now, performance.now() - began);
    }

    /** True when it isn't all there yet. */
    function paint(now, seconds) {
        cx.setTransform(textRatio(), 0, 0, textRatio(), 0, 0);
        if (written || !pen.chip) cx.clearRect(0, 0, W, H);
        written = false;
        naming = 0;
        pen.start(W, H, dpr);
        sendAhead();
        const o = lens();
        const there = !!world && cam.d < CLOSE / 2 && !(flight && !flight.slide && now < flight.began + flight.ms * 0.7);
        gateBox.classList.toggle('is-on', there && !(chain && stacked.matches)); // a chain needs their room
        gateFade = there ? Math.min(1, gateFade + 3 * seconds) : 0;
        drawMap(o, now);
        if (world && cam.d < CLOSE) drawCards(o, now);
        cx.globalAlpha = 1;
        return pen.end();
    }

    /**
     * With both mouse buttons down: moves the camera straight at what's under the pointer, and turns it that way, so
     * that ends up in the middle. Turning is around the camera itself; dragging turns around the point it looks at.
     * An arrow of the axes moves it along the screen's x, y or z, without turning.
     */
    function fly(seconds) {
        const want = flying || pushing ? 1 : 0;
        thrust = still.matches ? want : thrust + (want - thrust) * (1 - Math.exp(-6 * seconds));
        if (!want && thrust < 0.01) {
            aim = null;
            thrust = 0;
            return;
        }
        const home = overview(), o = lens();
        const ahead = ({ cy, sy, cp, sp }) => ({ x: -sy * cp, y: sp, z: cy * cp });
        const [right, down, on] = aim.push || [(clamp(aim.x, 0, W) - o.mx) / focal, (clamp(aim.y, 0, H) - o.my) / focal, 1];
        const front = ahead(o), step = Math.max(home.d, cam.d) * (open < 0 ? 0.27 : 0.21) * thrust * seconds / Math.hypot(on, right, down);
        const way = {
            x: front.x * on + right * o.cy + down * o.sy * o.sp,
            y: front.y * on + down * o.cp,
            z: front.z * on + right * o.sy - down * o.cy * o.sp
        };
        const axes = ['x', 'y', 'z'];
        const off = axes.map(axis => cam[axis] - front[axis] * cam.d - home[axis]); // the camera, from the middle
        const next = off.map((v, i) => v + way[axes[i]] * step);
        // There's nothing to see far outside, so there it slides along the edge
        const far = Math.hypot(...next), edge = Math.max(home.d * 1.5, Math.hypot(...off));
        const keep = Math.min(1, edge / far);

        const turn = aim.push ? 0 : 1.7 * thrust * seconds;
        cam.yaw -= Math.atan(right) * turn;
        cam.pitch = clamp(cam.pitch + Math.atan(down) * turn, -1.3, 1.3);
        // The point it looks at comes closer first and then stays ahead of it
        cam.d = Math.max(home.d * (open < 0 ? 0.22 : 0.35), cam.d - Math.max(0, step * on));
        if (open < 0) { // taken over on the way back from a constellation
            const rest = Math.exp(-4 * seconds);
            cam.sx *= rest;
            cam.sy *= rest;
        }
        const looks = ahead(lens());
        axes.forEach((axis, i) => { cam[axis] = home[axis] + next[i] * keep + looks[axis] * cam.d; });
    }

    // ---------- Through the years ----------

    // The time slider under the big map. Its last place is "now", the map as it always is; the others are months.
    // Iconic formats: name, the last month whose cards it has (the month before the next big set), and what it was
    const FORMATS = [
        ['GOAT', 2005, 7, 'Chaos and control decks with Pot of Greed and Scapegoat, years before Synchro Monsters.'],
        ['TeleDAD', 2008, 11, 'Emergency Teleport and Dark Armed Dragon in one explosive deck, at the start of the Synchro era.'],
        ['Edison', 2010, 4, 'The early Synchro era, loved for how many different decks could win.'],
        ['Tengu Plant', 2011, 9, 'Reborn Tengu and a Plant engine: flexible Synchro decks that play for resources.'],
        ['Dragon Rulers', 2013, 7, 'Dragon Rulers against Spellbooks, an arms race between two decks.'],
        ['HAT', 2014, 7, 'Hands, Artifacts and Traptrix: games full of Traps, years before Link Monsters.'],
        ['TOSS', 2019, 7, 'Thunder Dragon, Orcust, Sky Striker and Salamangreat, four top decks side by side.']
    ].map(([name, year, month, say]) => ({ name, year, month, say, at: 0 }));
    const SNAP = 3;             // months around a format in which a dragged slider goes to it
    const PLAY_MONTHS = 9;      // months per second
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const timeBox = $('sm-time'), slider = $('sm-when');
    let timeAsked = false, timeShift = 0;

    const sizeOf = linked => 7 + Math.sqrt(linked) * 3.2;
    const orderLabels = stars => {
        const worth = stars.map(({ then }) => then.near.length * 1.5 + then.linked);
        labelOrder = stars.map((_, i) => i).sort((a, b) => worth[b] - worth[a]);
    };
    const past = () => !!time && time.goal < time.last;
    const monthName = m => (m >= time.last ? 'Now' : `${MONTHS[(time.first + m) % 12]} ${Math.floor((time.first + m) / 12)}`);
    const formatNow = () => (past() ? FORMATS.find(f => f.at === time.goal) : undefined);
    const arcShow = i => (time ? time.arcShow[i] : 1);
    const aliveStars = () => map.stars.filter(s => s.born <= time.goal).length;
    const aliveArcs = () => time.arcs.filter(m => m <= time.goal).length;
    /** A younger map is smaller, and the camera stands closer; not all the way, so it's seen to grow. */
    const mapScale = () => (time ? time.scale : 1) * (paths.on() && !narrow() ? 1.18 : 1); // from further away with the steps, as they lie over it
    /** On a small map the slider's bar takes the lower part, so the middle is higher; the steps do that on every map. */
    const mapShift = () => (paths.on() ? -paths.shift() : stacked.matches && timeBox.classList.contains('is-on') ? -timeShift : 0);
    /** How many of these months, in order, have come. */
    const come = (months, m) => {
        let lo = 0, hi = months.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (months[mid] <= m) lo = mid + 1; else hi = mid;
        }
        return lo;
    };

    function buildTime(data) {
        const { stars, arcs } = map, last = data.ends[data.ends.length - 1];
        stars.forEach((s, i) => {
            const [born, cards, linked, flat] = data.stars[i];
            const places = [];
            for (let k = 0; k < flat.length; k += 3) places.push(flat.slice(k, k + 3));
            places.push(s.home);
            Object.assign(s, { born, cardMonths: cards, linkMonths: linked, places, at: [...s.at] });
        });
        const linkedSince = stars.map(() => new Map());
        arcs.forEach(([a, b], i) => [[a, b], [b, a]].forEach(([x, y]) => linkedSince[x].set(y, Math.min(data.arcs[i], linkedSince[x].has(y) ? linkedSince[x].get(y) : last))));
        const radii = data.ends.map((_, j) => Math.max(...stars.map(s => {
            const p = s.places[j - data.ends.length + s.places.length];
            return p ? Math.hypot(...p) : 0;
        })));
        const today = new Date();
        const start = Math.min(...stars.map(s => s.born));
        const time = { first: data.first, ends: data.ends, last, start, arcs: data.arcs, arcShow: arcs.map(() => 1), linkedSince, radii, scale: 1, at: last, goal: last, month: last, playing: false, settled: true };
        // Some cards are announced for later months: they're on the map as it is now
        time.steps = clamp(today.getFullYear() * 12 + today.getMonth() - data.first, start, last - 1) - start + 1;
        return time;
    }
    const monthAt = value => (value >= time.steps ? time.last : time.start + value);
    const valueOf = m => (m >= time.last ? time.steps : Math.min(time.steps - 1, m - time.start));

    /** Puts every star where it stood at time.at, somewhere between the ends of two years. */
    function placeStars() {
        const { ends, at, radii } = time;
        let j = ends.findIndex(end => end >= at);
        if (j < 0) j = ends.length - 1;
        const t = j ? (at - ends[j - 1]) / (ends[j] - ends[j - 1]) : 1;
        const home = open >= 0 ? [...opened().at] : null;
        map.stars.forEach(s => {
            const skip = ends.length - s.places.length;
            const a = s.places[Math.max(0, j - 1 - skip)], b = s.places[Math.max(0, j - skip)];
            for (let k = 0; k < 3; k++) s.at[k] = a[k] + (b[k] - a[k]) * t;
        });
        const radius = Math.max(120, (radii[j - 1] || radii[j]) * (1 - t) + radii[j] * t);
        const scale = (radius / radii[radii.length - 1]) ** 0.65, by = scale / time.scale;
        time.scale = scale;
        if (home) { // the camera stays with the archetype it's in
            const { at: now } = opened();
            [cam, ...(flight ? [flight.from, flight.to] : [])].forEach(c => ['x', 'y', 'z'].forEach((axis, k) => { c[axis] += now[k] - home[k]; }));
            return;
        }
        cam.d *= by;
        if (flight) {
            flight.to.d *= by;
            flight.from.d *= by;
        }
    }

    /** What the stars were by this month. */
    function lookBack(m) {
        time.month = m;
        const now = m >= time.last;
        map.stars.forEach((s, i) => {
            s.then = now ? s : { cards: come(s.cardMonths, m), linked: come(s.linkMonths, m), near: s.near.filter(o => time.linkedSince[i].get(o) <= m), finders: 0, found: 0 };
        });
        if (!now) {
            map.arcs.forEach(([a, b], i) => {
                if (time.arcs[i] > m) return;
                map.stars[a].then.found++;
                map.stars[b].then.finders++;
            });
        }
        orderLabels(map.stars);
    }

    /** Every frame: time.at follows the slider, and stars and lines come and go. */
    function passTime(seconds) {
        if (time.playing) {
            time.clock += seconds * PLAY_MONTHS;
            const to = Math.min(time.steps, Math.floor(time.clock));
            if (to !== Number(slider.value)) setTime(monthAt(to), true);
            if (to >= time.steps) stopPlaying();
        }
        if (time.settled) return;
        const { goal } = time;
        time.at = still.matches || Math.abs(goal - time.at) < 0.02 ? goal : time.at + (goal - time.at) * (1 - Math.exp(-7 * seconds));
        placeStars();
        const m = Math.round(time.at);
        if (m !== time.month) lookBack(m);
        const step = still.matches ? 1 : seconds * 2.2;
        const near = (v, to) => (v < to ? Math.min(to, v + step) : Math.max(to, v - step));
        let busy = time.at !== goal;
        map.stars.forEach(s => {
            const show = s.born <= time.at ? 1 : 0, size = sizeOf(s.then.linked);
            s.show = near(s.show, show);
            s.size = Math.abs(size - s.size) < 0.05 ? size : s.size + (size - s.size) * Math.min(1, step * 3);
            if (s.show !== show || s.size !== size) busy = true;
        });
        time.arcs.forEach((came, i) => {
            const show = came <= time.at ? 1 : 0;
            time.arcShow[i] = near(time.arcShow[i], show);
            if (time.arcShow[i] !== show) busy = true;
        });
        if (hoverStar >= 0 && !map.stars[hoverStar].show) hoverStar = -1;
        if (busy) return;
        time.settled = true;
        if (!time.playing) tellTime();
    }

    /** Lines that come are bright and then become like the others; those that go fade. */
    function drawNewArcs(fade) {
        map.arcs.forEach(([from, to], i) => {
            const show = time.arcShow[i], a = map.stars[from].seen, b = map.stars[to].seen;
            if (show <= 0 || show >= 1 || !a || !b) return;
            pen.line(NEW_ARC, '#7f92e8', fade * (time.arcs[i] <= time.at ? 0.2 + 0.7 * Math.sin(Math.PI * Math.min(1, show * 1.1)) : 0.2 * show), a, null, b);
        });
    }

    function setTime(goal, playing) {
        if (!playing) stopPlaying();
        time.goal = goal;
        time.settled = false;
        slider.value = valueOf(goal);
        slider.style.setProperty('--at', `${slider.value / time.steps * 100}%`);
        const format = formatNow(), month = monthName(goal);
        slider.setAttribute('aria-valuetext', format ? `${format.name}, ${month}` : month);
        $('sm-when-say').innerHTML = `<b>${format ? format.name : month}</b><span>${format ? `${month.replace(/^(\w{3})\w*/, '$1')}, ` : ''}${count(aliveStars(), 'archetype')}</span>`;
        $('sm-earlier').disabled = Number(slider.value) <= 0;
        $('sm-later').disabled = Number(slider.value) >= time.steps;
        const row = $('sm-formats');
        row.querySelectorAll('button').forEach(b => {
            const on = Number(b.dataset.month) === goal;
            b.classList.toggle('is-on', on);
            if (on) row.scrollTo({ left: b.offsetLeft - (row.clientWidth - b.offsetWidth) / 2, behavior: still.matches ? 'auto' : 'smooth' });
        });
    }
    /** The list beside the map says what's there, once the slider stands still. */
    function tellTime() {
        if (open >= 0 || side.contains(document.activeElement)) return;
        side.innerHTML = bigHtml();
        side.scrollTop = 0;
        if (stacked.matches && window.scrollY) window.scrollTo(0, 0);
    }
    function stopPlaying() {
        if (!time.playing) return;
        time.playing = false;
        time.settled = false; // so the list is told
        markPlaying();
    }
    function markPlaying() {
        $('sm-run').setAttribute('aria-pressed', time.playing);
        $('sm-run').setAttribute('aria-label', time.playing ? 'Pause' : 'Play the years');
    }
    /** Time stands still at once: the camera is on its way to a star. */
    function holdTime() {
        if (!time) return;
        stopPlaying();
        if (time.at === time.goal) return;
        time.at = time.goal;
        placeStars();
        lookBack(Math.round(time.at));
        time.settled = false;
    }
    function leavePast() {
        if (!past()) return;
        setTime(time.last);
        holdTime();
    }
    /** For an archetype that isn't there yet, the time goes to now. */
    function meet(i) {
        if (time && map.stars[i].born > time.goal) leavePast();
    }

    function openTime() {
        showPeek(-1);
        paths.turn(false); // it needs the room, and is about the map's own lines
        if (open < 0) renderSide();
        timeBox.classList.add('is-on');
        stage.classList.add('has-time');
        timeShift = Math.min(timeBox.offsetHeight, H / 3) / 2;
        if (open < 0) flyTo({ ...(flight ? flight.to : cam), sy: mapShift() }, 500);
        $('sm-time-open').setAttribute('aria-expanded', 'true');
        if (time) {
            slider.focus({ preventScroll: true });
            return;
        }
        $('sm-when-say').textContent = 'Loading the years…';
        if (timeAsked) return;
        timeAsked = true;
        getJson('time.json').then(data => {
            if (data.stars.length !== map.stars.length || data.arcs.length !== map.arcs.length) throw new Error('time.json is of another map');
            time = buildTime(data);
            slider.max = time.steps;
            slider.disabled = $('sm-run').disabled = false;
            FORMATS.forEach(f => { f.at = f.year * 12 + f.month - 1 - time.first; });
            $('sm-marks').innerHTML = FORMATS.map(f => `<i style="--at: ${(valueOf(f.at) / time.steps * 100).toFixed(1)}%"></i>`).join('');
            $('sm-formats').innerHTML = [...FORMATS, { name: 'Now', at: time.last }].map(({ name, at }) =>
                `<button type="button" data-month="${at}">${name}</button>`).join('');
            setTime(time.last);
            if (timeBox.classList.contains('is-on') && open < 0) slider.focus({ preventScroll: true });
        }).catch(err => {
            console.error('Search map:', err);
            timeAsked = false;
            $('sm-when-say').textContent = 'The years could not be loaded. Close this and try again.';
        });
    }
    /** Closing it brings the map back to now. */
    function closeTime() {
        if (!timeBox.classList.contains('is-on')) return;
        timeBox.classList.remove('is-on');
        stage.classList.remove('has-time');
        paths.turn(true);
        if (open < 0) flyTo({ ...(flight ? flight.to : cam), sy: mapShift() }, 500);
        $('sm-time-open').setAttribute('aria-expanded', 'false');
        if (time && past()) setTime(time.last);
        else if (time) stopPlaying();
        if (open >= 0) return;
        renderSide();
        $('sm-time-open').focus({ preventScroll: true });
    }

    let sliding = false;        // dragged, not moved with the keyboard
    slider.addEventListener('pointerdown', () => { sliding = true; });
    ['pointerup', 'pointercancel', 'blur'].forEach(type => slider.addEventListener(type, () => { sliding = false; }));
    slider.addEventListener('input', () => {
        const m = monthAt(Number(slider.value));
        setTime((sliding && m < time.last && (FORMATS.find(f => Math.abs(f.at - m) <= SNAP) || {}).at) || m);
    });
    $('sm-formats').addEventListener('click', e => {
        const button = e.target.closest('[data-month]');
        if (button) setTime(Number(button.dataset.month));
    });
    const stepTime = by => { if (time) setTime(monthAt(clamp(Number(slider.value) + by, 0, time.steps))); };
    $('sm-earlier').addEventListener('click', () => stepTime(-1));
    $('sm-later').addEventListener('click', () => stepTime(1));
    $('sm-run').addEventListener('click', () => {
        if (!time) return;
        if (time.playing) {
            stopPlaying();
            return;
        }
        if (Number(slider.value) >= time.steps) setTime(time.start); // from the beginning
        time.clock = Number(slider.value);
        time.playing = true;
        markPlaying();
    });
    $('sm-time-open').addEventListener('click', () => { if (map) openTime(); });
    $('sm-time-close').addEventListener('click', closeTime);

    // ---------- Fingers on the map ----------

    /** A dive in or out goes on first: stopped halfway there's nothing to see. */
    const diving = () => !!flight && (open >= 0 || cam.d < 140);
    const nearest = () => (open < 0 ? 140 : starDistance() * 0.35);

    /** Moves the camera along the screen, so the map goes along with the finger. There's an edge, wider when it's close by. */
    function slide(dx, dy, by = 1) {
        const o = lens(), home = overview(), k = cam.d / focal, axes = ['x', 'y', 'z'];
        const step = [o.cy * dx + o.sy * o.sp * dy, o.cp * dy, o.sy * dx - o.cy * o.sp * dy];
        const off = axes.map(axis => cam[axis] - home[axis]);
        const next = off.map((v, i) => v - step[i] * k);
        const room = (open < 0 ? 1000 : 1.9 * LOCAL) * clamp(1.25 - 0.9 * cam.d / home.d, 0.35, 1);
        const keep = Math.min(1, Math.max(room, Math.hypot(...off) / by) / (Math.hypot(...next) || 1));
        axes.forEach((axis, i) => { cam[axis] = home[axis] + next[i] * keep; });
    }

    /** Zooms so that what was under one point of the stage ends up under the other. */
    function pinch(by, was, at) {
        flight = null;
        const d = clamp(cam.d * by, nearest(), open < 0 ? mapDistance() * 1.4 : Math.max(cam.d, starDistance() * 1.15)), real = d / cam.d; // the button leaves, not a pinch
        const o = lens();
        slide((at.x - o.mx) * real - (was.x - o.mx), (at.y - o.my) * real - (was.y - o.my), Math.max(1, real * real));
        cam.d = d;
    }

    /** A double tap: twice as near to that point, or to the star the first tap brought to the middle. */
    function zoomIn(at) {
        if (diving()) return;
        if (peek >= 0) {
            const [x, y, z] = map.stars[peek].at;
            flyTo({ x, y, z, d: Math.max(nearest(), (flight ? flight.to : cam).d / 2), sx: 0, sy: 0 }, 400);
            return;
        }
        const from = { ...cam };
        pinch(0.5, at, at);
        const { x, y, z, d } = cam;
        Object.assign(cam, from);
        flyTo({ x, y, z, d }, 400);
    }

    /** Flown away from the middle of the big map. */
    const astray = () => open < 0 && !flight && Math.hypot(cam.x, cam.y, cam.z) > 100;
    function showBack() {
        const hide = open < 0 && !astray();
        if ($('sm-back').hidden === hide) return;
        $('sm-back').hidden = hide;
        fitTrail();
    }
    /** On a small map an archetype that's been moved or zoomed has a button to put it back. */
    function showCentre() {
        let moved = false;
        if (world && stacked.matches && !flight) {
            const home = overview();
            moved = Math.hypot(cam.x - home.x, cam.y - home.y, cam.z - home.z) > 0.35 || Math.abs(Math.log(cam.d / home.d)) > 0.12 || Math.abs(Math.sin(cam.yaw / 2)) > 0.2 || Math.abs(cam.pitch - 0.06) > 0.4;
        }
        if ($('sm-centre').hidden === moved) $('sm-centre').hidden = !moved;
    }

    function moveCamera(now) {
        thrust = 0;
        const { from, to, hop } = flight;
        const t = Math.min(1, (now - flight.began) / flight.ms);
        const e = ease(t);
        // The distance changes by the same factor each moment, so a dive feels even from the map down to a card
        let d = Math.exp(Math.log(from.d) + (Math.log(to.d) - Math.log(from.d)) * e);
        if (hop) d += Math.sin(Math.PI * t) ** 2 * hop;
        let along = e;
        if (hop) along = ease(clamp((t - 0.15) / 0.7, 0, 1));
        else if (Math.abs(to.d - from.d) > 0.001) along = (d - from.d) / (to.d - from.d);
        ['x', 'y', 'z'].forEach(axis => { cam[axis] = from[axis] + (to[axis] - from[axis]) * along; });
        cam.yaw = from.yaw + (to.yaw - from.yaw) * e;
        cam.pitch = from.pitch + (to.pitch - from.pitch) * e;
        cam.sx = from.sx + (to.sx - from.sx) * e;
        cam.sy = from.sy + (to.sy - from.sy) * e;
        cam.d = d;
        if (t === 1) {
            Object.assign(cam, to);
            flight = null;
        }
    }

    function drawMap(o, now) {
        const fade = open >= 0 ? clamp((cam.d - 4) / 90, 0, 1) : 1; // how much of the map still shows
        const behind = open >= 0 && fade < 0.5;                      // it's the background of a constellation
        for (const [x, y, z, alpha, size] of dust) {
            const depth = z * o.cy - x * o.sy;
            const away = y * o.sp + depth * o.cp;
            if (away < 0.12) continue;
            const px = o.mx + (x * o.cy + z * o.sy) * focal / away, py = o.my + (y * o.cp - depth * o.sp) * focal / away;
            if (px > -2 && py > -2 && px < W && py < H) pen.dot(px, py, size, alpha);
        }

        const stars = map.stars;
        stars.forEach(s => { s.seen = project(s.at[0], s.at[1], s.at[2], o); });
        const hot = route ? -1 : open >= 0 ? open : hoverStar >= 0 ? hoverStar : peek;
        const more = paths.shows(), near = more ? paths.near(hot) : hot >= 0 ? new Set(stars[hot].then.near) : null; // near: the stars that stay bright
        if (more) {
            if (fade > 0.02) paths.draw(o, now, fade, open < 0 ? hot : -1);
        } else if (fade > 0.02) {
            const alpha = (open < 0 && hot >= 0 ? 0.07 : 0.2) * fade;
            map.arcs.forEach(([from, to], i) => {
                if (arcShow(i) < 1) return;
                let a = stars[from].seen, b = stars[to].seen;
                if (open < 0) {
                    if (!b && a) b = cutOff(stars[from].at, stars[to].at, o);
                    else if (!a && b) a = cutOff(stars[to].at, stars[from].at, o);
                } else if (a && b && Math.hypot(a.x - b.x, a.y - b.y) >= 2400) return;
                if (a && b && !outside(a, b)) pen.line(ARC, '#7f92e8', alpha, a, null, b);
            });
            pen.flush();
            if (time) drawNewArcs(fade);
            // Now and then a spark, from the card that searches to what it finds
            if (!still.matches) {
                map.arcs.forEach(([from, to], i) => {
                    const t = (now / 7000 + i * 0.618) % 1 * 5;
                    const a = stars[from].seen, b = stars[to].seen;
                    if (t > 1 || !a || !b || arcShow(i) < 1 || (open < 0 && hot >= 0 && from !== hot && to !== hot)) return;
                    spark(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 5, '#9fb4ff', Math.sin(Math.PI * t) * fade);
                });
            }
        }
        if (hot >= 0 && stars[hot].seen && !behind && !more) {
            near.forEach(i => {
                if (stars[i].seen) pen.line(open >= 0 ? NEW_ARC : HOT_ARC, open >= 0 ? '#7f92e8' : '#c3cdff', open >= 0 ? 0.16 : 0.85, stars[hot].seen, null, stars[i].seen);
            });
        }
        stars.forEach((s, i) => {
            const p = s.seen;
            if (!p || !s.show || (i === open && cam.d < 22)) return;
            // Close by they keep growing, but slower, and right in front of the camera they fade
            const size = s.size * p.scale, big = i !== open && size > 30;
            const r = (big ? 30 * (size / 30) ** (0.4 * fade) : clamp(size, behind ? 3 : 4, 90)) * (open < 0 && i === hot ? 1.5 : 1);
            const passing = i === open ? 1 : clamp((p.away - 8) / 50, 0, 1);
            if (p.x < -r || p.y < -r || p.x > W + r || p.y > H + r || (lean && behind && i % 3)) return;
            const dim = near && i !== hot && !near.has(i);
            pen.glow(s.ink, p.x, p.y, r, passing * s.show * (i === open ? clamp((cam.d - 22) / 40, 0, 1) : behind ? 0.35 + 0.45 * inside.warm(i) : dim ? 0.3 : 1));
            if (s.show < 1 && s.born <= (time ? time.at : 0) && !still.matches) { // a new one arrives with a ring
                pen.ring(s.ink, p.x, p.y, r + s.show * 22, (1 - s.show) * passing * fade);
            }
        });
        if (!behind) drawStarNames(near ? [hot, ...near].filter(i => i >= 0) : labelOrder, !!near);
    }

    /** Where the line from one star to another, behind the camera, leaves the picture. */
    function cutOff(from, to, o) {
        const away = ([x, y, z]) => (y - cam.y) * o.sp + ((z - cam.z) * o.cy - (x - cam.x) * o.sy) * o.cp + cam.d;
        const a = away(from), t = (a - 5) / (a - away(to));
        return t > 0 ? project(...from.map((v, i) => v + (to[i] - v) * t), o) : null;
    }

    function spark(x, y, r, ink, alpha) {
        if (alpha * drift > 0.01) pen.glow(ink, x, y, r, alpha * drift); // they're gone when it comes to rest
    }

    // The names on the canvas are written again for every picture, but they're as wide as the last time
    const widths = new Map();
    let font = '';
    function setFont(next) { cx.font = font = next; }
    function widthOf(text) {
        const key = `${font}${text}`;
        if (!widths.has(key)) widths.set(key, cx.measureText(text).width);
        return widths.get(key);
    }
    if (document.fonts) document.fonts.addEventListener('loadingdone', () => widths.clear());
    /** White text with a dark edge, when it doesn't touch a name that's already there. */
    function writeName(name, x, y, taken, edge) {
        const half = widthOf(name) / 2 + 5;
        if (taken.some(t => Math.abs(t.x - x) < t.half + half && Math.abs(t.y - y) < 18)) return false;
        taken.push({ x, y, half });
        cx.strokeStyle = '#070b17';
        cx.lineWidth = edge;
        cx.strokeText(name, x, y);
        cx.fillStyle = '#eef2fb';
        cx.fillText(name, x, y);
        written = true;
        return true;
    }
    function nameFont() {
        setFont('600 13px Inter, sans-serif');
        cx.textAlign = 'center';
        cx.textBaseline = 'top';
        cx.lineJoin = 'round';
    }

    /** The names of these stars, for as far as there's room: the brightest, or those linked to the one under the mouse. */
    function drawStarNames(list, lit) {
        const taken = [];
        const limit = narrow() ? 12 : 34;
        const overHint = p => (!stacked.matches && p.x < 330 && p.y > H - 84) || paths.covers(p); // "Drag to turn" is there
        nameFont();
        for (const i of list) {
            if (taken.length >= limit) break;
            const s = map.stars[i], p = s.seen;
            if (!p || s.show < 0.5 || i === open || p.x < 40 || p.x > W - 40 || p.y < 20 || p.y > H - 40 || overHint(p)) continue;
            cx.globalAlpha = lit ? 1 : clamp(1.5 - p.away / cam.d * 0.6, 0.5, 1);
            const size = s.size * p.scale;
            writeName(s.name, p.x, p.y + Math.max(Math.min(16, size * 0.5), 10 * (size / 30) ** 0.4) + 3, taken, 4);
        }
    }

    /** A point on the curve from a to b that bends towards c. */
    function onCurve(a, c, b, t) {
        const u = 1 - t;
        return { x: u * u * a.x + 2 * u * t * c.x + t * t * b.x, y: u * u * a.y + 2 * u * t * c.y + t * t * b.y };
    }

    function drawCards(o, now) {
        const { nodes, links, lines } = world;
        const bloom = clamp((CLOSE - cam.d) / 55, 0, 1); // the cards unfold while the camera comes close
        const rows = inRows();
        const ms = clamp(now - drawn, 0, 60);
        drawn = now;
        const part = still.matches ? 1 : 1 - Math.exp(-ms / 110);
        // Between an archetype and what finds it: they get another height to fill, and other lines
        const towards = (from, to) => (from === undefined || Math.abs(to - from) < 0.004 ? to : from + (to - from) * part);
        const wide = world.wide = stacked.matches ? stretch() : towards(world.wide, stretch());
        const turned = world.turned = towards(world.turned, seek ? 1 : 0);
        const age = chain ? (now - chain.began) / chain.ms : 0;
        const [sx, sy, sz] = opened().at;
        const spread = 0.1 + 0.9 * bloom, room = gateRoom();
        nodes.forEach(n => {
            const { x, y, z, w, show } = glide(n, wide, part, now, room);
            n.wide = w;
            n.at = project(sx + (x - sx) * spread, sy + (y - sy) * spread, sz + (z - sz) * spread, o);
            n.clear = n.at && show > 0.03 ? clamp((n.at.away - 0.45) / 0.6, 0, 1) * show : 0; // the camera flies through the ones right in front of it
            if (!n.clear) n.at = n.box = null;
        });
        inside.pass(o, ms, bloom);

        const steps = inside.lit(); // the cards on a path that's lit
        const near = chain || steps ? null : world.near[hoverNear >= 0 ? hoverNear : nearOpen] || null;
        const eye = near || steps ? -1 : hoverCard >= 0 ? hoverCard : seek ? seek.at : picked;
        const busy = !!chain || !!near || !!steps || eye >= 0;
        const lit = new Set(steps || (near ? [...near.from, ...near.to] : []));
        if (chain) chain.step.forEach((step, i) => { if (age >= step - 0.15) lit.add(i); });
        else if (seek && eye >= 0) {
            lit.add(eye);
            seek.links.forEach(l => { if (l.from === eye) lit.add(l.to); else if (l.to === eye) lit.add(l.from); });
        } else if (eye >= 0) {
            lit.add(eye);
            nodes[eye].out.forEach(l => { if (shown[l.kind]) lit.add(l.to); });
            nodes[eye].into.forEach(l => { if (shown[l.kind]) lit.add(l.from); });
        }

        // The strong lines come over the faint ones, and the sparks over all of them
        const strong = [], sparks = [], apart = Math.max(6, lines / SPARKS);
        const each = lean ? Math.ceil(lines / LEAN_LINKS) : 1, crowded = lines > 180, normal = (crowded ? 0.2 : 0.38) * Math.sqrt(each);
        gates.forEach(g => drawGate(g, now, near, eye, busy, gateFade, sparks));
        if (turned < 1) links.forEach((l, i) => drawLink(l, now, age, near, seek ? -1 : eye, busy && !seek, bloom * (1 - turned) * inside.links(), i % each ? 0 : normal, crowded, strong, sparks, apart));
        if (seek) {
            const few = Math.ceil(seek.links.length / GROUP_LINES);
            seek.links.forEach((l, i) => drawLink(l, now, 0, null, eye, true, bloom, i % few ? 0 : 1, false, strong, sparks, 1));
            drawSeekGate(now, sparks);
        }
        pen.flush();
        strong.forEach(line => pen.line(...line));
        sparks.forEach(at => spark(...at));
        const cards = nodes.filter(n => n.at).sort((a, b) => b.at.away - a.at.away), start = n => inside.starts(n.id);
        const draw = n => drawCard(n, age, eye, busy, lit.has(n.id), bloom * n.clear);
        cards.filter(n => !start(n)).forEach(draw);
        // The paths to other archetypes lie over the cards that have no part in them
        inside.drawLines(now, bloom);
        cards.filter(start).forEach(n => {
            draw(n);
            inside.ring(n, bloom * n.clear);
        });
        inside.drawItems(bloom);

        if (route) {
            if (bloom === 1) drawRouteWords(o, age);
        } else if (rows && bloom === 1) rowNames(eye, lit, busy);
        else if (bloom === 1 && (busy || inside.shows())) {
            const taken = [];
            const { left, right } = gateRoom();
            const free = room => (room ? room + 32 : 0); // past the linked archetypes
            nameFont();
            (busy ? [...lit].sort((a, b) => (b === eye) - (a === eye)) : inside.named()).forEach(i => {
                const n = nodes[i];
                if (!n.box || n.part === SEEKER) return; // a wall of cards has no room for names: the bar and the list have them
                const name = n.card.name.length > 27 ? `${n.card.name.slice(0, 25).trim()}…` : n.card.name;
                const half = widthOf(name) / 2 + 8;
                cx.globalAlpha = n.clear;
                writeName(name, clamp(n.box.x + n.box.w / 2, free(left) + half, W - free(right) - half), n.box.y + n.box.h + 5, taken, 5);
            });
        }
        if (!seek && nodes.length > world.base && !nodes.some((n, i) => i >= world.base && n.clear)) nodes.length = world.base; // they've flown off
        if (chain) {
            const step = Math.min(chain.steps, Math.floor(age));
            if (step !== chain.told) {
                chain.told = step;
                renderSteps(step);
            }
            if (step > chain.rung) { // told starts again when the list is drawn anew, a step only rings once
                chain.rung = step;
                tell('step', { step, steps: chain.steps, cards: [...chain.step.values()].filter(at => at === step).length });
            }
        }
    }

    let drawn = 0;              // when the cards were last drawn
    function shorten(name, room) {
        if (widthOf(name) <= room) return name;
        while (name && widthOf(`${name}…`) > room) name = name.slice(0, -1);
        return `${name.trim()}…`;
    }
    /** In rows a name stands under its card and never gets wider than its place, so it's left out until there's room. */
    function rowNames(eye, lit, busy) {
        nameFont();
        setFont('600 12px Inter, sans-serif');
        world.nodes.forEach(n => {
            if (!n.box || !n.slot) return;
            const main = n.id === (chain ? chain.from : eye), room = main ? Math.max(170, n.slot.space * n.at.scale) : n.slot.space * n.at.scale - 6;
            const { x, y, w, h } = n.box;
            cx.globalAlpha = n.clear * (busy && !lit.has(n.id) ? 0.4 : 1);
            if (n.slot.more) {
                cx.textAlign = 'left';
                writeName(`+${n.slot.more}`, x + w + 5, y + h / 2 - 6, [], 4);
                cx.textAlign = 'center';
            }
            if (room < 62) return;
            const name = shorten(n.card.name, room);
            const half = widthOf(name) / 2 + 4;
            writeName(name, main ? clamp(x + w / 2, half, W - half) : x + w / 2, y + h + 3, [], 4);
        });
    }

    /** The line between a linked archetype and the cards that link it. */
    function drawGate({ near, button, x, y }, now, only, eye, busy, fade, sparks) {
        const strong = only ? near === only : !chain && eye >= 0 && (near.from.includes(eye) || near.to.includes(eye));
        button.classList.toggle('is-dim', busy && !strong);
        button.classList.toggle('is-on', stacked.matches && near.id === nearOpen);
        if (x < 0 || x > W) return; // scrolled out of the strip
        const { nodes } = world;
        const joins = i => i === eye || nodes[i].out.some(l => l.to === eye) || nodes[i].into.some(l => l.from === eye);
        let ends = !strong ? near.ends.slice(0, 1) : eye >= 0 ? near.ends.filter(joins) : near.ends;
        if (inRows()) { // of the cards that show; the nearest row is theirs, if it's there
            const seen = list => list.filter(i => nodes[i].slot);
            ends = (seen(near.theirs).length ? seen(near.theirs) : seen([...near.from, ...near.to])).slice(0, strong ? 8 : 1);
        }
        const { ink } = map.stars[near.star];
        ends.forEach((i, n) => {
            const { at, clear } = nodes[i];
            if (!at) return;
            const c = gateStrip() ? { x, y: y + (at.y - y) * 0.6 } : { x: x + (at.x - x) * 0.6, y };
            pen.line(strong ? STRONG_GATE_LINE : GATE_LINE, ink, fade * clear * (strong ? 0.85 : busy ? 0.05 : near.loose ? 0.17 : 0.35), { x, y }, c, at);
            if (!strong || still.matches) return;
            const t = (now / 1500 + n * 0.618) % 1;
            const p = onCurve({ x, y }, c, at, near.outward ? 1 - t : t);
            sparks.push([p.x, p.y, 9, ink, fade * clear * Math.sin(Math.PI * t)]);
        });
    }

    const GROUP_LINES = 200;    // the most faint lines of a group that's browsed
    const SPARKS = 80;          // about so many run at once when nothing's pointed at
    const LEAN_LINKS = 300;     // and so many faint lines are left on the slowest computers
    /** Draws a faint line; a strong one and the spark are kept for later. normal: 0 for a line that's only drawn when it's strong. */
    function drawLink(l, now, age, near, eye, busy, bloom, normal, crowded, later, sparks, apart) {
        const from = world.nodes[l.from], to = world.nodes[l.to];
        const a = from.at, b = to.at;
        if (!a || !b || !(l.seek || route || shown[l.kind])) return;
        if (l.aside && !near && !(chain ? chain.used.has(l) : from.part === EXTRA && l.from === eye || to.part === EXTRA && l.to === eye)) return;
        bloom *= Math.min(from.clear, to.clear);
        const foreign = from.part !== OWN || to.part !== OWN;
        const c = { x: (a.x + b.x) / 2 - (b.y - a.y) * l.bend, y: (a.y + b.y) / 2 + (b.x - a.x) * l.bend };
        if (bloom < 0.01 || outside(a, b, c)) return;
        let grown = 1, strong = false;
        if (chain) {
            strong = chain.used.has(l);
            if (strong) {
                const t = age - chain.step.get(l.from);
                if (t <= 0) return;
                grown = Math.min(1, t / 0.8);
            }
        } else if (near) strong = near.from.includes(l.from) && near.to.includes(l.to);
        else if (eye >= 0) strong = l.from === eye || l.to === eye;
        const { ink } = KINDS[l.kind];
        if (strong) later.push([STRONG_LINK[foreign ? 1 : 0], ink, bloom * 0.95, a, c, b, grown]);
        else if (normal) pen.line(LINK[foreign && !crowded ? 1 : 0], ink, bloom * (l.seek ? 0.12 : route ? (chain ? 0.3 : 0.45) : busy ? 0.05 : !foreign ? normal : crowded ? 0.17 : 0.3), a, c, b); // hundreds of dashed lines flicker when they move
        else return;
        if (still.matches) return;

        // The spark runs from the card that searches to the card it finds
        let t = -1;
        if (grown < 1) t = grown;
        else if (strong) t = (now / 1500 + l.phase) % 1;
        else if (!busy) t = (now / (1500 * apart) + l.phase) % 1 * apart;
        if (t < 0 || t > 1) return;
        const p = onCurve(a, c, b, t);
        sparks.push([p.x, p.y, strong ? 11 : 8, ink, bloom * (grown < 1 ? 1 : Math.sin(Math.PI * t))]);
    }

    function drawCard(n, age, eye, busy, isLit, bloom) {
        const flare = chain && chain.step.has(n.id) ? age - chain.step.get(n.id) : -1; // since the chain got here
        const main = n.id === (chain ? chain.from : eye);
        let w = n.wide * n.at.scale;
        if (n.id === eye) w *= BIGGER;
        if (flare >= 0 && flare < 0.5) w *= 1 + Math.sin(flare * 2 * Math.PI) * 0.12;
        const h = w * FACE_H / FACE_W, x = n.at.x - w / 2, y = n.at.y - h / 2;
        n.box = { x, y, w, h };
        const dim = busy && !isLit;
        const depth = clamp(1.45 - n.at.away / cam.d * 0.45, 0.55, 1);
        if (bloom > 0.004 && x < W && y < H && x + w > 0 && y + h > 0) {
            const beside = seek && n.part === SEEKER && world.nodes[eye] && world.nodes[eye].part === SEEKER; // the rest of the group stays in sight
            pen.card(look(n.card), x, y, w, h, bloom, dim ? (route && n.seat && !n.seat.main ? 0.6 : beside ? 0.68 * depth : 0.22) : (n.out.length || n.into.length || seek || route || inside.starts(n.id) ? depth : 0.5) * inside.light(n), busy && !dim ? (main ? 3 : 1.5) : 0);
        }
        if (flare >= 0 && flare < 0.9) pen.frame(x, y, w, h, flare * 26, bloom * (1 - flare / 0.9));
        if (flare >= 0 && w > 26 && n.id !== chain.from && (!route || stacked.matches)) { // the number of the step
            const q = Math.min(13, w * 0.22);
            cx.globalAlpha = 1;
            cx.fillStyle = '#fff';
            cx.beginPath();
            cx.arc(x + 2, y + 2, q, 0, 7);
            cx.fill();
            cx.fillStyle = '#0b1120';
            setFont(`800 ${q * 1.3}px Inter, sans-serif`);
            cx.textAlign = 'center';
            cx.textBaseline = 'middle';
            cx.fillText(chain.step.get(n.id), x + 2, y + 3);
            written = true;
        }
    }

    /** False when the mouse lies still and something new came up under it: that isn't pointing at it. */
    let mouseAt = '';
    function mouseMoved(e) {
        const at = `${e.clientX} ${e.clientY}`, was = mouseAt;
        mouseAt = at;
        return e.pointerType === 'mouse' && at !== was;
    }

    // ---------- The linked archetypes at the edges of the map ----------

    const NEAR_TITLES = ['Archetypes that find them', 'Archetypes they find'];
    const LOOSE_TITLES = ['Loosely linked archetypes that find them', 'Loosely linked archetypes they find'];
    const FOUND_TITLE = 'Cards that find them'; // of no archetype on the map
    const ROW_TITLES = ['Find its<br>cards ↓', 'Its cards<br>find ↓']; // read on in the names behind it
    /** "Diabellze the White Witch and 1 more find 3 cards here" */
    const nearSay = ({ outward, card, found, more }, here) =>
        `${esc(card)} ${more ? `and ${more} more find` : 'finds'} ${here && outward ? `${found} of its cards` : count(found, 'card')}${here && !outward ? ' here' : ''}`;
    /** The search behind a loose link, in the card's own words. */
    const looseSay = near => (near.loose ? `${near.mixed ? ', for example with ' : ': '}“${esc(near.loose)}”` : '');
    const nearDot = near => `<i style="--ink: ${map.stars[near.star].ink}"></i>`;

    function renderGates() {
        stage.classList.toggle('is-open', open >= 0);
        stage.classList.toggle('is-route', !!route);
        if (route) routeButton.setAttribute('aria-current', 'true');
        else routeButton.removeAttribute('aria-current');
        hoverNear = -1;
        caption.hidden = true;
        const strip = gateStrip(), rows = stacked.matches;
        stage.classList.toggle('is-seek', !!seek);
        gateBox.setAttribute('aria-label', seek ? 'What they look for' : 'Linked archetypes');
        const height = near => (near.ends.length ? world.nodes[near.ends[0]].y : 0);
        gateBox.classList.toggle('is-strip', strip && !rows);
        gateBox.classList.toggle('is-rows', rows);
        if (!route) waysBox.hidden = true;
        climbs.show(climbNow());
        if (open < 0) paths.box();
        else inside.box();
        const steps = inside.on(); // then the names are from there
        gateBox.classList.toggle('is-paths', steps && !rows);
        if (steps) {
            gateBox.classList.remove('is-strip');
            gates = [];
            inside.renderGates();
            return;
        }
        if (seek) {
            renderGroupGates(strip, rows);
            return;
        }
        gateBox.innerHTML = !world || low || route ? '' : NEAR_TITLES.map((text, outward) => {
            const all = world.near.filter(n => n.outward === !!outward);
            const { total } = (!outward && summary()) || {};
            const every = total ? `<button type="button" class="sm-gate-all" data-browse="">Browse all ${total}</button>` : '';
            if (!all.length && !every) return '';
            // The strongest links that fit; the heights are those of .sm-gate-side and its title in the CSS
            const edge = Math.max(72, inside.foot()), above = !outward ? 76 : stacked.matches ? 182 : 16, below = stacked.matches ? 16 : outward ? Math.max(190, edge) : edge + (every ? 56 : 0);
            const free = H - above - below - 40;
            const heights = all.map(near => (map.stars[near.star].name.length > 20 ? GATE_H * 1.5 : GATE_H));
            const fits = n => strip || heights.slice(0, n).reduce((a, b) => a + b, n < all.length ? GATE_H : 0) <= free;
            let n = all.length;
            while (n > 1 && !fits(n)) n--;
            const list = all.slice(0, n);
            if (!strip) list.sort((a, b) => height(a) - height(b)); // the lines cross less
            return `<div class="sm-gate-side ${outward ? 'is-found' : 'is-finder'}"><p>${rows ? `<span aria-hidden="true">${ROW_TITLES[outward]}</span><span class="sm-only-read">${all.length ? text : FOUND_TITLE}</span>` : all.length ? text : FOUND_TITLE}</p>${list.map(near => `
                <button type="button"${near.loose ? ' class="is-loose"' : ''} data-star="${near.star}" data-near="${near.id}">${nearDot(near)}<span>${esc(map.stars[near.star].name)}</span></button>`).join('')}
                ${all.length > list.length ? `<button type="button" class="sm-gate-more" data-more="${outward}">${all.length - list.length} more</button>` : ''}${every}</div>`;
        }).join('');
        placeGates();
    }

    /** Looks up where the dots are, for the lines. */
    function placeGates() {
        if (inside.on()) {
            inside.place();
            return;
        }
        const box = canvas.getBoundingClientRect();
        const dot = seek && gateBox.querySelector('button.is-on i'), at = dot && dot.getBoundingClientRect();
        if (seek) seek.dot = at ? { x: at.left - box.left + at.width / 2, y: at.top - box.top + at.height / 2 } : null;
        gates = !world ? [] : [...gateBox.querySelectorAll('[data-near]')].map(button => {
            const dot = button.firstElementChild.getBoundingClientRect();
            return { near: world.near[button.dataset.near], button, x: dot.left - box.left + dot.width / 2, y: dot.top - box.top + dot.height / 2 };
        });
    }

    function lightGate(button) {
        hoverNear = button && !chain ? Number(button.dataset.near) : -1;
        caption.hidden = !button || stacked.matches; // there a tap shows it, and the list has the words
        if (!button) return;
        const near = world.near[button.dataset.near];
        caption.innerHTML = `<b>${esc(map.stars[near.star].name)}</b><span>${nearSay(near, true)}${looseSay(near)}</span>`;
    }
    gateBox.addEventListener('pointermove', e => { if (mouseMoved(e)) lightGate(e.target.closest('[data-near]')); });
    gateBox.addEventListener('pointerleave', () => lightGate(null));
    // The pictures of a group are fetched once the mouse rests on its name, so they're there sooner after the click
    let resting = 0;
    [gateBox, side].forEach(box => box.addEventListener('pointerover', e => {
        clearTimeout(resting);
        const button = seek && seek.groups && e.target.closest('[data-group]'), g = button && Number(button.dataset.group);
        if (button && g !== seek.group) resting = setTimeout(() => {
            if (seek && seek.groups[g]) wantImages(fits(seek.groups[g]).map(x => seek.cards[x.c].card), true);
        }, 90);
    }));
    gateBox.addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) lightGate(e.target.closest('[data-near]')); });
    gateBox.addEventListener('focusout', () => lightGate(null));
    gateBox.addEventListener('scroll', placeGates, { passive: true, capture: true }); // also of a row in it
    gateBox.addEventListener('wheel', e => {
        e.preventDefault();
        if (gateStrip() && !gateBox.classList.contains('is-paths')) {
            (stacked.matches ? e.target.closest('.sm-gate-side') || gateBox : gateBox).scrollLeft += e.deltaX || e.deltaY;
            lightGate(null); // another one is under the mouse now
        } else zoom(wheelZoom(e));
    }, { passive: false });
    if (document.fonts) document.fonts.addEventListener('loadingdone', placeGates);
    gateBox.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (!button) return;
        if (inside.on() && inside.press(button)) return;
        const near = Number(button.dataset.near);
        if (button.dataset.browse !== undefined) browse({ step: true });
        else if (button.dataset.group !== undefined) openGroup(Number(button.dataset.group));
        else if (seek) $('sm-title').focus(); // the rest of the groups are in the list
        else if (button.dataset.star !== undefined && stacked.matches && near !== nearOpen) showNear(near); // first how they're linked
        else if (button.dataset.star !== undefined) goToStar(Number(button.dataset.star));
        else {
            if (picked >= 0) unpick();
            const rest = side.querySelector(`[data-more="${button.dataset.more}"]`), lists = side.querySelectorAll(`[data-side="${button.dataset.more}"]`);
            if (rest) showAllNear(rest);
            else if (lists.length) lists[lists.length - 1].querySelector('button').focus(); // they're all there already
        }
    });

    // ---------- Browsing what finds them ----------
    //
    // Every card from elsewhere that finds one of the archetype's cards, in groups by what the searches look for. One group
    // is on the map at a time: its cards float left of the constellation, in columns that bend around it like a wall, and
    // fly off when another group comes. They're nodes like the others (part SEEKER), after those of the constellation.
    //
    // seek: groups: [{ name, all: per card its searches }]; cards: [{ card, node }]; own: the archetype's cards that are
    // found; group: the open one; list: its cards that get through the filters, [{ node, finds }]; links: their lines; at:
    // the chosen card; which, how: the filters, one of its cards and a kind of link; shut: the open group is closed in the
    // list; moved: when cards last flew in; dot: where the group's name is; want: what to open once it's loaded.

    const FLOCK_MS = 1500;      // then the last card of a group has landed
    const GROUP_H = 46;         // the height of a group's name at the edge, as in the CSS
    const GROUP_INK = '#8aa0d8', GROUP_LINE = '#c3cdff';
    let findersFile = null;     // { star, data, asked }: the opened archetype's file
    let noting = 0;             // the wait before the address follows the chosen card

    function askFinders() {
        if (!findersFile || findersFile.star !== open) {
            const file = findersFile = { star: open, data: null, asked: null };
            file.asked = getJson(`finders/${map.stars[open].slug}.json`).then(data => { file.data = data; });
            file.asked.catch(() => { if (findersFile === file) findersFile = null; }); // asked again next time
        }
        return findersFile.asked;
    }

    /** The groups in the file, at the time slider's moment. Now without Forbidden cards; in earlier years banlists don't count. */
    function readFinders(data) {
        const era = past() ? time.first + time.goal : 0;
        const nodes = new Map(world.nodes.filter(n => n.part === OWN).map(n => [n.card.id, n.id]));
        const own = data.own.map(id => nodes.get(id));
        const cards = data.cards.map(([id, name, kind, line, tops, home, forbidden, month]) => ({
            card: { id, name, kind, line, tops, home, forbidden: false }, node: null, out: era ? !month || month > era : !!forbidden
        }));
        const groups = data.groups.map(name => ({ name, all: new Map() })), isFound = new Set(), finds = new Set();
        data.searches.forEach(([c, kind, say, g, set]) => {
            const to = data.sets[set].map(i => own[i]).filter(i => i !== undefined), { all } = groups[g];
            if (cards[c].out || !to.length) return;
            if (!all.has(c)) all.set(c, []);
            all.get(c).push({ kind, say: data.says[say], to });
            finds.add(c);
            to.forEach(i => isFound.add(i));
        });
        return { groups, cards, own: [...isFound], total: finds.size };
    }
    const foundIn = finds => new Set(finds.flatMap(f => f.to));

    /** For the archetype's own page: { total, groups }, as in its file. Null while an earlier moment's isn't known yet. */
    function summary() {
        if (!world) return null;
        if (!past()) return { total: worldData.all || 0, groups: worldData.groups || [] };
        if (!findersFile || findersFile.star !== open || !findersFile.data) return null;
        const { groups, cards, total } = readFinders(findersFile.data);
        return { total, groups: groups.filter(g => g.all.size).map(({ name, all }) => [name, all.size, foundIn([...all.values()].flat()).size, [...all.keys()].slice(0, 3).map(c => cards[c].card.id)]) };
    }
    function fillSummary() {
        askFinders().then(() => {
            if (!$('sm-seekers') || !summary()) return;
            $('sm-seekers').innerHTML = summaryHtml();
            findThumbs();
            renderGates();
        }, () => { if ($('sm-seekers')) $('sm-seekers').innerHTML = ''; });
    }

    /** The group's cards with a search that gets through the filters, each with those searches. */
    const fits = g => [...g.all].map(([c, all]) => ({ c, finds: all.filter(f => (seek.how < 0 || f.kind === seek.how) && (seek.which < 0 || f.to.includes(seek.which))) })).filter(x => x.finds.length);
    const groupsNow = () => seek.groups.map((g, i) => ({ i, name: g.name, list: fits(g) })).filter(g => g.list.length);
    const chosen = () => seek.list.find(x => x.node.id === seek.at);

    /** Starts browsing, at the group with this name or the card with this passcode. step: the back button leads back from it. */
    function browse({ name, passcode, step } = {}) {
        if (!world) return;
        const isNew = !seek, hadFocus = gateBox.contains(document.activeElement);
        if (isNew) {
            world.nodes.length = world.base;
            picked = nearOpen = hoverCard = -1;
            chain = null;
            tip.hidden = true;
            seek = { groups: null, cards: [], own: [], group: -1, list: [], links: [], at: -1, which: -1, how: -1, shut: false, failed: false, moved: 0, dot: null, want: null, small: stacked.matches };
            if (step) history.pushState({ ...trailState(), browse: true }, '', `${starAddress(open)}/${FOUND_BY}`);
        }
        seek.want = { name, passcode };
        if (seek.groups) {
            begin();
            return;
        }
        const mine = seek;
        seek.failed = false;
        drawSeek(true);
        homeward();
        if (hadFocus) $('sm-title').focus({ preventScroll: true });
        askFinders().then(() => {
            if (seek !== mine) return;
            Object.assign(seek, readFinders(findersFile.data));
            begin();
        }).catch(err => {
            if (seek !== mine) return;
            console.warn('Search map:', err);
            seek.failed = true;
            drawSeek(true);
        });
    }
    function begin() {
        const { groups, group, want: { name, passcode } } = seek;
        const has = g => !!g && fits(g).some(x => seek.cards[x.c].card.id === passcode);
        let g = groups.findIndex(x => x.name === name && fits(x).length);
        if (g < 0 && passcode) g = has(groups[group]) ? group : groups.findIndex(has);
        openGroup(g < 0 ? groups.findIndex(x => fits(x).length) : g, passcode);
    }

    /** Puts a group on the map, and chooses one of its cards: the one with this passcode, or its first. -1: there's none left. */
    function openGroup(g, passcode) {
        seek.group = g;
        seek.shut = false;
        seek.list = g < 0 ? [] : fits(seek.groups[g]).map(({ c, finds }) => ({ node: seekerNode(seek.cards[c]), finds }));
        let n = 0;
        seek.list.forEach(({ node, finds }) => {
            node.out = finds.flatMap(({ kind, say, to }) => to.map(i => ({ from: node.id, to: i, kind, say, seek: true, bend: ((++n * 37) % 11 - 5) / 26, phase: (n * 0.6180339) % 1 })));
        });
        seek.links = seek.list.flatMap(x => x.node.out);
        const first = seek.list.find(x => x.node.card.id === passcode) || seek.list[0];
        seek.at = first ? first.node.id : -1;
        hoverCard = -1;
        seatSeekers();
        if (first) wantImages([...pictures(first), ...seek.list.map(x => x.node.card)]);
        remember();
        drawSeek();
    }
    /** The cards to see first: the chosen one and those it finds. */
    const pictures = ({ node, finds }) => [node.card, ...[...foundIn(finds)].map(i => world.nodes[i].card)];
    function seekerNode(seeker) {
        if (!seeker.node) {
            seeker.node = { id: world.nodes.length, card: seeker.card, part: SEEKER, out: [], into: [], x: 0, y: 0, z: 0, size: 0.2, at: null, box: null, clear: 0, seat: null, slot: null, now: { x: 0, y: 0, z: 0, w: 0, show: 0 } };
            world.nodes.push(seeker.node);
        }
        return seeker.node;
    }

    /** Gives the open group's cards their places on a wide map; the others lose theirs, and fly off. */
    function seatSeekers(atOnce) {
        if (!seek) return;
        seek.small = stacked.matches;
        seek.moved = performance.now();
        world.nodes.slice(world.base).forEach(n => { n.seat = null; });
        if (stacked.matches) return; // there they have rows: see seekRows
        const n = seek.list.length, up = tall(), ratio = FACE_H / FACE_W, wide = stretch(), { d } = overview();
        const at = map.stars[open].at, shift = up ? 0.92 : 1;
        const deep = (WALL_IN - WALL_OUT - 0.14) * shift, long = (up ? 1.8 : 2.35) * wide; // the wall's size: away from the archetype, and along it
        const [thick, broad] = up ? [ratio, 1] : [1, ratio];                       // a card's, the same ways
        let best = { c: 0, cols: 1, rows: 1 };
        for (let cols = 1; cols <= n; cols++) {
            const rows = Math.ceil(n / cols), c = Math.min(0.32, deep / (cols * thick * 1.14), long / ((rows + (cols > 1 ? 0.5 : 0)) * broad * 1.1));
            if (c > best.c + 0.001) best = { c, cols, rows };
        }
        const { c, cols, rows } = best, random = dice(seek.group * 97 + 11), loose = n < 9 ? 1.6 : 1; // a few cards hang about more freely
        const across = Math.min(deep / cols, c * thick * 1.5), along = Math.min(long / (rows + (cols > 1 ? 0.5 : 0)), c * broad * 1.35);
        const middleAt = (WALL_OUT + 0.14 + WALL_IN) / 2 * shift, eye = (WALL_OUT + SEEK_RIGHT) / 2 * shift * LOCAL;
        seek.list.forEach(({ node }, i) => {
            const row = Math.floor(i / cols), col = i % cols, inRow = row < rows - 1 ? cols : n - row * cols;
            const t = cols > 1 ? (col + (cols - inRow) / 2) / (cols - 1) : 0.5; // 0 at the outer end of the wall, which comes nearest
            const z = (t * 0.95 - 0.55 + (random() - 0.5) * 0.36 * loose) * LOCAL;
            const zigzag = cols > 1 || n < 2 ? 0 : row % 2 ? 0.34 : -0.34;
            const a = middleAt + (t * (cols - 1) - (cols - 1) / 2 + zigzag + (random() - 0.5) * 0.08 * loose) * across;
            const b = (row - (rows - 1) / 2 + (cols > 1 ? (col % 2 ? 0.25 : -0.25) : 0) + (random() - 0.5) * 0.08 * loose) * along;
            // Nearer cards look bigger and further from the middle, so they stand a bit closer to it: from the front it's even
            const k = (d + z) / d, x = eye + (a * LOCAL - eye) * k, y = b * LOCAL * k;
            node.seat = { x: at[0] + (up ? y : x), y: at[1] + (up ? x : y), z: at[2] + z, w: c * LOCAL, from: atOnce ? 0 : seek.moved + Math.min(i * 24, 420) };
            if (atOnce) node.now = { ...node.seat, show: 1 };
            else if (!node.now || node.now.show < 0.03) node.now = takeOff(node, wide);
        });
    }
    /** Where a card comes from: its place in the constellation, if it was one of the finders there, or out of the dark. */
    function takeOff({ card, seat }, wide) {
        const twin = world.nodes.find(n => n.part === FINDER && n.card.id === card.id);
        if (twin && twin.fade > 0.5) {
            twin.fade = 0;
            const [x, y, z] = placeOf(twin, wide);
            return { x, y, z, w: twin.size * Math.sqrt(wide) * LOCAL, show: 1 };
        }
        const away = tall() ? [0, -1.6] : [-1.6, 0];
        return { x: seat.x + away[0], y: seat.y + away[1], z: seat.z + 2.6, w: seat.w, show: 0 };
    }
    /** Where such a card is now on a wide map: on its way to its seat, or fading into the distance without one. */
    function float(n, part, now) {
        const slow = part === 1 ? 1 : 1 - Math.sqrt(1 - part), to = n.seat;
        if (!n.now) n.now = { x: 0, y: 0, z: 0, w: 0, show: 0 };
        if (!to) {
            n.now.show *= 1 - part;
            n.now.z += 1.2 * slow;
        } else if (now >= to.from || part === 1) {
            ['x', 'y', 'z', 'w'].forEach(key => { n.now[key] += (to[key] - n.now[key]) * slow; });
            n.now.show += (1 - n.now.show) * slow;
        }
        return n.now;
    }

    /**
     * A small map: the chosen card in the middle of a row, with the ones before and after it beside it, and below it the
     * archetype's cards. They glide along when someone steps on.
     */
    function seekRows(h, unit) {
        const x = chosen(), ratio = FACE_H / FACE_W;
        if (!x) return;
        const at = seek.list.indexOf(x), hit = foundIn(x.finds), own = world.nodes.filter(n => n.part === OWN), most = h > 300 ? 20 : 12;
        const some = own.length <= most ? own : own.filter(n => seek.links.some(l => l.to === n.id));
        const fit = some.length <= most ? some : [...some.filter(n => hit.has(n.id)), ...some.filter(n => !hit.has(n.id))].slice(0, most);
        const high = clamp(h * 0.4, 40, 150), w = high / ratio, small = w * 0.6, gap = clamp(h * 0.12, 24, 44); // the gap has the card's name
        const { c, rows, space, spare, pitch } = fitRows([{ ids: fit.sort(byDegree).map(n => n.id), more: some.length - fit.length }], W - 20, h - high - gap);
        const top = -(high + gap + rows.length * pitch - spare) / 2;
        const beside = Math.floor((W / 2 - 58 - w / 2) / (small * 1.12)); // up to the arrows
        seek.list.forEach(({ node }, i) => {
            const off = i - at;
            if (Math.abs(off) > beside) return;
            const way = off && Math.sign(off) * (w / 2 + 5 + small * 1.12 * (Math.abs(off) - 0.5));
            node.slot = { x: way * unit, y: (top + high / 2) * unit, w: (off ? small : w / BIGGER) * unit, space: (off ? small : W - 120) * unit, more: 0 };
        });
        rows.forEach(({ ids, more }, r) => ids.forEach((i, k) => {
            world.nodes[i].slot = {
                x: (k - (ids.length - 1 + (more ? 0.5 : 0)) / 2) * space * unit, y: (top + high + gap + r * pitch + c * ratio / 2) * unit,
                w: c * unit, space: space * unit, more: k === ids.length - 1 ? more : 0
            };
        }));
        seekBox.style.setProperty('--row', `${Math.round((H + topStrip()) / 2 + middle().sy + top + high / 2)}px`);
    }

    /** Brings the camera to where it shows what's there now; on a small map settle() does that. */
    function homeward() {
        if (stacked.matches) return;
        const home = { ...overview(), ...middle(), yaw: 0, pitch: 0.06 };
        if (flight && flight.began + flight.ms - performance.now() > 600) Object.assign(flight.to, home);
        else flyTo(home, 900);
    }

    function choose(id) {
        seek.at = id;
        hoverCard = -1;
        wantImages(pictures(chosen()));
        clearTimeout(noting); // a browser allows only so many changes of the address
        noting = setTimeout(() => { if (seek) remember(); }, 250);
        markSeeker();
        showStep();
        settle();
    }
    function stepOn(way) {
        const { list } = seek;
        if (list.length) choose(list[(list.indexOf(chosen()) + way + list.length) % list.length].node.id);
    }
    function toggleGroup(g) {
        if (g !== seek.group) openGroup(g);
        else {
            seek.shut = !seek.shut;
            drawSeek();
        }
    }
    /** Another filter. The open group and the chosen card stay when they get through it. */
    function sift(change) {
        const { node } = chosen() || {};
        Object.assign(seek, change);
        const some = g => !!g && fits(g).length > 0, { groups, group } = seek;
        openGroup(some(groups[group]) ? group : groups.findIndex(some), node && node.card.id);
    }
    /** A click on the map: one of the group's cards, or one of the archetype's to see what finds just that one. */
    function touchSeek(i) {
        if (world.nodes[i].part === SEEKER) choose(i);
        else if (seek.own.includes(i)) sift({ which: seek.which === i ? -1 : i });
    }
    function seekTip(n) {
        const x = seek.list.find(({ node }) => node === n), by = seek.list.filter(({ finds }) => foundIn(finds).has(n.id)).length;
        const say = x ? `${kindsSay(x.finds)}, finds ${foundIn(x.finds).size} of its cards` : by ? `Found by ${by} of these ${seek.list.length}`
            : n.part === SEEKER ? 'From another group' : 'None of these find it';
        return `<b>${esc(n.card.name)}</b><span>${say}${x || !seek.own.includes(n.id) ? '' : `<br>${seek.which === n.id ? 'Click to see the others again' : 'Click for all cards that find it'}`}</span>`;
    }

    /** Back to the archetype itself. */
    function leaveBrowse() {
        const hadFocus = [gateBox, seekBox].some(box => box.contains(document.activeElement)), isStep = history.state && history.state.browse;
        endBrowse();
        if (isStep) history.back();
        else remember();
        renderSide();
        if (hadFocus) $('sm-title').focus({ preventScroll: true });
    }
    function endBrowse() {
        seek = null;
        hoverCard = -1;
        world.nodes.slice(world.base).forEach(n => { n.seat = null; });
        renderGates();
        renderTrail();
        homeward();
    }

    /** Draws the list, the names at the edge and the bar anew. What had the focus gets it back, and the list stays where it was. */
    function drawSeek(fromTop) {
        const was = document.activeElement, box = [side, gateBox].find(b => b.contains(was)), top = side.scrollTop;
        const key = box && ['group', 'seeker', 'which', 'how'].find(k => was.dataset[k] !== undefined);
        renderSide();
        renderGates();
        renderTrail();
        showStep();
        markSeeker();
        if (!fromTop) side.scrollTop = top;
        const again = key && box.querySelector(`[data-${key}="${was.dataset[key]}"]`);
        if (again) again.focus({ preventScroll: true });
        reveal(side.querySelector('.sm-group.is-open > button'));
        reveal(side.querySelector('.sm-seeker.is-on'));
    }
    function reveal(row) {
        if (!row || stacked.matches) return;
        const a = row.getBoundingClientRect(), b = side.getBoundingClientRect();
        if (a.top < b.top + 12) side.scrollTop -= b.top + 12 - a.top;
        else if (a.bottom > b.bottom - 12) side.scrollTop += Math.min(a.bottom - b.bottom, a.top - b.top) + (a.bottom - b.bottom < a.top - b.top ? 12 : -12);
    }

    /** The names of the groups: at the left of a wide map, in a row on a small one. */
    function renderGroupGates(strip, rows) {
        const all = seek.groups && !low ? groupsNow() : [], most = strip ? all.length : Math.max(1, Math.floor((H - 216) / GROUP_H));
        const list = all.slice(0, most), here = all.find(g => g.i === seek.group);
        if (here && !list.includes(here)) list[list.length - 1] = here;
        gateBox.innerHTML = !list.length ? '' : `<div class="sm-gate-side is-finder is-groups">${strip ? '' : '<p>They look for</p>'}${list.map(({ i, name, list: { length } }) => `
            <button type="button" data-group="${i}" aria-pressed="${i === seek.group}"${i === seek.group ? ' class="is-on"' : ''}><i style="--ink: ${i === seek.group ? '#ffffff' : GROUP_INK}"></i><span>${esc(strip ? name : name.replace(/ monsters$/i, ''))} <small>${strip ? length : count(length, 'card')}</small></span></button>`).join('')}
            ${all.length > list.length ? `<button type="button" class="sm-gate-more" data-more="">${all.length - list.length} more</button>` : ''}</div>`;
        const on = gateBox.querySelector('.is-on');
        if (strip && on) {
            const row = rows ? on.parentElement : gateBox, a = on.getBoundingClientRect(), b = row.getBoundingClientRect();
            row.scrollLeft += a.left + a.width / 2 - b.left - b.width / 2;
        }
        placeGates();
    }
    /** The line from the open group's name to the chosen card. */
    function drawSeekGate(now, sparks) {
        const { dot, at } = seek, n = world.nodes[at];
        if (!dot || !n || !n.at || dot.x < 0 || dot.x > W) return;
        const to = n.at, show = gateFade * n.clear;
        const c = gateStrip() ? { x: dot.x, y: dot.y + (to.y - dot.y) * 0.6 } : { x: dot.x + (to.x - dot.x) * 0.6, y: dot.y };
        pen.line(STRONG_GATE_LINE, GROUP_LINE, show * 0.6, dot, c, to);
        if (still.matches) return;
        const t = now / 1500 % 1, p = onCurve(dot, c, to, t);
        sparks.push([p.x, p.y, 9, GROUP_LINE, show * Math.sin(Math.PI * t)]);
    }

    /** The bar on the map with the chosen card; on a small map only its arrows, as the list starts with the card. */
    function showStep() {
        const x = chosen();
        seekBox.hidden = !x;
        if (!x) return;
        seekBox.classList.toggle('is-tight', W < 760);
        $('sm-seek-say').innerHTML = `<b>${esc(x.node.card.name)}</b><span>${placeSay(x)} · finds ${foundIn(x.finds).size}<span> · “${esc(x.finds[0].say)}”</span></span>`;
        seekBox.querySelectorAll('button').forEach(b => { b.disabled = seek.list.length < 2; });
    }
    const placeSay = x => `${seek.list.indexOf(x) + 1} of ${seek.list.length}`;
    const kindsSay = finds => [...new Set(finds.map(f => f.kind))].map((k, i) => (i ? KINDS[k].name.toLowerCase().replace('special summons', 'Special Summons') : KINDS[k].name)).join(', ');
    seekBox.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (button) stepOn(Number(button.dataset.way));
    });

    // The small pictures in the list are drawn from those of the map, and only fetched once they're in sight
    const thumbs = new Map();   // passcode -> its canvases
    const thumbWatch = new IntersectionObserver(seen => seen.filter(s => s.isIntersecting).forEach(({ target }) => {
        thumbWatch.unobserve(target);
        wantImages([{ id: Number(target.dataset.face) }], true);
    }));
    const thumbHtml = id => (saveData ? '' : `<canvas class="sm-thumb" width="66" height="96" data-face="${id}"></canvas>`);
    function drawThumbs(id) {
        (thumbs.get(id) || []).forEach(c => c.getContext('2d').drawImage(faces.get(id).half, 0, 0, c.width, c.height));
    }
    function findThumbs() {
        thumbs.clear();
        thumbWatch.disconnect();
        side.querySelectorAll('[data-face]').forEach(c => {
            const id = Number(c.dataset.face);
            thumbs.set(id, [...(thumbs.get(id) || []), c]);
            if (!asked.has(id)) thumbWatch.observe(c);
        });
        [...thumbs.keys()].filter(id => faces.has(id)).forEach(drawThumbs);
    }

    /** One group in the list, with the first of its cards or, when it's open, all of them. */
    const groupHtml = ({ name, cards, found, faces: ids, attrs, inner }) => `
            <li class="sm-group${inner ? ' is-open' : ''}"><button type="button" ${attrs}><span><b>${esc(name)}</b>${count(cards, 'card')} ${cards === 1 ? 'finds' : 'find'} ${found}</span>
                ${inner ? '' : `<span class="sm-thumbs" aria-hidden="true">${ids.map(thumbHtml).join('')}</span>`}</button>${inner || ''}</li>`;

    /** On the archetype's own page: the first groups, and the button to browse them all. */
    function summaryHtml() {
        const sum = summary(), heading = '<h3>Cards from elsewhere that find them</h3>';
        if (!sum) return `${heading}<p role="status">Loading them…</p>`;
        const { total, groups } = sum, byName = groups.some(([name]) => name === 'By name' || name === 'Other searches');
        return !total ? '' : `${heading}
            <p>${byName ? 'Grouped by what they look for:' : `None of them name ${esc(map.stars[open].name)}. They find it because of what they look for:`}</p>
            <ul class="sm-groups">${groups.slice(0, GROUPS_LISTED).map(([name, cards, found, ids]) => groupHtml({ name, cards, found: `${found} of its cards`, faces: ids, attrs: `data-browse="${esc(name)}"` })).join('')}</ul>
            <button type="button" class="sm-play" data-browse="">Browse ${total === 1 ? 'it' : `all ${total} cards`}</button>`;
    }

    function seekHtml() {
        const { name } = map.stars[open], { groups, group, failed, total } = seek;
        const head = `<button type="button" class="sm-up" data-leave>Back to ${esc(name)}${past() ? `, ${monthName(time.goal)}` : ''}</button>${title('h1', `What finds ${name}`)}`;
        if (failed) return `${head}<p role="alert">These cards could not be loaded. Check your connection and try again.</p><button type="button" class="sm-play" data-browse="">Try again</button>`;
        if (!groups) return `${head}<p role="status">Loading the cards…</p>`;
        const now = groupsNow(), kinds = KINDS.map((k, i) => i).filter(i => groups.some(g => [...g.all.values()].flat().some(f => f.kind === i)));
        const options = (list, value) => list.map(([i, text]) => `<option value="${i}"${i === value ? ' selected' : ''}>${esc(text)}</option>`).join('');
        const own = seek.own.map(i => [i, world.nodes[i].card.name]).sort((a, b) => (a[1] < b[1] ? -1 : 1));
        return `<div id="sm-seek-card" class="sm-seek-card"></div>${head}
            <p><b>${total}</b> ${total === 1 ? 'card' : 'cards'} from elsewhere, grouped by what they look for. The most played come first.</p>
            ${total ? `<div class="sm-sift">
                <label>Which card?<select data-which="">${options([[-1, 'Any of its cards'], ...own], seek.which)}</select></label>
                <label>How?<select data-how="">${options([[-1, 'Any way'], ...kinds.map(i => [i, KINDS[i].name])], seek.how)}</select></label></div>` : ''}
            ${now.length || !total ? '' : '<p>No card from elsewhere finds it that way.</p>'}
            <ul class="sm-groups">${now.map(({ i, name: label, list }) => groupHtml({
                name: label, cards: list.length, found: seek.which < 0 ? `${foundIn(list.flatMap(x => x.finds)).size} of its cards` : esc(world.nodes[seek.which].card.name),
                faces: list.slice(0, 3).map(x => seek.cards[x.c].card.id), attrs: `data-group="${i}" aria-expanded="${i === group && !seek.shut}"`,
                inner: i === group && !seek.shut ? `<ul>${seek.list.map(seekerHtml).join('')}</ul>` : ''
            })).join('')}</ul>`;
    }
    function seekerHtml({ node: { id, card }, finds }) {
        return `
                <li class="sm-seeker"><button type="button" data-seeker="${id}" aria-pressed="false">${thumbHtml(card.id)}<span><b>${esc(card.name)}</b><span><i style="--ink: ${KINDS[finds[0].kind].ink}"></i>${kindsSay(finds)}${card.home ? ` · ${esc(card.home)}` : ''}</span></span></button><div class="sm-seek-more"></div></li>`;
    }
    /** The chosen card's own words, what it finds, and where to go on. */
    function moreHtml({ node: { card }, finds }) {
        const found = [...foundIn(finds)].map(i => esc(world.nodes[i].card.name)), rest = found.length > 7 ? found.splice(6).length : 0;
        const last = rest ? `${rest} more of its cards` : found.length > 1 ? found.pop() : '', home = card.home && map.byName.get(card.home);
        const there = home !== undefined && home !== '' && home !== open && !(past() && map.stars[home].born > time.goal);
        return `${[...new Set(finds.map(f => f.say))].map(say => `<p>“${esc(say)}.”</p>`).join('')}
            <p class="sm-note">Finds ${found.join(', ')}${last ? ` and ${last}` : ''}.</p>
            <div class="sm-seek-go">${there ? `<button type="button" data-star="${home}">Open ${esc(card.home)}</button>` : ''}<a href="All-Cards.html?card=${card.id}">Banlist status and who plays it</a></div>`;
    }
    /** Marks the chosen card in the list, with its words under it. */
    function markSeeker() {
        const x = chosen(), box = $('sm-seek-card');
        side.querySelectorAll('.sm-seeker').forEach(row => {
            const [button, more] = row.children, on = !!x && Number(button.dataset.seeker) === x.node.id;
            if (row.classList.contains('is-on') === on) return;
            row.classList.toggle('is-on', on);
            button.setAttribute('aria-pressed', on);
            more.innerHTML = on ? moreHtml(x) : '';
        });
        if (box) box.innerHTML = x ? `<h2>${esc(x.node.card.name)}</h2><p>${placeSay(x)} · ${kindsSay(x.finds)}${x.node.card.home ? ` · ${esc(x.node.card.home)}` : ''}</p>${moreHtml(x)}` : '';
        reveal(side.querySelector('.sm-seeker.is-on'));
    }
    side.addEventListener('change', e => {
        const { which, how } = e.target.dataset;
        if (which !== undefined) sift({ which: Number(e.target.value) });
        else if (how !== undefined) sift({ how: Number(e.target.value) });
    });

    // ---------- A route from card to card ----------
    //
    // "Find a route": how one card gets you to another in one turn. The two cards are chosen beside the map. With both,
    // the way between them stands there from left to right and plays like a chain, with the cards of the other ways under
    // it. With one, there's everything that leads to it, or that it leads to. search-map-routes.js reads the routes and
    // says where the cards stand; here they become a small world of their own, in which a card that stays glides on.

    const { read: readRoutes, planRoute, planLevels, stepsSay, CLIMB, ENDS, SORTS, ATTRIBUTES, TRAITS, PROPS, LISTS, OF_MONSTERS, isOpen, siftText, readSift } = window.SearchMapRoutes;
    const waysBox = $('sm-ways');
    const NEED_INK = '#ffb95e', NEED_TEXT = '#ffd9a0', SOFT_TEXT = '#c3cddc';
    const ENDS_LISTED = 40;     // cards in the list under a field
    const ROWS_FIRST = 15;      // cards listed per number of steps before "Show all"
    const WAYS_FIRST = 8;       // the same for the other ways
    const PANEL_FROM = 60;      // with more cards than this the filters of a list are open to begin with, on a wide screen
    const CHOICES_FIRST = 8;    // archetypes, and cards a route can go through, listed before "more"
    const GROUPS_FIRST = 2;     // and of the groups of what a card does
    const FIND_FROM = 16;       // more archetypes than this have a field to find one
    const FOUND_MOST = 24;      // that many are listed for what's typed in it
    const FEW_NEED = 0.05;      // when fewer cards of a list than this need another card, there's no filter for it
    const TYPING_MS = 140;
    const KEPT = 'sm-sifts', KEPT_MOST = 200; // the filters of that many lists are remembered
    let routesAsked = null;     // the loading of the cards
    let nextRoute = null;       // what was asked for last, until its routes are here

    const verbOf = ({ kind, say }) => ['adds', 'summons', /\bplace\b/i.test(say) ? 'places' : 'sets', /\bbanish/i.test(say) ? 'banishes' : 'sends', 'makes'][kind];
    /** What a way needs; in the list of what an Extra Deck monster gets you to, besides the way to Summon it. */
    const needOf = way => (route.b < 0 && way.rest !== undefined ? way.rest : way.need);
    const needSay = way => (needOf(way) ? `needs ${esc(needOf(way))}` : 'on its own');
    const lengthSay = way => (way.climb ? 'a climb with one card in hand' : `${count(way.links.length, 'step')}, ${needSay(way)}`);
    const upper = text => text[0].toUpperCase() + text.slice(1);
    const routeAddress = (from, to, sift) => `#${ROUTE_SLUG}/${from || ANY}/${to || ANY}${sift && siftText(sift) ? `/${siftText(sift)}` : ''}`;
    // What someone chose in the filters of a list, by the card it's about: "to 9674034" or "from 9674034", or by the very
    // wide search: "crystal-beast/any-field-spell". The latest at the end. Without the words they typed, which were for that one time.
    let kept = new Map();
    function keptSifts() {
        try { kept = new Map(JSON.parse(localStorage.getItem(KEPT)) || []); } catch (_) { /* until the page is left */ }
        return kept;
    }
    /** The filter for the list of a card that's chosen; '' for none, and between two cards there's no list. */
    const keptFor = (from, to) => (!from === !to ? '' : keptSifts().get(to ? `to ${to}` : `from ${from}`) || '');
    function keepSift() {
        const list = !route ? listNow().key : route.b >= 0 ? `to ${route.to}` : `from ${route.from}`, text = siftText({ ...listNow().sift, find: '' });
        keptSifts().delete(list);
        if (text) kept.set(list, text);
        kept = new Map([...kept].slice(-KEPT_MOST));
        try { localStorage.setItem(KEPT, JSON.stringify([...kept])); } catch (_) { /* until the page is left */ }
    }
    let listLeft = null;        // the list that a card was chosen from: { address, card, unfolded }, to come back to

    /**
     * 0 for a card that's left open. how: example: the first of the examples, for someone who has nothing in mind yet;
     * chosen: the way to show, of a card in the list; sift: the list's filter, as in the address. Without one it's the
     * filter that was left there the last time.
     */
    function goToRoute(from, to, how = {}) {
        if (seek) remember();
        history.pushState({ ...trailState(), ...((how.chosen || how.listed) && { listed: true }) }, '', how.example ? `#${ROUTE_SLUG}` : routeAddress(from, to));
        showRoute(from, to, { sift: keptFor(from, to), ...how });
    }
    routeButton.addEventListener('click', () => {
        const isThere = route && routes && routes.examples.length && `${routes.examples[0].map(codeOf)}` === `${[route.from, route.to]}`;
        if (map && !isThere) goToRoute(0, 0, { example: true });
    });
    /** From the list to one of its cards, by the way that got it through the filters. */
    function goToListed(passcode) {
        const { way } = route.levels.flatMap(l => l.list).find(x => codeOf(x.card) === passcode) || {};
        listLeft = { address: location.hash, card: passcode, unfolded: route.unfolded };
        goToRoute(route.b >= 0 ? passcode : route.from, route.b >= 0 ? route.to : passcode, { chosen: way || null, listed: true, sift: siftText({ ...readSift(''), ends: route.sift.ends }) });
    }
    function showRoute(from, to, { example = false, chosen = null, sift = '' } = {}) {
        // reach: everything the list is about, [{ card, ways }]; levels, total and tally: what's left of it, see sieve();
        // later: what finds the card, or what it finds, but not in a route
        // every: rows of the filters that show all their choices; sought: what's typed to find an archetype
        const next = { from, to, way: 0, example, chosen, sift: readSift(sift), failed: false, a: -1, b: -1, ways: [], reach: [], later: [], levels: [], total: 0, tally: null, choices: null, unfolded: new Set(), every: new Set(), sought: '' };
        nextRoute = next;
        if (!route) {
            holdTime();
            leavePast(); // the engine plays with today's cards
            setOut(ROUTE, next);
            tell('place', {});
            renderGates();
            renderTrail();
        }
        if (route.failed) route = next;
        if (!world) renderSide();
        // The map keeps the route it has until the next one is here
        const show = () => {
            route = next;
            side.removeAttribute('aria-busy');
            layRoute();
        };
        const isWanted = () => { // not when something else was asked for, or the map was left
            if (nextRoute === next) side.removeAttribute('aria-busy');
            return !!route && nextRoute === next;
        };
        const wanted = () => {
            if (next.example && routes.examples.length) [next.from, next.to] = routes.examples[0].map(codeOf);
            return routes.missing(next.from, next.to);
        };
        const load = () => { // the file of a card says whether there's more to load
            const files = wanted();
            return files.length ? Promise.all(files.map(n => getJson(`routes/${n}.json`).then(file => routes.add(file, n)))).then(load) : null;
        };
        if (routes && !wanted().length) {
            show();
            return;
        }
        side.setAttribute('aria-busy', 'true');
        loadRoutes().then(load).then(() => { if (isWanted()) show(); }, () => {
            if (!isWanted()) return;
            route = next;
            route.failed = true;
            world = chain = null;
            hoverCard = -1;
            waysBox.hidden = true;
            renderSide();
        });
    }

    /** The cards of all routes, which the list of a very wide search needs too. */
    function loadRoutes() {
        routesAsked = routesAsked || getJson('routes.json').then(data => { routes = readRoutes(data, map.stars.map(s => s.name)); });
        routesAsked.catch(() => { routesAsked = null; });
        return routesAsked;
    }

    const codeOf = i => (i < 0 ? 0 : routes.cards[i].id);

    /** The spot nearest to the middle of the map without a star close by. */
    function quietSpot() {
        const random = dice(11), spots = [[0, 0, 0], ...Array.from({ length: 400 }, () => [0, 0, 0].map(() => (random() - 0.5) * 200))];
        const free = spots.filter(spot => map.stars.every(s => Math.hypot(...s.at.map((v, k) => v - spot[k])) > 30));
        return (free.length ? free : spots).reduce((a, b) => (Math.hypot(...b) < Math.hypot(...a) ? b : a));
    }

    /** What the filters of a new list have to choose from; a choice that isn't among those is dropped. */
    function openList(list) {
        list.choices = routes.sieve(list.reach, readSift('')).tally;
        Object.keys(LISTS).forEach(key => { list.sift[key] = list.sift[key].filter(choice => list.choices[key].has(choice)); });
        if (stacked.matches) panel.open = false; // there it takes the map's place, so every list starts without it
    }
    const wayKey = ({ cards, land, need }) => `${cards.join(' ')} ${land} ${need}`;
    /** Looks the chosen cards up, puts them on the map and lists them. sifted: only the list's filter has changed. */
    function layRoute(sifted) {
        choosing = null;
        if (!sifted) makeRoom();
        const place = passcode => (routes.byId.has(passcode) ? routes.byId.get(passcode) : -1);
        [route.a, route.b] = [place(route.from), place(route.to)];
        const { a, b } = route, isPair = a >= 0 && b >= 0;
        route.from = codeOf(a);
        route.to = codeOf(b);
        route.example = false;
        route.ways = isPair ? routes.ways(a, b) : [];
        const places = new Map(); // where the ways between two cards end -> how many do
        route.ways.forEach(({ land }) => places.set(land, (places.get(land) || 0) + 1));
        if (isPair) { // that's all there is to filter on
            const ends = places.size > 1 ? route.sift.ends.filter(land => places.has(land)) : [];
            route.sift = { ...readSift(''), ends };
            if (ends.length) route.ways = route.ways.filter(({ land }) => ends.includes(land));
        }
        if (route.chosen) route.way = Math.max(0, route.ways.findIndex(w => wayKey(w) === wayKey(route.chosen)));
        route.chosen = null;
        if (!sifted) {
            route.reach = isPair ? [] : b >= 0 ? routes.to(b) : a >= 0 ? routes.from(a) : [];
            route.later = (a >= 0) === (b >= 0) ? [] : routes.later(a, b, route.reach);
            if (!isPair) openList(route);
            else if (stacked.matches) panel.open = false;
        }
        Object.assign(route, routes.sieve(route.reach, route.sift));
        if (isPair) route.choices = route.tally = { ...route.tally, ends: places };
        history.replaceState(history.state, '', routeAddress(route.from, route.to, isPair || route.reach.length ? route.sift : null));

        const { ways, levels, way } = route, alone = [a, b].filter(i => i >= 0), isClimb = !!ways.length && !!ways[way].climb; // that has its own picture
        const plan = levels.length ? planLevels(alone[0], levels, b >= 0)
            : alone.length === 2 ? planRoute(ways.length && !isClimb ? ways : [{ cards: alone, links: [], need: '' }], isClimb ? 0 : way)
                : { seats: alone.map(card => ({ card, column: 0, x: 0, y: 0, z: 0, size: 0.68, main: true })), peers: [], wide: 2.1, high: 1.3, down: [1, 1], heads: [], extra: null };

        const free = new Set(world ? world.nodes.filter(n => n.now) : []);
        const nodes = plan.seats.map((seat, id) => {
            const card = routes.cards[seat.card], same = [...free].filter(n => n.card.id === card.id);
            const was = same.find(n => n.seat && n.seat.main === seat.main) || same[0];
            free.delete(was);
            return { id, card, part: OWN, out: [], into: [], seat, at: null, box: null, slot: null, now: was ? was.now : null, late: !!world };
        });
        const gone = [...free].filter(n => n.now.show > 0.03).map((n, k) => ({ ...n, id: nodes.length + k, out: [], into: [], seat: null, slot: null }));

        // The lines: of the ways with as many steps, or from each card to the next one on its best way, if that's there
        const seated = new Map(nodes.map(n => [`${n.seat.column} ${n.seat.card}`, n])), lines = new Map(), used = new Set();
        const join = (from, to, link, isUsed) => {
            if (!from || !to) return;
            const key = `${from.id} ${to.id}`;
            if (!lines.has(key)) lines.set(key, { from: from.id, to: to.id, kind: link.kind, link, aside: false, bend: 0.03, phase: (lines.size * 0.6180339) % 1, via: null });
            if (isUsed) {
                Object.assign(lines.get(key), { kind: link.kind, link });
                used.add(lines.get(key));
            }
        };
        plan.peers.forEach(peer => peer.links.forEach((link, i) => join(seated.get(`${i} ${peer.cards[i]}`), seated.get(`${i + 1} ${peer.cards[i + 1]}`), link, peer === ways[way])));
        if (levels.length) nodes.slice(1).forEach(n => {
            const { cards, links } = n.seat.way, last = links.length - 1, at = card => nodes.find(other => other.seat.card === card);
            if (b >= 0) join(n, at(cards[1]), links[0]);
            else join(at(cards[last]), n, links[last]);
        });
        const links = [...lines.values()];
        links.forEach(l => {
            nodes[l.from].out.push(l);
            nodes[l.to].into.push(l);
        });

        world = { star: ROUTE, nodes: [...nodes, ...gone], base: nodes.length, isFound: false, cast: nodes, core: nodes, links, lines: links.length, near: [], says: [], notes: new Map(), plan };
        hoverCard = -1;
        const main = nodes.filter(n => n.seat.main), wait = flight ? Math.max(0, flight.began + flight.ms * 0.85 - performance.now()) : 0; // it plays once it's in sight
        chain = !ways.length || isClimb ? null : {
            from: main[0].id, step: new Map(main.map((n, i) => [n.id, i])), used, steps: main.length - 1, ms: ROUTE_MS,
            began: performance.now() + wait - (still.matches ? 1e6 : 0), told: -1, rung: -1
        };
        pen.room(Math.max(ROOM, world.nodes.length));
        wantImages([...main, ...nodes.filter(n => !n.seat.main)].map(n => n.card));
        renderWays();
        if (flight) Object.assign(flight.to, overview(), middle());
        else if (!stacked.matches) flyTo({ ...overview(), ...middle(), yaw: 0, pitch: 0.06 }, 500);
        if (sifted) renderFound();
        else {
            const back = listLeft && listLeft.address === location.hash ? listLeft : null;
            if (back) route.unfolded = back.unfolded;
            renderSide();
            if (back) returnTo(back.card);
        }
    }
    /** Back in the list, at the card that was chosen. */
    function returnTo(passcode) {
        const row = side.querySelector(`[data-far="${passcode}"]`);
        listLeft = null;
        if (!row) return;
        row.scrollIntoView({ block: 'center' });
        row.focus({ preventScroll: true });
    }

    function showWay(n) {
        route.way = n;
        layRoute();
    }
    function turnWay(by) {
        const all = route.ways.length;
        if (all > 1) showWay((route.way + by + all) % all);
    }
    /** The way that's shown when it's a climb: { start, at, target }, for search-map-climbs.js. */
    function climbNow() {
        const { climb } = (route && world && route.ways[route.way]) || {};
        if (!climb) return null;
        const { id, name, home } = routes.cards[route.b], star = map.stars[map.byName.get(home)];
        return { ...climb, target: { id, name, ink: star ? star.ink : '#ffffff' } };
    }

    /** The bar at the bottom of the map: which way it is, or what the marks on the cards mean. */
    function renderWays() {
        const { ways, way } = route, marks = world.cast.some(n => n.seat.way && needOf(n.seat.way)), turns = ways.length > 1;
        waysBox.hidden = !turns && !marks;
        waysBox.classList.toggle('is-marks', !turns);
        climbs.show(climbNow());
        $('sm-ways-say').innerHTML = turns ? `Way ${way + 1} of ${ways.length}` : marks ? '<i aria-hidden="true">+</i>needs something more' : '';
    }
    waysBox.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (button && route) turnWay(Number(button.dataset.way));
    });

    // Where it all stands

    function routeRoom() {
        const bar = !world || !waysBox.hidden, words = route.levels.length || low ? 0 : 56; // the names under a row on a phone
        return stacked.matches ? { left: 0, right: 0, top: low ? 0 : 18, bottom: (bar ? 54 : 0) + words } : { left: 24, right: tall() ? 24 : 110, top: 48, bottom: tall() ? 130 : bar ? 70 : 24 }; // beside or above the axes
    }
    /** The camera distance that shows all of it. */
    function routeDistance() {
        const { wide, high, down } = world ? world.plan : { wide: 2.1, high: 1.3, down: [1, 1] }, { left, right, top, bottom } = routeRoom();
        const w = (W - left - right) / 2, h = (H - topStrip() - top - bottom) / 2;
        return (tall() ? Math.max(high * down[1] * focal / w, wide * down[0] * focal / h) : Math.max(wide * focal / w, high * focal / h)) * LOCAL;
    }
    /** On a small map: the way in one row, or a row per number of steps. */
    function routeRows(most) {
        const cast = world.cast, ids = list => list.map(n => n.id), main = { ids: ids(cast.filter(n => n.seat.main)), more: 0 };
        const rows = route.levels.map(({ steps, list }) => {
            const row = ids(cast.filter(n => !n.seat.main && n.seat.column === steps).slice(0, most));
            return { ids: row, more: list.length - row.length };
        });
        return route.b >= 0 ? [...rows.reverse(), main] : [main, ...rows];
    }
    /** Where something of the plan is in the big map; a tall one turns the plan. */
    function onMap({ x, y, z }) {
        const [sx, sy, sz] = crossroads.at, [along, across] = world.plan.down;
        return { x: sx + (tall() ? y * across : x) * LOCAL, y: sy + (tall() ? x * along : y) * LOCAL, z: sz + z * LOCAL };
    }
    function glideRoute(n, part) {
        const [sx, sy, sz] = crossroads.at, { seat, slot } = n;
        const to = stacked.matches ? slot && { x: sx + slot.x, y: sy + slot.y, z: sz, w: slot.w, show: 1 } : seat && { ...onMap(seat), w: seat.size * LOCAL, show: 1 };
        if (!n.now || (to && n.now.show < 0.03)) n.now = { ...(to || { x: sx, y: sy, z: sz, w: 0.1 }), show: to && !n.now && !n.late ? 1 : 0 };
        n.late = false;
        if (to) Object.keys(to).forEach(key => { n.now[key] += (to[key] - n.now[key]) * part; });
        else n.now.show *= 1 - part;
        return n.now;
    }

    // The words on the map

    /** Breaks a text into lines that fit. */
    function wrap(text, width) {
        const rows = [];
        text.split(' ').forEach(word => {
            const longer = rows.length ? `${rows[rows.length - 1]} ${word}` : word;
            if (rows.length && widthOf(longer) <= width) rows[rows.length - 1] = longer;
            else rows.push(word);
        });
        return rows;
    }
    /** Lines under each other, from y down; or up to y, when they stand over something. */
    function writeLines(rows, x, y, ink, up) {
        const step = narrow() ? 15 : 17;
        rows.forEach((text, i) => {
            const at = y + (up ? i - rows.length : i) * step;
            cx.strokeStyle = '#070b17';
            cx.lineWidth = 5;
            cx.strokeText(text, x, at);
            cx.fillStyle = Array.isArray(ink) ? ink[Math.min(i, ink.length - 1)] : ink;
            cx.fillText(text, x, at);
        });
        written = written || rows.length > 0;
        return rows.length * step;
    }
    function plate(x, y, w, h, r, fill, edge, width) {
        cx.beginPath();
        if (cx.roundRect) cx.roundRect(x, y, w, h, r);
        else cx.rect(x, y, w, h);
        cx.fillStyle = fill;
        cx.fill();
        cx.strokeStyle = edge;
        cx.lineWidth = width;
        cx.stroke();
        written = true;
    }

    function drawRouteWords(o, age) {
        const { plan, cast } = world, { ways, way, levels } = route, small = stacked.matches;
        const spot = thing => {
            const { x, y, z } = onMap(thing);
            return project(x, y, z, o);
        };
        const font = () => {
            nameFont();
            if (small) setFont('600 12.5px Inter, sans-serif');
        };
        font();
        const main = cast.filter(n => n.seat.main && n.box), chosen = chain && ways[way];
        if (chosen) world.links.filter(l => chain.used.has(l)).forEach(l => { // what the card before it does
            const a = cast[l.from], b = cast[l.to], late = age - chain.step.get(l.from) - 0.45;
            if (!a.box || !b.box || late <= 0 || small) return;
            const x = (a.at.x + b.at.x) / 2 + (b.at.x > a.at.x && !tall() ? (a.box.w - b.box.w) / 4 : 0), y = tall() ? (a.box.y + a.box.h + b.box.y) / 2 + 8 : (a.at.y + b.at.y) / 2, text = verbOf(l.link), w = cx.measureText(text).width + 20;
            cx.globalAlpha = Math.min(1, late * 4) * Math.min(a.clear, b.clear);
            plate(x - w / 2, y - 12, w, 24, 12, '#0b1222', KINDS[l.kind].ink, 1.5);
            cx.fillStyle = '#fff';
            cx.fillText(text, x, y - 6);
        });
        let under = 0, need = null; // a long need has no room under its card on a phone, so it goes under the whole row
        main.forEach((n, i) => {
            const { x, y, w, h } = n.box, middle = x + w / 2, next = main[i + 1] || main[i - 1];
            const room = levels.length && !small ? Math.max(100, w * 1.6) : levels.length || !next || tall() ? 200 : Math.abs(next.at.x - n.at.x) - 10;
            if (low && (levels.length || room < 90)) return;
            cx.globalAlpha = n.clear * (chain && age < chain.step.get(n.id) - 0.15 ? 0.45 : 1);
            const half = Math.min(room, small ? 200 : 190) / 2, at = clamp(middle, half + 2, W - half - 2);
            const used = writeLines(low && small ? [shorten(n.card.name, half * 2)] : wrap(n.card.name, half * 2), at, y + h + 6, '#eef2fb');
            if (!chosen || (low && small)) return;
            under = Math.max(under, y + h + 7 + used);
            if (i === main.length - 1) under = Math.max(under, y + h + 7 + used + writeLines(wrap(chosen.end, half * 2), at, y + h + 7 + used, SOFT_TEXT));
            if (small && chosen.need && i === chosen.needAt) {
                need = wrap(`and ${chosen.need}`, half * 2);
                if (need.length < 5) need = writeLines(need, at, y + h + 7 + used, NEED_TEXT) && null;
            }
            if (!i || i === main.length - 1) writeLines([i ? 'You get' : 'You have'], middle, y - 4, SOFT_TEXT, true);
        });
        cx.globalAlpha = 1;
        if (need) writeLines(wrap(`Needs ${chosen.need}`, Math.min(W - 32, 340)), W / 2, under + 10, NEED_TEXT);
        if (plan.extra && !small) { // the other card it needs, whichever that is
            const at = spot(plan.extra);
            if (at) {
                const w = plan.extra.size * LOCAL * at.scale, h = w * FACE_H / FACE_W;
                cx.globalAlpha = 1;
                cx.setLineDash([6, 5]);
                plate(at.x - w / 2, at.y - h / 2, w, h, 5, 'rgba(28, 23, 16, 0.85)', NEED_INK, 2);
                cx.setLineDash([]);
                cx.strokeStyle = NEED_TEXT;
                cx.beginPath();
                [[-8, 0, 8, 0], [0, -8, 0, 8]].forEach(([x1, y1, x2, y2]) => {
                    cx.moveTo(at.x + x1, at.y + y1);
                    cx.lineTo(at.x + x2, at.y + y2);
                });
                cx.stroke();
                writeLines(wrap(`and ${plan.extra.say}`, 150), at.x, at.y + h / 2 + 7, NEED_TEXT);
            }
        }
        cx.globalAlpha = 1;
        if (small && !low) route.levels.forEach(({ steps }) => { // over its row
            const row = cast.filter(n => n.seat.column === steps && !n.seat.main && n.box);
            if (row.length) writeLines([stepsSay(steps)], W / 2, Math.min(...row.map(n => n.box.y)) - 3, SOFT_TEXT, true);
        });
        if (!small) plan.heads.forEach(head => {
            const at = spot(head);
            if (at) writeLines(head.lines, at.x, at.y - 6, ['#eef2fb', SOFT_TEXT], true);
        });
        cast.forEach(({ box, seat, clear }) => { // the ones that can't do it alone
            if (!box || !seat.way || !needOf(seat.way)) return;
            const r = clamp(box.w * 0.17, 6, 11), x = box.x + box.w - r * 0.4, y = box.y + r * 0.4, arm = r * 0.5;
            cx.globalAlpha = clear;
            cx.fillStyle = NEED_INK;
            cx.beginPath();
            cx.arc(x, y, r, 0, 7);
            cx.fill();
            cx.fillStyle = '#1c1710';
            cx.fillRect(x - arm, y - 1, arm * 2, 2);
            cx.fillRect(x - 1, y - arm, 2, arm * 2);
            written = true;
        });
    }

    function routeTip({ card, seat }) {
        const say = seat.way ? upper(lengthSay(seat.way)) : seat.main ? esc(card.line) : 'Another way: click to see it';
        return `<b>${esc(card.name)}</b><span>${say}</span>`;
    }
    /** A click on a card: its route, the way it's on, or its place in the list. */
    function touchRoute({ card, seat }) {
        if (seat.way) goToListed(card.id);
        else if (seat.main) reveal(side.querySelector(`[data-leg="${seat.column}"]`));
        else showWay(route.ways.findIndex(way => world.plan.peers.includes(way) && way.cards[seat.column] === seat.card));
    }

    // The list beside it

    const nameAt = i => routes.cards[i].name;
    function routeTitle() {
        const { a, b } = route;
        return a >= 0 && b >= 0 ? `${nameAt(a)} to ${nameAt(b)}` : b >= 0 ? `What gets you to ${nameAt(b)}` : a >= 0 ? `What ${nameAt(a)} gets you to` : 'Find a route';
    }
    const anyThumb = '<span class="sm-thumb is-any" aria-hidden="true"></span>';
    function endHtml(end, label, i) {
        const name = i < 0 ? '' : nameAt(i);
        return `<div class="sm-end" data-end="${end}">${i < 0 ? anyThumb : thumbHtml(codeOf(i))}
            <label><span>${label}</span><input id="sm-end-${end}" type="text" role="combobox" aria-expanded="false" aria-controls="sm-end-${end}-list" aria-autocomplete="list"
                value="${esc(name)}" placeholder="Any card" autocomplete="off" spellcheck="false" enterkeyhint="go"></label>
            ${i < 0 ? '' : `<button type="button" data-clear="${end}" aria-label="Any card instead of ${esc(name)}"></button>`}
            <div class="sm-end-list" id="sm-end-${end}-list" role="listbox" aria-label="${label}" hidden></div></div>`;
    }

    function routeHtml() {
        const head = `${title('h1', 'Find a route')}<p>From one card to another in one turn.</p>`;
        if (route.failed) return `${head}<p role="alert">The routes could not be loaded. Check your connection and try again.</p><button type="button" class="sm-play" data-route-again>Try again</button>`;
        if (!world) return `${head}<p role="status">Loading the routes…</p>`;
        const { a, b, ways, reach } = route;
        return `${head}<div class="sm-ends">${endHtml('from', 'I have', a)}${endHtml('to', 'I want', b)}</div>
            ${ways.length ? wayHtml() : a >= 0 && b >= 0 ? noWayHtml() : reach.length ? levelsHtml() : `
            ${a >= 0 || b >= 0 ? onlyLaterHtml() : ''}<h3>Try one of these</h3><div class="sm-row">${routes.examples.map(([from, to], n) => `<button type="button" class="sm-pill" data-example="${n}">${from < 0 ? 'Any card' : esc(nameAt(from))} to ${to < 0 ? 'any card' : esc(nameAt(to))}</button>`).join('')}</div>`}
            <p class="sm-note">A route has 3 steps at most, or 4 over an Extra Deck monster. A climb can be longer: it starts with one card in hand and was played with a test deck. All of them were checked in the duel engine for your first turn, when you go first, without Forbidden cards. The opponent does nothing, so a hand trap can still stop you. Updated every Sunday.</p>`;
    }

    const backHtml = () => (history.state && history.state.listed ? '<button type="button" class="sm-up" data-route-back>Back to the list</button>' : '');
    /** The chosen way, card by card, and the other ways. */
    function wayHtml() {
        const { ways, way } = route, { cards, links, need, beside, end } = ways[way], others = ways.map((w, k) => ({ w, k })).filter(({ k }) => k !== way);
        const first = others.length > WAYS_FIRST + 1 ? WAYS_FIRST : others.length, climb = climbNow();
        const spots = new Set(ways.map(({ land }) => land)), inSpots = placesHtml();
        return `${backHtml()}${inSpots ? `<div class="sm-places" role="group" aria-label="Where it ends up">${inSpots}</div>` : ''}
            <div class="sm-way"><h2>${climb ? 'A climb' : count(links.length, 'step')}</h2><span>${ways.length > 1 || route.sift.ends.length ? `Way ${way + 1} of ${ways.length}` : 'The only way'}</span></div>
            ${climb ? `<div id="sm-climb">${climbs.html(climb)}</div>` : `<p class="sm-need${need ? '' : ' is-alone'}">${need ? `Needs ${esc(need)}` : 'Works on its own'}</p>${beside ? `<p class="sm-beside">With ${esc(beside)}</p>` : ''}
            <ol class="sm-legs">${cards.map((i, n) => {
                const card = routes.cards[i], home = map.byName.get(card.home), link = links[n];
                return `
                <li data-leg="${n}"><div class="sm-leg">${thumbHtml(card.id)}<span>${home === undefined ? `<b>${esc(card.name)}</b>` : `<button type="button" data-star="${home}" data-visit="${card.id}" title="See it in ${esc(card.home)}">${esc(card.name)}</button>`}<span>${esc(card.home || card.line)}</span></span></div>
                    ${link ? `<p style="--ink: ${KINDS[link.kind].ink}"><b>${KINDS[link.kind].name}</b>“${esc(link.say)}.”</p>` : `<p class="is-end">${end === 'banished' ? 'It ends up banished.' : `It ends up ${end}.`}</p>`}</li>`;
            }).join('')}</ol>`}
            ${others.length ? `<h3>Other ways</h3><ul class="sm-others">${others.map(({ w, k }, n) => `
                <li${n < first ? '' : ' hidden'}><button type="button" data-take="${k}">${w.cards.length > 2 ? `<span class="sm-between" aria-hidden="true">${w.cards.slice(1, -1).map(i => thumbHtml(codeOf(i))).join('')}</span>` : ''}<span><b>${w.cards.length > 2 ? w.cards.slice(1, -1).map(i => esc(nameAt(i))).join(', then ') : 'Directly'}</b>${upper(`${spots.size > 1 ? `${w.end}, ` : ''}${lengthSay(w)}`)}</span></button></li>`).join('')}</ul>
            ${first < others.length ? `<button type="button" class="sm-up sm-all" data-more="">Show all ${others.length}</button>` : ''}` : ''}`;
    }
    function noWayHtml() {
        const { a, b } = route, why = routes.why(a, b);
        if (why) return `${backHtml()}<div class="sm-way"><h2>${why.name === 'unknown' ? 'No route found' : 'Not on your first turn'}</h2></div>
            <p class="sm-need">${why.title}</p>
            <p>${why.name === 'unknown' ? `${esc(nameAt(a))} can find ${esc(nameAt(b))}, but the test found no way to do it on turn one. ${UNKNOWN_SAY}` : `${esc(nameAt(a))} does find ${esc(nameAt(b))}, but a route is only about your first turn, when you go first.`}</p>
            <h3>What the card says</h3><p>“${esc(why.say)}.”</p>
            ${bothHtml()}`;
        return `${backHtml()}<div class="sm-way"><h2>No route in one turn</h2></div>
            <p>The duel engine found no way from ${esc(nameAt(a))} to ${esc(nameAt(b))} in 3 steps or fewer, or in 4 over an Extra Deck monster. It found no climb with the test decks either.</p>
            ${bothHtml()}`;
    }
    const bothHtml = () => `<div class="sm-routes"><button type="button" data-route-to="${route.to}">What gets you to ${esc(nameAt(route.b))}?</button><button type="button" data-route-from="${route.from}">What does ${esc(nameAt(route.a))} get you to?</button></div>`;

    // What finds the card, or what it finds, without a route: in the Battle Phase, on a later turn. A list of its own under the others

    const LATER_FOLD = 'later'; // in route.unfolded when that list is folded away
    const UNKNOWN_SAY = 'It tries each card with a few others in hand, on the field and in the GY. With the right ones it may still work.';
    const laterGroups = () => routes.siftLater(route.later, route.sift);
    const laterCount = groups => groups.reduce((sum, { list }) => sum + list.length, 0);
    function laterHtml(groups) {
        if (!groups.length) return '';
        return `<details class="sm-fold sm-not-yet" data-later${route.unfolded.has(LATER_FOLD) ? '' : ' open'}><summary><h3>${route.b >= 0 ? (route.reach.length ? 'Also find it' : 'Find it') : route.reach.length ? 'Also gets you these' : 'Gets you these'}, but not on your first turn</h3><span>${count(laterCount(groups), 'card')}</span></summary>
            ${groups.map(({ reason, name, title, list }) => {
                const key = `later-${reason}`, shown = route.unfolded.has(key) || list.length <= ROWS_FIRST + 1 ? list : list.slice(0, ROWS_FIRST);
                return `<div class="sm-way"><h4>${title}</h4><span>${count(list.length, 'card')}</span></div>${name === 'unknown' ? `<p class="sm-note">${UNKNOWN_SAY}</p>` : ''}
                <ul class="sm-others">${shown.map(({ card, land }) => `
                    <li><button type="button" data-far="${codeOf(card)}">${thumbHtml(codeOf(card))}<span><b>${esc(nameAt(card))}</b>${upper(routes.lands(land, route.b >= 0 ? route.b : card))}</span></button></li>`).join('')}</ul>
                ${shown.length < list.length ? `<button type="button" class="sm-up sm-all" data-unfold="${key}">Show all ${list.length.toLocaleString('en-US')}</button>` : ''}`;
            }).join('')}</details>`;
    }
    /** Of a card that isn't on any route. */
    function onlyLaterHtml() {
        const name = esc(nameAt(route.b >= 0 ? route.b : route.a)), groups = laterGroups();
        return `<div class="sm-way"><h2>No route on your first turn</h2></div>
            <p>${route.b >= 0 ? `Nothing gets you to ${name}` : `${name} doesn’t get you another card`} on turn one, when you go first.</p>
            <div id="sm-found">${laterHtml(groups)}</div>`;
    }
    // Everything that leads to the card, or that it leads to, with filters: a field for names, where the card ends up, and a panel
    // with the rest. The map shows what they leave. On a phone the panel stands where the map was until it's closed.
    // The cards that a very wide search finds are such a list too, in an opened archetype: see search-map-inside.js.

    /** The list that's there now: { sift, reach, levels, total, tally, choices, unfolded, every, sought }, as in showRoute(). */
    const listNow = () => route || inside.list();

    // open: whether someone opened or closed it, or null; row: which of its rows is open
    const panel = { open: null, row: '' };
    try { panel.open = { open: true, shut: false }[localStorage.getItem('sm-filters')] ?? null; } catch (_) { /* it opens by itself */ }
    const panelOpen = () => (panel.open === null ? !stacked.matches && listNow().reach.length > PANEL_FROM : panel.open);
    const lineIcon = path => `<svg class="cb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${path}</svg>`;
    const CHEVRON = lineIcon('<path d="m6 9 6 6 6-6"></path>'), FIND_ICON = lineIcon('<circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.8-3.8"></path>');

    function levelsHtml() {
        const first = route.b < 0 && route.reach.map(({ ways }) => ways[0]).find(way => way.rest !== undefined); // it starts in the Extra Deck
        return `${totalHtml()}
            ${first ? `<p>Once you have ${esc(first.need.replace(/, and .*/, ''))}.</p>` : ''}
            ${route.reach.length + route.later.length > 1 || !isOpen(route.sift) ? siftHtml() : ''}
            <div id="sm-found">${foundHtml()}</div>`;
    }
    const totalHtml = () => `<div class="sm-way"><h2 id="sm-total" tabindex="-1" aria-live="polite">${totalSay()}</h2>
                <button type="button" class="sm-filter-clear" data-sift-clear${isOpen(listNow().sift) ? ' hidden' : ''}>Clear filters</button></div>`;
    function totalSay() {
        const { reach, total, sift, b } = listNow(), all = count(reach.length, 'card');
        return !isOpen(sift) ? `${total.toLocaleString('en-US')} of ${all}` : !route ? all : b >= 0 ? `${all} ${reach.length === 1 ? 'gets' : 'get'} you there` : `It gets you to ${all}`;
    }

    /** What a choice is called on its own. */
    const levelWord = () => (listNow().sift.kinds[0] === 'monsters' || !listNow().choices.kinds.has('extra') ? 'Level' : 'Level, Rank or Link');
    const choiceSay = (key, value) => (key === 'levels' ? `${levelWord()} ${value}` : key === 'archetypes' ? routes.archetypes.get(value) : key === 'roles' ? routes.roles.flatMap(([, list]) => list).find(([slug]) => slug === value)[1] : key === 'through' ? nameAt(routes.byId.get(value))
        : key === 'kinds' ? SORTS.find(([other]) => other === value)[1] : value);

    function siftHtml() {
        return `<div class="sm-filter">
            <div class="sm-filter-top">
                <label class="sm-filter-find">${FIND_ICON}
                    <span class="cb-visually-hidden">Search these cards by name or archetype</span>
                    <input id="sm-filter-words" type="search" value="${esc(listNow().sift.find)}" placeholder="Name or archetype" autocomplete="off" spellcheck="false" enterkeyhint="search"></label>
                <button type="button" class="sm-filter-toggle" id="sm-filter-toggle" aria-controls="sm-panel" data-panel>${lineIcon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"></path><circle cx="15" cy="7" r="2"></circle><circle cx="9" cy="17" r="2"></circle>')}Filters<span></span></button>
            </div>
            <div id="sm-places" class="sm-places" role="group" aria-label="Where it ends up"></div>
            <div id="sm-panel"></div></div>`;
    }
    /** Where the card can end up, always in sight; '' when there's only one place. */
    function placesHtml() {
        const { sift, choices } = listNow(), all = ENDS.filter(([value]) => choices.ends.has(value) || sift.ends.includes(value));
        if (all.length < 2 && !sift.ends.length) return '';
        const isField = !!route && route.b >= 0 && routes.cards[route.b].line.startsWith('Field ');
        return `<span aria-hidden="true">Ends up</span>${all.map(([value, say]) => {
            const { n, attrs } = stateOf('ends', value);
            return `<button type="button" ${attrs}>${value === 's' && isField ? 'Field Zone' : say}<small>${n.toLocaleString('en-US')}</small></button>`;
        }).join('')}`;
    }
    /** Where the cards end up, and the panel or, when it's closed, what's chosen in it. */
    function renderPanel() {
        const box = $('sm-panel'), toggle = $('sm-filter-toggle'), places = $('sm-places');
        if (!box) return;
        const inPlaces = places.contains(document.activeElement) && document.activeElement.dataset.value;
        places.innerHTML = placesHtml();
        places.hidden = !places.innerHTML;
        if (inPlaces) (places.querySelector(`[data-value="${inPlaces}"]:not(:disabled)`) || toggle).focus({ preventScroll: true });
        const { sift } = listNow(), chosen = Object.keys(LISTS).filter(key => key !== 'ends').flatMap(key => sift[key].map(value => [key, value])), n = chosen.length + (sift.alone ? 1 : 0);
        const focus = box.contains(document.activeElement) ? { ...document.activeElement.dataset } : null, down = box.querySelector('.is-long')?.scrollTop;
        box.className = panelOpen() ? 'sm-panel' : 'sm-choices';
        box.hidden = !panelOpen() && !n;
        box.innerHTML = panelOpen() ? panelHtml() : [...chosen, ...(sift.alone ? [['alone', 1]] : [])].map(([key, value]) => {
            const say = esc(key === 'alone' ? 'Works on its own' : key === 'through' ? `Through ${choiceSay(key, value)}` : choiceSay(key, value));
            return `<button type="button" class="sm-choice is-chosen" data-sift="${key}" data-value="${esc(value)}" aria-label="Without the filter ${say}">${say}<i aria-hidden="true"></i></button>`;
        }).join('');
        toggle.setAttribute('aria-expanded', panelOpen());
        toggle.lastElementChild.textContent = n || '';
        toggle.classList.toggle('is-on', n > 0);
        if (down && box.querySelector('.is-long')) box.querySelector('.is-long').scrollTop = down;
        if (!focus) return;
        const same = [...box.querySelectorAll('button:not(:disabled), input')].find(b => Object.keys({ ...focus, ...b.dataset }).every(key => b.dataset[key] === focus[key]));
        (same || toggle).focus({ preventScroll: true });
    }

    /** A choice in the panel: how many cards it would leave, and its button's attributes. */
    function stateOf(key, value) {
        const { sift, tally } = listNow(), on = sift[key].includes(value), n = tally[key].get(value) || 0;
        return { n, on, attrs: `data-sift="${key}" data-value="${esc(value)}" aria-pressed="${on}"${n || on ? '' : ' disabled'}` };
    }
    /** In a list of them; full: its whole name, when a heading says the rest. */
    function choice(key, value, say = value, full = say) {
        const { n, attrs } = stateOf(key, value);
        return `<button type="button" class="sm-tag" ${attrs}${full === say ? '' : ` aria-label="${esc(full)}, ${count(n, 'card')}"`}><span>${esc(say)}</span><small>${n.toLocaleString('en-US')}</small></button>`;
    }
    const moreChoice = (key, n) => `<button type="button" class="sm-tags-more" data-sift-more="${key}">Show ${n.toLocaleString('en-US')} more</button>`;

    /** The archetypes in the list: what fits the typed words, all of them A-Z, or the chosen ones and those with the most cards. */
    function archetypesHtml() {
        const { sift, tally, sought, every } = listNow(), chosen = sift.archetypes, all = [...routes.archetypes.keys()].filter(slug => tally.archetypes.get(slug) || chosen.includes(slug));
        const html = slugs => slugs.map(slug => choice('archetypes', slug, routes.archetypes.get(slug))).join('');
        const most = list => list.sort((a, b) => (tally.archetypes.get(b) || 0) - (tally.archetypes.get(a) || 0)); // A-Z when they have as many
        if (plain(sought)) {
            // Also by the other names that the map knows: "Evilswarm" for Lswarm
            const known = new Map(starNames.map(({ star, keys }) => [map.stars[star].name, keys])), keysOf = name => known.get(name) || [plain(name)];
            const found = bestNames(most(all).map(slug => ({ slug, keys: keysOf(routes.archetypes.get(slug)) })), ranker(sought), FOUND_MOST);
            return html(found.filter(({ fit }) => fit < 4 || found[0].fit === 4).map(({ item }) => item.slug)) || '<p>None of these cards are in an archetype with that name.</p>';
        }
        if (every.has('archetypes')) return `<div class="sm-tags is-long">${html(all)}</div>`;
        const rest = most(all.filter(slug => !chosen.includes(slug))), folded = rest.length > CHOICES_FIRST + 1 ? rest.length - CHOICES_FIRST : 0;
        return html([...chosen, ...(folded ? rest.slice(0, CHOICES_FIRST) : rest)]) + (folded ? moreChoice('archetypes', folded) : '');
    }

    function panelHtml() {
        const { sift, tally, choices, reach, every, sought, total } = listNow(), sort = sift.kinds[0] || '', needy = reach.length - choices.alone;
        /** A small button that only has a sign on it; its name and number are in the tip. */
        const sign = (key, value, say, inside, style = '') => {
            const { n, attrs } = stateOf(key, value);
            return `<button type="button" ${attrs} title="${say}: ${count(n, 'card')}" aria-label="${say}, ${count(n, 'card')}"${style}>${inside}</button>`;
        };
        const part = (label, name, inside) => `<div role="group" aria-label="${label}"><span class="sm-panel-label" aria-hidden="true">${label}</span><div class="${name}">${inside}</div></div>`;
        /** A row that opens: what's chosen there, and inside it the choices. */
        const rowOf = (key, label, inside) => {
            const open = panel.row === key;
            if (choices[key].size < 2 && !sift[key].length) return '';
            return `<div class="sm-panel-row${sift[key].length ? ' is-set' : ''}"><button type="button" data-row="${key}" aria-expanded="${open}"><b>${label}</b><span>${esc(sift[key].map(value => choiceSay(key, value)).join(', ')) || 'Any'}</span>${CHEVRON}</button>
                ${open ? inside() : ''}</div>`;
        };
        /** With the choices that would leave something. */
        const row = (key, label, all, more = '') => rowOf(key, label, () => {
            const list = all.filter(([value]) => tally[key].get(value) || sift[key].includes(value));
            return `<div class="sm-tags${key === 'through' ? ' is-wide' : ''}" role="group" aria-label="${label}">${list.map(([value, say]) => choice(key, value, say)).join('') || '<p>Nothing to choose from here.</p>'}${more}</div>`;
        });
        const archetypes = () => `${choices.archetypes.size <= FIND_FROM ? '' : `<label class="sm-filter-find">${FIND_ICON}<span class="cb-visually-hidden">Find an archetype</span>
                <input id="sm-archetype-words" type="search" data-find="archetypes" value="${esc(sought)}" placeholder="Find an archetype" autocomplete="off" spellcheck="false" enterkeyhint="done"></label>`}
                <div class="sm-tags" id="sm-archetypes" role="group" aria-label="Archetype">${archetypesHtml()}</div>`;
        /** What the cards do, in groups: the first ones, those with something chosen, and the others when they're asked for. */
        const roles = () => {
            const groups = routes.roles.map(([group, list]) => [group, list.filter(([slug]) => tally.roles.get(slug) || sift.roles.includes(slug))]).filter(([, list]) => list.length);
            const shown = groups.filter(([, list], i) => i < GROUPS_FIRST || every.has('roles') || list.some(([slug]) => sift.roles.includes(slug)));
            const folded = groups.filter(group => !shown.includes(group)).reduce((sum, [, list]) => sum + list.length, 0);
            return `<div class="sm-tag-groups">${shown.map(([group, list]) => `<div class="sm-tags" role="group" aria-label="${group}"><h4 aria-hidden="true">${group}</h4>${list.map(([slug, name, short]) => choice('roles', slug, short, name)).join('')}</div>`).join('') || '<p>Nothing to choose from here.</p>'}
                ${folded ? moreChoice('roles', folded) : ''}</div>`;
        };
        const kinds = [['', 'All'], ...SORTS.filter(([value]) => choices.kinds.has(value))];
        const props = PROPS.filter(value => tally.props.get(value) || sift.props.includes(value));
        const through = [...tally.through].filter(([id]) => !sift.through.includes(id)).sort((a, b) => b[1] - a[1] || routes.byId.get(a[0]) - routes.byId.get(b[0])).map(([id]) => id);
        const folded = every.has('through') || through.length <= CHOICES_FIRST + 1 ? 0 : through.length - CHOICES_FIRST;
        const names = list => list.map(value => [value, value]);
        return `${kinds.length < 3 ? '' : `<div class="sm-segments" role="group" aria-label="Kind of card">${kinds.map(([value, say]) => `<button type="button" data-kind-of="${value}" aria-pressed="${sort === value}"${!value || tally.kinds.get(value) || sort === value ? '' : ' disabled'}>${say}</button>`).join('')}</div>`}
            ${sort === 'spells' || sort === 'traps' ? part(sort === 'spells' ? 'Kind of Spell' : 'Kind of Trap', 'sm-tags', props.map(value => choice('props', value)).join('')) : !choices.kinds.has('monsters') && !choices.kinds.has('extra') ? '' : `
            ${part('Attribute', 'sm-attrs', ATTRIBUTES.map(name => sign('attrs', name, name, lineIcon(window.AttributeIcons[name][1]), ` style="--ink: ${window.AttributeIcons[name][0]}"`)).join(''))}
            ${part(levelWord(), 'sm-levels', Array.from({ length: 12 }, (_, i) => sign('levels', i + 1, `${levelWord()} ${i + 1}`, i + 1)).join(''))}`}
            <div class="sm-panel-rows">
            ${rowOf('archetypes', 'Archetype', archetypes)}
            ${rowOf('roles', 'What it does', roles)}
            ${sort === 'spells' || sort === 'traps' ? '' : row('types', 'Type', names([...choices.types.keys()].sort())) + row('traits', 'Monster kind', names(TRAITS))}
            ${row('through', 'Goes through', [...sift.through, ...(folded ? through.slice(0, CHOICES_FIRST) : through)].map(id => [id, nameAt(routes.byId.get(id))]), folded ? moreChoice('through', folded) : '')}
            ${sift.alone || (choices.alone && needy > reach.length * FEW_NEED) ? `<div class="sm-panel-row"><button type="button" role="switch" data-sift="alone" data-value="1" aria-checked="${sift.alone}"><b>Works on its own</b><span>${tally.alone.toLocaleString('en-US')}</span><i aria-hidden="true"></i></button></div>` : ''}
            </div>
            <button type="button" class="sm-panel-done" data-panel>Show ${count(total, 'card')}</button>`;
    }

    function foundHtml() {
        const { levels, reach, unfolded } = route, late = laterGroups(), n = laterCount(late);
        if (!levels.length) return `<p>None of the ${count(reach.length, 'card')} fit.</p>${laterHtml(late)}`;
        return (n ? `<button type="button" class="sm-up sm-not-yet-go" data-later-go>${n.toLocaleString('en-US')} more, but not on your first turn</button>` : '') + levels.map(({ steps, list }) => {
            const shown = unfolded.has(steps) || list.length <= ROWS_FIRST + 1 ? list : list.slice(0, ROWS_FIRST);
            return `<div class="sm-way"><h3>${stepsSay(steps)}</h3><span>${count(list.length, 'card')}</span></div>${steps === CLIMB ? '<p class="sm-note">With one card in hand, over Extra Deck monsters. Played with a test deck.</p>' : ''}
            <ul class="sm-others">${shown.map(({ card, way }) => {
                const between = way.cards.slice(1, -1).map(i => esc(nameAt(i))).join(', then ');
                return `
                <li><button type="button" data-far="${codeOf(card)}">${thumbHtml(codeOf(card))}<span><b>${esc(nameAt(card))}</b>${upper(way.end)}${between ? `, through ${between}` : ''}${needOf(way) ? `, ${needSay(way)}` : ''}</span></button></li>`;
            }).join('')}</ul>
            ${shown.length < list.length ? `<button type="button" class="sm-up sm-all" data-unfold="${steps}">Show all ${list.length.toLocaleString('en-US')}</button>` : ''}`;
        }).join('') + laterHtml(late);
    }
    /** The list again, after a filter changed: the filters themselves stay, with what's typed and where they're scrolled to. */
    function renderFound() {
        $('sm-total').textContent = totalSay();
        side.querySelector('[data-sift-clear]').hidden = isOpen(listNow().sift);
        $('sm-found').innerHTML = route ? foundHtml() : inside.foundHtml();
        renderPanel();
        findThumbs();
        settle(); // on a small map the cards have rows
    }
    function siftBy(change) {
        const list = listNow();
        Object.assign(list.sift, change);
        list.unfolded = new Set();
        if (route && route.a >= 0 && route.b >= 0) { // between two cards it's about the ways; the one that's shown stays when it can
            const { value } = document.activeElement.dataset, at = listAt();
            route.chosen = route.ways[route.way];
            layRoute();
            scrollList(at); // what was clicked doesn't move away
            if (value) side.querySelector(`.sm-places [data-value="${value}"]`)?.focus({ preventScroll: true });
            return;
        }
        if (route) layRoute(true);
        else {
            inside.sieve();
            remember();
            renderFound();
            renderGates(); // the names at the sides are those of the cards that are left
        }
        keepSift();
    }
    let typing = 0;
    side.addEventListener('input', ({ target }) => {
        if (target.id === 'sm-archetype-words') {
            listNow().sought = target.value;
            $('sm-archetypes').innerHTML = archetypesHtml();
        }
        if (target.id !== 'sm-filter-words') return;
        const mine = listNow();
        clearTimeout(typing);
        typing = setTimeout(() => { if (listNow() === mine && target.isConnected) siftBy({ find: target.value.trim() }); }, TYPING_MS);
    });
    // On a phone the map makes room for the keyboard; it's back a moment after the field is left, when what was tapped
    // has had its click
    let leaving = 0;
    side.addEventListener('focusin', ({ target }) => {
        if (target.id !== 'sm-filter-words') return;
        clearTimeout(leaving);
        makeRoom(target);
    });
    side.addEventListener('focusout', ({ target }) => {
        if (target.id === 'sm-filter-words') leaving = setTimeout(() => { if (!choosing && !(panel.open && $('sm-panel'))) makeRoom(); }, 350);
    });
    side.addEventListener('keydown', e => {
        const ofArchetypes = e.target.id === 'sm-archetype-words';
        if ((!ofArchetypes && e.target.id !== 'sm-filter-words') || e.isComposing) return;
        if (e.key === 'Enter') {
            const first = ofArchetypes && plain(e.target.value) && $('sm-archetypes').querySelector('[aria-pressed="false"]');
            if (first) siftClick(first); // Enter chooses the best one
            if (stacked.matches) document.activeElement.blur(); // the keyboard goes
        }
        if (e.key !== 'Escape' || !e.target.value) return;
        e.preventDefault();
        e.stopPropagation(); // the first press empties the field, the next one leaves
        e.target.value = '';
        if (ofArchetypes) e.target.dispatchEvent(new Event('input', { bubbles: true }));
        else siftBy({ find: '' });
    });
    function togglePanel() {
        panel.open = !panelOpen();
        renderPanel();
        if (stacked.matches) {
            makeRoom(panel.open ? $('sm-filter-toggle') : undefined);
            if (!panel.open) underMap($('sm-total'));
        } else try { localStorage.setItem('sm-filters', panel.open ? 'open' : 'shut'); } catch (_) { /* until the page is left */ }
        $('sm-filter-toggle').focus({ preventScroll: true });
    }
    /** The buttons of the filters and the list. */
    function siftClick(button) {
        const { sift: key, value, kindOf, row, panel: ofPanel, siftMore, siftClear, unfold, laterGo } = button.dataset, list = listNow();
        if (ofPanel !== undefined) togglePanel();
        else if (row !== undefined) {
            panel.row = panel.row === row ? '' : row;
            list.sought = '';
            renderPanel();
        } else if (kindOf !== undefined) {
            const none = keys => Object.fromEntries(keys.map(other => [other, []])), monsters = !['spells', 'traps'].includes(kindOf);
            siftBy({ kinds: kindOf ? [kindOf] : [], ...none(['props']), ...(monsters ? {} : none(OF_MONSTERS)) }); // choices that don't go with it
        } else if (key === 'alone') siftBy({ alone: !list.sift.alone });
        else if (key !== undefined) {
            const choice = key === 'through' || key === 'levels' ? Number(value) : value, on = list.sift[key];
            siftBy({ [key]: on.includes(choice) ? on.filter(x => x !== choice) : [...on, choice] });
        } else if (siftMore !== undefined) {
            const n = siftMore === 'archetypes' ? 0 : button.parentElement.querySelectorAll('.sm-tag').length; // the archetypes start over, A-Z
            list.every.add(siftMore);
            renderPanel();
            $('sm-panel').querySelectorAll(`[data-sift="${siftMore}"]`)[n].focus({ preventScroll: true });
        } else if (siftClear !== undefined) {
            $('sm-filter-words').value = list.sought = '';
            siftBy(readSift(''));
            $('sm-total').focus({ preventScroll: true });
        } else if (unfold !== undefined) {
            const lists = () => [...$('sm-found').querySelectorAll('.sm-others')], n = button.previousElementSibling.children.length, at = lists().indexOf(button.previousElementSibling);
            list.unfolded.add(Number(unfold) || unfold);
            $('sm-found').innerHTML = !route ? inside.foundHtml() : list.reach.length ? foundHtml() : laterHtml(laterGroups());
            findThumbs();
            lists()[at].children[n].firstElementChild.focus({ preventScroll: true });
        } else if (laterGo !== undefined) {
            const late = $('sm-found').querySelector('[data-later]');
            late.open = true;
            if (stacked.matches) underMap(late);
            else late.scrollIntoView({ block: 'start' });
            late.firstElementChild.focus({ preventScroll: true });
        } else return false;
        return true;
    }

    /** The buttons that have to do with routes; also those on a card's own page. */
    function routeClick(button) {
        const { routeOpen, routeTo, routeFrom, routeAgain, routeBack, clear, take, far, example } = button.dataset;
        if (listNow() && siftClick(button)) return true;
        if (routeOpen !== undefined) goToRoute(0, 0, { example: true });
        else if (routeBack !== undefined) history.back();
        else if (routeTo !== undefined) goToRoute(0, Number(routeTo));
        else if (routeFrom !== undefined) goToRoute(Number(routeFrom), 0);
        else if (routeAgain !== undefined) showRoute(route.from, route.to, { example: route.example, chosen: route.chosen, sift: siftText(route.sift) });
        else if (clear !== undefined) goToRoute(clear === 'from' ? 0 : route.from, clear === 'to' ? 0 : route.to);
        else if (take !== undefined) showWay(Number(take));
        else if (far !== undefined) goToListed(Number(far));
        else if (example !== undefined) goToRoute(...routes.examples[example].map(codeOf));
        else return false;
        return true;
    }

    side.addEventListener('toggle', ({ target }) => {
        if (!route || !target.matches('[data-later]')) return;
        if (target.open) route.unfolded.delete(LATER_FOLD);
        else route.unfolded.add(LATER_FOLD);
        findThumbs();
    }, true);

    // The two fields: a list opens under them, first the cards there's a route with

    let choosing = null;        // { end, input, list, options: places in routes.cards or -1 for any card, at }
    function listEnd(input, typed) {
        const { end } = input.closest('[data-end]').dataset, other = end === 'from' ? route.b : route.a, mine = end === 'from' ? route.a : route.b;
        const near = other < 0 ? [] : routes.sieve(end === 'from' ? routes.to(other) : routes.from(other), readSift('')).levels;
        const steps = new Map(near.flatMap(l => l.list.map(({ card }) => [card, l.steps])));
        const late = new Set(other < 0 ? [] : routes.later(end === 'from' ? -1 : other, end === 'from' ? other : -1).map(x => x.card).filter(i => !steps.has(i)));
        const pool = (end === 'from' ? routes.starts : routes.ends).filter(i => i !== other), ordered = [...steps.keys(), ...late, ...pool.filter(i => !steps.has(i) && !late.has(i))];
        const found = typed ? bestNames(ordered.map(i => ({ i, keys: [plain(nameAt(i))] })), ranker(typed), ENDS_LISTED).map(f => f.item.i) : (steps.size || late.size ? [...steps.keys(), ...late] : pool).slice(0, ENDS_LISTED);
        const options = typed ? found : [-1, ...found], list = $(`sm-end-${end}-list`);
        choosing = { end, input, list, options, at: -1 };
        list.innerHTML = options.map((i, n) => `<div role="option" id="sm-end-${n}" aria-selected="false">${i < 0 ? `${anyThumb}<span>Any card</span>`
            : `<i class="is-card" style="--ink: ${FRAME_INK[routes.cards[i].kind]}"></i><span>${esc(nameAt(i))}</span>${other < 0 ? '' : `<small>${steps.has(i) ? (steps.get(i) === CLIMB ? 'a climb' : count(steps.get(i), 'step')) : late.has(i) ? 'later on' : 'no route'}</small>`}`}</div>`).join('')
            || `<p>No route ${end === 'from' ? 'starts with' : 'leads to'} a card with that name. Forbidden cards aren’t in here.</p>`;
        list.hidden = false;
        list.scrollTop = 0;
        input.setAttribute('aria-expanded', 'true');
        markEnd(typed && options.length ? 0 : options.indexOf(mine));
    }
    /** On a phone the names need the height, as the keyboard takes half of it: the map makes room until one is chosen. */
    function makeRoom(input) {
        const main = stage.parentElement;
        if (main.classList.contains('is-choosing') !== !!input) {
            // When the map grows back it pushes the list down; the browser would keep the list where it is, behind the map
            side.style.overflowAnchor = 'none';
            setTimeout(() => { side.style.overflowAnchor = ''; }, 200);
            main.classList.toggle('is-choosing', !!input);
        }
        if (input) underMap(input.closest('.sm-end') || $('sm-total'));
    }
    /** On a phone: scrolls the list to where this is at its top. */
    function underMap(from) {
        if (stacked.matches) window.scrollTo(0, from.getBoundingClientRect().top - side.getBoundingClientRect().top - 8);
    }
    function markEnd(n) {
        choosing.at = n;
        choosing.list.querySelectorAll('[role="option"]').forEach((row, i) => {
            row.setAttribute('aria-selected', String(i === n));
            if (i === n) row.scrollIntoView({ block: 'nearest' });
        });
        if (n < 0) choosing.input.removeAttribute('aria-activedescendant');
        else choosing.input.setAttribute('aria-activedescendant', `sm-end-${n}`);
    }
    function closeEnd() {
        if (!choosing) return;
        const { input, list, end } = choosing, i = end === 'from' ? route.a : route.b;
        choosing = null;
        makeRoom();
        list.hidden = true;
        input.value = i < 0 ? '' : nameAt(i);
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
    }
    function chooseEnd(n) {
        const { end, options } = choosing, passcode = codeOf(options[n]);
        choosing = null;
        makeRoom();
        goToRoute(end === 'from' ? passcode : route.from, end === 'to' ? passcode : route.to);
    }
    const isEnd = e => !!routes && !!route && e.target.matches('.sm-end input');
    side.addEventListener('focusin', e => {
        if (!isEnd(e)) return;
        listEnd(e.target, '');
        e.target.select();
        makeRoom(e.target);
    });
    side.addEventListener('click', e => { if (isEnd(e) && !choosing) listEnd(e.target, ''); }); // it was closed with Escape
    side.addEventListener('input', e => { if (isEnd(e)) listEnd(e.target, plain(e.target.value)); });
    side.addEventListener('focusout', e => { if (isEnd(e)) closeEnd(); });
    side.addEventListener('keydown', e => {
        if (!isEnd(e) || e.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) {
            e.preventDefault();
            if (!choosing) listEnd(e.target, '');
            else if (choosing.options.length) markEnd((choosing.at + step + choosing.options.length) % choosing.options.length);
        } else if (e.key === 'Enter' && choosing && choosing.at >= 0) {
            e.preventDefault();
            chooseEnd(choosing.at);
        } else if (e.key === 'Escape' && choosing) {
            e.stopPropagation(); // the route stays
            closeEnd();
        }
    });
    side.addEventListener('mousedown', e => { if (e.target.closest('.sm-end-list')) e.preventDefault(); }); // the field keeps the focus
    const endUnder = e => { const row = choosing && e.target.closest('.sm-end-list [role="option"]'); return row ? Number(row.id.slice(7)) : -1; };
    side.addEventListener('pointermove', e => { if (endUnder(e) >= 0 && mouseMoved(e) && endUnder(e) !== choosing.at) markEnd(endUnder(e)); });
    side.addEventListener('click', e => { if (endUnder(e) >= 0) chooseEnd(endUnder(e)); });

    // ---------- The trail of visited archetypes, at the top of the map ----------

    function renderTrail() {
        const off = open < 0 || !!route; // not in one of them
        const before = off ? trail : trail.slice(0, -1);
        trailBox.hidden = !before.length || !!seek; // then the button has the archetype's name
        stage.classList.toggle('has-trail', !trailBox.hidden);
        trailList.innerHTML = `${off ? '<li class="sm-trail-say">Back to</li>' : ''}${before.map(i => `
            <li><button type="button" data-star="${i}">${esc(map.stars[i].name)}</button></li>`).join('')}
            ${off ? '' : `<li aria-current="page">${esc(map.stars[open].name)}</li>`}`;
        fitTrail();
    }

    /** A trail that's too long for its place shows its end, and scrolls. */
    function fitTrail() {
        trailBox.classList.remove('is-long');
        trailBox.classList.toggle('is-long', trailList.scrollWidth > trailList.clientWidth + 1);
        trailList.scrollLeft = trailList.scrollWidth;
    }

    trailBox.addEventListener('click', e => {
        const button = e.target.closest('[data-star]');
        if (button) goToStar(Number(button.dataset.star));
    });
    // On the big map, pointing at one lights it up
    trailBox.addEventListener('pointermove', e => {
        if (!mouseMoved(e) || open >= 0) return;
        const button = e.target.closest('[data-star]');
        hoverStar = button ? Number(button.dataset.star) : -1;
    });
    trailBox.addEventListener('pointerleave', () => { hoverStar = -1; });
    trailBox.addEventListener('wheel', e => {
        e.preventDefault();
        if (trailBox.classList.contains('is-long')) trailList.scrollLeft += e.deltaX || e.deltaY;
        else zoom(wheelZoom(e));
    }, { passive: false });
    if (document.fonts) document.fonts.addEventListener('loadingdone', fitTrail);

    // ---------- The list beside the map ----------

    const cardButton = i => {
        const n = world.nodes[i];
        return `<button type="button" data-card="${i}"${n.part === OWN ? '' : ' class="is-out"'}>${esc(n.card.name)}</button>`;
    };
    const cardButtons = list => `<div class="sm-names">${list.map(cardButton).join('')}</div>`;
    const ROUTE_ICON = '<svg class="cb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="5.5" cy="18.5" r="2.5"></circle><circle cx="18.5" cy="5.5" r="2.5"></circle><path d="M8 18.5h6a3.25 3.25 0 0 0 0-6.5h-4a3.25 3.25 0 0 1 0-6.5h6"></path></svg>';
    const starButton = i => `<button type="button" class="sm-pill" data-star="${i}">${esc(map.stars[i].name)}</button>`;
    const title = (tag, text) => `<${tag} class="sm-title" id="sm-title" tabindex="-1">${esc(text)}</${tag}>`;

    /** The list. Says whether the names at the sides were drawn along with it: they needn't be again. */
    function renderSide() {
        const hadFocus = side.contains(document.activeElement) || (!world && [gateBox, trailBox].some(box => box.contains(document.activeElement)));
        $('sm-back').hidden = open < 0;
        $('sm-back').innerHTML = seek ? `<b>${esc(map.stars[open].name)}</b>` : 'All<span> archetypes</span>';
        $('sm-back').setAttribute('aria-label', seek ? `Back to ${map.stars[open].name}` : 'All archetypes');
        side.innerHTML = open < 0 ? bigHtml() : route ? routeHtml() : !world ? `${title('h1', map.stars[open].name)}<p role="status">Loading its cards…</p>` : seek ? seekHtml() : nearOpen >= 0 ? linkHtml() : picked >= 0 ? cardHtml() : inside.sel() ? inside.oneHtml() : starHtml();
        document.title = `${open < 0 ? 'Search Map: Which Yu-Gi-Oh! Cards Find Each Other' : `${route ? routeTitle() : seek ? `What finds ${map.stars[open].name}` : picked < 0 || !world ? map.stars[open].name : world.nodes[picked].card.name} | Search map`} | Archetype Nexus`;
        if (chain) chain.told = -1;
        if (!seek) seekBox.hidden = true;
        if (listNow() && listNow().tally) renderPanel();
        else if (!route && stage.parentElement.classList.contains('is-choosing')) makeRoom(); // a list with its filters open is gone
        findThumbs();
        if ($('sm-seekers') && !summary()) fillSummary();
        if ($('sm-text')) fillText(inside.card() || world.nodes[picked].card);
        scrollList(open >= 0 && inside.scroll());
        settle();
        if (hadFocus) $('sm-title').focus({ preventScroll: true });
        if (!inside.stale()) return false;
        renderGates(); // other names stand at the sides with this
        return true;
    }

    /** Where the list is, and back to there; without a place to its top. */
    const listAt = () => ({ side: side.scrollTop, page: window.scrollY });
    function scrollList(to) {
        const { side: y, page } = to || { side: 0, page: 0 };
        side.scrollTop = y;
        if (stacked.matches && window.scrollY !== page) window.scrollTo(0, page);
    }

    /** Archetypes to begin with; at an earlier moment those that were there, and then the best linked ones. */
    function startWith() {
        const known = START.filter(name => map.byName.has(name)).map(name => map.byName.get(name));
        return !past() ? known : [...new Set([...known, ...labelOrder])].filter(i => map.stars[i].born <= time.goal).slice(0, 8);
    }

    /** The button for a route is in the top bar; this one is for phones, which have no room for it there. */
    const headHtml = () => `<div class="sm-head">${title('h1', 'Search map')}
                <button type="button" class="cb-btn sm-route-open" data-route-open>${ROUTE_ICON}Find a route</button></div>`;
    /** What the colours of the stars mean. */
    const inksHtml = () => `<div class="sm-inks">${[...new Set(map.stars.map(s => s.attribute))].filter(a => a !== 'DIVINE').sort().map(a => `<span><i style="--ink: ${ATTRIBUTE_INK[a]}"></i>${a}</span>`).join('')}</div>`;

    /** What the big map is, and where to begin. */
    const introHtml = () => `<p>Every star is an archetype. A line means a card of one can get you a card of the other. Open a star to see its cards, or search for an archetype or card at the top.</p>
            <p class="sm-note sm-touch">Drag to move the map, pinch or double-tap to zoom. Tap a star to see its name and links, then open it.</p>
            <h3>Start with</h3>
            <div class="sm-row">${startWith().map(starButton).join('')}</div>`;

    /** The list of the big map: with the steps, or its own while those aren't there and at an earlier moment. */
    const bigHtml = () => (paths.ready() ? paths.html() : mapHtml());
    function mapHtml() {
        const linked = map.stars.map((s, i) => ({ i, n: s.then.near.length })).sort((a, b) => b.n - a.n).slice(0, 6);
        const format = formatNow();
        return `${past() ? title('h1', `${format ? format.name : 'Search map'}, ${monthName(time.goal)}`) : headHtml()}
            ${format ? `<p>${format.say}</p>` : ''}
            ${past() ? `<p>The map with the cards released in the TCG by ${monthName(time.goal)}: <b>${count(aliveStars(), 'archetype')}</b> and <b>${count(aliveArcs(), 'link')}</b> between them. It reads today’s card texts and leaves banlists out, so it can differ a little from how the cards worked then.</p>` : ''}
            ${introHtml()}
            <h3>Linked to the most archetypes${past() ? ` by ${monthName(time.goal)}` : ''}</h3>
            <ul class="sm-rank">${linked.filter(l => l.n).map(({ i, n }) => `<li><button type="button" data-star="${i}" style="--w: ${Math.round(n / linked[0].n * 100)}%">${esc(map.stars[i].name)}<span>${n}</span></button></li>`).join('')}</ul>
            <h3>Reading the map</h3>
            <p>Bigger stars have more cards that find each other. The colour is the archetype’s main Attribute.</p>
            ${inksHtml()}
            <p class="sm-note">${count(map.stars.length, 'archetype')} and ${count(map.arcs.length, 'link')} between them, read from the card texts and refreshed every Sunday.</p>`;
    }

    /** The cards that find others, the one that finds the most itself first. */
    function finders() {
        return world.core.filter(n => n.out.length && !n.card.forbidden).map(n => {
            const steps = [...reach(n.id).step.values()];
            return { n, first: steps.filter(s => s === 1).length, all: steps.length - 1 };
        }).filter(f => f.first).sort((a, b) => b.first - a.first || b.n.card.tops - a.n.card.tops);
    }

    function kindsHtml() {
        const counts = KINDS.map((_, k) => world.links.filter(l => l.kind === k && !l.aside).length);
        return `<div class="sm-kinds" role="group" aria-label="Kinds of links to show">${KINDS.map((k, i) => (counts[i] ? `
            <button type="button" class="sm-kind" data-kind="${i}" aria-pressed="${shown[i]}" style="--ink: ${k.ink}"><i></i>${k.name}<span>${counts[i]}</span></button>` : '')).join('')}</div>`;
    }

    function starHtml() {
        const star = { ...map.stars[open], ...map.stars[open].then };
        const best = finders();
        const linked = world.core.length;
        const ids = part => world.nodes.filter(n => n.part === part).map(n => n.id);
        const to = ids(FOUND);
        const chains = best.slice(0, 7).map(({ n, first, all }) => `
            <li><button type="button" data-play="${n.id}" style="--w: ${Math.round(first / best[0].first * 100)}%">${esc(n.card.name)}<span>${all > first ? `${first}, then ${all - first} more` : count(first, 'card')}</span></button></li>`).join('');
        const format = formatNow();
        return `${title('h1', star.name)}
            ${past() ? `<div class="sm-era"><p><b>${format ? `${format.name}, ` : ''}${monthName(time.goal)}</b>Only cards released by then, with today’s texts and without banlists.</p><button type="button" data-now>Show all cards up to now</button></div>` : ''}
            ${star.linked ? `<p>${star.linked === star.cards ? `All <b>${star.cards}</b> cards` : `<b>${star.linked}</b> of its ${count(star.cards, 'card')}`} find or are found by each other.${best.length ? ` <b>${esc(best[0].n.card.name)}</b> finds the most.` : ''}</p>` : '<p>None of its cards find another card of the archetype in the Deck.</p>'}
            ${inside.nowHtml()}
            ${stacked.matches && !inside.shows() ? wholeHtml() : ''}
            <div class="sm-go"><a href="${encodeURIComponent(star.page)}">Deck guide</a><a href="Card-Browser.html?archetype=${encodeURIComponent(star.name)}">Card browser</a></div>
            ${inside.on() ? `${inside.listHtml()}<h3>Inside ${esc(star.name)}</h3>` : ''}
            ${world.links.length ? kindsHtml() : ''}
            ${stacked.matches && !inside.on() ? nearHtml(0) + nearHtml(1) : ''}
            ${chains ? `<h3>Play a chain from</h3><ul class="sm-rank">${chains}</ul>` : ''}
            ${stacked.matches || inside.on() ? '' : nearHtml(0) + nearHtml(1)}
            <div id="sm-seekers">${summaryHtml()}</div>
            ${to.length ? `<h3>Cards from elsewhere they find</h3>${cardButtons(to)}` : ''}
            ${linked && !best.length ? '<p class="sm-note">Turn a kind of link back on to see chains.</p>' : ''}`;
    }

    /** On a small map: whether it shows the best linked cards or all of them. */
    function wholeHtml() {
        const best = bestCards().length, all = world.cast.length;
        return best >= all ? '' : `<div class="sm-whole" role="group" aria-label="Cards on the map">
            <button type="button" data-whole="" aria-pressed="${!whole}">${world.core.length > best ? `Best ${best} cards` : world.core.length === best ? `${best} linked cards` : `Its ${count(best, 'card')}`}</button><button type="button" data-whole="1" aria-pressed="${whole}">All ${all} cards</button></div>`;
    }

    /** How this archetype and another one are linked. */
    function linkHtml() {
        const near = world.near[nearOpen], here = map.stars[open].name, there = map.stars[near.star].name;
        const [finds, isFound] = near.outward ? [here, there] : [there, here];
        const other = world.near.find(n => n.star === near.star && n.outward !== near.outward);
        return `<button type="button" class="sm-up" data-up>Back to ${esc(here)}${past() ? `, ${monthName(time.goal)}` : ''}</button>
            ${title('h1', `${finds} finds ${isFound}`)}
            <p>${nearSay(near, true)}${near.loose ? '' : '.'}${looseSay(near)}</p>
            ${near.loose ? `<p class="sm-note">A loose link: this search isn’t just for ${esc(isFound)} cards${other && !other.loose ? '. Only the other way round is a line on the big map' : ', so there’s no line between the two on the big map'}.</p>` : ''}
            <button type="button" class="sm-play" data-star="${near.star}">Open ${esc(there)}</button>
            ${near.from.length ? `<h3>${esc(finds)} cards that find</h3>${cardButtons(near.from)}` : ''}
            ${near.to.length ? `<h3>${esc(isFound)} cards they find</h3>${cardButtons(near.to)}` : ''}
            ${other ? `<h3>The other way round</h3><div class="sm-row"><button type="button" class="sm-pill" data-link="${other.id}">${esc(isFound)} finds ${esc(finds)}</button></div>` : ''}`;
    }

    /** The linked archetypes in one direction: the strongest links, the rest behind a button, and then the loose links. */
    function nearHtml(outward) {
        const all = world.near.filter(n => n.outward === !!outward), list = all.filter(n => !n.loose), loose = all.filter(n => n.loose);
        const first = list.length > NEAR_LISTED + 1 ? NEAR_LISTED : list.length;
        const rows = (nears, most) => `<ul class="sm-near" data-side="${outward}">${nears.map((near, n) => `
            <li${n < most ? '' : ' hidden'}><button type="button" data-star="${near.star}" data-near="${near.id}">${nearDot(near)}${esc(map.stars[near.star].name)}<span>${nearSay(near)}${looseSay(near)}</span></button></li>`).join('')}</ul>`;
        return `${list.length ? `<h3>${NEAR_TITLES[outward]}</h3>${rows(list, first)}` : ''}
            ${first < list.length ? `<button type="button" class="sm-up sm-all" data-more="${outward}">Show all ${list.length}</button>` : ''}
            ${loose.length ? `<h3>${LOOSE_TITLES[outward]}</h3>${rows(loose, loose.length)}` : ''}`;
    }
    function showAllNear(button) {
        if (!button) return;
        const rows = [...button.previousElementSibling.querySelectorAll('[hidden]')];
        rows.forEach(li => { li.hidden = false; });
        button.remove();
        rows[0].firstElementChild.focus();
    }

    /** One of a card's lists, under a heading that opens and closes it. */
    const foldHtml = (heading, n, html) => `
            <details class="sm-fold"${n > MANY ? '' : ' open'}><summary><h3>${heading}</h3><span>${count(n, 'card')}</span></summary>${html}</details>`;

    /** Why a search finds a card with another name: "Blaze Cannon is always treated as a ..." */
    function noteHtml({ from, say }) {
        const note = world.notes.get(`${from} ${say}`);
        return note ? `<p class="sm-note">${esc(note)}</p>` : '';
    }

    function cardHtml() {
        const n = world.nodes[picked], { card } = n;
        const reached = card.forbidden ? 0 : reach(picked).step.size - 1;
        const searches = new Map();
        n.out.filter(l => shown[l.kind]).forEach(l => {
            const key = `${l.kind}|${l.say}`;
            if (!searches.has(key)) searches.set(key, []);
            searches.get(key).push(l);
        });
        const by = [...new Set(n.into.filter(l => shown[l.kind]).map(l => l.from))];
        const home = card.home && map.byName.get(card.home);
        const at = walk.indexOf(picked);
        const arrow = (way, name) => `<button type="button" data-step="${way}" aria-label="${name}"></button>`;
        return `<div class="sm-steps"><button type="button" class="sm-up" data-up>Back to ${esc(map.stars[open].name)}${past() ? `, ${monthName(time.goal)}` : ''}</button>
            ${at < 0 || walk.length < 2 ? '' : `<span class="sm-walk">${arrow(-1, 'Previous card')}<span>${at + 1} of ${walk.length}</span>${arrow(1, 'Next card')}</span>`}</div>
            <div class="sm-card">
                <img src="${smallImage(card.id)}" data-full="${fullImage(card.id)}" alt="" width="92" height="134">
                <div>${title('h1', card.name)}
                    <p>${esc(card.line)}${card.home ? `, ${esc(card.home)}` : ''}</p>
                    ${card.forbidden ? '<p>Forbidden in the TCG</p>' : ''}
                </div>
            </div>
            ${reached ? `<button type="button" class="sm-play" data-play="${picked}">${chain ? 'Play it again' : `Play the chain: ${count(reached, 'card')}`}</button>` : ''}
            ${card.route && !past() ? `<div class="sm-routes">${card.route & 5 ? `<button type="button" data-route-to="${card.id}">How to get to it</button>` : ''}${card.route & 10 ? `<button type="button" data-route-from="${card.id}">What it gets you to</button>` : ''}</div>` : ''}
            <div id="sm-steps"></div>
            ${inside.on() && !chain ? inside.ownHtml(picked) : ''}
            ${chain ? '' : `
            <div class="sm-text is-loading" id="sm-text"><p>Loading the card text…</p></div>
            ${searches.size ? foldHtml('What it finds here', new Set([...searches.values()].flat().map(l => l.to)).size, [...searches.values()].map(ls => `
                <div class="sm-say" style="--ink: ${KINDS[ls[0].kind].ink}">${esc(world.says[ls[0].say])}.${cardButtons([...new Set(ls.map(l => l.to))])}${noteHtml(ls[0])}</div>`).join('')) : '<p>It doesn’t find any of these cards itself.</p>'}
            ${by.length ? foldHtml('What finds it', by.length, cardButtons(by)) : ''}`}
            <a href="All-Cards.html?card=${card.id}">Banlist status and who plays it</a>
            ${home !== undefined && home !== '' && home !== open ? `<h3>Its own archetype</h3><div class="sm-row">${starButton(home)}</div>` : ''}`;
    }

    const textFiles = new Map(); // per number the file with card texts, once it's asked for
    /** Puts a card's text in the panel. If another card is picked in the meantime, this one's place is gone and nothing shows. */
    function fillText({ id, kind }) {
        const box = $('sm-text'), file = id % TEXT_FILES;
        const say = html => {
            box.innerHTML = html;
            box.classList.remove('is-loading');
        };
        if (!textFiles.has(file)) textFiles.set(file, getJson(`../all-cards/text-${file}.json`));
        textFiles.get(file).then(texts => say(window.CardText.html(texts[id] || '', kind) || '<p>This card has no text.</p>'), () => {
            textFiles.delete(file); // asked again next time
            say('<p>The card text could not be loaded.</p>');
        });
    }

    function renderSteps(step) {
        const box = $('sm-steps');
        if (!box) return;
        const rows = [];
        for (let s = 1; s <= step; s++) rows.push([...chain.step].filter(([, at]) => at === s).map(([i]) => i));
        box.innerHTML = rows.map((list, i) => `<div class="sm-step"><b>${i + 1}</b>${cardButtons(list)}</div>`).join('')
            + (step < chain.steps ? '' : `
            <p>Everything ${esc(world.nodes[chain.from].card.name)} can lead to: <b>${count(chain.step.size - 1, 'card')}</b> in ${count(chain.steps, 'step')}.</p>
            <p class="sm-note">Costs, conditions and once-per-turn limits aren’t counted, so this is what’s possible, not one combo. Forbidden cards are left out.</p>`);
    }

    side.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (!button) return;
        const { star, card, kind, play: from, up, more, step, link, whole: all, now, browse: name, group, seeker, leave, visit } = button.dataset;
        if (routeClick(button)) return;
        if (name !== undefined) browse({ name, step: true });
        else if (group !== undefined) toggleGroup(Number(group));
        else if (seeker !== undefined) choose(Number(seeker));
        else if (leave !== undefined) leaveBrowse();
        else if (now !== undefined) toNow();
        else if (step !== undefined) {
            pick(walk[(walk.indexOf(picked) + Number(step) + walk.length) % walk.length], true);
            side.querySelector(`[data-step="${step}"]`).focus({ preventScroll: true });
        } else if (link !== undefined) showNear(Number(link));
        else if (all !== undefined) {
            whole = !!all;
            renderSide();
            side.querySelector(`[data-whole="${all}"]`).focus({ preventScroll: true });
        } else if (star !== undefined) goToStar(Number(star), visit && Number(visit));
        else if (more !== undefined) showAllNear(button);
        else if (from !== undefined) play(Number(from));
        else if (card !== undefined) pick(Number(card));
        else if (up !== undefined) unpick();
        else if (kind !== undefined) {
            shown[kind] = !shown[kind];
            renderSide();
            side.querySelector(`[data-kind="${kind}"]`).focus();
        }
    });
    // Pointing at a name lights it up on the map
    side.addEventListener('pointermove', e => {
        if (!mouseMoved(e)) return;
        const { star, near, seeker, card = seeker } = (e.target.closest('[data-star], [data-card], [data-seeker]') || { dataset: {} }).dataset;
        if (open < 0) hoverStar = star === undefined ? -1 : Number(star);
        else if (!chain) {
            hoverCard = card === undefined ? -1 : Number(card);
            hoverNear = near === undefined ? -1 : Number(near);
        }
    });
    side.addEventListener('pointerleave', () => { hoverCard = hoverStar = hoverNear = -1; });
    side.addEventListener('error', ({ target }) => { // the card's small image isn't there yet
        const { full } = target.dataset;
        if (!full) return;
        delete target.dataset.full;
        target.src = full;
    }, true);

    // ---------- The search in the top bar ----------

    const findBox = $('sm-find'), hitBox = $('sm-hits'), hitList = $('sm-list'), hitSay = $('sm-hits-say');
    const HITS = { here: 4, stars: 4, cards: 8 };
    let names = null;           // the cards of find.json, once someone searches
    let namesAsked = false, namesFailed = false;
    let hits = [], hitAt = -1;  // what's listed: { star, card, node } or { all: address }, and the one marked
    let aimedAt = -1, aiming = 0; // the row whose star was brought to the middle, and the wait before that

    function loadNames() {
        if (namesAsked) return;
        namesAsked = true;
        namesFailed = false;
        getJson('find.json').then(rows => {
            names = rows.map(([id, name, kind, star]) => ({ id, name, kind, star, plain: plain(name) }));
        }).catch(() => { namesAsked = false; namesFailed = true; }).then(() => { if (!hitBox.hidden) search(); });
    }

    /** The names that fit best, in the list's own order where they fit equally well. */
    function bestNames(list, rank, most) {
        return list.map((item, n) => ({ item, n, fit: Math.min(...item.keys.map(key => rank(key)).map(r => (r < 0 ? 9 : r))) }))
            .filter(f => f.fit < 9).sort((a, b) => a.fit - b.fit || a.n - b.n).slice(0, most);
    }

    function search() {
        const typed = plain(findBox.value);
        if (!map || !typed) {
            closeHits();
            return;
        }
        const rank = ranker(typed);
        const here = !world || route ? [] : bestNames(world.cast.map(node => ({ card: node.card, node: node.id, keys: [plain(node.card.name)] })), rank, HITS.here);
        const isHere = new Set(world && !route ? world.cast.map(n => n.card.id) : []);
        let groups = [
            // What's on the screen comes first when it fits about as well
            { title: 'Cards on this map', list: here, fit: here.length ? here[0].fit - 1.5 : 9 },
            { title: 'Archetypes', list: bestNames(starNames, rank, HITS.stars) },
            { title: 'Cards', list: bestNames((names || []).filter(c => !isHere.has(c.id)).map(c => ({ card: c, star: c.star, keys: [c.plain] })), rank, HITS.cards) }
        ].filter(g => g.list.length).map(g => ({ fit: g.list[0].fit, ...g })).sort((a, b) => a.fit - b.fit);
        // Letters from the middle of a word (4) only count when nothing fits better: "ash" isn't Kashtira
        const words = groups.some(g => g.list[0].fit < 4);
        if (words) groups = groups.map(g => ({ ...g, list: g.list.filter(({ fit }) => fit < 4) })).filter(g => g.list.length);
        hits = [];
        hitList.innerHTML = groups.map(g => `<div role="group" aria-label="${g.title}"><p aria-hidden="true">${g.title}</p>${g.list.map(({ item }) => {
            hits.push(item);
            return item.card ? hitHtml(`<i class="is-card" style="--ink: ${FRAME_INK[item.card.kind]}"></i>`, item.card.name, item.node === undefined ? map.stars[item.star].name : '')
                : hitHtml(`<i class="is-star" style="--ink: ${map.stars[item.star].ink}"></i>`, map.stars[item.star].name, count(map.stars[item.star].cards, 'card'));
        }).join('')}</div>`).join('');
        hits.push({ all: `All-Cards.html?q=${encodeURIComponent(findBox.value.trim())}` });
        hitList.insertAdjacentHTML('beforeend', hitHtml('', `Search all cards for “${findBox.value.trim()}”`, ''));
        hitSay.textContent = names ? (hits.length === 1 ? 'Nothing on the map has that name.' : '')
            : namesFailed ? 'The card names could not be loaded, so these are archetypes only.' : 'Loading the card names…';
        hitBox.hidden = false;
        findBox.setAttribute('aria-expanded', 'true');
        hitBox.scrollTop = 0;
        clearTimeout(aiming);
        aimedAt = -1;
        markHit(0);
    }
    const hitHtml = (mark, name, more) =>
        `<div role="option" id="sm-hit-${hits.length - 1}" class="sm-hit" aria-selected="false">${mark}<span>${esc(name)}</span>${more ? `<small>${esc(more)}</small>` : ''}</div>`;

    /** Marks a row, and lights up on the map what it stands for. */
    function markHit(n) {
        hitAt = n;
        hitList.querySelectorAll('[role="option"]').forEach((row, i) => {
            row.setAttribute('aria-selected', String(i === n));
            if (i === n) row.scrollIntoView({ block: 'nearest' });
        });
        const hit = hits[n] || {};
        if (n < 0) findBox.removeAttribute('aria-activedescendant');
        else findBox.setAttribute('aria-activedescendant', `sm-hit-${n}`);
        hoverStar = open < 0 && hit.star !== undefined ? hit.star : -1;
        hoverCard = !chain && hit.node !== undefined ? hit.node : -1;
    }

    /** Marks a row that's pointed at, or reached with the arrow keys, and brings its star to the middle of the big map. */
    function aimAtHit(n) {
        markHit(n);
        aimedAt = n;
        clearTimeout(aiming);
        const { star } = hits[n];
        if (star === undefined) return;
        aiming = setTimeout(() => { if (open < 0) centreStar(star); }, 120); // not for every row the mouse passes
    }

    function closeHits() {
        clearTimeout(aiming);
        if (hitBox.hidden) return;
        markHit(-1);
        hitBox.hidden = true;
        hits = [];
        findBox.setAttribute('aria-expanded', 'false');
    }

    function openHit({ star, card, node, all }) {
        if (all) {
            location.href = all;
            return;
        }
        closeHits();
        findBox.value = '';
        if (node !== undefined) pick(node);
        else goToStar(star, card && card.id);
        $('sm-title').focus({ preventScroll: true }); // on a phone this also puts the keyboard away
    }

    findBox.addEventListener('focus', () => {
        loadNames();
        search();
    });
    findBox.addEventListener('input', () => {
        loadNames();
        search();
    });
    findBox.addEventListener('keydown', e => {
        if (e.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step && hits.length) {
            e.preventDefault();
            aimAtHit((hitAt + step + hits.length) % hits.length);
        } else if (e.key === 'Enter' && hits[hitAt]) {
            e.preventDefault();
            openHit(hits[hitAt]);
        } else if (e.key === 'Escape') {
            if (hitBox.hidden) findBox.blur();
            closeHits();
        }
    });
    findBox.addEventListener('blur', closeHits);
    hitBox.addEventListener('mousedown', e => e.preventDefault()); // the box keeps the focus
    const hitUnder = e => {
        const row = e.target.closest('[role="option"]');
        return row ? Number(row.id.slice(7)) : -1;
    };
    hitBox.addEventListener('pointermove', e => {
        const n = hitUnder(e);
        if (mouseMoved(e) && n >= 0 && (n !== hitAt || n !== aimedAt)) aimAtHit(n);
    });
    hitBox.addEventListener('click', e => { if (hitUnder(e) >= 0) openHit(hits[hitUnder(e)]); });

    // ---------- Mouse and touch on the map ----------

    const wheelZoom = e => Math.exp(clamp(e.deltaY, -60, 60) * 0.0035);
    const hands = new Map();    // pointers that are down, and where
    let travelled = 0;          // how far they moved: a click hardly does
    let touched = false;        // the map was last used with a finger or pen, not a mouse
    let tapped = null;          // the last tap: { when, x, y }

    function zoom(by) {
        flight = null;
        if (by > 1) { // out again after flying: back to the middle on the way
            const home = overview();
            ['x', 'y', 'z'].forEach(axis => { cam[axis] = home[axis] + (cam[axis] - home[axis]) / (by * by); });
        }
        if (open < 0) {
            cam.d = clamp(cam.d * by, 140, mapDistance() * 1.4);
            return;
        }
        cam.d = Math.max(starDistance() * 0.35, cam.d * by);
        if (stacked.matches) { // it's easily too far there, and the button leaves too
            cam.d = Math.min(cam.d, starDistance() * 1.15);
            return;
        }
        if (cam.d > starDistance() * 2.1) goToMap(); // far enough out to leave
    }

    /** The zoom in the middle of the axes: evenly for as long as it's held. A short press does as much as + or − does. */
    function zoomOn(seconds) {
        if (flight && open >= 0) return; // a dive into a constellation goes on first
        const { way, held, left } = zooming, was = open;
        const part = held ? 1.2 * seconds : still.matches ? Math.max(0, left) : clamp(left, 0, 1.2 * seconds);
        zooming.left -= part;
        zoom(Math.exp(-way * part));
        if (open !== was || (!held && zooming.left <= 0)) zooming = null; // done, or out of the constellation
    }

    const pointOf = e => {
        const box = canvas.getBoundingClientRect();
        return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    /** The card, or on the map the star, at this point; -1 for none. */
    function under({ x, y }) {
        if (open >= 0) {
            if (!world) return -1;
            const hits = world.nodes.filter(({ at, box, clear, seat }) => at && box && clear > 0.4 && (!route || seat) && x >= box.x - 4 && x <= box.x + box.w + 4 && y >= box.y - 4 && y <= box.y + box.h + 4);
            return hits.length ? hits.reduce((a, b) => (b.at.away < a.at.away ? b : a)).id : -1;
        }
        let best = -1, nearest = 26;
        map.stars.forEach((s, i) => {
            if (!s.seen || s.show < 0.4) return;
            const d = Math.hypot(s.seen.x - x, s.seen.y - y) - Math.min(14, s.size * s.seen.scale * 0.4);
            if (d < nearest) {
                nearest = d;
                best = i;
            }
        });
        return best;
    }

    const linkedSay = s => `${s.linked} of ${s.cards} cards linked${s.near.length ? `, ${count(s.near.length, 'linked archetype')}` : ''}`;
    /** The bubble at the pointer: for a card or star, or with this text. at.left: on the other side of it. */
    function showTip(i, at, html) {
        tip.hidden = i < 0 && !html;
        if (tip.hidden) return;
        if (html) tip.innerHTML = html;
        else if (route) tip.innerHTML = routeTip(world.nodes[i]);
        else if (seek) tip.innerHTML = seekTip(world.nodes[i]);
        else if (open >= 0) {
            const n = world.nodes[i];
            const finds = new Set(n.out.map(l => l.to)).size, by = new Set(n.into.map(l => l.from)).size;
            const far = inside.on() && inside.ownSay(i);
            tip.innerHTML = `<b>${esc(n.card.name)}</b><span>${finds ? `Finds ${finds}` : 'Finds none'}, found by ${by || 'none'}${far ? `<br>${far}` : ''}</span>`;
        } else {
            const s = map.stars[i];
            tip.innerHTML = `<b>${esc(s.name)}</b><span>${paths.ready() ? paths.say(i) : linkedSay(s.then)}</span>`;
        }
        const w = tip.offsetWidth, h = tip.offsetHeight;
        const y = at.y + 18 + h > H ? at.y - h - 12 : at.y + 18;
        tip.style.transform = `translate(${at.left ? Math.max(8, at.x - w - 12) : Math.min(W - w - 8, at.x + 16)}px, ${y}px)`;
    }

    /** Both mouse buttons down is flying. The browser tells about the second button with a pointermove. */
    let landed = -1000;         // when the buttons came up again
    function steer(e, at) {
        const both = e.pointerType === 'mouse' && (e.buttons & 3) === 3;
        if (flying && !both) landed = performance.now();
        flying = both;
        canvas.classList.toggle('is-fly', flying);
        if (!flying) return;
        if (open < 0) flight = null; // a dive into a constellation goes on first
        aim = at;
        travelled = 99;
        hoverCard = hoverStar = -1;
    }

    const SLIP = 10;            // a finger moves this much in a tap
    function turn(dx, dy) {
        cam.yaw += dx * 0.005;
        cam.pitch = clamp(cam.pitch - dy * 0.004, -1.3, 1.3);
    }

    canvas.addEventListener('pointerdown', e => {
        if (!map) return;
        canvas.setPointerCapture(e.pointerId);
        touched = e.pointerType !== 'mouse';
        if (!hands.size) travelled = 0;
        hands.set(e.pointerId, pointOf(e));
        canvas.classList.add('is-grab');
        tip.hidden = true;
    });
    canvas.addEventListener('pointermove', e => {
        if (!map) return;
        const at = pointOf(e), was = hands.get(e.pointerId);
        if (was) {
            if (hands.size > 1) {
                travelled = 99;
                hands.set(e.pointerId, at);
                if (hands.size > 2 || diving()) return;
                const other = [...hands].find(([id]) => id !== e.pointerId)[1];
                const middleOf = p => ({ x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 });
                const before = Math.hypot(was.x - other.x, was.y - other.y), after = Math.hypot(at.x - other.x, at.y - other.y);
                if (before && after) pinch(before / after, middleOf(was), middleOf(at));
                return;
            }
            steer(e, at);
            if (flying) {
                hands.set(e.pointerId, at);
                return;
            }
            const dx = at.x - was.x, dy = at.y - was.y;
            travelled += Math.abs(dx) + Math.abs(dy);
            if (touched) {
                if (travelled > SLIP && !diving()) {
                    flight = null;
                    if (open < 0 || inRows()) slide(dx, dy);
                    else turn(dx, dy);
                }
            } else if (travelled > 5) {
                flight = null;
                turn(dx, dy);
            }
            hands.set(e.pointerId, at);
            return;
        }
        if (e.pointerType !== 'mouse') return;
        const between = open >= 0 && inside.at(at), i = between ? -1 : under(at); // a card between this archetype and others lies on top
        if (open < 0) hoverStar = i;
        else {
            hoverCard = chain && !route ? -1 : i;
            inside.over(between);
        }
        canvas.classList.toggle('is-point', i >= 0 || !!between);
        showTip(i, at, between && inside.tipHtml(between));
    });
    function lift(e) {
        if (!hands.delete(e.pointerId) || hands.size) return;
        canvas.classList.remove('is-grab');
        steer(e);
        if (travelled > (touched ? SLIP : 5) || e.type === 'pointercancel' || e.button) return; // the right button only flies and turns
        const at = pointOf(e), i = under(at);
        hoverCard = hoverStar = -1;
        tip.hidden = true;
        if (touched) {
            const now = performance.now();
            const twice = tapped && now - tapped.when < 320 && Math.hypot(at.x - tapped.x, at.y - tapped.y) < 36;
            tapped = twice ? null : { when: now, ...at };
            if (twice) {
                zoomIn(at);
                return;
            }
        }
        const between = open >= 0 && inside.at(at);
        if (between) inside.tap(between);
        else if (open < 0) {
            if (touched && i !== peek) showPeek(i);
            else if (i >= 0) goToStar(i);
        } else if (route) {
            if (i >= 0) touchRoute(world.nodes[i]);
        } else if (seek) {
            if (i >= 0) touchSeek(i);
        } else if (i >= 0) {
            if (picked === i && !chain && !world.nodes[i].card.forbidden && reach(i).steps) play(i); // a second click plays its chain
            else pick(i);
        } else if (anyPicked()) unpick();
    }
    canvas.addEventListener('pointerup', lift);
    canvas.addEventListener('pointercancel', lift);
    canvas.addEventListener('pointerleave', () => {
        if (hands.size) return;
        hoverCard = hoverStar = -1;
        inside.over(null);
        tip.hidden = true;
    });
    canvas.addEventListener('wheel', e => {
        e.preventDefault();
        if (map) zoom(wheelZoom(e));
    }, { passive: false });

    // The right button's menu would open after every flight, also when that ended beside the map
    window.addEventListener('contextmenu', e => {
        if (e.target === canvas || hands.size || performance.now() - landed < 400) e.preventDefault();
    });
    window.addEventListener('blur', () => {
        flying = false;
        letGo();
    });

    // The axes: moving along the screen's x, y or z for as long as an arrow is held, with a zoom in the middle
    const buttons = [...pad.querySelectorAll('button')], zooms = buttons.filter(b => b.dataset.zoom);
    const arrows = buttons.filter(b => b.dataset.push).map(button => {
        const turn = parseFloat(button.style.getPropertyValue('--turn')) * Math.PI / 180;
        return { button, x: Math.cos(turn), y: Math.sin(turn) };
    });
    const MIDDLE = 21;          // the radius of the zoom, as in the CSS
    let held = null;            // the arrow or half of the zoom that's down
    /** The half of the zoom under the pointer, or the arrow nearest to it. */
    function partAt(e) {
        const box = pad.getBoundingClientRect();
        const x = e.clientX - box.left - box.width / 2, y = e.clientY - box.top - box.height / 2;
        const middle = Math.hypot(x, y) < MIDDLE;
        if (held && middle !== zooms.includes(held)) return held; // an arrow stays one across the middle, a zoom outside it
        if (middle) return zooms[y < 0 ? 0 : 1];
        return arrows.reduce((a, b) => (b.x * x + b.y * y > a.x * x + a.y * y ? b : a)).button;
    }
    const mark = (name, button) => buttons.forEach(b => b.classList.toggle(name, b === button));
    function press(button) {
        if (!map) return;
        held = button;
        mark('is-on', button);
        if (button.dataset.zoom) {
            zooming = { way: Number(button.dataset.zoom), held: true, left: 0.3 };
            return;
        }
        if (open < 0) flight = null;
        aim = { push: button.dataset.push.split(' ').map(Number) };
        pushing = button;
    }
    function letGo() {
        held = pushing = null;
        if (zooming) zooming.held = false;
        mark('is-on', null);
    }
    pad.addEventListener('pointerdown', e => {
        if (e.button) return;
        pad.setPointerCapture(e.pointerId);
        press(partAt(e));
    });
    pad.addEventListener('pointermove', e => {
        const button = partAt(e);
        if (held && button !== held) press(button); // sliding on to another arrow
        if (e.pointerType !== 'mouse') return;
        mark('is-hot', button);
        pad.title = button.getAttribute('aria-label');
    });
    pad.addEventListener('pointerleave', () => mark('is-hot', null));
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => pad.addEventListener(type, letGo));
    pad.addEventListener('contextmenu', e => e.preventDefault()); // a long press on a touch screen
    // From the keyboard or a screen reader every press is one small move
    pad.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (!button || e.detail || !map) return;
        press(button);
        if (pushing) {
            thrust = 1;
            if (still.matches && !flight) fly(0.2);
        }
        letGo();
    });

    $('sm-back').addEventListener('click', () => {
        if (open < 0) {
            paths.back();
            showMap();
        } else if (seek) leaveBrowse();
        else goToMap();
    });
    $('sm-in').addEventListener('click', () => { if (map) zoom(0.75); });
    $('sm-out').addEventListener('click', () => { if (map) zoom(1.35); });
    document.addEventListener('keydown', e => {
        const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (seek && way && !e.altKey && !e.ctrlKey && !e.metaKey && !e.target.closest('input, select, [role="slider"]')) {
            e.preventDefault();
            stepOn(way);
            return;
        }
        if (route && way && !e.altKey && !e.ctrlKey && !e.metaKey && !e.target.closest('input, select, [role="slider"]')) {
            e.preventDefault();
            turnWay(way);
            return;
        }
        if (e.key !== 'Escape' || !map || e.target.id === 'sm-find') return;
        if (seek) leaveBrowse();
        else if (inside.back()) return;
        else if (anyPicked()) unpick();
        else if (open >= 0) goToMap();
        else if (paths.back()) return;
        else if (peek >= 0) showPeek(-1);
        else if (astray()) showMap();
    });
    $('sm-centre').addEventListener('click', () => { if (world) flyTo({ ...overview(), ...middle(), yaw: 0, pitch: 0.06 }, 450); });
    $('sm-cookies').addEventListener('click', () => { if (window.silktideCookieBannerManager) window.silktideCookieBannerManager.showPreferences(); });
    $('sm-peek-open').addEventListener('click', () => { if (peek >= 0) goToStar(peek); });

    // ---------- The grip under the map, up to 900px ----------

    const SIZES = ['list', 'half', 'map'], SIZE_SAYS = ['Mostly list', 'Half map, half list', 'Mostly map'];
    let size = 1, pull = null;  // pull: { y, from, last, speed, when, heights, moved } while it's dragged

    function setSize(n) {
        size = clamp(n, 0, 2);
        const main = stage.parentElement;
        main.dataset.size = SIZES[size];
        main.style.removeProperty('--sm-map');
        grip.setAttribute('aria-valuenow', size);
        grip.setAttribute('aria-valuetext', SIZE_SAYS[size]);
    }
    /** How high the map is in each size; the CSS knows. */
    function sizeHeights() {
        const main = stage.parentElement, was = main.dataset.size;
        const heights = SIZES.map(name => {
            main.dataset.size = name;
            return stage.offsetHeight;
        });
        main.dataset.size = was;
        return heights;
    }
    grip.addEventListener('pointerdown', e => {
        if (e.button || pull) return;
        grip.setPointerCapture(e.pointerId);
        stage.parentElement.classList.add('is-pulled'); // no transition, also while the heights are looked up
        const from = stage.offsetHeight;
        pull = { id: e.pointerId, y: e.clientY, from, last: e.clientY, speed: 0, when: e.timeStamp, heights: sizeHeights(), moved: false };
    });
    grip.addEventListener('pointermove', e => {
        if (!pull || e.pointerId !== pull.id) return;
        const by = e.clientY - pull.y;
        if (Math.abs(by) > 6) pull.moved = true;
        if (!pull.moved) return;
        const ms = e.timeStamp - pull.when;
        if (ms > 0) pull.speed = pull.speed * 0.6 + (e.clientY - pull.last) / ms * 0.4;
        pull.last = e.clientY;
        pull.when = e.timeStamp;
        stage.parentElement.style.setProperty('--sm-map', `${clamp(pull.from + by, pull.heights[0], pull.heights[2])}px`);
    });
    function dropGrip(e) {
        if (!pull || e.pointerId !== pull.id) return;
        const { heights, moved, from, y, speed, when } = pull;
        pull = null;
        stage.parentElement.classList.remove('is-pulled');
        if (!moved) {
            if (e.type === 'pointerup') setSize(size === 1 ? 2 : 1); // a tap
            return;
        }
        // Where it would come to rest: a flick goes on a little
        const rest = from + e.clientY - y + (e.timeStamp - when < 80 ? speed * 180 : 0);
        void stage.offsetHeight; // the way there is a transition again
        setSize(heights.reduce((best, h, n) => (Math.abs(h - rest) < Math.abs(heights[best] - rest) ? n : best), 0));
    }
    grip.addEventListener('pointerup', dropGrip);
    grip.addEventListener('pointercancel', dropGrip);
    grip.addEventListener('keydown', e => {
        const to = { ArrowUp: size + 1, ArrowRight: size + 1, ArrowDown: size - 1, ArrowLeft: size - 1, Home: 0, End: 2 }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        setSize(to);
    });
    window.addEventListener('popstate', () => { if (map) followAddress(); });
    ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'input', 'click', 'popstate', 'focus'].forEach(type => window.addEventListener(type, wake, { capture: true, passive: true }));
    still.addEventListener('change', wake);

    // ---------- The steps: more lines ----------

    const shared = {
        stage, side, esc, count, still, getJson, onCurve, spark, smallImage, fullImage, title, wake, render: renderSide,
        map: () => map, pen: () => pen, past
    };
    // The stairs of a climb, over the map
    const climbs = window.SearchMapClimbs({
        ...shared, thumbHtml, view: () => ({ W, H }), stacked: () => stacked.matches,
        /** The room that the arrows to the other ways take at the bottom of a small map. */
        foot: () => (waysBox.hidden ? 0 : 54),
        /** Its moves came in, or they didn't. */
        loaded() {
            const box = $('sm-climb'), climb = climbNow();
            if (!box || !climb) return;
            box.innerHTML = climbs.html(climb);
            findThumbs();
            climbs.show(climb);
        }
    });
    const paths = window.SearchMapPaths({
        ...shared, slug: PATHS_SLUG, project, outside, sizeOf, head: headHtml, inks: inksHtml, intro: introHtml,
        lean: () => lean, view: () => ({ W, H }), isMap: () => open < 0,
        /** Which names get written first; null: as they were. */
        order(list) {
            if (list) labelOrder = list;
            else orderLabels(map.stars);
        },
        go: (address, replace) => history[replace ? 'replaceState' : 'pushState'](trailState(), '', address || location.pathname + location.search)
    });
    // The same in an opened archetype, with its cards
    const inside = window.SearchMapInside({
        ...shared, steps: paths.steps, first: paths.first, step: paths.step, setStep: paths.take, cx, look, shorten, setFont, widthOf,
        ratio: FACE_H / FACE_W, rowHeight: GATES_H, rowsHalf: ROWS_HALF,
        view: () => ({ W, H, focal, cam }), low: () => low, stacked: () => stacked.matches, star: () => (open === ROUTE ? -1 : open),
        world: () => world, route: () => route, seek: () => seek, chain: () => chain, picked: () => picked, hovered: () => hoverCard, gateFade: () => gateFade,
        /** Where the camera stands to show it all, and the middle of the picture then. */
        home: () => { const { sx, sy } = middle(); return { ...overview(), mx: W / 2 + sx, my: (H + topStrip()) / 2 + sy }; },
        want: cards => wantImages(cards),
        roomFor: more => pen.room(worldData.cards.length + more),
        /** Something was written on the ordinary canvas. */
        wrote() { written = true; },
        tip: (html, at) => showTip(-1, at, html),
        scrolled: listAt, scrollTo: scrollList,
        // For the cards that a very wide search finds: the same filters as over the list of a route
        routes: () => routes, loadRoutes, readSift, siftText, openList, thumbHtml, listHead: () => totalHtml() + siftHtml(),
        keptSift: key => keptSifts().get(key) || '',
        drop() {
            picked = nearOpen = -1;
            chain = null;
        },
        unpick() {
            unpick();
            refit();
        },
        /** arrived: only its paths came in. */
        changed(arrived) {
            if (arrived && !inside.on()) {
                inside.box();
                return;
            }
            if (!seek) remember();
            refit();
        }
    });

    // ---------- Start ----------

    try { localStorage.setItem('sm-visited', '1'); } catch (_) { /* the "New" tag on the deck pages stays */ }

    async function getJson(file) {
        const res = await fetch(DATA + file);
        if (!res.ok) throw new Error(`${file}: ${res.status}`);
        return res.json();
    }

    function measure() {
        const wasTall = tall(), allD = map ? overview().d : 0;
        W = stage.clientWidth;
        H = stage.clientHeight;
        sharp = Math.min(2, window.devicePixelRatio || 1);
        if (ticking) setLevel(levels[open < 0 ? 0 : 1].at);
        else setRatio(sharp);
        focal = Math.min(W, H) * 1.15;
        low = stacked.matches && (H < window.innerHeight * 0.4 || H < 260);
        stage.classList.toggle('is-low', low);
        if (!map) return;
        if (open >= 0) inside.box(); // how high the steps are now
        // What's in the middle stays there, as near as it was; only the other arrangement of the cards starts from its overview
        const to = flight ? flight.to : cam, all = overview();
        if (open >= 0 && (tall() !== wasTall || (seek && seek.small !== stacked.matches))) Object.assign(to, all);
        else to.d *= all.d / allD;
        if (open >= 0) Object.assign(to, middle());
        else paths.measure();
        renderGates();
        fitTrail();
        settle(true);
        seatSeekers(true);
        if (lastFrame) paint(lastFrame, 0); // a new size empties the canvas, and the next frame is too late for this picture
    }
    measure(); // the distances below need the stage's size, and the observer can come later than the data
    new ResizeObserver(measure).observe(stage);

    getJson('map.json').then(data => {
        const stars = data.stars.map(([name, slug, page, attribute, cards, linked, x, y, z]) => ({
            name, slug, page, attribute, cards, linked, at: [x, y, z], home: [x, y, z], near: [], finders: 0, found: 0, seen: null,
            size: sizeOf(linked), show: 1, born: 0, then: null, ink: ATTRIBUTE_INK[attribute] || '#ffffff'
        }));
        const weights = stars.map(() => new Map());
        data.arcs.forEach(([a, b, weight]) => {
            weights[a].set(b, (weights[a].get(b) || 0) + weight);
            weights[b].set(a, (weights[b].get(a) || 0) + weight);
            stars[a].found++;
            stars[b].finders++;
        });
        stars.forEach((s, i) => { s.near = [...weights[i]].sort((a, b) => b[1] - a[1]).map(([to]) => to); });
        stars.forEach(s => { s.then = s; }); // "then" is what it was at the time slider's moment: cards, linked, near, finders, found
        orderLabels(stars);
        starNames = stars.map((s, star) => ({ star, keys: [plain(s.name)] }));
        Object.entries(data.also).forEach(([slug, star]) => starNames[star].keys.push(plain(slug)));
        starNames.sort((a, b) => stars[b.star].linked - stars[a.star].linked);
        const random = dice(5);
        dust = Array.from({ length: 900 }, () => {
            const y = random() * 2 - 1, turn = random() * 2 * Math.PI, r = Math.sqrt(1 - y * y);
            return [r * Math.cos(turn), y, r * Math.sin(turn), 0.12 + random() * 0.45, random() > 0.9 ? 1.8 : 1.1];
        });
        map = {
            stars, arcs: data.arcs,
            bySlug: new Map([...stars.map((s, i) => [s.slug, i]), ...Object.entries(data.also)]),
            byName: new Map(stars.map((s, i) => [s.name, i]))
        };
        crossroads.at = quietSpot();
        $('sm-load').remove();
        if (!location.hash) paths.box(); // how high its steps are
        Object.assign(cam, { d: mapDistance(), pitch: mapTilt(), sy: mapShift() });
        if (!followAddress()) side.querySelector('p').insertAdjacentHTML('beforebegin', '<p><b>That archetype isn’t on the map.</b> It has fewer than three cards or no deck guide yet.</p>');
        wake();
        if (document.activeElement === findBox) search(); // typed before the map was there
        // The plain cards for an opened archetype, one at a time while there's nothing to do: then it opens without a hitch
        const idle = window.requestIdleCallback || (f => setTimeout(f, 200));
        const ahead = kind => {
            if (kind === PLAIN_INK.length) return;
            plainCard(kind);
            idle(() => ahead(kind + 1));
        };
        idle(() => ahead(0));
    }).catch(err => {
        console.error('Search map:', err);
        $('sm-load').textContent = 'The map could not be loaded. Reload the page to try again.';
    });
})();
