// scripts/build-all-cards.js
// The data behind the All cards page (pages/All-Cards.html) and the card matches in the homepage search.
//
//   node scripts/build-all-cards.js           read everything and rebuild
//   node scripts/build-all-cards.js --check   the same, but only report what would change
//
// Every week, after the banlist, the test decks and the tournament tops are refreshed:
// 1. Reads every card with its gameplay tags and archetypes from Supabase (docs/supabase-tags.md), with the
//    public key the site uses. Tokens, Skill Cards, anime-only cards and "(Alt Art)" copies are left out.
//    Real cards the database lacks, or has a row without data for, come from YGOProDeck, with the archetype it
//    lists: a newly announced card is here the same week. Its gameplay tags follow once the database has the card.
// 2. Adds what the site's own files know about each card: banlist.json, genesys_points.json, the test decks
//    (decklists/) and the top-cut lists of the last 12 months (tournament-tops/*.json, "featured").
// 3. Writes to assets/data/all-cards/:
//      index.json       every card but its text, one row per card (columns: COLUMNS below)
//      names.json       names and passcodes only, most played first, for the homepage search
//      text-<n>.json    card texts by passcode; a card's text is in file passcode % TEXT_FILES
//
// Rows are in database order and texts are split by passcode, so a new card adds a line instead of moving every
// other one. The files carry no build date: they only change, and get committed, when a card changes.
// If Supabase or YGOProDeck can't be reached, or there are far fewer cards than last week, the files stay as they
// are (exit 0).

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'assets', 'data');
const OUT_DIR = path.join(DATA_DIR, 'all-cards');
const CHECK_ONLY = process.argv.includes('--check');

const TEXT_FILES = 16;       // all-cards.js reads the number from index.json; search-map.js has the same number
const MIN_SHARE = 0.95;      // fewer cards than this share of last week's: something went wrong, keep the files
const PAGE_ROWS = 1000;      // Supabase returns at most this many rows per request
const PARALLEL = 6;
const CARD_API = 'https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes';

// What the columns of a row in index.json are, in order. all-cards.js has the same list (COL): change both.
const COLUMNS = ['passcode', 'name', 'kind', 'attribute', 'type', 'level', 'atk', 'def', 'property', 'subtypes',
    'roles', 'ban', 'points', 'tcg', 'ocg', 'archetypes', 'decks', 'scale', 'tops'];

const KINDS = ['Normal', 'Effect', 'Ritual', 'Fusion', 'Synchro', 'Xyz', 'Link', 'Spell', 'Trap'];
const LINK = 6, SPELL = 7, TRAP = 8;
const ATTRIBUTES = ['LIGHT', 'DARK', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE'];
const PROPERTIES = ['Normal', 'Continuous', 'Quick-Play', 'Field', 'Equip', 'Counter', 'Ritual'];
const SUBTYPES = ['Tuner', 'Pendulum', 'Flip', 'Gemini', 'Union', 'Spirit', 'Toon'];

// The gameplay tags the page filters by: what a card does. Tags about costs, timing and rules text stay out.
const ROLES = ['Hand Trap', 'Starter', 'Searcher', 'Extender', 'Negate', 'Draw Power', 'Floodgate', 'Banishment',
    'Monster Destruction', 'Spell Destruction', 'Trap Destruction', 'Bounce', 'Spin', 'Send to GY', 'Control Change',
    'Discard', 'Recur', 'Miller', 'Foolish', 'Burn', 'Direct Attack', 'Multiple Attacks', 'Fusion Support',
    'Synchro Support', 'Xyz Support', 'Link Support', 'Pendulum Support', 'Destruction Protection',
    'Targeting Protection', 'Battle Protection', 'Effect Protection', 'LP Gain'];

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const jsonFiles = dir => fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => path.join(dir, f));

// ---------- Supabase ----------

function supabaseConfig() {
    const text = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supabase-config.js'), 'utf8');
    const url = /url:\s*'([^']+)'/.exec(text);
    const key = /anonKey:\s*'([^']+)'/.exec(text);
    if (!url || !key) throw new Error('No Supabase url/anonKey in assets/js/supabase-config.js');
    return { url: url[1], key: key[1] };
}

const sb = supabaseConfig();

async function page(query, from, attempt = 1) {
    try {
        const res = await fetch(`${sb.url}/rest/v1/${query}`, {
            headers: {
                apikey: sb.key, Authorization: `Bearer ${sb.key}`, Prefer: 'count=exact',
                'Range-Unit': 'items', Range: `${from}-${from + PAGE_ROWS - 1}`
            },
            signal: AbortSignal.timeout(45000)
        });
        if (!res.ok) throw new Error(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
        return { rows: await res.json(), total: Number((res.headers.get('content-range') || '').split('/')[1]) };
    } catch (err) {
        if (attempt >= 3) throw err;
        await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
        return page(query, from, attempt + 1);
    }
}

/** Every row of a query. It needs an order, or pages overlap. */
async function table(query) {
    const first = await page(query, 0);
    if (!Number.isFinite(first.total)) throw new Error(`Supabase gave no row count for ${query.split('?')[0]}`);
    const starts = [];
    for (let from = PAGE_ROWS; from < first.total; from += PAGE_ROWS) starts.push(from);
    const parts = new Array(starts.length);
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (next < starts.length) {
            const i = next++;
            parts[i] = (await page(query, starts[i])).rows;
        }
    }));
    const rows = first.rows.concat(...parts);
    if (rows.length !== first.total) throw new Error(`Supabase returned ${rows.length} of ${first.total} rows for ${query.split('?')[0]}`);
    return rows;
}

// ---------- Names ----------

// Names compare without punctuation, case, accents or rarity marks: the banlist writes "Maliss <P> Dormouse".
const plain = name => String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/<.>/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '');

// Names a source writes in its own way
const SAME_CARD = { [plain('Toon World the Perfect World')]: plain('Perfect Toon World') };
const nameKey = name => SAME_CARD[plain(name)] || plain(name);

// ---------- Cards ----------

const number = value => (/^-?\d+$/.test(String(value == null ? '' : value)) ? Number(value) : -1);
const dateNumber = value => (value ? Number(String(value).slice(0, 10).replace(/-/g, '')) || 0 : 0);

function kindOf(type) {
    if (/spell/i.test(type)) return SPELL;
    if (/trap/i.test(type)) return TRAP;
    for (const [i, word] of [[LINK, 'link'], [5, 'xyz'], [4, 'synchro'], [3, 'fusion'], [2, 'ritual']]) {
        if (type.toLowerCase().includes(word)) return i;
    }
    return /normal/i.test(type) ? 0 : 1;
}

/**
 * Real cards the database lacks: no row at all (new cards, until someone adds them), or a row without data ("Anime
 * Only" by mistake). YGOProDeck's full list supplies them.
 */
async function notInDatabase(rows, listed) {
    const res = await fetch(CARD_API, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(120000) });
    if (!res.ok) throw new Error(`YGOProDeck ${res.status}`);
    const all = (await res.json()).data;
    if (all.length < rows.length * .5) throw new Error(`YGOProDeck returned only ${all.length} cards`);
    const row = new Map(rows.map(r => [plain(r.cardname), r]));
    // A new card the database already has under its TCG name can still be under its OCG name there
    const tcgName = new Map(readJson(path.join(DATA_DIR, 'tcg-card-names.json')).cards.filter(c => c.ocgName).map(c => [plain(c.ocgName), plain(c.name)]));
    // No release date: never printed (video game cards)
    const released = card => card.misc_info && card.misc_info[0] && (card.misc_info[0].tcg_date || card.misc_info[0].ocg_date);
    return all.filter(card => plain(card.name) && !/skill|token/i.test(card.type) && released(card)
        && ![plain(card.name), tcgName.get(plain(card.name)), nameKey(card.name)].some(name => listed.has(name))).map(card => {
        const monster = /monster/i.test(card.type);
        const misc = (card.misc_info && card.misc_info[0]) || {};
        return {
            cardid: card.id, ...row.get(plain(card.name)), cardname: card.name, format: misc.tcg_date ? 'TCG' : 'OCG', passcode: card.id, cardtype: card.type,
            attribute: monster ? card.attribute : null, types: monster ? card.race : null, property: monster ? null : card.race,
            level: card.level, link: card.linkval, atk: card.atk, def: card.def, pendulumscale: card.scale,
            description: card.desc, tcgreleasedate: misc.tcg_date || null, ocgreleasedate: misc.ocg_date || null, archetype: card.archetype
        };
    });
}

/** The cards the page lists: released or announced for the TCG or OCG, once each. */
async function realCards(rows) {
    const cards = rows.filter(row => ['TCG', 'OCG'].includes(row.format) && row.passcode && row.cardtype
        && !['Skill Card', 'Token'].includes(row.cardtype) && !/\(Alt Art\)$/i.test(row.cardname)
        && plain(row.cardname)); // "???" stands in for unrevealed cards of a tournament list
    const names = new Set(cards.map(c => plain(c.cardname)));
    const passcodes = new Set(cards.map(c => c.passcode));
    const filled = (await notInDatabase(rows, names)).filter(c => !passcodes.has(c.passcode));
    if (filled.length) console.log(`  ${filled.length} real card(s) Supabase has no data for, filled in from YGOProDeck: ${filled.map(c => c.cardname).join(' | ')}`);
    return cards.concat(filled).sort((a, b) => a.cardid - b.cardid);
}

const cleanText = text => String(text || '').trim().replace(/\s*\r?\n\s*/g, '\n').replace(/""/g, '"');

// ---------- What the site's own files know ----------

const RESOURCES_CALL = /renderDeckResourcesCompact\(\s*(['"])[^'"]*\1\s*,\s*(['"])((?:\\.|(?!\2).)*)\2/;

/** Archetype name (plain) -> its deck page's file, by its name on the homepage and the name the page itself uses. */
function deckPages() {
    const src = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'archetypes-index.js'), 'utf8');
    const pages = new Map();
    const inPage = new Map();
    JSON.parse(src.slice(src.indexOf('['), src.lastIndexOf(']') + 1)).forEach(({ name, filepath }) => {
        const file = path.join(ROOT, filepath || '');
        if (!filepath || !fs.existsSync(file)) return;
        pages.set(plain(name), path.basename(filepath));
        const call = RESOURCES_CALL.exec(fs.readFileSync(file, 'utf8'));
        if (call) inPage.set(plain(call[3].replace(/\\(.)/g, '$1')), path.basename(filepath));
    });
    inPage.forEach((file, key) => { if (!pages.has(key)) pages.set(key, file); });
    return pages;
}

function banlists(idByName) {
    const data = readJson(path.join(DATA_DIR, 'banlist.json'));
    const bans = new Map();
    ['tcg', 'ocg', 'masterduel'].forEach((format, f) => {
        ['forbidden', 'limited', 'semiLimited'].forEach((key, k) => {
            (data[format][key] || []).forEach(name => {
                const id = idByName.get(nameKey(name));
                if (!id) return;
                if (!bans.has(id)) bans.set(id, [0, 0, 0]);
                bans.get(id)[f] = k + 1;
            });
        });
    });
    return bans;
}

/** The test decks' archetypes, and which of those decks each card is in (their Extra Deck fill doesn't count). */
function testDecks(idByName) {
    const decks = [];
    const plays = new Map();
    jsonFiles(path.join(DATA_DIR, 'decklists')).forEach(file => {
        const deck = readJson(file);
        if (!deck.main || !deck.archetype) return;
        const at = decks.push(deck.archetype) - 1;
        const ids = new Set(['main', 'extra', 'side'].flatMap(zone => deck[zone] || [])
            .map(entry => idByName.get(nameKey(Array.isArray(entry) ? entry[0] : entry))).filter(Boolean));
        ids.forEach(id => plays.set(id, (plays.get(id) || []).concat(at)));
    });
    return { decks, plays };
}

/** How many of the last year's top-cut lists on file run each card. */
function topCuts(known) {
    const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
    const seen = new Set();
    const counts = new Map();
    jsonFiles(path.join(DATA_DIR, 'tournament-tops')).forEach(file => {
        const { featured, tops } = readJson(file);
        if (!featured || seen.has(featured.id)) return;
        const top = (tops || []).find(t => t.id === featured.id);
        if (!top || top.date < since) return;
        seen.add(featured.id);
        const ids = new Set(['main', 'extra', 'side'].flatMap(zone => featured[zone] || []).map(entry => known.get(entry[2]) || known.get(nameKey(entry[0]))));
        ids.forEach(id => { if (id) counts.set(id, (counts.get(id) || 0) + 1); });
    });
    return { lists: seen.size, counts };
}

// ---------- Output ----------

/** Pretty enough to diff: the listed keys on one line each, and one row per line for the last one. */
function rowsJson(head, key, rows) {
    const lines = Object.entries(head).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)},`);
    return `{\n${lines.join('\n')}\n${JSON.stringify(key)}:[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]\n}\n`;
}

const changed = [];
function writeIfChanged(name, text) {
    const file = path.join(OUT_DIR, name);
    // Git on Windows checks the files out with \r\n
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === text) return;
    changed.push(name);
    if (CHECK_ONLY) return;
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(file, text);
}

function lastCount() {
    const file = path.join(OUT_DIR, 'index.json');
    return fs.existsSync(file) ? readJson(file).cards.length : 0;
}

async function main() {
    console.log('Reading the cards from Supabase...');
    let data, cards;
    try {
        const queries = {
            cards: 'cards?select=cardid,cardname,passcode,cardtype,attribute,property,types,level,atk,def,link,pendulumscale,description,format,tcgreleasedate,ocgreleasedate&order=cardid',
            tags: 'tags?select=tagid,tagname&order=tagid',
            actionTags: 'actiontags?select=actionid,tagid&order=actionid,tagid',
            cardActions: 'cardactions?select=cardid,actionid&order=cardid,actionid',
            cardTags: 'cardtags?select=cardid,tagid&order=cardid,tagid',
            archetypes: 'archetypes?select=archetypeid,archetypename&order=archetypeid',
            archetypeCards: 'archetypecards?select=cardid,archetypeid&order=cardid,archetypeid'
        };
        data = {};
        for (const [key, query] of Object.entries(queries)) data[key] = await table(query);
        cards = await realCards(data.cards);
    } catch (err) {
        console.warn(`The cards could not be read, so the files stay as they are: ${err.message}`);
        return;
    }

    const before = lastCount();
    if (cards.length < before * MIN_SHARE) {
        console.warn(`Supabase returned ${cards.length} cards and last week's files have ${before}, so they stay as they are.`);
        return;
    }

    const idByName = new Map(cards.map(c => [plain(c.cardname), c.cardid]));
    const known = new Map([...idByName, ...cards.map(c => [c.passcode, c.cardid])]);

    // Tags: those on the card itself, and those of the actions its effects carry
    const tagName = new Map(data.tags.map(t => [t.tagid, t.tagname]));
    const roleOf = new Map(data.tags.map(t => [t.tagid, ROLES.indexOf(t.tagname)]));
    ROLES.filter(role => ![...tagName.values()].includes(role)).forEach(role => console.warn(`  No tag "${role}" in Supabase any more`));
    const rolesOfAction = new Map();
    data.actionTags.forEach(({ actionid, tagid }) => {
        const role = roleOf.get(tagid);
        if (role >= 0) rolesOfAction.set(actionid, (rolesOfAction.get(actionid) || []).concat(role));
    });
    const roles = new Map(cards.map(c => [c.cardid, new Set()]));
    const addRole = (cardid, role) => { if (roles.has(cardid) && role >= 0) roles.get(cardid).add(role); };
    data.cardActions.forEach(({ cardid, actionid }) => (rolesOfAction.get(actionid) || []).forEach(role => addRole(cardid, role)));
    data.cardTags.forEach(({ cardid, tagid }) => addRole(cardid, roleOf.get(tagid)));

    // Archetypes with a card on the page, by name. Two spellings of one name ("Yokai Girl", "Yo-kai Girl") count
    // as the one with the most cards.
    const archetypeName = new Map(data.archetypes.map(a => [a.archetypeid, a.archetypename]));
    const links = data.archetypeCards.filter(l => roles.has(l.cardid) && archetypeName.has(l.archetypeid));
    // Cards filled in from YGOProDeck bring their own
    const archetypeId = new Map(data.archetypes.map(a => [plain(a.archetypename), a.archetypeid]));
    cards.filter(c => c.archetype && archetypeId.has(plain(c.archetype)) && !links.some(l => l.cardid === c.cardid))
        .forEach(c => links.push({ cardid: c.cardid, archetypeid: archetypeId.get(plain(c.archetype)) }));
    const size = new Map();
    links.forEach(l => size.set(l.archetypeid, (size.get(l.archetypeid) || 0) + 1));
    const spelling = new Map();
    [...size.keys()].sort((a, b) => size.get(b) - size.get(a) || a - b).forEach(id => {
        const key = plain(archetypeName.get(id));
        if (!spelling.has(key)) spelling.set(key, id);
    });
    const inArchetypes = new Map();
    links.forEach(({ cardid, archetypeid }) => {
        const id = spelling.get(plain(archetypeName.get(archetypeid)));
        inArchetypes.set(cardid, (inArchetypes.get(cardid) || new Set()).add(id));
    });
    const used = [...new Set([...inArchetypes.values()].flatMap(set => [...set]))]
        .sort((a, b) => archetypeName.get(a).localeCompare(archetypeName.get(b), 'en'));
    const archetypeAt = new Map(used.map((id, i) => [id, i]));

    const pages = deckPages();
    const pageOf = name => pages.get(plain(name)) || 0;
    const bans = banlists(idByName);
    const points = new Map(Object.entries(readJson(path.join(DATA_DIR, 'genesys_points.json')).tcg || {})
        .map(([name, value]) => [idByName.get(nameKey(name)), value]));
    const { decks, plays } = testDecks(idByName);
    const { lists, counts } = topCuts(known);

    const typeOf = c => (c.types || '').split('/')[0].trim();
    const types = [...new Set(cards.map(typeOf).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'en'));
    const ascending = (a, b) => a - b;

    const rows = cards.map(c => {
        const kind = kindOf(c.cardtype);
        const monster = kind < SPELL;
        return [
            c.passcode, c.cardname, kind,
            monster ? ATTRIBUTES.indexOf(c.attribute) : -1,
            monster ? types.indexOf(typeOf(c)) : -1,
            monster ? number(kind === LINK ? c.link : c.level) : -1,
            monster ? number(c.atk) : -1,
            monster && kind !== LINK ? number(c.def) : -1,
            monster ? -1 : PROPERTIES.indexOf(c.property),
            SUBTYPES.map((s, i) => (c.cardtype.includes(s) ? i : -1)).filter(i => i >= 0),
            [...roles.get(c.cardid)].sort(ascending),
            bans.get(c.cardid) || 0,
            points.get(c.cardid) || 0,
            dateNumber(c.tcgreleasedate), dateNumber(c.ocgreleasedate),
            [...(inArchetypes.get(c.cardid) || [])].map(id => archetypeAt.get(id)).sort(ascending),
            plays.get(c.cardid) || [],
            c.cardtype.includes('Pendulum') ? number(c.pendulumscale) : -1,
            counts.get(c.cardid) || 0
        ];
    });

    // Most played first: top-cut lists, then test decks, then the newest cards. all-cards.js sorts the same way.
    const col = name => COLUMNS.indexOf(name);
    const year = r => Math.floor((r[col('tcg')] || r[col('ocg')]) / 10000);
    const byPlay = rows.slice().sort((a, b) => b[col('tops')] - a[col('tops')]
        || b[col('decks')].length - a[col('decks')].length || year(b) - year(a) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));

    const texts = Array.from({ length: TEXT_FILES }, () => []);
    cards.forEach(c => texts[c.passcode % TEXT_FILES].push([c.passcode, cleanText(c.description)]));

    writeIfChanged('index.json', rowsJson({
        columns: COLUMNS, kinds: KINDS, attributes: ATTRIBUTES, types, properties: PROPERTIES, subtypes: SUBTYPES,
        roles: ROLES, archetypes: used.map(id => archetypeName.get(id)), archetypePages: used.map(id => pageOf(archetypeName.get(id))),
        decks, deckPages: decks.map(pageOf), topLists: lists, textFiles: TEXT_FILES
    }, 'cards', rows));
    writeIfChanged('names.json', rowsJson({}, 'cards', byPlay.map(r => [r[0], r[1]])).replace('{\n\n', '{\n'));
    texts.forEach((list, i) => writeIfChanged(`text-${i}.json`,
        `{\n${list.map(([id, text]) => `${JSON.stringify(String(id))}:${JSON.stringify(text)}`).join(',\n')}\n}\n`));

    console.log(`${rows.length} cards, ${used.length} archetypes, ${decks.length} test decks, ${lists} top-cut lists.`);
    console.log(`  With a role: ${rows.filter(r => r[col('roles')].length).length}. On a banlist: ${bans.size}. In a test deck: ${plays.size}. In a top-cut list: ${counts.size}.`);
    console.log(changed.length ? `${CHECK_ONLY ? 'Would change' : 'Changed'}: ${changed.join(', ')}` : 'Nothing changed.');
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});
