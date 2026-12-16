// Runs one generic searcher in ocgcore from a set starting position and reports what it can fetch.
//
// The question a probe answers: with this test deck in the Deck and this starting position (the searcher in hand or
// in the GY, maybe one more card in hand, on the field or in the GY), can the searcher be activated on turn 1, and
// which Deck cards does the engine offer when it adds or Special Summons one? The card's own Lua script decides,
// so conditions ("If you control a face-up Level 1 monster"), costs ("Tribute 1 Winged Beast monster") and
// relations ("with the same Level the Tributed monster had") need no reading of the card text.
//
// A probe is one duel. Prompts the probe can't judge (which cost to pay, which mode to use, which target) are choice
// points: `choices[k]` answers the k-th one (default 0), and the result lists every choice point with how many answers
// it had, so scripts/probe-generic-searchers.mjs can run the other answers too.
import {
    createDuelInstance,
    getCardByCode,
    getScript,
    OcgDuelMode,
    OcgLocation,
    OcgPosition,
    OcgMessageType,
    OcgResponseType,
    OcgProcessResult,
    SelectIdleCMDAction
} from './card-engine.mjs';

// HINTMSG_* (constant.lua): what the next card selection is for
export const HINT = {
    RELEASE: 500, DISCARD: 501, DESTROY: 502, REMOVE: 503, TOGRAVE: 504, RTOHAND: 505, ATOHAND: 506, TODECK: 507,
    SUMMON: 508, SPSUMMON: 509, SET: 510, FACEUP: 514, EQUIP: 518, CONFIRM: 526, TOFIELD: 527, SELF: 529, TARGET: 551
};
const HINT_NAMES = Object.fromEntries(Object.entries(HINT).map(([k, v]) => [v, k.toLowerCase()]));
// A selection with one of these hints that offers Deck (or Extra Deck) cards is the fetch
const FETCH_HINTS = new Set([HINT.ATOHAND, HINT.SPSUMMON]);
const HINT_SELECTMSG = 3;
const MAX_STEPS = 400;
const MAX_ACTIVATIONS = 3; // a Field or Continuous Spell: activate the card, then its effect on the field

// Every card the duel can touch needs its script cached first (the engine's script reader is synchronous)
const scriptReady = new Set();
export async function cacheScripts(codes) {
    for (const code of codes) {
        if (scriptReady.has(code)) continue;
        scriptReady.add(code);
        const card = getCardByCode(code);
        if (!card) continue;
        await getScript(`c${code}.lua`);
        if (card.alias) await getScript(`c${card.alias}.lua`);
    }
}

function firstOpenPlace(fieldMask, wantMonster) {
    const mask = Number(BigInt.asUintN(32, BigInt(fieldMask)));
    for (let seq = 0; seq < 7; seq++) if (wantMonster && (mask & (1 << seq)) === 0) return { player: 0, location: OcgLocation.MZONE, sequence: seq };
    for (let seq = 0; seq < 5; seq++) if ((mask & (1 << (8 + seq))) === 0) return { player: 0, location: OcgLocation.SZONE, sequence: seq };
    if ((mask & (1 << 13)) === 0) return { player: 0, location: OcgLocation.SZONE, sequence: 5 };
    for (let seq = 0; seq < 7; seq++) if ((mask & (1 << seq)) === 0) return { player: 0, location: OcgLocation.MZONE, sequence: seq };
    for (let seq = 0; seq < 7; seq++) if ((mask & (1 << (16 + seq))) === 0) return { player: 1, location: OcgLocation.MZONE, sequence: seq };
    return { player: 0, location: OcgLocation.MZONE, sequence: 0 };
}

/**
 * @param {object} setup
 *   searcher     passcode of the generic searcher
 *   from         'hand' (default) or 'gy': where the searcher starts
 *   main, extra  passcodes of the Deck and Extra Deck (the searcher's own copies are left out by the caller)
 *   hand         other passcodes in hand
 *   field        passcodes face-up on your field (monsters in Main Monster Zones, Spells in Spell & Trap Zones)
 *   gy           passcodes in your GY
 *   oppField     passcodes face-up on the opponent's field
 *   normalSummon passcode in hand to Normal Summon before the searcher is activated
 *   choices      forced answers per choice point (index = choice point number)
 * The duel runs on after a fetch (a card like Pre-Preparation of Rites fetches twice, the second time a card that
 * depends on the first), taking the offered card `choices` names (a 'fetch' choice point), until the turn is back
 * at the Main Phase prompt.
 * @returns {{ activated: boolean, summoned: boolean|null, fetches: object[], picked: object[], choicePoints: object[],
 *   error?: string, log: string[] }}
 *   fetches  per fetch prompt: { hint ('atohand' | 'spsummon'), codes (distinct offered passcodes), fromExtra }
 *   picked   every other card the probe selected (costs, targets, reveals): { code, location, hint }
 */
export async function probeSearcher(setup) {
    const {
        searcher, from = 'hand', main = [], extra = [], hand = [], field = [], gy = [], oppField = [],
        normalSummon = null, choices = [], debug = false
    } = setup;
    await cacheScripts([searcher, ...main, ...extra, ...hand, ...field, ...gy, ...oppField]);

    const { lib, duel } = await createDuelInstance({
        flags: OcgDuelMode.MODE_MR5 | OcgDuelMode.PSEUDO_SHUFFLE,
        team1: { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 1 },
        team2: { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 1 },
        errorHandler: () => {}
    });
    const put = (player, code, location, sequence = 0, position = OcgPosition.FACEDOWN) =>
        lib.duelNewCard(duel, { team: player, duelist: 0, code, controller: player, location, sequence, position });
    for (const code of main) put(0, code, OcgLocation.DECK);
    for (const code of extra) put(0, code, OcgLocation.EXTRA);
    put(0, searcher, from === 'gy' ? OcgLocation.GRAVE : OcgLocation.HAND, 0, from === 'gy' ? OcgPosition.FACEUP_ATTACK : OcgPosition.FACEDOWN);
    for (const code of hand) put(0, code, OcgLocation.HAND);
    let mSeq = 0;
    let sSeq = 0;
    for (const code of field) {
        const card = getCardByCode(code);
        const monster = card && (card.type & 0x1);
        if (monster) put(0, code, OcgLocation.MZONE, mSeq++, OcgPosition.FACEUP_ATTACK);
        else if (card && (card.type & 0x80000)) put(0, code, OcgLocation.SZONE, 5, OcgPosition.FACEUP); // Field Spell
        else put(0, code, OcgLocation.SZONE, sSeq++, OcgPosition.FACEUP);
    }
    for (const code of gy) put(0, code, OcgLocation.GRAVE, 0, OcgPosition.FACEUP_ATTACK);
    let oSeq = 0;
    for (const code of oppField) put(1, code, OcgLocation.MZONE, oSeq++, OcgPosition.FACEUP_ATTACK);
    lib.startDuel(duel);

    const log = [];
    const say = (s) => { log.push(s); if (debug) console.log('[probe]', s); };
    const nameOf = (code) => getCardByCode(code)?.name || `#${code}`;
    const choicePoints = [];
    const choose = (kind, n, detail) => {
        const k = choicePoints.length;
        const forced = choices[k];
        const pick = forced != null && forced < n ? forced : 0;
        choicePoints.push({ kind, n, pick, at: result.fetches.length, ...detail });
        return pick;
    };

    const result = { activated: false, summoned: normalSummon ? false : null, fetches: [], picked: [], choicePoints, log };
    let hint = 0;
    let activations = 0;
    let done = false;
    const respond = (r) => lib.duelSetResponse(duel, r);
    // SELECT_UNSELECT_CARD: cards picked so far in this selection
    let unselectPicked = 0;
    const isSearcher = (code) => code === searcher || getCardByCode(code)?.alias === searcher;
    // Only the searcher's own prompts count: picks once its activation has started (its costs and targets), fetches
    // while its chain link resolves. A card the setup puts on the field can fetch by itself first (Veda Kalarcanum's
    // Standby Phase effect Special Summons a "Veda" monster from the Deck), and that isn't the searcher's doing.
    let started = false;
    let searcherLink = 0;
    let resolving = false;
    const pickedOf = (cards) => {
        if (!started) return;
        for (const c of cards) if (c && c.controller === 0 && !isSearcher(c.code)) result.picked.push({ code: c.code, location: c.location, hint: HINT_NAMES[hint] || hint, at: result.fetches.length });
    };

    const fetchOf = (cards) => {
        if (!resolving) return null;
        const offered = cards.filter(c => c.controller === 0 && (c.location === OcgLocation.DECK || c.location === OcgLocation.EXTRA));
        if (!offered.length || !FETCH_HINTS.has(hint)) return null;
        return {
            hint: HINT_NAMES[hint] || hint,
            codes: [...new Set(offered.map(c => c.code))],
            fromExtra: offered.some(c => c.location === OcgLocation.EXTRA)
        };
    };

    try {
        for (let stepCount = 0; stepCount < MAX_STEPS && !done; stepCount++) {
            const status = lib.duelProcess(duel);
            const msgs = lib.duelGetMessage(duel);
            for (const m of msgs) {
                if (done) break;
                switch (m.type) {
                    case OcgMessageType.HINT:
                        if (m.hint_type === HINT_SELECTMSG && m.player === 0) hint = Number(m.hint);
                        break;
                    case OcgMessageType.CHAINING:
                        if (isSearcher(m.code) && started) { result.activated = true; searcherLink = m.chain_size; say(`activated ${nameOf(m.code)}`); }
                        break;
                    case OcgMessageType.CHAIN_SOLVING:
                        resolving = searcherLink > 0 && m.chain_size === searcherLink;
                        break;
                    case OcgMessageType.CHAIN_SOLVED:
                        if (m.chain_size === searcherLink) resolving = false;
                        break;
                    case OcgMessageType.CHAIN_END:
                        searcherLink = 0;
                        resolving = false;
                        break;
                    case OcgMessageType.SUMMONING:
                        if (normalSummon && m.code === normalSummon) { result.summoned = true; say(`Normal Summoned ${nameOf(m.code)}`); }
                        break;
                    case OcgMessageType.RETRY:
                        result.error = 'engine refused a response';
                        done = true;
                        break;
                    case OcgMessageType.WIN:
                        done = true;
                        break;
                    case OcgMessageType.SELECT_IDLECMD: {
                        if (m.player !== 0) { done = true; break; }
                        // Normal Summon first, if asked
                        if (normalSummon && !result.summoned) {
                            const i = m.summons.findIndex(c => c.code === normalSummon && c.location === OcgLocation.HAND);
                            if (i < 0) { say(`can't Normal Summon ${nameOf(normalSummon)}`); done = true; break; }
                            respond({ type: OcgResponseType.SELECT_IDLECMD, action: SelectIdleCMDAction.SELECT_SUMMON, index: i });
                            break;
                        }
                        if (result.fetches.length || activations >= MAX_ACTIVATIONS) { done = true; break; }
                        const mine = m.activates.map((a, i) => ({ ...a, i })).filter(a => a.controller === 0 && isSearcher(a.code));
                        if (!mine.length) { say(activations ? 'no further activation' : 'not activatable'); done = true; break; }
                        const pick = mine.length > 1 ? choose('activate', mine.length, { offered: mine.map(a => `${a.location}:${a.description}`) }) : 0;
                        activations++;
                        started = true;
                        respond({ type: OcgResponseType.SELECT_IDLECMD, action: SelectIdleCMDAction.SELECT_ACTIVATE, index: mine[pick].i });
                        break;
                    }
                    case OcgMessageType.SELECT_BATTLECMD:
                        done = true;
                        break;
                    case OcgMessageType.SELECT_CHAIN: {
                        // Never chain anything (the opponent has nothing; your own triggers stay out of it)
                        respond({ type: OcgResponseType.SELECT_CHAIN, index: m.forced && m.selects.length ? 0 : null });
                        break;
                    }
                    case OcgMessageType.SELECT_EFFECTYN:
                        respond({ type: OcgResponseType.SELECT_EFFECTYN, yes: isSearcher(m.code) });
                        break;
                    case OcgMessageType.SELECT_YESNO: {
                        // "You can add..." on the searcher's own resolution: yes. A later "then you can..." doesn't
                        // matter (the probe has stopped by then)
                        respond({ type: OcgResponseType.SELECT_YESNO, yes: true });
                        break;
                    }
                    case OcgMessageType.SELECT_OPTION: {
                        const pick = choose('option', m.options.length, { offered: m.options.map(String) });
                        respond({ type: OcgResponseType.SELECT_OPTION, index: pick });
                        break;
                    }
                    case OcgMessageType.SELECT_CARD: {
                        const f = m.player === 0 && fetchOf(m.selects);
                        if (f) {
                            result.fetches.push(f);
                            say(`fetch (${f.hint}): ${f.codes.map(nameOf).join(', ')}`);
                        }
                        const n = m.selects.length;
                        const pick = n > Math.max(1, m.min)
                            ? choose(f ? 'fetch' : 'select', n, { hint: HINT_NAMES[hint] || hint, offered: m.selects.map(c => ({ code: c.code, location: c.location })) })
                            : 0;
                        const indicies = Array.from({ length: Math.min(n, Math.max(1, m.min)) }, (_, j) => (pick + j) % n);
                        if (!f) pickedOf(indicies.map(j => m.selects[j]));
                        respond({ type: OcgResponseType.SELECT_CARD, indicies });
                        break;
                    }
                    case OcgMessageType.SELECT_UNSELECT_CARD: {
                        if (m.can_finish && unselectPicked >= Math.max(1, m.min)) {
                            unselectPicked = 0;
                            respond({ type: OcgResponseType.SELECT_UNSELECT_CARD, index: null });
                            break;
                        }
                        // Each pick of a group selection is offered on its own (Pre-Preparation of Rites: the Ritual
                        // Spell, then the Ritual Monster it names), so each Deck pick is a fetch
                        const f = m.player === 0 && fetchOf(m.select_cards);
                        if (f) {
                            result.fetches.push(f);
                            say(`fetch (${f.hint}): ${f.codes.map(nameOf).join(', ')}`);
                        }
                        const n = m.select_cards.length;
                        if (!n) { result.error = 'empty selection'; done = true; break; }
                        const pick = unselectPicked === 0 && n > 1
                            ? choose(f ? 'fetch' : 'select', n, { hint: HINT_NAMES[hint] || hint, offered: m.select_cards.map(c => ({ code: c.code, location: c.location })) })
                            : 0;
                        unselectPicked++;
                        if (!f) pickedOf([m.select_cards[Math.min(pick, n - 1)]]);
                        respond({ type: OcgResponseType.SELECT_UNSELECT_CARD, index: Math.min(pick, n - 1) });
                        break;
                    }
                    case OcgMessageType.SELECT_TRIBUTE: {
                        const n = m.selects.length;
                        const pick = n > Math.max(1, m.min) ? choose('select', n, { hint: 'release', offered: m.selects.map(c => ({ code: c.code, location: c.location })) }) : 0;
                        const indicies = Array.from({ length: Math.min(n, Math.max(1, m.min)) }, (_, j) => (pick + j) % n);
                        pickedOf(indicies.map(j => m.selects[j]));
                        respond({ type: OcgResponseType.SELECT_TRIBUTE, indicies });
                        break;
                    }
                    case OcgMessageType.SELECT_SUM: {
                        // Take cards in order until the sum is reached (good enough for a cost)
                        let sum = 0;
                        const indicies = [];
                        for (let j = 0; j < m.selects.length && sum < m.amount; j++) { indicies.push(j); sum += m.selects[j].amount & 0xffff; }
                        pickedOf(indicies.map(j => m.selects[j]));
                        respond({ type: OcgResponseType.SELECT_SUM, indicies });
                        break;
                    }
                    case OcgMessageType.SELECT_PLACE:
                    case OcgMessageType.SELECT_DISFIELD: {
                        const place = firstOpenPlace(m.field_mask, true);
                        if (m.player === 1) place.player = 1 - place.player;
                        respond({ type: m.type === OcgMessageType.SELECT_PLACE ? OcgResponseType.SELECT_PLACE : OcgResponseType.SELECT_DISFIELD, places: [place] });
                        break;
                    }
                    case OcgMessageType.SELECT_POSITION: {
                        const order = [OcgPosition.FACEUP_ATTACK, OcgPosition.FACEUP_DEFENSE, OcgPosition.FACEDOWN_DEFENSE, OcgPosition.FACEDOWN_ATTACK];
                        respond({ type: OcgResponseType.SELECT_POSITION, position: order.find(p => (m.positions & p) !== 0) ?? OcgPosition.FACEUP_ATTACK });
                        break;
                    }
                    case OcgMessageType.SELECT_COUNTER:
                        respond({ type: OcgResponseType.SELECT_COUNTER, counters: m.cards.map((c, j) => (j === 0 ? m.count : 0)) });
                        break;
                    case OcgMessageType.SORT_CARD:
                    case OcgMessageType.SORT_CHAIN:
                        respond({ type: OcgResponseType.SORT_CARD, order: null });
                        break;
                    case OcgMessageType.ANNOUNCE_NUMBER: {
                        const pick = choose('number', m.options.length, { offered: m.options.map(String) });
                        respond({ type: OcgResponseType.ANNOUNCE_NUMBER, value: pick });
                        break;
                    }
                    case OcgMessageType.ANNOUNCE_RACE: {
                        const avail = BigInt(m.available);
                        let bit = 1n;
                        while (bit && !(avail & bit)) bit <<= 1n;
                        respond({ type: OcgResponseType.ANNOUNCE_RACE, races: [bit] });
                        break;
                    }
                    case OcgMessageType.ANNOUNCE_ATTRIB: {
                        let bit = 1;
                        while (bit < 0x80 && !(m.available & bit)) bit <<= 1;
                        respond({ type: OcgResponseType.ANNOUNCE_ATTRIB, attributes: [bit] });
                        break;
                    }
                    case OcgMessageType.ANNOUNCE_CARD:
                        respond({ type: OcgResponseType.ANNOUNCE_CARD, card: 4206964 });
                        break;
                    case OcgMessageType.ROCK_PAPER_SCISSORS:
                        respond({ type: OcgResponseType.ROCK_PAPER_SCISSORS, value: 1 });
                        break;
                    default:
                        break;
                }
            }
            if (status === OcgProcessResult.END) break;
        }
    } catch (err) {
        result.error = err.message;
    } finally {
        lib.destroyDuel(duel);
    }
    return result;
}
