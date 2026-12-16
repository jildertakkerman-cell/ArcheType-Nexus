/**
 * side-counters.js — the "Counters" pop-up: which Side Deck cards work against this archetype.
 *
 * Data (assets/data/side-deck-counters/, written weekly by scripts/build-side-deck-counters.js):
 *   pool.json       the Side Deck cards: what each stops ("hits"), a line about it, how many players side it
 *   decks/<list>    the archetype's weak spots, read from its test deck; same file name as its test deck
 * An answer is shown when one of its "hits" is a weak spot of the deck. Nothing here is edited by hand:
 * the cards and their lines come from rules.json in that folder and from the admin page's Side Deck
 * Counters review (copied into reviews.json there), which overrides rules.json card by card.
 *
 * card-loader.js loads this file on the first click on "Counters" in the Deck Resources bar, or on the
 * link it adds under a page's Weaknesses. While the pop-up is open the URL ends in #counters, so the link
 * can be shared; card-loader opens it when a page loads with that hash.
 */
window.SideCounters = (function () {
    'use strict';

    const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';
    const assetUrl = (relative, fallback) => {
        try { return new URL(relative, SCRIPT_URL).href; } catch (error) { return fallback; }
    };
    const DATA_URL = assetUrl('../data/side-deck-counters/', '../assets/data/side-deck-counters/');
    const INDEX_URL = assetUrl('../data/decklists/index.json', '../assets/data/decklists/index.json');
    const CSS_URL = assetUrl('../css/side-counters.css', '../assets/css/side-counters.css');
    const LISTS_URL = 'https://ygoprodeck.com/category/format/tournament%20meta%20decks';
    const HASH = '#counters';

    const FIRST = 6;         // cards under "Side these first"
    const GROUP_FIT = 50;    // a weak spot under this doesn't get its own button
    const GENERAL = 5;       // cards in the "Good against any deck" line

    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    // Buttons in order of appearance; a deck only gets the ones it has answers for
    const GROUPS = [
        { id: 'gy', label: 'GY effects', title: n => `${plural(n, 'card uses', 'cards use')} the GY` },
        { id: 'summon', label: 'Summoning', title: n => `${plural(n, 'card Special Summons or is', 'cards Special Summon or are')} Special Summoned` },
        { id: 'backrow', label: 'Spells and Traps', title: n => plural(n, 'Spell or Trap', 'Spells and Traps') },
        { id: 'banish', label: 'Banishing', title: n => plural(n, 'card banishes', 'cards banish') },
        { id: 'search', label: 'Searching', title: n => `${plural(n, 'card adds', 'cards add')} from the Deck` },
        { id: 'hand', label: 'Hand effects', title: n => `${plural(n, 'monster has an effect', 'monsters have effects')} in the hand` },
        { id: 'monster', label: 'Monster effects', title: n => plural(n, 'monster activates an effect', 'monsters activate effects') },
        { id: 'boss', label: 'Protected bosses', title: n => `${plural(n, 'monster is', 'monsters are')} protected from card effects` },
        { id: 'type', label: 'Type and Attribute', title: () => 'Cards that only work on its Type or Attribute' }
    ];
    // For a card that got in by itself, before someone writes its line in rules.json
    const PLAIN_NOTE = {
        search: 'Stops cards being added from the Deck.',
        gyEffect: 'Stops effects in the GY.',
        gyRevive: 'Stops monsters coming back from the GY.',
        gyMove: 'Stops cards being used from the GY.',
        handSummon: 'Punishes summoning from the hand.',
        deckSummon: 'Punishes summoning from the Deck.',
        swarm: 'Punishes Special Summoning.',
        banish: 'Stops cards being banished.',
        handEffect: 'Stops effects in the hand.',
        monsterEffect: 'Stops monster effects.',
        backrow: 'Removes Spells and Traps.',
        faceUpBackrow: 'Removes face-up Spells and Traps.',
        fieldSpell: 'Removes a Field Spell.',
        spell: 'Stops Spells.',
        protectedBoss: 'Removes monsters that card effects can\'t touch.'
    };

    const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ---- Data ----

    const requests = {};
    function getJson(url) {
        if (!requests[url]) {
            requests[url] = fetch(url).then(res => {
                if (res.ok) return res.json();
                const error = new Error(`${res.status} for ${url}`);
                error.status = res.status;
                throw error;
            });
            requests[url].catch(() => { delete requests[url]; });
        }
        return requests[url];
    }

    async function loadDeck(archetype) {
        const [index, pool] = await Promise.all([getJson(INDEX_URL), getJson(`${DATA_URL}pool.json`)]);
        if (!Object.prototype.hasOwnProperty.call(index, archetype)) {
            const error = new Error(`No test deck for ${archetype}`);
            error.status = 404;
            throw error;
        }
        const deck = await getJson(`${DATA_URL}decks/${index[archetype]}`);
        return buildViews(pool, deck);
    }

    // How well it fits this deck first, then how many players side it now. Same rule as score() in
    // scripts/build-side-deck-counters.js.
    const score = (answer, weak) => weak.fit * (0.55 + Math.min(answer.now, 40) / 90);

    function buildViews(pool, deck) {
        // The answer's weak spot that fits best, of those `allowed`
        const answersFor = (allowed, minFit) => pool.cards
            .map(card => {
                const hits = card.hits.filter(key => deck.weak[key] && allowed(key) && deck.weak[key].fit >= minFit);
                const hit = hits.sort((a, b) => deck.weak[b].fit - deck.weak[a].fit)[0];
                return hit && { card, hit, weak: deck.weak[hit] };
            })
            .filter(Boolean)
            .sort((a, b) => score(b.card, b.weak) - score(a.card, a.weak) || a.card.name.localeCompare(b.card.name));

        const views = [{ label: 'Side these first', title: `Best picks against ${deck.archetype}`, answers: answersFor(() => true, 0).slice(0, FIRST), showHits: true }];
        GROUPS.forEach(group => {
            const own = deck.groups[group.id];
            const keys = pool.groups[group.id] || [];
            if (!own) return;
            const answers = answersFor(key => keys.some(k => key === k || (k.endsWith(':') && key.startsWith(k))), GROUP_FIT);
            if (answers.length < 2) return;
            views.push({ label: group.label, title: group.title(own.total), total: group.id === 'type' ? 0 : own.total, own: group.id === 'type' ? null : own, answers });
        });
        return {
            deck,
            views,
            general: pool.cards.filter(c => c.hits.includes('general')).sort((a, b) => b.now - a.now).slice(0, GENERAL),
            source: sourceLine(pool)
        };
    }

    // "Counted from 360 tournament Side Decks, 2 to 29 November 2026."
    function sourceLine(pool) {
        const to = new Date(`${pool.newest}T12:00:00Z`);
        const from = new Date(to.getTime() - (pool.weeks * 7 - 1) * 86400000);
        const part = (date, options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(date);
        const sameMonth = from.getUTCMonth() === to.getUTCMonth();
        const sameYear = from.getUTCFullYear() === to.getUTCFullYear();
        const start = part(from, { day: 'numeric', ...(sameMonth ? {} : { month: 'long' }), ...(sameYear ? {} : { year: 'numeric' }) });
        return `Counted from ${pool.lists} tournament Side Decks, ${start} to ${part(to, { day: 'numeric', month: 'long', year: 'numeric' })}.`;
    }

    // ---- Markup ----

    const imageBase = () => {
        try { return window.CardLoader._getUtils().CONFIG.IMAGE_BASE_URL; } catch (error) { return 'https://storage.googleapis.com/yugioh-card-images-archetype-nexus/cards'; }
    };
    // The whole card, cropped to its art by the stylesheet
    const art = passcode => `<img src="${imageBase()}/${Number(passcode)}.png" data-passcode="${Number(passcode)}" alt="" loading="lazy" decoding="async">`;

    function ownCards(deck, numbers, total) {
        const shown = numbers.map(i => deck.cards[i]).map(([name, passcode]) =>
            `<button type="button" class="sc-own" data-sc-card="${escapeHtml(name)}" aria-label="${escapeHtml(name)}" title="${escapeHtml(name)}">${art(passcode)}</button>`).join('');
        return shown + (total > numbers.length ? `<span class="sc-more">+${total - numbers.length}</span>` : '');
    }

    function answerHtml({ card, hit, weak }, deck, showHits) {
        const change = card.now - card.before;
        const trend = change >= 3 ? ` <span>up from ${card.before}%</span>` : change <= -3 ? ` <span>down from ${card.before}%</span>` : '';
        const name = escapeHtml(card.name);
        return `
            <li class="sc-card">
                <button type="button" class="sc-art" data-sc-card="${name}" tabindex="-1" aria-hidden="true">${art(card.passcode)}</button>
                <div class="sc-text">
                    <h4><button type="button" class="sc-name" data-sc-card="${name}">${name}</button>${card.isNew ? ' <span class="sc-new">New</span>' : ''}</h4>
                    <p class="sc-note">${escapeHtml(card.note || PLAIN_NOTE[hit] || '')}</p>
                    <p class="sc-use">Recent popularity: <strong>${card.now ? `${card.now}%` : 'under 1%'}</strong>${trend}</p>
                    ${showHits ? `<div class="sc-hits"><span>Hits ${plural(weak.total, 'card', 'cards')}</span>${ownCards(deck, weak.cards, weak.cards.length)}</div>` : ''}
                </div>
            </li>`;
    }

    function viewHtml(data, index) {
        const view = data.views[index];
        return `
            <div class="sc-view-head">
                <h3>${escapeHtml(view.title)}</h3>
                ${view.own ? `<div class="sc-view-own">${ownCards(data.deck, view.own.cards, view.own.total)}</div>` : ''}
            </div>
            <p class="sc-scale">Recent popularity is the share of all tournament Side Decks that run the card. It isn't specific to ${escapeHtml(data.deck.archetype)}.</p>
            <ul class="sc-cards">${view.answers.map(a => answerHtml(a, data.deck, view.showHits)).join('')}</ul>`;
    }

    // Keep in step with scripts/build-side-deck-counters.js, which does the counting and matching
    function howHtml(deck) {
        const name = escapeHtml(deck.archetype);
        return `
            <details class="sc-how">
                <summary>How this works</summary>
                <h4>Recent popularity</h4>
                <p>This is the share of Side Decks from the last four weeks that run at least one copy of a card. They come from lists that placed at TCG tournaments, as posted on <a href="${LISTS_URL}" target="_blank" rel="noopener">YGOProDeck</a>, and are counted again every Sunday.</p>
                <p>A list doesn't say which matchup a card was for, so the percentages are the same on every page.</p>
                <p>"Up from" and "down from" compare with the weeks before.</p>
                <h4>The cards</h4>
                <p>The official card text of the ${name} test deck shows what it relies on, such as searching or the GY, compared with the other test decks on this site. The cards here stop those things.</p>
                <h4>The order</h4>
                <p>Cards that stop what ${name} relies on most come first. Cards that more players side move up.</p>
            </details>`;
    }

    function render(body, data) {
        body.innerHTML = `
            <div class="sc-side">
                <h2 id="sc-title">Counters</h2>
                <p class="sc-sub">What to side against ${escapeHtml(data.deck.archetype)}</p>
                <div class="sc-groups">
                    ${data.views.map((view, i) => `<button type="button" class="sc-group" data-sc-view="${i}" aria-pressed="${i === 0}"><span>${escapeHtml(view.label)}</span>${view.total ? `<small>${plural(view.total, 'card', 'cards')}</small>` : ''}</button>`).join('')}
                </div>
                <p class="sc-source">${escapeHtml(data.source)}</p>
                ${howHtml(data.deck)}
            </div>
            <div class="sc-main">
                <div class="sc-view" aria-live="polite">${viewHtml(data, 0)}</div>
                ${data.general.length ? `<p class="sc-general"><strong>Good against any deck:</strong> ${data.general.map(c => `<button type="button" class="sc-inline" data-sc-card="${escapeHtml(c.name)}">${escapeHtml(c.name)}</button> (${c.now}%)`).join(', ')}</p>` : ''}
            </div>`;
        body.onclick = event => {
            const button = event.target.closest('[data-sc-view]');
            if (!button) return;
            body.querySelectorAll('[data-sc-view]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
            body.querySelector('.sc-view').innerHTML = viewHtml(data, Number(button.dataset.scView));
        };
    }

    function message(body, archetype, text) {
        body.onclick = null;
        body.innerHTML = `<div class="sc-side"><h2 id="sc-title">Counters</h2><p class="sc-sub">What to side against ${escapeHtml(archetype)}</p><p class="sc-message" role="status">${escapeHtml(text)}</p></div>`;
    }

    // ---- Pop-up ----

    let overlay = null;
    let shown = null;
    let opener = null;
    let hashBefore = '';

    const FOCUSABLE = 'a[href], button:not([disabled]):not([tabindex="-1"])';

    const cssReady = new Promise(resolve => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = CSS_URL;
        link.onload = link.onerror = resolve;
        document.head.appendChild(link);
        setTimeout(resolve, 2000);
    });

    // card-loader's card pop-up opens on top of this one
    function cardPopupOpen() {
        const popup = document.getElementById('shared-card-popup');
        return !!popup && popup.style.display !== 'none' && getComputedStyle(popup).display !== 'none' && popup.style.pointerEvents !== 'none';
    }

    // The page's own title colour, when it reads well on the dark panel
    function accentColor() {
        const title = document.querySelector('.lore-archive h2');
        const rgb = title && getComputedStyle(title).color.match(/[\d.]+/g);
        if (!rgb) return '';
        const [r, g, b] = rgb.slice(0, 3).map(v => {
            const c = v / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b >= 0.2 ? `rgb(${rgb.slice(0, 3).join(', ')})` : '';
    }

    function close() {
        if (!overlay || overlay.hidden) return;
        overlay.hidden = true;
        document.documentElement.classList.remove('sc-open');
        if (location.hash === HASH) history.replaceState(null, '', hashBefore || location.pathname + location.search);
        // The bar may have been redrawn since
        const target = opener && opener.isConnected ? opener : document.querySelector('[data-counters-open]');
        if (target) target.focus();
    }

    function ensureOverlay() {
        if (overlay) return overlay;
        overlay = document.createElement('div');
        overlay.className = 'sc-overlay';
        overlay.hidden = true;
        overlay.innerHTML = `
            <div class="sc-dialog" role="dialog" aria-modal="true" aria-labelledby="sc-title" data-pcs-skip data-glossary-skip>
                <button type="button" class="sc-close" aria-label="Close the counters"><i class="fas fa-times" aria-hidden="true"></i></button>
                <div class="sc-body"></div>
            </div>`;
        const accent = accentColor();
        if (accent) overlay.style.setProperty('--sc-accent', accent);
        document.body.appendChild(overlay);

        overlay.addEventListener('click', event => {
            const card = event.target.closest('[data-sc-card]');
            if (card && window.CardLoader && window.CardLoader.showPopupByName) {
                window.CardLoader.showPopupByName(card.dataset.scCard, event);
                return;
            }
            if (event.target.closest('.sc-close')) close();
            // A click beside the panel closes the card pop-up first
            else if (event.target === overlay && !cardPopupOpen()) close();
        });
        overlay.addEventListener('error', event => {
            const img = event.target;
            if (img.tagName !== 'IMG' || img.dataset.fallback) return;
            img.dataset.fallback = '1';
            img.src = `https://images.ygoprodeck.com/images/cards/${img.dataset.passcode}.jpg`;
        }, true);
        // Capture: card-loader closes its card pop-up on the same Escape
        document.addEventListener('keydown', event => {
            if (overlay.hidden) return;
            if (event.key === 'Escape') {
                if (!cardPopupOpen()) close();
            } else if (event.key === 'Tab' && !cardPopupOpen()) {
                const items = [...overlay.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
                const first = items[0], last = items[items.length - 1];
                const outside = !overlay.contains(document.activeElement);
                if (event.shiftKey && (outside || document.activeElement === first)) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && (outside || document.activeElement === last)) {
                    event.preventDefault();
                    first.focus();
                }
            }
        }, true);
        return overlay;
    }

    async function open(archetype, trigger) {
        opener = trigger || document.activeElement;
        const root = ensureOverlay();
        const body = root.querySelector('.sc-body');
        if (shown !== archetype) {
            shown = archetype;
            message(body, archetype, 'Loading…');
            loadDeck(archetype)
                .then(data => { if (shown === archetype) render(body, data); })
                .catch(error => {
                    console.error('[SideCounters]', error);
                    if (shown !== archetype) return;
                    shown = null;
                    message(body, archetype, error.status === 404
                        ? `There are no counters for ${archetype} yet. They are worked out every Sunday.`
                        : 'The counters didn\'t load. Check your connection, close this and try again.');
                });
        }
        await cssReady;
        if (location.hash !== HASH) {
            hashBefore = location.hash;
            history.replaceState(null, '', HASH);
        }
        root.hidden = false;
        root.scrollTop = 0;
        document.documentElement.classList.add('sc-open');
        root.querySelector('.sc-close').focus();
    }

    return { open, close };
})();
