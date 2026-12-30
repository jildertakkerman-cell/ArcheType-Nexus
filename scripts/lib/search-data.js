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
        forbidden: !!r[11] && r[11][0] === FORBIDDEN, roles: r[10], archetypes: r[15], decks: r[16], tops: r[18], tcg: r[13], text: texts[r[0]] || ''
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

/**
 * The cards that a step from one card to another may need in the Deck (or Extra Deck) besides the one it gets, the likely
 * ones first. `links` is what readLinks() returned for the cards.
 *   - "send 1 Ritual Spell from your Deck to the GY; add 1 Ritual Monster mentioned on that card": what the first card also
 *     finds and that mentions the second one, or the other way round
 *   - "reveal 1 Fusion Monster, then send 1 of the Fusion Materials listed on that card": the Fusion Monsters that list it
 *   - "add 1 "Polymerization" and 1 "Edge Imp" monster": the most played card of each other search, and of the same one
 *     when it takes more than one card
 */
function partnerFinder(cards, { out }) {
    const MOST = 5;
    const quotes = new Map(cards.map(c => [c, new Set([...c.text.matchAll(/["“]([^"”]+)["”]/g)].map(m => plain(m[1])))]));
    const listing = new Map(); // a card's name -> the Extra Deck monsters that name it
    cards.filter(c => c.kind >= 3 && c.kind <= 6).forEach(c => quotes.get(c).forEach(name => push(listing, name, c)));
    const best = list => list.sort((a, b) => b.tops - a.tops || a.id - b.id);
    const ON_EXTRA = /\bExtra Deck\b[^.]*\b(?:mentioned|listed|written) on (?:that|it|the)\b/i;
    return (from, to) => {
        const links = (out.get(from) || []).filter(l => !l.to.forbidden && l.to !== from && l.to !== to), searchOf = l => `${l.kind}|${l.want || l.say}`;
        const own = (out.get(from) || []).filter(l => l.to === to), found = [...new Set(links.map(l => l.to))];
        const kin = best(found.filter(c => quotes.get(c).has(to.plain) || quotes.get(to).has(c.plain))).slice(0, MOST);
        const extra = ON_EXTRA.test(from.text) ? best((listing.get(to.plain) || []).filter(c => !c.forbidden)).slice(0, MOST) : [];
        const searches = new Map(), mine = new Set(own.map(searchOf));
        links.forEach(l => push(searches, searchOf(l), l));
        const others = [...searches].filter(([search, list]) => !mine.has(search) || /\b(?:[2-9]|both)\b(?! or (?:less|lower|more|higher))/.test(list[0].say.replace(/\bLevel \d+|\d+ (?:ATK|DEF)/g, '')))
            .map(([, list]) => best(list.map(l => l.to).filter(c => c !== to))[0]);
        return [...new Set([...kin, ...extra, ...others])].slice(0, 2 * MOST);
    };
}

/**
 * Monsters that a Fusion Monster's materials may be, the most played ones: a few for each of those that its text asks
 * for ("1 "Shaddoll" monster + 1 LIGHT monster"). Whether it can be made of them is for the duel engine to say
 * (materials() in route-player.mjs). `engine` is the content of search-links-engine.json.
 */
function materialFinder(cards, engine) {
    const KINDS = ['Normal', 'Effect', 'Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link'];
    const short = name => plain(name).replace(/ /g, ''), sets = new Map([...readSets(engine).names].map(([name, ids]) => [short(name), ids])); // "D/D" is "dd" there
    const monsters = cards.filter(c => c.kind <= 6 && !c.forbidden).sort((a, b) => (a.kind > 2) - (b.kind > 2) || b.tops - a.tops || a.id - b.id);
    const byName = new Map(monsters.map(c => [c.plain, c])), types = [...new Set(monsters.map(c => c.type))].filter(Boolean);
    const has = (text, word) => new RegExp(`(?:^|[^\\w-])${word}(?![\\w-])`).test(text);
    return card => {
        const line = card.text.replace(/^[^]*\[ ?Monster Effect ?\]\s*/, '').split('\n')[0];
        return line.split(/ \+ |, or | or (?=1 )/).flatMap(part => {
            const quotes = [...part.matchAll(/["“]([^"”]+)["”]/g)].map(m => plain(m[1])), rest = part.replace(/["“][^"”]+["”]/g, '""').replace(/-Type\b/g, '');
            const named = quotes.map(name => byName.get(name)).filter(c => c && c !== card);
            if (named.length && !/\bmonsters?\b/.test(rest)) return named.flatMap(c => [c, c, c]);
            const attributes = ['EARTH', 'WATER', 'FIRE', 'WIND', 'LIGHT', 'DARK', 'DIVINE'].filter(a => has(rest, a)), ofType = types.filter(t => has(rest, t));
            const kinds = KINDS.filter(k => has(rest, `${k}(?: Pendulum| Tuner)? [Mm]onsters?`)).map(k => KINDS.indexOf(k)), traits = ['Pendulum', 'Tuner', 'Gemini', 'Toon', 'Spirit', 'Union', 'Flip'].filter(t => has(rest, t));
            const [, level, more] = /\bLevel (\d+)(?: or \d+)?(?: or (higher|lower))?/.exec(rest) || [], [, atk, less] = /\b(\d{3,4}) or (more|less) ATK/.exec(rest) || [];
            const fits = c => (!attributes.length || attributes.includes(c.attribute)) && (!ofType.length || ofType.includes(c.type)) && (!kinds.length || kinds.includes(c.kind))
                && traits.every(t => c.subtypes.includes(t)) && (!level || (c.kind < 5 && (more === 'higher' ? c.level >= level : more === 'lower' ? c.level <= level : c.level === Number(level))))
                && (!atk || (less === 'more' ? c.atk >= atk : c.atk <= atk)) && (!quotes.length || quotes.some(q => (/\bmentions?\b/.test(rest) ? plain(c.text).includes(q) : sets.has(short(q)) ? sets.get(short(q)).has(c.id) : c.plain.includes(q))));
            const good = monsters.filter(c => c !== card && fits(c)), most = Number((/^\d/.exec(part.trim()) || [1])[0]) + 1; // more would take the engine forever
            const different = [];
            if (/\bdifferent\b/.test(line)) good.forEach(c => { if (!different.some(d => d.attribute === c.attribute)) different.push(c); });
            if (/\bsame name\b/.test(part)) return good.slice(0, 1).flatMap(c => [c, c]);
            const same = /\bsame\b/.test(part) ? good.filter(c => c.attribute === good[0].attribute && (/\bdifferent Levels?\b/.test(part) ? c.level !== good[0].level : c.type === good[0].type)) : [];
            return [...named, ...new Set([...good.slice(0, most), ...different.slice(0, most), ...same.slice(0, most)])];
        });
    };
}

/**
 * The cards of a certain name that a text wants on the field: "if you control a "Regenesis" monster", "while "Umi" is on
 * the field", "target 1 "Gusto" monster you control". Returns, per card, [{ say: 'a "Regenesis" monster on your field',
 * fields: [passcodes to put there, the same for a second try] }]. Whether that helps is for the duel engine to say (check()
 * in route-player.mjs), so the ones chosen are those with the least text: they get in the way the least. `engine` is the
 * content of search-links-engine.json.
 *
 * A Spell that it wants without a name is here too, with `spell`, where it has to be: 'hand' ("send 1 Spell from your hand to
 * the GY") or 'field' ("destroy as many cards in the Field Zones as possible"). Unlike the others it's never a material.
 */
function namedFinder(cards, engine) {
    const MOST = 3, TRIES = 2;
    const { family } = reader(cards, readSets(engine)), byName = new Map(cards.map(c => [c.plain, c]));
    const KINDS = ['Normal', 'Effect', 'Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link'], TRAITS = ['Pendulum', 'Tuner', 'Gemini', 'Toon', 'Spirit', 'Union', 'Flip'];
    const types = [...new Set(cards.filter(c => c.kind <= 6).map(c => c.type))].filter(Boolean);
    const Q = '["\u201c][^"\u201d]+["\u201d]', WORD = '(?:Level|Rank|Link|\\d+|or|higher|lower|more|less|face-up|non-[A-Z][\\w-]*|[A-Z][\\w-]*)';
    const NOUN = `(?:${WORD} ){0,6}${Q}(?:(?:,| or|, or) (?:an? )?${Q})*(?: (?!or |and )${WORD}){0,4}(?: (?:[Mm]onsters?|[Cc]ards?|Spells?|Traps?|Spells?\/Traps?)(?: Cards?)?)?`;
    const FORMS = [
        new RegExp(`\\byou control (an?|another|\\d+(?: or more)?|)\\s?(${NOUN})`, 'g'),
        new RegExp(`\\b(an?|another|other|\\d+)\\s(?:face-up )?(${NOUN})(?: with different names)? (?:you control|on (?:the|your) field)`, 'g'),
        new RegExp(`()(${Q}) (?:is|are) (?:on the field|(?:face-up )?in (?:your|the|a) [Ff]ield(?: Zone)?)`, 'g')
    ];
    const has = (text, word) => new RegExp(`(?:^|[^\\w-])${word}(?![\\w-])`).test(text), least = (a, b) => a.text.length - b.text.length || a.id - b.id;
    const SPELL = '(?:1|an?) (?:other )?(?:(Normal|Quick-Play|Continuous|Equip|Field|Ritual) )?Spell(?: Card)?\\b(?!\\/| (?:or|and) )';
    const IN_HAND = new RegExp(`\\bdiscard(?:ing)? ${SPELL}|\\b(?:send|reveal|banish|place|return|shuffle)(?:ing)? ${SPELL}[^.;:●]{0,40}\\bhand\\b`, 'g');
    const IN_ZONE = '(?: (?:is|are))?(?: face-up)? in (?:the|your|an?|any|either) Field Zones?\\b';
    const ON_FIELD = new RegExp(`(?<!\\bthis (?:face-up )?)\\bcards?${IN_ZONE}|\\bField Spells?(?: Cards?)?(?:${IN_ZONE}|(?: is| are)?(?: face-up)? on the field\\b| you control\\b)|\\bcontrol a (?:[^.;●"]{0,40} )?Field Spell\\b`);
    const spells = property => cards.filter(c => c.kind === 7 && !c.forbidden && c.property === property).sort(least).slice(0, TRIES + 1);
    return card => {
        const found = new Map();
        const addSpell = (say, spell, property) => found.set(say, { say, fields: spells(property).filter(c => c !== card).slice(0, TRIES).map(c => [c.id]), spell });
        FORMS.forEach(form => [...card.text.replace(/\s+/g, ' ').matchAll(form)].forEach(([, count, noun]) => {
            const rest = noun.replace(new RegExp(Q, 'g'), ' '), names = [...noun.matchAll(new RegExp(Q, 'g'))].map(m => plain(m[0]));
            const n = Math.max(1, Number.parseInt(count, 10) || 1), exact = !/\b(?:monsters?|cards?|Spells?|Traps?)\b/i.test(rest);
            if (n > MOST || /^or more\b/.test(noun)) return;
            const spell = /\bSpells?\b/.test(rest), trap = /\bTraps?\b/.test(rest), stays = c => c.kind <= 6 || ['Continuous', 'Field'].includes(c.property);
            const kinds = KINDS.flatMap((k, i) => (has(rest, k) ? [i] : [])), attributes = ['EARTH', 'WATER', 'FIRE', 'WIND', 'LIGHT', 'DARK', 'DIVINE'].filter(a => has(rest, a));
            const ofType = types.filter(t => has(rest, t)), traits = TRAITS.filter(t => has(rest, t)), [, level, more] = /\bLevel (\d+)(?: or (higher|lower))?/.exec(rest) || [];
            const fits = c => (!/\bmonsters?\b/i.test(rest) || c.kind <= 6) && (!(spell || trap) || (spell && c.kind === 7) || (trap && c.kind === 8)) && (!kinds.length || kinds.includes(c.kind))
                && (!attributes.length || attributes.includes(c.attribute)) && (!ofType.length || ofType.includes(c.type)) && traits.every(t => c.subtypes.includes(t))
                && (!level || (c.kind < 5 && (more === 'higher' ? c.level >= level : more === 'lower' ? c.level > 0 && c.level <= level : c.level === Number(level))));
            const all = (exact ? names.map(name => byName.get(name)).filter(Boolean) : cards.filter(c => names.some(name => family(name).has(c.id)) && fits(c)))
                .filter(c => c !== card && stays(c)).sort((a, b) => (a.kind > 6) - (b.kind > 6) || least(a, b));
            const fields = Array.from({ length: TRIES }, (_, i) => all.slice(i * n, (i + 1) * n)).filter(list => list.length === n).map(list => list.map(c => c.id));
            if (!fields.length) return;
            const quote = noun.replace(/["\u201c]([^"\u201d]+)["\u201d]/g, '"$1"').replace(/\bface-up /g, '').trim(), other = /^(?:another|other)$/.test(count);
            const what = exact ? [...noun.matchAll(new RegExp(Q, 'g'))].map(m => `"${m[0].slice(1, -1)}"`).join(' or ') : n > 1 ? quote : quote.replace(/s$/, '');
            const say = `${exact ? '' : n > 1 ? `${n} ` : other ? 'another ' : /^[AEIOU]/.test(what.replace(/^"/, '')) ? 'an ' : 'a '}${what} on your field`;
            if (!found.has(say)) found.set(say, { say, fields });
        }));
        const unnamed = card.text.replace(/\s+/g, ' ').replace(new RegExp(Q, 'g'), '""');
        [...unnamed.matchAll(IN_HAND)].map(m => m[1] || m[2] || '').forEach(property => addSpell(`1 other ${property && `${property} `}Spell in hand`, 'hand', property || 'Normal'));
        if (ON_FIELD.test(unnamed)) addSpell('a Field Spell on your field', 'field', 'Field');
        return [...found.values()];
    };
}

/**
 * The routes in search-routes.json, which scripts/probe-search-routes.mjs writes and explains. Calls
 * seen(passcodes, verdict, late) for each; verdict is '' when it doesn't work, and readVerdict() reads it.
 */
function eachRoute(routes, seen) {
    Object.entries(routes).forEach(([target, ways]) => Object.entries(ways).forEach(([between, firsts]) => {
        const rest = [...(between ? between.split(' ') : []), target].map(Number);
        firsts.split(' ').forEach(first => {
            const [, id, verdict = '', late] = /^(\d+)(?:=(\w+(?:\+\d+)*))?(\?)?$/.exec(first);
            seen([Number(id), ...rest], verdict, !!late);
        });
    }));
}

/** "0hf+12345678": { need: a place in "needs", landed: per card where it went, partners: passcodes it needs in the Deck }. */
function readVerdict(verdict) {
    const [first, ...partners] = verdict.split('+'), [, need, landed] = /^(\d+)(\w*)$/.exec(first);
    return { need: Number(need), landed, partners: partners.map(Number) };
}

/** "lacks" of search-routes.json: per route that ends with an Extra Deck monster the passcodes it doesn't get there. */
function readLacks(lacks) {
    const all = new Map();
    Object.entries(lacks).forEach(([id, lists]) => Object.entries(lists).forEach(([cards, routes]) => routes.split(',').forEach(route => all.set(`${route} ${id}`, cards.split(' ').map(Number)))));
    return all;
}

/**
 * Per need what's left of it for an Extra Deck monster once the cards before it make it, as a place in needs: of "a way to
 * Link Summon {0}, and 1 other card in hand" that's "1 other card in hand". -1 for the needs of other cards.
 */
const needsAfter = needs => needs.map(say => {
    const [, rest] = /^a way to \w+ Summon \{0\}(?:, and (.+))?$/.exec(say) || [];
    return /^a way to \w+ Summon/.test(say) ? needs.indexOf(rest || '') : -1;
});

module.exports = { readCards, readSets, readLinks, readJson, partnerFinder, materialFinder, namedFinder, eachRoute, readVerdict, readLacks, needsAfter, push, DATA_DIR };
