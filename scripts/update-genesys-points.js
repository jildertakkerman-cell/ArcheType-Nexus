// scripts/update-genesys-points.js
// Updates assets/data/genesys_points.json and assets/data/banlist.json from the YGOPRODeck API.
//
//   node scripts/update-genesys-points.js             both
//   node scripts/update-genesys-points.js --banlist   only the banlist
//
// YGOPRODeck has no ban status for cards with <C>, <P> or <Q> in their name. LETTER_CARDS below has it for them, and the
// script warns when a newer list than that is out.
// Names in the banlist that are another spelling of a card (Maliss without the letter, a name from before the TCG
// release) stay, and follow that card. A card that comes off the list leaves the file.
// The Master Duel list is kept by hand.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'assets', 'data');
const GENESYS_FILE = path.join(DATA_DIR, 'genesys_points.json');
const BANLIST_FILE = path.join(DATA_DIR, 'banlist.json');

// Helper to delay between requests to stay well below YGOPRODeck's 20 req/s rate limit
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchJson(url) {
    // YGOPRODeck's website, which has the list dates, refuses requests without a client name
    const res = await fetch(url, { headers: { 'User-Agent': 'banlist-updater/1.0' } });
    if (!res.ok) {
        throw new Error(`API returned ${res.status} ${res.statusText} for ${url}`);
    }
    return res.json();
}

/**
 * Predefined bidirectional alias groups for cards with known alternative spellings.
 * Any card in a group will share the exact same banlist status as its counterpart.
 */
const KNOWN_ALIASES = [
    // Maliss cards (both with and without code letters <P> / <Q>)
    ['Maliss <Q> White Binder', 'Maliss White Binder'],
    ['Maliss <P> Dormouse', 'Maliss Dormouse'],
    ['Maliss <P> White Rabbit', 'Maliss White Rabbit'],
    ['Maliss <Q> Red Ransom', 'Maliss Red Ransom'],
    ['Maliss <P> March Hare', 'Maliss March Hare'],
    ['Maliss <P> Chessy Cat', 'Maliss Chessy Cat'],

    // Yummy cards (with star, hollow star, and clean spaces)
    ['Cupsy★Yummy', 'Cupsy☆Yummy', 'Cupsy Yummy'],
    ['Cupsy★Yummy Way', 'Cupsy☆Yummy Way', 'Cupsy Yummy Way'],
    ['Yummy★Snatchy', 'Yummy☆Snatchy', 'Yummy Snatchy'],
    ['Marshmao☆Yummy', 'Marshmao★Yummy', 'Marshmao Yummy'],

    // K9 cards
    ['"A Case for K9"', 'A Case for K9'],
    ['K9-66A Jokul', 'K9-66a Jokul'],

    // CXYZ / CXyz
    ['CXYZ Gimmick Puppet Fanatix Machinix', 'CXyz Gimmick Puppet Fanatix Machinix']
];

/**
 * Returns all equivalent aliases/spellings for a given card name.
 */
function getAliases(name) {
    const aliases = new Set([name]);

    // 1. Predefined alias groups
    for (const group of KNOWN_ALIASES) {
        if (group.some(n => n.toLowerCase() === name.toLowerCase())) {
            group.forEach(n => aliases.add(n));
        }
    }

    // 2. Pattern: Maliss <X> -> Maliss
    if (/Maliss <[A-Z]> /i.test(name)) {
        aliases.add(name.replace(/Maliss <[A-Z]> /i, 'Maliss '));
    }

    // 3. Pattern: Stars ★ or ☆
    if (name.includes('★') || name.includes('☆')) {
        aliases.add(name.replace(/[★☆]/g, ' ').replace(/\s+/g, ' ').trim());
        aliases.add(name.replace(/[★☆]/g, '★'));
        aliases.add(name.replace(/[★☆]/g, '☆'));
    }

    // 4. Pattern: Quotes
    if (name.startsWith('"') && name.endsWith('"')) {
        aliases.add(name.slice(1, -1));
    } else if (name === 'A Case for K9') {
        aliases.add('"A Case for K9"');
    }

    // 5. Pattern: CXYZ / CXyz
    if (name.startsWith('CXYZ ')) {
        aliases.add(name.replace('CXYZ ', 'CXyz '));
    } else if (name.startsWith('CXyz ')) {
        aliases.add(name.replace('CXyz ', 'CXYZ '));
    }

    return [...aliases];
}

/**
 * Update Genesys Points for TCG and OCG
 */
async function updateGenesysPoints() {
    console.log('\n--- Updating Genesys Points ---');
    const fetchPoints = async (formatParam, pointsKey) => {
        console.log(`Fetching Genesys points for format: ${formatParam}...`);
        const url = `https://db.ygoprodeck.com/api/v7/cardinfo.php?format=${encodeURIComponent(formatParam)}&misc=yes`;
        const json = await fetchJson(url);
        const map = {};
        if (Array.isArray(json.data)) {
            for (const card of json.data) {
                const misc = card.misc_info && card.misc_info[0];
                const pts = misc ? misc[pointsKey] : undefined;
                if (typeof pts === 'number' && pts > 0) {
                    map[card.name] = pts;
                    // Also populate aliases in Genesys points so alternate spellings work
                    for (const alias of getAliases(card.name)) {
                        map[alias] = pts;
                    }
                }
            }
        }
        console.log(`  -> Saved ${Object.keys(map).length} card entries (including aliases) with > 0 points in ${formatParam}.`);
        return map;
    };

    const tcgMap = await fetchPoints('genesys', 'genesys_points');
    await sleep(300);
    const ocgMap = await fetchPoints('genesys ocg', 'genesys_ocg_points');

    const result = {
        lastUpdated: new Date().toISOString().split('T')[0],
        source: 'YGOPRODeck API v7',
        tcg: tcgMap,
        ocg: ocgMap
    };

    fs.writeFileSync(GENESYS_FILE, JSON.stringify(result, null, 2), 'utf-8');
    console.log(`Saved Genesys points to ${path.relative(process.cwd(), GENESYS_FILE)}`);
}

const LIST_NAMES = ['forbidden', 'limited', 'semiLimited'];
const API_STATUS = { Forbidden: 'forbidden', Banned: 'forbidden', Limited: 'limited', 'Semi-Limited': 'semiLimited' };
const OFFICIAL_LIST = {
    tcg: 'https://www.db.yugioh-card.com/yugiohdb/forbidden_limited.action?request_locale=en',
    ocg: 'https://www.db.yugioh-card.com/yugiohdb/forbidden_limited.action?request_locale=ja'
};

/**
 * The status of the cards YGOPRODeck has none for, kept by hand from the official lists. `checked` is the date of the
 * list it was compared with: after a new list, look these cards up again and change it, also when nothing changed.
 */
const LETTER_CARDS = {
    tcg: {
        checked: '2026-10-19',
        status: { 'Maliss <Q> White Binder': 'forbidden', 'Maliss <P> Dormouse': 'limited', 'Maliss <P> White Rabbit': 'limited' }
    },
    ocg: {
        checked: '2026-10-01',
        status: { 'Maliss <Q> Red Ransom': 'forbidden', 'Maliss <P> Dormouse': 'limited', 'Maliss <P> March Hare': 'limited' }
    }
};

/** The date of the list in effect today, from all lists YGOPRODeck knows: [{ date, type }]. */
function dateInEffect(format, dates, today) {
    return dates.filter(d => d.type === format.toUpperCase() && d.date <= today).map(d => d.date).sort().pop();
}

/** The new lists of a format. `cards` is YGOPRODeck's full card list. */
function judgeBanlist(format, existing, cards) {
    const known = new Map(); // every spelling in lower case -> card; a card's own name goes before another one's old name
    const spell = (name, card) => { if (name && !known.has(name.toLowerCase())) known.set(name.toLowerCase(), card); };
    cards.forEach(card => spell(card.name, card));
    cards.forEach(card => getAliases(card.name).forEach(alias => spell(alias, card)));
    cards.forEach(card => spell(card.misc_info && card.misc_info[0] && card.misc_info[0].beta_name, card));

    const before = new Map();
    LIST_NAMES.forEach(listName => (existing[listName] || []).forEach(name => before.set(name, listName)));
    const statusOf = card => API_STATUS[card.banlist_info && card.banlist_info[`ban_${format}`]] || LETTER_CARDS[format].status[card.name];

    const after = new Map(), unknown = [];
    for (const card of cards) {
        const status = statusOf(card);
        if (status) getAliases(card.name).forEach(name => after.set(name, status));
    }
    for (const [name, listName] of before) {
        const card = known.get(name.toLowerCase()), status = card ? statusOf(card) : listName;
        if (!card) unknown.push(name);
        if (status) after.set(name, status);
    }
    const changes = [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name))
        .map(name => `${name}: ${before.get(name) || 'unlimited'} -> ${after.get(name) || 'unlimited'}`);
    const lists = {};
    for (const listName of LIST_NAMES) {
        lists[listName] = [...after].filter(([, status]) => status === listName).map(([name]) => name).sort((a, b) => a.localeCompare(b));
    }
    return { lists, changes, unknown };
}

/**
 * Update the TCG and OCG banlists
 */
async function updateBanlistData() {
    console.log('\n--- Updating Banlist Data ---');
    const existingBanlist = fs.existsSync(BANLIST_FILE) ? JSON.parse(fs.readFileSync(BANLIST_FILE, 'utf-8')) : {};
    const { data: cards } = await fetchJson('https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes');
    if (!Array.isArray(cards) || cards.length < 10000) throw new Error('YGOPRODeck returned no full card list');

    // "::warning::" shows a line on the workflow run's page
    const dates = await fetchJson('https://ygoprodeck.com/api/banlist/getBanListDates.php').then(list => {
        if (!Array.isArray(list)) throw new Error('not a list');
        return list;
    }).catch(err => {
        console.log(`::warning::Banlist: YGOPRODeck's list dates could not be read (${err.message}), so the effective dates stay as they were.`);
        return [];
    });

    const fixed = cards.filter(card => /<[A-Z]>/.test(card.name) && card.banlist_info).map(card => card.name);
    if (fixed.length) console.log(`::warning::Banlist: YGOPRODeck now has a status for ${fixed.join(', ')}. If it's there for all of them, LETTER_CARDS in update-genesys-points.js can go.`);

    const processFormat = (format) => {
        const label = format.toUpperCase(), date = dateInEffect(format, dates, new Date().toISOString().slice(0, 10));
        const { lists, changes, unknown } = judgeBanlist(format, existingBanlist[format] || {}, cards);
        if (lists.forbidden.length < 50) throw new Error(`YGOPRODeck returned only ${lists.forbidden.length} Forbidden cards for the ${label}`);
        console.log(`${label}${date ? `, in effect since ${date}` : ''}: ${lists.forbidden.length} Forbidden, ${lists.limited.length} Limited, ${lists.semiLimited.length} Semi-Limited, with all spellings.`);
        changes.forEach(change => console.log(`  ${change}`));
        if (unknown.length) console.log(`::warning::${label} banlist: no card has these names, so they keep their status: ${unknown.join(', ')}`);
        if (date > LETTER_CARDS[format].checked) console.log(`::warning::${label} banlist: there is a new list of ${date}. YGOPRODeck has no status for the Maliss cards with a letter in their name: look them up on ${OFFICIAL_LIST[format]} and update LETTER_CARDS in update-genesys-points.js.`);
        return { ...lists, date };
    };

    const tcgLists = processFormat('tcg');
    const ocgLists = processFormat('ocg');

    const now = new Date();
    const formattedDate = `${String(now.getDate()).padStart(2, '0')}/${String(now.getMonth() + 1).padStart(2, '0')}/${now.getFullYear()}`;

    const tcgDate = tcgLists.date ? tcgLists.date.split('-').reverse().join('/') : '';

    // Merge into updated banlist structure
    const updatedBanlist = {
        lastUpdated: formattedDate,
        effectiveDate: tcgDate || existingBanlist.effectiveDate || formattedDate,
        source: 'YGOPRODeck API v7',
        tcg: {
            effectiveDate: tcgDate || existingBanlist.tcg?.effectiveDate || formattedDate,
            source: existingBanlist.tcg?.source || 'https://www.yugioh-card.com/en/limited/',
            forbidden: tcgLists.forbidden,
            limited: tcgLists.limited,
            semiLimited: tcgLists.semiLimited
        },
        ocg: {
            effectiveDate: ocgLists.date || existingBanlist.ocg?.effectiveDate || formattedDate,
            source: OFFICIAL_LIST.ocg,
            forbidden: ocgLists.forbidden,
            limited: ocgLists.limited,
            semiLimited: ocgLists.semiLimited
        },
        // Preserve Master Duel and nextBanlist
        masterduel: existingBanlist.masterduel || {
            effectiveDate: formattedDate,
            source: 'Master Duel In-Game Notification',
            forbidden: [],
            limited: [],
            semiLimited: []
        }
    };

    if (existingBanlist.nextBanlist) {
        updatedBanlist.nextBanlist = existingBanlist.nextBanlist;
    }

    fs.writeFileSync(BANLIST_FILE, JSON.stringify(updatedBanlist, null, 2), 'utf-8');
    console.log(`Saved Banlist data to ${path.relative(process.cwd(), BANLIST_FILE)}`);
}

async function main() {
    try {
        console.log(`[Data Updater] Starting automated data update at ${new Date().toISOString()}...`);
        if (!process.argv.includes('--banlist')) {
            await updateGenesysPoints();
            await sleep(300);
        }
        await updateBanlistData();
        console.log('\n[Data Updater] All updates completed successfully!\n');
    } catch (err) {
        console.error('\n[Data Updater] Failed to update data:', err);
        process.exit(1);
    }
}

if (require.main === module) main();

module.exports = { dateInEffect, judgeBanlist };
