// scripts/lib/search-wide.js
// The very wide searches of the Search map: "add 1 Field Spell from your Deck to your hand" gets well over 300 cards, and so
// leads to more than 200 archetypes. scripts/build-search-paths.js marks the paths that end with one, for an entry of their
// own: "Any Field Spell". Paths over a card of HUBS get one as well: "Via Polymerization".
'use strict';

const VERY_WIDE = 40;       // a search that finds more cards than this, and doesn't name them: those that aren't strict on the big map
const SPREAD = 20;          // one that does name them, but with cards in so many archetypes: "Fusion" Spell has 37, "Archfiend" 14
const WIDEST = 80;          // of two of them, one that finds fewer cards than this goes first
// Cards of no archetype that a path only goes over, to another card each time: any Fusion Monster, or any of the materials
const HUBS = [24094653, 6498706]; // Polymerization, Fusion Deployment

/** What a search looks for, in the words that go after "any": "1 Field Spell Card" is "Field Spell". */
function nounOf(want) {
    const text = want.replace(/~/g, ' or ').replace(/(\d+) or (?=\d+ or \d)/g, '$1, ').replace(/,? ?\(?(?:except|but not|other than|with a different (?:original )?name|whose name)\b.*$/i, '')
        .replace(/^\s*(?:up to )?(?:\d+|an?|any)\s+(?:of (?:the|your) )?/i, '').replace(/-Type\b/g, '').replace(/ (?:mentioned on (?:that|the) card|in (?:face-up )?(?:Attack|Defense) Position)\b/gi, '').replace(/\b(Spell|Trap) Cards?\b/g, '$1')
        .replace(/\b(monster|Monster|Spell|Trap|Tuner|Material)s\b/g, '$1').replace(/[\s,]+$/, '').replace(/\s+/g, ' ').trim();
    return /\b(?:monster|Spell|Trap|Tuner|Material|card)\b/i.test(text) ? text : `${text} monster`;
}

/**
 * links is what readLinks() returned, homesOf gives the archetypes of a card. It returns two functions of a card and one
 * that it finds. wideOf gives what the search looks for; '' when it isn't a very wide one, or when a narrower search of
 * that card finds it too. levelOf gives how wide it is: 0 when it isn't, 1, or 2 for the widest.
 */
function wideFinder({ out }, homesOf) {
    const known = new Map();
    const spreadOf = finds => new Set([...finds].flatMap(homesOf)).size;
    const searchesOf = card => {
        if (!known.has(card)) {
            const searches = new Map();
            (out.get(card) || []).forEach(l => {
                const key = `${l.kind} ${l.want || l.say}`;
                if (!searches.has(key)) searches.set(key, { named: false, want: l.want || '', of: l.of, finds: new Set() });
                const search = searches.get(key);
                search.finds.add(l.to);
                search.named = search.named || l.named;
            });
            known.set(card, [...searches.values()].map(s => {
                const size = Math.max(s.of, s.finds.size);
                return { ...s, size, isWide: !!s.want && size > VERY_WIDE && (!s.named || spreadOf(s.finds) >= SPREAD) };
            }));
        }
        return known.get(card);
    };
    const wideOnes = (from, to) => {
        const its = searchesOf(from).filter(s => s.finds.has(to));
        return its.every(s => s.isWide) ? its.sort((a, b) => a.size - b.size) : [];
    };
    return {
        wideOf(from, to) {
            const [search] = wideOnes(from, to);
            return search ? nounOf(search.want) : '';
        },
        levelOf(from, to) {
            const [search] = wideOnes(from, to);
            return !search ? 0 : search.size > WIDEST ? 2 : 1;
        }
    };
}

module.exports = { wideFinder, nounOf, HUBS, VERY_WIDE };
