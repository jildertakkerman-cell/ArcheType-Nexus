// scripts/probe-search-routes.mjs
// Plays the Search map's routes in the duel engine: "Bonfire gets Snake-Eyes Poplar, which gets Divine Temple of the
// Snake-Eye, which gets Snake-Eyes Flamberge Dragon". The map's links say what one card can find; this says whether a
// row of them works in one turn, going first, and what else it needs.
//
//   node scripts/probe-search-routes.mjs                 play what's new or changed, write the verdicts
//   node scripts/probe-search-routes.mjs --check         the same, but write nothing
//   node scripts/probe-search-routes.mjs --all           play everything again (about half an hour on four cores)
//   node scripts/probe-search-routes.mjs --minutes=25    stop after this long; the rest is played next time
//   node scripts/probe-search-routes.mjs --engine=<dir>  use engine data fetched earlier (<dir>/scripts and <dir>/babel)
//   node scripts/probe-search-routes.mjs --jobs=4        how many processes share the work
//   node scripts/probe-search-routes.mjs --route="Bonfire > Snake-Eye Ash > Snake-Eyes Flamberge Dragon"
//                                                        play this one, and show how it goes
//
// Runs every week between probe-search-links.mjs and build-search-links.js, with ProjectIgnis' current scripts:
// 1. Collects the routes of one, two and three steps between cards from tournament top-cut lists (the All cards list
//    counts those): there are too many routes between all cards to play, and most of them nobody would. A route starts
//    with a card that can be in the opening hand and has no Forbidden cards. A card that's sent to the GY or banished
//    can only be its last one.
// 2. Plays each of them (lib/route-player.mjs). A longer route is only played when both of its shorter halves work.
// 3. Writes scripts/data/search-routes.json, for build-search-links.js:
//      needs    what a route can need besides its first card
//      cards    per card a mark of its script and stats; when that changes, its routes are played again
//      routes   per target: "<first card> <next card>": need (a place in needs, base 36) and where each card went
//               (h hand, f field, s Spell & Trap Zone, g GY, b banished), or "" when it doesn't work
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
import { createPlayer, attributesIn, HELP } from './lib/route-player.mjs';

const require = createRequire(import.meta.url);
const { readCards, readLinks, readJson } = require('./lib/search-data.js');

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(SELF), '..');
const DATA = path.join(ROOT, 'scripts', 'data');
const OUT_FILE = path.join(DATA, 'search-routes.json');
const arg = (name, fallback) => { const a = process.argv.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : fallback; };
const flag = name => process.argv.includes(`--${name}`);

const VERSION = 1;              // one higher plays everything again: after a change in how routes are played
const CHUNK = 6;                // routes a process gets at a time
const MIN_KEPT = 0.6;           // when fewer of last week's routes still work, something is wrong with the check
const EXTRA_DECK = kind => kind >= 3 && kind <= 6;

// ---------- The routes ----------

/** { from: target -> the cards that get it; through: the same, without those that only send it to the GY or banish it } */
function readSteps(cards) {
    const { into } = readLinks(cards, readJson(path.join(DATA, 'search-links-engine.json')));
    const fits = c => c.tops > 0 && !c.forbidden && !EXTRA_DECK(c.kind);
    const from = new Map(), through = new Map();
    for (const card of cards.filter(fits)) {
        const links = (into.get(card) || []).filter(l => fits(l.from) && l.from !== card);
        if (!links.length) continue;
        from.set(card.id, [...new Set(links.map(l => l.from.id))]);
        through.set(card.id, [...new Set(links.filter(l => l.kind !== 'gy').map(l => l.from.id))]);
    }
    return { from, through };
}

/** What each card's routes depend on: its script, its stats, and the Attributes its text names. */
function marks(ids, codes, engine, textOf) {
    const { rows } = engineCards(engine), read = scriptReader(engine);
    return new Map(ids.map(id => {
        const row = rows.get(codes.get(id));
        const script = read(`c${row.id}.lua`) || (row.alias ? read(`c${row.alias}.lua`) : '');
        return [id, crypto.createHash('sha1').update(JSON.stringify([script.replace(/\r\n/g, '\n'), row, attributesIn(textOf(id))])).digest('hex').slice(0, 8)];
    }));
}

// ---------- The processes that play ----------

async function work() {
    const { check } = await createPlayer(arg('engine'));
    process.on('message', ({ list }) => process.send({ done: list.map(({ key, route, attributes }) => {
        const { ok, need, landed, duels } = check(route, attributes);
        return { key, verdict: ok ? need.toString(36) + landed : '', duels };
    }) }));
    process.send({ ready: true });
}

/** Keeps `jobs` processes busy; play(list, seen) resolves when all is played or the time is up. */
function crew(engine, jobs, until) {
    const hands = Array.from({ length: jobs }, () => fork(SELF, ['--work', `--engine=${engine}`], { execArgv: ['--no-warnings', '--max-old-space-size=1536'] }));
    const ready = Promise.all(hands.map(hand => new Promise((resolve, reject) => {
        hand.once('message', resolve);
        hand.once('exit', code => reject(new Error(`a process stopped (${code})`)));
    })));
    const play = async (list, seen) => {
        await ready;
        const queue = [...list];
        await Promise.all(hands.map(hand => new Promise((resolve, reject) => {
            const stopped = code => reject(new Error(`a process stopped (${code})`));
            const next = () => {
                const share = Date.now() < until ? queue.splice(0, CHUNK) : [];
                if (share.length) hand.send({ list: share });
                else {
                    hand.off('message', take).off('exit', stopped);
                    resolve();
                }
            };
            const take = ({ done }) => { done.forEach(seen); next(); };
            hand.on('message', take).on('exit', stopped);
            next();
        })));
        return queue.length;
    };
    return { play, stop: () => hands.forEach(hand => { hand.removeAllListeners('exit'); hand.kill(); }) };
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
        const attributes = route => attributesIn(route.slice(0, -1).map(textOf).join(' '));

        if (arg('route', '')) {
            const ids = arg('route').split('>').map(name => (cards.find(c => c.name.toLowerCase() === name.trim().toLowerCase()) || {}).id);
            if (ids.some(id => !codes.has(id))) throw new Error('one of these cards is unknown');
            const result = (await createPlayer(engine)).check(ids.map(id => codes.get(id)), attributes(ids));
            console.log([...result.log, result.ok ? `Works${result.need ? `, with ${HELP[result.need].say}` : ' on its own'}.` : `No way found; ${result.stage} of ${ids.length - 1} steps worked.`, `${result.duels} duels.`].join('\n'));
            return;
        }

        const { from, through } = readSteps(cards);
        const known = id => codes.has(id);
        const used = [...new Set([...from.keys(), ...[...from.values()].flat()])].filter(known).sort((a, b) => a - b);
        const mark = marks(used, codes, engine, textOf);
        const before = fs.existsSync(OUT_FILE) ? readJson(OUT_FILE) : { version: VERSION, cards: {}, routes: {} };
        const still = id => before.version === VERSION && !flag('all') && before.cards[id] !== undefined && before.cards[id] === mark.get(Number(id));

        // Last week's verdicts, of the routes whose cards are the same
        const verdicts = new Map(); // "first next last" -> verdict
        let changed = 0;
        Object.entries(before.routes).forEach(([target, ways]) => Object.entries(ways).forEach(([way, verdict]) => {
            const key = `${way} ${target}`;
            if (key.split(' ').every(still)) verdicts.set(key, verdict);
            else changed++;
        }));

        const jobs = Number(arg('jobs', 0)) || Math.max(1, Math.min(6, os.availableParallelism()));
        const until = Date.now() + Number(arg('minutes', 25)) * 60000;
        const routes = new Set();
        let steps = 0, played = 0, duels = 0, left = 0;
        /** Plays these routes, the ones that aren't known yet; returns those that work. */
        const round = async list => {
            list.forEach(route => routes.add(route.join(' ')));
            const fresh = list.filter(route => !verdicts.has(route.join(' ')));
            if (fresh.length) {
                team = team || crew(engine, jobs, until);
                left += await team.play(fresh.map(route => ({ key: route.join(' '), route: route.map(id => codes.get(id)), attributes: attributes(route) })), one => {
                    verdicts.set(one.key, one.verdict);
                    played++;
                    duels += one.duels;
                });
            }
            const good = list.filter(route => verdicts.get(route.join(' ')));
            steps++;
            console.log(`${steps} step${steps > 1 ? 's' : ''}: ${good.length} of ${list.length} work.`);
            return good;
        };
        const works = (...route) => !!verdicts.get(route.join(' '));
        await round([...from].filter(([to]) => known(to)).flatMap(([to, list]) => list.filter(known).map(a => [a, to])));
        const two = await round([...from].filter(([to]) => known(to)).flatMap(([to, list]) => list.filter(known)
            .flatMap(b => (through.get(b) || []).filter(a => a !== to && works(a, b)).map(a => [a, b, to]))));
        await round(two.flatMap(([b, c, to]) => (through.get(b) || []).filter(a => a !== c && a !== to && works(a, b, c)).map(a => [a, b, c, to])));

        const kept = new Map();
        [...routes].filter(key => verdicts.has(key)).forEach(key => {
            const at = key.lastIndexOf(' '), target = Number(key.slice(at + 1));
            if (!kept.has(target)) kept.set(target, []);
            kept.get(target).push([key.slice(0, at), verdicts.get(key)]);
        });
        const good = [...routes].filter(key => verdicts.get(key)).length;
        const was = Object.values(before.routes).flatMap(ways => Object.values(ways)).filter(Boolean).length;
        console.log(`${good} routes work, to ${[...kept].filter(([, ways]) => ways.some(([, verdict]) => verdict)).length} cards. Played ${played} in ${duels} duels; ${changed} had a card that changed${left ? `; ${left} are left for the next time` : ''}.`);
        if (was > 100 && !flag('all') && good < was * MIN_KEPT) throw new Error(`only ${good} routes work and it was ${was}, so the verdicts stay as they are`);

        const inOrder = ways => Object.fromEntries(ways.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
        const text = `{\n"about": "Written by scripts/probe-search-routes.mjs, which explains it. Don't edit.",\n"version": ${VERSION},\n"needs": ${JSON.stringify(HELP.map(h => h.say))},\n`
            + `"cards": ${rowsJson([...mark])},\n"routes": ${rowsJson([...kept].sort((a, b) => a[0] - b[0]).map(([target, ways]) => [target, inOrder(ways)]))}\n}\n`;
        const old = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
        console.log(old === text ? 'Nothing changed.' : `${flag('check') ? 'Would change' : 'Changed'}: scripts/data/search-routes.json`);
        if (old !== text && !flag('check')) fs.writeFileSync(OUT_FILE, text);
    } finally {
        if (team) team.stop();
        if (!arg('engine', '')) fs.rmSync(engine, { recursive: true, force: true }); // the folder fetchEngine() made
    }
}

if (flag('work')) await work();
else {
    try { await main(); } catch (err) { console.error(`The Search map's routes were not played: ${err.message}`); process.exitCode = 1; }
}
