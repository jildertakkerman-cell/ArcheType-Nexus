// scripts/build-side-deck-counters.js
// Side Deck answers per archetype: which cards players side, and which of them hit this deck.
//
//   node scripts/build-side-deck-counters.js                     fetch everything and rebuild
//   node scripts/build-side-deck-counters.js --data <file>       use a saved cardinfo.php?misc=yes dump
//   node scripts/build-side-deck-counters.js --offline           no new tournament lists and no Supabase
//                                                                (saved lists and reviews.json only)
//   node scripts/build-side-deck-counters.js --only=Blue-Eyes    print one deck's result, write nothing
//
// Every week:
// 1. Reads the new TCG tournament lists on YGOProDeck (their Side Decks are part of the list) and keeps
//    the last WEEKS weeks in scripts/data/side-deck-lists.json. Only pages with unseen lists are asked for.
//    Reads the admin page's decisions from Supabase table sidecounterreviews (scripts/sql/014_...) and
//    copies them into reviews.json; when Supabase can't be reached, the copy from last week is used.
// 2. Builds the pool of answers. A card is in it when
//      - a moderator approved it on the admin page ("Side Deck Counters"), with its hits and line, or
//      - assets/data/side-deck-counters/rules.json lists it (hand-checked, with the line readers see), or
//      - enough different decks sided it in the last weeks AND its official text says what it stops
//        (STOPS below). That is how a new release gets on the pages without anyone editing a file.
//        Two kinds wait for a person instead: "hits one Type or Attribute" (too many unrelated cards
//        read that way, like Zombie Master) and a card whose text names another card (it may only
//        work with one archetype).
//    hits: ["general"] marks a card that is good against anything; it isn't scored per deck.
//    A Forbidden card drops out, and comes back when it's legal again.
//    An admin decision (approved or ignored) overrides rules.json for that card.
// 3. Reads every test deck (assets/data/decklists) and counts which of its own cards each answer hits:
//    the cards that search, revive, banish, work from the GY and so on (USES below), by official text.
//    "fit" is how the deck compares with every other test deck on the site, so "searches a lot" means
//    more than most decks, not just "has a searcher".
// 4. Writes candidates.json for the admin page's review: cards that are sided but can't go in by
//    themselves (kind: unclear, named, type), and new releases whose text matches but that nobody sides
//    yet (kind: new). A card with an admin decision or in rules.json isn't listed.
//
// Output, assets/data/side-deck-counters/:
//   pool.json        the answers: what each stops, share of tournament Side Decks now and before, TCG date
//   decks/<list>     one deck. "weak": per weak spot the fit (0-100), how many of its cards it's about and
//                    the first few; an answer counts for the deck when one of its "hits" is listed there.
//                    "groups": the same for each button in the pop-up (GROUPS below). Cards are numbers
//                    into "cards", [name, passcode], so each name is in the file once.
//   candidates.json  see 4.
//   reviews.json     the admin decisions, as read from Supabase (see 1). Not edited by hand.
// assets/js/side-counters.js draws the "Counters" pop-up on the deck pages from these. Its "How this works"
// text tells readers what this script does: change it there too when the counting or matching changes.
// Usage numbers live only in pool.json, and fit is rounded to 5, so a per-deck file changes when its deck
// or a rule does, not every week.
// If YGOProDeck can't be reached the files stay as they are (exit 0). getDecks.php is the endpoint behind
// its own deck search, not a documented API: if its shape changes, step 1 says so and uses the history.

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'assets', 'data');
const DECK_DIR = path.join(DATA_DIR, 'decklists');
const OUT_DIR = path.join(DATA_DIR, 'side-deck-counters');
const DECKS_DIR = path.join(OUT_DIR, 'decks');
const HISTORY = path.join(__dirname, 'data', 'side-deck-lists.json');
const REVIEWS_FILE = path.join(OUT_DIR, 'reviews.json');
const REVIEW_TABLE = 'sidecounterreviews';
const CARD_API = 'https://db.ygoprodeck.com/api/v7/cardinfo.php?misc=yes';
const DECK_API = 'https://ygoprodeck.com/api/decks/getDecks.php?_sft_category=Tournament%20Meta%20Decks&limit=20&offset=';
const AGENT = { 'User-Agent': 'Mozilla/5.0' };

const WEEKS = 10;           // weeks of tournament lists kept
const NOW_WEEKS = 4;        // "now"; the weeks before that are "before"
const PAGE = 20;            // lists per page
const MAX_PAGES = 45;
const MIN_LISTS = 5;        // an unlisted card needs this many Side Decks ...
const MIN_DECKS = 4;        // ... from this many different decks, so one deck's own tech stays out
const NEW_DAYS = 90;        // a TCG release this recent is marked new
const MIN_COPIES = 3;       // a weak spot of fewer copies than this isn't listed for a deck
const FEW_COPIES = 5;       // under this it can't rank above FEW_FIT, however rare it is elsewhere
const FEW_FIT = 60;
const MIN_FIT = 40;         // nor one the deck leans on less than most

const args = process.argv.slice(2);
const opt = name => { const a = args.find(x => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };
const dataFile = args.includes('--data') ? args[args.indexOf('--data') + 1] : null;
const ONLY = opt('only');

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
const iso = date => date.toISOString().slice(0, 10);
const TODAY = iso(new Date());
const daysAgo = n => iso(new Date(Date.now() - n * 86400000));
const writeIfChanged = (file, text) => {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return true;
};

// ---------- What a deck's own cards do (official text) ----------

// Old printings say "Graveyard"; the materials line of an Extra Deck monster isn't an effect.
function effectText(card) {
    let d = String(card.desc || '').replace(/\r/g, '').replace(/Graveyard/g, 'GY');
    if (/Fusion|Synchro|XYZ|Link/i.test(card.type) && d.includes('\n')) d = d.slice(d.indexOf('\n') + 1);
    return d.replace(/\n/g, ' ● ').replace(/\s+/g, ' ');
}
const any = (...list) => text => list.some(re => re.test(text));
const isMonster = c => /Monster/.test(c.type);
const isExtra = c => /Fusion|Synchro|XYZ|Link/i.test(c.type);

// "Special Summon ... <where>" within one clause: "If this card is Special Summoned: target 1 Spell in your GY"
// and "Special Summon 1 Token, and if you have 3 Spells in your GY" summon nothing from there
const summon = where => new RegExp(String.raw`Special Summon\b(?:(?!, and if|, also|, then| if you| while)[^.;:●])*` + where, 'i');
const USES = {
    search: any(
        /\badd\b[^.;●]*\bfrom your (?:hand, |GY or |GY, |banishment or |banishment, )*(?:Main )?Deck\b[^.;●]*\bto your hand/i,
        /\badd to your hand\b[^.;●]*\byour (?:GY or |GY, )*(?:Main )?Deck\b/i,
        /\bfrom your (?:Main )?Deck\b[^.●]{0,160}\badd (?:it|that card|1|them)\b[^.●]{0,40}\bto your hand/i,
        /\bexcavate[^.●]*\badd\b[^.●]*\bto your hand/i),
    gyEffect: any(
        /(?<!send )(?<!discard )(?<!Set )this card (?:is |was )?(?:(?:sent|discarded)[^.:;]{0,60}\bto|in|from) (?:your|the) GY/i),
    gyRevive: any(
        summon(String.raw`\b(?:from|in)\b[^.;●]{0,40}\b(?:GY|banishment)\b`),
        summon(String.raw`\bbanished monsters?\b`),
        /\btarget\b[^.;●]*\b(?:in (?:your|either|the) GY|banished)\b[^.;●]*;[^.●]*\bSpecial Summon (?:it|them|that|those)\b/i,
        /this card is (?:in your GY|banished)[^.●]*\bSpecial Summon (?:this card|it)\b/i),
    gyMove: any(
        summon(String.raw`\b(?:from|in)\b[^.;●]{0,40}\bGY\b`),
        /\btarget\b[^.;●]*\bin (?:your|either|the) GY\b[^.;●]*;[^.●]*\b(?:Special Summon|add|banish|shuffle) (?:it|them|that|those|1)\b/i,
        /this card is in your GY[^.●]*\bSpecial Summon (?:this card|it)\b/i,
        /\badd\b[^.;●]*\b(?:from|in) (?:your|either) (?:Deck or )?GY\b/i),
    handSummon: any(
        summon(String.raw`\(?\bfrom your hand\b`),
        /be Special Summoned \(from your hand\)/i,
        /Special Summon this card[^.;●]*\bor hand\b/i,
        /this card (?:is )?in your hand\b[^.●]*\bSpecial Summon (?:this card|it)\b/i),
    deckSummon: any(summon(String.raw`\bfrom your (?:hand, |hand or |GY or |hand or GY, |GY, )*(?:Main )?Deck\b`)),
    banish: any(/(?<!cannot )\bbanish (?!it when|them when|it at the end|any card sent)/i),
    handEffect: any(
        /\b(?:discard|reveal|show) this card\b[^.●]{0,80}[;:]/i,
        /\b(?:banish|send) this card from your hand\b[^.●]{0,80}[;:]/i,
        /(?:if|while) this card is in your hand\b/i,
        /[:;] (?:You can )?Special Summon (?:both )?this card from your hand/i),
    // The card itself: "Other cards you control cannot be destroyed" protects the rest
    protectedBoss: any(
        /\bcannot target (?:or destroy )?this card with card effects/i,
        /\b(?:this card|it|(?:^|[.●] )) ?cannot be (?:targeted by|destroyed by (?:battle or )?(?:your opponent's )?)(?:your opponent's )?card effects/i,
        /(?:^|[.●] |this card is )unaffected by/i)
};

// Old printings: "Once per turn, you can select 1 ..." with no colon. Not the summoning rules that read the same.
const OLD_ACTIVATION = /(?:^|[,.●] )[Yy]ou can (?!only\b|Special Summon this card \(|Normal Summon\b|Normal Set\b|Tribute Summon\b|Ritual Summon\b|conduct\b|activate\b)/;
// A monster with an effect it activates as a monster, which a monster-effect negation can stop. A Pendulum
// Monster's Pendulum Effect is a Spell's. Card text puts ':' after an activation condition and ';' after a cost
// or target; continuous effects have neither.
function activatesEffect(c) {
    if (!isMonster(c) || /Normal/.test(c.type)) return false;
    let text = c.text;
    if (/Pendulum/.test(c.type)) text = text.includes('[ Monster Effect ]') ? text.slice(text.indexOf('[ Monster Effect ]')) : '';
    text = text.replace(/"[^"]*"/g, '""'); // "Number 39: Utopia"
    return /[:;]/.test(text) || OLD_ACTIVATION.test(text);
}

// key -> does this card of the deck count? (name, kind and text together)
const MATCH = {
    search: c => USES.search(c.text),
    gyEffect: c => USES.gyEffect(c.text),
    gyRevive: c => USES.gyRevive(c.text),
    gyMove: c => USES.gyMove(c.text),
    handSummon: c => USES.handSummon(c.text),
    deckSummon: c => USES.deckSummon(c.text) || isExtra(c),
    banish: c => USES.banish(c.text),
    handEffect: c => isMonster(c) && USES.handEffect(c.text),
    monsterEffect: activatesEffect,
    protectedBoss: c => isMonster(c) && USES.protectedBoss(c.text),
    faceUpBackrow: c => !isMonster(c) && /Continuous|Field|Equip/.test(c.race || ''),
    backrow: c => !isMonster(c) && (/Continuous|Field|Equip/.test(c.race || '') || /Trap/.test(c.type)),
    fieldSpell: c => /Spell/.test(c.type) && c.race === 'Field',
    spell: c => /Spell/.test(c.type),
    swarm: c => isMonster(c) && !isExtra(c) && (USES.handSummon(c.text) || USES.deckSummon(c.text) || USES.gyRevive(c.text)) || isExtra(c)
};
// The pop-up's buttons: which weak spots each one covers, and which of the deck's cards it shows for them
const GROUPS = {
    gy: { keys: ['gyEffect', 'gyRevive', 'gyMove'], cards: c => MATCH.gyEffect(c) || MATCH.gyRevive(c) || MATCH.gyMove(c) },
    summon: { keys: ['swarm', 'handSummon', 'deckSummon'], cards: c => MATCH.swarm(c) },
    search: { keys: ['search'], cards: c => MATCH.search(c) },
    banish: { keys: ['banish'], cards: c => MATCH.banish(c) },
    backrow: { keys: ['backrow', 'faceUpBackrow', 'fieldSpell', 'spell'], cards: c => !isMonster(c) },
    hand: { keys: ['handEffect'], cards: c => MATCH.handEffect(c) },
    monster: { keys: ['monsterEffect'], cards: c => MATCH.monsterEffect(c) },
    boss: { keys: ['protectedBoss'], cards: c => MATCH.protectedBoss(c) },
    type: { keys: ['attribute:', 'race:'], cards: isMonster } // any Type or Attribute key
};
// "attribute:LIGHT", "race:Dragon", "attribute:LIGHT|DARK": monsters of that kind
function matches(key, card) {
    const m = /^(attribute|race):(.+)$/.exec(key);
    if (m) return isMonster(card) && m[2].split('|').includes(card[m[1]]);
    return !!MATCH[key] && MATCH[key](card);
}

// ---------- What an answer stops, read from its official text ----------

const TYPES = 'Aqua|Beast-Warrior|Beast|Cyberse|Dinosaur|Dragon|Fairy|Fiend|Fish|Illusion|Insect|Machine|Plant|Psychic|Pyro|Reptile|Rock|Sea Serpent|Spellcaster|Thunder|Warrior|Winged Beast|Wyrm|Zombie';
const ATTRS = 'LIGHT|DARK|EARTH|WATER|FIRE|WIND';
const STOPS = [
    ['search', /cannot be added from (?:either player's |your opponent's |the )?(?:Main )?Deck|(?:neither player|your opponent) can(?:not)? add cards from (?:their|the) Deck|effect that adds a card\(s\) from the Deck/i],
    ['gyEffect', /activated in (?:your opponent's|the|either player's) GY|activates a card effect in the (?:hand, )?GY|monsters in the GY, cannot activate|(?:card|monster) sent to the GY is banished instead/i],
    ['handEffect', /activates? a card effect in the hand/i],
    ['gyRevive', /Special Summons? a (?:monster|Monster Card)\(s\) from (?:any|the|either) GY/i],
    ['gyMove', /effect[^.]*●[^.]*from the GY/i],
    ['handSummon', /Special Summons? a monster\(s\) from the hand/i],
    ['deckSummon', /Special Summons? a monster\(s\) from the (?:Main )?Deck/i],
    ['banish', /neither player can banish|opponent cannot banish/i],
    ['fieldSpell', /card in a Field Zone/i],
    ['faceUpBackrow', /target 1 face-up Spell\/Trap[^.]*(?:on the field|your opponent controls)|destroy all face-up Spells/i],
    ['backrow', /(?:destroy|return) all (?:Spells and Traps|Spells\/Traps|Spell and Trap Cards)|target 1 Spell\/Trap(?: Card)? (?:on the field|your opponent controls)|opponent's Spells\/Traps/i],
    ['protectedBoss', /Tribut(?:e|ing) (?:\d|as many)[^.]*(?:they control|on the field)|to your opponent's (?:side of the )?field[^.]*Tributing/i]
];
const TRAIT = new RegExp(`(?:banish|destroy|negate|take control of|target)[^.]{0,40}?\\b(?:(${ATTRS})|(${TYPES})(?:-Type)?)(?: or (?:(${ATTRS})|(${TYPES})(?:-Type)?))? monsters?(?: effects activated| (?:your opponent controls|they control|on the field|in either GY|in your opponent's GY))`);
function readStops(card) {
    const text = effectText(card);
    const own = card.name.toLowerCase();
    const named = [...text.matchAll(/"([^"]+)"/g)].some(q => q[1].toLowerCase() !== own);
    const keys = STOPS.filter(([, re]) => re.test(text)).map(([key]) => key);
    const t = !named && TRAIT.exec(text);
    if (t) {
        const attrs = [t[1], t[3]].filter(Boolean), races = [t[2], t[4]].filter(Boolean);
        if (attrs.length) keys.push(`attribute:${attrs.join('|')}`);
        if (races.length) keys.push(`race:${races.join('|')}`);
    }
    return { keys, named };
}

// ---------- Tournament lists ----------

function eventDate(deck) {
    const text = String(deck.deck_description || '').replace(/<[^>]+>/g, ' ');
    const m = /([A-Z][a-z]+ \d{1,2})(?:st|nd|rd|th)?,? (20\d\d)/.exec(text);
    const d = m ? new Date(`${m[1]} ${m[2]} 12:00 UTC`) : null;
    return d && !isNaN(d) ? iso(d) : null;
}

async function newLists(history) {
    const oldest = daysAgo(WEEKS * 7);
    const found = {}; // kept only when every page was read, so a failed run leaves no gap
    for (let page = 0; page < MAX_PAGES; page++) {
        const res = await fetch(DECK_API + page * PAGE, { headers: AGENT, signal: AbortSignal.timeout(45000) });
        if (!res.ok) throw new Error(`${res.status} from getDecks.php`);
        const rows = await res.json();
        if (!Array.isArray(rows) || (rows.length && !('side_deck' in rows[0]))) throw new Error('getDecks.php no longer returns lists with a side_deck');
        if (!rows.length) break;
        let fresh = 0, inWindow = 0;
        rows.forEach(r => {
            const date = eventDate(r);
            if (!date || date < oldest || date > TODAY) return;
            inWindow++;
            if (history[r.deckNum] || found[r.deckNum]) return;
            const side = [...new Set(JSON.parse(r.side_deck || '[]').map(Number))].sort((a, b) => a - b);
            if (!side.length || !/\(TCG\)/.test(r.deck_description)) return;
            found[r.deckNum] = { date, deck: r.deck_name, side };
            fresh++;
        });
        if (!inWindow || (!fresh && page > 1)) break;
        await new Promise(r => setTimeout(r, 1000));
    }
    Object.assign(history, found);
    return Object.keys(found).length;
}

// Order on a page: how well it fits this deck first, then how many players side it now.
// assets/js/side-counters.js sorts by the same rule; change both.
const score = (answer, weak) => weak.fit * (0.55 + Math.min(answer.now, 40) / 90);

// ---------- Admin decisions (Supabase sidecounterreviews) ----------

function supabaseConfig() {
    const text = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'supabase-config.js'), 'utf8');
    const url = /url:\s*'([^']+)'/.exec(text);
    const key = /anonKey:\s*'([^']+)'/.exec(text);
    if (!url || !key) throw new Error('No Supabase url/anonKey in assets/js/supabase-config.js');
    return { url: url[1], key: key[1] };
}

// Every row, 1,000 at a time (Supabase cuts responses at 1,000 rows)
async function allRows(sb, query, order) {
    const out = [];
    for (let offset = 0; ; offset += 1000) {
        const res = await fetch(`${sb.url}/rest/v1/${query}&order=${order}&limit=1000&offset=${offset}`, {
            headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}` },
            signal: AbortSignal.timeout(45000)
        });
        const body = await res.text();
        if (!res.ok) throw Object.assign(new Error(`Supabase ${res.status}: ${body.slice(0, 200)}`), { body });
        const page = JSON.parse(body);
        out.push(...page);
        if (page.length < 1000) return out;
    }
}

// The rows as reviews.json keeps them, for when Supabase can't be read
function savedDecisions() {
    if (!fs.existsSync(REVIEWS_FILE)) return [];
    const saved = readJson(REVIEWS_FILE);
    return [
        ...Object.entries(saved.approved || {}).map(([cardname, r]) => ({ passcode: r.passcode, cardname, status: 'approved', hits: r.hits, note: r.note })),
        ...Object.entries(saved.ignored || {}).map(([cardname, r]) => ({ passcode: r.passcode, cardname, status: 'ignored', reason: r.reason }))
    ];
}

// { rows, live }: live when read from Supabase now (then reviews.json is rewritten from them)
async function readDecisions() {
    if (args.includes('--offline')) return { rows: savedDecisions(), live: false };
    try {
        const rows = await allRows(supabaseConfig(), `${REVIEW_TABLE}?select=passcode,cardname,status,hits,note,reason`, 'passcode.asc');
        return { rows, live: true };
    } catch (error) {
        // PGRST205 / 404: the table doesn't exist yet
        if (/PGRST205|does not exist|Could not find/.test(error.body || error.message)) {
            console.warn('No admin decisions: run scripts/sql/014_side_counter_reviews.sql in the Supabase SQL editor first.');
            return { rows: savedDecisions(), live: false };
        }
        console.warn(`::warning::Admin decisions for Side Deck counters not read (${error.message}). Using reviews.json.`);
        return { rows: savedDecisions(), live: false };
    }
}

// A hit key a decision may use: a weak spot (MATCH), general, or race:/attribute: with real values
function validHit(key) {
    if (key === 'general' || MATCH[key]) return true;
    const m = /^(attribute|race):(.+)$/.exec(key);
    const allowed = m && (m[1] === 'race' ? TYPES : ATTRS).split('|');
    return !!m && m[2].split('|').every(v => allowed.includes(v));
}

// Decision rows -> [{ name, passcode, status, hits, note, reason }], the broken ones left out with a warning
function checkDecisions(rows, byCode, byName) {
    const out = [];
    rows.forEach(r => {
        const code = Number(r.passcode);
        const card = byName.get(String(r.cardname || '').toLowerCase()) || byCode.get(code);
        if (!card) return console.warn(`Admin decision: "${r.cardname}" (${r.passcode}) isn't a card.`);
        const name = byName.has(String(r.cardname || '').toLowerCase()) ? r.cardname : card.name;
        if (r.status === 'ignored') return out.push({ name, passcode: code, status: 'ignored', reason: String(r.reason || '').trim() });
        if (r.status !== 'approved') return;
        const hits = (Array.isArray(r.hits) ? r.hits : []).filter(k => {
            if (validHit(k)) return true;
            console.warn(`Admin decision on ${name}: no weak spot called "${k}".`);
            return false;
        });
        const note = String(r.note || '').trim();
        if (!hits.length || !note) return console.warn(`Admin decision on ${name}: approved without hits or a note, left out.`);
        out.push({ name, passcode: code, status: 'approved', hits, note });
    });
    return out;
}

function formatDecisions(decisions) {
    const sorted = decisions.slice().sort((a, b) => a.name.localeCompare(b.name));
    const approved = Object.fromEntries(sorted.filter(d => d.status === 'approved').map(d => [d.name, { passcode: d.passcode, hits: d.hits, note: d.note }]));
    const ignored = Object.fromEntries(sorted.filter(d => d.status === 'ignored').map(d => [d.name, d.reason ? { passcode: d.passcode, reason: d.reason } : { passcode: d.passcode }]));
    return JSON.stringify({
        _about: 'The admin page\'s Side Deck Counters decisions (Supabase sidecounterreviews), copied by scripts/build-side-deck-counters.js. They override rules.json for these cards. Written by the script: change a decision on the admin page.',
        approved, ignored
    }, null, 1) + '\n';
}

// ---------- Main ----------

async function main() {
    let cards;
    try {
        if (dataFile) cards = readJson(dataFile).data;
        else {
            const res = await fetch(CARD_API, { headers: AGENT });
            if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
            cards = (await res.json()).data;
        }
    } catch (error) {
        console.warn(`Card data unavailable (${error.message}); side-deck-counters left as they were.`);
        return;
    }

    // 1. Tournament lists
    const history = fs.existsSync(HISTORY) ? readJson(HISTORY) : {};
    if (!args.includes('--offline')) {
        try {
            console.log(`${await newLists(history)} new tournament list(s).`);
        } catch (error) {
            console.warn(`::warning::Tournament lists not updated: ${error.message}. Using the saved ones.`);
        }
    }
    Object.keys(history).forEach(id => { if (history[id].date < daysAgo(WEEKS * 7)) delete history[id]; });

    const byCode = new Map(), byName = new Map();
    cards.forEach(c => {
        c.text = effectText(c);
        c.tcg = ((c.misc_info && c.misc_info[0]) || {}).tcg_date || null;
        byName.set(c.name.toLowerCase(), c);
        [c.id, ...(c.card_images || []).map(i => i.id), ...(c.misc_info || []).map(m => m.beta_id)].forEach(id => { if (id && !byCode.has(id)) byCode.set(id, c); });
    });

    // Test decks use official TCG names; a new set's cards can still be filed under another one
    (readJson(path.join(DATA_DIR, 'tcg-card-names.json')).cards || []).forEach(t => {
        const c = byCode.get(t.passcode) || byCode.get(t.prerelease);
        if (c && !byName.has(t.name.toLowerCase())) byName.set(t.name.toLowerCase(), Object.assign({}, c, { name: t.name }));
    });

    // Counted back from the newest event, so a quiet week doesn't empty "now"
    const dates = Object.values(history).map(l => l.date).sort();
    const newest = dates[dates.length - 1] || TODAY;
    const split = iso(new Date(new Date(newest).getTime() - NOW_WEEKS * 7 * 86400000));
    const now = { lists: 0, cards: new Map() }, before = { lists: 0, cards: new Map() };
    Object.values(history).forEach(l => {
        const period = l.date > split ? now : before;
        period.lists++;
        new Set(l.side.map(id => byCode.get(id)).filter(Boolean)).forEach(c => {
            if (!period.cards.has(c.name)) period.cards.set(c.name, { lists: 0, decks: new Set() });
            const row = period.cards.get(c.name);
            row.lists++;
            row.decks.add(l.deck);
        });
    });
    const share = (period, name) => (period.lists ? Math.round(100 * ((period.cards.get(name) || {}).lists || 0) / period.lists) : 0);

    // 2. The pool: admin decisions over rules.json over the builder's own reading
    const forbidden = new Set((readJson(path.join(DATA_DIR, 'banlist.json')).tcg.forbidden || []).map(n => n.toLowerCase()));
    const rules = readJson(path.join(OUT_DIR, 'rules.json'));
    const decided = await readDecisions();
    const decisions = checkDecisions(decided.rows, byCode, byName);
    const ruleCards = new Map(Object.entries(rules.cards).map(([name, rule]) => [name.toLowerCase(), Object.assign({ name, from: 'rules.json' }, rule)]));
    const ignoreList = new Map(Object.entries(rules.ignore || {}).map(([name, why]) => [name.toLowerCase(), why]));
    decisions.forEach(d => {
        const key = d.name.toLowerCase();
        if (d.status === 'approved') {
            ruleCards.set(key, { name: d.name, from: 'Admin decision', hits: d.hits, note: d.note });
            ignoreList.delete(key);
        } else {
            ruleCards.delete(key);
            ignoreList.set(key, d.reason);
        }
    });
    const legal = c => c.tcg && c.tcg <= TODAY && !forbidden.has(c.name.toLowerCase()) && !/Token|Skill/.test(c.type);
    const pool = [], candidates = [];
    const entry = (c, hits, note, auto) => {
        const e = { name: c.name, passcode: c.id, kind: isMonster(c) ? 'Monster' : /Trap/.test(c.type) ? 'Trap' : 'Spell', hits, note, now: share(now, c.name), before: share(before, c.name), tcg: c.tcg };
        if (c.tcg > daysAgo(NEW_DAYS)) e.isNew = true;
        if (auto) e.auto = true;
        return e;
    };
    // What the admin page shows for each kind of candidate
    const WHY = {
        unclear: 'sided, but its text doesn\'t say clearly what it stops',
        named: 'sided, but its text names another card, so it may only work with one archetype',
        type: 'sided, but it only hits one Type or Attribute',
        new: 'new release that reads like an answer, not sided yet'
    };
    const candidate = (c, kind, hits, row) => Object.assign(
        { name: c.name, passcode: c.id, kind, why: WHY[kind], hits },
        row ? { lists: row.lists, decks: row.decks.size } : {},
        { share: share(now, c.name), tcg: c.tcg, text: c.desc });
    ruleCards.forEach(rule => {
        const c = byName.get(rule.name.toLowerCase());
        if (!c) return console.warn(`${rule.from}: "${rule.name}" isn't a card name.`);
        if (legal(c)) pool.push(entry(c, rule.hits, rule.note, false));
    });
    now.cards.forEach((row, name) => {
        const c = byName.get(name.toLowerCase());
        if (ruleCards.has(name.toLowerCase()) || ignoreList.has(name.toLowerCase()) || !legal(c)) return;
        if (row.lists < MIN_LISTS || row.decks.size < MIN_DECKS) return;
        const stops = readStops(c);
        const keys = stops.keys.filter(k => !k.includes(':'));
        // Naming another card: it may need its own archetype, so a person decides
        if (stops.named) candidates.push(candidate(c, 'named', stops.keys, row));
        else if (keys.length) pool.push(entry(c, keys, null, true));
        else if (stops.keys.length) candidates.push(candidate(c, 'type', stops.keys, row));
        else candidates.push(candidate(c, 'unclear', [], row));
    });
    cards.forEach(c => {
        if (!legal(c) || isExtra(c) || c.tcg <= daysAgo(NEW_DAYS) || ignoreList.has(c.name.toLowerCase()) || ruleCards.has(c.name.toLowerCase())
            || pool.some(p => p.name === c.name) || candidates.some(x => x.name === c.name)) return;
        const { keys, named } = readStops(c);
        if (keys.length && !named && !c.archetype) candidates.push(candidate(c, 'new', keys, null));
    });
    pool.sort((a, b) => b.now - a.now || a.name.localeCompare(b.name));
    candidates.sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));

    // 3. Every test deck against the pool
    const index = readJson(path.join(DECK_DIR, 'index.json'));
    // Every weak spot, also ones no answer uses today, so a new answer doesn't rewrite the deck files
    const keys = [...new Set([...Object.keys(MATCH), ...[...ruleCards.values()].flatMap(c => c.hits)])].filter(k => k !== 'general');
    keys.filter(k => !k.includes(':') && !MATCH[k]).forEach(k => console.warn(`rules.json: no weak spot called "${k}".`));
    const decks = [...new Set(Object.values(index))].map(file => {
        const list = readJson(path.join(DECK_DIR, file));
        const rows = [...(list.main || []), ...(list.extra || [])].map(r => (Array.isArray(r) ? { name: r[0], count: r[1] } : r));
        const own = rows.map(r => ({ count: r.count || 1, card: byName.get(r.name.toLowerCase()) })).filter(r => r.card);
        const total = own.reduce((s, r) => s + r.count, 0);
        const monsters = own.filter(r => isMonster(r.card)).reduce((s, r) => s + r.count, 0);
        const use = {};
        keys.forEach(key => {
            const hit = own.filter(r => matches(key, r.card));
            const copies = hit.reduce((s, r) => s + r.count, 0);
            const of = key.includes(':') ? monsters : total;
            // Most copies first; Main Deck before Extra Deck
            hit.sort((a, b) => isExtra(a.card) - isExtra(b.card) || b.count - a.count);
            use[key] = { copies, rate: of ? copies / of : 0, cards: hit.map(r => r.card.name) };
        });
        return { file, archetype: list.archetype, use, own };
    });
    // Share of the other decks that lean on it less
    const ranks = Object.fromEntries(keys.map(key => [key, decks.map(d => d.use[key].rate).sort((a, b) => a - b)]));
    const round5 = n => Math.min(100, Math.round(n / 5) * 5);
    const fit = (key, { rate, copies }) => {
        const field = key === 'fieldSpell';
        if (!copies || (copies < MIN_COPIES && !field)) return 0;
        // One Type or Attribute: how much of the deck it is, as most decks have none of it
        if (key.includes(':')) return rate >= 0.5 ? round5(100 * rate) : 0;
        const sorted = ranks[key];
        let below = 0;
        while (below < sorted.length && sorted[below] < rate) below++;
        const pct = round5(100 * below / sorted.length);
        return copies < (field ? MIN_COPIES : FEW_COPIES) ? Math.min(pct, FEW_FIT) : pct;
    };

    let changed = 0;
    for (const deck of decks) {
        const weak = {};
        keys.map(key => ({ key, fit: fit(key, deck.use[key]) })).filter(k => k.fit >= MIN_FIT)
            .sort((a, b) => b.fit - a.fit || a.key.localeCompare(b.key))
            .forEach(({ key, fit: f }) => { weak[key] = { fit: f, copies: deck.use[key].copies, cards: deck.use[key].cards, total: deck.use[key].cards.length }; });
        if (ONLY) {
            if (![deck.archetype, deck.file].some(n => n.toLowerCase() === ONLY.toLowerCase())) continue;
            console.log(deck.archetype);
            pool.map(p => ({ p, hit: p.hits.filter(k => weak[k]).sort((a, b) => weak[b].fit - weak[a].fit)[0] })).filter(x => x.hit)
                .sort((a, b) => score(b.p, weak[b.hit]) - score(a.p, weak[a.hit]))
                .forEach(({ p, hit }) => console.log(`  ${String(weak[hit].fit).padStart(3)}  ${p.name} (${p.now}%, was ${p.before}%)  ${hit} x${weak[hit].copies}: ${weak[hit].cards.slice(0, 6).join(', ')}${weak[hit].total > 6 ? ` +${weak[hit].total - 6}` : ''}`));
            continue;
        }
        const cardList = [];
        const number = name => {
            let i = cardList.findIndex(c => c[0] === name);
            if (i < 0) i = cardList.push([name, byName.get(name.toLowerCase()).id]) - 1;
            return i;
        };
        const weakRows = Object.entries(weak).map(([k, w]) => `  ${JSON.stringify(k)}: ${JSON.stringify({ fit: w.fit, total: w.total, cards: w.cards.slice(0, 4).map(number) })}`);
        const groupRows = Object.entries(GROUPS)
            .filter(([, g]) => Object.keys(weak).some(k => g.keys.some(key => k === key || (key.endsWith(':') && k.startsWith(key)))))
            .map(([id, g]) => {
                const hit = deck.own.filter(r => g.cards(r.card)).sort((x, y) => isExtra(x.card) - isExtra(y.card) || y.count - x.count).map(r => r.card.name);
                return `  ${JSON.stringify(id)}: ${JSON.stringify({ total: hit.length, cards: hit.slice(0, 6).map(number) })}`;
            });
        const text = `{\n "archetype": ${JSON.stringify(deck.archetype)},\n "cards": ${JSON.stringify(cardList)},\n "weak": {\n${weakRows.join(',\n')}\n },\n "groups": {\n${groupRows.join(',\n')}\n }\n}\n`;
        if (writeIfChanged(path.join(DECKS_DIR, deck.file), text)) changed++;
    }
    if (ONLY) return;
    // A test deck that was renamed or removed
    const current = new Set(decks.map(d => d.file));
    fs.readdirSync(DECKS_DIR).filter(f => !current.has(f)).forEach(f => fs.unlinkSync(path.join(DECKS_DIR, f)));

    const groups = Object.fromEntries(Object.entries(GROUPS).map(([id, g]) => [id, g.keys]));

    writeIfChanged(path.join(OUT_DIR, 'pool.json'), JSON.stringify({ newest, lists: now.lists, weeks: NOW_WEEKS, groups, cards: pool }, null, 1) + '\n');
    writeIfChanged(path.join(OUT_DIR, 'candidates.json'), JSON.stringify({ candidates }, null, 1) + '\n');
    if (decided.live) writeIfChanged(REVIEWS_FILE, formatDecisions(decisions));
    const sorted = Object.keys(history).sort((a, b) => a - b);
    writeIfChanged(HISTORY, `{\n${sorted.map(id => `"${id}":${JSON.stringify(history[id])}`).join(',\n')}\n}\n`);
    console.log(`${pool.length} answers in the pool (${pool.filter(p => p.auto).length} added by themselves, ${pool.filter(p => p.isNew).length} new), ` +
        `${changed} of ${decks.length} deck files changed, ${candidates.length} to look at, ${decisions.length} admin decision(s) applied. Based on ${now.lists} Side Decks up to ${newest}.`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
