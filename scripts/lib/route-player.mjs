// scripts/lib/route-player.mjs
// Plays a route out in ocgcore: with its first card in hand on turn one, does each card get the next one out of the
// Deck, in that same turn? Used by scripts/probe-search-routes.mjs.
//
// One duel plays one way of making the choices (which effect, which card to pay with, whether to summon something
// first). Every choice with more than one answer is a "choice point"; answers[k] is the answer to the k-th one, 0 when
// it isn't given. solve() starts with all zeros and then tries other answers, first in the duels that came furthest.
//
// The Deck only has the route's other cards and some Normal Monsters, and the opponent does nothing. When it doesn't
// work with the first card alone, check() adds one or two plain cards, in the order of HELP.

import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { engineCards, scriptReader, cardData, TOKEN } from './engine-data.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_STEPS = 600;          // messages in one duel
const MAX_ACTIONS = 14;         // plays in one Main Phase
const MAX_DUELS = 80;           // per route and per kind of help
const MAX_ANSWERS = 8;          // tried per choice point

const FILLER = 32452818;        // Beaver Warrior, an EARTH Normal Monster
const TRAP = 4206964;           // Trap Hole
const MONSTERS = {              // a plain monster of every Attribute
    EARTH: 15734813, WATER: 46821314, FIRE: 48094997, WIND: 31987274, LIGHT: 46533533, DARK: 34743446
};
const ATTRIBUTES = Object.keys(MONSTERS);
/** The Attributes that a card text names. */
export const attributesIn = text => ATTRIBUTES.filter(a => new RegExp(`\\b${a}\\b`).test(text));

/**
 * What a route can need besides its first card, in the order it's tried. "any" is a monster whose Attribute none of the
 * route's cards name. A verdict refers to one by its place here, so new ones go at the end (and VERSION goes up in
 * probe-search-routes.mjs).
 */
export const HELP = [
    { say: '' },
    { say: '1 other card in hand', hand: ['trap'] },
    { say: '1 other monster in hand', hand: ['any'] },
    { say: '1 other monster on your field', field: ['any'] },
    ...ATTRIBUTES.flatMap(a => [
        { say: `1 other ${a} monster in hand`, hand: [a], only: a },
        { say: `1 other ${a} monster on your field`, field: [a], only: a }
    ]),
    { say: '2 other cards in hand', hand: ['any', 'trap'] }
];

const CORE_SCRIPTS = ['constant.lua', 'utility.lua'];

/** Loads the engine once; { check, codes: the passcodes it knows }. */
export async function createPlayer(engine) {
    const { rows } = engineCards(engine);
    const {
        default: createCore, OcgDuelMode: Mode, OcgLocation: L, OcgPosition: P, OcgMessageType: M, OcgResponseType: R,
        OcgProcessResult, SelectIdleCMDAction: Idle
    } = await import(pathToFileURL(path.join(ROOT, 'node_modules/@n1xx1/ocgcore-wasm/dist/index.js')).href);
    const lib = await createCore({ sync: true });
    const LANDED = { [L.HAND]: 'h', [L.MZONE]: 'f', [L.SZONE]: 's', [L.GRAVE]: 'g', [L.REMOVED]: 'b', [L.EXTRA]: 'e' };

    const readScript = scriptReader(engine), scripts = new Map();
    const script = name => {
        if (!scripts.has(name)) {
            const code = Number((/^c(\d+)\.lua$/.exec(name) || [])[1]), alias = code && rows.has(code) ? rows.get(code).alias : 0;
            scripts.set(name, readScript(name) || (alias ? readScript(`c${alias}.lua`) : ''));
        }
        return scripts.get(name);
    };
    const data = new Map();
    const card = code => {
        if (!data.has(code)) data.set(code, rows.has(code) ? cardData(rows.get(code)) : { ...TOKEN, code });
        return data.get(code);
    };
    const alias = code => (rows.has(code) && rows.get(code).alias) || code;
    const same = (a, b) => a === b || alias(a) === alias(b);
    const nameOf = code => (rows.has(code) ? rows.get(code).name : `#${code}`);
    // The same functions for every duel, as the wasm binding never lets go of them
    const side = { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 1 };
    const setup = {
        flags: Mode.MODE_MR5 | Mode.PSEUDO_SHUFFLE, seed: [1n, 1n, 1n, 1n], team1: side, team2: side,
        cardReader: card, scriptReader: name => script(path.posix.basename(name)), errorHandler: () => {}
    };

    /** The first free place a card can go to. */
    const place = (mask, player) => {
        const taken = Number(BigInt.asUintN(32, BigInt(mask)));
        for (const [whose, location, from, n] of [[0, L.MZONE, 0, 7], [0, L.SZONE, 8, 8], [1, L.MZONE, 16, 7], [1, L.SZONE, 24, 8]]) {
            for (let sequence = 0; sequence < n; sequence++) {
                if (!(taken & (1 << (from + sequence)))) return { player: player === 1 ? 1 - whose : whose, location, sequence };
            }
        }
        return { player: 0, location: L.MZONE, sequence: 0 };
    };

    /** One duel. { ok, stage: how many of the route's cards were fetched, landed: where each went, points, log } */
    function play(route, help, answers) {
        const duel = lib.createDuel(setup);
        const points = [], log = [];
        let stage = 0, landed = '', done = false, links = [], working = 0, chosen = 0, actions = 0, refused = false;
        const pick = options => {
            if (options.length < 2) return options[0];
            const answer = answers[points.length] || 0;
            points.push({ n: options.length, stage });
            return options[Math.min(answer, options.length - 1)];
        };
        const say = response => lib.duelSetResponse(duel, response);
        const inRoute = code => route.findIndex(c => same(c, code));
        // Which card to choose: the next one of the route from the Deck, then something outside the route, and one of
        // its own cards only when nothing else will do
        const worth = c => {
            if (c.location === L.DECK && route[stage + 1] && same(c.code, route[stage + 1])) return 0;
            const at = inRoute(c.code);
            return at < 0 ? 1 : at < stage ? 2 : 3;
        };
        /** The orders in which to choose from these cards: every different card once at the front. */
        const orders = cards => {
            const list = cards.map((c, i) => ({ code: c.code, location: c.location, i, worth: worth(c) })).sort((a, b) => a.worth - b.worth), seen = new Set();
            return list.filter(c => !seen.has(`${c.code}:${c.location}`) && seen.add(`${c.code}:${c.location}`))
                .map(c => [c.i, ...list.filter(o => o.i !== c.i).map(o => o.i)]);
        };
        const some = m => pick(orders(m.selects)).slice(0, Math.max(1, m.min));

        const answer = {
            [M.SELECT_IDLECMD](m) {
                if (m.player !== 0 || ++actions > MAX_ACTIONS) { done = true; return; }
                const plays = [], seen = new Set();
                const add = (cards, action, wanted) => cards.forEach((c, index) => {
                    if (c.controller !== 0 || !wanted(inRoute(c.code))) return;
                    const key = action === Idle.SELECT_SUMMON ? `summon ${c.code}` : `${action} ${index}`;
                    if (!seen.has(key) && seen.add(key)) plays.push({ action, index });
                });
                const its = at => at === stage, others = at => at >= 0 && at !== stage;
                add(m.activates, Idle.SELECT_ACTIVATE, its);
                add(m.special_summons, Idle.SELECT_SPECIAL_SUMMON, its);
                add(m.summons, Idle.SELECT_SUMMON, its);
                add(m.activates, Idle.SELECT_ACTIVATE, others);
                add(m.special_summons, Idle.SELECT_SPECIAL_SUMMON, others);
                add(m.summons, Idle.SELECT_SUMMON, at => at < 0);
                add(m.summons, Idle.SELECT_SUMMON, others);
                if (m.to_ep) plays.push({ action: Idle.TO_EP, index: null });
                if (plays.length) say({ type: R.SELECT_IDLECMD, ...pick(plays) });
                else done = true;
            },
            [M.SELECT_BATTLECMD]() { done = true; },
            [M.SELECT_CHAIN](m) {
                const mine = m.player !== 0 ? [] : m.selects.map((c, i) => ({ i, at: inRoute(c.code) })).filter(c => c.at >= 0)
                    .sort((a, b) => (b.at === stage) - (a.at === stage)).map(c => c.i);
                say({ type: R.SELECT_CHAIN, index: pick(!m.forced || !m.selects.length ? [...mine, null] : mine.length ? mine : [0]) });
            },
            [M.SELECT_EFFECTYN]() { say({ type: R.SELECT_EFFECTYN, yes: pick([true, false]) }); },
            [M.SELECT_YESNO]() { say({ type: R.SELECT_YESNO, yes: pick([true, false]) }); },
            [M.SELECT_OPTION](m) { say({ type: R.SELECT_OPTION, index: pick(m.options.map((_, i) => i)) }); },
            [M.SELECT_CARD](m) { say({ type: R.SELECT_CARD, indicies: some(m) }); },
            [M.SELECT_TRIBUTE](m) { say({ type: R.SELECT_TRIBUTE, indicies: some(m) }); },
            [M.SELECT_UNSELECT_CARD](m) {
                const enough = m.can_finish && chosen >= Math.max(1, m.min);
                chosen = enough ? 0 : chosen + 1;
                say({ type: R.SELECT_UNSELECT_CARD, index: enough ? null : pick(orders(m.select_cards))[0] });
            },
            [M.SELECT_SUM](m) {
                const list = [];
                for (let i = 0, sum = 0; i < m.selects.length && sum < m.amount; i++) {
                    list.push(i);
                    sum += m.selects[i].amount & 0xffff;
                }
                say({ type: R.SELECT_SUM, indicies: list });
            },
            [M.SELECT_PLACE](m) { say({ type: R.SELECT_PLACE, places: [place(m.field_mask, m.player)] }); },
            [M.SELECT_DISFIELD](m) { say({ type: R.SELECT_DISFIELD, places: [place(m.field_mask, m.player)] }); },
            [M.SELECT_POSITION](m) { say({ type: R.SELECT_POSITION, position: [P.FACEUP_ATTACK, P.FACEUP_DEFENSE, P.FACEDOWN_DEFENSE].find(p => m.positions & p) }); },
            [M.SELECT_COUNTER](m) { say({ type: R.SELECT_COUNTER, counters: m.cards.map((_, i) => (i ? 0 : m.count)) }); },
            [M.SORT_CARD]() { say({ type: R.SORT_CARD, order: null }); },
            [M.SORT_CHAIN]() { say({ type: R.SORT_CARD, order: null }); },
            [M.ANNOUNCE_NUMBER](m) { say({ type: R.ANNOUNCE_NUMBER, value: pick(m.options.map((_, i) => i)) }); },
            [M.ANNOUNCE_RACE](m) {
                let bit = 1n;
                while (!(BigInt(m.available) & bit)) bit <<= 1n;
                say({ type: R.ANNOUNCE_RACE, races: [bit] });
            },
            [M.ANNOUNCE_ATTRIB](m) {
                let bit = 1;
                while (!(m.available & bit)) bit <<= 1;
                say({ type: R.ANNOUNCE_ATTRIB, attributes: [bit] });
            },
            [M.ANNOUNCE_CARD]() { say({ type: R.ANNOUNCE_CARD, card: route[Math.min(stage + 1, route.length - 1)] }); },
            [M.ROCK_PAPER_SCISSORS]() { say({ type: R.ROCK_PAPER_SCISSORS, value: 1 }); }
        };
        const watch = {
            [M.NEW_TURN](m) { if (m.player === 1) done = true; },
            [M.WIN]() { done = true; },
            [M.RETRY]() { refused = done = true; }, // the engine didn't take the answer
            [M.CHAINING](m) { links[m.chain_size] = working = m.code; log.push(`Uses ${nameOf(m.code)}`); },
            [M.CHAIN_SOLVING](m) { working = links[m.chain_size]; },
            [M.CHAIN_END]() { links = []; working = 0; },
            [M.SUMMONING](m) { log.push(`Normal Summons ${nameOf(m.code)}`); },
            // The next card leaves the Deck, and it's the card before it that does it
            [M.MOVE](m) {
                const next = route[stage + 1];
                if (!next || m.from.location !== L.DECK || m.from.controller !== 0 || !same(m.card, next) || !working || !same(working, route[stage])) return;
                stage++;
                landed += LANDED[m.to.location] || '?';
                log.push(`=> gets ${nameOf(next)} (${landed.at(-1)})`);
                if (stage === route.length - 1) done = true;
            }
        };

        try {
            CORE_SCRIPTS.forEach(name => lib.loadScript(duel, name, script(name)));
            const put = (code, location, sequence = 0, position = P.FACEDOWN, player = 0) =>
                lib.duelNewCard(duel, { team: player, duelist: 0, code, controller: player, location, sequence, position });
            route.slice(1).forEach(code => put(code, L.DECK));
            for (let i = 0; i < 8; i++) [0, 1].forEach(player => put(FILLER, L.DECK, 0, P.FACEDOWN, player));
            put(route[0], L.HAND);
            (help.hand || []).forEach(code => put(code, L.HAND));
            (help.field || []).forEach((code, i) => put(code, L.MZONE, i, P.FACEUP_ATTACK));
            lib.startDuel(duel);
            for (let step = 0; step < MAX_STEPS && !done; step++) {
                const status = lib.duelProcess(duel);
                for (const m of lib.duelGetMessage(duel)) {
                    if (done) break;
                    if (watch[m.type]) watch[m.type](m);
                    else if (answer[m.type]) answer[m.type](m);
                }
                if (status === OcgProcessResult.END) break;
            }
        } catch (err) {
            log.push(`Stopped: ${err.message}`);
        } finally {
            lib.destroyDuel(duel);
        }
        return { ok: stage === route.length - 1, stage, landed, points, log, refused };
    }

    /** Looks for a way of making the choices that plays the whole route. */
    function solve(route, help) {
        const open = [{ answers: [], stage: 0, changed: 0 }];
        let best = null, duels = 0;
        while (open.length && duels < MAX_DUELS) {
            open.sort((a, b) => b.stage - a.stage || a.changed - b.changed);
            const { answers, changed } = open.shift(), result = play(route, help, answers);
            duels++;
            if (!best || result.stage > best.stage) best = result;
            if (result.ok) break;
            result.points.forEach(({ n, stage }, k) => {
                if (k < answers.length) return;
                for (let other = 1; other < Math.min(n, MAX_ANSWERS); other++) {
                    open.push({ answers: [...answers, ...Array(k - answers.length).fill(0), other], stage, changed: changed + 1 });
                }
            });
        }
        return { ...best, duels };
    }

    /**
     * Whether a route works, and with how little. `attributes`: those its cards' texts name.
     * @returns {{ ok: boolean, need: number, landed: string, stage: number, duels: number, log: string[] }}
     *   need: a place in HELP; landed: per card where it went (h hand, f field, s Spell & Trap Zone, g GY, b banished)
     */
    function check(route, attributes) {
        const any = MONSTERS[ATTRIBUTES.find(a => !attributes.includes(a))] || FILLER;
        const card = kind => (kind === 'any' ? any : kind === 'trap' ? TRAP : MONSTERS[kind]);
        let duels = 0, best = null;
        for (const [need, help] of HELP.entries()) {
            if (help.only && !attributes.includes(help.only)) continue;
            const result = solve(route, { hand: (help.hand || []).map(card), field: (help.field || []).map(card) });
            duels += result.duels;
            if (result.ok) return { ...result, need, duels };
            if (!best || result.stage > best.stage) best = result;
        }
        return { ...best, need: 0, duels };
    }
    return { check, codes: new Set(rows.keys()) };
}
