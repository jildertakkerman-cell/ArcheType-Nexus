// scripts/lib/climber.mjs
// Plays a deck's first turn from one card in hand, to see which Extra Deck monsters it can climb to: "Live☆Twin Lil-la
// makes Evil★Twin Ki-sikil, which brings her back, and those two make Evil★Twin Lil-la". For probe-search-climbs.mjs.
//
// It goes through the turn in layers, a play each: a card that's activated, a Normal Summon, a monster from the Extra
// Deck. Of every layer the most promising states go on, those with the most to work with. The engine's memory is kept for
// each of them, so a play starts from there at once. How far it looks is a number of plays and not a time: that gives the same
// climbs on every computer.
//
// What happened is written down as "events", for lib/search-climbs.js to put in words:
//   /       here a play begins
//   u123h   the effect of card 123 is used, or the card is activated, in the hand (the letters are those of PLACES)
//   r2      Chain Link 2 resolves: what comes before that is a cost, and what comes after it an effect
//   n123    it's Normal Summoned
//   s123    it's Special Summoned
//   m123hg  it goes from the hand to the GY; after those two letters why: c as a cost, r Tributed, k destroyed, i discarded,
//           m as material. m0 is a Token: m0f when it comes, m0fg when it goes, for which the engine doesn't tell why
//   v123    it's shown to the opponent
//   d1      1 card is drawn
//   l1000   1000 LP are paid

import path from 'node:path';
import { engineCards, scriptReader, cardData, TOKEN } from './engine-data.mjs';
import { loadCore } from './ocgcore.mjs';

const {
    default: createCore, OcgDuelMode: Mode, OcgLocation: L, OcgPosition: P, OcgMessageType: M, OcgResponseType: R, OcgProcessResult, SelectIdleCMDAction: Idle, OcgQueryFlags: Q
} = await loadCore();

const PAGE = 65536;             // of the engine's memory
const PART = 4096;              // of what's kept of it
// What's drawn: it can be any card, so it's not a monster, Spell or Trap here, and all it's good for is to be discarded
const FILLER = 999999977, UNKNOWN = { code: FILLER, alias: 0, setcodes: [], type: 0, level: 0, attribute: 0, race: 0n, attack: 0, defense: 0, lscale: 0, rscale: 0, link_marker: 0, name: 'Any card' };
const LINK = 0x4000000, IS_TOKEN = 0x4000, EXTRA_TYPES = 0x40 | 0x2000 | 0x800000 | LINK;
const REASONS = [[0x80, 'c'], [0x2, 'r'], [0x1, 'k'], [0x4000, 'i'], [0x8, 'm']];
/** d Deck, h hand, f field, F face-down there, s Spell & Trap Zone, t Set there, q equipped, z Field Zone, p Pendulum Zone, g GY, b banished, e Extra Deck, o under an Xyz Monster. */
const PLACES = ({ location: l, sequence: s, position: p, overlay_sequence: under }) => (under !== undefined || l & L.OVERLAY ? 'o' : l === L.DECK ? 'd' : l === L.HAND ? 'h' : l === L.MZONE ? (p & P.FACEDOWN ? 'F' : 'f')
    : l === L.SZONE ? (p & P.FACEDOWN ? 't' : s === 5 ? 'z' : s > 5 ? 'p' : 's') : l === L.GRAVE ? 'g' : l === L.REMOVED ? 'b' : l === L.EXTRA ? 'e' : '');

// How far it looks
// width: states that go on per layer; depth: layers; plays: of one climb in all; tries: of one play, with other choices on the way;
// cards: of the Deck, for one choice; options: of any other choice, such as what to use as material; isFirst: it stops once it has found
// all that it looks for
export const WIDE = { width: 60, depth: 20, plays: 4000, tries: 60, cards: 60, options: 12 };
export const LESS = { width: 60, depth: 20, plays: 2000, tries: 30, cards: 30, options: 4 }; // for an Extra Deck with much more in it
export const LEAST = { width: 40, depth: 14, plays: 500, tries: 10, cards: 10, options: 4 }; // it sees less, but gets deeper into the turn
export const AGAIN = { width: 60, plays: 1500, tries: 60, cards: 60, options: 12, isFirst: true }; // with only a few monsters in the Extra Deck
const GATE = { tries: 108, cards: 40, options: 4 }; // for what the last monster gets
const GATE_TRIES = 36;          // enough for that, when all of its cards came by

export async function createClimber(engine) {
    const { rows } = engineCards(engine);
    // The engine's memory, to copy it: the module doesn't hand it out
    const { instantiate } = WebAssembly;
    let memory = null;
    WebAssembly.instantiate = async (...args) => {
        const made = await instantiate.apply(WebAssembly, args);
        memory = Object.values((made.instance || made).exports).find(e => e instanceof WebAssembly.Memory) || memory;
        return made;
    };
    const lib = await createCore({ sync: true });
    WebAssembly.instantiate = instantiate;

    const readScript = scriptReader(engine), scripts = new Map([[`c${FILLER}.lua`, 'local s,id=GetID()\nfunction s.initial_effect(c) end']]), data = new Map([[FILLER, UNKNOWN]]);
    const script = name => {
        if (!scripts.has(name)) {
            const code = Number((/^c(\d+)\.lua$/.exec(name) || [])[1]), alias = code && rows.has(code) ? rows.get(code).alias : 0;
            scripts.set(name, readScript(name) || (alias ? readScript(`c${alias}.lua`) : ''));
        }
        return scripts.get(name);
    };
    const card = code => {
        if (!data.has(code)) data.set(code, rows.has(code) ? cardData(rows.get(code)) : { ...TOKEN, code });
        return data.get(code);
    };
    const errors = new Set(), said = [];
    const side = { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 0 };
    const duel = lib.createDuel({
        flags: Mode.MODE_MR5 | Mode.PSEUDO_SHUFFLE, seed: [1n, 1n, 1n, 1n], team1: side, team2: side, cardReader: card,
        scriptReader: name => script(path.posix.basename(name)), errorHandler: (type, text) => { if (/^LOCK/.test(text)) said.push(text); else errors.add(text); }
    });
    ['constant.lua', 'utility.lua'].forEach(name => lib.loadScript(duel, name, script(name)));

    const zero = Buffer.alloc(PAGE), isBlank = at => zero.compare(new Uint8Array(memory.buffer, at, PAGE)) === 0;
    let dirty = 0;              // up to where the memory isn't blank
    let origin = null;          // the state in which a climb begins. Of the later ones only what's different is kept
    const save = () => {
        let used = memory.buffer.byteLength;
        while (isBlank(used - PAGE)) used -= PAGE;
        dirty = Math.max(dirty, used);
        const now = Buffer.from(memory.buffer, 0, used);
        if (!origin) return { used, all: new Uint8Array(now), parts: [], bytes: null };
        const { all } = origin, parts = [];
        for (let at = 0; at < used; at += PART) if (at + PART > all.length || now.compare(all, at, at + PART, at, at + PART)) parts.push(at);
        const bytes = new Uint8Array(parts.length * PART);
        parts.forEach((at, i) => bytes.set(now.subarray(at, at + PART), i * PART));
        return { used, all, parts, bytes };
    };
    const load = ({ used, all, parts, bytes }) => {
        const now = new Uint8Array(memory.buffer);
        now.set(all.subarray(0, used));
        parts.forEach((at, i) => now.set(bytes.subarray(i * PART, (i + 1) * PART), at));
        // All of the rest: what one play leaves there has no part in the next
        for (let at = used; at < now.length; at += PAGE) if (at < dirty || !isBlank(at)) now.fill(0, at, at + PAGE);
        dirty = used;
    };
    const base = save();

    const answer = response => lib.duelSetResponse(duel, response);
    /** Extra Deck monsters go to the Extra Monster Zone, others away from where a Link Monster there points. */
    function placeFor(mask, fromExtra) {
        const taken = Number(BigInt.asUintN(32, BigInt(mask))), free = (from, n) => { for (let s = 0; s < n; s++) if (!(taken & (1 << (from + s)))) return s; return -1; };
        const zone = (fromExtra ? [5, 6, 0, 2, 1, 3, 4] : [3, 4, 0, 2, 1, 5, 6]).find(s => !(taken & (1 << s)));
        if (zone !== undefined) return { player: 0, location: L.MZONE, sequence: zone };
        for (const [from, n, player, location] of [[8, 8, 0, L.SZONE], [16, 7, 1, L.MZONE], [24, 8, 1, L.SZONE]]) if (free(from, n) >= 0) return { player, location, sequence: free(from, n) };
        return { player: 0, location: L.MZONE, sequence: 0 };
    }
    const zone = location => lib.duelQueryLocation(duel, { flags: Q.CODE, controller: 0, location }).filter(Boolean).map(c => c.code);
    const table = () => ({ field: zone(L.MZONE), spells: zone(L.SZONE), hand: zone(L.HAND), grave: zone(L.GRAVE), banished: zone(L.REMOVED) });

    /** What a card's move is in the events. The engine only tells why when it's asked right away. */
    function moveOf({ card: code, from, to }) {
        if (from.controller !== 0 || !code || code === FILLER) return '';
        if (card(code).type & IS_TOKEN) return PLACES(from) ? 'm0fg' : 'm0f'; // one that's banished isn't anywhere after that
        const where = PLACES(to) === 'o' || !to.location ? null : lib.duelQuery(duel, { flags: Q.REASON, controller: to.controller, location: to.location, sequence: to.sequence, overlaySequence: 0 });
        const why = where && where.reason ? Number(where.reason) : 0;
        return !to.location ? '' : `m${code}${PLACES(from)}${PLACES(to)}${REASONS.filter(([bit]) => why & bit).map(r => r[1]).join('')}`;
    }

    const LOCK = `local out={}
        for c in Duel.GetFieldGroup(0,LOCATION_EXTRA,0):Iter() do
            local free=true
            for _,te in ipairs({Duel.GetPlayerEffect(0,EFFECT_CANNOT_SPECIAL_SUMMON)}) do
                local tg=te:GetTarget()
                local how=c:IsType(TYPE_LINK) and SUMMON_TYPE_LINK or c:IsType(TYPE_SYNCHRO) and SUMMON_TYPE_SYNCHRO or c:IsType(TYPE_XYZ) and SUMMON_TYPE_XYZ or SUMMON_TYPE_FUSION
                local ok,no=true,true
                if tg then ok,no=pcall(tg,te,c,0,how,POS_FACEUP,0,te) end
                if ok and no then free=false end
            end
            out[#out+1]=(free and "+" or "-")..c:GetCode()
        end
        Debug.Message("LOCK "..table.concat(out," "))`;
    /** Which monsters may still come from the Extra Deck: { free, shut }. */
    function lockNow() {
        said.length = 0;
        lib.loadScript(duel, 'lock.lua', LOCK);
        const codes = (said.pop() || '').split(' ').slice(1);
        return { free: codes.filter(c => c[0] === '+').map(c => Number(c.slice(1))), shut: codes.filter(c => c[0] === '-').map(c => Number(c.slice(1))) };
    }

    /**
     * Goes on from a choice until there's a play to choose again: { idle: what can be played then, points: the choices on the way,
     * events, dead }. answers has which one to take of the first of those choices, by their places; after those it's the first.
     * In fetched it puts the cards that come out of the Deck, as { code, to }, with the lock that there is once that has resolved.
     */
    function run(first, answers, fetched) {
        const isStart = !first; // before the Main Phase nothing is played
        const measure = () => { if (fetched && fetched.length && !fetched.at(-1).lock) fetched.at(-1).lock = lockNow(); };
        const points = [], events = [], bits = value => { const all = []; for (let b = 1n; b <= BigInt(value); b <<= 1n) if (BigInt(value) & b) all.push(b); return all; };
        let idle = null, dead = false, picked = 0;
        const pick = (options, isDeck = false) => {
            if (options.length < 2) return options[0];
            const at = answers[points.length] || 0;
            points.push({ n: options.length, isDeck });
            return options[Math.min(at, options.length - 1)];
        };
        /** Every other card first once, and then the rest in order. */
        const orders = cards => {
            const seen = new Set();
            return cards.map((c, i) => ({ i, is: `${c.code}:${c.location}` })).filter(({ is }) => !seen.has(is) && seen.add(is)).map(({ i }) => [i, ...cards.map((_, n) => n).filter(n => n !== i)]);
        };
        const inDeck = cards => cards.some(c => c.location === L.DECK);
        const some = m => (m.player === 0 ? pick(orders(m.selects), inDeck(m.selects)) : m.selects.map((_, i) => i)).slice(0, Math.max(1, m.min));
        const sum = m => { // Levels that add up
            const worth = i => m.selects[i].amount & 0xffff, had = m.selects_must.reduce((n, c) => n + (c.amount & 0xffff), 0);
            const exactly = (from, left) => {
                if (!left) return [];
                for (let i = from; i < m.selects.length; i++) {
                    const others = worth(i) <= left && exactly(i + 1, left - worth(i));
                    if (others) return [i, ...others];
                }
                return null;
            };
            const enough = [];
            for (let i = 0, n = had; i < m.selects.length && n < m.amount; i++) { enough.push(i); n += worth(i); }
            return exactly(0, m.amount - had) || enough;
        };
        const reply = {
            [M.SELECT_IDLECMD](m) { if (m.player === 0) { idle = m; measure(); } else dead = true; },
            [M.SELECT_BATTLECMD]() { dead = true; },
            [M.SELECT_CHAIN](m) {
                measure();
                if (m.player !== 0) { answer({ type: R.SELECT_CHAIN, index: m.forced && m.selects.length ? 0 : null }); return; }
                const all = m.selects.map((_, i) => i);
                answer({ type: R.SELECT_CHAIN, index: pick(m.forced && all.length ? all : isStart ? [null] : [...all, null]) });
            },
            [M.SELECT_EFFECTYN]() { answer({ type: R.SELECT_EFFECTYN, yes: pick([true, false]) }); },
            [M.SELECT_YESNO]() { answer({ type: R.SELECT_YESNO, yes: pick([true, false]) }); },
            [M.SELECT_OPTION](m) { answer({ type: R.SELECT_OPTION, index: pick(m.options.map((_, i) => i)) }); },
            [M.SELECT_CARD](m) { answer({ type: R.SELECT_CARD, indicies: some(m) }); },
            [M.SELECT_TRIBUTE](m) { answer({ type: R.SELECT_TRIBUTE, indicies: some(m) }); },
            [M.SELECT_UNSELECT_CARD](m) {
                const enough = m.can_finish && picked >= Math.max(1, m.min);
                picked = enough ? 0 : picked + 1;
                answer({ type: R.SELECT_UNSELECT_CARD, index: enough || !m.select_cards.length ? null : pick(orders(m.select_cards), inDeck(m.select_cards))[0] });
            },
            [M.SELECT_SUM](m) { answer({ type: R.SELECT_SUM, indicies: sum(m) }); },
            // Only a monster from the Extra Deck may use the two zones that are open then
            [M.SELECT_PLACE](m) { answer({ type: R.SELECT_PLACE, places: [placeFor(m.field_mask, (Number(m.field_mask) & 0x60) !== 0x60)] }); },
            [M.SELECT_DISFIELD](m) { answer({ type: R.SELECT_DISFIELD, places: [placeFor(m.field_mask, false)] }); },
            [M.SELECT_POSITION](m) { answer({ type: R.SELECT_POSITION, position: [P.FACEUP_ATTACK, P.FACEUP_DEFENSE, P.FACEDOWN_DEFENSE].find(p => m.positions & p) }); },
            [M.SELECT_COUNTER](m) { answer({ type: R.SELECT_COUNTER, counters: m.cards.map((_, i) => (i ? 0 : m.count)) }); },
            [M.SORT_CARD]() { answer({ type: R.SORT_CARD, order: null }); },
            [M.SORT_CHAIN]() { answer({ type: R.SORT_CARD, order: null }); },
            [M.ANNOUNCE_NUMBER](m) { answer({ type: R.ANNOUNCE_NUMBER, value: pick(m.options.map((_, i) => i)) }); },
            [M.ANNOUNCE_RACE](m) { answer({ type: R.ANNOUNCE_RACE, races: bits(m.available).slice(0, m.count || 1) }); },
            [M.ANNOUNCE_ATTRIB](m) {
                const all = bits(m.available), one = pick(all);
                answer({ type: R.ANNOUNCE_ATTRIB, attributes: [one, ...all.filter(b => b !== one)].slice(0, m.count || 1).map(Number) });
            },
            [M.ANNOUNCE_CARD]() { dead = true; },
            [M.ROCK_PAPER_SCISSORS]() { answer({ type: R.ROCK_PAPER_SCISSORS, value: 1 }); }
        };
        if (first) { answer(first); events.push('/'); }
        for (let turn = 0; turn < 400 && !idle && !dead; turn++) {
            const status = lib.duelProcess(duel);
            for (const m of lib.duelGetMessage(duel)) {
                if (idle || dead) break;
                if (m.type === M.RETRY || m.type === M.WIN || (m.type === M.NEW_TURN && m.player === 1)) dead = true;
                else if (m.type === M.CHAIN_SOLVING) events.push(`r${m.chain_size}`);
                else if (m.type === M.CHAINING) events.push(`u${m.code}${PLACES({ location: m.triggering_location || m.location, sequence: m.triggering_sequence, position: m.position })}`);
                else if (m.type === M.SUMMONING) events.push(`n${m.code}`);
                else if (m.type === M.SPSUMMONING) events.push(`s${card(m.code).type & IS_TOKEN ? 0 : m.code}`);
                else if (m.type === M.MOVE) {
                    const event = moveOf(m);
                    if (event) events.push(event);
                    if (fetched && m.from.controller === 0 && m.from.location === L.DECK && 'hfFstqzp'.includes(PLACES(m.to))) fetched.push({ code: m.card, to: PLACES(m.to), lock: null });
                } else if (m.type === M.DRAW && m.player === 0) events.push(`d${m.drawn.length}`);
                else if (m.type === M.PAY_LPCOST && m.player === 0) events.push(`l${m.amount}`);
                else if (m.type === M.EQUIP) { // the move before it only says that it's in a Spell & Trap Zone
                    const at = events.findLastIndex(e => /^m\d+\w?s/.test(e));
                    if (at >= 0) events[at] = events[at].replace(/^(m\d+\w?)s/, '$1q');
                } else if (m.type === M.CONFIRM_CARDS) m.cards.filter(c => c.controller === 0 && c.code && c.code !== FILLER).forEach(c => events.push(`v${c.code}`));
                else if (reply[m.type]) reply[m.type](m);
            }
            if (status === OcgProcessResult.END) dead = true;
        }
        return { idle, points, events, dead: dead || !idle };
    }

    /** The same play with other choices on the way, those of what to take from the Deck first. */
    function* tries(memoryThen, first, { tries: most, cards, options }, fetches) {
        const queue = [[]], known = new Set(['']);
        for (let n = 0; queue.length && n < most; n++) {
            const answers = queue.shift(), fetched = fetches ? [] : null;
            load(memoryThen);
            const r = run(first, answers, fetched);
            r.points.forEach((p, k) => {
                if (k < answers.length) return;
                for (let a = 1; a < Math.min(p.n, p.isDeck ? cards : options); a++) {
                    const next = [...answers, ...Array(k - answers.length).fill(0), a], key = next.join();
                    if (known.has(key)) continue;
                    known.add(key);
                    if (p.isDeck) queue.unshift(next); else queue.push(next);
                }
            });
            yield { ...r, fetched };
        }
    }

    /** What can be played in the Main Phase, each once; allowed(code) says which Extra Deck monsters to climb with. */
    function plays(idle, allowed) {
        const list = [], seen = new Set();
        const add = (cards, action) => cards.forEach((c, index) => {
            const key = `${action} ${c.code} ${c.location} ${c.description ?? ''}`;
            if (c.controller !== 0 || seen.has(key) || (c.location === L.EXTRA && !allowed(c.code))) return;
            seen.add(key);
            list.push({ code: c.code, first: { type: R.SELECT_IDLECMD, action, index } });
        });
        add(idle.activates, Idle.SELECT_ACTIVATE);
        add(idle.special_summons, Idle.SELECT_SPECIAL_SUMMON);
        add(idle.summons, Idle.SELECT_SUMMON);
        return list;
    }
    const sorted = codes => [...codes].sort((a, b) => a - b).join();
    /** Two states with the same cards in the same places and the same plays are the same. */
    const signature = (idle, t) => `${[t.field, t.spells, t.hand, t.grave, t.banished].map(sorted).join('|')}#${[idle.activates, idle.special_summons, idle.summons].map(list => [...new Set(list.map(c => `${c.code}${c.location}${c.description ?? ''}`))].sort().join()).join('|')}`;
    /** How much there is to work with: monsters, those with a higher Link Rating counting for more, and then cards in hand. */
    const worth = (idle, t) => 2 * t.field.reduce((n, code) => n + (card(code).type & LINK ? Math.min(3, card(code).level) * 0.9 : 1), 0)
        + t.field.length + t.hand.length * 1.6 + t.spells.length * 0.4 + t.grave.length * 0.15 + idle.activates.length * 0.3;
    /** The best ones, but no more than three with the same monsters on the field when there are others. */
    function best(list, most) {
        const n = new Map(), first = [], others = [];
        [...list].sort((a, b) => b.score - a.score || a.order - b.order).forEach(s => {
            const had = n.get(s.field) || 0;
            n.set(s.field, had + 1);
            (had < 3 ? first : others).push(s);
        });
        return [...first, ...others].slice(0, most);
    }

    /**
     * Which of the gates one card gets to. hand is that card, deck and extra the others, gates a Map of Extra Deck monsters to look
     * for: gate -> whether to climb on with it too, limits WIDE, LESS, LEAST or AGAIN. Returns { found: Map(gate -> { ups, plays, events, state }), plays }: over how many
     * other Extra Deck monsters, after how many plays, and the state in which it can be made.
     */
    function climb({ hand, deck, extra, gates, limits }) {
        const found = new Map(), allowed = code => !gates.has(code) || gates.get(code);
        const put = (code, location, player = 0) => lib.duelNewCard(duel, { team: player, duelist: 0, code, controller: player, location, sequence: 0, position: P.FACEDOWN });
        load(base);
        origin = null;
        deck.forEach(code => put(code, L.DECK));
        for (let i = 0; i < 6; i++) [0, 1].forEach(player => put(FILLER, L.DECK, player));
        extra.forEach(code => put(code, L.EXTRA));
        put(hand, L.HAND);
        lib.startDuel(duel);
        const begin = run(null, []);
        if (begin.dead) return { found, plays: 0 };
        origin = save();
        const start = { saved: origin, idle: begin.idle, events: [], depth: 0, ups: 0 }, seen = new Set([signature(begin.idle, table())]);
        const note = s => s.idle.special_summons.forEach(c => {
            if (c.location !== L.EXTRA || !gates.has(c.code)) return;
            const had = found.get(c.code);
            if (had && (had.ups - s.ups || had.plays - s.depth) <= 0) return;
            s.saved = s.saved || save();
            found.set(c.code, { ups: s.ups, plays: s.depth, events: s.events, state: { saved: s.saved, idle: s.idle } });
        });
        note(start);
        let layer = [start], n = 0;
        for (let depth = 1; depth <= limits.depth && layer.length && n < limits.plays && !(limits.isFirst && found.size === gates.size); depth++) {
            let next = [];
            for (const state of layer) {
                if (n >= limits.plays) break;
                for (const play of plays(state.idle, allowed)) {
                    for (const r of tries(state.saved, play.first, limits)) {
                        n++;
                        if (r.dead) continue;
                        const t = table(), sign = signature(r.idle, t);
                        if (seen.has(sign)) continue;
                        seen.add(sign);
                        const isUp = play.first.action === Idle.SELECT_SPECIAL_SUMMON && card(play.code).type & EXTRA_TYPES;
                        const s = { saved: save(), idle: r.idle, events: [...state.events, ...r.events], depth, ups: state.ups + (isUp ? 1 : 0), score: worth(r.idle, t), field: sorted(t.field), order: seen.size };
                        note(s);
                        next.push(s);
                        if (next.length > Math.min(300, limits.width * 6)) next = best(next, limits.width * 3); // it's a lot of memory
                    }
                }
            }
            layer = best(next, limits.width);
        }
        return { found, plays: n };
    }

    /**
     * From a state of climb(), makes the gate and uses its effects to get each of these cards, which are put in the Deck when the test
     * deck, "own", doesn't have them. more is what wasn't in the Extra Deck then, for the lock: { got: Map(card -> { to: where it goes, events }), lock: which Extra Deck monsters can still be
     * Summoned after the first of them }.
     */
    function opens(state, gate, targets, own, more = []) {
        load(state.saved);
        more.forEach(code => lib.duelNewCard(duel, { team: 0, duelist: 0, code, controller: 0, location: L.EXTRA, sequence: 0, position: P.FACEDOWN }));
        targets.filter(code => !own.includes(code)).forEach(code => lib.duelNewCard(duel, { team: 0, duelist: 0, code, controller: 0, location: L.DECK, sequence: 0, position: P.FACEDOWN }));
        const saved = save(), index = state.idle.special_summons.findIndex(c => c.code === gate && c.location === L.EXTRA), wanted = new Set(targets), got = new Map();
        let lock = null, n = 0;
        const after = (from, first, before) => {
            const states = [];
            let tried = 0;
            for (const r of tries(from, first, GATE, true)) {
                n++;
                if (++tried > GATE_TRIES && got.size === wanted.size) break;
                // The shortest way to each: another card may have got it first, that this one got
                const events = [...before, ...r.events], isNew = r.fetched.filter(({ code }) => wanted.has(code) && (!got.has(code) || got.get(code).events.length > events.length));
                if (r.dead) continue;
                isNew.forEach(({ code, to }) => got.set(code, { to, events }));
                states.push({ saved: save(), idle: r.idle, events });
                lock = lock || isNew.map(f => (r.fetched.slice(r.fetched.indexOf(f)).find(x => x.lock) || {}).lock).find(Boolean) || null;
            }
            return states;
        };
        const made = after(saved, { type: R.SELECT_IDLECMD, action: Idle.SELECT_SPECIAL_SUMMON, index }, []);
        for (const s of made.slice(0, 6)) {
            if (got.size) break;
            plays(s.idle, () => false).filter(p => p.code === gate).forEach(({ first }) => after(s.saved, first, s.events));
        }
        return { got, lock, plays: n };
    }

    return { climb, opens, rows, errors };
}
