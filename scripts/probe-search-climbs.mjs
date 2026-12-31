// scripts/probe-search-climbs.mjs
// Plays every test deck in the duel engine from one card in hand, to see which Extra Deck monsters it climbs to that get a
// card out of the Deck: "Live☆Twin Lil-la makes Evil★Twin Ki-sikil and Evil★Twin Lil-la, those make Unchained Soul Lord of
// Yama, and that adds Unchained Soul of Disaster". For "Find a route" on the Search map.
//
//   node scripts/probe-search-climbs.mjs                 play what's new or changed, write the climbs
//   node scripts/probe-search-climbs.mjs --check         the same, but write nothing
//   node scripts/probe-search-climbs.mjs --all           play everything again (about 5 hours of work for one process)
//   node scripts/probe-search-climbs.mjs --minutes=25    stop after this long; the rest is played next time
//   node scripts/probe-search-climbs.mjs --engine=<dir>  use engine data fetched earlier (<dir>/scripts and <dir>/babel)
//   node scripts/probe-search-climbs.mjs --jobs=4        how many processes share the work
//   node scripts/probe-search-climbs.mjs --starter="Live☆Twin Lil-la"
//                                                        play this one, and show how it goes
//
// Runs every week after probe-search-routes.mjs, with ProjectIgnis' current scripts:
// 1. The starters are the cards of an archetype in the Main Deck of each test deck (assets/data/decklists), without the
//    staples of packages.json. One copy is the only card in hand; the rest of the deck is in the Deck.
// 2. The Extra Deck is the one of the test deck, and what else a deck of that Type of monsters can climb with: all Synchro,
//    Xyz and Link Monsters that are made with it by their text, name no card there, and give something back. In one of its
//    climbs it also has the Link Monsters that any deck can make: "2 Effect Monsters".
// 3. The monsters that a climb can end with ("doors") come from search-routes.json: those that name no card among their
//    materials, and get a card out of the Deck to the hand or the field, with no other card that has to be in the Deck. A very
//    wide search isn't one, just as on the map.
// 4. lib/climber.mjs climbs three times, looking at more or fewer choices, and tries every door that it can make with all the
//    cards that the door finds, also those that aren't in the test deck. Then it leaves the Extra Deck monsters of a climb out
//    one by one, and keeps the climb without them when that gets the same cards: the first way it finds can have needless ones.
// 5. Writes scripts/data/search-climbs.json, which scripts/lib/search-climbs.js reads:
//      doors    per door a mark of its script and of the cards that it finds
//      tools    per Link Monster that any deck can make a mark of its script; only a climb with that one is played again for it
//      climbs   per test deck, per starter: a mark of all that it depends on; what was played, as events (lib/climber.mjs); and
//               per door [other Extra Deck monsters made first, plays, a place in those events, what was played with the door
//               itself -> which cards that got (each is the * in it), which monsters may still come from the Extra Deck then: see
//               lockOf() in lib/search-climbs.js]
//      left     the starters whose turn didn't come, for lack of time. They go first next time

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { fork } from 'node:child_process';
import { fetchEngine, engineCards, matchCards, scriptReader } from './lib/engine-data.mjs';

const require = createRequire(import.meta.url);
const { readCards, readJson, push } = require('./lib/search-data.js');
const { plain } = require('./lib/search-links.js');
const { VERY_WIDE } = require('./lib/search-wide.js');
const { lockOf, readPlays, typesIn, doorsIn, isOpen, materialsOf } = require('./lib/search-climbs.js');

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(SELF), '..');
const DECKS = path.join(ROOT, 'assets', 'data', 'decklists');
const OUT_FILE = path.join(ROOT, 'scripts', 'data', 'search-climbs.json');
const arg = (name, fallback) => { const a = process.argv.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : fallback; };
const flag = name => process.argv.includes(`--${name}`);

const VERSION = 4;              // one higher plays everything again: after a change in how it climbs
const STUCK = 600000;           // milliseconds for one starter, which takes a few minutes at most; there are cards that have the engine try things without end
const MIN_KEPT = 0.6;           // when fewer climbs than this are left of last week's, something is wrong with the check
const LINK = 6, SPELL = 7;
// ---------- What to play ----------

/** The Extra Deck monsters that a deck can climb with: { pools: Type of its monsters -> those for them, tools: Link Monsters for any deck }. */
function poolsOf(cards) {
    const pools = new Map(), tools = [];
    for (const card of cards.filter(isOpen)) {
        const line = materialsOf(card), asked = typesIn(line);
        if (!/Special Summon|\badd\b|draw|used? .*as material|Normal Summon/i.test(card.text.slice(line.length))) continue;
        if (asked.length) asked.forEach(type => push(pools, type, card));
        else if (card.kind === LINK) {
            push(pools, card.type, card);
            tools.push(card);
        }
    }
    return { pools, tools };
}

/** door -> the cards to try it with. */
function doorsOf(cards) {
    const finds = doorsIn(cards, readJson(path.join(ROOT, 'scripts', 'data', 'search-routes.json')));
    return new Map([...finds].filter(([, found]) => found.length <= VERY_WIDE).map(([door, found]) => [door, found.map(f => f.card).sort((a, b) => a.id - b.id)]).sort((a, b) => a[0].id - b[0].id));
}

/** The test decks: { slug, main, extra: with every copy, starters, type: of most of its monsters }. */
function decksOf(cards) {
    const byName = new Map(cards.map(c => [c.plain, c]));
    const { packages } = readJson(path.join(DECKS, 'packages.json')), staples = new Set(Object.values(packages).flatMap(p => p.cards.map(([name]) => plain(name))));
    const files = [...new Set(Object.values(readJson(path.join(DECKS, 'index.json'))))].sort();
    return files.map(file => {
        const list = readJson(path.join(DECKS, file));
        const copies = part => (part || []).flatMap(([name, n]) => { const card = byName.get(plain(name)); return card ? Array(n).fill(card) : []; });
        const main = copies(list.main), extra = copies(list.extra), types = new Map();
        main.filter(c => c.kind < SPELL).forEach(c => types.set(c.type, (types.get(c.type) || 0) + 1));
        const [type = ''] = [...types].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0] || [];
        return { slug: file.replace('.json', ''), main, extra, type, starters: [...new Set(main)].filter(c => c.archetypes.length && !c.forbidden && !staples.has(c.plain)) };
    }).filter(deck => deck.type);
}

// ---------- The processes that play ----------

async function work() {
    const { createClimber, WIDE, LESS, LEAST, AGAIN } = await import('./lib/climber.mjs');
    const climber = await createClimber(arg('engine'));
    const play = ({ key, hand, deck, extra, tools, doors, isAgain }) => {
        const found = new Map(), its = [], own = new Map(doors.map(d => [d.code, d.isOwn])), all = new Map(doors.map(d => [d.code, d.isOwn || d.isTool]));
        // The more there is to try, the more it can miss: with the tools what it found without them, and with many choices what's far into the
        // turn. So it climbs three times, and the shortest way to a last monster is the one that counts. Of two that are as short it's the
        // one that gets more cards: another one may have used some of them on the way
        const climbs = [{ extra, gates: own, limits: WIDE }, { extra: [...extra, ...tools], gates: all, limits: LESS }, { extra, gates: own, limits: LEAST }].slice(isAgain ? 2 : 0);
        let plays = 0;
        climbs.forEach(climb => {
            const made = climber.climb({ hand, deck, ...climb });
            plays += made.plays;
            made.found.forEach((way, code) => {
                const had = found.get(code), more = had ? had[0].ups - way.ups || had[0].plays - way.plays : 1;
                if (more > 0) found.set(code, [way]);
                else if (!more && !had.some(other => other.events.join() === way.events.join())) had.push(way);
            });
        });
        /** Whether the last monster itself got the card, and not one that went to the GY for it. */
        const isBy = (code, [card, { events }]) => { const used = events.slice(0, events.findIndex(e => e.startsWith(`m${card}d`))).findLast(e => e[0] === 'u'); return !!used && Number(/\d+/.exec(used)[0]) === code; };
        const everything = [...new Set([...extra, ...(isAgain ? [] : tools)])];
        /** The Extra Deck monsters that a way uses: those that leave the Extra Deck, and those that are shown there. */
        const usedIn = way => [...new Set(way.events.map(e => /^(?:m(\d+)e|v(\d+)$)/.exec(e)).filter(Boolean).map(m => Number(m[1] || m[2])))].filter(code => everything.includes(code));
        /** The way without the monsters that it can do without: with one of them out of the Extra Deck at a time, it climbs again. */
        const shorten = (code, way) => {
            for (let isShorter = true; isShorter && way.ups;) {
                isShorter = false;
                for (const out of usedIn(way).filter(c => c !== code)) {
                    const few = [...usedIn(way).filter(c => c !== out && c !== code), code];
                    const made = climber.climb({ hand, deck, extra: few, gates: new Map([[code, false]]), limits: { ...AGAIN, depth: way.plays } });
                    plays += made.plays;
                    const next = made.found.get(code);
                    if (!next || (next.ups - way.ups || next.plays - way.plays) >= 0) continue;
                    way = { ...next, extra: few };
                    isShorter = true;
                    break;
                }
            }
            return way;
        };
        for (const { code, targets } of doors) {
            if (!found.has(code)) continue;
            const open = way => {
                const made = climber.opens(way.state, code, targets, deck, way.extra ? everything.filter(c => !way.extra.includes(c)) : []);
                return { ...made, way, own: [...made.got].filter(g => isBy(code, g)).map(([card]) => card) };
            };
            const best = found.get(code).map(open).reduce((a, b) => (b.own.length > a.own.length ? b : a)), short = shorten(code, best.way), other = short === best.way ? best : open(short);
            // The short way only when it gets every card that the long one gets
            const { way, got, lock } = best.own.every(card => other.own.includes(card)) ? other : best;
            its.push({ code, ups: way.ups, plays: way.plays, events: way.events, got: [...got].map(([card, { events }]) => [card, events]), lock });
        }
        return { key, plays, its };
    };
    process.on('message', job => {
        try { process.send(play(job)); } catch (err) { process.send({ error: err.message }); }
    });
    process.send({ ready: true });
}

/**
 * Has `jobs` processes play the list, until the time is up; seen(result) for each. When the engine stops on one or takes too long, a new
 * process plays it once more, with fewer choices.
 */
async function playAll(list, { engine, jobs, until, seen, nameOf }) {
    const queue = [...list];
    const hire = () => new Promise((resolve, reject) => {
        const hand = fork(SELF, ['--work', `--engine=${engine}`], { execArgv: ['--no-warnings', '--max-old-space-size=1536'] });
        hand.once('message', () => { hand.removeAllListeners(); resolve(hand); });
        hand.once('exit', code => reject(new Error(`a process stopped (${code})`)));
    });
    const fire = hand => { hand.removeAllListeners(); hand.kill(); };
    /** One starter: its result, or { error }. */
    const one = (hand, job) => new Promise(resolve => {
        let since = Date.now(), clock = null;
        const done = result => { clearTimeout(clock); hand.removeAllListeners(); resolve(result); };
        const stuck = () => {
            if (Date.now() - since < STUCK * 1.2) { done({ error: 'it took too long' }); return; }
            since = Date.now(); // the computer was asleep
            clock = setTimeout(stuck, STUCK);
        };
        clock = setTimeout(stuck, STUCK);
        hand.on('message', done).on('exit', code => done({ error: `its process stopped (${code})` }));
        hand.send(job);
    });
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => {
        let hand = await hire();
        try {
            while (queue.length && Date.now() < until) {
                const job = queue.shift();
                let result = null;
                for (const isAgain of [false, true]) {
                    result = await one(hand, { ...job, isAgain });
                    if (!result.error) break;
                    console.log(`${nameOf(job)}: ${result.error}, so it's ${isAgain ? 'left out' : 'played again with fewer choices'}.`);
                    fire(hand); // its memory may be in any state
                    hand = await hire();
                }
                seen(result.error ? { key: job.key, plays: 0, its: [] } : result);
            }
        } finally { fire(hand); }
    }));
}

// ---------- Everything ----------

/** One per line, so a new climb is a new line in git. */
const rowsJson = rows => `{\n${rows.map(([k, v]) => `${JSON.stringify(String(k))}: ${JSON.stringify(v)}`).join(',\n')}\n}`;
const hash = (what, length = 8) => crypto.createHash('sha1').update(JSON.stringify(what)).digest('hex').slice(0, length);

async function main() {
    const { cards } = readCards(), byId = new Map(cards.map(c => [c.id, c]));
    const engine = arg('engine', '') || await fetchEngine();
    try {
        const last = fs.existsSync(OUT_FILE) ? readJson(OUT_FILE) : {}, before = last.version === VERSION && !flag('all') ? last : {};
        const { rows, byName } = engineCards(engine), codes = matchCards(cards, { rows, byName }), read = scriptReader(engine);
        const idOf = new Map([...codes].map(([id, code]) => [code, id])), known = c => codes.has(c.id), toCodes = list => list.filter(known).map(c => codes.get(c.id));
        const marks = new Map(), markOf = c => {
            const row = rows.get(codes.get(c.id));
            if (!marks.has(c)) marks.set(c, hash([(read(`c${row.id}.lua`) || (row.alias ? read(`c${row.alias}.lua`) : '')).replace(/\r\n/g, '\n'), row]));
            return marks.get(c);
        };

        const doors = new Map([...doorsOf(cards)].filter(([door]) => known(door)).map(([door, targets]) => [door, targets.filter(known)]));
        const doorMark = new Map([...doors].map(([door, targets]) => [door, hash([markOf(door), targets.map(markOf)])]));
        const allDoors = hash([...doors.keys()].map(d => d.id));
        const { pools, tools: all } = poolsOf(cards), tools = all.filter(known).sort((a, b) => a.id - b.id), decks = decksOf(cards), jobs = [], toolIds = hash(tools.map(c => c.id));
        for (const deck of decks) {
            const ups = [...new Set([...deck.extra, ...(pools.get(deck.type) || [])])].filter(known).sort((a, b) => a.id - b.id);
            const extra = [...new Set([...ups, ...doors.keys()])], mark = hash([deck.main.map(c => c.id), ...[...new Set(deck.main), ...ups].filter(known).map(markOf), allDoors, toolIds]), others = tools.filter(c => !ups.includes(c));
            for (const starter of deck.starters.filter(known)) {
                const rest = [...deck.main];
                rest.splice(rest.indexOf(starter), 1);
                jobs.push({ key: `${deck.slug} ${starter.id}`, slug: deck.slug, starter, mark, message: () => ({
                    hand: codes.get(starter.id), deck: toCodes(rest), extra: toCodes(extra), tools: toCodes(others.filter(c => !doors.has(c))),
                    doors: [...doors].map(([door, targets]) => ({ code: codes.get(door.id), isOwn: ups.includes(door), isTool: others.includes(door), targets: toCodes(targets.filter(t => t !== starter)) }))
                }) });
            }
        }
        const nameOf = ({ key }) => { const [slug, id] = key.split(' '); return `${byId.get(Number(id)).name} (${slug})`; };
        const found = new Map(); // "deck starter" -> [mark, [events], { door: [ups, plays, place, { events: cards }, lock] }]
        /** What a process found, as it's written down: with the site's passcodes. */
        const toRow = (job, { its }) => {
            const site = events => events.map(e => e.replace(/^([unsmv])(\d+)/, (_, what, code) => what + (Number(code) && (idOf.get(Number(code)) || code)))).join(' '), told = [], ends = {};
            its.sort((a, b) => a.code - b.code).forEach(({ code, ups, plays, events, got, lock }) => {
                const door = byId.get(idOf.get(code)), way = site(events), tails = new Map();
                // Up to where the card comes out of the Deck, and with a * for that card: the others go the same way
                got.forEach(([card, after]) => {
                    const tail = site(after.slice(0, after.findIndex(e => e.startsWith(`m${card}d`)) + 1)).replace(new RegExp(`m${idOf.get(card)}(d\\w*)$`), 'm*$1');
                    // Not when another card gets it, such as a material that went to the GY
                    if (readPlays(tail).some(play => play.effects.some(effect => effect.card === door.id && effect.does.some(m => m.id === '*')))) push(tails, tail, idOf.get(card));
                });
                if (!tails.size) return;
                if (!told.includes(way)) told.push(way);
                const toCards = list => list.map(c => byId.get(idOf.get(c))).filter(Boolean), used = [...`${way} ${[...tails.keys()][0]}`.matchAll(/\bu(\d+)/g)].map(u => byId.get(Number(u[1]))).filter(Boolean);
                ends[door.id] = [ups, plays, told.indexOf(way), Object.fromEntries([...tails].map(([after, ids]) => [after, ids.sort((a, b) => a - b).join(' ')])), lock ? lockOf(toCards(lock.free), toCards(lock.shut), [...new Set(used)]) : ''];
            });
            return [job.mark, told, ends];
        };

        const one = arg('starter', '');
        const toolMark = new Map(tools.map(c => [String(c.id), markOf(c)]));
        const isSame = ({ slug, starter, mark }) => {
            const had = ((before.climbs || {})[slug] || {})[starter.id];
            return had && had[0] === mark && Object.keys(had[2]).every(id => { const door = byId.get(Number(id)); return doorMark.has(door) && before.doors[id] === doorMark.get(door); })
                && (had[1].join(' ').match(/\d{4,}/g) || []).every(id => !toolMark.has(id) || before.tools[id] === toolMark.get(id));
        };
        const left = new Set(before.left || []);
        const todo = jobs.filter(job => (one ? job.starter.plain === plain(one) : left.has(job.key) || !isSame(job))).sort((a, b) => left.has(b.key) - left.has(a.key));
        jobs.filter(job => !todo.includes(job)).forEach(job => found.set(job.key, before.climbs ? before.climbs[job.slug][job.starter.id] : [job.mark, [], {}]));
        console.log(`${jobs.length} starters in ${decks.length} test decks, ${doors.size} monsters that get cards out of the Deck; ${todo.length} to play.`);
        const byKey = new Map(todo.map(job => [job.key, job])), began = Date.now();
        let plays = 0, n = 0;
        await playAll(todo.map(job => ({ key: job.key, ...job.message() })), {
            engine, jobs: Number(arg('jobs', 0)) || Math.max(1, Math.min(6, os.availableParallelism())), until: began + Number(arg('minutes', 25)) * 60000, nameOf,
            seen(result) {
                plays += result.plays;
                found.set(result.key, toRow(byKey.get(result.key), result));
                if (++n % 100) return;
                const spent = (Date.now() - began) / 60000;
                console.log(`${n} of ${todo.length} played (${Math.floor(n / todo.length * 100)}%) in ${spent.toFixed(1)} minutes; about ${Math.ceil(spent / n * (todo.length - n))} to go.`);
            }
        });
        if (one) { show(todo, found, byId); return; }
        // No time left: as it was last week
        const undone = todo.filter(job => !found.has(job.key));
        undone.forEach(job => { const had = ((last.climbs || {})[job.slug] || {})[job.starter.id]; if (had && last.version === VERSION) found.set(job.key, had); });

        const climbs = new Map();
        jobs.filter(job => found.has(job.key)).forEach(job => push(climbs, job.slug, [job.starter.id, found.get(job.key)]));
        const countOf = rows => rows.reduce((n, [, , ends]) => n + Object.keys(ends).length, 0);
        const good = countOf([...climbs.values()].flat().map(([, row]) => row)), was = countOf(Object.values(last.climbs || {}).flatMap(starters => Object.values(starters)));
        console.log(`${good} climbs, by ${[...climbs.values()].flat().filter(([, [, told]]) => told.length).length} starters; it was ${was}. ${plays} plays in ${Math.round((Date.now() - began) / 1000)} s${undone.length ? `; ${undone.length} starters are left for the next time` : ''}.`);
        if (was > 100 && !flag('all') && good < was * MIN_KEPT) throw new Error(`only ${good} climbs are left and it was ${was}, so they stay as they are`);

        const text = `{\n"about": "Written by scripts/probe-search-climbs.mjs, which explains it. Don't edit.",\n"version": ${VERSION},\n"left": ${JSON.stringify(undone.map(job => job.key))},\n`
            + `"doors": ${rowsJson([...doors.keys()].map(door => [door.id, doorMark.get(door)]))},\n"tools": ${rowsJson([...toolMark])},\n`
            + `"climbs": {\n${[...climbs].map(([slug, starters]) => `"${slug}": ${rowsJson(starters.sort((a, b) => a[0] - b[0]))}`).join(',\n')}\n}\n}\n`;
        const same = fs.existsSync(OUT_FILE) && fs.readFileSync(OUT_FILE, 'utf8').replace(/\r\n/g, '\n') === text;
        console.log(same ? 'Nothing changed.' : `${flag('check') ? 'Would change' : 'Changed'}: scripts/data/search-climbs.json`);
        if (!same && !flag('check')) fs.writeFileSync(OUT_FILE, text);
    } finally {
        if (!arg('engine', '')) fs.rmSync(engine, { recursive: true, force: true }); // the folder fetchEngine() made
    }
}

/** For --starter: every door it got to, and what was played. */
function show(jobs, found, byId) {
    const say = events => events.replace(/\b([unsmv])(\d+)(\w*)/g, (_, what, id, places) => `${what}(${(byId.get(Number(id)) || { name: Number(id) ? id : 'Token' }).name})${places}`);
    jobs.filter(job => found.has(job.key)).forEach(job => {
        const [, told, ends] = found.get(job.key);
        console.log(`\n${job.starter.name} (${job.slug})`);
        Object.entries(ends).sort((a, b) => a[1][0] - b[1][0] || a[1][1] - b[1][1]).forEach(([id, [ups, plays, at, tails, lock]]) => {
            console.log(`  ${byId.get(Number(id)).name}: ${ups} made first, ${plays} plays; then the Extra Deck: ${lock || 'all'}\n    ${say(told[at])}`);
            Object.entries(tails).forEach(([after, ids]) => console.log(`      ${ids.split(' ').map(t => byId.get(Number(t)).name).join(', ')}: ${say(after)}`));
        });
    });
}

if (flag('work')) await work();
else {
    try { await main(); } catch (err) { console.error(`The climbs were not played: ${err.message}`); process.exitCode = 1; }
}
