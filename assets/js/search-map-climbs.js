/**
 * search-map-climbs.js — a climb on the Search map (pages/Search-Map.html): from one card in hand, over one or more Extra Deck
 * monsters, to the card you want.
 *
 * It's one of the ways of "Find a route": see search-map-routes.js. This file draws it as stairs over the map: the card you start
 * with, a stair per Extra Deck monster with what it's made with and what comes from the Deck, and the card it's all for at the top.
 * Beside it is what to do, move by move. Pointing at a stair lights up its moves and the other way round; a click or tap keeps them lit.
 *
 * On a small map there are only the cards. Their names are with the moves then.
 *
 * The data comes from scripts/build-search-links.js: assets/data/search-links/climbs/<passcode>.json has the climbs that start with
 * that card, and is loaded when the first of them is shown. Each was played out by the duel engine, with a test deck.
 *   cards    [passcode, name], the ones below by their place in here
 *   climbs   { deck: the archetype whose test deck it was played with; stairs: [card, the cards it's made with, the card that Summons it or
 *            -1, what comes from the Deck there, what comes back from the GY]; moves: [card, stair, sentence]; last: the sentence of
 *            the last monster's effect, with {} for the card you want; land: where that goes, a letter of ENDS; normal: 1 when it takes the
 *            Normal Summon; lock: what can't be done afterwards, as a sentence }
 *
 * window.SearchMapClimbs(host) returns what search-map.js calls; host is what this file needs of it. A climb is { start: the passcode of the
 * card it starts with, at: which one of its file, target: { id, name, ink: the colour of its archetype } }.
 */
window.SearchMapClimbs = function (host) {
    'use strict';

    const { stage, side, esc } = host;
    const TALL = 338 / 232;     // a card: its height for its width
    const CARD = 116, CELL = 246, RISE = 96; // the most a card and a stair are wide, and a stair is high
    const EDGE = 16;            // left free at both sides
    // What fits under a stair: names and what they're made with, only names, or nothing. In px: how wide a stair and how high the map has
    // to be for it, and the room it takes. The first one that fits is it
    const ROOM = [{ name: 'full', cell: 150, high: 560, under: 150 }, { name: 'named', cell: 118, high: 380, under: 74 }, { name: 'bare', cell: 0, high: 0, under: 24 }];
    const CORNER = 74;          // the site's menu and the speaker, under the first stair; on a small map they're elsewhere
    const MINI = 35;            // a small card under a stair and the gap after it
    const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
    const ENDS = { h: 'In your hand', f: 'On your field', F: 'Face-down on your field', s: 'On your field', t: 'Set on your field', z: 'In your Field Zone', p: 'In your Pendulum Zone', g: 'In your GY' };

    const files = new Map();    // per card its climbs, or false when they couldn't be loaded
    let box = null;             // the stairs, once there are any
    let drawn = '';             // which ones they are, and for what size
    let held = -1, over = -1;   // the stair that was clicked, and the one that's pointed at
    let move = -1;              // the move that's pointed at, when it was one

    function load(start) {
        if (files.has(start)) return;
        files.set(start, null); // on its way
        host.getJson(`climbs/${start}.json`).then(file => files.set(start, file)).catch(err => {
            console.warn('Search map:', err);
            files.set(start, false);
        }).then(host.loaded);
    }
    /** A climb with its cards; null while it's on its way or when it isn't there. */
    function read(climb) {
        const file = climb && files.get(climb.start), its = file && file.climbs[climb.at];
        if (!its) return null;
        const card = place => ({ id: file.cards[place][0], name: file.cards[place][1] }), cards = places => places.map(card);
        const stairs = its.stairs.map(([its_, made, by, deck, gy]) => ({ card: card(its_), made: cards(made), by: by < 0 ? [] : [card(by)], deck: cards(deck), gy: cards(gy) }));
        const moves = its.moves.map(([its_, stair, say]) => ({ card: card(its_), stair, say })), fetch = its.last.replace('{}', climb.target.name);
        // What the last monster does goes with the move that made it
        if (moves.at(-1).card.id === stairs.at(-1).card.id) moves.push({ ...moves.pop(), say: `${its.moves.at(-1)[2]} ${fetch}` });
        else moves.push({ card: stairs.at(-1).card, stair: stairs.length - 1, say: fetch });
        return { target: climb.target, land: its.land, stairs, moves, normal: !!its.normal, lock: its.lock, deck: its.deck };
    }

    // ---------- The stairs ----------

    /** Where everything goes, for so many cards on a map of this size. */
    function layOut(n, W, H) {
        const wide = Math.min(W - 2 * EDGE, n * CELL), cell = wide / n, left = (W - wide) / 2;
        const small = host.stacked(), foot = small ? host.foot() : CORNER, { name, under: text } = ROOM.find(r => cell >= r.cell && H - (small ? foot : 0) >= r.high), under = text + foot, top = small ? 62 : 28; // there the speaker is
        const free = H - top - under, w = Math.max(30, Math.min(CARD, cell - 14, free / (TALL + (n - 1) * 0.3))), tall = w * TALL + 6;
        const rise = Math.max(0, Math.min(RISE, (free - tall) / (n - 1))), low = H - under - (free - tall - rise * (n - 1)) / 2;
        return { name, cell, left, w, y: i => low - i * rise, round: Math.min(9, rise / 2) };
    }
    function lineOf(n, { cell, left, y, round: r }, W) {
        let d = `M-20 ${y(0)}`;
        for (let i = 1; i < n; i++) {
            const x = left + cell * i;
            d += ` H${x - r} Q${x} ${y(i - 1)} ${x} ${y(i - 1) - r} V${y(i) + r} Q${x} ${y(i)} ${x + r} ${y(i)}`;
        }
        return `${d} H${W + 20}`;
    }
    const picture = (id, alt, w) => `<img src="${host.smallImage(id)}" data-full="${host.fullImage(id)}" alt="${esc(alt)}" title="${esc(alt)}" width="${w}" height="${Math.round(w * TALL)}">`;
    function pile(title, cards, cell) {
        if (!cards.length) return '';
        const fits = Math.max(2, Math.floor((cell - 6) / MINI)), shown = cards.length > fits ? cards.slice(0, fits - 1) : cards;
        return `<div><span>${title}</span><p>${shown.map(c => picture(c.id, c.name, MINI - 3)).join('')}${shown.length < cards.length ? `<b title="${esc(cards.slice(shown.length).map(c => c.name).join(', '))}">+${cards.length - shown.length}</b>` : ''}</p></div>`;
    }

    /** Draws a climb over the map, or takes it away when there's none. */
    function show(climb) {
        const its = read(climb);
        if (!its) {
            if (drawn) hide();
            return;
        }
        const { W, H } = host.view(), key = [climb.start, climb.at, climb.target.id].join(' '), size = `${W} ${H} ${host.stacked()} ${host.foot()}`;
        if (drawn === `${key} ${size}`) return;
        const isNew = !drawn;
        if (!drawn.startsWith(`${key} `)) held = over = move = -1;
        drawn = `${key} ${size}`;
        if (!box) {
            box = document.createElement('div');
            box.className = 'sm-climb';
            document.getElementById('sm-tip').after(box); // under the buttons that stay
            listen();
        }
        const { stairs, target, land } = its, n = stairs.length + 1, at = layOut(n, W, H), { name, cell, left, w, y } = at, line = lineOf(n, at, W);
        const last = stairs.length - 1, had = box.contains(document.activeElement) ? document.activeElement.dataset.climbStair : undefined;
        const stairHtml = (i, card, say, more = '') => {
            const isEnd = i > last;
            return `<li class="${i ? isEnd ? 'is-end' : i === last ? 'is-door' : 'is-up' : 'is-start'}" data-climb-at="${Math.min(i, last)}" style="left: ${(left + cell * i).toFixed(1)}px; top: ${(y(i) - w * TALL - 6).toFixed(1)}px; width: ${cell.toFixed(1)}px">
                <button type="button" data-climb-stair="${i}" aria-pressed="false">${picture(card.id, name === 'bare' ? card.name : '', Math.round(w))}${name === 'bare' ? '' : `<b>${esc(card.name)}</b><span>${say}</span>`}</button>${name === 'full' && more ? `<div class="sm-climb-piles">${more}</div>` : ''}</li>`;
        };
        box.className = `sm-climb is-${name}`;
        box.style.setProperty('--ink', target.ink);
        box.innerHTML = `<svg aria-hidden="true" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" fill="none"><defs><linearGradient id="sm-climb-under" x1="0" y1="${y(n - 1)}" x2="0" y2="${Math.min(H, y(0) + 190)}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-opacity="0.17"></stop><stop offset="1" stop-opacity="0"></stop></linearGradient></defs>
                <path class="sm-climb-fill" d="${line} V${H} H-20 Z" fill="url(#sm-climb-under)"></path><path class="sm-climb-glow" d="${line}"></path><path class="sm-climb-line" d="${line}"></path></svg>
            <ol aria-label="The climb, from the first card to the last">${stairs.map((s, i) => stairHtml(i, s.card, i ? 'Extra Deck' : 'In your hand',
                [pile('Made with', s.made, cell), pile('Summoned by', s.by, cell), pile('From the Deck', s.deck, cell), pile('From the GY', s.gy, cell)].join(''))).join('')}${stairHtml(n - 1, target, `<i></i>${ENDS[land]}`)}</ol>`;
        stage.classList.add('has-climb');
        // The last small cards under a stair go when there's no room over the buttons at the bottom; the moves name them too
        const lowest = stage.getBoundingClientRect().top + H - CORNER + 4;
        box.querySelectorAll('.sm-climb-piles').forEach(piles => { while (piles.lastElementChild && piles.getBoundingClientRect().bottom > lowest) piles.lastElementChild.remove(); });
        if (isNew) box.classList.add('is-new');
        if (had !== undefined) box.querySelector(`[data-climb-stair="${had}"]`).focus({ preventScroll: true });
        light();
    }
    function hide() {
        drawn = '';
        held = over = move = -1;
        stage.classList.remove('has-climb');
        box.innerHTML = '';
        host.wake(); // the map is drawn again
    }

    // ---------- What belongs together ----------

    /** Lights up a stair and its moves: the one that's pointed at, or else the one that was clicked. */
    function light() {
        const stair = over >= 0 ? over : held;
        box.classList.toggle('is-lit', stair >= 0);
        box.querySelectorAll('[data-climb-at]').forEach(li => li.classList.toggle('is-on', Number(li.dataset.climbAt) === stair));
        box.querySelectorAll('[data-climb-stair]').forEach(button => button.setAttribute('aria-pressed', held >= 0 && Number(button.parentElement.dataset.climbAt) === held));
        side.querySelectorAll('[data-climb-move]').forEach((button, i) => {
            button.classList.toggle('is-on', move >= 0 ? move === i : Number(button.dataset.climbMove) === stair);
            button.setAttribute('aria-pressed', Number(button.dataset.climbMove) === held);
        });
    }
    function point(stair, its = -1) {
        if (stair === over && its === move) return;
        over = stair;
        move = its;
        light();
    }
    const stairOf = target => { const li = target.closest('[data-climb-at]'); return li ? Number(li.dataset.climbAt) : -1; };
    const moveOf = target => target.closest('[data-climb-move]');
    const toMove = button => point(button ? Number(button.dataset.climbMove) : -1, button ? [...side.querySelectorAll('[data-climb-move]')].indexOf(button) : -1);
    const press = stair => {
        held = held === stair ? -1 : stair;
        over = move = -1;
        light();
    };
    function listen() {
        box.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') point(stairOf(e.target)); });
        box.addEventListener('pointerleave', () => point(-1));
        box.addEventListener('click', e => {
            if (stairOf(e.target) >= 0) press(stairOf(e.target));
            else if (held >= 0) press(held);
        });
        box.addEventListener('error', ({ target }) => { // as in the list: the card's small picture isn't there yet
            const { full } = target.dataset;
            if (!full) return;
            delete target.dataset.full;
            target.src = full;
        }, true);
        side.addEventListener('pointermove', e => { if (drawn && e.pointerType === 'mouse') toMove(moveOf(e.target)); });
        side.addEventListener('pointerleave', () => { if (drawn) point(-1); });
        side.addEventListener('focusin', e => { if (drawn && e.target.matches(':focus-visible')) toMove(moveOf(e.target)); });
        side.addEventListener('focusout', () => { if (drawn && over >= 0) point(-1); });
        side.addEventListener('click', e => { if (drawn && moveOf(e.target)) press(Number(moveOf(e.target).dataset.climbMove)); });
    }

    // ---------- Beside it ----------

    const word = n => WORDS[n] || String(n);
    /** A climb in the list: what it needs, and the moves. The map has the stairs once it's shown. */
    function html(climb) {
        load(climb.start);
        if (files.get(climb.start) === false) {
            files.delete(climb.start); // the next time it's tried again
            return '<p role="alert">The moves could not be loaded. Check your connection and try again.</p><button type="button" class="sm-play" data-route-again>Try again</button>';
        }
        const its = read(climb);
        if (!its) return '<p role="status">Loading the moves…</p>';
        const { stairs, target, normal, moves, lock, deck } = its, ups = stairs.length - 1;
        const notes = [lock, `This was played with the ${deck} test deck. If ${ups === 1 ? stairs[1].card.name : 'the Extra Deck monsters'} or ${target.name} weren’t in it, they were added.`].filter(Boolean);
        return `<p>You need one card in hand. It takes ${word(ups)} Extra Deck ${ups === 1 ? 'monster' : 'monsters'} ${normal ? 'and your Normal Summon' : 'and leaves you your Normal Summon'}.</p>
            <h3>The moves</h3>
            <ol class="sm-climb-moves">${moves.map(({ card, stair, say }, i) => `<li><button type="button" data-climb-move="${stair}" aria-pressed="false"><b>${i + 1}</b>${host.thumbHtml(card.id)}<span>${esc(say)}</span></button></li>`).join('')}</ol>
            ${notes.map(note => `<p class="sm-climb-note">${esc(note)}</p>`).join('')}`;
    }

    return { html, show, shown: () => !!drawn };
};
