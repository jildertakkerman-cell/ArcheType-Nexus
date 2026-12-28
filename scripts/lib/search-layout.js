// scripts/lib/search-layout.js
// Where the stars of the Search map stand. Used by scripts/build-search-links.js.
//
// Linked archetypes pull together, all push apart, in a flat disc like a galaxy. The archetypes without links end up
// in a ring around the others; there each one moves round towards the archetypes most like it, so the ring has a place
// for Dragons, one for Machines and so on. That pull never goes inwards and never moves a linked archetype: in the
// middle of the map, close still means linked.
//
// A star starts at a place that follows from its Type and its name, not from its number in the list, so a new
// archetype hardly moves the others.
'use strict';

const ROUNDS = 500;
const ALIKE = 4;            // each star is drawn to this many others that are like it
const LEAST_ALIKE = .45;    // and only when they're at least this much alike, of about 1.6
const FEW_DECKS = 8;        // a card in more test decks than this is a staple: it doesn't make two decks alike
const RING = 55;            // about where the ring forms

// Round the ring, with Types that often go together side by side. A Type that isn't here starts anywhere.
const TYPES = ['Aqua', 'Fish', 'Sea Serpent', 'Reptile', 'Dinosaur', 'Dragon', 'Wyrm', 'Thunder', 'Winged Beast', 'Insect', 'Plant', 'Beast',
    'Beast-Warrior', 'Warrior', 'Fairy', 'Spellcaster', 'Illusion', 'Fiend', 'Zombie', 'Pyro', 'Rock', 'Machine', 'Cyberse', 'Psychic'];

/** A number from 0 to 1 that's always the same for the same text. */
function fixed(text) {
    let h = 2166136261;
    for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** How the monsters are spread over Types or Attributes: { Dragon: .9, Wyrm: .4 }, as a vector of length 1. */
function spread(cards, key) {
    const parts = {};
    cards.forEach(c => { if (c[key]) parts[c[key]] = (parts[c[key]] || 0) + 1; });
    const length = Math.hypot(...Object.values(parts)) || 1;
    Object.keys(parts).forEach(k => { parts[k] /= length; });
    return parts;
}
const overlap = (a, b) => Object.keys(a).reduce((sum, k) => sum + a[k] * (b[k] || 0), 0);
const mainOf = parts => Object.entries(parts).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(p => p[0])[0] || '';

/**
 * The archetypes each one is most like: [{ a, b, weight }]. They share a Type, and then an Attribute, or their test
 * decks play the same cards; the fewer decks play such a card, the more it counts.
 */
function findAlike(stars, traits, cards, decks) {
    const starOfDeck = new Map();
    stars.forEach((star, i) => { if (decks.includes(star.name)) starOfDeck.set(decks.indexOf(star.name), i); });
    const shared = new Map();
    const key = (i, j) => (i < j ? `${i} ${j}` : `${j} ${i}`);
    for (const c of cards) {
        if (c.decks.length < 2 || c.decks.length > FEW_DECKS) continue;
        const players = c.decks.filter(d => starOfDeck.has(d)).map(d => starOfDeck.get(d));
        players.forEach((i, n) => players.slice(n + 1).forEach(j => shared.set(key(i, j), (shared.get(key(i, j)) || 0) + 1 / (c.decks.length - 1))));
    }
    const likeness = (i, j) => overlap(traits[i].types, traits[j].types) * (.65 + .35 * overlap(traits[i].attributes, traits[j].attributes))
        + .6 * Math.min(1, (shared.get(key(i, j)) || 0) / 3);
    return stars.flatMap((star, a) => stars.map((other, b) => ({ a, b, weight: a === b ? 0 : likeness(a, b) }))
        .filter(e => e.weight > LEAST_ALIKE)
        .sort((x, y) => y.weight - x.weight || (stars[x.b].slug < stars[y.b].slug ? -1 : 1))
        .slice(0, ALIKE));
}

/**
 * Places the stars, [{ name, slug, cards }], given the links between them, [{ a, b, weight }]. Returns [x, y, z] per
 * star, in a ball with a radius of 1000.
 */
function layOut(stars, arcs, cards, decks) {
    const traits = stars.map(star => ({ types: spread(star.cards, 'type'), attributes: spread(star.cards, 'attribute') }));
    const degree = new Array(stars.length).fill(0);
    arcs.forEach(e => { degree[e.a]++; degree[e.b]++; });
    const alike = findAlike(stars, traits, cards, decks).filter(e => !degree[e.a] || !degree[e.b]);

    const at = stars.map(({ slug }, i) => {
        const sector = TYPES.indexOf(mainOf(traits[i].types));
        const turn = (sector < 0 ? fixed(slug) : (sector + fixed(slug)) / TYPES.length) * 2 * Math.PI;
        const r = degree[i] ? 30 * Math.sqrt(fixed(`${slug} r`)) + 4 : RING + (fixed(`${slug} r`) - .5) * 12;
        return [Math.cos(turn) * r, (fixed(`${slug} y`) - .5) * 16, Math.sin(turn) * r];
    });
    for (let round = 0; round < ROUNDS; round++) {
        const heat = 3 * (.9 * (1 - round / ROUNDS) + .03);
        const force = at.map(() => [0, 0, 0]);
        const pull = (i, j, d, f) => { for (let k = 0; k < 3; k++) { force[i][k] += d[k] * f; force[j][k] -= d[k] * f; } };
        const between = (i, j) => [at[j][0] - at[i][0], at[j][1] - at[i][1], at[j][2] - at[i][2]];
        for (let i = 0; i < at.length; i++) {
            for (let j = i + 1; j < at.length; j++) {
                const d = between(i, j);
                pull(i, j, d, -16 / (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] + .05));
            }
        }
        for (const e of arcs) {
            const d = between(e.a, e.b);
            const length = Math.hypot(...d) || 1;
            pull(e.a, e.b, d, .22 * Math.min(1.6, .6 + e.weight * .12) * (length - 5) / length / Math.sqrt(Math.max(1, Math.min(degree[e.a], degree[e.b]))));
        }
        for (const e of alike) {
            const d = between(e.a, e.b);
            const length = Math.hypot(...d) || 1;
            const f = .12 * e.weight * Math.max(0, length - 5) / length;
            /** Moves a star without links round the ring and up or down, not in or out. */
            const slide = (i, way) => {
                if (degree[i]) return;
                const [x, , z] = at[i], r = Math.hypot(x, z) || 1;
                const along = (d[2] * x - d[0] * z) / r * f * way;
                force[i][0] -= z / r * along;
                force[i][1] += d[1] * f * way;
                force[i][2] += x / r * along;
            };
            slide(e.a, 1);
            slide(e.b, -1);
        }
        at.forEach((p, i) => {
            const f = [force[i][0] - p[0] * .035, force[i][1] - p[1] * .112, force[i][2] - p[2] * .035];
            const size = Math.hypot(...f) || 1;
            for (let k = 0; k < 3; k++) p[k] += f[k] * Math.min(size, heat) / size;
        });
    }
    const radius = Math.max(...at.map(p => Math.hypot(...p)));
    return at.map(p => p.map(v => Math.round(v / radius * 1000)));
}

module.exports = { layOut };
