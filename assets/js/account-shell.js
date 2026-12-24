/**
 * What My account (my-replays.js) and its Admin page (admin.js) share: icons,
 * dates, deck emblems, the user's name and picture, and the message in the corner.
 * Styles: assets/css/my-account.css.
 *
 * Needs text-utils.js and archetypes-index.js.
 */
window.AccountShell = (function () {
    'use strict';

    const esc = window.escapeHtml;
    const INDEX = Array.isArray(window.ARCHETYPES_INDEX) ? window.ARCHETYPES_INDEX : [];

    // Every page has the symbols it uses in the <svg> at its top
    const icon = (name, more = '') => `<svg class="ac-icon ${more}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
    const same = s => String(s ?? '').trim().toLowerCase();

    function shortDate(iso) {
        const d = new Date(iso);
        if (!iso || isNaN(d)) return '';
        const year = d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
        return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year });
    }

    const monthYear = iso => new Date(iso).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });

    let toastTimer = 0;
    function say(text, isError = false) {
        const toast = document.getElementById('ac-toast');
        toast.textContent = text;
        toast.classList.toggle('is-error', isError);
        toast.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toast.hidden = true; }, isError ? 9000 : 4500);
    }

    // ------------------------------------------------------------------
    // Decks
    // ------------------------------------------------------------------

    // Names in the database drift from page names ("Swamp" and "of the Swamp",
    // "Snake-Eye" and "Snake-Eyes"): exact first, then letters and digits only,
    // then one name inside the other, and only when that fits a single page.
    const letters = s => same(s).replace(/[^a-z0-9]/g, '');
    const pages = INDEX.filter(a => a.name && a.filepath).map(a => ({ ...a, lower: same(a.name), norm: letters(a.name) }));
    const foundPages = new Map();

    function deckPage(name) {
        const lower = same(name);
        if (!lower) return null;
        if (!foundPages.has(lower)) foundPages.set(lower, lookUp(lower));
        return foundPages.get(lower);
    }

    function lookUp(lower) {
        const norm = letters(lower);
        const exact = pages.find(p => p.lower === lower) || (norm.length >= 3 && pages.find(p => p.norm === norm));
        if (exact) return exact;
        if (norm.length < 3) return null;
        const near = pages.filter(p => p.norm.startsWith(norm) || p.norm.endsWith(norm)
            || (p.norm.length >= 5 && norm.startsWith(p.norm)));
        return near.length === 1 ? near[0] : null;
    }

    const urlOf = path => `../${path.split('/').map(encodeURIComponent).join('/')}`;
    const deckUrl = name => (deckPage(name) ? urlOf(deckPage(name).filepath) : '');

    function emblem(name, size = 32) {
        const page = deckPage(name);
        return page?.iconPath
            ? `<img class="ac-emblem" style="--s:${size}px" src="${esc(urlOf(page.iconPath))}" alt="" width="${size}" height="${size}" loading="lazy" decoding="async">`
            : letterEmblem(name, size);
    }

    const letterEmblem = (name, size) => `<span class="ac-emblem is-letter" style="--s:${size}px" aria-hidden="true">${esc((name || '?').trim().charAt(0).toUpperCase())}</span>`;

    // "card-the-kashtira-of-dawn" is "The Kashtira of Dawn", unless the writer gave it a title
    function sectionTitle(row) {
        if (row.title) return row.title;
        const words = String(row.sectionkey || 'section').replace(/^card-/, '').replace(/[-_]+/g, ' ').trim();
        return /^card-/.test(row.sectionkey || '')
            ? words.replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/\b(Of|The|And|In|With|From|To)\b/g, w => w.toLowerCase()).replace(/^./, c => c.toUpperCase())
            : words.replace(/^./, c => c.toUpperCase());
    }

    // ------------------------------------------------------------------
    // The user
    // ------------------------------------------------------------------

    const ownPicture = user => user.user_metadata?.avatar_url || user.user_metadata?.picture || '';

    function nameOf(user, profile) {
        const m = user.user_metadata || {};
        return profile?.displayname || m.full_name || m.name || m.user_name || 'Duelist';
    }

    /** Their favourite deck's emblem when they chose that, else their own picture, else a letter */
    function picture(user, profile, size, { useDeck = profile?.usearchetypeavatar, deck = profile?.favorite?.archetypename } = {}) {
        if (useDeck && deck) return emblem(deck, size);
        return ownPicture(user)
            ? `<img class="ac-emblem" style="--s:${size}px" src="${esc(ownPicture(user))}" alt="" width="${size}" height="${size}" referrerpolicy="no-referrer">`
            : letterEmblem(nameOf(user, profile), size);
    }

    /** Fills in who is signed in, at the top of the menu and in the bar on phones */
    function drawUser(user, profile) {
        const name = esc(nameOf(user, profile));
        const since = user.created_at ? `Since ${monthYear(user.created_at)}` : '';
        document.getElementById('ac-user').innerHTML = `${picture(user, profile, 44)}<span><strong>${name}</strong><span class="ac-faint">${since}</span></span>`;
        document.getElementById('ac-bar-user').innerHTML = `${picture(user, profile, 36)}<strong>${name}</strong>`;
    }

    return {
        icon, same, shortDate, monthYear, say,
        deckPage, deckUrl, emblem, sectionTitle,
        ownPicture, nameOf, picture, drawUser,
    };
})();
