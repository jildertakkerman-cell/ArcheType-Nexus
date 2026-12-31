// scripts/probe-search-routes.mjs
// Plays the Search map's routes in the duel engine: "Bonfire gets Snake-Eyes Poplar, which gets Divine Temple of the
// Snake-Eye, which gets Snake-Eyes Flamberge Dragon". The map's links say what one card can find; this says whether a
// row of them works in one turn, going first, and what else it needs.
//
//   node scripts/probe-search-routes.mjs                 play what's new or changed, write the verdicts
//   node scripts/probe-search-routes.mjs --check         the same, but write nothing
//   node scripts/probe-search-routes.mjs --all --minutes=120
//                                                        play everything again (about an hour with --jobs=11)
//   node scripts/probe-search-routes.mjs --minutes=25    stop after this long; the rest is played next time
//   node scripts/probe-search-routes.mjs --engine=<dir>  use engine data fetched earlier (<dir>/scripts and <dir>/babel)
//   node scripts/probe-search-routes.mjs --jobs=4        how many processes share the work
//   node scripts/probe-search-routes.mjs --route="Bonfire > Snake-Eye Ash > Snake-Eyes Flamberge Dragon"
//                                                        play this one, and show how it goes
//
// Runs every week between probe-search-links.mjs and build-search-links.js, with ProjectIgnis' current scripts:
// 1. Collects the routes of one, two and three steps between all cards of the All cards list. A route starts with a
//    card that can be in the opening hand and has no Forbidden cards. After a card that's sent to the GY or banished it
//    only goes on when that card's text has something to do there.
// 2. Plays each of them (lib/route-player.mjs), those between cards from tournament top-cut lists first. A longer route
//    is only played when the route up to its last card works, and one of three steps when it also works without its
//    first card (or can't, because its second card has to come from the Deck: to the GY, or Summoned by the first one).
//    A step can need a second card in the Deck, such as a Ritual Spell that mentions the Ritual Monster it adds:
//    partnerFinder() in lib/search-data.js says which ones to try.
//    A route can also start with an Extra Deck monster, for those who have a way to Summon it: two steps then.
//    What only some texts ask for, such as "a card effect that destroys" the card or a card in a Pendulum Zone, takes long
//    to try. So for a step that's new or changed that's first done with a few of the cards that a search finds, and with
//    the others only what worked for those. A route of two steps only gets what its own steps take, one of three nothing.
// 3. Asks the engine after every route of two steps or fewer which Extra Deck monsters can be Summoned: with what the
//    route left on the field, or by its last card's effect. What materials they take is never read from their texts.
//    Only Fusion Summons with materials that the route doesn't have are played one by one, with materials that the
//    engine accepts for that monster (materialFinder() in lib/search-data.js says which ones to offer it).
//    Some can also be Summoned by a rule of their own, "by using 1 "Zoodiac" monster you control" (ownWayOf() in
//    lib/search-needs.js). The engine then says whether their usual materials were there as well, as the map quotes one of the two.
//    And some get a card out of the Deck when they're sent to the GY. So a route that ends with a card that can send one
//    there from the Extra Deck, as Nadir Servant does, is played with each of those.
// 4. What such a monster gets out of the Deck is known from the routes that start with it. "A gets B, both make C, and
//    that gets D" is put together from those two, so it isn't written down; but it's checked for every A, B and C, and
//    the cards that C doesn't get there, for instance because B's effect only allows Dragons, are listed ("lacks"). D can
//    also be an Extra Deck monster that's Summoned with C, such as Dark Magician of Destruction by banishing it, for which a
//    Spell has to be activated that turn. With two cards like B that's a route of four steps, the only ones there are. When
//    C only gets D in the GY, and the cards before it don't send it there, a way to do that is what the route still needs.
// 5. Tries which cards can send one to the GY, for the routes that need that: "a way to send Rainbow Bridge of Salvation to
//    the GY, such as Ariane the Labrynth Servant".
// 6. Writes scripts/data/search-routes.json, for build-search-links.js:
//      needs    what a route can need besides its first card: HELP in lib/route-player.mjs, and then what only some texts
//               ask for ("a "Regenesis" monster on your field", "1 other Spell in hand"), new ones at the end
//      cards    per card a mark of its script and stats; when that changes, its routes are played again. After a dot one
//               of what it may need by its text: when that changes, only those are that don't work, or need such a thing
//      routes   per target, per "<cards in between>": the first cards. One that works has "=" with its need (a place in
//               needs) and where each card went (h hand, f field, s Spell & Trap Zone, g GY, b banished, e face-up in the
//               Extra Deck, x the field, Summoned with the route's own cards, o the same by a rule of its own), and per "+"
//               a card that also has to be in the Deck. A "?" is a verdict from before one of the cards changed, when
//               there was no time left to play it again. Of the Extra Deck monsters only the ones that can be Summoned are
//               here, and with a "g" those that the card before them sends to the GY
//      senders  for the needs that say "a way to send it to the GY", to Tribute or to destroy it: per card, where it is then
//               (h hand, f field, s Set or in the Field Zone) and the kind of way, the cards that do so, of the archetypes of
//               the routes' first cards
//      lacks    per route that ends with an Extra Deck monster: what that doesn't get there, though it does otherwise
//      left     routes after which the Extra Deck monsters weren't looked up yet, or lacks, for lack of time
//    lib/search-data.js reads them.
//
// "Doesn't work" means that no way to play it was found: the player tries many choices, but not all.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { fetchEngine, engineCards, matchCards, scriptReader } from './lib/engine-data.mjs';
import { createPlayer, attributesIn, waysIn, goesOn, summonsIn, inCenter, declares, mixes, HELP, READY_TRAP, PLAIN } from './lib/route-player.mjs';

const require = createRequire(import.meta.url);
const { readCards, readLinks, readJson, partnerFinder, materialFinder, namedFinder, TRAP, ANY, eachRoute, readVerdict, restOf, isSummon, SENT, push } = require('./lib/search-data.js');

const { toGy, homeOf, shiftSay, ownWayOf } = require('./lib/search-needs.js');

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(SELF), '..');
const DATA = path.join(ROOT, 'scripts', 'data');
const OUT_FILE = path.join(DATA, 'search-routes.json');
const arg = (name, fallback) => { const a = process.argv.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : fallback; };
const flag = name => process.argv.includes(`--${name}`);

const VERSION = 3;              // one higher plays everything again: after a change in how routes are played
const CHUNK = 30;               // routes a process gets at a time
const STUCK = 90000;            // milliseconds for one of them; there are cards that have the engine try things without end
const PART = 100;               // Extra Deck monsters at a time for a route that takes too long with all of them
const MIN_KEPT = 0.6;           // when fewer of last week's routes still work, something is wrong with the check
const MANY_LOST = 0.01;         // ... and when fewer than that are gone, this many get a warning in the weekly log
const EXTRA_TYPES = 0x40 | 0x2000 | 0x800000 | 0x4000000; // the same in cards.cdb
const EXTRA_DECK = kind => kind >= 3 && kind <= 6, FUSION = 3, TRAP_CARD = 8;
/** Whether a card with this text Fusion Summons something: "Fusion Summon 1 Fusion Monster from your Extra Deck". */
const fuses = text => /\bFusion Summon (?:1|a|an|any|that|it)\b|\bFusion Summon\b[^.]*\bfrom your Extra Deck\b/.test(text);

/** Whether a card with this text sends something from the Extra Deck to the GY, by its effect or as its cost. */
const buriesExtra = text => /\bsend[^.●]*\bExtra Deck\b[^.●]*\b(?:GY|Graveyard)\b/i.test(text.replace(/\s+/g, ' '));

// ---------- The routes ----------

/**
 * { from: target -> the cards that get it; through: the same, without those that only send it to the GY or banish it when
 * it can't go on from there; partners(a, b): what the step from a to b may need in the Deck as well; extras(a): why, for its mark;
 * searchesOf(a, b): which of a's searches find b }, all passcodes.
 */
function readSteps(cards) {
    const engineFile = readJson(path.join(DATA, 'search-links-engine.json')), links = readLinks(cards, engineFile), { into } = links;
    const find = partnerFinder(cards, links, engineFile), byId = new Map(cards.map(c => [c.id, c])), known = new Map();
    const partners = (a, b) => {
        const key = `${a} ${b}`;
        if (!known.has(key)) known.set(key, find(byId.get(a), byId.get(b)).map(c => c.id));
        return known.get(key);
    };
    const from = new Map(), through = new Map(), searches = new Map();
    for (const card of cards.filter(c => !c.forbidden && !EXTRA_DECK(c.kind))) {
        const links = (into.get(card) || []).filter(l => !l.from.forbidden && l.from !== card);
        if (!links.length) continue;
        from.set(card.id, [...new Set(links.map(l => l.from.id))]);
        links.forEach(l => push(searches, `${l.from.id} ${card.id}`, `${l.from.id} ${l.kind} ${l.want || l.say}`));
        through.set(card.id, [...new Set(links.filter(l => l.kind !== 'gy' || goesOn(card.text)).map(l => l.from.id))]);
    }
    return { from, through, partners, extras: id => find.has(byId.get(id)), searchesOf: (a, b) => searches.get(`${a} ${b}`) || [] };
}

/**
 * What each card's routes depend on: its script, its stats, and what the player reads in its text; after a dot what
 * it may need: the cards it names, what has to happen to it, and what else only matters for the routes that don't work yet.
 * A card that declares a Type or Attribute has a mark of its own since the player tries more than the first one, and so has
 * one with a rule of its own to be Summoned by (hasOwnWay) since the player looks whether it's that.
 */
function marks(ids, codes, engine, textOf, namedOf, extrasOf, hasOwnWay) {
    const { rows } = engineCards(engine), read = scriptReader(engine);
    const hash = (what, length) => crypto.createHash('sha1').update(JSON.stringify(what)).digest('hex').slice(0, length);
    return new Map(ids.map(id => {
        const row = rows.get(codes.get(id));
        const named = namedOf(id), extras = extrasOf(id, row);
        const script = read(`c${row.id}.lua`) || (row.alias ? read(`c${row.alias}.lua`) : '');
        return [id, hash([script.replace(/\r\n/g, '\n'), row, attributesIn(textOf(id)), waysIn(textOf(id)), summonsIn(textOf(id)), ...(declares(script) ? ['declares'] : []), ...(hasOwnWay(id) ? ['own way'] : [])], 8) + (named.length || extras.length ? `.${hash(extras.length ? [named, extras] : named, 4)}` : '')];
    }));
}

// ---------- The processes that play ----------

async function work() {
    const { check, offers, lacking, unmade, sends } = await createPlayer(arg('engine'));
    const act = {
        check({ key, route, about }) {
            const { ok, need, say, landed, partners, duels } = check(route, about);
            return { key, first: ok ? need + landed : '', ...(ok && need < 0 && { say, landed }), partners, duels };
        },
        offers({ key, route, about, how, inParts }, { codes, mixed, own }) {
            if (!inParts) return { key, made: offers(route, about, how, codes, mixed, own) };
            const made = [];
            for (let i = 0; i < codes.length; i += PART) made.push(...offers(route, about, how, codes.slice(i, i + PART), mixed, own));
            return { key, made };
        },
        sends({ key, sender, route, home, deck }) {
            const { ok, duels } = sends(sender, route, home, deck);
            return { key, first: ok ? '1' : '', duels };
        },
        lacks: ({ key, route, about, how, goals }) => ({ key, lacks: goals.flatMap(({ need, cards, beside, named, isMade }) => (isMade ? unmade : lacking)(route, about, { ...how, need: how.need || need }, cards, beside, named)) })
    };
    let extra = null;
    process.on('message', async message => {
        if (message.extra) { extra = message.extra; return; }
        for (const one of message.list) { // one by one, so it's known which one doesn't end
            process.send({ done: act[message.job](one, extra) });
            await new Promise(setImmediate);
        }
        process.send({ next: true });
    });
    process.send({ ready: true });
}

/**
 * Keeps `jobs` processes busy. play(job, list, seen) has them do one of the jobs in work() for everything in the list; it
 * resolves when all is done or the time is up, to how many are left. A process that takes too long over one of them is
 * stopped and a new one goes on with the rest; that one is tried again with the Extra Deck in parts, and else counts as
 * having found nothing. extra() tells them the Extra Deck: { codes, mixed: those that mixes() is about, own: those with
 * a rule of their own to be Summoned by }.
 */
function crew(engine, jobs, until, nameOf) {
    let extra = null;
    const hire = async () => {
        const hand = fork(SELF, ['--work', `--engine=${engine}`], { execArgv: ['--no-warnings', '--max-old-space-size=1536'] });
        await new Promise((resolve, reject) => {
            hand.once('message', resolve);
            hand.once('exit', code => reject(new Error(`a process stopped (${code})`)));
        });
        if (extra) hand.send({ extra });
        return hand;
    };
    const fire = hand => { hand.removeAllListeners(); hand.kill(); };
    const hands = Array.from({ length: jobs }, hire), ready = Promise.all(hands);
    /** One process, until there's nothing left; `at` is its place in hands. */
    const keepBusy = (hand, at, job, queue, seen, chunk) => new Promise((resolve, reject) => {
        let share = [], clock = null, since = 0;
        const off = () => { clearTimeout(clock); hand.off('message', take).off('exit', stopped); };
        const stopped = code => { off(); reject(new Error(`a process stopped (${code})`)); };
        const watch = () => { clearTimeout(clock); since = Date.now(); clock = setTimeout(stuck, STUCK); };
        const stuck = () => {
            if (Date.now() - since > STUCK * 1.2) { watch(); return; } // the computer was asleep
            const one = share.shift(), again = job === 'offers' && !one.inParts;
            console.log(`Too long for the engine, so ${again ? 'once more in parts' : 'left out'}: ${one.key.split(' ').map(nameOf).join(' > ')} (${job}).`);
            off();
            fire(hand);
            queue.unshift(...(again ? [{ ...one, inParts: true }] : []), ...share);
            if (!again) seen({ key: one.key, first: '', partners: [], duels: 0, made: [], lacks: [] });
            hands[at] = hire();
            hands[at].then(hand => keepBusy(hand, at, job, queue, seen, chunk)).then(resolve, reject);
        };
        const next = () => {
            share = Date.now() < until ? queue.splice(0, chunk) : [];
            if (!share.length) { off(); resolve(); return; }
            hand.send({ job, list: [...share] });
            watch();
        };
        const take = ({ done, next: more }) => {
            if (more) { next(); return; }
            share.shift();
            seen(done);
            watch();
        };
        hand.on('message', take).on('exit', stopped);
        next();
    });
    const play = async (job, list, seen, chunk = CHUNK) => {
        await ready;
        const queue = [...list];
        await Promise.all(hands.map(async (hand, at) => keepBusy(await hand, at, job, queue, seen, chunk)));
        return queue.length;
    };
    return {
        play,
        async extra(all) { extra = all; (await Promise.all(hands)).forEach(hand => hand.send({ extra })); },
        stop: () => hands.forEach(hand => hand.then(fire, () => {}))
    };
}

// ---------- Everything ----------

/** One card per line, so a new verdict is a new line in git. */
const rowsJson = rows => `{\n${rows.map(([k, v]) => `${JSON.stringify(String(k))}: ${JSON.stringify(v)}`).join(',\n')}\n}`;

async function main() {
    const engine = arg('engine', '') ? path.resolve(arg('engine')) : await fetchEngine();
    let team = null;
    try {
        const { cards } = readCards();
        const byId = new Map(cards.map(c => [c.id, c])), textOf = id => byId.get(id).text;
        const inEngine = engineCards(engine), { rows } = inEngine, codes = matchCards(cards, inEngine);
        const idOf = new Map([...codes].map(([id, code]) => [code, id]));
        const readNamed = namedFinder(cards, readJson(path.join(DATA, 'search-links-engine.json'))), namedBy = new Map();
        /** What the text of a card wants on the field by name, and which Spells and Traps it wants. */
        const namedOf = id => { if (!namedBy.has(id)) namedBy.set(id, readNamed(byId.get(id))); return namedBy.get(id); };
        const codeOf = id => (id === TRAP ? READY_TRAP : id === ANY ? PLAIN : codes.get(id));
        const namedCodes = id => namedOf(id).map(({ fields, ...more }) => ({ ...more, fields: fields.map(list => list.map(codeOf)).filter(list => list.every(Boolean)) }));
        /** What check() wants to know about a route, with these partners per step. tries(say, i): whether to try that for the card in that place, of what takes long. */
        const about = (route, partners, tries = () => true) => {
            const texts = route.slice(0, -1).map(textOf); // of the last one nothing is used
            return { attributes: attributesIn(texts.join(' ')), ways: texts.map(waysIn), named: route.slice(0, -1).map((id, i) => namedCodes(id).filter(n => !n.more || tries(n.say, i))), center: texts.map(inCenter), partners: partners.map(list => list.map(id => codes.get(id)).filter(Boolean)) };
        };
        const { from, through, partners, extras, searchesOf } = readSteps(cards);
        /** What else has changed in how a card's routes are played, for its mark. */
        const extrasOf = (id, row) => { const text = textOf(id); return [...extras(id), ...(/\bEnd Phase\b[^.]*\bDeck\b/.test(text) ? ['End Phase'] : []), ...(inCenter(text) ? ['center'] : []), ...(row.type & EXTRA_TYPES && waysIn(text).includes('send') ? ['send'] : [])]; };
        const hasOwnWay = id => EXTRA_DECK(byId.get(id).kind) && ownWayOf(byId.get(id)) !== '';
        const stepsOf = route => route.slice(1).map((id, i) => [route[i], id]);

        if (arg('route', '')) {
            const ids = arg('route').split('>').map(name => (cards.find(c => c.name.toLowerCase() === name.trim().toLowerCase()) || {}).id);
            if (ids.some(id => !codes.has(id))) throw new Error('one of these cards is unknown');
            const player = await createPlayer(engine), last = byId.get(ids.at(-1)), route = ids.map(id => codes.get(id)), steps = stepsOf(ids).map(step => partners(...step));
            let result = player.check(route, about(ids, steps));
            if (!result.ok && ids.slice(1).some(id => EXTRA_DECK(byId.get(id).kind))) result = player.check(route, { ...about(ids, steps), buries: true });
            if (!result.ok && last.kind === FUSION) { // with materials that the route doesn't have
                const materials = player.materials(route.at(-1), materialFinder(cards, readJson(path.join(DATA, 'search-links-engine.json')))(last).map(c => codes.get(c.id)).filter(Boolean));
                result = player.check(route, { ...about(ids, [...steps.slice(0, -1), materials.map(code => idOf.get(code))]), needs: [0, HELP.findIndex(h => h.materials && h.at === ids.length - 1)], materials });
            }
            const name = id => byId.get(id).name, also = result.partners.map(code => name(idOf.get(code)));
            console.log([...result.log, result.ok ? `Works${result.need ? `, with ${(result.say || HELP[result.need].say).replace(/\{(\d)\}/g, (_, at) => name(ids[at]))}` : ' on its own'}${also.length ? `, and ${also.join(' and ')} in the Deck or Extra Deck` : ''}.` : `No way found; ${result.stage} of ${ids.length - 1} steps worked.`, `${result.duels} duels.`].join('\n'));
            return;
        }

        const known = id => codes.has(id), able = c => !c.forbidden && known(c.id);
        const inExtra = new Set(cards.filter(c => able(c) && EXTRA_DECK(c.kind)).map(c => c.id)), openers = cards.filter(c => able(c) && !EXTRA_DECK(c.kind)).map(c => c.id);
        const engineFile = readJson(path.join(DATA, 'search-links-engine.json')), mayBe = materialFinder(cards, engineFile), player = await createPlayer(engine);
        /** Per Fusion Monster monsters that it can be made of. */
        const madeOf = new Map(cards.filter(c => able(c) && c.kind === FUSION).map(c => [c.id, player.materials(codes.get(c.id), mayBe(c).map(m => codes.get(m.id)).filter(Boolean)).map(code => idOf.get(code)).filter(Boolean)]).filter(([, list]) => list.length));

        const ends = [...from.keys(), ...[...from.values()].flat()], beside = [...from].flatMap(([to, list]) => list.flatMap(a => partners(a, to)));
        const used = [...new Set([...ends, ...beside, ...inExtra, ...openers, ...[...madeOf.values()].flat()])].filter(known).sort((a, b) => a - b);
        const mark = marks(used, codes, engine, textOf, namedOf, extrasOf, hasOwnWay);
        const before = fs.existsSync(OUT_FILE) ? readJson(OUT_FILE) : {};
        const again = before.version !== VERSION || flag('all');
        // The needs by their place: last week's stay where they were, and new ones come after them when a route has one
        const kinds = HELP.length, had = again ? [] : before.needs.slice(kinds), says = [...HELP.map(h => h.say), ...had], placeOf = new Map(says.map((say, need) => [say, need]));
        const placeFor = say => { if (!placeOf.has(say)) placeOf.set(say, says.push(say) - 1); return placeOf.get(say); };
        /** What's left of a need for an Extra Deck monster once the cards before it make it; -1 for those of other cards. */
        const after = need => { const rest = restOf(says[need]); return rest === null ? -1 : placeFor(rest); };
        const left = { made: new Set(again ? [] : before.left.made), lacks: new Set(again ? [] : before.left.lacks) };
        const [still, sameNames] = [0, 1].map(part => id => !again && before.cards[id] !== undefined && mark.has(id) && before.cards[id].split('.')[part] === mark.get(id).split('.')[part]);

        // Last week's verdicts: of the routes whose cards are the same, and of those that have to be played again
        const verdicts = new Map(), old = new Map(), late = new Set(); // "first next last" -> verdict
        const stepBefore = new Map(); // the same of one step, all of last week's
        const unsure = new Set();     // there was no time to play these again
        let was = 0;
        eachRoute(before.routes || {}, (route, verdict, isLate) => {
            // One that didn't work may do so with a new partner
            const beside = verdict ? readVerdict(verdict).partners : stepsOf(route).every(([a, b]) => byId.has(a) && byId.has(b)) ? stepsOf(route).flatMap(step => partners(...step)).filter(known) : [];
            const names = (verdict && readVerdict(verdict).need < kinds) || route.slice(0, -1).every(sameNames);
            (!isLate && names && route.every(still) && beside.every(still) ? verdicts : old).set(route.join(' '), verdict);
            if (isLate) unsure.add(route.join(' '));
            if (route.length === 2) stepBefore.set(route.join(' '), verdict);
            if (verdict) was++;
        });
        const changed = old.size, workedBefore = new Set([...verdicts].filter(([, verdict]) => verdict).map(([key]) => key));

        const jobs = Number(arg('jobs', 0)) || Math.max(1, Math.min(6, os.availableParallelism()));
        const until = Date.now() + Number(arg('minutes', 25)) * 60000;
        const routes = new Set();
        const tops = route => Math.min(...route.map(id => byId.get(id).tops)); // of its least played card
        let steps = 0, played = 0, duels = 0, undone = 0;
        const crewed = () => { team = team || crew(engine, jobs, until, id => (byId.get(Number(id)) || { name: id }).name); return team; };
        const verdictOf = (...route) => readVerdict(verdicts.get(route.join(' ')) || '0');
        const works = (...route) => !!verdicts.get(route.join(' ')), hasExtras = id => extrasOf(id, rows.get(codes.get(id))).length > 0;
        /** Per step of a route the partners to try: when the step works on its own, that says it. */
        const partnersFor = route => stepsOf(route).map(([a, b]) => {
            const verdict = route.length > 2 && verdicts.get(`${a} ${b}`);
            return verdict ? readVerdict(verdict).partners : partners(a, b);
        });
        /** Whether a need has what a text asks for in it, of the card in that place of the route. */
        const takes = (say, need, at = 0) => says[need].includes(say.replace('{}', `{${at}}`));
        /** The same for what's long to try; not for a way to the GY that's in HELP for this card too. */
        const takesMore = (id, need, at) => namedOf(id).some(n => n.more && takes(n.say, need, at) && !(need < kinds && waysIn(textOf(id)).includes(n.act)));
        /** Whether a route only works with that. Routes of three steps aren't made with those: there are a great many, and so much has to be there for them. */
        const isSetUp = (route, need = verdictOf(...route).need) => {
            const users = route.slice(0, -1), whole = [says[need], restOf(says[need])];
            return users.some((id, i) => takesMore(id, need, i)) && !users.some((id, i) => namedOf(id).some(n => !n.more && whole.includes(n.say.replace('{}', `{${i}}`))));
        };
        /**
         * What a route of more steps may need. When one of its two steps takes something that's long to try, that's only what the
         * first one needs, or else what the second one does; a route that takes both isn't looked for. One that worked last
         * week gets what it needed then, also when it has three steps.
         */
        const helpFor = route => {
            const all = { ...about(route, partnersFor(route), () => false), pairs: [] }, [a, b, to] = route;
            const last = old.get(route.join(' ')), lastNeed = last ? readVerdict(last).need : 0, isSame = lastNeed > 0 && isSetUp(route, lastNeed);
            // A step that takes such a thing by itself may do with a partner here
            if (!isSame && (route.length > 3 || last)) return { ...all, ...about(route, partnersFor(route).map((list, i) => (isSetUp(stepsOf(route)[i]) ? partners(...stepsOf(route)[i]) : list)), () => false) };
            if (!isSame && !(isSetUp([a, b]) || isSetUp([b, to]))) return all;
            const first = isSame ? lastNeed : verdictOf(a, b).need, say = first ? says[first] : shiftSay(says[verdictOf(b, to).need], 1), need = placeFor(say);
            const named = about(route, [], (say, i) => takes(say, need, i)).named.map((list, i) => list.filter(n => takes(n.say, need, i)));
            return { ...all, just: need < kinds && need ? (first ? [need] : [0, need]) : [0], named, pairs: / and /.test(say) ? [say] : [] };
        };
        /**
         * Whether a route that didn't work last week can't do so now either: its cards are the same but for what they may
         * need, and that got none of its steps any further.
         */
        const hopeless = route => old.get(route.join(' ')) === '' && !unsure.has(route.join(' ')) && route.every(still) && (route.length === 2 || (stepsOf(route).every(([a, b]) => stepBefore.get(`${a} ${b}`) === verdicts.get(`${a} ${b}`)) && route.slice(0, -1).every(id => sameNames(id) || !hasExtras(id))));
        /** Plays these routes, the ones that aren't known yet; returns those that work. more(route): see check() in route-player.mjs. */
        const round = async (list, more = () => ({}), title = '') => {
            list.forEach(route => routes.add(route.join(' ')));
            if (list.length && list[0].length > 2) list.filter(route => !verdicts.has(route.join(' ')) && hopeless(route)).forEach(route => verdicts.set(route.join(' '), ''));
            const fresh = list.filter(route => !verdicts.has(route.join(' '))).map(route => [route, tops(route)]).sort((a, b) => b[1] - a[1]).map(([route]) => route);
            if (fresh.length) {
                undone += await crewed().play('check', fresh.map(route => ({ key: route.join(' '), route: route.map(id => codes.get(id)), about: { ...(route.length === 2 ? about(route, partnersFor(route)) : inExtra.has(route[0]) ? about(route, partnersFor(route), (say, i) => takes(say, verdictOf(route[i], route[i + 1]).need)) : helpFor(route)), ...more(route) } })), one => {
                    verdicts.set(one.key, one.first && [one.say ? placeFor(one.say) + one.landed : one.first, ...one.partners.map(code => idOf.get(code))].join('+'));
                    played++;
                    duels += one.duels;
                });
                fresh.map(route => route.join(' ')).filter(key => !verdicts.has(key) && old.has(key)).forEach(key => {
                    verdicts.set(key, old.get(key));
                    late.add(key);
                });
            }
            const good = list.filter(route => verdicts.get(route.join(' ')));
            if (!title) steps++;
            console.log(`${title || `${steps} step${steps > 1 ? 's' : ''}`}: ${good.length} of ${list.length} work.`);
            return good;
        };
        // What only some texts ask for takes long to try. So first with a few of the cards that a search finds, and with the
        // others only what worked for those
        const direct = [...from].filter(([to]) => known(to)).flatMap(([to, list]) => list.filter(known).map(a => [a, to])), bySearch = new Map();
        direct.filter(route => !verdicts.has(route.join(' '))).forEach(route => searchesOf(...route).forEach(search => push(bySearch, search, route)));
        const firsts = new Set([...bySearch.values()].flatMap(list => {
            const some = list.sort((a, b) => byId.get(b[1]).tops - byId.get(a[1]).tops || a[1] - b[1]);
            return [some[0], some[1], some[some.length >> 1], some.at(-1)].filter(Boolean);
        }));
        await round([...firsts], undefined, 'A few of every search');
        const worked = new Map(); // search -> needs
        bySearch.forEach((list, search) => worked.set(search, [...new Set(list.filter(route => firsts.has(route) && works(...route)).map(route => verdictOf(...route).need))]));
        // And the searches that got further than last week, with or without such a need: what didn't work may do so now
        const revived = new Set([...bySearch].filter(([, list]) => list.some(route => firsts.has(route) && works(...route) && !stepBefore.get(route.join(' ')))).map(([search]) => search));
        const neededBy = route => [...new Set(searchesOf(...route).flatMap(search => worked.get(search) || []))].filter(need => need >= kinds || namedOf(route[0]).some(n => n.more && takes(n.say, need)));
        direct.filter(route => !verdicts.has(route.join(' ')) && hopeless(route) && !searchesOf(...route).some(search => revived.has(search))).forEach(route => verdicts.set(route.join(' '), ''));
        const one = await round(direct, route => {
            const needs = neededBy(route);
            return { named: about(route, [], say => needs.some(need => takes(say, need))).named, pairs: needs.map(need => says[need]).filter(say => / and /.test(say)) };
        });
        // One that starts in the Extra Deck needs a way to be Summoned already, so its second step can only need what its first one does
        const needsOf = ([a, b, to]) => {
            const first = verdictOf(a, b).need, second = verdictOf(b, to).need, also = after(first);
            if (!isSummon(says[first]) || !second || second === also) return [first];
            return also ? [] : HELP.flatMap((h, need) => (h.way === HELP[first].way && h.also === second ? [need] : []));
        };
        const fromExtra = route => { const needs = needsOf(route); return needs[0] >= kinds ? { only: says[needs[0]] } : { needs }; };
        const pairs = [...from].filter(([to]) => known(to)).flatMap(([to, list]) => list.filter(known)
            .flatMap(b => (through.get(b) || []).filter(a => a !== to && works(a, b)).map(a => [a, b, to])));
        const two = await round(pairs.filter(([a, b, to]) => !inExtra.has(a) || (works(b, to) && needsOf([a, b, to]).length)), route => (inExtra.has(route[0]) ? fromExtra(route) : {}));
        const three = new Map(two.filter(route => !isSetUp(route)).flatMap(([b, c, to]) => (through.get(b) || []).filter(a => a !== c && a !== to && !inExtra.has(a) && works(a, b, c) && !isSetUp([a, b, c])).map(a => [a, b, c, to])).map(route => [route.join(' '), route]));
        // "If this card is sent from the Deck to the GY", or Summoned from there: from the hand its second card can't do it, or
        // not without something that does the same to it. Or the first card is one of the two things that the second one needs
        const isHeavy = route => isSetUp(route) || / and /.test(says[verdictOf(...route).need]);
        const next = new Map(); // card -> what it gets
        [...from].forEach(([to, list]) => { if (known(to)) list.filter(c => works(c, to)).forEach(c => push(next, c, to)); });
        two.filter(([a, b, c]) => !inExtra.has(a) && (works(b, c) ? isHeavy([b, c]) : 'gbf'.includes(verdictOf(a, b, c).landed[0])) && !isSetUp([a, b, c])).forEach(([a, b, c]) => (next.get(c) || [])
            .filter(to => to !== a && to !== b && (!isSetUp([c, to]) || (works(b, c, to) && verdictOf(b, c, to).need === verdictOf(b, c).need)) && (through.get(c) || []).includes(b)).forEach(to => three.set([a, b, c, to].join(' '), [a, b, c, to])));
        await round([...three.values()]);

        // What can be Summoned from the Extra Deck after each of them, for three steps in all
        const summonOf = id => HELP.findIndex(h => h.way === ['Fusion', 'Synchro', 'Xyz', 'Link'][byId.get(id).kind - FUSION] && h.also === 0);
        const howOf = route => (route.length > 1 ? verdictOf(...route) : { need: inExtra.has(route[0]) ? summonOf(route[0]) : 0, partners: [] });
        const toCodes = ids => ids.map(id => codes.get(id)).filter(Boolean);
        const extraOf = ids => ({ codes: toCodes(ids), mixed: toCodes(ids.filter(id => mixes(textOf(id)))), own: toCodes(ids.filter(hasOwnWay)) });
        const made = new Map();         // route -> Extra Deck monster -> verdict
        const makes = (route, id, verdict) => {
            const key = route.join(' ');
            if (!made.has(key)) made.set(key, new Map());
            if (!made.get(key).has(id)) made.get(key).set(id, verdict);
        };
        /** Whether fewer of its cards can do it, or it's in the route. */
        const knownBy = (route, id, need) => route.includes(id) || route.slice(1).some((_, n) => {
            const verdict = (made.get(route.slice(0, n + 1).join(' ')) || none).get(id);
            return verdict !== undefined && [0, need].includes(readVerdict(verdict).need);
        });
        const none = new Map(), newExtra = [...inExtra].filter(id => !still(id)), isBuried = verdict => readVerdict(verdict).landed.at(-1) === 'g';
        const earlier = new Map(), buriedEarlier = new Map(); // the same from last week, and those that were sent to the GY
        [verdicts, old].forEach((map, isOld) => map.forEach((verdict, key) => {
            const at = key.lastIndexOf(' '), id = Number(key.slice(at + 1));
            if (!inExtra.has(id) || !verdict) return;
            const route = key.slice(0, at), its = isBuried(verdict) ? buriedEarlier : earlier;
            if (!its.has(route)) its.set(route, new Map());
            its.get(route).set(id, { verdict, isOld: !!isOld });
        }));
        [verdicts, old].forEach(map => map.forEach((_, key) => { if (inExtra.has(Number(key.slice(key.lastIndexOf(' ') + 1)))) map.delete(key); }));
        const seenBefore = route => route.every(still) && !left.made.has(route.join(' ')) && (route.length < 2 || workedBefore.has(route.join(' ')));
        const leftMade = new Set(), fusers = new Set(cards.filter(c => able(c) && fuses(EXTRA_DECK(c.kind) ? c.text.replace(/^.*\n/, '') : c.text)).map(c => c.id));
        const levels = [[...openers, ...inExtra].map(id => [id]), one.filter(([a]) => !inExtra.has(a)), two.filter(([a]) => !inExtra.has(a))];
        // Not after a route that needs a card of a certain name: that would be a material too
        for (const list of levels.map(list => list.filter(route => howOf(route).need < kinds))) {
            const task = route => ({ key: route.join(' '), route: toCodes(route), how: { ...howOf(route), partners: toCodes(howOf(route).partners) }, about: { ...about([...route, 0], []), summons: summonsIn(textOf(route.at(-1))) } });
            const byPlay = list.map(route => [route, tops(route)]).sort((a, b) => b[1] - a[1]).map(([route]) => route), known = byPlay.filter(seenBefore), fresh = byPlay.filter(route => !seenBefore(route));
            const take = ({ key, made: found }) => {
                const route = key.split(' ').map(Number), { landed = '', partners } = howOf(route);
                found.forEach(([code, end, need]) => { const id = idOf.get(code); if (!knownBy(route, id, need)) makes(route, id, [`${need}${landed}${end}`, ...partners].join('+')); });
                done.add(key);
            };
            const done = new Set();
            // What's the same as last week, with the monsters that are new or changed; then all the others with the whole Extra Deck
            known.forEach(route => (earlier.get(route.join(' ')) || none).forEach(({ verdict, isOld }, id) => { if (!isOld) makes(route, id, verdict); }));
            if (newExtra.length && known.length) {
                await crewed().extra(extraOf(newExtra));
                await team.play('offers', known.map(task), take);
                known.filter(route => !done.has(route.join(' '))).forEach(route => leftMade.add(route.join(' ')));
            }
            if (fresh.length) {
                await crewed().extra(extraOf([...inExtra]));
                await team.play('offers', fresh.map(task), take, CHUNK / 5);
            }
            fresh.filter(route => !done.has(route.join(' '))).forEach(route => {
                leftMade.add(route.join(' '));
                (earlier.get(route.join(' ')) || none).forEach(({ verdict }, id) => makes(route, id, verdict));
            });

            // Fusion Summons with materials that the route doesn't have: in the Deck, or in hand
            const fusions = list.filter(route => fusers.has(route.at(-1))).flatMap(route => {
                const base = route.length > 1 ? made.get(`${route.at(-1)}`) || none : none, { need } = howOf(route), inHand = HELP.findIndex(h => h.materials && h.at === route.length);
                return (route.length > 1 ? [...base].filter(([id, verdict]) => madeOf.has(id) && (!need || !HELP[readVerdict(verdict).need].materials)) : [...madeOf]).map(([id]) => id)
                    .filter(id => id !== route.at(-1) && !((made.get(route.join(' ')) || none).has(id)) && !knownBy(route, id, need) && !(seenBefore(route) && still(id) && !leftMade.has(`${route.join(' ')} ${id}`) && !left.made.has(`${route.join(' ')} ${id}`)))
                    .map(id => ({ route, id, needs: need ? [need] : [0, inHand] }));
            });
            let unplayed = 0;
            if (fusions.length) {
                const over = new Map(fusions.map(f => [`${f.route.join(' ')} ${f.id}`, f]));
                await crewed().play('check', fusions.map(({ route, id, needs }) => ({ key: `${route.join(' ')} ${id}`, route: toCodes([...route, id]), about: { ...about([...route, id], [...stepsOf(route).map((_, i) => (i ? [] : howOf(route).partners)), madeOf.get(id)]), needs, materials: toCodes(madeOf.get(id)) } })), one => {
                    const { route, id } = over.get(one.key);
                    if (one.first) makes(route, id, [one.first, ...one.partners.map(code => idOf.get(code))].join('+'));
                    over.delete(one.key);
                    played++;
                    duels += one.duels;
                });
                over.forEach(({ route, id }, key) => { // with last week's verdict until then
                    leftMade.add(key);
                    const { verdict } = (earlier.get(route.join(' ')) || none).get(id) || {};
                    if (verdict) makes(route, id, verdict);
                });
                unplayed = over.size;
            }
            console.log(`After ${list[0].length - 1} step${list[0].length === 2 ? '' : 's'}: ${list.reduce((sum, route) => sum + (made.get(route.join(' ')) || none).size, 0)} Summons from the Extra Deck, ${done.size} of ${list.length} routes looked at; ${fusions.length - unplayed} of ${fusions.length} Fusion Summons played.`);
        }

        // The monsters that get something out of the Deck in the GY, after the cards that send them there from the Extra Deck
        const buried = new Map();       // route -> Extra Deck monster -> verdict
        const inGy = [...new Set(one.filter(([a, to]) => inExtra.has(a) && says[verdictOf(a, to).need] === SENT).map(([a]) => a))];
        const seenInGy = new Set([...buriedEarlier.values()].flatMap(found => [...found.keys()])), buriers = new Set(cards.filter(c => able(c) && buriesExtra(c.text)).map(c => c.id));
        /** What a card by itself needs to send one, when that's something that its own text asks for. */
        const namedAt = (id, need) => ({ ...namedCodes(id).find(n => n.say.replace('{}', '{0}') === says[need]), at: 0 });
        const buries = (route, id, verdict) => { const key = route.join(' '); if (!buried.has(key)) buried.set(key, new Map()); buried.get(key).set(id, verdict); };
        for (const list of levels) {
            const burials = list.filter(route => buriers.has(route.at(-1)) && howOf(route).need < kinds).flatMap(route => inGy.filter(id => !route.includes(id) && !(made.get(route.join(' ')) || none).has(id)).flatMap(id => {
                const last = (buriedEarlier.get(route.join(' ')) || none).get(id), key = `${route.join(' ')} ${id}`, { need, partners: beside } = howOf(route);
                const alone = route.length > 1 ? (buried.get(`${route.at(-1)}`) || none).get(id) : '0', own = alone === undefined ? {} : readVerdict(alone);
                // One that needs a certain card, or something that happens to its first one, isn't tried after other cards
                if (own.need === undefined || own.need >= kinds || /\{/.test(says[own.need]) || (need && own.need && need !== own.need)) return [];
                if (seenBefore(route) && still(id) && seenInGy.has(id) && !left.made.has(key) && !(last && last.isOld)) {
                    if (last) buries(route, id, last.verdict);
                    return [];
                }
                const costs = route.length > 1 ? own.partners : partners(route.at(-1), id);
                return [{ route, id, last, about: { ...about([...route, id], [...stepsOf(route).map(() => beside), [...new Set([...beside, ...costs])]]), buries: true, pairs: [], ...(route.length > 1 && { needs: need ? [need] : [0, own.need].slice(0, own.need ? 2 : 1) }) } }];
            }));
            const over = new Map(burials.map(b => [`${b.route.join(' ')} ${b.id}`, b]));
            if (burials.length) {
                await crewed().play('check', burials.map(({ route, id, about }) => ({ key: `${route.join(' ')} ${id}`, route: toCodes([...route, id]), about })), one => {
                    const { route, id } = over.get(one.key);
                    // Not when it takes two things: nothing here can play that again with what the monster gets
                    if (one.first && (!one.say || namedAt(route[0], placeFor(one.say)).fields)) buries(route, id, [one.say ? placeFor(one.say) + one.landed : one.first, ...one.partners.map(code => idOf.get(code))].join('+'));
                    over.delete(one.key);
                    played++;
                    duels += one.duels;
                });
                over.forEach(({ route, id, last }, key) => { // as above
                    leftMade.add(key);
                    if (last) buries(route, id, last.verdict);
                });
            }
            console.log(`After ${list[0].length - 1} step${list[0].length === 2 ? '' : 's'}: ${list.reduce((sum, route) => sum + (buried.get(route.join(' ')) || none).size, 0)} times one of ${inGy.length} monsters is sent from the Extra Deck to the GY; ${burials.length - over.size} of ${burials.length} played.`);
        }

        // What those monsters don't get out of the Deck there, and which others can't be Summoned with them
        const goals = new Map();        // Extra Deck monster -> what else its search needs -> the cards it gets
        const madeWith = id => made.get(`${id}`) || none;
        one.filter(([a]) => inExtra.has(a)).forEach(([a, to]) => {
            const { need, partners } = verdictOf(a, to), also = after(need);
            if (also < 0) return;
            const group = partners.length ? `${also} ${to}` : also; // what needs another card in the Deck goes alone: the others there could do that card's work
            if (!goals.has(a)) goals.set(a, new Map());
            if (!goals.get(a).has(group)) {
                const event = !isSummon(says[need]) && toGy(says[also]);
                goals.get(a).set(group, { need: also < kinds && !event ? also : 0, cards: [], beside: [], inGy: says[need] === SENT, ...(event ? { named: { fields: [[]], act: event.way } } : also >= kinds && { named: namedCodes(a).find(n => n.say.replace('{}', '{0}') === says[also]) }) });
            }
            goals.get(a).get(group).cards.push(codes.get(to));
            goals.get(a).get(group).beside.push(...toCodes(partners));
        });
        inExtra.forEach(a => madeWith(a).forEach((verdict, to) => {
            const { need, partners } = readVerdict(verdict), also = after(need);
            if (!isSummon(says[need])) return;
            const group = `${also} Extra Deck ${partners.join(' ')}`;
            if (!goals.has(a)) goals.set(a, new Map());
            if (!goals.get(a).has(group)) goals.get(a).set(group, { need: also, cards: [], beside: toCodes(partners), isMade: true });
            goals.get(a).get(group).cards.push(codes.get(to));
        }));
        const lacks = new Map(), lacksBefore = new Map(), leftLacks = new Set();
        Object.entries(before.lacks || {}).forEach(([id, lists]) => Object.entries(lists).forEach(([cards, routes]) => routes.split(',').forEach(route => lacksBefore.set(`${route} ${id}`, cards))));
        const lookedAgain = new Set([...left.made].map(key => Number(key.split(' ')[0]))); // these can have more goals now
        const sameGoals = new Set(again ? [] : [...goals.keys()].filter(id => still(id) && !lookedAgain.has(id) && sameNames(id) && (seenInGy.has(id) || !inGy.includes(id)) && one.every(([a, to]) => a !== id || still(to)) && [...madeWith(id).keys()].every(still)));
        const checks = [made, buried].flatMap((all, atGy) => [...all].flatMap(([key, found]) => [...found].filter(([id]) => goals.has(id)).map(([id, verdict]) => ({ route: [...key.split(' ').map(Number), id], id, verdict, atGy: !!atGy }))))
            .filter(({ route, id, atGy }) => {
                const key = route.join(' '), isKnown = sameGoals.has(id) && seenBefore(route.slice(0, -1)) && !left.lacks.has(key) && ((atGy ? buriedEarlier : earlier).get(route.slice(0, -1).join(' ')) || none).has(id);
                if (isKnown && lacksBefore.has(key)) lacks.set(key, lacksBefore.get(key));
                return !isKnown;
            }).sort((a, b) => a.id - b.id); // a process gets the cards of one monster ready once
        if (checks.length) {
            checks.forEach(({ route }) => leftLacks.add(route.join(' ')));
            await crewed().play('lacks', checks.map(({ route, id, verdict, atGy }) => {
                const { need, partners } = readVerdict(verdict), all = [...goals.get(id).values()];
                return { key: route.join(' '), route: toCodes(route), about: { ...about([...route, 0], []), materials: toCodes(madeOf.get(id) || []) }, how: { need: need < kinds ? need : 0, partners: toCodes(partners), buries: atGy }, goals: atGy ? all.filter(goal => goal.inGy).map(goal => ({ ...goal, need: 0, named: need < kinds ? undefined : namedAt(route[0], need) })) : all.filter(goal => !need || !(goal.need || goal.named)) };
            }), ({ key, lacks: ids }) => {
                leftLacks.delete(key);
                if (ids.length) lacks.set(key, ids.map(code => idOf.get(code)).sort((a, b) => a - b).join(' '));
            });
        }
        console.log(`${goals.size} of the Extra Deck monsters get cards out of the Deck or can be used for another one; after ${lacks.size} of the ${[...made, ...buried].reduce((sum, [, found]) => sum + [...found.keys()].filter(id => goals.has(id)).length, 0)} ways to make one they don't get all of them.`);

        // "A way to send it to the GY": which cards of the archetype that the route starts with are one
        const sent = says.map(say => toGy(say)), tails = new Map(); // "card where way" -> what it gets there, and the archetypes that want to know
        routes.forEach(key => {
            const verdict = verdicts.get(key), { need, landed, partners } = verdict ? readVerdict(verdict) : {}, its = verdict && sent[need];
            if (!its) return;
            const route = key.split(' ').map(Number), { at, way } = its, home = homeOf(at, landed);
            if (!'hfs'.includes(home) || inExtra.has(route[at]) || inExtra.has(route[at + 1])) return;
            const tail = `${route[at]} ${home} ${way}`, next = { id: route[at + 1], partners, tops: byId.get(route[at + 1]).tops };
            if (!tails.has(tail)) tails.set(tail, { next, archetypes: new Set() });
            const it = tails.get(tail);
            byId.get(route[0]).archetypes.forEach(a => it.archetypes.add(a));
            if (next.partners.length < it.next.partners.length || (next.partners.length === it.next.partners.length && (next.tops - it.next.tops || it.next.id - next.id) > 0)) it.next = next;
        });
        const SENDS = /\b(?:send|discard|destroy|Tribute)/i, senders = new Map(), byArchetype = new Map(), finds = new Map();
        one.forEach(([a, to]) => push(finds, a, to));
        cards.filter(c => able(c) && !EXTRA_DECK(c.kind) && c.kind !== TRAP_CARD && SENDS.test(c.text)).forEach(c => c.archetypes.forEach(a => push(byArchetype, a, c)));
        const tries = [...tails].flatMap(([tail, { next, archetypes }]) => {
            const [id, home] = tail.split(' ');
            return [...new Set([...archetypes].flatMap(a => byArchetype.get(a) || []))].filter(c => c.id !== Number(id)).map(c => ({
                key: `${c.id} ${tail}`, sender: codes.get(c.id), route: toCodes([Number(id), next.id]), home,
                deck: toCodes([...new Set([...next.partners, ...(finds.get(c.id) || []).sort((a, b) => tops([b]) - tops([a]) || a - b).slice(0, 4)])].filter(p => p !== next.id))
            }));
        });
        if (tries.length) {
            const known = new Set(Object.entries(before.senders || {}).flatMap(([tail, ids]) => ids.split(' ').map(id => `${id} ${tail}`))), open = new Set(tries.map(t => t.key));
            const keepSender = key => { const [id, ...tail] = key.split(' '); push(senders, tail.join(' '), Number(id)); };
            await crewed().play('sends', tries, ({ key, first, duels: n }) => { open.delete(key); duels += n; if (first) keepSender(key); });
            open.forEach(key => { if (known.has(key)) keepSender(key); }); // no time left: as it was last week
            undone += open.size;
        }
        console.log(`${tails.size} times a card has to get to the GY; for ${senders.size} of them a card of the first one's archetype does that, tried with ${tries.length}.`);

        undone += leftMade.size + leftLacks.size;
        const wanted = new Set(); // needs
        const kept = new Map(), reached = new Set(); // target -> the cards in between -> first cards
        let good = 0;
        const keep = (cards, verdict, isLate) => {
            if (verdict) [readVerdict(verdict).need, after(readVerdict(verdict).need)].forEach(need => wanted.add(need)); // and what's left of it
            const first = cards[0], target = cards.at(-1), between = cards.slice(1, -1).join(' ');
            if (!kept.has(target)) kept.set(target, new Map());
            if (!kept.get(target).has(between)) kept.get(target).set(between, []);
            kept.get(target).get(between).push([first, `${first}${verdict ? `=${verdict}` : ''}${isLate ? '?' : ''}`]);
            if (!verdict) return;
            good++;
            reached.add(target);
        };
        [...routes].filter(key => verdicts.has(key)).forEach(key => keep(key.split(' ').map(Number), verdicts.get(key), late.has(key)));
        const inDeck = good;
        [made, buried].forEach(all => all.forEach((found, key) => found.forEach((verdict, id) => keep([...key.split(' ').map(Number), id], verdict, false))));
        console.log(`${good} routes work, to ${reached.size} cards, ${good - inDeck} of them to the Extra Deck. Played ${played} in ${duels} duels; ${changed} had a card that changed${undone ? `; ${undone} are left for the next time` : ''}.`);
        // Of the routes that were played again. Those to the Extra Deck aren't in here
        const lost = [...old].filter(([key, verdict]) => verdict && !verdicts.get(key)).map(([key]) => key.split(' ').map(id => (byId.get(Number(id)) || { name: id }).name).join(' > '));
        if (lost.length) console.log(`${process.env.GITHUB_ACTIONS && lost.length > was * MANY_LOST ? '::warning::' : ''}${lost.length} routes that worked last time don't now, such as ${[0, lost.length >> 1, lost.length - 1].filter((n, i, all) => all.indexOf(n) === i).map(n => lost[n]).join('; ')}.`);
        if (was > 100 && !flag('all') && good < was * MIN_KEPT) throw new Error(`only ${good} routes work and it was ${was}, so the verdicts stay as they are`);

        // Not an object: that would put the ways over a single card first, by number
        const inOrder = ways => `{${[...ways].sort((a, b) => (a[0] < b[0] ? -1 : 1))
            .map(([between, firsts]) => `"${between}":"${firsts.sort((a, b) => a[0] - b[0]).map(([, text]) => text).join(' ')}"`).join(',')}}`;
        // Of the names, those that weren't there yet only when a route needs them
        const listed = [...says.slice(0, kinds + had.length), ...says.filter((_, need) => need >= kinds + had.length && wanted.has(need)).sort()], renumber = new Map(says.map((say, need) => [need, listed.indexOf(say)]).filter(([from, to]) => to >= 0 && from !== to));
        if (renumber.size) kept.forEach(ways => ways.forEach(firsts => firsts.forEach(one => { one[1] = one[1].replace(/=(\d+)/, (all, need) => (renumber.has(Number(need)) ? `=${renumber.get(Number(need))}` : all)); })));
        const lacking = new Map();      // Extra Deck monster -> the cards it doesn't get -> after which routes
        [...lacks].sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(([key, cards]) => {
            const at = key.lastIndexOf(' '), id = Number(key.slice(at + 1));
            if (!lacking.has(id)) lacking.set(id, new Map());
            push(lacking.get(id), cards, key.slice(0, at));
        });
        const text = `{\n"about": "Written by scripts/probe-search-routes.mjs, which explains it. Don't edit.",\n"version": ${VERSION},\n"needs": ${JSON.stringify(listed)},\n`
            + `"cards": ${rowsJson([...mark])},\n"left": ${JSON.stringify({ made: [...leftMade], lacks: [...leftLacks] })},\n`
            + `"senders": ${rowsJson([...senders].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([tail, ids]) => [tail, ids.sort((a, b) => tops([b]) - tops([a]) || a - b).join(' ')]))},\n`
            + `"lacks": {\n${[...lacking].sort((a, b) => a[0] - b[0]).map(([id, lists]) => `"${id}": {${[...lists].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([cards, keys]) => `"${cards}":"${keys.join(',')}"`).join(',')}}`).join(',\n')}\n},\n`
            + `"routes": {\n${[...kept].sort((a, b) => a[0] - b[0]).map(([target, ways]) => `"${target}": ${inOrder(ways)}`).join(',\n')}\n}\n}\n`;
        const same = fs.existsSync(OUT_FILE) && fs.readFileSync(OUT_FILE, 'utf8').replace(/\r\n/g, '\n') === text;
        console.log(same ? 'Nothing changed.' : `${flag('check') ? 'Would change' : 'Changed'}: scripts/data/search-routes.json`);
        if (!same && !flag('check')) fs.writeFileSync(OUT_FILE, text);
    } finally {
        if (team) team.stop();
        if (!arg('engine', '')) fs.rmSync(engine, { recursive: true, force: true }); // the folder fetchEngine() made
    }
}

if (flag('work')) await work();
else {
    try { await main(); } catch (err) { console.error(`The Search map's routes were not played: ${err.message}`); process.exitCode = 1; }
}
