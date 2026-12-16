import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CDB_PATH = path.resolve(__dirname, '../../assets/data/cards.cdb');
const SCRIPT_DIR = path.resolve(__dirname, '../../assets/data/cardscripts');
const WASM_INDEX = pathToFileURL(path.resolve(__dirname, '../../node_modules/@n1xx1/ocgcore-wasm/dist/index.js')).href;

// Ensure local script cache directory exists
if (!fs.existsSync(SCRIPT_DIR)) {
    fs.mkdirSync(SCRIPT_DIR, { recursive: true });
}

// Ensure cards.cdb exists, or download it if missing
if (!fs.existsSync(CDB_PATH)) {
    console.log('Downloading ProjectIgnis cards.cdb (~8MB)...');
    const res = await fetch('https://raw.githubusercontent.com/ProjectIgnis/BabelCDB/master/cards.cdb');
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(CDB_PATH, buf);
    console.log('Downloaded cards.cdb successfully!');
}

const db = new DatabaseSync(CDB_PATH);
const SELECT_CARD_SQL = 'SELECT datas.id, datas.ot, datas.alias, CAST(datas.setcode AS TEXT) AS setcode, datas.type, datas.atk, datas.def, datas.level, CAST(datas.race AS TEXT) AS race, datas.attribute, CAST(datas.category AS TEXT) AS category, texts.name FROM datas JOIN texts ON datas.id = texts.id';
const stmtByCode = db.prepare(`${SELECT_CARD_SQL} WHERE datas.id = ?`);
const stmtByName = db.prepare(`${SELECT_CARD_SQL} WHERE LOWER(texts.name) = LOWER(?) LIMIT 1`);
const stmtByNameLike = db.prepare(`${SELECT_CARD_SQL} WHERE LOWER(texts.name) LIKE ? ORDER BY LENGTH(texts.name) ASC LIMIT 1`);
const stmtStringsByCode = db.prepare('SELECT str1, str2, str3, str4, str5, str6, str7, str8, str9, str10, str11, str12, str13, str14, str15, str16 FROM texts WHERE id = ?');

const stmtInsertData = db.prepare('INSERT OR REPLACE INTO datas (id, ot, alias, setcode, type, atk, def, level, race, attribute, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const stmtInsertText = db.prepare('INSERT OR REPLACE INTO texts (id, name, desc) VALUES (?, ?, ?)');
const stmtStoredRow = db.prepare('SELECT d.ot, d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute, d.category, t.name, t.desc FROM datas d JOIN texts t ON t.id = d.id WHERE d.id = ?');
stmtStoredRow.setReadBigInts(true);

// Whether cards.cdb already holds exactly this row. Every run re-reads the Supabase-cached rows
// (refreshSupabaseCachedRows), and rewriting an unchanged row still changes the file, which is
// tracked in git so the weekly GitHub Action checks combos against the same data.
function storedRowMatches(passcode, dataValues, name, desc) {
    try {
        const stored = stmtStoredRow.get(passcode);
        if (!stored || stored.name !== name || stored.desc !== desc) return false;
        const cols = [stored.ot, stored.alias, stored.setcode, stored.type, stored.atk, stored.def, stored.level, stored.race, stored.attribute, stored.category];
        return dataValues.every((v, i) => BigInt(v) === cols[i]);
    } catch {
        return false;
    }
}

const SUPABASE_URL = 'https://pdvrdrmmykbznmojacwp.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ia1JW1tEjKQgUFe2ni5WQA_qgBU45JZ';

// ---------------------------------------------------------------------------------------------------------------
// TCG names of cards the databases still file under another name (assets/data/tcg-card-names.json, shared with
// assets/js/card-loader.js). A new set's cards are in cards.cdb under nothing (Glorious Victors' "Zenet", "Raise
// Moon" and "Trirealm Rift" cards), in Supabase and BabelCDB under their OCG translations ("Zenet Prophet -
// Nefertari"), and ProjectIgnis scripts them under a pre-release code only (pre-release/c100458001.lua). A page's TCG
// name ("Zenet Revelator Nefertari") used to resolve to nothing, or to a Supabase row whose passcode has no script:
// a card with no effects. Each entry with a pre-release code is copied into cards.cdb under that code and the TCG
// name, from BabelCDB's pre-release database (type, setcodes, and the effect strings the runner reads), so
// getScript() loads pre-release/c<prerelease>.lua and the script's GetID() is that code. The entry's other name and
// its passcode resolve to the same row. Once ProjectIgnis files the card under its passcode (a cards.cdb row with
// effect strings), the pre-release copy is dropped and the name and passcode lead to that row instead.
// ---------------------------------------------------------------------------------------------------------------
const TCG_NAMES_PATH = path.resolve(__dirname, '../../assets/data/tcg-card-names.json');
const PRERELEASE_DIR = path.join(SCRIPT_DIR, 'babel-prerelease');
const tcgNameEntries = (() => {
    try {
        return (JSON.parse(fs.readFileSync(TCG_NAMES_PATH, 'utf8')).cards || [])
            .filter(e => e && e.name && (e.prerelease || e.passcode));
    } catch (err) {
        if (fs.existsSync(TCG_NAMES_PATH)) console.warn('[card-engine] Could not read tcg-card-names.json:', err.message);
        return [];
    }
})();
const tcgNameIndex = new Map(); // lowercase TCG name or other name -> entry
const tcgCodeIndex = new Map(); // passcode or pre-release code -> entry
for (const entry of tcgNameEntries) {
    for (const n of [entry.name, entry.ocgName]) {
        if (n && !tcgNameIndex.has(n.toLowerCase())) tcgNameIndex.set(n.toLowerCase(), entry);
    }
    for (const c of [entry.passcode, entry.prerelease]) {
        if (c && !tcgCodeIndex.has(Number(c))) tcgCodeIndex.set(Number(c), entry);
    }
}

/**
 * The tcg-card-names.json entry ({ name, ocgName, passcode, prerelease }) for a TCG name, the other name the databases
 * use, a passcode or a pre-release code; null if the card isn't listed. A runner can compare a resolved card's code
 * with entry.prerelease to check that the pre-release script is the one in play.
 */
export function tcgNameEntry(nameOrCode) {
    if (nameOrCode == null || nameOrCode === '') return null;
    if (typeof nameOrCode === 'number' || /^\d{5,9}$/.test(String(nameOrCode).trim())) {
        return tcgCodeIndex.get(Number(nameOrCode)) || null;
    }
    return tcgNameIndex.get(String(nameOrCode).trim().toLowerCase()) || null;
}

const TEXT_STR_COLUMNS = db.prepare('PRAGMA table_info(texts)').all().map(c => c.name).filter(n => /^str\d+$/.test(n));
const stmtInsertFullText = db.prepare(`INSERT OR REPLACE INTO texts (id, name, desc${TEXT_STR_COLUMNS.map(c => `, ${c}`).join('')}) VALUES (?, ?, ?${TEXT_STR_COLUMNS.map(() => ', ?').join('')})`);
const stmtFullStoredRow = db.prepare(`SELECT d.ot, d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute, d.category, t.name, t.desc${TEXT_STR_COLUMNS.map(c => `, t.${c}`).join('')} FROM datas d JOIN texts t ON t.id = d.id WHERE d.id = ?`);
stmtFullStoredRow.setReadBigInts(true);
const stmtDeleteData = db.prepare('DELETE FROM datas WHERE id = ?');
const stmtDeleteText = db.prepare('DELETE FROM texts WHERE id = ?');
// A row ProjectIgnis (BabelCDB) wrote has its effect strings; a row cached from Supabase has str1 NULL
const stmtIsProjectIgnisRow = db.prepare('SELECT 1 AS ok FROM datas JOIN texts ON texts.id = datas.id WHERE datas.id = ? AND texts.str1 IS NOT NULL');

// The engine code a tcg-card-names.json entry is played under: the passcode once ProjectIgnis has filed the card
// there, else the pre-release code (null when neither row is in cards.cdb)
function tcgEngineCode(entry) {
    if (!entry) return null;
    if (entry.passcode && stmtIsProjectIgnisRow.get(Number(entry.passcode))) return Number(entry.passcode);
    if (entry.prerelease && stmtByCode.get(Number(entry.prerelease))) return Number(entry.prerelease);
    return null;
}

// Pre-release rows from the BabelCDB databases in assets/data/cardscripts/babel-prerelease (tracked in git, so the
// weekly CI run has them; loadPrereleaseNames() refreshes them from GitHub)
function readPrereleaseRows(codes) {
    const rows = new Map();
    let files = [];
    try { files = fs.readdirSync(PRERELEASE_DIR).filter(f => /^prerelease-.*\.cdb$/.test(f)); } catch { return rows; }
    const placeholders = codes.map(() => '?').join(', ');
    for (const f of files) {
        let cdb = null;
        try {
            cdb = new DatabaseSync(path.join(PRERELEASE_DIR, f), { readOnly: true });
            const stmt = cdb.prepare(`SELECT d.id, d.ot, d.alias, d.setcode, d.type, d.atk, d.def, d.level, d.race, d.attribute, d.category, t.* FROM datas d JOIN texts t ON t.id = d.id WHERE d.id IN (${placeholders})`);
            stmt.setReadBigInts(true);
            for (const r of stmt.all(...codes)) {
                if (!rows.has(Number(r.id))) rows.set(Number(r.id), r);
            }
        } catch {
            // Not a card database: the other files may still have the card
        } finally {
            try { cdb?.close(); } catch { /* already closed */ }
        }
    }
    return rows;
}

// The pre-release text quotes OCG names ("except \"Zenetnakht Sphinx\""): use the TCG names, which the step text
// uses, so the runner's quoted-name matching between effect strings and steps works. Longest names first.
const OCG_TO_TCG_NAMES = tcgNameEntries
    .filter(e => e.ocgName && e.ocgName !== e.name && e.ocgName.length >= 6)
    .sort((a, b) => b.ocgName.length - a.ocgName.length);
function withTcgNames(text) {
    if (!text) return text;
    let out = String(text);
    for (const e of OCG_TO_TCG_NAMES) out = out.split(e.ocgName).join(e.name);
    return out;
}

const ROW_DATA_KEYS = ['ot', 'alias', 'setcode', 'type', 'atk', 'def', 'level', 'race', 'attribute', 'category'];
function syncTcgNamedPrereleaseCards() {
    const pending = tcgNameEntries.filter(e => e.prerelease);
    if (!pending.length) return;
    const source = readPrereleaseRows(pending.map(e => Number(e.prerelease)));
    for (const entry of pending) {
        const code = Number(entry.prerelease);
        try {
            // ProjectIgnis has filed the card under its passcode: that row is the card, the pre-release copy goes
            if (entry.passcode && stmtIsProjectIgnisRow.get(Number(entry.passcode))) {
                if (stmtByCode.get(code)) { stmtDeleteData.run(code); stmtDeleteText.run(code); }
                continue;
            }
            // A Supabase-cached row for the passcode has no script and the same name: it would compete with this one
            if (entry.passcode && stmtByCode.get(Number(entry.passcode))) {
                stmtDeleteData.run(Number(entry.passcode));
                stmtDeleteText.run(Number(entry.passcode));
            }
            const row = source.get(code);
            if (!row) {
                if (!stmtByCode.get(code)) console.warn(`[card-engine] ${entry.name}: pre-release code ${code} is in none of the BabelCDB databases in ${PRERELEASE_DIR}`);
                continue;
            }
            const dataValues = ROW_DATA_KEYS.map(k => row[k] ?? 0n);
            const strValues = TEXT_STR_COLUMNS.map(c => withTcgNames(row[c] ?? ''));
            const desc = withTcgNames(row.desc || '');
            const stored = stmtFullStoredRow.get(code);
            const unchanged = stored && stored.name === entry.name && stored.desc === desc &&
                ROW_DATA_KEYS.every((k, i) => BigInt(stored[k] ?? 0) === BigInt(dataValues[i])) &&
                TEXT_STR_COLUMNS.every((c, i) => (stored[c] ?? '') === strValues[i]);
            // Rewriting an unchanged row still changes the tracked cards.cdb file
            if (unchanged) continue;
            stmtInsertData.run(code, ...dataValues);
            // str1 is never NULL here: refreshSupabaseCachedRows() would take a NULL for a Supabase cache
            stmtInsertFullText.run(code, entry.name, desc, ...strValues);
        } catch (err) {
            console.warn(`[card-engine] Could not store ${entry.name} (${code}):`, err.message);
        }
    }
}

export function cleanCardName(name) {
    if (!name) return '';
    return String(name)
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&#x27;|&apos;/gi, "'")
        .replace(/&amp;/gi, '&')
        .replace(/&mdash;|&ndash;/gi, '-')
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u201C\u201D]/g, '"')
        .replace(/^(?:[A-Z][A-Z0-9\s/-]{1,22}\s*·\s*)+/, '')
        .trim();
}

export function getEffectDescription(desc) {
    if (desc == null) return '';
    try {
        const big = BigInt(desc);
        if (big === 1160n) return 'Place in Pendulum Zone / Activate as Pendulum Scale';
        if (big === 1150n) return 'Activate Spell/Trap Card';
        const code = Number(big >> 20n);
        const idx = Number(big & 0xfffffn);
        if (code <= 0 || idx < 0 || idx > 15) return '';
        const row = stmtStringsByCode.get(code);
        if (!row) return '';
        return row[`str${idx + 1}`] || '';
    } catch {
        return '';
    }
}

export function parseSetcodes(rawSetcode) {
    const setcodes = [];
    if (!rawSetcode) return setcodes;
    const big = BigInt(rawSetcode);
    for (let i = 0n; i < 4n; i++) {
        const code = Number((big >> (i * 16n)) & 0xffffn);
        if (code !== 0) {
            setcodes.push(code);
        }
    }
    return setcodes;
}

// Rows an earlier run cached from Supabase (texts.str1 is NULL) were stored without archetype setcodes
let supabaseCachedIds = null;
function isSupabaseCached(id) {
    if (!supabaseCachedIds) {
        supabaseCachedIds = new Set(db.prepare('SELECT id FROM texts WHERE str1 IS NULL').all().map(r => Number(r.id)));
    }
    return supabaseCachedIds.has(Number(id));
}

export function formatCardData(row) {
    if (!row) return null;
    const isLink = (row.type & 0x4000000) !== 0; // TYPE_LINK = 0x4000000
    const isPendulum = (row.type & 0x1000000) !== 0; // TYPE_PENDULUM = 0x1000000
    const setcodes = parseSetcodes(row.setcode);
    return {
        code: row.id,
        alias: row.alias || 0,
        setcodes: setcodes.length === 0 && isSupabaseCached(row.id) ? parseSetcodes(deriveSetcodeFromName(row.name)) : setcodes,
        type: row.type,
        level: (row.level & 0xff),
        attribute: row.attribute,
        race: BigInt(row.race || 0),
        attack: row.atk,
        defense: isLink ? 0 : row.def,
        lscale: isPendulum ? ((row.level >> 24) & 0xff) : 0,
        rscale: isPendulum ? ((row.level >> 16) & 0xff) : 0,
        link_marker: isLink ? row.def : 0,
        name: row.name
    };
}

const dynamicTokens = new Map();

export function getCardByCode(code) {
    const num = Number(code);
    if (dynamicTokens.has(num)) return dynamicTokens.get(num);
    const row = stmtByCode.get(num);
    return formatCardData(row);
}

// Whether cards.cdb has the card (getCardByCode also answers for the Token data made up for unknown codes)
export function inCardsDb(code) {
    return !!stmtByCode.get(Number(code));
}

// The card's rules text from cards.cdb ('' if unknown)
const stmtTextByCode = db.prepare('SELECT desc FROM texts WHERE id = ?');
export function getCardText(code) {
    return stmtTextByCode.get(Number(code))?.desc || '';
}

export function getCardByName(name) {
    const row = stmtByName.get(name.trim());
    if (row) return formatCardData(row);
    // A TCG name the databases file under another name, or that other name: the card the entry is played as
    const entry = tcgNameEntry(name);
    const code = tcgEngineCode(entry);
    if (!code) return null;
    const card = formatCardData(stmtByCode.get(code));
    return card ? { ...card, name: entry.name } : null;
}

// Local cards.cdb only (exact name, then shortest name containing it): no network fallback, for speculative lookups
export function findLocalCard(name) {
    const clean = cleanCardName(name).trim();
    if (clean.length < 3) return null;
    return getCardByName(clean) || formatCardData(stmtByNameLike.get(`%${clean.toLowerCase()}%`));
}

const ATTRIBUTE_MAP = {
    EARTH: 1,
    WATER: 2,
    FIRE: 4,
    WIND: 8,
    LIGHT: 16,
    DARK: 32,
    DIVINE: 64
};

const RACE_MAP = {
    WARRIOR: 0x1n,
    SPELLCASTER: 0x2n,
    FAIRY: 0x4n,
    FIEND: 0x8n,
    ZOMBIE: 0x10n,
    MACHINE: 0x20n,
    AQUA: 0x40n,
    PYRO: 0x80n,
    ROCK: 0x100n,
    WINGEDBEAST: 0x200n,
    'WINGED BEAST': 0x200n,
    PLANT: 0x400n,
    INSECT: 0x800n,
    THUNDER: 0x1000n,
    DRAGON: 0x2000n,
    BEAST: 0x4000n,
    BEASTWARRIOR: 0x8000n,
    'BEAST-WARRIOR': 0x8000n,
    DINOSAUR: 0x10000n,
    FISH: 0x20000n,
    SEASERPENT: 0x40000n,
    'SEA SERPENT': 0x40000n,
    REPTILE: 0x80000n,
    PSYCHIC: 0x100000n,
    DIVINEBEAST: 0x200000n,
    'DIVINE-BEAST': 0x200000n,
    CREATORGOD: 0x400000n,
    WYRM: 0x800000n,
    CYBERSE: 0x1000000n,
    ILLUSION: 0x2000000n
};

// Archetype setcodes for cards that only exist in Supabase (newer than the cards.cdb snapshot). A card belongs to the
// archetypes its name contains, so the name is matched against the engine's SET_* constants ("SET_HECAHANDS" ->
// "hecahands"). A constant whose words never appear in the names of the cards.cdb cards that carry it is named
// differently from its archetype (D/D, U.A. ...) and is not used.
const normalizeForSetMatch = (name) => ` ${String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
let setNameIndex = null;
function getSetNameIndex() {
    if (setNameIndex) return setNameIndex;
    setNameIndex = [];
    let src = '';
    try { src = fs.readFileSync(path.join(SCRIPT_DIR, 'archetype_setcode_constants.lua'), 'utf8'); } catch { return setNameIndex; }
    const byCode = new Map();
    for (const m of src.matchAll(/^SET_([A-Z0-9_]+)\s*=\s*0x([0-9a-fA-F]+)/gm)) {
        const words = ` ${m[1].toLowerCase().replace(/_/g, ' ')} `;
        if (words.trim().length >= 2) byCode.set(parseInt(m[2], 16), words);
    }
    const carriers = new Map(); // code -> [cards carrying it, of which named with the words]
    for (const row of db.prepare('SELECT CAST(datas.setcode AS TEXT) AS setcode, texts.name FROM datas JOIN texts ON datas.id = texts.id WHERE datas.setcode != 0').all()) {
        const name = normalizeForSetMatch(row.name);
        for (const code of parseSetcodes(row.setcode)) {
            const words = byCode.get(code);
            if (!words) continue;
            const c = carriers.get(code) || [0, 0];
            c[0]++;
            if (name.includes(words)) c[1]++;
            carriers.set(code, c);
        }
    }
    for (const [code, words] of byCode) {
        const c = carriers.get(code);
        if (!c || c[1] > 0) setNameIndex.push({ code, words });
    }
    return setNameIndex;
}

export function deriveSetcodeFromName(name) {
    const n = normalizeForSetMatch(name);
    let codes = getSetNameIndex().filter(s => n.includes(s.words)).map(s => s.code);
    // "Destiny HERO" (0xc008) already counts as "HERO" (0x8): keep the most specific code of a family
    codes = codes.filter(c => !codes.some(o => o !== c && (o & 0xfff) === (c & 0xfff) && (o & 0xf000) !== 0 && (c & 0xf000) === 0));
    return codes.slice(0, 4).reduce((acc, c, i) => acc | (BigInt(c) << BigInt(16 * i)), 0n);
}

// Supabase has a card's Link Rating but not its arrows: YGOProDeck's linkmarkers, as the cards.cdb bitmask
const LINK_MARKER_BITS = { 'Bottom-Left': 0x1, 'Bottom': 0x2, 'Bottom-Right': 0x4, 'Left': 0x8, 'Right': 0x20, 'Top-Left': 0x40, 'Top': 0x80, 'Top-Right': 0x100 };
async function fetchLinkMarkers(passcode) {
    try {
        const res = await fetch(`https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${Number(passcode)}`);
        if (!res.ok) return 0;
        const markers = (await res.json())?.data?.[0]?.linkmarkers || [];
        return markers.reduce((acc, m) => acc | (LINK_MARKER_BITS[m] || 0), 0);
    } catch {
        return 0;
    }
}

export function parseSupabaseRow(row, linkMarkers = 0) {
    if (!row || !row.passcode) return null;
    const passcode = Number(row.passcode);
    const cardtype = (row.cardtype || '');
    const desc = (row.description || '');

    let type = 0;
    if (/monster/i.test(cardtype)) {
        type |= 0x1; // TYPE_MONSTER
        if (/effect/i.test(cardtype)) type |= 0x20;
        // "Tuner Monster" (Chaospawn Bishop) is an Effect Tuner, "Normal Tuner Monster" a vanilla one; Spirit, Union,
        // Gemini, Flip and Toon monsters are Effect Monsters too, whether or not the label says "Effect"
        if (/tuner/i.test(cardtype)) type |= 0x1000;
        if (/normal/i.test(cardtype)) type |= 0x10;
        else if (/tuner|spirit|union|gemini|flip|toon/i.test(cardtype)) type |= 0x20;
        if (/spirit/i.test(cardtype)) type |= 0x200;
        if (/union/i.test(cardtype)) type |= 0x400;
        if (/gemini/i.test(cardtype)) type |= 0x800;
        if (/flip/i.test(cardtype)) type |= 0x200000;
        if (/fusion/i.test(cardtype)) type |= 0x40;
        if (/ritual/i.test(cardtype)) type |= 0x80;
        if (/synchro/i.test(cardtype)) type |= 0x2000;
        if (/xyz/i.test(cardtype)) type |= 0x800000;
        if (/pendulum/i.test(cardtype)) type |= 0x1000000;
        if (/link/i.test(cardtype)) type |= 0x4000000;
        // Supabase calls every Link Monster "Link Monster": text past the materials line makes it an Effect Monster
        if (/link/i.test(cardtype) && desc.split(/\r?\n/).filter(l => l.trim()).length > 1) type |= 0x20;
        if (/toon/i.test(cardtype) || /"toon"/i.test(row.cardname)) type |= 0x400000;
        if (/(cannot be normal summoned|must be special summoned)/i.test(desc)) type |= 0x2000000; // TYPE_SPECIAL
    } else if (/spell/i.test(cardtype)) {
        type |= 0x2; // TYPE_SPELL
        const prop = (row.property || '');
        if (/quick/i.test(prop)) type |= 0x10000;
        if (/continuous/i.test(prop)) type |= 0x20000;
        if (/equip/i.test(prop)) type |= 0x40000;
        if (/field/i.test(prop)) type |= 0x80000;
        if (/ritual/i.test(prop)) type |= 0x80;
    } else if (/trap/i.test(cardtype)) {
        type |= 0x4; // TYPE_TRAP
        const prop = (row.property || '');
        if (/continuous/i.test(prop)) type |= 0x20000;
        if (/counter/i.test(prop)) type |= 0x100000;
    }

    const attrKey = (row.attribute || '').toUpperCase().trim();
    const attribute = ATTRIBUTE_MAP[attrKey] || 0;

    const raceKey = (row.types || '').toUpperCase().trim();
    const race = RACE_MAP[raceKey] || 0n;

    const atk = row.atk != null ? Number(row.atk) : 0;
    const isLink = (type & 0x4000000) !== 0;
    // cards.cdb keeps a Link Monster's rating in level and its arrows in def
    const def = isLink ? linkMarkers : row.def != null ? Number(row.def) : 0;
    const level = isLink ? Number(row.link) || 0 : row.level != null ? Number(row.level) : 0;
    const derived = deriveSetcodeFromName(row.cardname);
    const setcode = derived !== 0n ? derived : (/toon/i.test(row.cardname) || /toon/i.test(cardtype)) ? 0x62 : 0;

    // Persist in local SQLite cards.cdb so all subsequent lookups are synchronous and native
    try {
        const dataValues = [3, 0, setcode, type, atk, def, level, Number(race), attribute, 0];
        if (!storedRowMatches(passcode, dataValues, row.cardname, desc)) {
            stmtInsertData.run(passcode, ...dataValues);
            stmtInsertText.run(passcode, row.cardname, desc);
        }
    } catch (e) {
        // Ignore write conflicts
    }

    return {
        code: passcode,
        alias: 0,
        setcodes: parseSetcodes(setcode),
        type,
        level,
        attribute,
        race,
        attack: atk,
        defense: isLink ? 0 : def,
        lscale: 0,
        rscale: 0,
        link_marker: isLink ? def : 0,
        name: row.cardname
    };
}

/**
 * Finds a real TCG/OCG card matching a generic description ({ kind: 'monster'|'spell'|'trap', minLevel, maxLevel,
 * level, attribute, race (bigint), tuner, nonTuner, normal, nameLike }), for costs a write-up doesn't name ("discarding a
 * Level 5+ DARK"). Vanilla Normal Monsters and plain Normal Spells/Traps first: a filler card with no effects of
 * its own can't change the line. Returns a card code, or null.
 */
export function findCardMatching(spec, excludeCodes = []) {
    if (!spec) return null;
    const where = ['datas.ot IN (1, 2, 3)', 'datas.alias = 0', '(datas.type & 0x4000) = 0'];
    const params = [];
    if (spec.kind === 'spell') where.push('(datas.type & 0x2) != 0');
    else if (spec.kind === 'trap') where.push('(datas.type & 0x4) != 0');
    else where.push('(datas.type & 0x1) != 0', '(datas.type & 0x4802040) = 0');
    if (spec.level != null) { where.push('(datas.level & 0xff) = ?'); params.push(spec.level); }
    if (spec.minLevel != null) { where.push('(datas.level & 0xff) >= ?'); params.push(spec.minLevel); }
    if (spec.maxLevel != null) { where.push('(datas.level & 0xff) <= ?'); params.push(spec.maxLevel); }
    if (spec.attribute) { where.push('datas.attribute = ?'); params.push(spec.attribute); }
    if (spec.race) { where.push('(CAST(datas.race AS INTEGER) & ?) != 0'); params.push(Number(spec.race)); }
    if (spec.tuner) where.push('(datas.type & 0x1000) != 0');
    if (spec.nonTuner) where.push('(datas.type & 0x1000) = 0');
    if (spec.normal) where.push('(datas.type & 0x10) != 0');
    if (spec.nameLike) { where.push('LOWER(texts.name) LIKE ?'); params.push(`%${spec.nameLike.toLowerCase()}%`); }
    if (excludeCodes.length > 0) where.push(`datas.id NOT IN (${excludeCodes.map(() => '?').join(', ')})`);
    params.push(...excludeCodes);
    const sql = `SELECT datas.id FROM datas JOIN texts ON datas.id = texts.id WHERE ${where.join(' AND ')}
        ORDER BY (datas.type IN (17, 2, 4)) DESC, ((datas.type & 0x1000000) != 0) ASC, datas.id ASC LIMIT 1`;
    try {
        return db.prepare(sql).get(...params)?.id ?? null;
    } catch {
        return null;
    }
}

// Longest first, so "Winged Beast" and "Beast-Warrior" win over "Beast" and "Warrior"
const RACE_NAMES = Object.keys(RACE_MAP)
    .filter(k => !/^(?:WINGEDBEAST|BEASTWARRIOR|SEASERPENT|DIVINEBEAST|CREATORGOD)$/.test(k))
    .sort((a, b) => b.length - a.length);

/**
 * Reads a generic card description from a write-up ("Level 5+ DARK", "LIGHT Fairy monster", "Tuner", "Trap",
 * "\"Infernoid\" monster") into a findCardMatching spec. Returns null when nothing narrows it down ("card",
 * "monster"): any card in hand will do then.
 */
export function parseCardDescription(desc) {
    const raw = cleanCardName(desc).trim();
    if (!raw) return null;
    const spec = { kind: 'monster' };
    let specific = false;
    const lv = raw.match(/\blevel\s*(\d+)\s*(\+|or\s+(?:higher|more|above)|or\s+(?:lower|less|below))?/i);
    if (lv) {
        const n = Number(lv[1]);
        if (!lv[2]) spec.level = n;
        else if (/\+|higher|more|above/i.test(lv[2])) spec.minLevel = n;
        else spec.maxLevel = n;
        specific = true;
    }
    // Write-ups capitalize Attributes; a lowercase "Dark" is usually part of a card name (unless after "any ")
    const attr = /^any\s+/i.test(raw)
        ? raw.match(/\b(LIGHT|DARK|EARTH|WATER|FIRE|WIND|DIVINE)\b/i)
        : raw.match(/\b(LIGHT|DARK|EARTH|WATER|FIRE|WIND|DIVINE)\b/);
    if (attr) {
        spec.attribute = ATTRIBUTE_MAP[attr[1].toUpperCase()];
        specific = true;
    }
    for (const r of RACE_NAMES) {
        if (new RegExp(`\\b${r.replace('-', '[- ]')}s?\\b`, 'i').test(raw)) {
            spec.race = RACE_MAP[r];
            specific = true;
            break;
        }
    }
    if (/\bnon-?tuners?\b/i.test(raw)) { spec.nonTuner = true; specific = true; }
    else if (/\btuners?\b/i.test(raw)) { spec.tuner = true; specific = true; }
    if (/\bnormal monsters?\b/i.test(raw)) { spec.normal = true; specific = true; }
    const quoted = raw.match(/"([^"]{3,})"/);
    if (quoted) { spec.nameLike = quoted[1]; specific = true; }
    if (/\bspells?\b/i.test(raw) && !/\bspellcasters?\b/i.test(raw)) { spec.kind = 'spell'; specific = true; }
    else if (/\btraps?\b/i.test(raw)) { spec.kind = 'trap'; specific = true; }
    return specific ? spec : null;
}

const GENERIC_NON_CARD_RE = /^(?:this|that|it|its|her|his|their|your|my|our|any|another|other|one|two|three|both|all|some|each|every|either|neither|a\s+|an\s+|the\s+(?:field|deck|gy|graveyard|hand|extra|first|second|third|other|same|combo|turn|effect|monster|spell|trap|ritual|fusion|synchro|xyz|link)|extra deck|main phase|battle phase|end phase|opponent|level\s+\d|rank\s+\d|link-\d|normal monster|effect monster|ritual monster|fusion monster|synchro monster|xyz monster|link monster|pendulum monster|tuner|non-tuner|monster|monsters|spell|spells|trap|traps|card|cards|effect|effects|token|scale|scales|material|materials|starter|extender|target|cost|itself|herself|himself|themselves)\b/i;

export async function resolveCardAsync(nameOrCode) {
    if (!nameOrCode) return null;

    // 0. A card listed in tcg-card-names.json (its TCG name, other name, passcode or pre-release code): the row it is
    // played under, before Supabase can answer with a script-less row under the passcode
    const tcgEntry = tcgNameEntry(typeof nameOrCode === 'number' ? nameOrCode : cleanCardName(nameOrCode).replace(/^["']+|["']+$/g, '').trim());
    const tcgCode = tcgEngineCode(tcgEntry);
    if (tcgCode) {
        const card = getCardByCode(tcgCode);
        if (card) return { ...card, name: tcgEntry.name };
    }

    // 1. Try local SQLite cards.cdb
    if (typeof nameOrCode === 'number' || /^\d{5,8}$/.test(String(nameOrCode).trim())) {
        const found = getCardByCode(nameOrCode);
        if (found) return found;
    } else {
        const rawClean = cleanCardName(nameOrCode).replace(/^["']+|["']+$/g, '').trim();
        if (!rawClean) return null;
        // An exact card name wins over the generic-word filter: "My Friend Purrely" is a card, "my field" is not
        const exact = getCardByName(rawClean);
        if (exact) return exact;
        // Some official names keep their quotation marks: "A Case for K9"
        const quoted = getCardByName(`"${rawClean}"`);
        if (quoted) return quoted;
        // "Spell Shattering Sword" starts with a generic word but is a card newer than cards.cdb: a name of three or more
        // capitalised words still gets the exact Supabase lookup below (never the local LIKE match)
        const genericStart = GENERIC_NON_CARD_RE.test(rawClean);
        if (genericStart && !/^[A-Z]\S*(?:\s+[A-Z0-9"'(]\S*){2,}$/.test(rawClean)) return null;

        if (!genericStart) {
            const strippedPossessive = rawClean
                .replace(/\s*'s(?:\s+(?:monster|gy|graveyard|hand|field|scale|on-summon|summon|quick|second|first|other))?(?:\s+effect)?$/i, '')
                .replace(/\s+effect$/i, '')
                .trim();
            if (!strippedPossessive || GENERIC_NON_CARD_RE.test(strippedPossessive)) return null;

            if (strippedPossessive !== rawClean) {
                const exactStripped = getCardByName(strippedPossessive);
                if (exactStripped) return exactStripped;
            }

            if (strippedPossessive.length >= 4) {
                const likeRow = stmtByNameLike.get(`%${strippedPossessive.toLowerCase()}%`);
                if (likeRow) return formatCardData(likeRow);
            }
        }
    }

    // 2. Query Supabase
    try {
        let url;
        if (typeof nameOrCode === 'number' || /^\d{5,8}$/.test(String(nameOrCode).trim())) {
            url = `${SUPABASE_URL}/rest/v1/cards?passcode=eq.${Number(nameOrCode)}&select=*`;
        } else {
            const clean = String(nameOrCode).replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').trim();
            url = `${SUPABASE_URL}/rest/v1/cards?cardname=ilike.${encodeURIComponent(clean)}&select=*`;
        }

        const res = await fetch(url, {
            headers: {
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${SUPABASE_ANON_KEY}`
            }
        });

        if (res.ok) {
            const rows = await res.json();
            if (rows && rows.length > 0) {
                // "Maliss Dormouse" is "Maliss <P> Dormouse" in cards.cdb: keep that ProjectIgnis row, since overwriting
                // it dropped the Link Rating, arrows, setcodes and effect strings the engine needs
                const local = getCardByCode(rows[0].passcode);
                // ...but under the site's (TCG) name: cards.cdb files new cards under OCG translations, and a TCG name
                // that contains an older card's name ("Dark Rebellion Xyz Dragon, Four Heavenly Dragons", filed as
                // "...Dragon of the Four Heavenly Dragons") was matched to that older card (Dark Rebellion Xyz Dragon)
                if (local && !isSupabaseCached(rows[0].passcode)) return rows[0].cardname ? { ...local, name: rows[0].cardname } : local;
                return parseSupabaseRow(rows[0], /link/i.test(rows[0].cardtype || '') ? await fetchLinkMarkers(rows[0].passcode) : 0);
            }
        }
    } catch (err) {
        // Fall through on network failure
    }

    return null;
}

// Script names already looked up remotely and not found, so one audit run doesn't re-request them for every combo
const missingScripts = new Set();

// Card name (lowercase) -> pre-release code, from BabelCDB's prerelease-*.cdb files. Read once per run, and only
// when a script is missing under a card's passcode.
let prereleaseNames = null;
async function prereleaseCodeFor(name) {
    if (!name) return null;
    // tcg-card-names.json lists the code for TCG names BabelCDB doesn't use
    const listed = tcgNameEntry(name)?.prerelease;
    if (listed) return Number(listed);
    if (!prereleaseNames) prereleaseNames = loadPrereleaseNames();
    return (await prereleaseNames).get(name.toLowerCase()) || null;
}

async function loadPrereleaseNames() {
    const names = new Map();
    const dir = path.join(SCRIPT_DIR, 'babel-prerelease');
    try {
        const res = await fetch('https://api.github.com/repos/ProjectIgnis/BabelCDB/contents/');
        if (!res.ok) return names;
        const files = (await res.json()).filter(f => /^prerelease-.*\.cdb$/.test(f.name) && !/rush/i.test(f.name));
        fs.mkdirSync(dir, { recursive: true });
        for (const f of files) {
            const file = await fetch(f.download_url);
            if (!file.ok) continue;
            const localCdb = path.join(dir, f.name);
            fs.writeFileSync(localCdb, Buffer.from(await file.arrayBuffer()));
            const cdb = new DatabaseSync(localCdb, { readOnly: true });
            for (const row of cdb.prepare('SELECT id, name FROM texts').all()) names.set(String(row.name).toLowerCase(), Number(row.id));
            cdb.close();
        }
    } catch (err) {
        console.warn('[getScript] Could not read the BabelCDB pre-release databases:', err.message);
    }
    return names;
}

export function isScriptMissing(scriptName) {
    return missingScripts.has(scriptName);
}

export async function getScript(scriptName) {
    const localPath = path.join(SCRIPT_DIR, scriptName);
    if (fs.existsSync(localPath)) {
        return fs.readFileSync(localPath, 'utf8');
    }
    if (missingScripts.has(scriptName)) return '';

    // Vanilla Normal Monsters have no script file (Normal Pendulum Monsters do, for their Pendulum procedure)
    const codeMatch = scriptName.match(/^c(\d+)\.lua$/);
    if (codeMatch) {
        const card = getCardByCode(codeMatch[1]);
        if (card && (card.type & 0x1) && (card.type & 0x10) && !(card.type & 0x1000000)) {
            missingScripts.add(scriptName);
            return '';
        }
    }

    // Determine remote path in ProjectIgnis/CardScripts. Card scripts live in official/, but some current cards are
    // filed elsewhere: Red-Eyes Darkness Metal Dragon's errata'd text is pre-errata/c88264978.lua, new cards sit in pre-release/
    const base = 'https://raw.githubusercontent.com/ProjectIgnis/CardScripts/master';
    const urls = /^c\d+\.lua$/.test(scriptName)
        ? [`${base}/official/${scriptName}`, `${base}/pre-release/${scriptName}`, `${base}/pre-errata/${scriptName}`]
        : [`${base}/${scriptName}`];

    try {
        for (const url of urls) {
            const res = await fetch(url);
            if (res.ok) {
                const text = await res.text();
                fs.writeFileSync(localPath, text, 'utf8');
                return text;
            }
        }

        // If card script not found under primary code, check if it has an alias
        const match = scriptName.match(/^c(\d+)\.lua$/);
        if (match) {
            const card = getCardByCode(match[1]);
            if (card && card.alias && card.alias !== card.code) {
                const aliasScript = await getScript(`c${card.alias}.lua`);
                if (aliasScript) {
                    fs.writeFileSync(localPath, aliasScript, 'utf8');
                    return aliasScript;
                }
            }
            // A card whose passcode came out after its script was written can still be filed under its pre-release
            // code (Chaospawn Bishop: 24780790 in cards.cdb, its script pre-release/c101402089.lua). The script
            // reads its own code through GetID(), so it runs under the passcode as it is.
            const preCode = card && (Number(tcgNameEntry(card.code)?.prerelease) || await prereleaseCodeFor(card.name));
            if (preCode && preCode !== card.code) {
                const res = await fetch(`${base}/pre-release/c${preCode}.lua`);
                if (res.ok) {
                    const text = await res.text();
                    fs.writeFileSync(localPath, text, 'utf8');
                    return text;
                }
            }
        }
        missingScripts.add(scriptName);
        return '';
    } catch (err) {
        console.warn(`[getScript] Error fetching ${scriptName}:`, err.message);
        return '';
    }
}

// Load WebAssembly module exports, from a copy with two binding bugs fixed (the original if neither is there any more):
// - MSG_SHUFFLE_SET_CARD (36) is read as a u32 count of from/to pairs, but the core writes a u8 count, then every card's
//   old position, then every new one, so the message threw "eof" (Call of the Haunted's Set-2 lines)
// - a SORT_CARD answer is written as a count byte and the order, but the core reads only the order (one byte per card),
//   so any order other than "keep it" (-1) was refused (Dark Magical Circle's excavated cards)
async function loadWasmModule() {
    const src = fs.readFileSync(fileURLToPath(WASM_INDEX), 'utf8');
    const FIXES = [
        ['case 36:return{type:t,location:e.u8(),cards:Array.from({length:e.u32()},()=>({from:p(e),to:p(e)}))};',
            'case 36:{let l=e.u8(),n=e.u8(),f=Array.from({length:n},()=>p(e)),g=Array.from({length:n},()=>p(e));' +
            'return{type:t,location:l,cards:f.map((x,i)=>({from:x,to:g[i]}))}}'],
        ['case 15:if(!e.order){t.i8(-1);break}t.i8(e.order.length);for(let r of e.order)t.i8(r);break;',
            'case 15:if(!e.order){t.i8(-1);break}for(let r of e.order)t.i8(r);break;']
    ].filter(([buggy]) => src.includes(buggy));
    if (!FIXES.length) return import(WASM_INDEX);
    const base = WASM_INDEX.slice(0, WASM_INDEX.lastIndexOf('/') + 1);
    const patched = FIXES.reduce((code, [buggy, fixed]) => code.replace(buggy, fixed), src).replace(/(["'])\.\//g, `$1${base}`);
    return import('data:text/javascript;base64,' + Buffer.from(patched).toString('base64'));
}
// Rows an earlier run cached from Supabase are read from Supabase again once per run, in one request, so a parser fix
// reaches them (Chaospawn Bishop was cached as a plain monster before "Tuner Monster" was read as an Effect Tuner)
async function refreshSupabaseCachedRows() {
    const ids = db.prepare('SELECT id FROM texts WHERE str1 IS NULL').all().map(r => Number(r.id));
    if (!ids.length) return;
    try {
        const res = await fetch(`${SUPABASE_URL}/rest/v1/cards?passcode=in.(${ids.join(',')})&select=*`, {
            headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` }
        });
        if (!res.ok) return;
        // The site's table can hold two rows for one passcode, under an official and a fan name ("Hey, Space
        // Trunade!" / "Spatial Trunade"). Refresh one per card: the one already stored while it's still there, else
        // the last. Refreshing both rewrote the card twice per run, and its text depended on the rows' order.
        const byPasscode = new Map();
        for (const row of await res.json()) {
            const code = Number(row.passcode);
            const kept = byPasscode.get(code);
            if (!kept || stmtStoredRow.get(code)?.name !== kept.cardname) byPasscode.set(code, row);
        }
        for (const row of byPasscode.values()) {
            parseSupabaseRow(row, /link/i.test(row.cardtype || '') ? await fetchLinkMarkers(row.passcode) : 0);
        }
    } catch {
        // Offline: keep the cached rows
    }
}
syncTcgNamedPrereleaseCards();
supabaseCachedIds = null; // the sync may have removed Supabase-cached rows
await refreshSupabaseCachedRows();

const wasmModule = await loadWasmModule();
export const {
    default: createCore,
    OcgAttribute,
    OcgCardHintType,
    OcgDuelMode,
    OcgEffectClientMode,
    OcgHintTiming,
    OcgHintType,
    OcgLinkMarker,
    OcgLocation,
    OcgLogType,
    OcgMessageType,
    OcgOpCode,
    OcgPhase,
    OcgPlayerHintType,
    OcgPosition,
    OcgProcessResult,
    OcgQueryFlags,
    OcgRPS,
    OcgRace,
    OcgResponseType,
    OcgScope,
    OcgType,
    SelectBattleCMDAction,
    SelectIdleCMDAction,
    cardMatchesOpcode,
    ocgMessageTypeStrings,
    responseTypeStrings,
    selectBattleCMDActionStrings,
    selectIdleCMDActionStrings
} = wasmModule;

let coreInstance = null;

export async function getCoreInstance() {
    if (!coreInstance) {
        coreInstance = await createCore({ sync: true });
    }
    return coreInstance;
}

const CORE_PROC_SCRIPTS = [
    'constant.lua',
    'archetype_setcode_constants.lua',
    'card_counter_constants.lua',
    'utility.lua',
    'proc_fusion.lua',
    'proc_fusion_spell.lua',
    'proc_synchro.lua',
    'proc_xyz.lua',
    'proc_link.lua',
    'proc_ritual.lua',
    'proc_pendulum.lua',
    'proc_equip.lua',
    'proc_normal.lua',
    'proc_union.lua',
    'proc_gemini.lua',
    'proc_spirit.lua',
    'chain.lua',
    'cards_specific_functions.lua'
];

// The core scripts, read once per process. The wasm binding keeps every duel's cardReader / scriptReader /
// errorHandler in a map that destroyDuel never empties, so whatever those closures hold stays alive for good: a
// fresh copy of these ~0.5 MB of scripts per duel ran a 10,000-duel run (scripts/probe-generic-searchers.mjs) out
// of heap. Shared, a duel leaks only its small closures.
let coreScriptMapShared = null;

export async function createDuelInstance(options = {}) {
    const lib = await getCoreInstance();

    // Ensure core scripts are loaded into memory
    if (!coreScriptMapShared) {
        const map = new Map();
        for (const name of CORE_PROC_SCRIPTS) map.set(name, await getScript(name));
        coreScriptMapShared = map;
    }
    const coreScriptMap = coreScriptMapShared;

    const duel = lib.createDuel({
        flags: options.flags || OcgDuelMode.MODE_MR5,
        seed: options.seed || [1n, 1n, 1n, 1n],
        team1: options.team1 || { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 1 },
        team2: options.team2 || { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 0 },
        cardReader: (code) => {
            if (options.cardReader) {
                const custom = options.cardReader(code);
                if (custom) return custom;
            }
            const card = getCardByCode(code);
            if (card) return card;
            // Fallback for dynamically spawned Tokens (e.g., Duel.CreateToken with custom/unindexed Token passcodes)
            const tokenFallback = {
                code: Number(code),
                name: 'Token',
                desc: 'Special Summoned with the effect of a card.',
                alias: 0,
                setcodes: [],
                type: 0x4011, // TYPE_MONSTER | TYPE_NORMAL | TYPE_TOKEN
                level: 1,
                attribute: 1,
                race: 1n,
                attack: 0,
                defense: 0,
                lscale: 0,
                rscale: 0,
                link_marker: 0
            };
            dynamicTokens.set(Number(code), tokenFallback);
            return tokenFallback;
        },
        scriptReader: (scriptName) => {
            if (coreScriptMap.has(scriptName)) {
                return coreScriptMap.get(scriptName);
            }
            // Synchronous read for already-cached card scripts
            const localPath = path.join(SCRIPT_DIR, scriptName);
            if (fs.existsSync(localPath)) {
                return fs.readFileSync(localPath, 'utf8');
            }
            return '';
        },
        errorHandler: options.errorHandler || ((type, text) => {
            if (type === 0 || type === 2) {
                console.warn('[Engine Warning]', text);
            }
        })
    });

    if (!duel) {
        throw new Error('Failed to create ocgcore duel instance');
    }

    // Load base library and procedure scripts into engine
    for (const name of CORE_PROC_SCRIPTS) {
        const content = coreScriptMap.get(name);
        if (content) {
            lib.loadScript(duel, name, content);
        }
    }

    return { lib, duel };
}
