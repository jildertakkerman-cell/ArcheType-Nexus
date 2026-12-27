/**
 * "Topping now" on the homepage: the archetypes with the most TCG tournament tops in the newest two weeks of lists.
 *
 * assets/data/topping-now.json is written by scripts/build-tournament-tops.js, which counts the lists named after
 * each archetype; index.html has the section's heading line and styles. main-reliable-optimized.js calls load()
 * and render(), and uses the same counts for its "Topping now" filter and "Most tops" order.
 *
 * The section starts folded to its heading line. Opening it is remembered (localStorage "topping-now-open"), and a
 * link to index.html#topping-now opens it. Its decks are only drawn, and their emblems only loaded, once it's open.
 */
window.ToppingNow = (function () {
    'use strict';

    const DATA_URL = 'assets/data/topping-now.json';
    const OPEN_KEY = 'topping-now-open';
    const MAX_AGE = 30;     // days: results older than this aren't "now", so the section goes
    const TIMEOUT = 5000;   // ms: a visitor whose saved view needs the counts waits for them
    const SHOWN = 8;        // decks in the section; the filter has them all
    const CHANGE = 1;       // points of share before a deck counts as rising or falling
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const byId = id => document.getElementById(id);
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const wins = deck => (deck.wins ? plural(deck.wins, 'win') : '');
    const tops = deck => plural(deck.tops, 'top');

    function el(tag, className, ...children) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        node.append(...children.filter(child => child != null));
        return node;
    }

    function shortDate(date) {
        const [, month, day] = date.split('-').map(Number);
        return `${MONTHS[month - 1]}\u00a0${day}`;
    }

    // "Dec 12–25", or "Nov 28 – Dec 11" across months
    function dateRange(from, to) {
        return from.slice(0, 7) === to.slice(0, 7)
            ? `${shortDate(from)}\u2013${Number(to.slice(8))}`
            : `${shortDate(from)} \u2013 ${shortDate(to)}`;
    }

    // ---- Data ----

    // The counts, or null when they are missing or too old to show
    async function load() {
        try {
            const response = await fetch(DATA_URL, { signal: AbortSignal.timeout(TIMEOUT) });
            if (!response.ok) throw new Error(`${response.status} for ${DATA_URL}`);
            const data = await response.json();
            const age = (Date.now() - Date.parse(data.to)) / 86400000;
            return age <= MAX_AGE && data.decks.length ? data : null;
        } catch (error) {
            console.warn('[ToppingNow] Tournament results unavailable', error);
            return null;
        }
    }

    // ---- Folding ----

    function isOpen() {
        if (location.hash === '#topping-now') return true;
        try { return localStorage.getItem(OPEN_KEY) === '1'; } catch (error) { return false; }
    }

    function remember(open) {
        try {
            if (open) localStorage.setItem(OPEN_KEY, '1');
            else localStorage.removeItem(OPEN_KEY);
        } catch (error) { /* private mode: it just starts folded next time */ }
    }

    // ---- Section ----

    function emblem(src) {
        const img = el('img', 'nexus-top-emblem');
        img.src = src;
        img.alt = '';
        img.width = img.height = 40;
        img.decoding = 'async';
        return img;
    }

    function trend(share, before) {
        if (before == null || Math.abs(share - before) < CHANGE) return null;
        const up = share > before;
        const arrow = el('span', `nexus-top-trend ${up ? 'is-up' : 'is-down'}`);
        arrow.setAttribute('role', 'img');
        arrow.setAttribute('aria-label', `${up ? 'up' : 'down'} from ${Math.round(before)}% of lists`);
        return arrow;
    }

    function deckRow(deck, data, archetype, iconSrc) {
        const share = 100 * deck.tops / data.lists;
        const before = data.before ? 100 * deck.before / data.before : null;

        const fill = el('span');
        fill.style.width = `${(100 * deck.tops / data.decks[0].tops).toFixed(1)}%`;
        const bar = el('span', 'nexus-top-bar', fill);
        bar.setAttribute('aria-hidden', 'true');

        const link = el('a', 'nexus-top-deck',
            emblem(iconSrc(archetype)),
            el('span', 'nexus-top-name', deck.name),
            el('span', 'nexus-top-wins', wins(deck)),
            el('span', 'nexus-top-count', tops(deck)),
            trend(share, before),
            bar);
        link.href = archetype.filepath;

        const mates = deck.with.map(([name, n]) => `${name} in ${n}`).join(', ');
        const tip = el('span', 'nexus-top-tip',
            el('strong', '', `${Math.round(share)}% of all top-cut lists`),
            before == null ? null : el('span', '', `Two weeks before: ${Math.round(before)}%`),
            mates ? el('span', '', `Of its ${deck.tops} lists, with ${mates}`) : null);
        tip.setAttribute('aria-hidden', 'true'); // a mouse extra: the link itself says the tops, wins and trend

        return el('li', '', link, tip);
    }

    function winnerRow(winner, archetype, iconSrc) {
        const link = el('a', 'nexus-top-winner',
            emblem(iconSrc(archetype)),
            el('span', 'nexus-top-winner-text',
                el('span', 'nexus-top-name', winner.deck),
                el('span', 'nexus-top-event', `${winner.event.replace(' WCQ ', ' ')}\u00a0\u00b7 ${shortDate(winner.date)}`)));
        link.href = `${archetype.filepath}#tournament-tops`;
        return el('li', '', link);
    }

    // data.decks and data.winners are all on the homepage (the loader checks); find(name) gives the archetype
    function drawBody(body, data, find, iconSrc) {
        const decks = el('ol', 'nexus-top-decks', ...data.decks.slice(0, SHOWN).map(d => deckRow(d, data, find(d.name), iconSrc)));
        const parts = [decks];
        if (data.winners.length) {
            parts.push(el('div', 'nexus-top-winners',
                el('h3', '', 'Latest event winners'),
                el('ul', '', ...data.winners.map(w => winnerRow(w, find(w.name), iconSrc)))));
        }
        parts.push(el('p', 'nexus-top-note',
            el('span', 'nexus-top-note-phone', `From ${plural(data.lists, 'top-cut list')}, ${dateRange(data.from, data.to)}. `),
            data.before ? 'Arrows compare each deck\u2019s share of lists with the two weeks before. ' : null,
            'A mixed deck counts for every archetype in its name.'));
        body.replaceChildren(...parts);
    }

    function render(data, { find, iconSrc, onSeeAll }) {
        const body = byId('nexus-top-body');
        const toggle = byId('nexus-top-toggle');
        const all = byId('nexus-top-all');
        if (!body || !toggle || !all) return;

        byId('nexus-top-sub').textContent =
            `${plural(data.lists, 'top-cut list')} from ${plural(data.events, 'TCG event')}, ${dateRange(data.from, data.to)}`;
        byId('nexus-top-total').textContent = `${data.decks.length} `;
        all.addEventListener('click', onSeeAll);

        let drawn = false;
        const setOpen = open => {
            if (open && !drawn) {
                drawBody(body, data, find, iconSrc);
                drawn = true;
            }
            body.hidden = !open;
            toggle.setAttribute('aria-expanded', String(open));
            byId('nexus-top-toggle-text').textContent = open ? 'Hide' : 'Show';
        };
        toggle.addEventListener('click', () => {
            const open = body.hidden;
            setOpen(open);
            remember(open);
        });
        window.addEventListener('hashchange', () => { if (location.hash === '#topping-now') setOpen(true); });
        setOpen(isOpen());
    }

    return { load, render, isOpen, tops, wins };
})();
