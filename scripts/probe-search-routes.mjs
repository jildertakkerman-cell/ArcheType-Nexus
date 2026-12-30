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
// 3. Asks the engine after every route of two steps or fewer which Extra Deck monsters can be Summoned: with what the
//    route left on the field, or by its last card's effect. What materials they take is never read from their texts.
//    Only Fusion Summons with materials that the route doesn't have are played one by one, with materials that the
//    engine accepts for that monster (materialFinder() in lib/search-data.js says which ones to offer it).
// 4. What such a monster gets out of the Deck is known from the routes that start with it. "A gets B, both make C, and
//    that gets D" is put together from those two, so it isn't written down; but it's checked for every A, B and C, and
//    the cards that C doesn't get there, for instance because B's effect only allows Dragons, are listed ("lacks"). With
//    two cards like B that's a route of four steps, the only ones there are.
// 5. Writes scripts/data/search-routes.json, for build-search-links.js:
//      needs    what a route can need besides its first card: HELP in lib/route-player.mjs, and then what only some texts
//               ask for ("a "Regenesis" monster on your field", "1 other Spell in hand"), new ones at the end
//      cards    per card a mark of its script and stats; when that changes, its routes are played again. After a dot one
//               of what its text names: when that changes, only those are that don't work, or need such a card
//      routes   per target, per "<cards in between>": the first cards. One that works has "=" with its need (a place in
//               needs) and where each card went (h hand, f field, s Spell & Trap Zone, g GY, b banished, e face-up in the
//               Extra Deck, x the field, Summoned with the route's own cards), and per "+" a card that also has to be in
//               the Deck. A "?" is a verdict from before one of the cards changed, when there was no time left to play it
//               again. Of the Extra Deck monsters only the ones that can be Summoned are here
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
import { createPlayer, attributesIn, waysIn, goesOn, summonsIn, declares, mixes, HELP } from './lib/route-player.mjs';

const require = createRequire(import.meta.url);
const { readCards, readLinks, readJson, partnerFinder, materialFinder, namedFinder, eachRoute, readVerdict, needsAfter, push } = require('./lib/search-data.js');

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
const EXTRA_DECK = kind => kind >= 3 && kind <= 6, FUSION = 3;
/** Whether a card with this text Fusion Summons something: "Fusion Summon 1 Fusion Monster from your Extra Deck". */
const fuses = text => /\bFusion Summon (?:1|a|an|any|that|it)\b|\bFusion Summon\b[^.]*\bfrom your Extra Deck\b/.test(text);

// ---------- The routes ----------

/**
 * { from: target -> the cards that get it; through: the same, without those that only send it to the GY or banish it when
 * it can't go on from there; partners(a, b): what the step from a to b may need in the Deck as well }, all passcodes.
 */
function readSteps(cards) {
    const links = readLinks(cards, readJson(path.join(DATA, 'search-links-engine.json'))), { into } = links;
    const find = partnerFinder(cards, links), byId = new Map(cards.map(c => [c.id, c])), known = new Map();
    const partners = (a, b) => {
        const key = `${a} ${b}`;
        if (!known.has(key)) known.set(key, find(byId.get(a), byId.get(b)).map(c => c.id));
        return known.get(key);
    };
    const from = new Map(), through = new Map();
    for (const card of cards.filter(c => !c.forbidden && !EXTRA_DECK(c.kind))) {
        const links = (into.get(card) || []).filter(l => !l.from.forbidden && l.from !== card);
        if (!links.length) continue;
        from.set(card.id, [...new Set(links.map(l => l.from.id))]);
        through.set(card.id, [...new Set(links.filter(l => l.kind !== 'gy' || goesOn(card.text)).map(l => l.from.id))]);
    }
    return { from, through, partners };
}

/**
 * What each card's routes depend on: its script, its stats, and what the player reads in its text; after a dot the cards it
 * names. A card that declares a Type or Attribute has a mark of its own since the player tries more than the first one.
 */
function marks(ids, codes, engine, textOf, namedOf) {
    const { rows } = engineCards(engine), read = scriptReader(engine);
    const hash = (what, length) => crypto.createHash('sha1').update(JSON.stringify(what)).digest('hex').slice(0, length);
    return new Map(ids.map(id => {
        const row = rows.get(codes.get(id));
        const named = namedOf(id);
        const script = read(`c${row.id}.lua`) || (row.alias ? read(`c${row.alias}.lua`) : '');
        return [id, hash([script.replace(/\r\n/g, '\n'), row, attributesIn(textOf(id)), waysIn(textOf(id)), summonsIn(textOf(id)), ...(declares(script) ? ['declares'] : [])], 8) + (named.length ? `.${hash(named, 4)}` : '')];
    }));
}

// ---------- The processes that play ----------

async function work() {
    const { check, offers, lacking } = await createPlayer(arg('engine'));
    const act = {
        check({ key, route, about }) {
            const { ok, need, say, landed, partners, duels } = check(route, about);
            return { key, first: ok ? need + landed : '', ...(ok && need < 0 && { say, landed }), partners, duels };
        },
        offers({ key, route, about, how, inParts }, { codes, mixed }) {
            if (!inParts) return { key, made: offers(route, about, how, codes, mixed) };
            const made = [];
            for (let i = 0; i < codes.length; i += PART) made.push(...offers(route, about, how, codes.slice(i, i + PART), mixed));
            return { key, made };
        },
        lacks: ({ key, route, about, how, goals }) => ({ key, lacks: goals.flatMap(({ need, cards, beside, named }) => lacking(route, about, { ...how, need: how.need || need }, cards, beside, named)) })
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
 * having found nothing. extra() tells them the Extra Deck: { codes, mixed: those that mixes() is about }.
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
        const codes = matchCards(cards, engineCards(engine));
        const idOf = new Map([...codes].map(([id, code]) => [code, id]));
        const readNamed = namedFinder(cards, readJson(path.join(DATA, 'search-links-engine.json'))), namedBy = new Map();
        /** What the text of a card wants on the field by name, and which Spells it wants. */
        const namedOf = id => { if (!namedBy.has(id)) namedBy.set(id, readNamed(byId.get(id))); return namedBy.get(id); };
        const namedCodes = id => namedOf(id).map(({ fields, ...more }) => ({ ...more, fields: fields.map(list => list.map(id => codes.get(id))).filter(list => list.every(Boolean)) }));
        /** What check() wants to know about a route, with these partners per step. */
        const about = (route, partners) => {
            const texts = route.slice(0, -1).map(textOf); // of the last one nothing is used
            return { attributes: attributesIn(texts.join(' ')), ways: texts.map(waysIn), named: route.slice(0, -1).map(namedCodes), partners: partners.map(list => list.map(id => codes.get(id)).filter(Boolean)) };
        };
        const { from, through, partners } = readSteps(cards);
        const stepsOf = route => route.slice(1).map((id, i) => [route[i], id]);

        if (arg('route', '')) {
            const ids = arg('route').split('>').map(name => (cards.find(c => c.name.toLowerCase() === name.trim().toLowerCase()) || {}).id);
            if (ids.some(id => !codes.has(id))) throw new Error('one of these cards is unknown');
            const player = await createPlayer(engine), last = byId.get(ids.at(-1)), route = ids.map(id => codes.get(id)), steps = stepsOf(ids).map(step => partners(...step));
            let result = player.check(route, about(ids, steps));
            if (!result.ok && last.kind === FUSION) { // with materials that the route doesn't have
                const materials = player.materials(route.at(-1), materialFinder(cards, readJson(path.join(DATA, 'search-links-engine.json')))(last).map(c => codes.get(c.id)).filter(Boolean));
                result = player.check(route, { ...about(ids, [...steps.slice(0, -1), materials.map(code => idOf.get(code))]), needs: [0, HELP.findIndex(h => h.materials && h.at === ids.length - 1)], materials });
            }
            const name = id => byId.get(id).name, also = result.partners.map(code => name(idOf.get(code)));
            console.log([...result.log, result.ok ? `Works${result.need ? `, with ${(result.say || HELP[result.need].say).replace(/\{(\d)\}/, (_, at) => name(ids[at]))}` : ' on its own'}${also.length ? `, and ${also.join(' and ')} in the Deck or Extra Deck` : ''}.` : `No way found; ${result.stage} of ${ids.length - 1} steps worked.`, `${result.duels} duels.`].join('\n'));
            return;
        }

        const known = id => codes.has(id), able = c => !c.forbidden && known(c.id);
        const inExtra = new Set(cards.filter(c => able(c) && EXTRA_DECK(c.kind)).map(c => c.id)), openers = cards.filter(c => able(c) && !EXTRA_DECK(c.kind)).map(c => c.id);
        const engineFile = readJson(path.join(DATA, 'search-links-engine.json')), mayBe = materialFinder(cards, engineFile), player = await createPlayer(engine);
        /** Per Fusion Monster monsters that it can be made of. */
        const madeOf = new Map(cards.filter(c => able(c) && c.kind === FUSION).map(c => [c.id, player.materials(codes.get(c.id), mayBe(c).map(m => codes.get(m.id)).filter(Boolean)).map(code => idOf.get(code)).filter(Boolean)]).filter(([, list]) => list.length));

        const ends = [...from.keys(), ...[...from.values()].flat()], beside = [...from].flatMap(([to, list]) => list.flatMap(a => partners(a, to)));
        const used = [...new Set([...ends, ...beside, ...inExtra, ...openers, ...[...madeOf.values()].flat()])].filter(known).sort((a, b) => a - b);
        const mark = marks(used, codes, engine, textOf, namedOf);
        const before = fs.existsSync(OUT_FILE) ? readJson(OUT_FILE) : {};
        const again = before.version !== VERSION || flag('all');
        // The needs by their place: last week's stay where they were, and all that a text names come after them
        const kinds = HELP.length, had = again ? [] : before.needs.slice(kinds), says = [...HELP.map(h => h.say), ...had];
        /** The needs that a card's text brings: of an Extra Deck monster those of a Spell, also with a way to Summon it. */
        const saysOf = id => (inExtra.has(id) ? namedOf(id).filter(n => n.spell).flatMap(n => [n.say, ...HELP.filter(h => h.also === 0).map(h => `${h.say}, and ${n.say}`)]) : namedOf(id).map(n => n.say));
        says.push(...[...new Set(used.flatMap(saysOf))].filter(say => !had.includes(say)).sort());
        const placeOf = new Map(says.map((say, need) => [say, need])), after = needsAfter(says);
        const left = { made: new Set(again ? [] : before.left.made), lacks: new Set(again ? [] : before.left.lacks) };
        const [still, sameNames] = [0, 1].map(part => id => !again && before.cards[id] !== undefined && mark.has(id) && before.cards[id].split('.')[part] === mark.get(id).split('.')[part]);

        // Last week's verdicts: of the routes whose cards are the same, and of those that have to be played again
        const verdicts = new Map(), old = new Map(), late = new Set(); // "first next last" -> verdict
        let was = 0;
        eachRoute(before.routes || {}, (route, verdict, isLate) => {
            // One that didn't work may do so with a new partner
            const beside = verdict ? readVerdict(verdict).partners : stepsOf(route).every(([a, b]) => byId.has(a) && byId.has(b)) ? stepsOf(route).flatMap(step => partners(...step)).filter(known) : [];
            const names = (verdict && readVerdict(verdict).need < kinds) || route.slice(0, -1).every(sameNames);
            (!isLate && names && route.every(still) && beside.every(still) ? verdicts : old).set(route.join(' '), verdict);
            if (verdict) was++;
        });
        const changed = old.size, workedBefore = new Set([...verdicts].filter(([, verdict]) => verdict).map(([key]) => key));

        const jobs = Number(arg('jobs', 0)) || Math.max(1, Math.min(6, os.availableParallelism()));
        const until = Date.now() + Number(arg('minutes', 25)) * 60000;
        const routes = new Set();
        const tops = route => Math.min(...route.map(id => byId.get(id).tops)); // of its least played card
        let steps = 0, played = 0, duels = 0, undone = 0;
        const crewed = () => { team = team || crew(engine, jobs, until, id => byId.get(Number(id)).name); return team; };
        const verdictOf = (...route) => readVerdict(verdicts.get(route.join(' ')));
        /** Per step of a route the partners to try: when the step works on its own, that says it. */
        const partnersFor = route => stepsOf(route).map(([a, b]) => {
            const verdict = route.length > 2 && verdicts.get(`${a} ${b}`);
            return verdict ? readVerdict(verdict).partners : partners(a, b);
        });
        /** Plays these routes, the ones that aren't known yet; returns those that work. more(route): see check() in route-player.mjs. */
        const round = async (list, more = () => ({}), title = '') => {
            list.forEach(route => routes.add(route.join(' ')));
            const fresh = list.filter(route => !verdicts.has(route.join(' '))).map(route => [route, tops(route)]).sort((a, b) => b[1] - a[1]).map(([route]) => route);
            if (fresh.length) {
                undone += await crewed().play('check', fresh.map(route => ({ key: route.join(' '), route: route.map(id => codes.get(id)), about: { ...about(route, partnersFor(route)), ...more(route) } })), one => {
                    verdicts.set(one.key, one.first && [one.say ? placeOf.get(one.say) + one.landed : one.first, ...one.partners.map(code => idOf.get(code))].join('+'));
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
        const works = (...route) => !!verdicts.get(route.join(' '));

        const one = await round([...from].filter(([to]) => known(to)).flatMap(([to, list]) => list.filter(known).map(a => [a, to])));
        // One that starts in the Extra Deck needs a way to be Summoned already, so its second step can only need what its first one does
        const needsOf = ([a, b, to]) => {
            const first = verdictOf(a, b).need, second = verdictOf(b, to).need, also = after[first];
            if (also < 0 || !second || second === also) return [first];
            return also ? [] : HELP.flatMap((h, need) => (h.way === HELP[first].way && h.also === second ? [need] : []));
        };
        const fromExtra = route => { const needs = needsOf(route); return needs[0] >= kinds ? { only: says[needs[0]] } : { needs }; };
        const pairs = [...from].filter(([to]) => known(to)).flatMap(([to, list]) => list.filter(known)
            .flatMap(b => (through.get(b) || []).filter(a => a !== to && works(a, b)).map(a => [a, b, to])));
        const two = await round(pairs.filter(([a, b, to]) => !inExtra.has(a) || (works(b, to) && needsOf([a, b, to]).length)), route => (inExtra.has(route[0]) ? fromExtra(route) : {}));
        const three = new Map(two.flatMap(([b, c, to]) => (through.get(b) || []).filter(a => a !== c && a !== to && !inExtra.has(a) && works(a, b, c)).map(a => [a, b, c, to])).map(route => [route.join(' '), route]));
        // "If this card is sent from the Deck to the GY", or Summoned from there: from the hand its second card can't do it
        const next = new Map(); // card -> what it gets
        [...from].forEach(([to, list]) => { if (known(to)) list.filter(c => works(c, to)).forEach(c => push(next, c, to)); });
        two.filter(([a, b, c]) => !inExtra.has(a) && 'gbf'.includes(verdictOf(a, b, c).landed[0]) && !works(b, c)).forEach(([a, b, c]) => (next.get(c) || [])
            .filter(to => to !== a && to !== b && (through.get(c) || []).includes(b)).forEach(to => three.set([a, b, c, to].join(' '), [a, b, c, to])));
        await round([...three.values()]);

        // What can be Summoned from the Extra Deck after each of them, for three steps in all
        const summonOf = id => HELP.findIndex(h => h.way === ['Fusion', 'Synchro', 'Xyz', 'Link'][byId.get(id).kind - FUSION] && h.also === 0);
        const howOf = route => (route.length > 1 ? verdictOf(...route) : { need: inExtra.has(route[0]) ? summonOf(route[0]) : 0, partners: [] });
        const toCodes = ids => ids.map(id => codes.get(id)).filter(Boolean);
        const extraOf = ids => ({ codes: toCodes(ids), mixed: toCodes(ids.filter(id => mixes(textOf(id)))) });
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
        const none = new Map(), newExtra = [...inExtra].filter(id => !still(id));
        const earlier = new Map();      // the same from last week
        [verdicts, old].forEach((map, isOld) => map.forEach((verdict, key) => {
            const at = key.lastIndexOf(' '), id = Number(key.slice(at + 1));
            if (!inExtra.has(id) || !verdict) return;
            const route = key.slice(0, at);
            if (!earlier.has(route)) earlier.set(route, new Map());
            earlier.get(route).set(id, { verdict, isOld: !!isOld });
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

        // What those monsters don't get out of the Deck there
        const goals = new Map();        // Extra Deck monster -> what else its search needs -> the cards it gets
        one.filter(([a]) => inExtra.has(a)).forEach(([a, to]) => {
            const { need, partners } = verdictOf(a, to), also = after[need];
            if (also < 0) return;
            const group = partners.length ? `${also} ${to}` : also; // what needs another card in the Deck goes alone: the others there could do that card's work
            if (!goals.has(a)) goals.set(a, new Map());
            if (!goals.get(a).has(group)) goals.get(a).set(group, { need: also < kinds ? also : 0, cards: [], beside: [], ...(also >= kinds && { named: namedCodes(a).find(n => n.say === says[also]) }) });
            goals.get(a).get(group).cards.push(codes.get(to));
            goals.get(a).get(group).beside.push(...toCodes(partners));
        });
        const lacks = new Map(), lacksBefore = new Map(), leftLacks = new Set();
        Object.entries(before.lacks || {}).forEach(([id, lists]) => Object.entries(lists).forEach(([cards, routes]) => routes.split(',').forEach(route => lacksBefore.set(`${route} ${id}`, cards))));
        const sameGoals = new Set(again ? [] : [...goals.keys()].filter(id => still(id) && sameNames(id) && one.every(([a, to]) => a !== id || still(to))));
        const checks = [...made].flatMap(([key, found]) => [...found].filter(([id]) => goals.has(id)).map(([id, verdict]) => ({ route: [...key.split(' ').map(Number), id], id, verdict })))
            .filter(({ route, id }) => {
                const key = route.join(' '), isKnown = sameGoals.has(id) && seenBefore(route.slice(0, -1)) && !left.lacks.has(key) && (earlier.get(route.slice(0, -1).join(' ')) || none).has(id);
                if (isKnown && lacksBefore.has(key)) lacks.set(key, lacksBefore.get(key));
                return !isKnown;
            }).sort((a, b) => a.id - b.id); // a process gets the cards of one monster ready once
        if (checks.length) {
            checks.forEach(({ route }) => leftLacks.add(route.join(' ')));
            await crewed().play('lacks', checks.map(({ route, id, verdict }) => {
                const { need, partners } = readVerdict(verdict);
                return { key: route.join(' '), route: toCodes(route), about: { ...about([...route, 0], []), materials: toCodes(madeOf.get(id) || []) }, how: { need, partners: toCodes(partners) }, goals: [...goals.get(id).values()].filter(goal => !need || !(goal.need || goal.named)) };
            }), ({ key, lacks: ids }) => {
                leftLacks.delete(key);
                if (ids.length) lacks.set(key, ids.map(code => idOf.get(code)).sort((a, b) => a - b).join(' '));
            });
        }
        console.log(`${goals.size} of the Extra Deck monsters get cards out of the Deck; after ${lacks.size} of the ${[...made].reduce((sum, [, found]) => sum + [...found.keys()].filter(id => goals.has(id)).length, 0)} ways to make one they don't get all of them.`);

        undone += leftMade.size + leftLacks.size;
        const wanted = new Set(); // needs
        const kept = new Map(), reached = new Set(); // target -> the cards in between -> first cards
        let good = 0;
        const keep = (cards, verdict, isLate) => {
            if (verdict) [readVerdict(verdict).need, after[readVerdict(verdict).need]].forEach(need => wanted.add(need)); // and what's left of it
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
        made.forEach((found, key) => found.forEach((verdict, id) => keep([...key.split(' ').map(Number), id], verdict, false)));
        console.log(`${good} routes work, to ${reached.size} cards, ${good - inDeck} of them to the Extra Deck. Played ${played} in ${duels} duels; ${changed} had a card that changed${undone ? `; ${undone} are left for the next time` : ''}.`);
        if (was > 100 && !flag('all') && good < was * MIN_KEPT) throw new Error(`only ${good} routes work and it was ${was}, so the verdicts stay as they are`);

        // Not an object: that would put the ways over a single card first, by number
        const inOrder = ways => `{${[...ways].sort((a, b) => (a[0] < b[0] ? -1 : 1))
            .map(([between, firsts]) => `"${between}":"${firsts.sort((a, b) => a[0] - b[0]).map(([, text]) => text).join(' ')}"`).join(',')}}`;
        // Of the names, those that weren't there yet only when a route needs them
        const listed = says.filter((_, need) => need < kinds + had.length || wanted.has(need)), renumber = new Map(says.map((say, need) => [need, listed.indexOf(say)]).filter(([from, to]) => to >= 0 && from !== to));
        if (renumber.size) kept.forEach(ways => ways.forEach(firsts => firsts.forEach(one => { one[1] = one[1].replace(/=(\d+)/, (all, need) => (renumber.has(Number(need)) ? `=${renumber.get(Number(need))}` : all)); })));
        const lacking = new Map();      // Extra Deck monster -> the cards it doesn't get -> after which routes
        [...lacks].sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(([key, cards]) => {
            const at = key.lastIndexOf(' '), id = Number(key.slice(at + 1));
            if (!lacking.has(id)) lacking.set(id, new Map());
            push(lacking.get(id), cards, key.slice(0, at));
        });
        const text = `{\n"about": "Written by scripts/probe-search-routes.mjs, which explains it. Don't edit.",\n"version": ${VERSION},\n"needs": ${JSON.stringify(listed)},\n`
            + `"cards": ${rowsJson([...mark])},\n"left": ${JSON.stringify({ made: [...leftMade], lacks: [...leftLacks] })},\n`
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
