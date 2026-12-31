// scripts/lib/search-data.js
// What the Search map reads: the All cards list with its texts, and the duel engine's archetypes. Shared by
// scripts/build-search-links.js, scripts/probe-search-links.mjs and scripts/probe-search-routes.mjs, so all see the
// same cards and links.
'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { plain, reader } = require('./search-links');
const { eventsIn } = require('./search-needs');

const DATA_DIR = path.join(__dirname, '..', '..', 'assets', 'data');
const CARDS_DIR = path.join(DATA_DIR, 'all-cards');
const FORBIDDEN = 1;

const ATTRIBUTES = ['EARTH', 'WATER', 'FIRE', 'WIND', 'LIGHT', 'DARK', 'DIVINE'];
const QUOTE = '["\u201c][^"\u201d]+["\u201d]';
const A_WORD = '(?:Level|Rank|Link|\\d+|or|and|higher|lower|more|less|face-up|non-[A-Z][\\w-]*|[A-Z][\\w-]*)';
/** What a text calls a card, also without a name: "Fiend monster", "Level 10 or higher monsters". */
const A_CARD = `(?:${A_WORD} ){0,6}?(?:${QUOTE}(?:(?:,| or|, or|\/) (?:an? )?${QUOTE})*(?: (?!or |and )${A_WORD}){0,4}(?: (?:[Mm]onsters?|[Cc]ards?|Spells?\\/Traps?|Spells?|Traps?|Tuners?)(?: Cards?)?)?|(?:(?:${A_WORD} ){0,6}(?:[Mm]onsters?|[Cc]ards?|Spells?\\/Traps?|Spells?|Traps?)(?: Cards?)?|Tuners?))`;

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
function partnerFinder(cards, { out }, engine) {
    const MOST = 5, costs = extraCosts(cards, engine), costOf = new Map();
    const quotes = new Map(cards.map(c => [c, new Set([...c.text.matchAll(/["“]([^"”]+)["”]/g)].map(m => plain(m[1])))]));
    const listing = new Map(); // a card's name -> the Extra Deck monsters that name it
    cards.filter(c => c.kind >= 3 && c.kind <= 6).forEach(c => quotes.get(c).forEach(name => push(listing, name, c)));
    const best = list => list.sort((a, b) => b.tops - a.tops || a.id - b.id);
    const ON_EXTRA = /\bExtra Deck\b[^.]*\b(?:mentioned|listed|written) on (?:that|it|the)\b/i;
    const countIn = say => { const [, n] = /^(?:Special Summon|\w+)(?: up to)? ([2-5])\b/i.exec(say) || (/\b1 each of\b/.test(say) ? [say, 5] : []); return n > 2 ? Number(n) : 0; };
    const find = (from, to) => {
        const links = (out.get(from) || []).filter(l => !l.to.forbidden && l.to !== from && l.to !== to), searchOf = l => `${l.kind}|${l.want || l.say}`;
        const own = (out.get(from) || []).filter(l => l.to === to), found = [...new Set(links.map(l => l.to))];
        const kin = best(found.filter(c => quotes.get(c).has(to.plain) || quotes.get(to).has(c.plain))).slice(0, MOST);
        if (!costOf.has(from)) costOf.set(from, costs(from));
        const extra = ON_EXTRA.test(from.text) ? best((listing.get(to.plain) || []).filter(c => !c.forbidden)).slice(0, MOST) : [];
        const searches = new Map(), mine = new Set(own.map(searchOf));
        links.forEach(l => push(searches, searchOf(l), l));
        const others = [...searches].filter(([search, list]) => !mine.has(search) || /\b(?:[2-9]|both)\b(?! or (?:less|lower|more|higher))/.test(list[0].say.replace(/\bLevel \d+|\d+ (?:ATK|DEF)/g, '')))
            .map(([, list]) => best(list.map(l => l.to).filter(c => c !== to))[0]);
        // "Add 3 "Sacred Beast" monsters with different names": as many as that
        const more = [...mine].flatMap(search => {
            const n = searches.has(search) ? countIn(searches.get(search)[0].say) : 0;
            return n ? best(searches.get(search).map(l => l.to)).slice(0, n - 1) : [];
        });
        return [...new Set([...kin, ...extra, ...others, ...costOf.get(from), ...more])].slice(0, 3 * MOST);
    };
    /** Which of the last two of those a card has, for the mark in search-routes.json: which cards they are changes every week. */
    find.has = card => [...(costs(card).length ? ['Extra Deck'] : []), ...((out.get(card) || []).some(l => countIn(l.say)) ? ['three'] : [])];
    return find;
}

/**
 * Reads what a text calls a card, "Level 4 or lower "Gusto" Tuner monsters", without a number before it. The function it
 * returns gives { names: the quoted ones, exact: it's a name and nothing else, kinds: of monsters, some: it says enough to tell cards apart, fits(card) }.
 */
function nounReader(cards, family) {
    const KINDS = ['Normal', 'Effect', 'Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link'], TRAITS = ['Pendulum', 'Tuner', 'Gemini', 'Toon', 'Spirit', 'Union', 'Flip'], PROPERTIES = ['Continuous', 'Quick-Play', 'Field', 'Equip', 'Counter'];
    const types = [...new Set(cards.filter(c => c.kind <= 6).map(c => c.type))].filter(Boolean).sort((a, b) => b.length - a.length);
    const has = (text, word) => new RegExp(`(?:^|[^\\w-])${word}(?![\\w-])`).test(text);
    return noun => {
        const names = [...noun.matchAll(new RegExp(QUOTE, 'g'))].map(m => plain(m[0])), rest = noun.replace(new RegExp(QUOTE, 'g'), ' ').replace(/-Type\b/g, ''), not = [...rest.matchAll(/\bnon-(\w[\w-]*)/g)].map(m => m[1]);
        const yes = rest.replace(/\bnon-\w[\w-]*/g, ' '), spell = /\bSpells?\b/.test(yes), trap = /\bTraps?\b/.test(yes), monster = /\bmonsters?\b/i.test(yes) || (/\bTuners?\b/.test(yes) && !spell);
        const kinds = KINDS.flatMap((k, i) => (has(yes, k) && (monster || i > 2) ? [i] : [])), attributes = ATTRIBUTES.filter(a => has(yes, a));
        const ofType = types.filter(t => has(yes, t)), traits = TRAITS.filter(t => has(yes, `${t}s?`)), properties = spell || trap ? PROPERTIES.filter(p => has(yes, p)) : [];
        const [, level, more] = /\b(?:Level|Rank) (\d+)(?: or (higher|lower))?/.exec(yes) || [], [, points, less, what] = /\b(\d{1,4}) or (more|less) (ATK|DEF)/.exec(yes) || [];
        const fits = c => (!monster || c.kind <= 6) && (!(spell || trap) || (spell && c.kind === 7) || (trap && c.kind === 8) || (monster && c.kind <= 6))
            && (!names.length || (exactly ? names.includes(c.plain) : names.some(name => family(name).has(c.id)))) && (!kinds.length || kinds.includes(c.kind))
            && (!attributes.length || attributes.includes(c.attribute)) && (!ofType.length || ofType.includes(c.type)) && traits.every(t => c.subtypes.includes(t)) && (!properties.length || properties.includes(c.property))
            && !not.some(w => c.type === w || c.attribute === w || c.subtypes.includes(w) || KINDS[c.kind] === w)
            && (!level || (c.kind < 6 && (more === 'higher' ? c.level >= level : more === 'lower' ? c.level > 0 && c.level <= level : c.level === Number(level))))
            && (!points || (c.kind <= 6 && (less === 'more' ? c[what.toLowerCase()] >= points : c[what.toLowerCase()] >= 0 && c[what.toLowerCase()] <= points)));
        const exactly = names.length > 0 && !/\b(?:monsters?|cards?|Spells?|Traps?|Tuners?)\b/i.test(rest);
        return { names, exact: exactly, kinds, some: !!(names.length || kinds.length || attributes.length || ofType.length || traits.length || properties.length || level || points), fits };
    };
}

/**
 * What a card has to send, banish, reveal or shuffle away from the Extra Deck for its search: "Send 1 monster from your Extra
 * Deck to the GY, then add 1 "Dogmatika" monster". The function it returns gives a few monsters for that, the most played ones.
 */
function extraCosts(cards, engine) {
    if (!engine) return () => [];
    const MOST = 3, readNoun = nounReader(cards, reader(cards, readSets(engine)).family), own = cards.filter(c => c.kind >= 3 && c.kind <= 6 && !c.forbidden);
    const COST = new RegExp(`\\b(?:[Ss]end|[Bb]anish|[Rr]eveal|[Ss]huffle|[Rr]eturn)(?:ing)? (?:up to )?(\\d+|an?|any number of|face-down)?\\s?(?:face-down )?(${A_CARD}|cards?)(?: with different names)?(?: in| from) your (?:hand, Deck,? (?:or|and\\/or) |(?:Main )?Deck(?:\\/| or )|hand (?:or|and\\/or) )?Extra Deck((?:, including an? ${A_CARD})?)`, 'g');
    const best = list => list.sort((a, b) => b.tops - a.tops || b.atk - a.atk || a.id - b.id);
    return card => [...new Set([...card.text.replace(/\s+/g, ' ').matchAll(COST)].filter(m => !/face-up/.test(m[0])).flatMap(([, count, noun, including]) => {
        const n = Math.max(1, Number.parseInt(count, 10) || 1), what = readNoun(noun), fits = own.filter(c => c !== card && what.fits(c));
        if (n > MOST) return [];
        const wanted = including ? best(fits.filter(readNoun(including.replace(/^, including an? /, '')).fits)).slice(0, 1) : [];
        // Its ATK, Level or Type can matter for what comes next, so not only the most played ones
        const strongest = [...fits].sort((a, b) => b.atk - a.atk || a.id - b.id).slice(0, 1), apart = [];
        best(fits).forEach(c => { if (apart.length < MOST + 2 && !apart.some(o => o.type === c.type || (o.level === c.level && o.kind === c.kind))) apart.push(c); });
        return [...wanted, ...best(fits).slice(0, n), ...strongest, ...apart];
    }))].slice(0, 2 * MOST);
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
 *
 * And a Trap that has to be activated: "when a Normal Trap Card is activated", "if you activate a Trap Card". On turn one
 * that takes a way to do so in the turn it's Set, such as Labrynth Cooclock. Its `spell` is 'set', and in `fields` it's
 * TRAP: any will do, so check() has one that does nothing. Two of them for a card that needs one to come to the field first.
 *
 * With `more`, as those take a lot of duels to try for every card a search finds: a card of a certain name or kind in one of
 * the other PLACES, and what has to happen to the card itself, "If this card is Tributed": EVENTS in search-needs.js. Those
 * have `act`, and in their `say` "{}" is the card. "If a "Mathmech" monster is Special Summoned" has both: OTHERS.
 */
const TRAP = 'trap', ANY = 'any'; // any: a monster that has nothing to do with it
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
    const IN_HAND = new RegExp(`\\bdiscard(?:ing)? ${SPELL}|\\b(?:send|reveal|banish|place|return|shuffle)(?:ing)? ${SPELL}[^.;:●]{0,40}\\bhand\\b|\\b[Aa]dd ${SPELL} from your hand\\b`, 'g');
    const IN_ZONE = '(?: (?:is|are))?(?: face-up)? in (?:the|your|an?|any|either) Field Zones?\\b';
    const ON_FIELD = new RegExp(`(?<!\\bthis (?:face-up )?)\\bcards?${IN_ZONE}|\\bField Spells?(?: Cards?)?(?:${IN_ZONE}|(?: is| are)?(?: face-up)? on the field\\b| you control\\b)|\\bcontrol a (?:[^.;●"]{0,40} )?Field Spell\\b`);
    const IS_ACTIVATED = /\b(?:[Ww]hen|[Ii]f)(?: you activate)? (?:an? )?(?:Set )?(Normal |[\w\/]*)Trap(?: Cards?)?(?: or effect)?(?: (?:is|was) activated\b|(?=[ ,(:]))/g;
    const readNoun = nounReader(cards, family), TWO = '2 other monsters on your field', N = '(?:other |another )?(\\d+(?: or more)?|an?|another|)\\s?(?:other )?';
    // Where else a text wants a card. A verb with "from your hand" may have more than the hand: "from your hand or field"
    const PLACES = [
        { spell: 'hand', say: 'in hand', forms: [new RegExp(`\\b(?:[Dd]iscard|[Ss]end|[Rr]eveal|[Bb]anish|[Pp]lace|[Rr]eturn|[Ss]huffle|[Tt]ribute|[Dd]estroy)(?:ing)? ${N}(${A_CARD})(?: with different names)?(?: in| from) your hand\\b`, 'g'), new RegExp(`\\b[Dd]iscard(?:ing)? (?:this card and )?${N}(${A_CARD})`, 'g')] },
        { spell: 'field', say: 'on your field', forms: [new RegExp(`\\bTribut(?:e|ing) ${N}(${A_CARD})`, 'g'), new RegExp(`\\b(?:you control|[Dd]estroy|[Tt]arget|[Rr]eturn|[Ss]end|[Bb]anish) ${N}(${A_CARD}) (?:you control|on your field)`, 'g'), new RegExp(`\\byou control ${N}(${A_CARD})`, 'g'), new RegExp(`\\b(?:[Ii]f|[Ww]hile)(?: you have)? ${N}(${A_CARD})(?: is| are)? on (?:the|your) field`, 'g')] },
        { spell: 'grave', say: 'in your GY', forms: [new RegExp(`\\b${N}(${A_CARD})(?: with different names)?(?: that (?:is|are))?(?: banished or)?(?: in| from) (?:your|either|the) (?:field,? or |hand,? or |hand, field, or |field or |hand or |banishment or )?(?:GY|Graveyard)\\b`, 'g'), new RegExp(`\\b${N}(${A_CARD}) in either player's Graveyard`, 'g')] },
        { spell: 'pzone', say: 'in your other Pendulum Zone', forms: [new RegExp(`\\b${N}(${A_CARD}) in your (?:other )?Pendulum Zone`, 'g')] },
        { spell: 'banished', say: 'that is banished', forms: [new RegExp(`\\b[Tt]arget ${N}(?:of your )?(?:banished )(${A_CARD})`, 'g'), new RegExp(`\\b[Tt]arget ${N}(?:of your )(${A_CARD})(?:,? that (?:is|are) banished)`, 'g')] },
        { spell: 'faceup', say: 'face-up in your Extra Deck', forms: [new RegExp(`\\b${N}face-up (${A_CARD})(?: in| from) your Extra Deck`, 'g')] }
    ];
    // What has to happen to another card of a certain kind. `spell` is where that is before it
    const DECK = '(?=(?:["\u201c][^"\u201d]*["\u201d]|[^."\u201c])*\\bDeck\\b)', WHEN = `\\b(?:[Ii]f|[Ww]hen) (?:an?|another) (?:face-up )?(${A_CARD}|monster ${Q})(?:\\(s\\))?`;
    const OTHERS = [
        { act: 'summonNamed', spell: 'banished', say: what => `a card effect that Special Summons ${what}`, form: new RegExp(`${WHEN} (?:is|are) (?:Normal(?:,| or) |Flip(?:,| or) )*Special Summoned\\b(?! (?:to a zone|from|by|at the))${DECK}`, 'g') },
        { act: 'normalNamed', spell: 'hand', say: what => `${what} to Normal Summon`, form: new RegExp(`${WHEN} (?:is|are) Normal Summoned\\b${DECK}`, 'g') },
        { act: 'destroyNamed', spell: 'banished', say: what => `a card effect that destroys ${what}`, form: new RegExp(`${WHEN} (?:you control |on the field )?(?:is|are) destroyed by (?:battle or )?(?:by )?(?:an? )?(?:card )?effect\\b${DECK}`, 'g') }
    ];
    const BY_ONE = new RegExp(`\\b[Tt]his card (?:is|was) (?:Normal Summoned,? or )?Special Summoned by the effect of an? (${A_CARD})${DECK}`, 'g');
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
        [...unnamed.matchAll(IN_HAND)].map(m => m[1] || m[2] || m[3] || '').forEach(property => addSpell(`1 other ${property && `${property} `}Spell in hand`, 'hand', property || 'Normal'));
        if (ON_FIELD.test(unnamed)) addSpell('a Field Spell on your field', 'field', 'Field');
        const traps = card.kind <= 6 ? [...unnamed.matchAll(IS_ACTIVATED)].filter(m => /activate/.test(m[0])) : [];
        if (traps.length) {
            const what = traps.every(m => m[1] === 'Normal ') ? 'Normal Trap' : 'Trap';
            [[`a ${what} you can activate`, [TRAP]], [`2 ${what}s you can activate`, [TRAP, TRAP]]].forEach(([say, list]) => found.set(say, { say, fields: [list], spell: 'set' }));
        }
        const events = eventsIn(card), addEvent = ({ way, say }) => found.set(say, { say, fields: [[]], act: way, more: true });
        events.filter(e => !e.isLast).forEach(addEvent);
        if (card.kind <= 2 && card.level > 6 && /\bTribute Summon/.test(card.text)) found.set(TWO, { say: TWO, fields: [[ANY, ANY]], spell: 'field', more: true });
        const text = card.text.replace(/\s+/g, ' ');
        PLACES.forEach(({ spell, say: where, forms }) => forms.forEach(form => [...text.matchAll(form)].forEach(([all, number, words]) => {
            // "Shuffle 1 Dragon monster from your GY": only what comes after the number
            const [, before = number, noun] = /^(?:(?:.*?(?<!Level|Rank|Link) )?(\d+(?: or more)?|an?) (?!or (?:lower|higher|more|less)|ATK|DEF))?(?:and |or |(?:Special )?Summon )?(.+)$/.exec(words);
            const n = Math.max(1, Number.parseInt(before, 10) || 1), { exact, some, kinds, fits } = readNoun(noun);
            // "1 FIRE monster" is in HELP, but not for the GY
            if (n > MOST || !some || /\bthis card\b|\bopponent/.test(all) || (spell === 'field' && kinds.length && kinds.every(k => k > 2))) return;
            const list = cards.filter(c => c !== card && fits(c) && !c.forbidden && (spell !== 'field' || c.kind <= 6 || ['Continuous', 'Field'].includes(c.property)) && (spell !== 'pzone' || c.subtypes.includes('Pendulum')) && (spell !== 'hand' || c.kind < 3 || c.kind > 6))
                .sort((a, b) => (a.kind > 2 && a.kind < 7) - (b.kind > 2 && b.kind < 7) || least(a, b));
            const fields = Array.from({ length: TRIES }, (_, i) => list.slice(i * n, (i + 1) * n)).filter(some => some.length === n).map(some => some.map(c => c.id));
            if (!fields.length) return;
            const what = noun.replace(/["\u201c]([^"\u201d]+)["\u201d]/g, '"$1"').replace(/\bface-up |-Type\b/g, '').trim(), one = n > 1 ? what : what.replace(/\b(monster|card|Spell|Trap|Tuner)s\b/g, '$1');
            const say = `${n > 1 ? `${n} ` : exact ? '' : /^[AEIOU]/.test(one.replace(/^"/, '')) ? 'an ' : 'a '}${one} ${n > 1 ? where.replace('that is', 'that are') : where}`;
            if (!found.has(say)) found.set(say, { say, fields, spell, more: true });
        })));
        OTHERS.forEach(({ act, spell, say: about, form }) => [...text.matchAll(form)].forEach(([, noun]) => {
            const { some, fits } = readNoun(noun), what = noun.replace(/["\u201c]([^"\u201d]+)["\u201d]/g, '"$1"').replace(/-Type\b/g, '').trim();
            const list = !some ? [] : cards.filter(c => c !== card && c.kind < 2 && !c.forbidden && fits(c) && (spell !== 'hand' || c.level < 5)).sort((a, b) => a.kind - b.kind || least(a, b));
            const say = about(`${/^[AEIOU]/.test(what.replace(/^"/, '')) ? 'an' : 'a'} ${what}`);
            if (list.length && !found.has(say)) found.set(say, { say, fields: list.slice(0, TRIES).map(c => [c.id]), spell, act, more: true });
        }));
        [...text.matchAll(BY_ONE)].forEach(([, noun]) => {
            const what = noun.replace(/["\u201c]([^"\u201d]+)["\u201d]/g, '"$1"').replace(/-Type\b/g, '').trim(), say = `the effect of ${/^[AEIOU]/.test(what.replace(/^"/, '')) ? 'an' : 'a'} ${what} that Special Summons {}`;
            if (card.kind === 1 && !found.has(say)) found.set(say, { say, fields: [[]], act: 'specialNamed', more: true });
        });
        events.filter(e => e.isLast).forEach(addEvent);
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

/**
 * "0hf+12345678": { need: a place in "needs", landed: per card where it went, partners: passcodes it needs in the Deck,
 * own: whether its last card, an Extra Deck monster, was Summoned by a rule of its own. That's an "o" for the last card, which
 * is an "x" in `landed` like the others that were Summoned with the route's cards }.
 */
function readVerdict(verdict) {
    const [first, ...partners] = verdict.split('+'), [, need, landed] = /^(\d+)(\w*)$/.exec(first);
    return { need: Number(need), landed: landed.replace('o', 'x'), partners: partners.map(Number), own: landed.endsWith('o') };
}

/** "lacks" of search-routes.json: per route that ends with an Extra Deck monster the passcodes it doesn't get there. */
function readLacks(lacks) {
    const all = new Map();
    Object.entries(lacks).forEach(([id, lists]) => Object.entries(lists).forEach(([cards, routes]) => routes.split(',').forEach(route => all.set(`${route} ${id}`, cards.split(' ').map(Number)))));
    return all;
}

/** What an Extra Deck monster needs that gets something out of the Deck in the GY. A card before it may do just that: Nadir Servant. */
const SENT = 'a way to send {0} to the GY';
/** Whether a need is a way to Summon the Extra Deck monster that a route starts with. A Ritual Monster isn't one of those. */
const isSummon = say => /^a way to (?!Ritual)\w+ Summon \{0\}/.test(say);
/**
 * Per need what's left of it for an Extra Deck monster once the cards before it make it, as a place in needs: of "a way to
 * Link Summon {0}, and 1 other card in hand" that's "1 other card in hand". It's on the field then, so what has to happen
 * to it has to happen there. -1 for the needs of other cards, and for "a way to equip {0} to a monster": only cards of its
 * own archetype do that, so nothing else leads there.
 */
const needsAfter = needs => needs.map(say => { const rest = restOf(say); return rest === null ? -1 : needs.indexOf(rest); });
/** The same for one need, in words; null for those of other cards. */
const restOf = say => {
    if (say === SENT) return 'a way to send {0} from the field to the GY';
    const [, rest = ''] = /^[^,]*Summon \{0\}(?:, and (.+))?$/.exec(say) || [];
    return isSummon(say) ? rest : null;
};

module.exports = { readCards, readSets, readLinks, readJson, partnerFinder, extraCosts, materialFinder, namedFinder, TRAP, ANY, eachRoute, readVerdict, readLacks, needsAfter, restOf, isSummon, SENT, push, DATA_DIR };
