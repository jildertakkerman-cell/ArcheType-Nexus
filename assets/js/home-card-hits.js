/**
 * Cards in the homepage search: typing a card's name shows the matching cards above the archetypes, each opening on
 * the All cards page (pages/All-Cards.html).
 *
 * main-reliable-optimized.js calls show() with whatever is in the search box and how many archetypes match it. The names (assets/data/all-cards/
 * names.json, written by scripts/build-all-cards.js, most played first) are only loaded once someone types.
 * index.html has the box and its styles.
 */
window.HomeCardHits = (function () {
    'use strict';

    const NAMES_URL = 'assets/data/all-cards/names.json';
    const PAGE_URL = 'pages/All-Cards.html';
    const IMAGE_BASE = 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards';
    const MIN_LETTERS = 3;
    const SHOWN = 6;

    let cards = null;     // [{ id, name, plain }], most played first
    let loading = null;
    let query = '';
    let timer = 0;

    function load() {
        if (!loading) {
            loading = fetch(NAMES_URL).then(response => {
                if (!response.ok) throw new Error(`${response.status} for ${NAMES_URL}`);
                return response.json();
            }).then(data => {
                cards = data.cards.map(([id, name]) => ({ id, name, plain: window.CardNameSearch.plain(name) }));
            }).catch(error => {
                loading = null; // asked again on the next search
                console.warn('[HomeCardHits] Card names unavailable', error);
            });
        }
        return loading;
    }

    function el(tag, className, ...children) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        node.append(...children);
        return node;
    }

    function pageUrl(params) {
        return `${PAGE_URL}?${new URLSearchParams(params)}`;
    }

    function cardLink(card) {
        const image = el('img');
        Object.assign(image, { alt: '', loading: 'lazy', decoding: 'async', width: 34, height: 50 });
        image.addEventListener('error', () => { image.style.visibility = 'hidden'; }, { once: true });
        image.src = `${IMAGE_BASE}/${card.id}.png`;
        const link = el('a', '', image, el('span', '', card.name));
        link.href = pageUrl({ q: query, card: card.id });
        return el('li', '', link);
    }

    function draw() {
        const box = document.getElementById('card-hits');
        if (!box) return;
        const rank = window.CardNameSearch.ranker(query);
        const hits = [];
        if (cards && window.CardNameSearch.plain(query).length >= MIN_LETTERS) {
            cards.forEach((card, i) => {
                const r = rank(card.plain);
                if (r >= 0) hits.push({ card, r, i });
            });
            hits.sort((a, b) => a.r - b.r || a.i - b.i);
        }
        box.hidden = !hits.length;
        if (!hits.length) {
            box.textContent = '';
            return;
        }
        const all = el('a', 'nexus-cards-all', hits.length === 1 ? 'Open in All cards' : `See all ${hits.length.toLocaleString('en-US')}`);
        all.href = pageUrl({ q: query });
        box.replaceChildren(
            el('h2', '', 'Cards'), all,
            el('ul', '', ...hits.slice(0, SHOWN).map(hit => cardLink(hit.card))));
    }

    /** Show the cards that match what's typed, or nothing for less than three letters. */
    function show(text, archetypes) {
        const box = document.getElementById('card-hits');
        if (box) box.classList.toggle('is-only', !archetypes);
        const next = String(text || '').trim();
        if (next === query) return;
        query = next;
        clearTimeout(timer);
        if (window.CardNameSearch.plain(query).length < MIN_LETTERS) {
            draw();
            return;
        }
        timer = setTimeout(() => load().then(draw), 150);
    }

    return { show };
})();
