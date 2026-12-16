// scripts/verify-hand-report.js
// Checks the test deck's "Draw a hand" report (assets/js/decklist.js) with the functions and the
// Supabase request the page itself uses:
//   - assets/data/combo-openings.json matches the combo files;
//   - every card in every test deck can be looked up (cards without data are listed: the report
//     doesn't count them, and never calls a hand a brick because of one);
//   - the share of 5-card hands with a starter matches the Small World scores
//     (assets/data/small-world-scores). Those are rebuilt weekly and this reads today's database, so
//     a few decks may differ after a tag change; many at once means the rules drifted apart.
//
//   node scripts/verify-hand-report.js [--hands=3000]
// Exits 1 on a stale openings file or a drift in more than 5% of the decks. When Supabase can't be
// reached, the last two checks are skipped.

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const DeckList = require('../assets/js/decklist.js');

const DATA_DIR = path.join(__dirname, '..', 'assets', 'data');
const DECK_DIR = path.join(DATA_DIR, 'decklists');
const TOLERANCE = 3; // percentage points
const HANDS = parseInt((process.argv.find(a => a.startsWith('--hands=')) || '').slice(8), 10) || 3000;
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), 'utf8'));

function supabaseConfig() {
    const text = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', 'supabase-config.js'), 'utf8');
    return { url: /url:\s*'([^']+)'/.exec(text)[1], anonKey: /anonKey:\s*'([^']+)'/.exec(text)[1] };
}

function random(seed) {
    return () => {
        seed = seed + 0x6D2B79F5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

async function main() {
    try {
        console.log(execFileSync(process.execPath, [path.join(__dirname, 'build-combo-openings.js'), '--check'], { encoding: 'utf8' }).trim());
    } catch (error) {
        console.log(`ERROR ${String(error.stdout || error.message).trim()}`);
        process.exitCode = 1;
    }

    const packages = Object.assign({}, readJson(DECK_DIR, 'packages.generated.json').packages, readJson(DECK_DIR, 'packages.json').packages);
    const profiles = readJson(DECK_DIR, 'profiles.json');
    const banMap = DeckList.banMapFromJson(readJson(DATA_DIR, 'banlist.json'));
    const lists = [...new Set(Object.values(readJson(DECK_DIR, 'index.json')))].map(file => {
        const deck = readJson(DECK_DIR, file);
        return { file, deck, list: DeckList.assemble(deck, packages, banMap, profiles[file]) };
    });
    const names = [...new Set(lists.flatMap(({ list }) => list.main.map(e => e.name)))];
    const cache = readJson(DATA_DIR, 'cards-cache.json');
    const cardOf = name => cache[name.toLowerCase()] || null;

    let rows;
    try {
        rows = await DeckList.fetchRoleRows(supabaseConfig(), names);
    } catch (error) {
        console.log(`Supabase could not be read, so the live checks were skipped: ${error.message}`);
        return;
    }
    const records = DeckList.roleRecords(names, rows, cardOf);
    const noData = names.filter(n => !records.get(n).rated);
    console.log(`${lists.length} test decks, ${names.length} cards looked up; ${noData.length} without data${noData.length ? `: ${noData.join(', ')}` : ''}.`);

    const searcherDefs = readJson(DATA_DIR, 'generic-searchers.json').searchers;
    // The engine's routes per test deck (scripts/data/generic-searcher-routes.json; the browser reads the same
    // routes from the deck's Small World score file)
    const routesFile = path.join(__dirname, 'data', 'generic-searcher-routes.json');
    const routes = fs.existsSync(routesFile) ? JSON.parse(fs.readFileSync(routesFile, 'utf8')) : null;
    const options = { packages, lines: readJson(DATA_DIR, 'combo-openings.json').lines };
    const drift = [];
    let compared = 0;
    for (const { file, deck, list } of lists) {
        const data = DeckList.handRoles(deck, list, records, Object.assign({ searchers: DeckList.withRoutes(searcherDefs, routes, file) }, options));
        const scoreFile = path.join(DATA_DIR, 'small-world-scores', file);
        // The scores leave Small World out and play Pot of Prosperity's excavation out
        if (!fs.existsSync(scoreFile) || data.cards['Small World'] || data.cards['Pot of Prosperity']) continue;
        const expected = readJson(scoreFile).open.without;
        const rng = random(7);
        const pool = DeckList.expand(list.main);
        let started = 0;
        for (let h = 0; h < HANDS; h++) {
            for (let i = 0; i < 5; i++) {
                const j = i + Math.floor(rng() * (pool.length - i));
                [pool[i], pool[j]] = [pool[j], pool[i]];
            }
            const { starts } = DeckList.analyzeHand(pool.slice(0, 5), pool.slice(5), data);
            if (starts.some(s => s.kind === 'starter' || s.kind === 'search')) started++;
        }
        compared++;
        const rate = started / HANDS;
        if (Math.abs(rate - expected) * 100 > TOLERANCE) drift.push(`${file}: ${(100 * rate).toFixed(1)}% now, ${(100 * expected).toFixed(1)}% in the Small World scores`);
    }
    console.log(`${compared} starter rates compared with the Small World scores: ${drift.length} differ by more than ${TOLERANCE} points.`);
    drift.forEach(d => console.log(`  ${d}`));
    if (drift.length > compared * 0.05) process.exitCode = 1;
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
