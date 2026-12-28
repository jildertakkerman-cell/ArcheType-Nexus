// scripts/lib/search-data.js
// What the Search map reads: the All cards list with its texts, and the duel engine's archetypes. Shared by
// scripts/build-search-links.js, scripts/probe-search-links.mjs and scripts/probe-search-routes.mjs, so all see the
// same cards and links.
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { plain, reader } = require('./search-links');

const DATA_DIR = path.join(__dirname, '..', '..', 'assets', 'data');
const CARDS_DIR = path.join(DATA_DIR, 'all-cards');
const FORBIDDEN = 1;

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const push = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };

function readCards() {
    const index = readJson(path.join(CARDS_DIR, 'index.json'));
    const texts = {};
    for (let i = 0; i < index.textFiles; i++) Object.assign(texts, readJson(path.join(CARDS_DIR, `text-${i}.json`)));
    // The columns are listed in scripts/build-all-cards.js (COLUMNS)
    const cards = index.cards.map(r => ({
        id: r[0], name: r[1], plain: plain(r[1]), kind: r[2], attribute: index.attributes[r[3]] || '', type: index.types[r[4]] || '',
        level: r[5], atk: r[6], def: r[7], property: index.properties[r[8]] || '',
        subtypes: r[9].map(i => index.subtypes[i]).concat(r[17] >= 0 && !r[9].some(i => index.subtypes[i] === 'Pendulum') ? 'Pendulum' : []),
        forbidden: !!r[11] && r[11][0] === FORBIDDEN, archetypes: r[15], decks: r[16], tops: r[18], tcg: r[13], text: texts[r[0]] || ''
    }));
    return { index, cards };
}

/**
 * The duel engine's archetypes: { names: Map(name -> Set(passcodes)), known: Set(passcodes it has) }.
 * `fresh` adds what the committed files don't have yet, { setcodes: { passcode: code }, archetypes: { NAME: code } }:
 * scripts/probe-search-links.mjs collects it every week.
 */
function readSets(fresh = {}) {
    const db = new DatabaseSync(path.join(DATA_DIR, 'cards.cdb'), { readOnly: true });
    const codeOf = new Map(db.prepare('SELECT id, CAST(setcode AS TEXT) AS setcode FROM datas').all().map(row => [row.id, row.setcode]));
    db.close();
    Object.entries(fresh.setcodes || {}).forEach(([id, setcode]) => codeOf.set(Number(id), setcode));
    const carriers = new Map();
    for (const [id, setcode] of codeOf) {
        for (let codes = BigInt.asUintN(64, BigInt(setcode)); codes; codes >>= 16n) {
            const code = Number(codes & 0xffffn);
            if (code) push(carriers, code, id);
        }
    }
    const names = new Map();
    const constants = fs.readFileSync(path.join(DATA_DIR, 'cardscripts', 'archetype_setcode_constants.lua'), 'utf8');
    const listed = new Map([...constants.matchAll(/^\s*SET_(\w+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/gm)].map(m => [m[1], Number(m[2])]));
    Object.entries(fresh.archetypes || {}).forEach(([name, code]) => listed.set(name, code));
    for (const [name, wanted] of listed) {
        // "Elemental HERO" (0x3008) cards are "HERO" (0x8) cards too: same family, and at least its sub-code
        const members = [...carriers].filter(([c]) => (c & 0xfff) === (wanted & 0xfff) && (c & wanted & 0xf000) === (wanted & 0xf000));
        names.set(name.toLowerCase().replace(/_/g, ' '), new Set(members.flatMap(([, ids]) => ids)));
    }
    // The engine files every "Fusion" Spell under this one; card texts mean the card or name "Fusion" as well
    names.delete('polymerization');
    // ... and "Trap Hole" cards apart from the other "Hole" cards
    if (names.has('hole') && names.has('trap hole')) names.set('hole', new Set([...names.get('hole'), ...names.get('trap hole')]));
    return { names, known: new Set(codeOf.keys()) };
}

/**
 * Every link on the map: what the card texts say, corrected by the duel engine's verdicts (`engine`, the content of
 * search-links-engine.json). { out, into: Map(card -> its links { from, to, kind, say, named, of }), total, and from
 * the text reader: treatedAs, lookingFor }.
 */
function readLinks(cards, engine) {
    const { read, treatedAs, lookingFor } = reader(cards, readSets(engine));
    const byId = new Map(cards.map(c => [c.id, c]));
    const linksFrom = card => {
        const refused = engine.refused[card.id] || {};
        const links = read(card).filter(l => !(refused[l.kind] || []).includes(l.to.id));
        const known = new Set(links.map(l => l.to.id));
        for (const [kind, say, named, ids] of engine.found[card.id] || []) {
            const targets = ids.map(id => byId.get(id)).filter(c => c && !known.has(c.id));
            targets.forEach(to => links.push({ to, kind, say, named: !!named, of: targets.length }));
        }
        return links;
    };
    const out = new Map(), into = new Map();
    let total = 0;
    for (const from of cards) {
        for (const l of linksFrom(from)) {
            const link = { from, ...l };
            push(out, from, link);
            push(into, l.to, link);
            total++;
        }
    }
    if (total < 50000) throw new Error(`only ${total} links found: the card texts or cards.cdb are incomplete`);
    return { out, into, total, treatedAs, lookingFor };
}

module.exports = { readCards, readSets, readLinks, readJson, push, DATA_DIR };
