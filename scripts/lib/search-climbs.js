// scripts/lib/search-climbs.js
// What a climb is in words. scripts/probe-search-climbs.mjs plays them and writes down what happens as events, which
// lib/climber.mjs explains: "/ m123hf n123 u123f r1 m456df". Here that becomes "Normal Summon Live☆Twin Lil-la. It Special
// Summons Live☆Twin Ki-sikil from your Deck.", with the cards of each stair, for scripts/build-search-links.js.
'use strict';

const { eachRoute, readVerdict, restOf, push } = require('./search-data');

const FUSION = 3, SPELL = 7;
const HOW = { 3: 'Special Summon', 4: 'Synchro Summon', 5: 'Xyz Summon', 6: 'Link Summon' }; // from the Extra Deck, with the cards on the field
const KINDS = { Fusion: 3, Synchro: 4, Xyz: 5, Link: 6 };
const TYPES = ['Aqua', 'Beast', 'Beast-Warrior', 'Cyberse', 'Dinosaur', 'Divine-Beast', 'Dragon', 'Fairy', 'Fiend', 'Fish', 'Illusion', 'Insect', 'Machine', 'Plant', 'Psychic', 'Pyro', 'Reptile', 'Rock',
    'Sea Serpent', 'Spellcaster', 'Thunder', 'Warrior', 'Winged Beast', 'Wyrm', 'Zombie'];
/** The Types that a text has; "Winged Beast" isn't also "Beast". */
const typesIn = text => TYPES.filter(type => new RegExp(`(?<![\\w-]${type === 'Beast' ? '|Winged ' : ''})${type}(?![\\w-])`).test(text));
const isExtra = card => card.kind >= FUSION && card.kind < SPELL;
const isSpellOrTrap = card => card.kind >= SPELL;

// ---------- The last monster ----------

const materialsOf = card => card.text.split(/\r?\n/)[0].trim();
/** A Synchro, Xyz or Link Monster that a deck can make without a card that it names, and that isn't made by a card effect. */
const isOpen = card => card.kind > FUSION && isExtra(card) && !card.forbidden && !/["\u201c]|Pendulum Effect/.test(materialsOf(card));

/**
 * The monsters that a climb can end with ("doors"): door -> the cards that it gets out of the Deck to the hand or the field, as [{ card,
 * need }], without those that take another card in the Deck. played is the content of search-routes.json.
 */
function doorsIn(cards, { routes, needs }) {
    const byId = new Map(cards.map(c => [c.id, c])), doors = new Map();
    eachRoute(routes, (route, verdict) => {
        const [door, card] = route.map(id => byId.get(id));
        if (!verdict || route.length !== 2 || !door || !card || !isOpen(door) || isExtra(card) || card.forbidden) return;
        const { need, landed, partners } = readVerdict(verdict);
        // One that needs something else besides, such as a DARK monster in the GY, may have it at the end of a climb
        if (restOf(needs[need]) !== null && !partners.length && !'gb'.includes(landed)) push(doors, door, { card, need });
    });
    return doors;
}

// ---------- From events to effects ----------

/** One event as { what, id, from, to, why }; the letters are explained in lib/climber.mjs. The card "*" is the one that the last monster gets. */
function readEvent(text) {
    const move = /^m(\d+|\*)([a-zF]?)([a-zF])((?:[crkim])*)$/.exec(text);
    if (move) return { what: 'm', id: move[1] === '*' ? '*' : Number(move[1]), from: move[2], to: move[3], why: move[4] };
    const [, what, id = '', at] = /^([unsvrdl/])(\d*)(\w*)$/.exec(text);
    return { what, id: Number(id), at };
}

/**
 * The plays of a climb: { card: what's Summoned as the play or 0, how: 'n' for a Normal Summon, 's' for another one, moves: what that
 * takes, effects }. An effect is { card, at: where it's used, isPlayed: from the hand to the field for it, isPlay: it's the play itself
 * and doesn't follow from something else, costs, does }. Of a chain the last one comes first, the way they resolve.
 */
function readPlays(events) {
    const plays = [];
    let play = null, chain = [], now = null; // now: where the next move belongs
    events.split(' ').filter(Boolean).map(readEvent).forEach(e => {
        if (e.what === '/') {
            play = { card: 0, how: '', moves: [], effects: [], hasEffect: false };
            plays.push(play);
            chain = [];
            now = play.moves;
        } else if (e.what === 'u') {
            if (chain.some(link => link.isDone)) chain = [];
            const before = now.at(-1), isPlayed = !!before && before.what === 'm' && before.id === e.id && before.from === 'h' && 'szpt'.includes(before.to);
            if (isPlayed) now.pop();
            const effect = { card: e.id, at: isPlayed ? 'h' : e.at, isPlayed, isPlay: !play.card && !play.hasEffect, costs: [], does: [], isDone: false };
            play.hasEffect = true;
            chain.push(effect);
            now = effect.costs;
        } else if (e.what === 'r') {
            const link = chain[e.id - 1];
            if (!link) return;
            link.isDone = true;
            play.effects.push(link);
            now = link.does;
        } else if ((e.what === 'n' || e.what === 's') && now === play.moves) {
            play.card = e.id;
            play.how = e.what;
        } else if (e.what !== 'n' && e.what !== 's' && !(e.what === 'v' && now !== play.moves && chain.some(link => link.does === now))) now.push(e);
    });
    // Why a Token goes isn't in the events. It's material for a Summon or together with other ones, and as a cost it's Tributed
    const tokens = (list, why) => list.filter(m => m.what !== 'm' || m.id !== 0 || m.to !== 'g' || (m.why = list.some(x => x.what === 'm' && x.id && x.why.includes('m')) ? 'm' : why));
    plays.forEach(p => {
        p.moves = tokens(p.moves, p.how === 'n' ? 'rm' : 'm');
        p.effects.forEach(f => {
            f.costs = tokens(f.costs, 'r');
            f.does = tokens(f.does, '');
        });
    });
    // A Spell that goes to the GY once it's used isn't an effect
    plays.forEach(p => p.effects.forEach(f => { f.does = f.does.filter(m => !(m.what === 'm' && m.id === f.card && 'szptq'.includes(m.from) && m.to === 'g' && !m.why)); }));
    return plays;
}

// ---------- Words ----------

const OUT_OF = { d: 'from your Deck', h: 'from your hand', g: 'from your GY', b: 'from your banishment', e: 'from your Extra Deck', p: 'from your Pendulum Zone' };
const VERBS = {
    add: ['adds', 'adding'], return: ['returns', 'returning'], 'Special Summon': ['Special Summons', 'Special Summoning'], send: ['sends', 'sending'], discard: ['discards', 'discarding'],
    destroy: ['destroys', 'destroying'], Tribute: ['Tributes', 'Tributing'], detach: ['detaches', 'detaching'], banish: ['banishes', 'banishing'], place: ['places', 'placing'], Set: ['Sets', 'Setting'],
    attach: ['attaches', 'attaching'], equip: ['equips', 'equipping'], draw: ['draws', 'drawing'], pay: ['pays', 'paying'], reveal: ['reveals', 'revealing'], 'Fusion Summon': ['Fusion Summons', 'Fusion Summoning']
};
const and = list => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`);
const upper = text => text.charAt(0).toUpperCase() + text.slice(1);

/** What a move is called: [verb, what goes after the cards]. */
function wordsOf({ from, to, why }, card) {
    const out = OUT_OF[from] || '', isMonster = !!card && !isSpellOrTrap(card);
    if (to === 'h') return 'dgbe'.includes(from) ? ['add', `${out} to your hand`] : ['return', 'to your hand'];
    if (to === 'f') return ['Special Summon', out];
    if (to === 'F') return ['Special Summon', `${out}, face-down`];
    if (to === 'g') {
        if (from === 'o') return ['detach', ''];
        if (why.includes('r')) return ['Tribute', from === 'h' ? out : ''];
        if (why.includes('k')) return ['destroy', out];
        if (why.includes('i')) return ['discard', ''];
        return from === 'b' ? ['return', 'to the GY'] : ['send', `${out} to the GY`];
    }
    if (to === 'b') return ['banish', out];
    if (to === 'd') return ['return', 'to your Deck'];
    if (to === 'e') return 'dhg'.includes(from) ? ['place', `${out} in your Extra Deck, face-up`] : ['return', 'to your Extra Deck'];
    if (to === 'q') return ['equip', `${out} to a monster on your field`];
    if (to === 'o') return ['attach', `${out} as material`];
    if (to === 't') return ['Set', out];
    if (to === 'z') return ['place', `${out} in your Field Zone`];
    if (to === 'p' || (isMonster && card.subtypes.includes('Pendulum'))) return ['place', `${out} in your Pendulum Zone`];
    return ['place', `${out} ${isMonster ? 'in your Spell & Trap Zone' : 'on your field'}`];
}

/** byId gives the site's card of a passcode. */
function climbWriter(byId) {
    const nameOf = id => (id === '*' ? '{}' : (byId.get(id) || { name: 'a card' }).name);
    /** "A, B and 2 Tokens"; the card itself in its own way. */
    const listOf = (ids, self, itself) => {
        const n = new Map();
        ids.forEach(id => n.set(id, (n.get(id) || 0) + 1));
        return and([...n].map(([id, times]) => (id === 0 ? (times > 1 ? `${times} Tokens` : 'a Token') : id === self ? itself : times > 1 ? `${times} copies of ${nameOf(id)}` : nameOf(id))));
    };
    /** Moves as [[verb, cards, what goes after them]], those of the same kind together. */
    function group(moves) {
        const groups = [];
        const put = (verb, id, tail) => {
            const same = groups.at(-1);
            if (same && same[0] === verb && same[2] === tail) same[1].push(id);
            else groups.push([verb, [id], tail]);
        };
        const materials = moves.filter(m => m.what === 'm' && m.why.includes('m')).map(m => m.id);
        moves.forEach(m => {
            if (m.what === 'd') groups.push(['draw', null, `${m.id} card${m.id > 1 ? 's' : ''}`]);
            else if (m.what === 'l') groups.push(['pay', null, `${m.id.toLocaleString('en-US')} LP`]);
            else if (m.what === 'v') put('reveal', m.id, byId.has(m.id) && isExtra(byId.get(m.id)) ? 'in your Extra Deck' : 'in your hand');
            else if (m.what === 'm' && !m.why.includes('m')) {
                const card = byId.get(m.id);
                if (materials.length && m.from === 'e' && m.to === 'f') groups.push([card && card.kind === FUSION ? 'Fusion Summon' : HOW[card.kind], [m.id], `with ${listOf(materials)}`]);
                else put(...[wordsOf(m, card)].flatMap(([verb, tail]) => [verb, m.id, tail]));
            }
        });
        return groups;
    }
    /** The same as text: form is 0 for "adds", 1 for "adding" and '' for "add". */
    const say = (groups, form, self, itself) => and(groups.map(([verb, ids, tail]) => [form === '' ? verb : (VERBS[verb] || [`${verb}s`, `${verb}ing`])[form], ids && listOf(ids, self, itself), tail].filter(Boolean).join(' ').replace(/ ,/g, ',').replace(/  +/g, ' ').trim()));

    /** What a card's effect does, as a sentence; isIt when the sentence before was about that card. */
    function sayEffect({ card: id, at, isPlayed, isPlay, costs, does }, isIt, isClear) {
        const card = byId.get(id), name = nameOf(id), paid = group(costs), own = does.find(m => m.what === 'm' && m.id === id && 'fF'.includes(m.to) && 'hgbe'.includes(m.from));
        if (own) { // "Special Summon Junk Meister from your hand by revealing ..."
            const rest = group(does.filter(m => m !== own));
            return `Special Summon ${isIt && at !== 'h' ? 'it' : name} ${OUT_OF[own.from]}${paid.length ? ` by ${say(paid, 1, id, 'it')}` : ''}${rest.length ? `, and it ${say(rest, 0, id, 'itself')}` : ''}.`;
        }
        const gets = group(does);
        if (isPlayed) return `Activate ${name}${paid.length ? `: ${say(paid, '', id, 'it')}` : ''}${gets.length ? ` to ${say(gets, '', id, 'it')}` : ''}.`;
        if (paid.length) { // "Tribute it to Special Summon ...", when it's clear what "it" is
            const isOwn = costs.some(m => m.id === id), text = `${say(paid, '', id, isIt && isClear ? 'it' : name)}${gets.length ? ` to ${say(gets, '', id, 'it')}` : ` for ${isIt || isOwn ? 'its effect' : `the effect of ${name}`}`}.`;
            return isIt || isOwn || !gets.length ? upper(text) : `${name}: ${text}`;
        }
        // What only changes a Level or gives another Normal Summon isn't in the events. When someone chose to use it, it matters
        if (!gets.length) return isPlay ? `Use ${isIt ? 'its effect' : `the effect of ${name}`}${at === 'g' ? ' from the GY' : ''}.` : '';
        const where = !isIt && at === 'g' ? 'From the GY, ' : !isIt && at === 'b' ? 'While banished, ' : '';
        return `${where}${isIt ? (where ? 'it' : 'It') : name} ${say(gets, 0, id, 'itself')}.`;
    }

    /** What a Summon takes, also when it's called material. */
    const asCosts = moves => moves.map(m => (m.what === 'm' ? { ...m, why: m.why.replace('m', '') } : m));

    /** How the card of a play is Summoned. */
    function saySummon({ card: id, how, moves }) {
        const card = byId.get(id), others = moves.filter(m => m.id !== id || (m.what === 'm' && !'fF'.includes(m.to))), its = moves.find(m => m.what === 'm' && m.id === id && 'fF'.includes(m.to));
        if (how === 'n') return `Normal Summon ${card.name}${others.length ? ` by ${say(group(asCosts(others)), 1)}` : ''}.`;
        const materials = others.filter(m => m.what === 'm' && (m.why.includes('m') || m.to === 'o'));
        if (isExtra(card) && its && its.from === 'e') return materials.length ? `${HOW[card.kind]} ${card.name} with ${listOf(materials.map(m => m.id))}.` : `Special Summon ${card.name} from your Extra Deck${others.length ? ` by ${say(group(others), 1)}` : ''}.`;
        return `Special Summon ${card.name} ${its ? OUT_OF[its.from] || '' : ''}${others.length ? ` by ${say(group(asCosts(others)), 1)}` : ''}.`;
    }

    /**
     * The climb as the page shows it. way is what's played up to the last monster, tail what that one does. It returns { stairs: per
     * stair { card, made: the cards it's made with, by: the card that Summons it if that's not the player, deck and gy: what's fetched
     * from there on it }, moves: [card, stair, sentence], last: the sentence for the last monster's effect, with {} for the card
     * it gets, normal: whether it takes the Normal Summon, silent: effects that no sentence could be made of }.
     */
    function write(start, way, tail) {
        const stairs = [{ card: start, made: [], by: 0, deck: [], gy: [] }], moves = [], silent = [];
        let normal = false, last = '';
        const addStair = (card, made, by) => stairs.push({ card, made, by, deck: [], gy: [] });
        const tell = (card, sentence, isMore) => {
            if (!sentence) return;
            if (isMore && moves.length && moves.at(-1)[0] === card) moves.at(-1)[2] += ` ${sentence}`;
            else moves.push([card, stairs.length - 1, sentence]);
        };
        const isLast = card => moves.length > 0 && moves.at(-1)[0] === card;
        let clear = false; // whether the last sentence is only about the card it's Summoned with
        const fetched = list => list.filter(m => m.what === 'm' && m.id !== '*' && m.id && 'hfFstqzp'.includes(m.to)).forEach(m => {
            if (m.from === 'd') stairs.at(-1).deck.push(m.id);
            else if (m.from === 'g') stairs.at(-1).gy.push(m.id);
        });
        [way, tail].forEach(events => readPlays(events).forEach(play => {
            if (play.card) {
                if (play.how === 'n') normal = true;
                const card = byId.get(play.card), fromExtra = play.moves.some(m => m.what === 'm' && m.id === play.card && m.from === 'e');
                if (card && fromExtra) addStair(play.card, play.moves.filter(m => m.what === 'm' && m.id !== play.card).map(m => m.id), 0);
                else fetched(play.moves);
                tell(play.card, saySummon(play));
                clear = true;
            }
            play.effects.forEach(effect => {
                const isEnd = effect.does.some(m => m.id === '*'), sentence = sayEffect(effect, isLast(effect.card), clear);
                if (isEnd) { last = sentence; return; }
                if (!sentence) { silent.push(effect.card); return; }
                const made = effect.does.filter(m => m.what === 'm' && m.from === 'e' && 'fF'.includes(m.to) && m.id !== effect.card);
                tell(effect.card, sentence, isLast(effect.card));
                clear = false;
                fetched(effect.does);
                made.forEach(m => addStair(m.id, effect.does.filter(x => x.what === 'm' && x.why.includes('m')).map(x => x.id), effect.card));
            });
        }));
        return { stairs, moves, last, normal, silent };
    }
    return { write };
}

// ---------- What may still come from the Extra Deck ----------

/** Whether an Extra Deck monster is what a text calls it: "LIGHT and DARK monsters", "Rank 4 Xyz Monsters", "Machine monsters with 1500 or less original ATK". */
function isCalled(phrase) {
    const names = [...phrase.matchAll(/["\u201c]([^"\u201d]+)["\u201d]/g)].map(m => m[1]), text = phrase.replace(/["\u201c][^"\u201d]+["\u201d]/g, '');
    const kinds = Object.keys(KINDS).filter(kind => new RegExp(`\\b${kind}\\b`).test(text)).map(kind => KINDS[kind]), types = typesIn(text), attributes = text.match(/\b(?:DARK|DIVINE|EARTH|FIRE|LIGHT|WATER|WIND)\b/g) || [];
    const [, level, height, more = ''] = /\b(Level|Rank|Link)s?[ -](\d+)(?: or (higher|lower))?/.exec(text) || [], [, most] = /(\d+) or less (?:original )?ATK/.exec(text) || [];
    const parts = [
        names.length && (c => names.some(name => c.name.includes(name))), kinds.length && (c => kinds.includes(c.kind)), types.length && (c => types.includes(c.type)), attributes.length && (c => attributes.includes(c.attribute)),
        /\bTuners?\b/.test(text) && (c => c.subtypes.includes('Tuner')), most && (c => c.atk <= Number(most)),
        level && (c => (level === 'Rank' ? c.kind === KINDS.Xyz : level === 'Link' ? c.kind === KINDS.Link : c.kind < KINDS.Xyz) && (more === 'higher' ? c.level >= height : more === 'lower' ? c.level <= height : c.level === Number(height)))
    ].filter(Boolean);
    return parts.length ? c => parts.every(part => part(c)) : null;
}

/**
 * For the climbs in search-climbs.json: which monsters can still be Summoned from the Extra Deck, as measured with those that the deck
 * could try (free, and all the others), in the words of the cards that were used. "" is all of them, "-" none, "Synchro Monsters" only those,
 * "!DARK monsters" all but those, "+" goes between two of them, and "?" is some, when the texts don't tell which.
 */
function lockOf(free, all, used) {
    const shut = all.filter(card => !used.includes(card)); // some can be made once per turn
    if (!shut.length) return '';
    if (!free.length) return '-';
    const only = new Set(), never = new Set();
    used.forEach(card => (card.text.match(/\bcannot (?:Special|Link) Summon\b[^.]*/g) || []).forEach(line => {
        const [, not] = /\bcannot (?:Special|Link) Summon ([^,.]*?\b[Mm]onsters)\b(?! from the Extra Deck[^.]*\bexcept\b)/.exec(line) || [], [, but] = /\bexcept (.+?)(?=$|[,;)]| the turn | for the rest | during )/.exec(line) || [];
        if (but) only.add(but);
        else if (not) never.add(not);
    }));
    const fits = test => test && free.every(test) && !shut.some(test);
    const ways = [...only].map(text => [text, isCalled(text)]).filter(([, test]) => test);
    const one = ways.find(([, test]) => fits(test));
    if (one) return one[0].replace(/^(?:an?|1) /, '');
    ways.push(...[...never].map(text => [`!${text}`, isCalled(text)]).filter(([, test]) => test).map(([text, test]) => [text, c => !test(c)]));
    const not = ways.find(([, test]) => fits(test));
    if (not) return not[0];
    // Two limits at once
    for (const [i, a] of ways.entries()) for (const b of ways.slice(i + 1)) if (fits(c => a[1](c) && b[1](c))) return `${a[0]}+${b[0]}`;
    return '?';
}
/** The same as a sentence. */
function sayLock(lock) {
    const parts = lock.replace(/-Type\b/g, '').split('+'), only = parts.filter(p => p[0] !== '!'), never = parts.filter(p => p[0] === '!').map(p => p.slice(1)), where = 'from your Extra Deck this turn';
    if (!lock) return '';
    if (lock === '-') return `After this you can’t Special Summon ${where}.`;
    if (lock === '?') return `After this you can’t Special Summon every monster ${where}.`;
    if (!only.length) return `After this you can’t Special Summon ${and(never)} ${where}.`;
    if (only.length > 1) return `After this you can only Special Summon monsters ${where} that are both ${and(only)}.`;
    return `After this you can only Special Summon ${only[0]} ${where}${never.length ? `, and no ${and(never)}` : ''}.`;
}

// ---------- For the page ----------

/**
 * The climbs of search-climbs.json, a Map of starter -> [{ start, deck, way, tail, lock, targets }], without any Forbidden card. From one card to
 * another it's the climb with the test deck of the starter's own archetype, then the one over as few Extra Deck monsters as possible, and
 * then the shortest. decks is index.json of the test decks; hasRoute(from, to) says which cards get there without one.
 */
function readClimbs({ climbs }, byId, decks, hasRoute) {
    const best = new Map(), isGone = text => (text.match(/\d{4,}/g) || []).some(id => (byId.get(Number(id)) || {}).forbidden);
    Object.entries(climbs).forEach(([deck, starters]) => Object.entries(starters).forEach(([id, [, told, ends]]) => {
        const start = byId.get(Number(id));
        if (!start || start.forbidden) return;
        const other = start.archetypes.some(name => decks[name] === `${deck}.json`) ? 0 : 1;
        Object.entries(ends).forEach(([door, [ups, plays, at, tails, lock]]) => Object.entries(tails).forEach(([tail, ids]) => {
            const way = told[at];
            if (isGone(`${way} ${tail}`)) return;
            const worth = [other, ups, plays, tail.length, Number(door)];
            ids.split(' ').map(target => byId.get(Number(target))).filter(c => c && !c.forbidden && c !== start && !hasRoute(start, c)).forEach(target => {
                const key = `${id} ${target.id}`, had = best.get(key), first = had ? worth.findIndex((n, i) => n !== had.worth[i]) : 0;
                if (first >= 0 && (!had || worth[first] < had.worth[first])) best.set(key, { worth, start, deck, way, tail, lock, target });
            });
        }));
    }));
    const found = new Map(), same = new Map();
    [...best.values()].sort((a, b) => a.start.id - b.start.id || a.worth.map((n, i) => n - b.worth[i]).find(Boolean) || a.target.id - b.target.id).forEach(({ worth, target, ...climb }) => {
        const key = [climb.start.id, climb.deck, climb.way, climb.tail, climb.lock].join('|');
        if (!same.has(key)) {
            same.set(key, { ...climb, targets: [] });
            push(found, climb.start, same.get(key));
        }
        same.get(key).targets.push(target);
    });
    return found;
}

module.exports = { climbWriter, readClimbs, readPlays, lockOf, sayLock, typesIn, doorsIn, isOpen, isExtra, materialsOf };
