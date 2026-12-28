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
 *                            Forbidden in the TCG, month of release as year * 12 + the month from 0, or 0]; says: sentences from the card texts;
 *                            links: [from card, to card, kind of link, sentence]; more: those of the other cards;
 *                            notes: [from card, sentence, why it finds a card with another name];
 *                            near: linked archetypes, strongest first: [archetype, 1 if this one finds cards of it or 0
 *                            if it finds cards of this one, [[card that finds, [cards it finds]], ...] best first]
 *   time.json                loaded when someone opens the time slider. Months count from "first" (a year * 12 + the
 *                            month, from 0); the last of "ends" is the map as it is now. ends: the end of every year;
 *                            arcs: per arc of map.json the month it came; stars: per star [the month it came, the months
 *                            its cards came, the months its cards got their first link, x, y, z at every one of the ends
 *                            since it came, but the last]
 *   find.json                the cards on the map, most played first, loaded when someone searches:
 *                            [passcode, name, kind, place of its archetype in stars]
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
 * Addresses: #snake-eye opens an archetype, #snake-eye/9674034 also picks a card. The trail of visited archetypes is
 * kept with each step in the browser's history (history.state.trail), so Back and a reload bring it back as it was.
 */
(function () {
    'use strict';

    const DATA = '../assets/data/search-links/';
    const IMAGE_BASE = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards';
    const START = ['Snake-Eye', 'Toon', 'Sky Striker', 'Blue-Eyes', 'Dracotail', 'Labrynth', 'Witchcrafter', 'Tearlaments', 'White Forest', 'Dark Magician'];

    // The kinds of links, in the data's order. The colours stay apart for colour-blind eyes on the dark map.
    const KINDS = [
        { name: 'Adds to hand', ink: '#5b9cf5' },
        { name: 'Special Summons', ink: '#2fae7a' },
        { name: 'Sets or places', ink: '#e0793c' },
        { name: 'Sends or banishes', ink: '#a97bea' }
    ];
    const SENDS = 3;
    const ATTRIBUTE_INK = { LIGHT: '#ffe39a', DARK: '#b99bff', EARTH: '#d9ab74', WATER: '#7fc0ff', FIRE: '#ff9068', WIND: '#83e0a6', DIVINE: '#fff3cf' };
    // Card frames: Normal, Effect, Ritual, Fusion, Synchro, Xyz, Link, Spell, Trap
    const FRAME_INK = ['#c8a657', '#b4673a', '#5679bd', '#8653a6', '#c9ced6', '#2b2e38', '#2a6aae', '#1d8a78', '#ab4279'];
    const LIGHT_FRAMES = [0, 4];

    const OWN = 0, FINDER = 1, FOUND = 2;   // a card's part in a constellation
    const EXTRA = 3;                        // not in it: only shows where it links another archetype
    const MAX_FINDERS = 7, MAX_FOUND = 5;   // build-search-links.js has the same numbers
    const LOCAL = 1.5;                      // size of an opened constellation in the big map
    const STEP_MS = 1000;                   // one step of a chain
    const ROW = 26;                         // the most cards without a link in one row
    const CROWD = 56;                       // with more linked cards than this they get smaller and spread out more
    const CLOSE = 75;                       // camera distance at which the cards start to show
    const FACE_W = 200, FACE_H = 292;       // a card image as it's kept for drawing
    const LOADS = 6;                        // card images loading at a time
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

    const $ = id => document.getElementById(id);
    const pad = $('sm-move'), stage = $('sm-stage'), canvas = $('sm-sky'), side = $('sm-side'), tip = $('sm-tip'), gateBox = $('sm-gates'), caption = $('sm-caption'), trailBox = $('sm-trail'), trailList = $('sm-trail-list'), peekBox = $('sm-peek'), grip = $('sm-grip');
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
    let trail = [];             // the archetypes visited, in order, the opened one last
    let gates = [];             // where the linked archetypes stand: { near, button, x, y }
    let gateFade = 0;           // they show once the camera is nearly there
    let time = null;            // the time slider's data, once it's opened: see "Through the years"
    let dust = [], labelOrder = [];
    let starNames = [];         // for the search: { star, keys }, the archetypes with the most linked cards first
    const shown = KINDS.map(() => true);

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

    /** A card's face with its corners cut off, in full, half and quarter size. Cutting them off once saves doing it in every frame. */
    function cut(source) {
        const at = (from, w, h) => {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const g = c.getContext('2d');
            g.beginPath();
            g.roundRect(0, 0, w, h, w * 0.03);
            g.clip();
            g.imageSmoothingQuality = 'high';
            if (from) g.drawImage(from, 0, 0, w, h);
            else {
                g.fillStyle = '#0a1020';
                g.fillRect(0, 0, w, h);
            }
            return c;
        };
        const full = at(source, FACE_W, FACE_H);
        const half = at(source && full, FACE_W / 2, FACE_H / 2);
        return { full, half, quarter: at(source && half, FACE_W / 4, FACE_H / 4) };
    }
    const DARK = cut(null).half; // behind a card that's dimmed

    // Per passcode the card as it's drawn: first a plain face with its name, then the real image
    const faces = new Map();
    function face(card) {
        if (!faces.has(card.id)) {
            const c = document.createElement('canvas');
            c.width = FACE_W;
            c.height = FACE_H;
            const g = c.getContext('2d');
            g.fillStyle = FRAME_INK[card.kind];
            g.fillRect(0, 0, FACE_W, FACE_H);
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
            faces.set(card.id, cut(c));
        }
        return faces.get(card.id);
    }

    const asked = new Set();
    let queue = [], loading = 0;
    /** Fetches the real images of these cards, a few at a time; the ones asked for last go first. */
    function wantImages(cards) {
        if (saveData) return;
        const fresh = cards.filter(c => !asked.has(c.id));
        queue = [...fresh, ...queue.filter(c => !fresh.includes(c))];
        nextImage();
    }
    function nextImage() {
        while (loading < LOADS && queue.length) {
            const card = queue.shift();
            if (asked.has(card.id)) continue;
            asked.add(card.id);
            loading++;
            const image = new Image();
            image.crossOrigin = 'anonymous'; // or the graphics chip may not have it
            const done = () => { loading--; nextImage(); };
            image.src = `${IMAGE_BASE}/${card.id}.png`;
            // Unpacked beside the page's own work, so the camera doesn't stop for it
            image.decode().then(() => {
                faces.set(card.id, cut(image));
                refresh();
            }).catch(() => { /* the plain face stays */ }).then(done);
        }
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
            start() {},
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
            card(id, { full, half }, x, y, w, h, alpha, bright, edge) {
                if (bright < 1) {
                    cx.globalAlpha = alpha;
                    cx.drawImage(DARK, x, y, w, h);
                }
                cx.globalAlpha = alpha * bright;
                cx.drawImage(w * dpr > FACE_W * 0.55 ? full : half, x, y, w, h);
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
            end: () => false,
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
        const { then } = map.stars[open], some = outward => !!world && world.near.some(n => n.outward === outward); // loose links are only known once it's loaded
        const finders = then.finders || some(false), found = then.found || some(true), strip = gateStrip(), rows = stacked.matches;
        return {
            left: !strip && finders ? GATES_W : 0,
            right: !strip && found ? GATES_W : 0,
            top: rows && !low && !chain && finders ? GATES_H : 0,
            bottom: low || (rows && chain) ? 0 : rows ? (found ? GATES_H : 0) : strip && finders + found ? 130 : 0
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
            const [passcode, name, kind, line, tops, home, forbidden] = data.cards[i];
            return {
                id, card: { id: passcode, name, kind, line, tops, home, forbidden: !!forbidden && !past() }, part: parts[i],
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
        return { star, nodes, cast, links, lines: links.filter(l => !l.aside).length, core, near, says: data.says, notes };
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
    function placeOf(n, wide) {
        const [x, y, z] = map.stars[open].at;
        if (tall()) return [x + n.y * 0.84 * wide * LOCAL, y + n.x * 0.92 * LOCAL, z + n.z * LOCAL];
        const { left, right } = gateRoom();
        const across = n.part !== OWN && left + right ? n.x * 0.87 : n.x; // closer in, next to the gates
        return [x + across * LOCAL, y + n.y * wide * LOCAL, z + n.z * LOCAL];
    }
    // ---------- A small map: only the cards that matter, in rows ----------

    const busyRows = () => !!chain || picked >= 0 || nearOpen >= 0;
    const inRows = () => stacked.matches && (!whole || busyRows());
    const ends = (n, way) => [...new Set(n[way].filter(l => shown[l.kind]).map(l => (way === 'out' ? l.to : l.from)))];
    const degree = n => n.out.length + n.into.length;
    const byDegree = (a, b) => degree(b) - degree(a) || b.card.tops - a.card.tops;

    /** The archetype's cards with the most links. */
    function bestCards() {
        const all = world.nodes.filter(n => n.part === OWN);
        const own = world.core.length && all.length > BEST ? world.core : all;
        return [...own].sort(byDegree).slice(0, BEST);
    }
    /** The rows, from what finds to what's found: { ids, more: how many are left out }. */
    function layers(most) {
        const cut = list => ({ ids: list.map(i => world.nodes[i]).sort(byDegree).slice(0, most).map(n => n.id), more: Math.max(0, list.length - most) });
        if (chain) {
            return Array.from({ length: chain.steps + 1 }, (_, s) => ({ ids: [...chain.step].filter(([, at]) => at === s).map(([i]) => i), more: 0 }));
        }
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
        const gap = 14;
        for (let c = 84; ; c--) {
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
            const h = Math.max(40, H - topStrip() - top - bottom - 12);
            const list = layers(ROW_MOST * (h > 300 ? 2 : 1)).filter(l => l.ids.length);
            const { c, rows, space, spare, pitch, gap } = fitRows(list, W - 20, h);
            const unit = ROWS_HALF / (W / 2);
            const full = rows.length * pitch - spare + (list.length - 1) * gap;
            rows.forEach(({ layer, ids, more }, r) => {
                const y = -full / 2 + r * pitch + layer * gap + c * FACE_H / FACE_W / 2;
                ids.forEach((i, k) => {
                    const x = (k - (ids.length - 1 + (more ? 0.5 : 0)) / 2) * space;
                    world.nodes[i].slot = { x: x * unit, y: y * unit, w: c * unit, space: space * unit, more: k === ids.length - 1 ? more : 0 };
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
    function glide(n, wide, part) {
        const [x, y, z] = placeOf(n, wide), size = n.size * Math.sqrt(wide) * LOCAL * (narrow() ? 1.3 : 1);
        const extra = n.part === EXTRA;
        if (!stacked.matches) return { x, y, z, w: size, show: extra ? 0 : 1 };
        const [sx, sy, sz] = map.stars[open].at;
        const to = !inRows() ? (extra ? null : { x, y, z, w: size, show: 1 }) : n.slot ? { x: sx + n.slot.x, y: sy + n.slot.y, z: sz, w: n.slot.w, show: 1 } : null;
        if (!n.now || (to && n.now.show < 0.03)) n.now = { ...(to || { x, y, z, w: size }), show: n.now || !to ? 0 : 1 };
        if (!to) n.now.show *= 1 - part;
        else Object.keys(to).forEach(key => { n.now[key] += (to[key] - n.now[key]) * part; });
        return n.now;
    }

    /** The camera distance that shows a whole constellation. */
    function starDistance() {
        if (inRows()) return ROWS_HALF * focal / (W / 2);
        const { left, right, top, bottom } = gateRoom();
        const w = (W - left - right) / 2, h = (H - topStrip() - top - bottom) / 2;
        return (tall() ? Math.max(1.02 * focal / w, 2.02 * focal / h) : Math.max((left + right ? 1.95 : 2.16) * focal / w, 1.32 * focal / h)) * LOCAL;
    }
    /** Where the camera stands to show the whole map, or the whole opened constellation. */
    function overview() {
        const [x, y, z] = open < 0 ? [0, 0, 0] : map.stars[open].at;
        return { x, y, z, d: open < 0 ? mapDistance() : starDistance() };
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
        world = null;
        showPeek(-1);
        picked = hoverCard = nearOpen = -1;
        chain = null;
        queue = [];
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
        peekBox.hidden = i < 0;
        stage.classList.toggle('has-peek', i >= 0);
        if (i < 0) return;
        const s = map.stars[i].then;
        $('sm-peek-say').innerHTML = `<b>${esc(map.stars[i].name)}</b><span>${s.finders || s.found ? `${count(s.finders, 'archetype')} can find its cards, its cards find ${s.found || 'none'}` : 'Not linked to other archetypes'}</span>`;
        centreStar(i);
    }

    /** Opens an archetype, and picks one of its cards when a passcode is given. */
    function showStar(i, passcode) {
        const star = map.stars[i];
        if (i === open && world) {
            pickPasscode(passcode);
            return;
        }
        holdTime();
        meet(i);
        const [x, y, z] = star.at;
        // From one constellation to another the camera rises, crosses and dives
        const hop = open < 0 ? 0 : Math.min(500, 60 + Math.hypot(cam.x - x, cam.y - y, cam.z - z) * 0.55);
        open = i;
        world = null;
        showPeek(-1);
        picked = hoverCard = hoverStar = nearOpen = -1;
        whole = false;
        chain = null;
        queue = [];
        flyTo({ x, y, z, d: starDistance(), yaw: 0, pitch: 0.06, ...middle() }, hop ? 2600 : 2300, hop);
        tell('place', { name: star.name, attribute: star.attribute });
        renderSide();
        renderGates();
        renderTrail();
        getJson(`archetypes/${star.slug}.json`).then(data => {
            if (open !== i || world) return; // moved on in the meantime
            worldData = data;
            const expected = starDistance();
            world = buildWorld(i, data);
            pen.room(world.cast.length);
            // With only loose links there's a side for them after all, so the middle moves
            if (flight) Object.assign(flight.to, { d: starDistance() }, middle());
            else Object.assign(cam, cam.d === expected ? { d: starDistance() } : null, middle());
            wake();
            const best = [...world.cast].sort((a, b) => b.out.length + b.into.length - a.out.length - a.into.length).map(n => n.card);
            wantImages(best);
            pickPasscode(passcode);
            renderGates();
        }).catch(() => {
            if (open === i) side.insertAdjacentHTML('beforeend', '<p>These cards could not be loaded. Check your connection and open the archetype again.</p>');
        });
    }

    function pickPasscode(passcode) {
        const node = world.nodes.find(n => n.card.id === passcode);
        if (!node && past() && worldData.cards.some(([id]) => id === passcode)) { // it came later
            toNow(passcode);
            return;
        }
        picked = -1;
        nearOpen = -1;
        chain = null;
        if (node) setWalk(node.id);
        picked = node ? node.id : -1;
        if (node) litImages(node.id);
        renderSide();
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
        wantImages([...world.cast].sort(byDegree).map(n => n.card));
        pickPasscode(passcode);
        renderGates();
        if (!stacked.matches) flyTo({ ...overview(), ...middle(), yaw: 0, pitch: 0.06 }, 450);
    }

    function pick(i, walking) {
        if (!walking && i !== picked) setWalk(i);
        nearOpen = -1;
        picked = i;
        chain = null;
        litImages(i);
        remember();
        renderSide();
    }

    function play(i) {
        if (i !== picked) setWalk(i);
        nearOpen = -1;
        picked = i;
        chain = { ...reach(i), began: performance.now() - (still.matches ? 1e6 : 0), told: -1, rung: -1 };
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
        remember();
        renderSide();
    }

    /** The picked card and what it's linked with get their real images first. */
    function litImages(i) {
        const n = world.nodes[i];
        wantImages([n.card, ...n.out.map(l => world.nodes[l.to].card), ...n.into.map(l => world.nodes[l.from].card)]);
    }

    // The address: #archetype or #archetype/passcode. Opening an archetype is a step for the back button, a card isn't.
    const starAddress = i => `#${map.stars[i].slug}`;
    const trailState = () => ({ trail: trail.map(i => map.stars[i].slug) });
    /** Opening an archetype adds it to the trail; opening one that's already on the trail goes back to there. */
    function walkTo(i) {
        const at = trail.indexOf(i);
        trail = at < 0 ? [...trail, i].slice(-TRAIL_MAX) : trail.slice(0, at + 1);
    }
    function goToStar(i, passcode) {
        if (i === open && !passcode) {
            if (picked >= 0 || nearOpen >= 0) unpick();
            return;
        }
        if (i !== open) {
            walkTo(i);
            history.pushState(trailState(), '', starAddress(i) + (passcode ? `/${passcode}` : ''));
        }
        showStar(i, passcode);
    }
    function goToMap() {
        history.pushState(trailState(), '', location.pathname + location.search);
        showMap();
    }
    function remember() {
        history.replaceState(trailState(), '', starAddress(open) + (picked >= 0 ? `/${world.nodes[picked].card.id}` : ''));
    }
    /** Shows what the address says. Returns false for an archetype the map doesn't have. */
    function followAddress() {
        const [name, passcode] = location.hash.slice(1).split('/');
        const i = map.bySlug.get(name);
        const saved = history.state && history.state.trail;
        if (Array.isArray(saved)) trail = saved.map(slug => map.bySlug.get(slug)).filter(star => star !== undefined);
        if (i !== undefined) walkTo(i);
        history.replaceState(trailState(), '');
        if (i !== undefined) showStar(i, Number(passcode));
        else showMap();
        return !name || i !== undefined;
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
    const busyAt = now => !!(flight || aim || zooming || hands.size || now - used < BUSY_MS || (time && (time.playing || !time.settled)) || (chain && now - chain.began < (chain.steps + 1) * STEP_MS));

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
        showBack();
        showCentre();
        if (!still.matches && !hands.size) {
            if (open < 0) {
                if (peek < 0 && !(touched && astray())) cam.yaw += 0.027 * drift * seconds; // it lies still for a finger that's looking for a star
                sway *= Math.exp(-2.4 * seconds);
            } else sway += (Math.sin(now / 4200) * (inRows() ? 0.05 : 0.2) - sway) * (1 - Math.exp(-1.2 * drift * seconds));
        }
        paint(now, seconds);
        if (meter) tellSpeed(now, performance.now() - began);
    }

    /** True when it isn't all there yet. */
    function paint(now, seconds) {
        cx.setTransform(textRatio(), 0, 0, textRatio(), 0, 0);
        if (written || !pen.chip) cx.clearRect(0, 0, W, H);
        written = false;
        pen.start(W, H, dpr);
        const o = lens();
        const there = !!world && cam.d < CLOSE / 2 && !(flight && now < flight.began + flight.ms * 0.7);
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
    const mapScale = () => (time ? time.scale : 1);
    /** On a small map the slider's bar takes the lower part, so the middle is higher. */
    const mapShift = () => (stacked.matches && timeBox.classList.contains('is-on') ? -timeShift : 0);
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
            places.push(s.at);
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
        const home = open >= 0 ? [...map.stars[open].at] : null;
        map.stars.forEach(s => {
            const skip = ends.length - s.places.length;
            const a = s.places[Math.max(0, j - 1 - skip)], b = s.places[Math.max(0, j - skip)];
            for (let k = 0; k < 3; k++) s.at[k] = a[k] + (b[k] - a[k]) * t;
        });
        const radius = Math.max(120, (radii[j - 1] || radii[j]) * (1 - t) + radii[j] * t);
        const scale = (radius / radii[radii.length - 1]) ** 0.65, by = scale / time.scale;
        time.scale = scale;
        if (home) { // the camera stays with the archetype it's in
            const { at: now } = map.stars[open];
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
        side.innerHTML = mapHtml();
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
    /** For an archetype that isn't there yet, the time goes to now. */
    function meet(i) {
        if (!time || map.stars[i].born <= time.goal) return;
        setTime(time.last);
        holdTime();
    }

    function openTime() {
        timeBox.classList.add('is-on');
        stage.classList.add('has-time');
        timeShift = Math.min(timeBox.offsetHeight, H / 3) / 2;
        if (open < 0 && !flight) flyTo({ sy: mapShift() }, 500);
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
        timeBox.classList.remove('is-on');
        stage.classList.remove('has-time');
        if (open < 0) flyTo({ ...(flight ? flight.to : cam), sy: 0 }, 500);
        $('sm-time-open').setAttribute('aria-expanded', 'false');
        if (time && past()) setTime(time.last);
        else if (time) stopPlaying();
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
        const hot = open >= 0 ? open : hoverStar >= 0 ? hoverStar : peek;
        if (fade > 0.02) {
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
        if (hot >= 0 && stars[hot].seen && !behind) {
            stars[hot].then.near.forEach(i => {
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
            const dim = hot >= 0 && i !== hot && !stars[hot].then.near.includes(i);
            pen.glow(s.ink, p.x, p.y, r, passing * s.show * (i === open ? clamp((cam.d - 22) / 40, 0, 1) : behind ? 0.35 : dim ? 0.3 : 1));
            if (s.show < 1 && s.born <= (time ? time.at : 0) && !still.matches) { // a new one arrives with a ring
                pen.ring(s.ink, p.x, p.y, r + s.show * 22, (1 - s.show) * passing * fade);
            }
        });
        if (!behind) drawStarNames(hot);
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

    /** White text with a dark edge, when it doesn't touch a name that's already there. */
    function writeName(name, x, y, taken, edge) {
        const half = cx.measureText(name).width / 2 + 5;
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
        cx.font = '600 13px Inter, sans-serif';
        cx.textAlign = 'center';
        cx.textBaseline = 'top';
        cx.lineJoin = 'round';
    }

    /** The names of the brightest stars, or of those linked to the one under the mouse. */
    function drawStarNames(hot) {
        const taken = [];
        const limit = narrow() ? 12 : 34;
        nameFont();
        for (const i of hot >= 0 ? [hot, ...map.stars[hot].then.near] : labelOrder) {
            if (taken.length >= limit) break;
            const s = map.stars[i], p = s.seen;
            if (!p || s.show < 0.5 || i === open || p.x < 40 || p.x > W - 40 || p.y < 20 || p.y > H - 40) continue;
            cx.globalAlpha = hot >= 0 ? 1 : clamp(1.5 - p.away / cam.d * 0.6, 0.5, 1);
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
        const wide = stretch(), rows = inRows();
        const ms = clamp(now - drawn, 0, 60);
        drawn = now;
        const part = still.matches ? 1 : 1 - Math.exp(-ms / 110);
        const age = chain ? (now - chain.began) / STEP_MS : 0;
        const [sx, sy, sz] = map.stars[open].at;
        const spread = 0.1 + 0.9 * bloom;
        nodes.forEach(n => {
            const { x, y, z, w, show } = glide(n, wide, part);
            n.wide = w;
            n.at = project(sx + (x - sx) * spread, sy + (y - sy) * spread, sz + (z - sz) * spread, o);
            n.clear = n.at && show > 0.03 ? clamp((n.at.away - 0.45) / 0.6, 0, 1) * show : 0; // the camera flies through the ones right in front of it
            if (!n.clear) n.at = n.box = null;
        });

        const near = chain ? null : world.near[hoverNear >= 0 ? hoverNear : nearOpen] || null;
        const eye = near ? -1 : hoverCard >= 0 ? hoverCard : picked;
        const busy = !!chain || !!near || eye >= 0;
        const lit = new Set(near ? [...near.from, ...near.to] : []);
        if (chain) chain.step.forEach((step, i) => { if (age >= step - 0.15) lit.add(i); });
        else if (eye >= 0) {
            lit.add(eye);
            nodes[eye].out.forEach(l => { if (shown[l.kind]) lit.add(l.to); });
            nodes[eye].into.forEach(l => { if (shown[l.kind]) lit.add(l.from); });
        }

        // The strong lines come over the faint ones, and the sparks over all of them
        const strong = [], sparks = [], apart = Math.max(6, lines / SPARKS);
        const each = lean ? Math.ceil(lines / LEAN_LINKS) : 1, crowded = lines > 180, normal = (crowded ? 0.2 : 0.38) * Math.sqrt(each);
        gates.forEach(g => drawGate(g, now, near, eye, busy, gateFade, sparks));
        links.forEach((l, i) => drawLink(l, now, age, near, eye, busy, bloom, i % each ? 0 : normal, crowded, strong, sparks, apart));
        pen.flush();
        strong.forEach(line => pen.line(...line));
        sparks.forEach(at => spark(...at));
        nodes.filter(n => n.at).sort((a, b) => b.at.away - a.at.away)
            .forEach(n => drawCard(n, age, eye, busy, lit.has(n.id), bloom * n.clear));

        if (rows && bloom === 1) rowNames(eye, lit, busy);
        else if (busy && bloom === 1) {
            const taken = [];
            const { left, right } = gateRoom();
            const free = room => (room ? room + 32 : 0); // past the linked archetypes
            nameFont();
            [...lit].sort((a, b) => (b === eye) - (a === eye)).forEach(i => {
                const n = nodes[i];
                if (!n.box) return;
                const name = n.card.name.length > 27 ? `${n.card.name.slice(0, 25).trim()}…` : n.card.name;
                const half = cx.measureText(name).width / 2 + 8;
                cx.globalAlpha = n.clear;
                writeName(name, clamp(n.box.x + n.box.w / 2, free(left) + half, W - free(right) - half), n.box.y + n.box.h + 5, taken, 5);
            });
        }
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
    /** In rows a name stands under its card and never gets wider than its place, so it's left out until there's room. */
    function rowNames(eye, lit, busy) {
        nameFont();
        cx.font = '600 12px Inter, sans-serif';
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
            let { name } = n.card;
            if (cx.measureText(name).width > room) {
                while (name && cx.measureText(`${name}…`).width > room) name = name.slice(0, -1);
                name = `${name.trim()}…`;
            }
            const half = cx.measureText(name).width / 2 + 4;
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

    const SPARKS = 80;          // about so many run at once when nothing's pointed at
    const LEAN_LINKS = 300;     // and so many faint lines are left on the slowest computers
    /** Draws a faint line; a strong one and the spark are kept for later. normal: 0 for a line that's only drawn when it's strong. */
    function drawLink(l, now, age, near, eye, busy, bloom, normal, crowded, later, sparks, apart) {
        const from = world.nodes[l.from], to = world.nodes[l.to];
        const a = from.at, b = to.at;
        if (!a || !b || !shown[l.kind]) return;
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
        else if (normal) pen.line(LINK[foreign && !crowded ? 1 : 0], ink, bloom * (busy ? 0.05 : !foreign ? normal : crowded ? 0.17 : 0.3), a, c, b); // hundreds of dashed lines flicker when they move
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
        if (n.id === eye) w *= 1.14;
        if (flare >= 0 && flare < 0.5) w *= 1 + Math.sin(flare * 2 * Math.PI) * 0.12;
        const h = w * FACE_H / FACE_W, x = n.at.x - w / 2, y = n.at.y - h / 2;
        n.box = { x, y, w, h };
        const dim = busy && !isLit;
        const depth = clamp(1.45 - n.at.away / cam.d * 0.45, 0.55, 1);
        if (bloom > 0.004 && x < W && y < H && x + w > 0 && y + h > 0) {
            pen.card(n.card.id, face(n.card), x, y, w, h, bloom, dim ? 0.22 : n.out.length || n.into.length ? depth : 0.5, busy && !dim ? (main ? 3 : 1.5) : 0);
        }
        if (flare >= 0 && flare < 0.9) pen.frame(x, y, w, h, flare * 26, bloom * (1 - flare / 0.9));
        if (flare >= 0 && w > 26 && n.id !== chain.from) { // the number of the step
            const q = Math.min(13, w * 0.22);
            cx.globalAlpha = 1;
            cx.fillStyle = '#fff';
            cx.beginPath();
            cx.arc(x + 2, y + 2, q, 0, 7);
            cx.fill();
            cx.fillStyle = '#0b1120';
            cx.font = `800 ${q * 1.3}px Inter, sans-serif`;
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
    const ROW_TITLES = ['Find its<br>cards ↓', 'Its cards<br>find ↓']; // read on in the names behind it
    /** "Diabellze the White Witch and 1 more find 3 cards here" */
    const nearSay = ({ outward, card, found, more }, here) =>
        `${esc(card)} ${more ? `and ${more} more find` : 'finds'} ${here && outward ? `${found} of its cards` : count(found, 'card')}${here && !outward ? ' here' : ''}`;
    /** The search behind a loose link, in the card's own words. */
    const looseSay = near => (near.loose ? `${near.mixed ? ', for example with ' : ': '}“${esc(near.loose)}”` : '');
    const nearDot = near => `<i style="--ink: ${map.stars[near.star].ink}"></i>`;

    function renderGates() {
        stage.classList.toggle('is-open', open >= 0);
        hoverNear = -1;
        caption.hidden = true;
        const strip = gateStrip(), rows = stacked.matches;
        const height = near => (near.ends.length ? world.nodes[near.ends[0]].y : 0);
        gateBox.classList.toggle('is-strip', strip && !rows);
        gateBox.classList.toggle('is-rows', rows);
        gateBox.innerHTML = !world || low ? '' : NEAR_TITLES.map((text, outward) => {
            const all = world.near.filter(n => n.outward === !!outward);
            if (!all.length) return '';
            // The strongest links that fit; the heights are those of .sm-gate-side and its title in the CSS
            const above = !outward ? 76 : stacked.matches ? 182 : 16, below = stacked.matches ? 16 : outward ? 190 : 72;
            const free = H - above - below - 40;
            const heights = all.map(near => (map.stars[near.star].name.length > 20 ? GATE_H * 1.5 : GATE_H));
            const fits = n => strip || heights.slice(0, n).reduce((a, b) => a + b, n < all.length ? GATE_H : 0) <= free;
            let n = all.length;
            while (n > 1 && !fits(n)) n--;
            const list = all.slice(0, n);
            if (!strip) list.sort((a, b) => height(a) - height(b)); // the lines cross less
            return `<div class="sm-gate-side ${outward ? 'is-found' : 'is-finder'}"><p>${rows ? `<span aria-hidden="true">${ROW_TITLES[outward]}</span><span class="sm-only-read">${text}</span>` : text}</p>${list.map(near => `
                <button type="button"${near.loose ? ' class="is-loose"' : ''} data-star="${near.star}" data-near="${near.id}">${nearDot(near)}<span>${esc(map.stars[near.star].name)}</span></button>`).join('')}
                ${all.length > list.length ? `<button type="button" class="sm-gate-more" data-more="${outward}">${all.length - list.length} more</button>` : ''}</div>`;
        }).join('');
        placeGates();
    }

    /** Looks up where the dots are, for the lines. */
    function placeGates() {
        const box = canvas.getBoundingClientRect();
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
    gateBox.addEventListener('focusin', e => { if (e.target.matches(':focus-visible')) lightGate(e.target.closest('[data-near]')); });
    gateBox.addEventListener('focusout', () => lightGate(null));
    gateBox.addEventListener('scroll', placeGates, { passive: true, capture: true }); // also of a row in it
    gateBox.addEventListener('wheel', e => {
        e.preventDefault();
        if (gateStrip()) {
            (stacked.matches ? e.target.closest('.sm-gate-side') || gateBox : gateBox).scrollLeft += e.deltaX || e.deltaY;
            lightGate(null); // another one is under the mouse now
        } else zoom(wheelZoom(e));
    }, { passive: false });
    if (document.fonts) document.fonts.addEventListener('loadingdone', placeGates);
    gateBox.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (!button) return;
        const near = Number(button.dataset.near);
        if (button.dataset.star !== undefined && stacked.matches && near !== nearOpen) showNear(near); // first how they're linked
        else if (button.dataset.star !== undefined) goToStar(Number(button.dataset.star));
        else {
            if (picked >= 0) unpick();
            const rest = side.querySelector(`[data-more="${button.dataset.more}"]`), lists = side.querySelectorAll(`[data-side="${button.dataset.more}"]`);
            if (rest) showAllNear(rest);
            else if (lists.length) lists[lists.length - 1].querySelector('button').focus(); // they're all there already
        }
    });

    // ---------- The trail of visited archetypes, at the top of the map ----------

    function renderTrail() {
        const before = open < 0 ? trail : trail.slice(0, -1);
        trailBox.hidden = !before.length;
        stage.classList.toggle('has-trail', before.length > 0);
        trailList.innerHTML = `${open < 0 ? '<li class="sm-trail-say">Back to</li>' : ''}${before.map(i => `
            <li><button type="button" data-star="${i}">${esc(map.stars[i].name)}</button></li>`).join('')}
            ${open < 0 ? '' : `<li aria-current="page">${esc(map.stars[open].name)}</li>`}`;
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
    const starButton = i => `<button type="button" class="sm-pill" data-star="${i}">${esc(map.stars[i].name)}</button>`;
    const title = (tag, text) => `<${tag} class="sm-title" id="sm-title" tabindex="-1">${esc(text)}</${tag}>`;

    function renderSide() {
        const hadFocus = side.contains(document.activeElement) || (!world && [gateBox, trailBox].some(box => box.contains(document.activeElement)));
        $('sm-back').hidden = open < 0;
        side.innerHTML = open < 0 ? mapHtml() : !world ? `${title('h1', map.stars[open].name)}<p role="status">Loading its cards…</p>` : nearOpen >= 0 ? linkHtml() : picked < 0 ? starHtml() : cardHtml();
        document.title = `${open < 0 ? 'Search Map: Which Yu-Gi-Oh! Cards Find Each Other' : `${picked < 0 ? map.stars[open].name : world.nodes[picked].card.name} | Search map`} | Archetype Nexus`;
        if (chain) chain.told = -1;
        if ($('sm-text')) fillText(world.nodes[picked].card);
        side.scrollTop = 0;
        if (stacked.matches && window.scrollY) window.scrollTo(0, 0);
        settle();
        if (hadFocus) $('sm-title').focus({ preventScroll: true });
    }

    /** Archetypes to begin with; at an earlier moment those that were there, and then the best linked ones. */
    function startWith() {
        const known = START.filter(name => map.byName.has(name)).map(name => map.byName.get(name));
        return !past() ? known : [...new Set([...known, ...labelOrder])].filter(i => map.stars[i].born <= time.goal).slice(0, 8);
    }

    function mapHtml() {
        const linked = map.stars.map((s, i) => ({ i, n: s.then.near.length })).sort((a, b) => b.n - a.n).slice(0, 6);
        const format = formatNow();
        const inks = [...new Set(map.stars.map(s => s.attribute))].filter(a => a !== 'DIVINE').sort();
        return `${title('h1', past() ? `${format ? format.name : 'Search map'}, ${monthName(time.goal)}` : 'Search map')}
            ${format ? `<p>${format.say}</p>` : ''}
            ${past() ? `<p>The map with the cards released in the TCG by ${monthName(time.goal)}: <b>${count(aliveStars(), 'archetype')}</b> and <b>${count(aliveArcs(), 'link')}</b> between them. It reads today’s card texts and leaves banlists out, so it can differ a little from how the cards worked then.</p>` : ''}
            <p>Every star is an archetype. A line means a card of one can find a card of the other in the Deck. Open a star to see its cards, or search for an archetype or card at the top.</p>
            <p class="sm-note sm-touch">Drag to move the map, pinch or double-tap to zoom. Tap a star to see its name and links, then open it.</p>
            <h3>Start with</h3>
            <div class="sm-row">${startWith().map(starButton).join('')}</div>
            <h3>Linked to the most archetypes${past() ? ` by ${monthName(time.goal)}` : ''}</h3>
            <ul class="sm-rank">${linked.filter(l => l.n).map(({ i, n }) => `<li><button type="button" data-star="${i}" style="--w: ${Math.round(n / linked[0].n * 100)}%">${esc(map.stars[i].name)}<span>${n}</span></button></li>`).join('')}</ul>
            <h3>Reading the map</h3>
            <p>Bigger stars have more cards that find each other. The colour is the archetype’s main Attribute.</p>
            <div class="sm-inks">${inks.map(a => `<span><i style="--ink: ${ATTRIBUTE_INK[a]}"></i>${a}</span>`).join('')}</div>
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
        const from = ids(FINDER), to = ids(FOUND);
        const chains = best.slice(0, 7).map(({ n, first, all }) => `
            <li><button type="button" data-play="${n.id}" style="--w: ${Math.round(first / best[0].first * 100)}%">${esc(n.card.name)}<span>${all > first ? `${first}, then ${all - first} more` : count(first, 'card')}</span></button></li>`).join('');
        const format = formatNow();
        return `${title('h1', star.name)}
            ${past() ? `<div class="sm-era"><p><b>${format ? `${format.name}, ` : ''}${monthName(time.goal)}</b>Only cards released by then, with today’s texts and without banlists.</p><button type="button" data-now>Show all cards up to now</button></div>` : ''}
            ${star.linked ? `<p>${star.linked === star.cards ? `All <b>${star.cards}</b> cards` : `<b>${star.linked}</b> of its ${count(star.cards, 'card')}`} find or are found by each other.${best.length ? ` <b>${esc(best[0].n.card.name)}</b> finds the most.` : ''}</p>` : '<p>None of its cards find another card of the archetype in the Deck.</p>'}
            ${stacked.matches ? wholeHtml() : ''}
            <div class="sm-go"><a href="${encodeURIComponent(star.page)}">Deck guide</a><a href="Card-Browser.html?archetype=${encodeURIComponent(star.name)}">Card browser</a></div>
            ${world.links.length ? kindsHtml() : ''}
            ${stacked.matches ? nearHtml(0) + nearHtml(1) : ''}
            ${chains ? `<h3>Play a chain from</h3><ul class="sm-rank">${chains}</ul>` : ''}
            ${stacked.matches ? '' : nearHtml(0) + nearHtml(1)}
            ${from.length ? `<h3>Cards from elsewhere that find them</h3>${cardButtons(from)}` : ''}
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
                <img src="${IMAGE_BASE}/${card.id}.png" alt="" width="92" height="134">
                <div>${title('h1', card.name)}
                    <p>${esc(card.line)}${card.home ? `, ${esc(card.home)}` : ''}</p>
                    ${card.forbidden ? '<p>Forbidden in the TCG</p>' : ''}
                </div>
            </div>
            ${reached ? `<button type="button" class="sm-play" data-play="${picked}">${chain ? 'Play it again' : `Play the chain: ${count(reached, 'card')}`}</button>` : ''}
            <div id="sm-steps"></div>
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
        const { star, card, kind, play: from, up, more, step, link, whole: all, now } = button.dataset;
        if (now !== undefined) toNow();
        else if (step !== undefined) {
            pick(walk[(walk.indexOf(picked) + Number(step) + walk.length) % walk.length], true);
            side.querySelector(`[data-step="${step}"]`).focus({ preventScroll: true });
        } else if (link !== undefined) showNear(Number(link));
        else if (all !== undefined) {
            whole = !!all;
            renderSide();
            side.querySelector(`[data-whole="${all}"]`).focus({ preventScroll: true });
        } else if (star !== undefined) goToStar(Number(star));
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
        const { star, card, near } = (e.target.closest('[data-star], [data-card]') || { dataset: {} }).dataset;
        if (open < 0) hoverStar = star === undefined ? -1 : Number(star);
        else if (!chain) {
            hoverCard = card === undefined ? -1 : Number(card);
            hoverNear = near === undefined ? -1 : Number(near);
        }
    });
    side.addEventListener('pointerleave', () => { hoverCard = hoverStar = hoverNear = -1; });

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
        const here = !world ? [] : bestNames(world.cast.map(node => ({ card: node.card, node: node.id, keys: [plain(node.card.name)] })), rank, HITS.here);
        const isHere = new Set(world ? world.cast.map(n => n.card.id) : []);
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
            const hits = world.nodes.filter(({ at, box, clear }) => at && box && clear > 0.4 && x >= box.x - 4 && x <= box.x + box.w + 4 && y >= box.y - 4 && y <= box.y + box.h + 4);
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
    function showTip(i, at) {
        tip.hidden = i < 0;
        if (i < 0) return;
        if (open >= 0) {
            const n = world.nodes[i];
            const finds = new Set(n.out.map(l => l.to)).size, by = new Set(n.into.map(l => l.from)).size;
            tip.innerHTML = `<b>${esc(n.card.name)}</b><span>${finds ? `Finds ${finds}` : 'Finds none'}, found by ${by || 'none'}</span>`;
        } else {
            const s = map.stars[i];
            tip.innerHTML = `<b>${esc(s.name)}</b><span>${linkedSay(s.then)}</span>`;
        }
        const w = tip.offsetWidth, h = tip.offsetHeight;
        const y = at.y + 18 + h > H ? at.y - h - 12 : at.y + 18;
        tip.style.transform = `translate(${Math.min(W - w - 8, at.x + 16)}px, ${y}px)`;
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
        const i = under(at);
        if (open < 0) hoverStar = i;
        else hoverCard = chain ? -1 : i;
        canvas.classList.toggle('is-point', i >= 0);
        showTip(i, at);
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
        if (open < 0) {
            if (touched && i !== peek) showPeek(i);
            else if (i >= 0) goToStar(i);
        } else if (i >= 0) {
            if (picked === i && !chain && !world.nodes[i].card.forbidden && reach(i).steps) play(i); // a second click plays its chain
            else pick(i);
        } else if (picked >= 0 || nearOpen >= 0) unpick();
    }
    canvas.addEventListener('pointerup', lift);
    canvas.addEventListener('pointercancel', lift);
    canvas.addEventListener('pointerleave', () => {
        if (hands.size) return;
        hoverCard = hoverStar = -1;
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

    $('sm-back').addEventListener('click', () => { if (open < 0) showMap(); else goToMap(); });
    $('sm-in').addEventListener('click', () => { if (map) zoom(0.75); });
    $('sm-out').addEventListener('click', () => { if (map) zoom(1.35); });
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !map || e.target.id === 'sm-find') return;
        if (picked >= 0 || nearOpen >= 0) unpick();
        else if (open >= 0) goToMap();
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
        if (!map) return;
        // What's in the middle stays there, as near as it was; only the other arrangement of the cards starts from its overview
        const to = flight ? flight.to : cam, all = overview();
        if (open >= 0 && tall() !== wasTall) Object.assign(to, all);
        else to.d *= all.d / allD;
        if (open >= 0) Object.assign(to, middle());
        renderGates();
        fitTrail();
        settle(true);
        if (lastFrame) paint(lastFrame, 0); // a new size empties the canvas, and the next frame is too late for this picture
    }
    measure(); // the distances below need the stage's size, and the observer can come later than the data
    new ResizeObserver(measure).observe(stage);

    getJson('map.json').then(data => {
        const stars = data.stars.map(([name, slug, page, attribute, cards, linked, x, y, z]) => ({
            name, slug, page, attribute, cards, linked, at: [x, y, z], near: [], finders: 0, found: 0, seen: null,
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
        $('sm-load').remove();
        Object.assign(cam, { d: mapDistance(), pitch: mapTilt() });
        if (!followAddress()) side.querySelector('p').insertAdjacentHTML('beforebegin', '<p><b>That archetype isn’t on the map.</b> It has fewer than three cards or no deck guide yet.</p>');
        wake();
        if (document.activeElement === findBox) search(); // typed before the map was there
    }).catch(err => {
        console.error('Search map:', err);
        $('sm-load').textContent = 'The map could not be loaded. Reload the page to try again.';
    });
})();
