/**
 * Card name search, shared by the All cards page (all-cards.js) and the homepage search (home-card-hits.js).
 *
 * Names and queries compare without accents, case or punctuation, and the words of a query can come in any order:
 * "blue eyes", "Blue-Eyes" and "eyes blue" all find Blue-Eyes White Dragon, "sp little" finds S:P Little Knight.
 */
window.CardNameSearch = (function () {
    'use strict';

    function plain(text) {
        return String(text == null ? '' : text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
            .replace(/[-\u2010-\u2015/]/g, ' ').replace(/[^a-z0-9 ]/g, '').replace(/ +/g, ' ').trim();
    }

    const squash = text => text.replace(/ /g, '');

    /**
     * How well a name fits the query. Takes plain() names, so a list only has to be prepared once.
     * @returns {function(string): number} 0 the whole name, 1 the name starts with it, 2 a word in the name does,
     *     3 every word of the query is in it, in any order, 4 it's in the name somewhere, -1 no match
     */
    function ranker(query) {
        const whole = plain(query);
        // A single letter ("D/D/D") has to be a whole word of the name, a longer word can be the start of one
        const words = whole.split(' ').filter(Boolean).map(word => (word.length > 1 ? ` ${word}` : ` ${word} `));
        const tight = squash(whole);
        if (!words.length) return () => -1;
        return name => {
            if (name === whole) return 0;
            if (name.startsWith(whole)) return 1;
            const from = ` ${name} `;
            if (from.includes(` ${whole}`)) return 2;
            if (words.every(word => from.includes(word))) return 3;
            return tight.length > 1 && squash(name).includes(tight) ? 4 : -1;
        };
    }

    return { plain, ranker };
})();
