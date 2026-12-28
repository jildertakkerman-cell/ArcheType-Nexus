// scripts/probe-search-links.mjs
// Checks the Search map's links against the duel engine: does each card's own script offer the cards its text seems
// to get out of the Deck, and does it offer any the text reader missed?
//
//   node scripts/probe-search-links.mjs                 fetch the engine's cards, check everything, write the verdicts
//   node scripts/probe-search-links.mjs --check         the same, but write nothing
//   node scripts/probe-search-links.mjs --verbose       also list what was refused, added and not judged
//   node scripts/probe-search-links.mjs --engine=<dir>  use engine data fetched earlier (<dir>/scripts and <dir>/babel)
//   node scripts/probe-search-links.mjs --jobs=4        how many processes share the work
//   node scripts/probe-search-links.mjs --card="Drill Bug"   only run this card, and show what its script looks for
//
// Runs every week between build-all-cards.js and build-search-links.js:
// 1. Fetches ProjectIgnis' card scripts and card databases into a temporary folder. The committed copies
//    (assets/data/cards.cdb, cardscripts/) belong to the combo audit and lack thousands of cards; they aren't touched.
// 2. Puts every Main Deck card in a Deck and runs each card whose script looks there (lib/search-probe.lua).
// 3. Compares that with what lib/search-links.js reads from the texts, and writes
//    scripts/data/search-links-engine.json for build-search-links.js:
//      setcodes    archetype codes of cards the committed cards.cdb lacks or has older codes for: the new cards
//      archetypes  archetype names the committed constants lack
//      refused     links the text seems to make but the script doesn't offer: they stay off the map
//      found       links only the script knows, with the sentence of the text they belong to: they go on the map
//      summary     how much was confirmed, refused, and not judged
//
// A link is only refused when the engine reached that same search. Some it can't judge: they depend on the game ("with
// the same Level as that monster"), the script needs a situation the check doesn't create, or the engine doesn't have
// the card yet. Those stay as the text reads.
// If the engine data can't be fetched, or far less is confirmed than usual, the file stays as it is (exit 1).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, fork } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const { readCards, readSets, DATA_DIR } = require('./lib/search-data.js');
const { reader, plain, KINDS } = require('./lib/search-links.js');

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.join(path.dirname(SELF), '..');
const OUT_FILE = path.join(ROOT, 'scripts', 'data', 'search-links-engine.json');
const arg = (name, fallback) => { const a = process.argv.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : fallback; };
const flag = name => process.argv.includes(`--${name}`);

const SOURCES = { scripts: 'ProjectIgnis/CardScripts', babel: 'ProjectIgnis/BabelCDB' };
const MAX_FOUND = 60;         // cards an unnamed search may add to the map; more is open to nearly every card
const MAX_FOUND_NAMED = 300;  // the same when the sentence names an archetype or a card
const MIN_CONFIRMED = 0.85;   // less than this and something is wrong with the check, not with the links
const WORKER_LIMIT = 10 * 60 * 1000;

// ---------- The engine's data ----------

async function fetchEngine() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-links-engine-'));
    await Promise.all(Object.entries(SOURCES).map(async ([name, repo]) => {
        const res = await fetch(`https://codeload.github.com/${repo}/tar.gz/refs/heads/master`, { signal: AbortSignal.timeout(180000) });
        if (!res.ok) throw new Error(`${repo}: ${res.status}`);
        fs.writeFileSync(path.join(dir, `${name}.tgz`), Buffer.from(await res.arrayBuffer()));
        fs.mkdirSync(path.join(dir, name));
        // Relative names: tar on Windows takes "C:" for another computer
        execFileSync('tar', ['-xzf', `${name}.tgz`, '-C', name, '--strip-components=1'], { cwd: dir });
    }));
    return dir;
}

/** Every card in the engine's databases: the released ones first, then the announced ones. */
function engineCards(engine) {
    const rows = new Map(), byName = new Map();
    const dir = path.join(engine, 'babel');
    const files = fs.readdirSync(dir).filter(f => /^(cards|release-.*|prerelease-.*)\.cdb$/.test(f) && !/rush|skills/.test(f))
        .sort((a, b) => (b === 'cards.cdb') - (a === 'cards.cdb') || (a < b ? -1 : 1));
    for (const file of files) {
        const db = new DatabaseSync(path.join(dir, file), { readOnly: true });
        for (const row of db.prepare(`SELECT d.id, d.alias, CAST(d.setcode AS TEXT) AS setcode, d.type, d.atk, d.def, d.level,
            CAST(d.race AS TEXT) AS race, d.attribute, t.name FROM datas d JOIN texts t ON t.id = d.id`).all()) {
            if (!rows.has(row.id)) rows.set(row.id, row);
            if (!byName.has(plain(row.name))) byName.set(plain(row.name), row.id);
        }
        db.close();
    }
    return { rows, byName };
}

/** Site card -> the engine's card. By name when the passcode belongs to another card there, or to none. */
function matchCards(cards, { rows, byName }) {
    const codes = new Map();
    for (const c of cards) {
        const same = rows.get(c.id), named = byName.get(c.plain);
        const code = same && (plain(same.name) === c.plain || !named) ? c.id : named;
        if (code) codes.set(c.id, code);
    }
    return codes;
}

const scriptReader = engine => {
    const dirs = ['official', 'pre-release', 'pre-errata', '.'].map(d => path.join(engine, 'scripts', d));
    return name => {
        for (const dir of dirs) {
            const file = path.join(dir, name);
            if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
        }
        return '';
    };
};

// ---------- One process: a share of the cards ----------

function cardData(row) {
    const link = (row.type & 0x4000000) !== 0, pendulum = (row.type & 0x1000000) !== 0;
    const setcodes = [];
    for (let s = BigInt.asUintN(64, BigInt(row.setcode)); s; s >>= 16n) if (s & 0xffffn) setcodes.push(Number(s & 0xffffn));
    return {
        code: row.id, alias: row.alias || 0, setcodes, type: row.type, level: row.level & 0xff, attribute: row.attribute, race: BigInt(row.race || 0),
        attack: row.atk, defense: link ? 0 : row.def, lscale: pendulum ? (row.level >> 24) & 0xff : 0, rscale: pendulum ? (row.level >> 16) & 0xff : 0,
        link_marker: link ? row.def : 0, name: row.name
    };
}
const TOKEN = { alias: 0, setcodes: [], type: 0x4011, level: 1, attribute: 1, race: 1n, attack: 0, defense: 0, lscale: 0, rscale: 0, link_marker: 0, name: 'Token' };

async function work(engine, share, shares, only = '') {
    const { cards } = readCards();
    const found = engineCards(engine);
    const codes = matchCards(cards, found);
    const readScript = scriptReader(engine);
    const scriptOf = code => readScript(`c${code}.lua`) || (found.rows.get(code)?.alias ? readScript(`c${found.rows.get(code).alias}.lua`) : '');

    const siteOf = new Map();
    codes.forEach((code, id) => { if (!siteOf.has(code)) siteOf.set(code, id); });
    // The engine answers with the first artwork's passcode
    [...siteOf].forEach(([code, id]) => { const alias = found.rows.get(code).alias; if (alias && !siteOf.has(alias)) siteOf.set(alias, id); });
    const pool = [...new Set(cards.filter(c => c.kind <= 2 || c.kind >= 7).map(c => codes.get(c.id)).filter(Boolean))];
    const mine = [...new Set(cards.map(c => codes.get(c.id)).filter(Boolean))].filter(code => /DECK/.test(scriptOf(code))).filter((_, i) => i % shares === share)
        .filter(code => !only || plain(found.rows.get(code).name) === plain(only));

    const { default: createCore, OcgDuelMode, OcgLocation, OcgPosition } = await import(pathToFileURL(path.join(ROOT, 'node_modules/@n1xx1/ocgcore-wasm/dist/index.js')).href);
    const lib = await createCore({ sync: true });
    const results = {}, problems = [];
    const side = { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 0 };
    const duel = lib.createDuel({
        flags: OcgDuelMode.MODE_MR5, seed: [1n, 1n, 1n, 1n], team1: side, team2: side,
        cardReader: code => (found.rows.has(code) ? cardData(found.rows.get(code)) : { ...TOKEN, code }),
        scriptReader: name => {
            const code = (/^c(\d+)\.lua$/.exec(path.posix.basename(name)) || [])[1];
            return code ? scriptOf(Number(code)) : readScript(path.posix.basename(name));
        },
        errorHandler: (type, text) => {
            if (text[0] !== '@') { if (problems.length < 5) problems.push(text); return; }
            // "@<card>", "<effects>|<errors>", then per look into the Deck "<kinds>|<how many>|<cards>"
            const [head, info, ...lines] = text.split('\n');
            const looks = lines.filter(Boolean).map(line => {
                const [kinds, count, list] = line.split('|');
                return { kinds: kinds ? kinds.split(',') : [], n: Number(count), ids: list ? list.split(' ').map(c => siteOf.get(Number(c))).filter(Boolean) : [] };
            });
            results[siteOf.get(Number(head.slice(1)))] = { looks, info };
        }
    });
    const load = (name, text) => { if (!lib.loadScript(duel, name, text)) throw new Error(`${name} did not load: ${problems.join(' ')}`); };
    load('constant.lua', readScript('constant.lua'));
    load('utility.lua', readScript('utility.lua'));
    load('search-probe.lua', fs.readFileSync(path.join(ROOT, 'scripts/lib/search-probe.lua'), 'utf8'));
    const put = (code, location) => lib.duelNewCard(duel, { team: 0, duelist: 0, code, controller: 0, location, sequence: 0, position: OcgPosition.FACEDOWN });
    pool.forEach(code => put(code, OcgLocation.DECK));
    load('record', 'RECORD(true)');
    mine.forEach(code => put(code, OcgLocation.HAND));
    load('stop', 'RECORD(false)');
    const slow = [];
    for (const code of mine) {
        const start = performance.now();
        lib.loadScript(duel, `probe-${code}`, `PROBE(${code})`);
        const ms = Math.round(performance.now() - start);
        if (ms > 1000) slow.push([found.rows.get(code).name, ms]);
    }
    return { results, asked: mine.length, pool: pool.length, slow };
}

function runShare(engine, share, shares) {
    return new Promise((resolve, reject) => {
        const child = fork(SELF, [`--engine=${engine}`, `--share=${share}/${shares}`], { execArgv: ['--no-warnings', '--max-old-space-size=2048'] });
        const timer = setTimeout(() => child.kill(), WORKER_LIMIT);
        let answer = null;
        child.on('message', message => { answer = message; });
        child.on('exit', code => { clearTimeout(timer); if (answer) resolve(answer); else reject(new Error(`part ${share + 1} of ${shares} stopped (${code})`)); });
    });
}

// ---------- Against the texts ----------

// The choice depends on what happened in the duel
const DEPENDS = /\b(?:same|equals?|different|than|total|combined|whose|difference|declared|excavated|proper order|that (?:monster|card|target)|those)\b/i;
const VERB = { add: /\badd|\bto your hand\b|\btake\b/i, summon: /\bSummon/i, set: /\bSet\b|\bplace|\bactivate\b|\bequip/i, gy: /\bsend|\bbanish|\bdestroy/i };

/** The sentence of the card's text that a search the reader missed belongs to. */
function sentence(card, kind, targets) {
    const names = targets.slice(0, 40).map(t => t.plain);
    const parts = card.text.replace(/\s+/g, ' ').replace(/["“][^"”]+["”]/g, q => q.replace(/\./g, '\u2024')).split(/[.;●]\s*/)
        .map(p => p.replace(/\u2024/g, '.').replace(/^.*?\byou can (?=[a-z])/i, '').trim())
        // "When this card is destroyed: Special Summon ..."
        .map(p => { const after = p.slice(p.lastIndexOf(': ') + 1).trim(); return /\bDeck\b/.test(after) && VERB[kind].test(after) ? after : p; })
        .filter(p => /\b(?<!Extra )Deck\b/.test(p) && VERB[kind].test(p) && !/\b(?:opponent's|their) (?:hand|Deck)|\bcannot\b[^,]*\bDeck\b/i.test(p));
    const worth = p => [...p.matchAll(/["“]([^"”]+)["”]/g)].filter(m => names.some(n => n.includes(plain(m[1])))).length;
    return parts.sort((a, b) => worth(b) - worth(a))[0] || '';
}

function compare(cards, results, inEngine, sets) {
    const byId = new Map(cards.map(c => [c.id, c]));
    const { read, family } = reader(cards, sets);
    /** Whether the names in a sentence are what the cards have in common, not a condition ("while you control ..."). */
    const about = (say, targets) => {
        const names = [...say.matchAll(/["“]([^"”]+)["”]/g)].map(m => plain(m[1]));
        const fits = c => names.some(n => family(n).has(c.id) || c.plain === n || ` ${plain(c.text)} `.includes(` ${n} `));
        return names.length > 0 && targets.filter(fits).length >= targets.length * .8;
    };
    const count = { links: 0, confirmed: 0, refused: 0, notJudged: 0, found: 0 };
    const refused = {}, found = {}, open = [];
    for (const card of cards) {
        const links = read(card);
        // The same look can come up more than once, before and after the cards are used
        const looks = new Map();
        ((results[card.id] || {}).looks || []).forEach(l => {
            const key = `${l.n}|${l.ids.join()}`;
            if (!looks.has(key)) looks.set(key, { n: l.n, ids: new Set(l.ids), kinds: new Set() });
            l.kinds.forEach(k => looks.get(key).kinds.add(k));
        });
        const offered = new Set([...looks.values()].flatMap(l => [...l.ids]));

        const searches = new Map();
        links.forEach(l => { const key = `${l.kind}|${l.say}`; if (!searches.has(key)) searches.set(key, []); searches.get(key).push(l); });
        for (const [key, list] of searches) {
            count.links += list.length;
            const rest = list.filter(l => !offered.has(l.to.id));
            count.confirmed += list.length - rest.length;
            if (!rest.length) continue;
            // Did the engine reach this search? Then one of its looks has mostly the same cards. A look at a handful of
            // them says nothing: it can be the card's other effect (Allure Palace: "Allure Queen" or any Spellcaster)
            const reached = [...looks.values()].some(look => {
                const shared = list.filter(l => look.ids.has(l.to.id)).length;
                const ofList = shared / list.length, ofLook = shared / look.ids.size;
                return (ofLook >= .5 && ofList >= .25) || (ofLook >= .9 && shared >= 30);
            });
            const no = reached && !DEPENDS.test(key) ? rest.filter(l => inEngine(l.to.id)) : [];
            count.refused += no.length;
            count.notJudged += rest.length - no.length;
            if (no.length) {
                refused[card.id] = refused[card.id] || {};
                const kind = list[0].kind;
                refused[card.id][kind] = [...new Set([...(refused[card.id][kind] || []), ...no.map(l => l.to.id)])].sort((a, b) => a - b);
            }
            if (rest.length > no.length) open.push([card, key, rest.length - no.length]);
        }

        const known = new Set(links.map(l => l.to.id));
        for (const look of looks.values()) {
            const extra = [...look.ids].filter(id => id !== card.id && !known.has(id)).map(id => byId.get(id));
            for (const kind of KINDS.filter(k => look.kinds.has(k))) {
                if (!extra.length) break;
                const say = sentence(card, kind, extra);
                const named = about(say, extra);
                if (!say || (!named && DEPENDS.test(say)) || look.ids.size > (named ? MAX_FOUND_NAMED : MAX_FOUND)) continue;
                const ids = extra.map(c => c.id).sort((a, b) => a - b);
                found[card.id] = found[card.id] || [];
                if (found[card.id].some(f => f[0] === kind && f[3].join() === ids.join())) continue;
                found[card.id].push([kind, say, named ? 1 : 0, ids]);
                count.found += ids.length;
            }
        }
    }
    return { count, refused, found, open };
}

/** What the committed engine data doesn't know yet: the archetype codes of new cards, and new archetypes. */
function newSets(cards, codes, { rows }, readScript) {
    const db = new DatabaseSync(path.join(DATA_DIR, 'cards.cdb'), { readOnly: true });
    const old = new Map(db.prepare('SELECT id, CAST(setcode AS TEXT) AS setcode FROM datas').all().map(r => [r.id, r.setcode]));
    db.close();
    const setcodes = {};
    cards.forEach(c => { const code = codes.get(c.id); if (code && rows.get(code).setcode !== old.get(c.id)) setcodes[c.id] = rows.get(code).setcode; });
    const constants = text => new Map([...text.matchAll(/^\s*SET_(\w+)\s*=\s*(0x[0-9a-fA-F]+|\d+)/gm)].map(m => [m[1], Number(m[2])]));
    const before = constants(fs.readFileSync(path.join(DATA_DIR, 'cardscripts', 'archetype_setcode_constants.lua'), 'utf8'));
    const archetypes = Object.fromEntries([...constants(readScript('archetype_setcode_constants.lua'))].filter(([name, code]) => before.get(name) !== code));
    return { setcodes, archetypes };
}

/** One card per line, so a new verdict is a new line in git. */
const rowsJson = object => `{\n${Object.entries(object).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n}`;

async function main() {
    const engine = arg('engine', '') ? path.resolve(arg('engine')) : await fetchEngine();
    try {
        if (arg('card', '')) {
            const { results } = await work(engine, 0, 1, arg('card'));
            const name = new Map(readCards().cards.map(c => [c.id, c.name]));
            Object.entries(results).forEach(([id, { looks, info }]) => {
                console.log(`${name.get(Number(id))}: effects|errors ${info}`);
                looks.forEach(l => console.log(`  ${l.kinds.join(', ') || 'looks'}: ${l.n} (${l.ids.slice(0, 6).map(i => name.get(i)).join(' | ')})`));
            });
            return;
        }
        const shares = Number(arg('jobs', 0)) || Math.max(2, Math.min(6, os.availableParallelism() - 1));
        const { cards } = readCards();
        const known = engineCards(engine);
        const codes = matchCards(cards, known);
        const parts = await Promise.all(Array.from({ length: shares }, (_, i) => runShare(engine, i, shares)));
        const results = Object.assign({}, ...parts.map(p => p.results));
        const asked = parts.reduce((n, p) => n + p.asked, 0);
        const fresh = newSets(cards, codes, known, scriptReader(engine));
        const { count, refused, found, open } = compare(cards, results, id => codes.has(id), readSets(fresh));

        const percent = n => `${(n / count.links * 100).toFixed(1)}%`;
        const byId = new Map(cards.map(c => [String(c.id), c]));
        console.log(`Ran ${Object.keys(results).length} of ${asked} cards that look into the Deck, over ${parts[0].pool} Main Deck cards.`);
        console.log(`${count.links} links read from the texts: ${percent(count.confirmed)} confirmed, ${count.refused} refused (${percent(count.refused)}), ${count.notJudged} not judged (${percent(count.notJudged)}).`);
        console.log(`${count.found} links only the engine knows, from ${Object.keys(found).length} cards. ${cards.length - codes.size} cards aren't in the engine yet; ${Object.keys(fresh.setcodes).length} got newer archetype codes.`);
        if (flag('verbose')) {
            console.log(`\nSlow: ${parts.flatMap(p => p.slow).sort((a, b) => b[1] - a[1]).map(([name, ms]) => `${name} ${ms} ms`).join(' | ')}`);
            const name = id => byId.get(String(id)).name;
            console.log('\nRefused:');
            Object.entries(refused).forEach(([id, kinds]) => Object.entries(kinds).forEach(([kind, ids]) => console.log(`  ${name(id)}, ${kind}: ${ids.length} (${ids.slice(0, 4).map(name).join(' | ')})`)));
            console.log('\nFound:');
            Object.entries(found).forEach(([id, list]) => list.forEach(([kind, say, , ids]) => console.log(`  ${name(id)}, ${kind}: ${ids.length} (${ids.slice(0, 3).map(name).join(' | ')}) "${say}"`)));
            console.log('\nNot judged:');
            open.sort((a, b) => b[2] - a[2]).forEach(([card, key, n]) => console.log(`  ${card.name}: ${n}, ${key.slice(0, 160)}`));
        }
        if (Object.keys(results).length < asked * .98 || count.confirmed < count.links * MIN_CONFIRMED) throw new Error('far less was confirmed than usual, so the verdicts stay as they are');

        const text = `{\n"about": "Written by scripts/probe-search-links.mjs, which explains it. Don't edit.",\n"summary": ${JSON.stringify(count)},\n"archetypes": ${JSON.stringify(fresh.archetypes)},\n`
            + `"setcodes": ${rowsJson(fresh.setcodes)},\n"refused": ${rowsJson(refused)},\n"found": ${rowsJson(found)}\n}\n`;
        const before = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
        console.log(before === text ? 'Nothing changed.' : `${flag('check') ? 'Would change' : 'Changed'}: scripts/data/search-links-engine.json`);
        if (before !== text && !flag('check')) fs.writeFileSync(OUT_FILE, text);
    } finally {
        if (!arg('engine', '')) fs.rmSync(engine, { recursive: true, force: true }); // the folder fetchEngine() made
    }
}

if (arg('share', '')) {
    const [share, shares] = arg('share').split('/').map(Number);
    process.send(await work(arg('engine'), share, shares), () => process.disconnect());
} else {
    try { await main(); } catch (err) { console.error(`The Search map's links were not checked: ${err.message}`); process.exitCode = 1; }
}
