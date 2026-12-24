/**
 * decklist.js — "Test Deck": one pure build per archetype, shared by every page.
 *
 * Data (assets/data/decklists/):
 *   <archetype>.json  the archetype's own cards, plus named exceptions (allow)
 *   packages.json     generic staples shared by every list, in priority order
 *   index.json        archetype -> file; written by scripts/check-decklists.js
 *   profiles.json     file -> its Main Deck monsters by Level/Attribute/Type; same script
 *   packages.generated.json  Extra Deck packages for "auto" fill, rebuilt weekly
 *                     by scripts/build-extra-packages.js
 * The "Draw a hand" report has no data file per list: it reads what each card
 * does from the card database when the list opens (handRoles below), and
 * simulates 10,000 hands with it. Only the
 * curated combo lines are built: assets/data/combo-openings.json, by
 * scripts/build-combo-openings.js. scripts/verify-hand-report.js checks both.
 *
 * A list is its own cards topped up to 40 (and 15) from the staples packages it
 * names. assemble() applies the current banlist as it goes: a Forbidden or
 * Limited staple is skipped and the next one moves up, so a banlist day needs
 * no edits; an archetype card over its new limit is cut and the list says it
 * needs a review. scripts/check-decklists.js runs this same assemble() in Node,
 * so the page and the checker always agree on what the list is.
 *
 * A deck file (see lunalight.json):
 *   archetype  the name the page passes to CardLoader.renderDeckResourcesCompact
 *   aliases    other page names that open this same list, when two pages cover one deck
 *   title, summary
 *              summary is a string, or an array of lead strings and
 *              { title, text | steps | points } sections (see sphinx.json)
 *   status     "draft" until someone has played it, then "reviewed"
 *   reviewed   ISO date; the checker reports archetype cards released after it
 *   match      name fragments that make a card the archetype's own (default: archetype)
 *   allow      { card: reason } for outside cards a pure build still runs
 *   exclude    { card: reason } for staples this deck should never be topped up with
 *   combos     combo JSON files (relative to assets/data/) whose cards the list must run
 *   main/extra [name, count, role] rows; the role is the hover text
 *   fill       { main: [...], extra: [...] } packages to top up from, in order;
 *              { package, max } caps how many cards one package may add;
 *              "auto" picks from packages.generated.json what the list's
 *              profile (profiles.json) can reach: see autoSpecs()
 *   smallWorld { starters: { add: [...], remove: [...], addMatching: [...] }, note } corrects the
 *              starters that scripts/build-small-world-scores.js finds from the card database
 *              (the hand report's Starter chips follow the same corrections)
 *              (optional; addMatching takes name fragments, any case: "lswarm" counts every Evilswarm)
 * After adding or editing one, run: node scripts/check-decklists.js
 *
 * card-loader.js loads this file on demand: for archetypes in index.json the
 * Decks menu in the Deck Resources bar gets a "Test deck" entry, and the first
 * click loads this file and opens the list in a dialog. While it's open the URL
 * ends in #test-deck, so the link can be shared; card-loader opens the dialog
 * when a page loads with that hash.
 *
 * tournament-tops.js loads it too, for the hand, the simulated hands and the
 * exports of the featured tournament list (attachTools, handPanelHtml,
 * loadTournamentRoles).
 */
(function (root, factory) {
    const api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.DeckList = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
    'use strict';

    const SIZE = { main: 40, extra: 15 };
    const MAIN_MAX = 60;
    const LIMITS = { Forbidden: 0, Limited: 1, 'Semi-Limited': 2 };

    // ------------------------------------------------------------------
    // List assembly and export (shared with scripts/check-decklists.js)
    // ------------------------------------------------------------------

    // banlist.json -> { lowercased name: 'Forbidden' | 'Limited' | 'Semi-Limited' }.
    // Mirrors card-loader's loadBanlistData, including a scheduled nextBanlist.
    function banMapFromJson(json, format = 'tcg', now = new Date()) {
        let list = json && json[format];
        const next = json && json.nextBanlist;
        if (next && next.effectiveDate && next[format] && now >= new Date(next.effectiveDate)) list = next[format];
        const map = {};
        if (!list) return map;
        [['forbidden', 'Forbidden'], ['limited', 'Limited'], ['semiLimited', 'Semi-Limited']].forEach(([key, status]) => {
            (list[key] || []).forEach(name => { map[name.toLowerCase()] = status; });
        });
        return map;
    }

    function banStatus(name, banMap) {
        return (banMap && banMap[name.toLowerCase()]) || null;
    }

    // A card is the archetype's own when its name has one of the deck's "match"
    // strings in it (default: the archetype name). Names, not the API's archetype
    // field, decide this: that field misses cards the archetype counts as its own.
    function ownMatcher(deck) {
        const patterns = (deck.match && deck.match.length ? deck.match : [deck.archetype]).filter(Boolean).map(p => p.toLowerCase());
        return name => patterns.some(p => name.toLowerCase().includes(p));
    }

    function copyLimit(name, banMap) {
        const status = banStatus(name, banMap);
        return status in LIMITS ? LIMITS[status] : 3;
    }

    // ------------------------------------------------------------------
    // "auto" Extra Deck fill: packages.generated.json + profiles.json
    // ------------------------------------------------------------------

    const ATTRIBUTE = /^(DARK|LIGHT|EARTH|WATER|FIRE|WIND|DIVINE)$/;
    const SUMMON_KIND = /^(xyz|synchro|fusion|link)$/;
    const TYPES = new Set(['Aqua', 'Beast', 'Beast-Warrior', 'Creator God', 'Cyberse', 'Dinosaur', 'Divine-Beast', 'Dragon', 'Fairy', 'Fiend', 'Fish',
        'Illusion', 'Insect', 'Machine', 'Plant', 'Psychic', 'Pyro', 'Reptile', 'Rock', 'Sea Serpent', 'Spellcaster', 'Thunder', 'Warrior',
        'Winged Beast', 'Wyrm', 'Zombie']);

    // The Extra Deck lock in a card's text, as "WIND", "Dragon", "xyz",
    // "WIND+synchro", or "own" for an archetype-only lock; null if none.
    function extraLock(desc) {
        const m = desc.match(/cannot Special Summon (?:any )?monsters? from the Extra Deck[^.]*?, except ([^.;]+?) monsters?\b/i)
            || desc.match(/cannot Special Summon (?:any )?monsters?(?: for the rest of this turn)?, except ([^.;]+?) monsters?\b/i);
        if (!m) return null;
        const clause = m[1];
        if (clause.includes('"')) return 'own';
        const parts = [];
        const attribute = clause.match(/\b(DARK|LIGHT|EARTH|WATER|FIRE|WIND)\b/);
        if (attribute) parts.push(attribute[1]);
        const kind = clause.match(/\b(Xyz|Synchro|Fusion|Link)\b/);
        if (kind) parts.push(kind[1].toLowerCase());
        const type = [...TYPES].find(t => new RegExp(`\\b${t}(?:-Type)?\\b`).test(clause) && !(t === 'Beast' && /Beast-|Winged Beast|Divine-Beast/.test(clause)));
        if (type) parts.push(type);
        return parts.length ? parts.join('+') : null;
    }

    /**
     * What a list's Main Deck monsters add up to: counts by Level, Attribute and
     * Type, its Tuners, and the Extra Deck locks that 3+ copies carry.
     * scripts/check-decklists.js writes one per list to profiles.json.
     * @param info name -> { type, level, attribute, race, desc } or null
     */
    function deckProfile(rows, info) {
        const p = {
            monsters: 0, levels: {}, attributes: {}, types: {}, levelWith: {},
            tuners: { count: 0, levels: {}, with: {} }, nonTunerLevels: {}, locks: [],
            hasField: false, rituals: 0, normalLow: 0, psychicLow: 0, spells: 0, traps: 0
        };
        const bump = (obj, key, n) => { obj[key] = (obj[key] || 0) + n; };
        const lockCopies = {};
        rows.forEach(raw => {
            const { name, count } = readRow(raw);
            const card = info(name);
            if (!card) return;
            const lock = extraLock(card.desc || '');
            if (lock) bump(lockCopies, lock, count);
            if (/Spell/.test(card.type)) {
                p.spells += count;
                if (card.race === 'Field') p.hasField = true;
                if (card.race === 'Ritual') p.rituals += count;
                return;
            }
            if (/Trap/.test(card.type)) {
                p.traps += count;
                return;
            }
            if (!/Monster/.test(card.type) || /Fusion|Synchro|XYZ|Link/.test(card.type)) return;
            if (/Ritual/.test(card.type)) p.rituals += count;
            if (/Normal Monster|Normal Tuner/i.test(card.type) && card.level && card.level <= 4) {
                p.normalLow += count;
            }
            if (card.race === 'Psychic' && card.level && card.level <= 3) {
                p.psychicLow += count;
            }
            const traits = [card.attribute, card.race].filter(Boolean);
            p.monsters += count;
            if (card.attribute) bump(p.attributes, card.attribute, count);
            if (card.race) bump(p.types, card.race, count);
            if (!card.level) return;
            bump(p.levels, card.level, count);
            p.levelWith[card.level] = p.levelWith[card.level] || {};
            traits.forEach(t => bump(p.levelWith[card.level], t, count));
            if (/Tuner/.test(card.type)) {
                p.tuners.count += count;
                bump(p.tuners.levels, card.level, count);
                traits.forEach(t => bump(p.tuners.with, t, count));
            } else {
                bump(p.nonTunerLevels, card.level, count);
            }
        });
        p.locks = Object.entries(lockCopies).filter(([, n]) => n >= 3).map(([lock]) => lock).sort();
        return p;
    }

    // Synchro Level -> how readily a Tuner plus one or two non-Tuners reach it.
    function synchroWeights(profile) {
        const weights = {};
        const tuners = Object.entries(profile.tuners.levels).map(([l, n]) => [Number(l), n]);
        const others = Object.entries(profile.nonTunerLevels).map(([l, n]) => [Number(l), n]);
        tuners.forEach(([t, tn]) => others.forEach(([a, an], i) => {
            weights[t + a] = (weights[t + a] || 0) + tn * an;
            others.slice(i).forEach(([b, bn]) => {
                if (a === b && an < 2) return;
                weights[t + a + b] = (weights[t + a + b] || 0) + tn * Math.min(an, bn) / 4;
            });
        }));
        return weights;
    }

    // Generated rows carry attribute, race and kind, so a lock can filter them.
    function lockFilter(locks) {
        if (!locks || !locks.length) return null;
        return raw => locks.every(lock => lock.split('+').every(part =>
            part === 'own' ? false
                : ATTRIBUTE.test(part) ? raw.attribute === part
                    : SUMMON_KIND.test(part) ? raw.kind === part
                        : raw.race === part));
    }

    /**
     * "auto" -> the generated packages a list's profile can reach, most specific
     * first: Links for its main Attribute or Type, Xyz for its Levels, Synchros
     * when it runs Tuners, then generic Links, then the hand-picked "links"
     * package so the Extra Deck always reaches 15.
     */
    function autoSpecs(packages, profile) {
        const fallback = [{ package: 'links', last: true }];
        if (!profile) return fallback;
        const accept = lockFilter(profile.locks);
        const has = key => (profile.attributes[key] || 0) + (profile.types[key] || 0);
        const synchro = synchroWeights(profile);
        const easiest = new Set(Object.entries(synchro).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([level]) => Number(level)));
        const specs = [];
        Object.entries(packages || {}).forEach(([id, pkg]) => {
            const needs = pkg.auto && pkg.zone === 'extra' ? pkg.auto.needs || {} : null;
            if (!needs) return;
            if (needs.has) {
                if (has(needs.has) < needs.min) return;
                specs.push({ package: id, max: 1, tier: 0, score: has(needs.has) });
            } else if (needs.level) {
                const count = needs.with ? ((profile.levelWith[needs.level] || {})[needs.with] || 0) : (profile.levels[needs.level] || 0);
                if (count < needs.min) return;
                specs.push({ package: id, max: needs.with || count < 8 ? 2 : 3, tier: needs.with ? 1 : 2, score: count });
            } else if (needs.synchro) {
                if (profile.tuners.count < 2 || !easiest.has(needs.synchro)) return;
                if (needs.tuner && !profile.tuners.with[needs.tuner]) return;
                if (needs.nonTuner && has(needs.nonTuner) - (profile.tuners.with[needs.nonTuner] || 0) < 2) return;
                specs.push({ package: id, max: 2, tier: needs.tuner || needs.nonTuner ? 3 : 4, score: synchro[needs.synchro] });
            } else if (needs.link) {
                specs.push({ package: id, max: { 2: 4, 3: 2 }[needs.link] || 2, tier: 4 + needs.link, score: 0 });
            }
        });
        return specs
            .sort((a, b) => a.tier - b.tier || b.score - a.score || a.package.localeCompare(b.package))
            .map(({ package: id, max }) => ({ package: id, max, accept }))
            .concat(fallback);
    }

    /**
     * "auto" or "staple-spells" in Main Deck -> tailored spell packages
     * that a list's profile qualifies for (such as typal searchers, Field Spell
     * searchers, Level-specific draw spells, and specialized Pots), followed by
     * the generic staple-spells.
     */
    function autoSpellSpecs(packages, profile, deck) {
        const arch = ((deck && deck.archetype) || '').toLowerCase();
        const extraCount = ((deck && deck.extra) || []).reduce((s, r) => s + readRow(r).count, 0);

        // Pot determination:
        // 1. Pot of Duality: Tribute/Normal summon archetypes, or decks with 0 Extra Deck and 0 Rituals
        const isDualityArch = ['floowandereeze', 'true draco', 'yosenju', 'monarch', 'barrier statue', 'morganite'].some(a => arch.includes(a));
        const isNoExtraDeck = extraCount === 0 && (!profile || (profile.rituals || 0) === 0) && !arch.includes('kaiju');
        const wantsDuality = isDualityArch || isNoExtraDeck;

        // 2. Pot of Extravagance: Trap-heavy control decks (win via backrow, Extra Deck is pure fodder)
        const isTrapControl = profile && (profile.traps || 0) >= 8 && (profile.monsters || 0) <= 16 && !arch.includes('phantom knights');
        const wantsExtravagance = !wantsDuality && isTrapControl;

        // 3. Pot of Desires: High 3-of redundancy / banish synergy
        const isDesiresArch = ['swordsoul', 'tenyi', 'virtual world', 'gren maju'].some(a => arch.includes(a));
        const wantsDesires = !wantsDuality && !wantsExtravagance && isDesiresArch;

        let potPackage = null;
        if (wantsDuality) potPackage = 'pot-duality';
        else if (wantsExtravagance) potPackage = 'pot-extravagance';
        else if (wantsDesires) potPackage = 'pot-desires';

        // If a specialized pot was selected, exclude Pot of Prosperity from the fallback
        const fallback = potPackage
            ? [{ package: 'staple-spells', accept: raw => readRow(raw).name !== 'Pot of Prosperity' }]
            : [{ package: 'staple-spells' }];

        if (!profile) return fallback;
        const specs = [];
        Object.entries(packages || {}).forEach(([id, pkg]) => {
            const needs = pkg.auto && pkg.zone === 'main' ? pkg.auto.needs || {} : null;
            if (!needs) return;
            if (needs.type) {
                let count = 0;
                if (needs.maxLevel) {
                    for (let lvl = 1; lvl <= needs.maxLevel; lvl++) {
                        const lvlData = (profile.levelWith && (profile.levelWith[String(lvl)] || profile.levelWith[lvl])) || null;
                        if (lvlData && lvlData[needs.type]) count += lvlData[needs.type];
                    }
                } else {
                    count = (profile.types && profile.types[needs.type]) || 0;
                }
                if (count < (needs.min || 3)) return;
                specs.push({ package: id, max: needs.max || 1, tier: 0, score: count });
            } else if (needs.psychicLow) {
                const count = profile.psychicLow || 0;
                if (count < (needs.min || 3)) return;
                specs.push({ package: id, max: needs.max || 2, tier: 1, score: count });
            } else if (needs.normalLow) {
                const count = profile.normalLow || 0;
                if (count < (needs.min || 3)) return;
                specs.push({ package: id, max: needs.max || 2, tier: 1, score: count });
            } else if (needs.hasField) {
                if (!profile.hasField) return;
                specs.push({ package: id, max: needs.max || 1, tier: 2, score: 10 });
            } else if (needs.ritual) {
                const count = profile.rituals || 0;
                if (count < (needs.min || 3)) return;
                specs.push({ package: id, max: needs.max || 2, tier: 3, score: count });
            } else if (needs.attribute) {
                const count = (profile.attributes && profile.attributes[needs.attribute]) || 0;
                if (count < (needs.min || 10)) return;
                specs.push({ package: id, max: needs.max || 2, tier: 4, score: count });
            } else if (needs.level) {
                const count = (profile.levels && profile.levels[needs.level]) || 0;
                if (count < (needs.min || 5)) return;
                const tier = needs.level === 1 ? 1 : 4;
                specs.push({ package: id, max: needs.max || 1, tier, score: count });
            }
        });

        if (potPackage && packages && packages[potPackage]) {
            specs.push({ package: potPackage, max: 2, tier: 5, score: 50 });
        }

        return specs
            .sort((a, b) => a.tier - b.tier || b.score - a.score || a.package.localeCompare(b.package))
            .map(({ package: id, max }) => ({ package: id, max }))
            .concat(fallback);
    }

    // Deck and package rows are written as [name, count, note].
    function readRow(entry) {
        return Array.isArray(entry)
            ? { name: entry[0], count: entry[1], note: entry[2] || '' }
            : { name: entry.name, count: entry.count, note: entry.note || '' };
    }

    /**
     * The playable list: the deck's own cards (capped by the banlist), then each
     * fill package in order until the Main Deck reaches 40 and the Extra Deck 15.
     * A staple the deck already runs counts toward that staple's copies.
     * @returns {{ main: Entry[], extra: Entry[], issues: Issue[] }}
     *   Entry: { name, count, note, source: 'core' | 'staple', pkg? }
     *   Issue: { level: 'review' | 'error' | 'warn', card?, message }
     */
    function assemble(deck, packages, banMap, profile) {
        const zones = { main: [], extra: [] };
        const copies = new Map();
        const issues = [];
        const excluded = new Set(Object.keys(deck.exclude || {}).map(n => n.toLowerCase()));
        const size = zone => zones[zone].reduce((sum, e) => sum + e.count, 0);

        function add(zone, entry) {
            const key = entry.name.toLowerCase();
            copies.set(key, (copies.get(key) || 0) + entry.count);
            const existing = zones[zone].find(e => e.name.toLowerCase() === key);
            if (existing) existing.count += entry.count;
            else zones[zone].push(entry);
        }

        for (const zone of ['main', 'extra']) {
            for (const raw of deck[zone] || []) {
                const { name, count: wanted, note } = readRow(raw);
                const status = banStatus(name, banMap);
                const keep = Math.max(0, Math.min(wanted, copyLimit(name, banMap) - (copies.get(name.toLowerCase()) || 0)));
                if (keep < wanted && status) {
                    issues.push({
                        level: 'review', card: name,
                        message: keep === 0
                            ? `${name} is now ${status}, so it was taken out.`
                            : `${name} is now ${status}, so it was cut from ${wanted} to ${keep}.`
                    });
                } else if (keep < wanted) {
                    issues.push({ level: 'error', card: name, message: `${name} is listed more than 3 times.` });
                }
                if (keep > 0) add(zone, { name, count: keep, note, source: 'core' });
            }
        }

        // Two passes: the deck's own caps first ({ package, max }), then, if the
        // banlist has cut so much that the deck is still short, the same packages
        // without caps, so a list stays at 40 without anyone touching it. A
        // "last" package (auto's fallback) only fills what both passes left.
        for (const zone of ['main', 'extra']) {
            const specs = ((deck.fill && deck.fill[zone]) || [])
                .map(spec => (typeof spec === 'string' ? { package: spec } : spec))
                .flatMap(spec => {
                    if (zone === 'extra' && spec.package === 'auto') return autoSpecs(packages, profile);
                    if (zone === 'main' && (spec.package === 'auto' || (spec.package === 'staple-spells' && spec.max === undefined))) {
                        return autoSpellSpecs(packages, profile, deck);
                    }
                    return [spec];
                });
            const regular = specs.filter(s => !s.last);
            const ordered = [...regular.map(s => [1, s]), ...regular.map(s => [2, s]), ...specs.filter(s => s.last).map(s => [2, s])];
            for (const [pass, spec] of ordered) {
                const pkgName = spec.package;
                const pkg = packages && packages[pkgName];
                if (!pkg) {
                    if (pass === 1) issues.push({ level: 'error', message: `There's no staples package called "${pkgName}".` });
                    continue;
                }
                if (pkg.zone && pkg.zone !== zone) {
                    if (pass === 1) issues.push({ level: 'error', message: `The "${pkgName}" package is for the ${pkg.zone === 'main' ? 'Main' : 'Extra'} Deck.` });
                    continue;
                }
                let budget = pass === 1 && spec.max !== undefined ? spec.max : Infinity;
                for (const raw of pkg.cards || []) {
                    const room = Math.min(SIZE[zone] - size(zone), budget);
                    if (room <= 0) break;
                    const { name, count: wanted, note } = readRow(raw);
                    const key = name.toLowerCase();
                    if (excluded.has(key) || (spec.accept && !spec.accept(raw))) continue;
                    const take = Math.min(Math.min(wanted, copyLimit(name, banMap)) - (copies.get(key) || 0), room);
                    if (take > 0) {
                        add(zone, { name, count: take, note, source: 'staple', pkg: pkgName });
                        budget -= take;
                    }
                }
            }
        }

        const main = size('main');
        const extra = size('extra');
        if (main < SIZE.main) issues.push({ level: 'error', message: `The Main Deck has ${main} cards and needs at least 40. Add cards or another staples package.` });
        if (main > MAIN_MAX) issues.push({ level: 'error', message: `The Main Deck has ${main} cards; 60 is the most allowed.` });
        // Every test deck runs a full Extra Deck, so a short one is an error too.
        if (extra < SIZE.extra) issues.push({ level: 'error', message: `The Extra Deck has ${extra} cards and needs exactly 15. Add cards or another staples package.` });
        if (extra > SIZE.extra) issues.push({ level: 'error', message: `The Extra Deck has ${extra} cards; 15 is the most allowed.` });
        return { main: zones.main, extra: zones.extra, issues };
    }

    function expand(entries) {
        return entries.flatMap(e => Array(e.count).fill(e.name));
    }

    // The exports also take a Side Deck (list.side): test decks have none, tournament lists do.
    function toYdk(list, idOf, title, author = 'ArcheType Nexus') {
        const ids = zone => expand(list[zone] || []).map(idOf);
        return [`#created by ${author}: ${title}`, '#main', ...ids('main'), '#extra', ...ids('extra'), '!side', ...ids('side'), ''].join('\n');
    }

    function base64(bytes) {
        if (typeof btoa === 'function') {
            let binary = '';
            bytes.forEach(b => { binary += String.fromCharCode(b); });
            return btoa(binary);
        }
        return Buffer.from(bytes).toString('base64');
    }

    // ydke:// is each section's passcodes as little-endian uint32s, base64'd.
    function passcodesBase64(ids) {
        const bytes = new Uint8Array(ids.length * 4);
        const view = new DataView(bytes.buffer);
        ids.forEach((id, i) => view.setUint32(i * 4, Number(id), true));
        return base64(bytes);
    }

    function toYdke(list, idOf) {
        const ids = zone => expand(list[zone] || []).map(idOf);
        return `ydke://${passcodesBase64(ids('main'))}!${passcodesBase64(ids('extra'))}!${passcodesBase64(ids('side'))}!`;
    }

    // groups: [{ label, entries }] for the Main Deck; the Extra and Side Deck are one block each.
    function toText(list, title, groups) {
        const block = entries => entries.map(e => `${e.count} ${e.name}`);
        const total = entries => entries.reduce((s, e) => s + e.count, 0);
        const lines = [title, ''];
        (groups || [{ label: 'Main Deck', entries: list.main }]).forEach(g => {
            if (!g.entries.length) return;
            lines.push(`${g.label} (${total(g.entries)})`, ...block(g.entries), '');
        });
        lines.push(`Extra Deck (${total(list.extra)})`, ...block(list.extra));
        if (list.side && list.side.length) lines.push('', `Side Deck (${total(list.side)})`, ...block(list.side));
        return lines.join('\n');
    }

    function hasLinkVal(v) {
        return v !== null && v !== undefined && v !== '' && Number.isFinite(+v) && +v > 0;
    }

    function hasScaleVal(v) {
        return v !== null && v !== undefined && v !== '' && Number.isFinite(+v) && +v >= 0;
    }

    function isLinkCard(rec, type, pkg) {
        const t = String(type || (rec && (rec.type || rec.cardtype)) || '');
        if (/\blink\b/i.test(t)) return true;
        if (rec && (hasLinkVal(rec.linkval) || hasLinkVal(rec.link))) return true;
        if (pkg && /^(?:auto-link.*|links)$/i.test(pkg)) return true;
        return false;
    }

    function isPendulumCard(rec, type) {
        const t = String(type || (rec && (rec.type || rec.cardtype)) || '');
        if (/pendulum/i.test(t)) return true;
        if (rec && (hasScaleVal(rec.scale) || hasScaleVal(rec.pendulumscale))) return true;
        return false;
    }

    /**
     * Verify whether a decklist is legal in the Genesys format:
     * - Points budget: Total points must not exceed 100 points.
     * - Forbidden mechanics: No Link Monsters, no Pendulum Monsters.
     *
     * @param {{ main: Entry[], extra: Entry[], issues?: Issue[] }} list
     * @param {function(string): (Object|null)} [recordFn] Name -> Card data object
     * @param {Object} [genesysData] { tcg: { [name]: points }, ocg: { [name]: points } }
     * @param {string} [format='tcg'] 'tcg' or 'ocg'
     */
    function verifyGenesys(list, recordFn, genesysData, format = 'tcg') {
        const region = (format === 'ocg') ? 'ocg' : 'tcg';
        const pointsMap = (genesysData && genesysData[region]) || {};
        const lowerPointsMap = {};
        for (const [name, pts] of Object.entries(pointsMap)) {
            lowerPointsMap[name.toLowerCase()] = pts;
        }

        function getPoints(name) {
            if (!name) return 0;
            const direct = pointsMap[name];
            if (typeof direct === 'number') return direct;
            const lower = lowerPointsMap[name.toLowerCase()];
            if (typeof lower === 'number') return lower;
            if (root && root.CardLoader && typeof root.CardLoader.getGenesysPoints === 'function') {
                return root.CardLoader.getGenesysPoints(name, region) || 0;
            }
            return 0;
        }

        let totalPoints = 0;
        const pointedCards = [];
        const linkMonsters = [];
        const pendulumMonsters = [];

        function inspectCard(entry, zone) {
            const name = entry.name;
            const count = entry.count;
            const pts = getPoints(name);
            const total = pts * count;
            totalPoints += total;
            if (pts > 0) {
                pointedCards.push({
                    name,
                    count,
                    pointsEach: pts,
                    pointsTotal: total,
                    zone
                });
            }

            const rec = recordFn ? recordFn(name) : null;
            const isLink = isLinkCard(rec, null, entry.pkg);
            const isPendulum = isPendulumCard(rec, null);

            if (isLink) {
                linkMonsters.push({ name, count, zone });
            }
            if (isPendulum) {
                pendulumMonsters.push({ name, count, zone });
            }
        }

        (list.main || []).forEach(e => inspectCard(e, 'main'));
        (list.extra || []).forEach(e => inspectCard(e, 'extra'));

        const BUDGET = 100;
        const violations = [];

        if (totalPoints > BUDGET) {
            const over = totalPoints - BUDGET;
            violations.push({
                type: 'budget',
                message: `Points budget exceeded: ${totalPoints} / ${BUDGET} pts (+${over} pt${over === 1 ? '' : 's'} over limit).`
            });
        }

        if (linkMonsters.length > 0) {
            const totalLinks = linkMonsters.reduce((s, m) => s + m.count, 0);
            const names = linkMonsters.map(m => m.count > 1 ? `${m.name} (x${m.count})` : m.name).join(', ');
            violations.push({
                type: 'link',
                message: `Contains ${totalLinks} Link Monster${totalLinks > 1 ? 's' : ''} (forbidden in Genesys): ${names}.`
            });
        }

        if (pendulumMonsters.length > 0) {
            const totalPends = pendulumMonsters.reduce((s, m) => s + m.count, 0);
            const names = pendulumMonsters.map(m => m.count > 1 ? `${m.name} (x${m.count})` : m.name).join(', ');
            violations.push({
                type: 'pendulum',
                message: `Contains ${totalPends} Pendulum Monster${totalPends > 1 ? 's' : ''} (forbidden in Genesys): ${names}.`
            });
        }

        pointedCards.sort((a, b) => b.pointsTotal - a.pointsTotal || a.name.localeCompare(b.name));

        return {
            isLegal: violations.length === 0,
            totalPoints,
            budget: BUDGET,
            remainingPoints: Math.max(0, BUDGET - totalPoints),
            violations,
            pointedCards,
            linkMonsters,
            pendulumMonsters,
            getPoints
        };
    }

    // ------------------------------------------------------------------
    // What each card does in an opening hand
    //
    // The page reads the list's cards from the card database when the list opens
    // (fetchRoleRows), so a new card counts as soon as the database has it.
    // scripts/build-small-world-scores.js uses the same starter rule
    // (markStarters). Tag names: docs/supabase-tags.md.
    // ------------------------------------------------------------------

    const SMALL_WORLD = 'Small World';
    const STARTER_TAG = 'Starter';
    const HAND_TRAP_TAG = 'Hand Trap';

    const stat = v => (v === null || v === undefined || v === '' || Number(v) < 0 || !Number.isFinite(Number(v))) ? null : Number(v);

    function cardKind(type) {
        const t = String(type || '');
        if (/spell/i.test(t)) return 'spell';
        if (/trap/i.test(t)) return 'trap';
        if (/monster|tuner|normal|effect|ritual|pendulum|fusion|synchro|xyz|link/i.test(t)) return 'monster';
        return 'unknown';
    }

    // One record per card name: stats from the site's card data (`c`), the Supabase row as the fallback
    function cardRecord(name, c, row, tags) {
        const type = (c && c.type) || (row && row.cardtype) || '';
        const kind = cardKind(type);
        return {
            name,
            // The card browser matches by passcode: Supabase files a new set's cards under their OCG names
            passcode: row && row.passcode ? Number(row.passcode) : null,
            kind: kind === 'monster' && /fusion|synchro|xyz|link/i.test(type) ? 'extra' : kind,
            field: kind === 'spell' && ((c && c.race === 'Field') || /field/i.test((row && row.types) || '')),
            race: (c && c.race) || (row && row.types) || null,
            attribute: (c && c.attribute) || (row && row.attribute) || null,
            level: stat(c ? c.level : row && row.level),
            atk: stat(c ? c.atk : row && row.atk),
            def: stat(c ? c.def : row && row.def),
            type,
            tags: tags || new Set(),
            known: !!(c || row)
        };
    }

    // The database's Starter tag; Small World itself and hand traps never count
    const isStarter = r => r.name !== SMALL_WORLD && r.tags.has(STARTER_TAG) && !r.tags.has(HAND_TRAP_TAG);

    // Whether a generic searcher's target rule (assets/data/generic-searchers.json) takes in this card
    // (same rule as card-browser.js gsFits() and find-generic-searchers.js fitsTarget())
    function fitsTarget(target, c) {
        if (!target || !c || !c.known) return false;
        if (target.spell) return c.kind === 'spell' && target.spell === 'Field' && !!c.field;
        if (target.monster && c.kind !== 'monster') return false;
        if (target.race && c.race !== target.race) return false;
        if (target.attribute && c.attribute !== target.attribute) return false;
        if (target.level !== undefined && c.level !== target.level) return false;
        if (target.levelMax !== undefined && !(c.level !== null && c.level <= target.levelMax)) return false;
        if (target.levelMin !== undefined && !(c.level !== null && c.level >= target.levelMin)) return false;
        if (target.frame === 'Normal' && !(/Normal/i.test(c.type || '') && !/Effect/i.test(c.type || ''))) return false;
        if (target.frame === 'Ritual' && !/Ritual/i.test(c.type || '')) return false;
        return true;
    }

    // Indexes of the starters (not searchers themselves) a searcher's target rule takes in
    function starterTargets(cards, def, searchers) {
        return cards.map((t, i) => (t.starter && !searchers.has(t.name) && fitsTarget(def.target, t) ? i : -1)).filter(i => i >= 0);
    }

    // Engine routes (scripts/data/generic-searcher-routes.json, scripts/probe-generic-searchers.mjs): what a
    // searcher fetches in this list, from which position. A definition carries `routes` for the list at hand
    // when the engine has tried it there ([] when it found nothing); then the routes decide, not the rule.
    // Openings: nothing else needed (use null), a card in hand it pays with, reveals or Tributes ('hand'), or a
    // card you Normal Summon first ('summon'). The others ('field', 'gy', 'self-gy') need a combo going first.
    const OPENING_USES = [null, 'hand', 'summon'];
    const isOpening = r => OPENING_USES.includes(r.use === undefined ? null : r.use);
    // Whether a route's card sets (names) amount to "any monster": one card each, between them every Main Deck
    // monster in the list (One for One's cost), so it reads as that rather than as a list of names
    function anyMonster(sets, cards) {
        if (!sets.length || sets.some(set => set.length !== 1)) return false;
        const names = new Set(sets.map(set => set[0]));
        const monsters = cards.filter(c => c.kind === 'monster');
        return monsters.length > 2 && monsters.every(c => names.has(c.name));
    }

    // A searcher's opening routes as card indexes: `with` the sets of cards that enable it (any one set,
    // every card of it in hand besides the searcher), `targets` the starters it fetches then
    function openingRoutes(cards, def, searchers) {
        if (!Array.isArray(def.routes)) return null;
        const at = new Map(cards.map((c, i) => [c.name, i]));
        return def.routes.filter(isOpening).map(r => ({
            use: r.use === undefined ? null : r.use,
            with: (r.with || []).map(set => set.map(n => (at.has(n) ? at.get(n) : -1))).filter(set => set.length && set.every(i => i >= 0)),
            targets: [...new Set((r.fetches || []).map(n => at.get(n)))]
                .filter(i => i !== undefined && cards[i].starter && !searchers.has(cards[i].name))
        })).filter(r => r.use === null || r.with.length);
    }

    // Every card a searcher can fetch in this list, by its routes (any position) or else its rule
    function fetchable(cards, def, searchers) {
        if (Array.isArray(def.routes)) {
            const names = new Set(def.routes.flatMap(r => r.fetches || []));
            return cards.map((t, i) => (names.has(t.name) && !searchers.has(t.name) ? i : -1)).filter(i => i >= 0);
        }
        return cards.map((t, i) => (!searchers.has(t.name) && fitsTarget(def.target, t) ? i : -1)).filter(i => i >= 0);
    }

    // Whether a route's needs are in hand: `inHand(i)` answers for a card index (the searcher itself excluded)
    // inHand(card) gives the copies in hand: a set can name one card twice (two copies to Tribute)
    const routeReady = (r, inHand) => r.use === null || r.with.some(set => set.every(y => inHand(y) >= set.filter(z => z === y).length));

    // generic-searchers.json's definitions, each with its engine routes for one test deck (`file`) when
    // the routes file covers that deck: [] when the engine found nothing to fetch there
    function withRoutes(defs, routesJson, file) {
        const covered = !!(routesJson && file && (routesJson.decks || []).includes(file));
        if (!covered) return defs;
        const byCode = new Map((routesJson.searchers || []).map(s => [Number(s.passcode), s]));
        return defs.map(def => {
            const probed = byCode.get(Number(def.passcode));
            return probed ? Object.assign({}, def, { routes: (probed.decks && probed.decks[file]) || [] }) : def;
        });
    }

    // The same from a test deck's Small World score file (assets/data/small-world-scores/<file>), which
    // carries the routes of the staples the engine tried in that deck: what the browser reads
    function withScoreRoutes(defs, score) {
        if (!score || !Array.isArray(score.searchersChecked)) return defs;
        const checked = new Set(score.searchersChecked);
        return defs.map(def => (checked.has(def.name) ? Object.assign({}, def, { routes: (score.searcherRoutes || {})[def.name] || [] }) : def));
    }

    /**
     * Which cards of a list start a hand. `entries` are list rows ({ name, count }), `records` maps a
     * name to its cardRecord(), `searchers` a name to its generic-searchers.json entry. Each card gets:
     *   starter   the Starter tag, or a test deck's correction ("smallWorld": { "starters": { add,
     *             remove, addMatching } } in its file)
     *   source    'tag', 'added' or 'removed'
     *   handTrap  the Hand Trap tag
     *   searcher  for a generic searcher the correction left alone: its definition, with `targets`
     *             (indexes of the starters it can fetch), `cost` ('monster' for One for One),
     *             `excavate` (Pot of Prosperity), `reaches` (it can start a hand at all) and, when the
     *             engine tried it in this list (def.routes), `routes` (openingRoutes(): what each opening
     *             needs in hand; then `cost` is null, the routes say it)
     * Also returns whether a correction changed anything, and corrections that matched nothing or that
     * the tag already agrees with.
     */
    function markStarters(deck, entries, records, searchers) {
        const override = (deck.smallWorld && deck.smallWorld.starters) || {};
        const add = new Set(override.add || []);
        const remove = new Set(override.remove || []);
        // Name fragments, any case: every card in the list whose name holds one counts ("lswarm" -> Evilswarm)
        const addMatching = (override.addMatching || []).map(s => String(s).toLowerCase()).filter(Boolean);
        const matches = name => addMatching.some(p => name.toLowerCase().includes(p));
        const cards = entries.map(e => {
            const r = records.get(e.name);
            return Object.assign({}, r, {
                count: e.count, starter: r ? isStarter(r) : false, source: 'tag',
                handTrap: !!(r && r.tags.has(HAND_TRAP_TAG))
            });
        });
        // The test deck's corrections; one the tag already agrees with changes nothing and is reported
        const redundant = [];
        cards.forEach(c => {
            if (remove.has(c.name)) {
                if (c.starter) { c.starter = false; c.source = 'removed'; } else redundant.push(`remove "${c.name}"`);
            }
            if (add.has(c.name) || matches(c.name)) {
                if (!c.starter) { c.starter = true; c.source = 'added'; } else if (add.has(c.name)) redundant.push(`add "${c.name}"`);
            }
        });
        const corrected = cards.some(c => c.source === 'added' || c.source === 'removed');
        const unused = [...add, ...remove].filter(n => !cards.some(c => c.name === n))
            .concat(addMatching.filter(p => !cards.some(c => c.name.toLowerCase().includes(p))).map(p => `addMatching "${p}"`));

        // Generic searchers are only as good as what they find: one in the list counts in a hand when a
        // starter it can fetch is still in the Deck (a test deck's correction still wins)
        const anyStarter = cards.some(c => c.starter);
        cards.forEach(c => {
            const def = searchers.get(c.name);
            if (!def || c.source === 'added' || c.source === 'removed') return;
            c.starter = false;
            c.searcher = def;
        });
        cards.forEach(c => {
            const def = c.searcher;
            if (!def) return;
            c.excavate = def.excavate || 0;
            c.routes = def.excavate ? null : openingRoutes(cards, def, searchers);
            c.cost = c.routes ? null : def.cost || null;
            c.targets = def.excavate ? [] : c.routes ? [...new Set(c.routes.flatMap(r => r.targets))] : starterTargets(cards, def, searchers);
            c.reaches = def.excavate ? anyStarter : c.targets.length > 0;
        });
        return { cards, anyStarter, corrected, unused, redundant };
    }

    // ---------- Reading the card database ----------

    const ROLE_COLUMNS = 'cardname,passcode,format,cardtype,attribute,types,level,atk,def,'
        + 'cardactions(actions(actionname,actiontags(tags(tagname)))),cardtags(tags(tagname))';

    /**
     * Supabase rows, with their actions and tags, for these card names. `ids` (passcodes) also find a
     * new card that is still filed under its Japanese name. One request per 60 names; throws when the
     * database can't be read.
     */
    async function fetchRoleRows(config, names, ids = []) {
        if (!config || !config.url || !config.anonKey) throw new Error('Supabase is not configured');
        const quoted = name => '"' + name.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
        const headers = { apikey: config.anonKey };
        if (/^eyJ/.test(config.anonKey)) headers.Authorization = `Bearer ${config.anonKey}`;
        const rows = [];
        for (let i = 0; i < names.length; i += 60) {
            const codes = ids.slice(i, i + 60).filter(Boolean);
            const filter = `(cardname.in.(${names.slice(i, i + 60).map(quoted).join(',')})${codes.length ? `,passcode.in.(${codes.join(',')})` : ''})`;
            const response = await fetch(`${config.url}/rest/v1/cards?select=${encodeURIComponent(ROLE_COLUMNS)}&or=${encodeURIComponent(filter)}`, {
                headers,
                signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined
            });
            if (!response.ok) throw new Error(`Supabase returned ${response.status}`);
            rows.push(...await response.json());
        }
        return rows;
    }

    /**
     * name -> cardRecord, plus `actions` (action names), `desc` and `rated`: the database has usable
     * data for the card. `cardOf(name)` is the site's own card data ({ id, type, level, desc, ... }).
     * Rows marked "Anime Only" or without a passcode are left out, as in the Small World scores.
     */
    function roleRecords(names, rows, cardOf) {
        const usable = rows.filter(r => r.passcode && !/anime/i.test(r.format || ''));
        return new Map(names.map(name => {
            const c = cardOf(name);
            const named = usable.filter(r => r.cardname === name);
            const own = named.length ? named : usable.filter(r => c && c.id && Number(r.passcode) === Number(c.id));
            const tags = new Set();
            const actions = new Set();
            const addTag = t => { if (t && t.tags) tags.add(t.tags.tagname); };
            own.forEach(r => {
                (r.cardtags || []).forEach(addTag);
                (r.cardactions || []).forEach(({ actions: a }) => {
                    if (!a) return;
                    // Yugipedia escapes left in a few names: "-2D" is "-", "-2F" is "/"
                    actions.add(String(a.actionname).replace(/-2D/g, '-').replace(/-2F/g, '/'));
                    (a.actiontags || []).forEach(addTag);
                });
            });
            const record = cardRecord(name, c && c.type ? c : null, own[0], tags);
            return [name, Object.assign(record, { actions, desc: (c && c.desc) || '', rated: own.length > 0 })];
        }));
    }

    // ---------- Roles ----------
    //   starter   the Starter tag plus the test deck's corrections (markStarters)
    //   searcher  a generic searcher; analyzeHand checks whether it can still fetch a starter
    //   handtrap  the Hand Trap tag, or the shared hand-trap package (packages.json "handtraps")
    //   breaker   the shared board-breaker, anti-backrow and board-flipper packages; a Spell or Trap that
    //             removes or negates cards on the opponent's field; a monster that Tributes or takes
    //             control of the opponent's monsters
    //   extender  not a starter: Special Summons itself or another monster, and can reach the field alone
    //   draw      draws cards (not a starter or hand trap)
    //   setup     a monster with no other role that can't be played on its own
    //   smallworld  Small World (analyzeHand works out its bridges)
    //   nodata    the card database has nothing usable on the card yet
    // Breaker, extender and draw read action names, because the tags over them are too broad: "Negate"
    // also holds "Cannot be Special Summoned from the Extra Deck".

    const OPP_FIELD = /^(Destroys your opponent's .*Cards|Banishes from your opponent's field|Sends from your opponent's field to|Returns from your opponent's field to|Negates the effects of your opponent's (Effect Monsters|Spell Cards|Trap Cards)|Tributes opponent's monsters|Takes control of an opponent's monster|Flips your opponent's monsters face-down)/;
    // Field removal that doesn't say whose cards: counted for Spells and Traps only
    const ANY_FIELD = /^(Destroys (face-up |face-down )?(Monster|Spell|Trap) Cards|Banishes from field|Returns from field to (hand|Deck|Extra Deck)|Sends from field to Graveyard$|Flips monsters face-down)/i;
    // A monster only counts when the removal is a Tribute or a steal (Kaiju, Lava Golem)
    const MONSTER_BREAK = /^(Tributes opponent's monsters|Takes control of an opponent's monster)/;
    const EXTEND = /^(Special Summons itself from your hand|Special Summons from your hand|Special Summons from your Deck|Special Summons from your Graveyard|Special Summons Tokens|Special Summon Monster)$/;
    const DRAW = /^(You draw cards|Draw a card)$/;
    const BREAKER_PACKAGES = ['board-breakers', 'anti-backrow', 'board-flippers'];

    // Why a monster can't reach the field on its own, or null when it can
    function setupReason(c) {
        if (c.actions.has('Special Summons itself from your hand') || c.actions.has('Normal Summon without Tribute')) return null;
        if (/Ritual/i.test(c.type || '')) return 'A Ritual Monster: it needs a Ritual Spell and Tributes.';
        if (/cannot be Normal Summoned/i.test(c.desc || '')) return 'It can’t be Normal Summoned, so it needs another card to reach the field.';
        if (c.level !== null && c.level >= 5) return `Level ${c.level}: it needs ${c.level >= 7 ? '2 Tributes' : 'a Tribute'} or another card to reach the field.`;
        return null;
    }

    function cardRoles(c, ctx) {
        if (c.name === SMALL_WORLD) return { roles: ['smallworld'], why: {} };
        const actions = [...c.actions];
        const first = re => actions.find(a => re.test(a));
        const isSpellTrap = c.kind === 'spell' || c.kind === 'trap';
        const roles = [];
        const why = {};
        const give = (role, reason) => { roles.push(role); why[role] = reason; };

        if (c.starter) {
            give('starter', c.source === 'added'
                ? (ctx.note || 'This site counts it as a starter in this deck.')
                : 'Takes a card from your Deck on its own, with nothing else needed.');
        } else if (c.searcher) {
            give('searcher', c.searcher.note || 'Fetches a card by its Type, Level or kind.');
        }
        const handTrap = c.handTrap || ctx.handTraps.has(c.name);
        if (handTrap) {
            give('handtrap', 'Used from the hand during your opponent’s turn.');
        } else {
            const breaks = (isSpellTrap && (first(OPP_FIELD) || first(ANY_FIELD))) || (c.kind === 'monster' && first(MONSTER_BREAK));
            if (ctx.breakers.has(c.name) || breaks) give('breaker', breaks ? `${breaks}.` : 'A generic board breaker from the shared staples.');
        }
        // A monster's summon effect only extends from the hand when the monster gets to the field alone
        const extend = !c.starter && !c.searcher && !handTrap && (c.kind === 'spell' || (c.kind === 'monster' && !setupReason(c))) && first(EXTEND);
        if (extend) give('extender', `${extend}.`);
        if (!c.starter && !handTrap && first(DRAW)) give('draw', 'Draws cards.');
        if (!roles.length && !c.rated) give('nodata', 'The card database has no data for this card yet, so it isn’t counted.');
        if (!roles.length && c.kind === 'monster' && setupReason(c)) give('setup', setupReason(c));
        return { roles, why };
    }

    /**
     * What analyzeHand() needs to know about a list.
     * records: roleRecords(); searchers: generic-searchers.json's array; packages: the staples packages;
     * lines: combo-openings.json's lines (only the ones whose cards are all in the list are kept).
     */
    function handRoles(deck, list, records, { searchers = [], packages = {}, lines = [] } = {}) {
        const packageNames = ids => new Set(ids.flatMap(id => ((packages[id] && packages[id].cards) || []).map(row => row[0])));
        const { cards, corrected } = markStarters(deck, list.main, records, new Map(searchers.map(def => [def.name, def])));
        const ctx = {
            note: corrected ? (deck.smallWorld && deck.smallWorld.note) || null : null,
            handTraps: packageNames(['handtraps']),
            breakers: packageNames(BREAKER_PACKAGES)
        };
        const out = {};
        cards.forEach(c => {
            const entry = Object.assign({ kind: c.kind }, cardRoles(c, ctx));
            if (c.searcher) {
                if (c.excavate) entry.excavate = c.excavate;
                else entry.fetches = c.targets.map(i => cards[i].name);
                if (c.cost) entry.cost = c.cost;
                if (c.routes) {
                    entry.routes = c.routes.map(r => {
                        const sets = r.with.map(set => set.map(i => cards[i].name));
                        return Object.assign({ use: r.use, with: sets, fetches: r.targets.map(i => cards[i].name) },
                            anyMonster(sets, cards) ? { anyMonster: true } : {});
                    });
                }
            }
            if (c.kind === 'monster' && c.known) entry.sw = [c.race, c.attribute, c.level, c.atk, c.def];
            out[c.name] = entry;
        });
        const have = new Set([...list.main, ...list.extra].map(e => e.name));
        return {
            archetype: deck.archetype,
            // Copies that start a hand on their own, for the caveat on decks that open with two cards
            starterCopies: cards.reduce((s, c) => s + (c.starter || (c.searcher && c.reaches) ? c.count : 0), 0),
            cards: out,
            combos: lines.filter(line => line.hand.every(n => have.has(n)) && line.needs.every(n => have.has(n)))
        };
    }

    // ------------------------------------------------------------------
    // Opening hand report (`data` below is handRoles())
    // ------------------------------------------------------------------

    // Below this many copies that start a hand on their own, a hand without a
    // starter isn't called a brick (and at 0 there is no verdict): those decks
    // often open with two-card plays, which one card's roles can't judge.
    const FEW_STARTERS = 6;
    const VERDICTS = { brick: 'Brick', playable: 'Playable', strong: 'Strong', ideal: 'Ideal' };
    const fewStarters = data => (data.starterCopies || 0) < FEW_STARTERS;
    const verdictLabel = (level, data) => (level === 'brick' && fewStarters(data) ? 'No starter' : VERDICTS[level]);

    function starterCaveat(data) {
        const copies = data.starterCopies || 0;
        if (!fewStarters(data)) return null;
        if (copies) {
            return `Only ${copies} card${copies === 1 ? '' : 's'} in this list start${copies === 1 ? 's' : ''} a hand on ${copies === 1 ? 'its' : 'their'} own. A hand marked “No starter” isn’t always a brick: it may open with a two-card play.`;
        }
        return `No card in this list starts a hand on its own by the card database’s rule, so ${data.combos.length ? 'only hands with a complete curated line are' : 'its hands aren’t'} rated.`;
    }
    const ROLE_LABELS = {
        starter: 'Starter', searcher: 'Search', smallworld: 'Small World', extender: 'Extender',
        handtrap: 'Hand trap', breaker: 'Breaker', draw: 'Draw', setup: 'Needs setup', nodata: 'No data'
    };

    const countNames = names => names.reduce((m, n) => m.set(n, (m.get(n) || 0) + 1), new Map());
    const joinNames = names => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

    // What a searcher's engine routes need before it can fetch, in words: "Harpie Lady or Harpie Dancer in
    // hand", "a Normal Summon of Effect Veiler" (handRoles() routes: `with` holds card names)
    function routeNeeds(routes) {
        const sets = use => [...new Set(routes.filter(r => r.use === use).flatMap(r => r.with.map(joinNames)))];
        const either = names => (names.length > 3 ? `${names.slice(0, 3).join(', ')} or one of ${names.length - 3} more` : names.join(' or '));
        const any = use => routes.some(r => r.use === use && r.anyMonster);
        const parts = [];
        if (any('hand')) parts.push('a monster in hand');
        else if (sets('hand').length) parts.push(`${either(sets('hand'))} in hand`);
        if (any('summon')) parts.push('a Normal Summon of one of its monsters');
        else if (sets('summon').length) parts.push(`a Normal Summon of ${either(sets('summon'))}`);
        return parts.join(', or ') || 'something else';
    }

    // Chance that `draws` cards from `size` include at least one of `hits`
    function chanceOfAny(size, hits, draws) {
        if (hits <= 0 || size <= 0) return 0;
        let miss = 1;
        for (let i = 0; i < Math.min(draws, size); i++) miss *= Math.max(0, size - hits - i) / (size - i);
        return 1 - miss;
    }

    // Small World properties: [Type, Attribute, Level, ATK, DEF]
    const swShared = (a, b) => a.reduce((n, v, i) => n + (v !== null && v !== undefined && v === b[i] ? 1 : 0), 0);

    /**
     * What an opening hand can do. `hand` and `rest` (the Deck after the draw)
     * are card names; `data` is the list's handRoles().
     * Returns:
     *   cards    per hand card: chips [{ role, label, title, live }]
     *   starts   what starts the turn, each counted once: { name, text, kind }
     *   facts    names per role (extenders, handTraps, breakers, draws, setup, noData)
     *   combos   { total, full: [line], near: [{ line, missing, inDeck }] }
     *   verdict  { level: brick|playable|strong|ideal, label, text } or null
     *   caveat   text when the list has few one-card starters
     */
    function analyzeHand(hand, rest, data, { second = false } = {}) {
        const cards = (data && data.cards) || {};
        const info = name => cards[name] || { roles: [], why: {} };
        const left = countNames(rest);
        const has = role => name => (info(name).roles || []).includes(role);
        const handStarters = new Set(hand.filter(has('starter')));
        const starts = [];
        const started = new Set();
        [...handStarters].forEach(name => {
            starts.push({ name, kind: 'starter', text: name });
            started.add(name);
        });

        const cardsOut = hand.map((name, i) => {
            const c = info(name);
            const chips = (c.roles || []).map(role => {
                const chip = { role, label: ROLE_LABELS[role] || role, title: (c.why && c.why[role]) || '', live: null };
                if (role === 'searcher') {
                    if (c.excavate) {
                        const starterCopies = [...left].reduce((s, [n, k]) => s + (has('starter')(n) ? k : 0), 0);
                        const chance = chanceOfAny(rest.length, starterCopies, c.excavate);
                        chip.live = chance >= 0.5;
                        chip.title = `Excavates ${c.excavate}: one of them is a starter ${Math.round(chance * 100)}% of the time.`;
                        if (chip.live && !started.has(name)) {
                            starts.push({ name, kind: 'excavate', text: `${name} (${Math.round(chance * 100)}% to find a starter)` });
                            started.add(name);
                        }
                    } else if (c.routes) {
                        // Engine routes: each opening needs its own cards in hand and fetches its own starters
                        const others = countNames(hand.filter((n, j) => j !== i));
                        const readySets = r => r.with.filter(set => [...countNames(set)].every(([n, k]) => (others.get(n) || 0) >= k));
                        const live = c.routes.filter(r => (r.use === null || readySets(r).length) && r.fetches.some(t => left.get(t) > 0));
                        const targets = [...new Set(live.flatMap(r => r.fetches.filter(t => left.get(t) > 0)))];
                        const all = [...new Set(c.routes.flatMap(r => r.fetches))];
                        chip.live = targets.length > 0;
                        if (!all.length) chip.title = 'No starter in this list fits what it fetches.';
                        else if (!all.some(t => left.get(t) > 0)) chip.title = `Every copy of ${joinNames(all)} is already out of the Deck.`;
                        else if (!live.length) chip.title = `It needs ${routeNeeds(c.routes)} first.`;
                        else {
                            const r = live.find(x => x.use === null) || live[0];
                            const set = r.use === null ? '' : joinNames(readySets(r)[0]);
                            const how = r.use === null ? '' : r.use === 'summon' ? ` after you Normal Summon ${set}` : ` using ${set} from your hand`;
                            chip.title = `Fetches ${joinNames(targets)} from the Deck${how}.`;
                        }
                        const fresh = targets.filter(t => !handStarters.has(t));
                        if (chip.live && fresh.length && !started.has(name)) {
                            starts.push({ name, kind: 'search', text: `${name} (for ${joinNames(fresh)})` });
                            started.add(name);
                        }
                    } else {
                        const targets = (c.fetches || []).filter(t => left.get(t) > 0);
                        const costOk = c.cost !== 'monster' || hand.some((n, j) => j !== i && info(n).kind === 'monster');
                        chip.live = targets.length > 0 && costOk;
                        if (!(c.fetches || []).length) chip.title = 'No starter in this list fits what it fetches.';
                        else if (!targets.length) chip.title = `Every copy of ${joinNames(c.fetches)} is already out of the Deck.`;
                        else if (!costOk) chip.title = 'It needs another monster in your hand to send, and there is none.';
                        else chip.title = `Fetches ${joinNames(targets)} from the Deck.`;
                        // A second copy of a starter already in hand adds nothing: most starters are once per turn
                        const fresh = targets.filter(t => !handStarters.has(t));
                        if (chip.live && fresh.length && !started.has(name)) {
                            starts.push({ name, kind: 'search', text: `${name} (for ${joinNames(fresh)})` });
                            started.add(name);
                        }
                    }
                } else if (role === 'smallworld') {
                    const route = smallWorldRoute(hand, left, cards, handStarters);
                    chip.live = !!route;
                    chip.title = route
                        ? `Reveal ${route.reveal}, then ${route.bridge} from the Deck, to add ${route.target}.`
                        : 'No monster in this hand reaches a starter still in the Deck.';
                    if (route && !handStarters.has(route.target) && !started.has(name)) {
                        starts.push({ name, kind: 'smallworld', text: `Small World (${route.reveal} → ${route.bridge} → ${route.target})` });
                        started.add(name);
                    }
                }
                return chip;
            });
            return { name, chips };
        });

        // Curated combo lines whose starting hand is here, or one card short
        const inHand = countNames(hand);
        const full = [];
        const near = [];
        ((data && data.combos) || []).forEach(line => {
            const missing = [];
            countNames(line.hand).forEach((k, n) => {
                for (let s = k - (inHand.get(n) || 0); s > 0; s--) missing.push(n);
            });
            if (!missing.length) full.push(line);
            else if (missing.length === 1 && line.hand.length >= 2) near.push({ line, missing: missing[0], inDeck: left.get(missing[0]) > 0 });
        });
        const turnFirst = line => (line.turn === (second ? 'second' : 'first') ? 0 : line.turn ? 2 : 1);
        full.sort((a, b) => turnFirst(a) - turnFirst(b));
        near.sort((a, b) => turnFirst(a.line) - turnFirst(b.line));
        if (!starts.length && full.length) starts.push({ name: full[0].title, kind: 'combo', text: `the curated line "${full[0].title}"` });
        // When a curated line is the start, its own starting cards don't extend it
        const linePieces = new Set(starts.length === 1 && starts[0].kind === 'combo' ? full[0].hand : []);

        const distinct = role => [...new Set(hand.filter(has(role)))];
        const facts = {
            extenders: distinct('extender').filter(n => !linePieces.has(n)),
            handTraps: hand.filter(has('handtrap')),
            breakers: hand.filter(has('breaker')),
            draws: distinct('draw'),
            setup: distinct('setup'),
            noData: distinct('nodata')
        };

        const copies = data ? data.starterCopies || 0 : 0;
        let caveat = data ? starterCaveat(data) : null;
        let verdict = null;
        if (data && (copies > 0 || full.length)) {
            // Interaction: hand traps, and going second also breakers for the board they made
            const tools = second && facts.breakers.length ? facts.breakers : facts.handTraps;
            const toolText = names => {
                const unique = [...new Set(names)];
                if (unique.length <= 2) return joinNames(unique);
                return `${names.length} ${names === facts.breakers ? 'breakers' : 'hand traps'}`;
            };
            const toolFor = names => (names === facts.breakers ? 'for their board' : second ? 'for their first turn' : 'for your opponent’s turn');
            // Ideal: two different starters (one hand trap can't stop the turn) and interaction too
            const level = !starts.length ? 'brick'
                : starts.length >= 2 ? (tools.length ? 'ideal' : 'strong')
                    : facts.extenders.length ? 'strong' : 'playable';
            const startText = starts.map(s => s.text);
            let text;
            if (level === 'brick') {
                text = 'Nothing here starts a turn on its own.';
                if (second && facts.breakers.length) text += ` ${toolText(facts.breakers)} can still hit their board, but nothing follows ${facts.breakers.length === 1 ? 'it' : 'them'} up.`;
                else if (facts.handTraps.length) text += ` You still hold ${toolText(facts.handTraps)} for your opponent’s turn.`;
            } else if (starts.length >= 2) {
                text = `${starts.length === 2 ? 'Two' : starts.length} different starters (${joinNames(startText)}): if one is stopped, another still gets going.`;
            } else if (starts[0].kind === 'combo') {
                text = `Every card the curated line "${starts[0].name}" starts with is here.`;
                if (facts.extenders.length) text += ` ${joinNames(facts.extenders)} can extend it.`;
            } else if (facts.extenders.length) {
                text = `A starter (${startText[0]}) plus ${facts.extenders.length === 1 ? 'an extender' : 'extenders'} (${joinNames(facts.extenders)}) for a bigger board.`;
            } else {
                text = `One starter: ${startText[0]}. A single hand trap on it can stop the turn.`;
            }
            if (level !== 'brick' && tools.length) text += ` You also hold ${toolText(tools)} ${toolFor(tools)}.`;
            if (level === 'brick' && facts.noData.length) {
                caveat = `The card database has no data for ${joinNames(facts.noData)} yet, so this hand can’t be judged.`;
            } else verdict = { level, label: verdictLabel(level, data), text };
        }

        return { cards: cardsOut, starts, facts, combos: { total: ((data && data.combos) || []).length, full, near }, verdict, caveat };
    }

    // A Small World route from this hand to a starter monster still in the Deck:
    // reveal a monster in hand, a Deck monster sharing exactly one property with
    // it, and add a starter sharing exactly one with that. Starters already in
    // hand come last, since a second copy rarely adds anything.
    function smallWorldRoute(hand, left, cards, handStarters) {
        const sw = name => cards[name] && cards[name].sw;
        const deck = [...left.keys()].filter(n => sw(n));
        const targets = deck.filter(n => (cards[n].roles || []).includes('starter'))
            .sort((a, b) => Number(handStarters.has(a)) - Number(handStarters.has(b)));
        for (const target of targets) {
            for (const reveal of new Set(hand.filter(n => n !== SMALL_WORLD && sw(n)))) {
                const bridge = deck.find(b => b !== target && swShared(sw(reveal), sw(b)) === 1 && swShared(sw(b), sw(target)) === 1);
                if (bridge) return { reveal, bridge, target };
            }
        }
        return null;
    }

    /**
     * Draws opening hands of `size` cards (6 = going second) and counts their verdicts. Returns a
     * function: each call draws that many more hands and returns the totals so far. Seeded, so a list
     * shows the same numbers every time. "unrated": no known starter, but a card without data.
     */
    function handSampler(list, data, size) {
        const pool = expand(list.main);
        const counts = { brick: 0, playable: 0, strong: 0, ideal: 0, unrated: 0 };
        let seed = 7;
        const random = () => {
            seed = seed + 0x6D2B79F5 | 0;
            let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
        return hands => {
            for (let h = 0; h < hands; h++) {
                for (let i = 0; i < size; i++) {
                    const j = i + Math.floor(random() * (pool.length - i));
                    [pool[i], pool[j]] = [pool[j], pool[i]];
                }
                const { verdict } = analyzeHand(pool.slice(0, size), pool.slice(size), data, { second: size === 6 });
                counts[verdict ? verdict.level : 'unrated']++;
            }
            return counts;
        };
    }

    const core = { SIZE, banMapFromJson, banStatus, copyLimit, ownMatcher, readRow, extraLock, deckProfile, autoSpecs, autoSpellSpecs, assemble, expand, toYdk, toYdke, toText, verifyGenesys,
        SMALL_WORLD, STARTER_TAG, HAND_TRAP_TAG, cardRecord, fitsTarget, starterTargets, markStarters,
        openingRoutes, fetchable, routeReady, isOpening, anyMonster, withRoutes, withScoreRoutes,
        fetchRoleRows, roleRecords, handRoles, analyzeHand, handSampler };
    if (typeof document === 'undefined') return core;

    // ------------------------------------------------------------------
    // Browser
    // ------------------------------------------------------------------

    const SCRIPT_URL = (document.currentScript && document.currentScript.src) || '';
    function assetUrl(relative, fallback) {
        try { return SCRIPT_URL ? new URL(relative, SCRIPT_URL).href : fallback; } catch (e) { return fallback; }
    }
    const DATA_URL = assetUrl('../data/decklists/', '../assets/data/decklists/');
    const BANLIST_URL = assetUrl('../data/banlist.json', '../assets/data/banlist.json');
    const GENESYS_URL = assetUrl('../data/genesys_points.json', '../assets/data/genesys_points.json');
    const SEARCHERS_URL = assetUrl('../data/generic-searchers.json', '../assets/data/generic-searchers.json');
    const SCORES_URL = assetUrl('../data/small-world-scores/', '../assets/data/small-world-scores/');
    const OPENINGS_URL = assetUrl('../data/combo-openings.json', '../assets/data/combo-openings.json');
    const CSS_URL = assetUrl('../css/decklist.css', '../assets/css/decklist.css');

    if (!document.querySelector('link[data-decklist-css]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = CSS_URL;
        link.dataset.decklistCss = '';
        document.head.appendChild(link);
    }

    const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const jsonCache = {};
    function fetchJson(url) {
        if (!jsonCache[url]) {
            jsonCache[url] = fetch(url)
                .then(r => { if (!r.ok) throw new Error(`${url} returned ${r.status}`); return r.json(); })
                .catch(error => { delete jsonCache[url]; throw error; });
        }
        return jsonCache[url];
    }

    async function loadList(archetype) {
        const index = await fetchJson(DATA_URL + 'index.json');
        const file = index[archetype];
        if (!file) throw new Error(`There's no test deck for ${archetype} yet.`);
        const [deck, staples, generated, profiles, banlist, genesys] = await Promise.all([
            fetchJson(DATA_URL + file),
            fetchJson(DATA_URL + 'packages.json'),
            // Without these, "auto" falls back to the hand-picked Links.
            fetchJson(DATA_URL + 'packages.generated.json').catch(() => ({ packages: {} })),
            fetchJson(DATA_URL + 'profiles.json').catch(() => ({})),
            fetchJson(BANLIST_URL).catch(() => null),
            fetchJson(GENESYS_URL).catch(() => null)
        ]);
        const packages = Object.assign({}, generated.packages, staples.packages);
        const list = assemble(deck, packages, banlist ? banMapFromJson(banlist) : {}, profiles[file]);
        if (!banlist) list.issues.push({ level: 'warn', message: "The banlist didn't load, so the staples below ignore it." });
        return { deck, file, list, packages, banlistDate: banlist && banlist.tcg && banlist.tcg.effectiveDate, genesys };
    }

    // What the list's cards do in an opening hand, read from the card database; throws when that fails
    // (`score`: the engine's routes for a list that isn't a test deck, in the shape of a score file)
    async function loadHandRoles({ deck, file, list, packages, score: given = null }, cardOf) {
        const names = [...new Set(list.main.map(e => e.name))];
        const [rows, searchers, openings, score] = await Promise.all([
            fetchRoleRows(root.SUPABASE_CONFIG, names, names.map(n => (cardOf(n) || {}).id)),
            fetchJson(SEARCHERS_URL),
            // Without these the report only leaves out the curated lines
            fetchJson(OPENINGS_URL).catch(() => ({ lines: [] })),
            // The engine's routes for this deck's generic searchers; without them they go by their rules
            file ? fetchJson(SCORES_URL + file).catch(() => null) : given
        ]);
        return handRoles(deck, list, roleRecords(names, rows, cardOf), { searchers: withScoreRoutes(searchers.searchers, score), packages, lines: openings.lines });
    }

    /**
     * The same for a list that isn't a test deck: the featured list in "Recent Tournament Tops".
     * `archetypes` are the ones it is named after, the page's own first; their test decks' starter
     * corrections ("smallWorld") hold here too. `routes` is what the duel engine found this list's generic
     * searchers to fetch ({ name: routes }, scripts/probe-generic-searchers.mjs --tops); one it has no
     * entry for goes by its rule.
     */
    async function loadTournamentRoles(archetypes, list, routes = {}) {
        const loader = root.CardLoader;
        const [index, staples] = await Promise.all([
            fetchJson(DATA_URL + 'index.json').catch(() => ({})),
            fetchJson(DATA_URL + 'packages.json'),
            loader && loader.preloadCards ? loader.preloadCards([...new Set(list.main.map(e => e.name))]) : null
        ]);
        const files = [...new Set(archetypes.map(name => index[name]).filter(Boolean))];
        const decks = await Promise.all(files.map(file => fetchJson(DATA_URL + file).catch(() => null)));
        const fixes = decks.map(deck => deck && deck.smallWorld).filter(Boolean);
        const all = key => fixes.flatMap(fix => (fix.starters && fix.starters[key]) || []);
        const deck = {
            archetype: archetypes[0],
            smallWorld: {
                starters: { add: all('add'), remove: all('remove'), addMatching: all('addMatching') },
                note: fixes.length === 1 ? fixes[0].note : null
            }
        };
        const score = { searchersChecked: Object.keys(routes), searcherRoutes: routes };
        return loadHandRoles({ deck, list, packages: staples.packages, score }, cardLookup(loader));
    }

    // name -> card-loader's cached card data, or null
    function cardLookup(loader) {
        return name => {
            if (!loader) return null;
            if (loader.getCachedCard) {
                const c = loader.getCachedCard(name);
                if (c) return c;
            }
            if (loader.cardDataCache) {
                if (loader.cardDataCache[name]) return loader.cardDataCache[name];
                const lower = name.toLowerCase();
                if (loader.cardDataCache[lower]) return loader.cardDataCache[lower];
                for (const key of Object.keys(loader.cardDataCache)) {
                    if (key.toLowerCase() === lower) return loader.cardDataCache[key];
                }
            }
            return null;
        };
    }

    // "2026-10-12" and banlist.json's "18/05/2026" -> "12 Oct 2026"
    function formatDate(value) {
        if (!value) return '';
        const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
        const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
        const parts = iso ? [iso[1], iso[2], iso[3]] : dmy ? [dmy[3], dmy[2], dmy[1]] : null;
        if (!parts) return value;
        const date = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2]));
        return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    }

    function kindOf(record) {
        const type = String((record && record.type) || '').toLowerCase();
        if (type.includes('spell')) return 'spell';
        if (type.includes('trap')) return 'trap';
        return 'monster';
    }

    function slug(text) {
        return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    }

    let uid = 0;

    // One thumbnail per copy, like a real deck. The title lives on the slot and
    // decklist.css turns off pointer events on the card image inside it, so a
    // hover shows the card's role rather than card-loader's image tooltip.
    function slotsHtml(entries, deck, idMap, prefix, genesys, record) {
        const allow = deck.allow || {};
        const own = ownMatcher(deck);
        const getPts = (genesys && genesys.getPoints) ? genesys.getPoints : () => 0;
        return entries.map(e => {
            const exception = Object.prototype.hasOwnProperty.call(allow, e.name);
            const generic = !exception && !own(e.name);
            const tag = exception ? ` (pure-build exception: ${allow[e.name]})`
                : e.source === 'staple' ? ' (generic staple, topped up from the shared list)'
                    : generic ? ' (generic)' : '';

            const pts = getPts(e.name);
            const rec = record ? record(e.name) : null;
            const isLink = isLinkCard(rec, null, e.pkg);
            const isPendulum = isPendulumCard(rec, null);

            let genesysNote = '';
            if (pts > 0) {
                genesysNote = ` — Genesys: ${pts} pt${pts === 1 ? '' : 's'}${e.count > 1 ? ` (${pts * e.count} pts total)` : ''}`;
            }
            if (isLink) {
                genesysNote += ' [Genesys Forbidden: Link Monster]';
            } else if (isPendulum) {
                genesysNote += ' [Genesys Forbidden: Pendulum Monster]';
            }

            const cls = (exception ? ' dl-card--outside' : generic ? ' dl-card--generic' : '')
                + (pts > 0 ? ' dl-card--pointed' : '')
                + (isLink || isPendulum ? ' dl-card--forbidden' : '');
            const titleTcg = `${e.name}${tag}${e.note ? ' — ' + e.note : ''}`;
            const titleGenesys = `${e.name}${tag}${genesysNote}${e.note ? ' — ' + e.note : ''}`;
            let html = '';
            for (let i = 0; i < e.count; i++) {
                const id = `${prefix}-${idMap.n++}`;
                idMap.cards[id] = e.name;
                html += `<div class="card-placeholder dl-card${cls}" id="${id}" data-card-name="${escapeHtml(e.name)}" data-is-link="${isLink ? '1' : '0'}" data-is-pendulum="${isPendulum ? '1' : '0'}" data-title-tcg="${escapeHtml(titleTcg)}" data-title-genesys="${escapeHtml(titleGenesys)}" title="${escapeHtml(titleTcg)}">${escapeHtml(e.name)}</div>`;
            }
            return html;
        }).join('');
    }

    // A summary is one paragraph, or an array of blocks: a string is a lead
    // paragraph, { title, text | steps | points } a section with a paragraph,
    // numbered list or bullet list. Sections flow into columns on wide screens.
    function summaryHtml(summary) {
        if (!summary) return '';
        if (!Array.isArray(summary)) return `<p class="dl-summary">${escapeHtml(summary)}</p>`;
        const list = (tag, rows) => `<${tag}>${rows.map(r => `<li>${escapeHtml(r)}</li>`).join('')}</${tag}>`;
        const leads = summary.filter(b => typeof b === 'string');
        const parts = summary.filter(b => b && typeof b === 'object');
        return `<div class="dl-summary">
            ${leads.map(text => `<p class="dl-summary-lead">${escapeHtml(text)}</p>`).join('')}
            ${parts.length ? `<div class="dl-summary-parts">${parts.map(b => `
                <section class="dl-summary-part">
                    ${b.title ? `<p class="dl-summary-title">${escapeHtml(b.title)}</p>` : ''}
                    ${b.steps ? list('ol', b.steps) : b.points ? list('ul', b.points) : `<p>${escapeHtml(b.text || '')}</p>`}
                </section>`).join('')}</div>` : ''}
        </div>`;
    }

    function issuesHtml(issues) {
        const review = issues.filter(i => i.level === 'review');
        const other = issues.filter(i => i.level !== 'review');
        let html = '';
        if (review.length) {
            html += `<div class="dl-issue dl-issue--review"><i class="fas fa-balance-scale" aria-hidden="true"></i><div>
                <strong>The banlist changed since this list was reviewed.</strong>
                <ul>${review.map(i => `<li>${escapeHtml(i.message)}</li>`).join('')}</ul>
                Staples moved up to keep the deck legal; the list is due a review.</div></div>`;
        }
        other.forEach(i => {
            html += `<div class="dl-issue dl-issue--${i.level}"><i class="fas fa-exclamation-triangle" aria-hidden="true"></i><div>${escapeHtml(i.message)}</div></div>`;
        });
        return html;
    }

    // ---------- Opening hand report (analyzeHand) ----------

    const VERDICT_ICONS = { brick: 'fa-ban', playable: 'fa-play', strong: 'fa-check-circle', ideal: 'fa-star' };

    // `live` is false for a searcher or Small World with nothing to reach in this hand
    function roleChipHtml(chip) {
        const state = chip.live === true ? ' dl-role--live' : chip.live === false ? ' dl-role--off' : '';
        return `<li class="dl-role dl-role--${escapeHtml(chip.role)}${state}"${chip.title ? ` title="${escapeHtml(chip.title)}"` : ''}>${escapeHtml(chip.label)}</li>`;
    }

    // ["Ash Blossom", "Ash Blossom", "Veiler"] -> ["Ash Blossom ×2", "Veiler"]
    function namesWithCopies(names) {
        return [...countNames(names)].map(([name, k]) => (k > 1 ? `${name} ×${k}` : name));
    }

    function handReportHtml(a, data, second) {
        const parts = [];
        if (a.verdict) {
            parts.push(`<div class="dl-verdict dl-verdict--${a.verdict.level}${a.verdict.level === 'brick' && fewStarters(data) ? ' dl-verdict--soft' : ''}">
                <p class="dl-verdict-label"><i class="fas ${VERDICT_ICONS[a.verdict.level]}" aria-hidden="true"></i>${escapeHtml(a.verdict.label)}</p>
                <p class="dl-verdict-text">${escapeHtml(a.verdict.text)}</p>
            </div>`);
        }
        if (a.caveat) parts.push(`<p class="dl-hand-caveat"><i class="fas fa-info-circle" aria-hidden="true"></i> ${escapeHtml(a.caveat)}</p>`);

        const rows = [
            // A curated line as the start is listed under the lines below
            ['Starters', 'starter', a.starts.filter(s => s.kind !== 'combo').map(s => s.text)],
            ['Extenders', 'extender', a.facts.extenders],
            ['Hand traps', 'handtrap', namesWithCopies(a.facts.handTraps)],
            ['Breakers', 'breaker', namesWithCopies(a.facts.breakers), second ? '' : 'Mostly useful going second.'],
            ['Draw', 'draw', a.facts.draws],
            ['Needs setup', 'setup', a.facts.setup, 'Can’t reach the field on its own.'],
            ['No data', 'nodata', a.facts.noData, 'Not counted: the card database has nothing on it yet.']
        ].filter(row => row[2].length);
        if (rows.length) {
            parts.push(`<dl class="dl-hand-facts">${rows.map(([label, role, names, note]) => `
                <div class="dl-hand-fact">
                    <dt><span class="dl-role-dot dl-role--${role}" aria-hidden="true"></span>${label}</dt>
                    <dd>${names.map(escapeHtml).join(', ')}${note ? ` <span class="dl-hand-muted">${note}</span>` : ''}</dd>
                </div>`).join('')}</dl>`);
        }

        if (a.combos.total) {
            const meta = line => {
                const bits = [line.source === data.archetype ? 'from this page' : `from the ${line.source} page`];
                if (line.turn && line.turn !== (second ? 'second' : 'first')) bits.push(`a going-${line.turn} line`);
                return ` <span class="dl-hand-muted">· ${escapeHtml(bits.join(' · '))}</span>`;
            };
            const items = [
                ...a.combos.full.map(line => `<li class="dl-line dl-line--live"><i class="fas fa-check" aria-hidden="true"></i><span><strong>${escapeHtml(line.title)}</strong>${meta(line)}</span></li>`),
                ...a.combos.near.slice(0, 3).map(({ line, missing, inDeck }) => `<li class="dl-line dl-line--near"><i class="far fa-circle" aria-hidden="true"></i><span>One card short of <strong>${escapeHtml(line.title)}</strong>: it also needs ${escapeHtml(missing)}${inDeck ? '' : ', and no copy is left in the Deck'}.${meta(line)}</span></li>`)
            ];
            parts.push(`<div class="dl-hand-lines">
                <p class="dl-hand-sub">Curated combo lines</p>
                ${items.length ? `<ul>${items.join('')}</ul>`
                    : `<p class="dl-hand-muted">None of the ${a.combos.total} curated line${a.combos.total === 1 ? '' : 's'} this list can play starts from this hand.</p>`}
            </div>`);
        }

        parts.push(`<details class="dl-hand-how">
            <summary>How it’s worked out</summary>
            ${RULES_HTML}
            ${a.combos.total ? '<p>Curated lines are the site’s combo-lab lines whose cards are all in this list. A line counts when every card it starts with in hand is here.</p>' : ''}
        </details>`);
        return parts.join('');
    }

    // How a hand is judged, in words
    const RULES_HTML = `<p>Each card’s roles come from the card database’s gameplay tags and the actions behind them, as they are today.</p>
            <ul>
                <li><strong>Starter</strong>: one of its effects takes a card from your Deck with nothing else needed. It’s the same rule as the card browser’s Small World score.</li>
                <li><strong>Search</strong>: a generic searcher. It counts as a starter while a starter it can fetch is still in the Deck. <strong>Small World</strong> counts when a monster in hand reaches a starter in the Deck.</li>
                <li><strong>Extender</strong>: Special Summons itself or another monster once you’ve started.</li>
                <li><strong>Hand trap</strong>: used from the hand during your opponent’s turn. <strong>Breaker</strong>: removes or negates cards on your opponent’s field.</li>
                <li><strong>Needs setup</strong>: a monster that can’t reach the field on its own (Level 5 or higher, a Ritual Monster, or one that can’t be Normal Summoned).</li>
            </ul>
            <p><strong>Brick</strong>: no starter (shown as “No starter” in lists with few one-card starters). <strong>Playable</strong>: one. <strong>Strong</strong>: a starter and an extender, or two different starters. <strong>Ideal</strong>: two different starters and a hand trap (or, going second, a breaker). Two copies of one starter count once, since most starters work once per turn.</p>`;

    // ---------- Simulated opening hands (handSampler) ----------

    const SIMULATED = 10000;
    const VERDICT_RULES = {
        brick: 'no starter', playable: 'one starter', strong: 'a starter and an extender, or two starters',
        ideal: 'two starters and interaction', unrated: 'no known starter, and a card without data'
    };

    function share(n) {
        const p = 100 * n / SIMULATED;
        return n && p < 1 ? '<1%' : n < SIMULATED && p > 99 ? '>99%' : `${Math.round(p)}%`;
    }

    // Both ways to open, SIMULATED hands each: [{ label, size, counts }]. In slices, so a slow phone
    // stays responsive.
    async function simulate(list, data) {
        const runs = [['Going first', 5], ['Going second', 6]].map(([label, size]) => ({ label, size, draw: handSampler(list, data, size) }));
        for (let drawn = 0; drawn < SIMULATED; drawn += 1000) {
            await new Promise(resolve => setTimeout(resolve));
            runs.forEach(run => { run.counts = run.draw(1000); });
        }
        return runs;
    }

    const levelName = (level, data) => (level === 'unrated' ? 'Not rated' : verdictLabel(level, data));
    const levelTone = (level, data) => `dl-odds--${level === 'brick' && fewStarters(data) ? 'soft' : level}`;
    const levelRule = (level, data) => (level === 'brick' && fewStarters(data) ? 'no card that starts alone' : VERDICT_RULES[level]);
    const levelsIn = runs => [...Object.keys(VERDICTS), 'unrated'].filter(level => level !== 'unrated' || runs.some(run => run.counts.unrated));

    // One run: its name and its bar. `note` goes behind the hand size.
    function oddsRowHtml(run, data, levels, note = '') {
        const bar = levels.filter(level => run.counts[level]).map(level => {
            const n = run.counts[level];
            // decklist.css hides the number in a block too narrow for it; the table has them all
            return `<span class="dl-odds-part ${levelTone(level, data)}" style="flex-grow: ${n}" title="${escapeHtml(`${levelName(level, data)}: ${share(n)} (${n.toLocaleString('en-US')} of ${SIMULATED.toLocaleString('en-US')} hands)`)}"><span>${share(n)}</span></span>`;
        }).join('');
        return `
                <div class="dl-odds-row">
                    <p class="dl-odds-name">${run.label} <span class="dl-hand-muted">${run.size} cards${note}</span></p>
                    <div class="dl-odds-bar" role="img" aria-label="${escapeHtml(`${run.label}: ${levels.map(level => `${levelName(level, data)} ${share(run.counts[level])}`).join(', ')}`)}">${bar}</div>
                </div>`;
    }

    // `entries`: [{ level, data }], one per colour
    const oddsLegendHtml = entries => `<ul class="dl-odds-legend">${entries.map(({ level, data }) => `<li><span class="dl-odds-key ${levelTone(level, data)}" aria-hidden="true"></span><span><strong>${levelName(level, data)}</strong> <span class="dl-hand-muted">${levelRule(level, data)}</span></span></li>`).join('')}</ul>`;

    // What the numbers can't tell about this list
    function oddsCaveatsHtml(data, levels) {
        const unknown = Object.keys(data.cards).filter(n => data.cards[n].roles.includes('nodata'));
        const note = text => `<p class="dl-hand-caveat"><i class="fas fa-info-circle" aria-hidden="true"></i> ${escapeHtml(text)}</p>`;
        return (starterCaveat(data) ? note(starterCaveat(data)) : '')
            + (unknown.length && levels.includes('unrated') ? note(`The card database has no data for ${joinNames(unknown)} yet, so some hands can’t be rated.`) : '');
    }

    function oddsHtml(runs, data) {
        const levels = levelsIn(runs);
        return `
            <div class="dl-odds-head">
                <p class="dl-label">Opening hands</p>
                <p class="dl-hand-muted">${SIMULATED.toLocaleString('en-US')} simulated hands each way</p>
            </div>
            ${runs.map(run => oddsRowHtml(run, data, levels)).join('')}
            ${oddsLegendHtml(levels.map(level => ({ level, data })))}
            ${oddsCaveatsHtml(data, levels)}
            <details class="dl-hand-how">
                <summary>Number of hands</summary>
                <table class="dl-odds-table">
                    <thead><tr><th scope="col">Out of ${SIMULATED.toLocaleString('en-US')}</th>${runs.map(run => `<th scope="col">${run.label}</th>`).join('')}</tr></thead>
                    <tbody>${levels.map(level => `<tr><th scope="row">${levelName(level, data)}</th>${runs.map(run => `<td>${run.counts[level].toLocaleString('en-US')}</td>`).join('')}</tr>`).join('')}</tbody>
                </table>
                <p>Interaction is a hand trap or, going second, also a breaker. Two copies of one starter count once.</p>
            </details>`;
    }

    /**
     * Opening hands of lists that aren't test decks, next to each other: the two decks of a duel
     * (replay-analyzer.js). `decks`: [{ title (HTML), name, archetypes, list, turn: 'first'|'second'|null }],
     * where `turn` is how the deck started that duel. Resolves to HTML; rejects when the card database can't be read.
     */
    async function compareDecksHtml(decks) {
        const results = await Promise.all(decks.map(async deck => {
            const data = await loadTournamentRoles(deck.archetypes, deck.list);
            const runs = data.starterCopies ? await simulate(deck.list, data) : null;
            return Object.assign({}, deck, { data, runs, levels: runs ? levelsIn(runs) : [] });
        }));
        const rated = results.filter(r => r.runs);
        const legend = new Map(rated.flatMap(r => r.levels.map(level => [levelTone(level, r.data), { level, data: r.data }])));
        const order = [...Object.keys(VERDICTS), 'unrated'];
        const starts = ({ counts }) => counts.playable + counts.strong + counts.ideal;

        const deckHtml = r => `
            <div class="dl-odds-deck">
                <div class="dl-odds-title">${r.title}</div>
                ${r.runs ? `
                <p class="dl-odds-sum"><strong>${share(starts(r.runs[0]))}</strong> of hands going first ${fewStarters(r.data) ? 'have a card that starts alone' : 'can start a turn'}</p>
                ${r.runs.map(run => oddsRowHtml(run, r.data, r.levels, run.label === `Going ${r.turn}` ? ', as in this duel' : '')).join('')}
                ${oddsCaveatsHtml(r.data, r.levels)}` : `<p class="dl-hand-note">${escapeHtml(starterCaveat(r.data))}</p>`}
            </div>`;
        const table = r => `
                <table class="dl-odds-table">
                    <thead><tr><th scope="col">${escapeHtml(r.name)}, out of ${SIMULATED.toLocaleString('en-US')}</th>${r.runs.map(run => `<th scope="col">${run.label}</th>`).join('')}</tr></thead>
                    <tbody>${r.levels.map(level => `<tr><th scope="row">${levelName(level, r.data)}</th>${r.runs.map(run => `<td>${run.counts[level].toLocaleString('en-US')}</td>`).join('')}</tr>`).join('')}</tbody>
                </table>`;
        return `<div class="dl-root dl-odds dl-odds--compare">
            <p class="dl-hand-muted">How consistent each deck is: ${SIMULATED.toLocaleString('en-US')} opening hands drawn from it going first, and as many going second.</p>
            <div class="dl-odds-decks">${results.map(deckHtml).join('')}</div>
            ${rated.length ? `${oddsLegendHtml([...legend.values()].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level)))}
            <details class="dl-hand-how">
                <summary>How it’s worked out, and the number of hands</summary>
                <div class="dl-odds-tables">${rated.map(table).join('')}</div>
                ${RULES_HTML}
            </details>` : ''}
        </div>`;
    }

    function genesysHtml(genesys, n) {
        if (!genesys) return '';
        const { isLegal, totalPoints, budget, remainingPoints, violations, pointedCards } = genesys;
        const pct = Math.min(100, (totalPoints / budget) * 100);
        const meterColorCls = totalPoints > budget ? 'dl-genesys-bar--over' : totalPoints > 70 ? 'dl-genesys-bar--mid' : 'dl-genesys-bar--ok';

        let violationsHtml = '';
        if (violations.length) {
            violationsHtml = `<ul class="dl-genesys-violations">
                ${violations.map(v => `<li><i class="fas fa-times-circle" aria-hidden="true"></i> <span>${escapeHtml(v.message)}</span></li>`).join('')}
            </ul>`;
        }

        let breakdownHtml = '';
        if (pointedCards.length) {
            breakdownHtml = `
                <details class="dl-genesys-details"${pointedCards.length <= 4 ? ' open' : ''}>
                    <summary class="dl-genesys-summary">
                        <span>Point breakdown (${pointedCards.length} pointed card${pointedCards.length > 1 ? 's' : ''}, ${totalPoints} pts total)</span>
                        <i class="fas fa-chevron-down dl-genesys-chevron" aria-hidden="true"></i>
                    </summary>
                    <div class="dl-genesys-grid">
                        ${pointedCards.map(c => `
                            <div class="dl-genesys-row">
                                <span class="dl-genesys-name" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span>
                                <span class="dl-genesys-count">×${c.count}</span>
                                <span class="dl-genesys-cost dl-genesys-cost--${c.pointsEach >= 50 ? 'high' : c.pointsEach >= 20 ? 'mid' : 'low'}">
                                    ${c.count > 1 ? `${c.pointsEach} × ${c.count} = ${c.pointsTotal} pts` : `${c.pointsTotal} pts`}
                                </span>
                            </div>
                        `).join('')}
                    </div>
                </details>
            `;
        } else {
            breakdownHtml = `<p class="dl-genesys-free"><i class="fas fa-check-circle" aria-hidden="true"></i> All cards in this test deck cost 0 points (free).</p>`;
        }

        const idAttr = n ? ` id="dl-genesys-${n}"` : '';

        return `
            <div class="dl-genesys ${isLegal ? 'dl-genesys--legal' : 'dl-genesys--illegal'}"${idAttr} hidden>
                <div class="dl-genesys-header">
                    <div class="dl-genesys-title-area">
                        <span class="dl-genesys-icon"><i class="fas fa-cube" aria-hidden="true"></i></span>
                        <div>
                            <p class="dl-genesys-title">Genesys Format Verification</p>
                            <p class="dl-genesys-subtitle">${isLegal
                                ? `<span class="dl-tag dl-tag--success"><i class="fas fa-check" aria-hidden="true"></i> Genesys Legal</span> · All format criteria met`
                                : `<span class="dl-tag dl-tag--danger"><i class="fas fa-times" aria-hidden="true"></i> Not Genesys Legal</span> · Format requirements not met`}</p>
                        </div>
                    </div>
                    <div class="dl-genesys-header-right">
                        <div class="dl-genesys-score">
                            <span class="dl-genesys-score-num">${totalPoints}</span>
                            <span class="dl-genesys-score-cap">/ ${budget} pts</span>
                        </div>
                        <button type="button" class="dl-genesys-close" data-dl-act="genesys-close" title="Close Genesys verification" aria-label="Close Genesys verification">
                            <i class="fas fa-times" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
                <div class="dl-genesys-meter" role="progressbar" aria-valuenow="${totalPoints}" aria-valuemin="0" aria-valuemax="${budget}">
                    <div class="dl-genesys-bar ${meterColorCls}" style="width: ${pct}%"></div>
                </div>
                <div class="dl-genesys-meter-labels">
                    <span>${totalPoints <= budget ? `${remainingPoints} point${remainingPoints === 1 ? '' : 's'} budget remaining` : `${totalPoints - budget} point${totalPoints - budget === 1 ? '' : 's'} over 100-pt budget`}</span>
                    <span>100 pts deck cap</span>
                </div>
                ${violationsHtml}
                ${breakdownHtml}
                <div class="dl-genesys-footer">
                    <span class="dl-genesys-hint"><i class="fas fa-magic" aria-hidden="true"></i> Pure Genesys test decks are planned for all decklists — this toggle will switch to them directly!</span>
                </div>
            </div>
        `;
    }

    // The panel "Draw a hand" opens; attachTools() runs it. `closable` adds a Hide button.
    function handPanelHtml({ button = 'dl-btn', closable = false } = {}) {
        return `
                <div class="dl-hand" hidden>
                    <div class="dl-hand-head">
                        <p class="dl-label">Opening hand</p>
                        <div class="dl-seg" role="group" aria-label="Hand size">
                            <button type="button" data-dl-size="5" aria-pressed="true">Going first · 5</button>
                            <button type="button" data-dl-size="6" aria-pressed="false">Going second · 6</button>
                        </div>
                        <button type="button" class="${button}" data-dl-act="redraw"><i class="fas fa-redo-alt" aria-hidden="true"></i><span>Draw again</span></button>
                        ${closable ? `<button type="button" class="${button}" data-dl-act="hide-hand"><i class="fas fa-times" aria-hidden="true"></i><span>Hide</span></button>` : ''}
                    </div>
                    <div class="dl-cards dl-hand-cards"></div>
                    <div class="dl-hand-report" aria-live="polite"></div>
                </div>`;
    }

    async function render(container, archetype, { headingLevel = 3 } = {}) {
        container.classList.add('dl-root');
        container.innerHTML = '<p class="dl-loading"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Loading the test deck…</p>';

        let data;
        try {
            data = await loadList(archetype);
        } catch (error) {
            console.error('[DeckList]', error);
            container.innerHTML = `<p class="dl-issue dl-issue--error">The test deck couldn't be loaded. ${escapeHtml(error.message || '')}</p>`;
            return;
        }
        const { deck, list, banlistDate, genesys: genesysData } = data;
        const loader = root.CardLoader;
        const names = [...new Set([...list.main, ...list.extra].map(e => e.name))];
        if (loader && loader.preloadCards) await loader.preloadCards(names);
        if (loader && loader.fetchGenesysData) await loader.fetchGenesysData().catch(() => {});
        const record = cardLookup(loader);

        const currentFormat = (loader && loader.currentBanlistFormat) || 'tcg';
        const genesys = verifyGenesys(list, record, genesysData, currentFormat);

        const groups = [
            { kind: 'monster', label: 'Monsters' },
            { kind: 'spell', label: 'Spells' },
            { kind: 'trap', label: 'Traps' }
        ].map(g => ({ ...g, entries: list.main.filter(e => kindOf(record(e.name)) === g.kind) }));
        const total = entries => entries.reduce((s, e) => s + e.count, 0);
        const title = deck.title || `Pure ${archetype}`;
        const n = ++uid;
        const idMap = { n: 0, cards: {} };
        const h = `h${headingLevel}`;
        const reviewed = deck.status === 'reviewed';

        let genesysChipText = '';
        let genesysChipTitle = '';
        if (genesys.isLegal) {
            genesysChipText = `Genesys Legal · ${genesys.totalPoints} pts`;
            genesysChipTitle = `Genesys Format: Legal (${genesys.totalPoints} / 100 pts used, no Links or Pendulums)`;
        } else {
            const shortReasons = [];
            if (genesys.totalPoints > 100) shortReasons.push(`${genesys.totalPoints}/100 pts`);
            if (genesys.linkMonsters.length) {
                const linkCount = genesys.linkMonsters.reduce((s, m) => s + m.count, 0);
                shortReasons.push(`${linkCount} Link${linkCount > 1 ? 's' : ''}`);
            }
            if (genesys.pendulumMonsters.length) {
                const pendCount = genesys.pendulumMonsters.reduce((s, m) => s + m.count, 0);
                shortReasons.push(`${pendCount} Pendulum${pendCount > 1 ? 's' : ''}`);
            }
            genesysChipText = `Genesys: ${genesys.totalPoints} pts (${shortReasons.join(', ') || 'Not Legal'})`;
            genesysChipTitle = `Genesys Format: Not Legal. ${genesys.violations.map(v => v.message).join(' ')}`;
        }

        container.innerHTML = `
            <div class="dl-panel">
                <div class="dl-head">
                    <div class="dl-heading">
                        <p class="dl-kicker">Pure test deck · TCG</p>
                        <${h} class="dl-title" id="dl-title-${n}" tabindex="-1">${escapeHtml(title)}</${h}>
                        <p class="dl-meta">
                            <span class="dl-chip ${reviewed ? 'dl-chip--reviewed' : 'dl-chip--draft'}"
                                title="${reviewed ? 'Checked by hand' : 'Assembled from official card text and the page’s combo lines; not yet play-tested'}">${reviewed ? 'Reviewed' : 'Draft'}</span>
                            <span>${reviewed ? 'Reviewed' : 'Drafted'} ${escapeHtml(formatDate(deck.reviewed))}</span>
                            ${banlistDate ? `<span aria-hidden="true">·</span><span>Banlist of ${escapeHtml(formatDate(banlistDate))}</span>` : ''}
                            <span aria-hidden="true">·</span>
                            <button type="button" class="dl-chip dl-chip--button ${genesys.isLegal ? 'dl-chip--genesys-legal' : 'dl-chip--genesys-illegal'}"
                                data-dl-act="genesys" aria-controls="dl-genesys-${n}" aria-expanded="false"
                                title="${escapeHtml(genesysChipTitle)} · Click to view verification"><i class="fas fa-cube" aria-hidden="true"></i> ${escapeHtml(genesysChipText)}</button>
                        </p>
                    </div>
                    <div class="dl-actions">
                        <button type="button" class="dl-btn dl-btn--genesys ${genesys.isLegal ? 'dl-btn--genesys-legal' : 'dl-btn--genesys-illegal'}"
                            data-dl-act="genesys" aria-controls="dl-genesys-${n}" aria-expanded="false"
                            title="Genesys verification & points breakdown (Click to toggle)"><i class="fas fa-cube" aria-hidden="true"></i><span>Genesys (${genesys.totalPoints} pts)</span><i class="fas fa-chevron-down dl-btn-chevron" aria-hidden="true"></i></button>
                        <button type="button" class="dl-btn dl-btn--primary" data-dl-act="hand"><i class="fas fa-hand-sparkles" aria-hidden="true"></i><span>Draw a hand</span></button>
                        <button type="button" class="dl-btn" data-dl-act="ydk" title="For EDOPro, YGO Omega or YGOProDeck’s deck builder"><i class="fas fa-download" aria-hidden="true"></i><span>Download .ydk</span></button>
                        <button type="button" class="dl-btn" data-dl-act="ydke" title="Paste into EDOPro’s or YGO Omega’s deck editor"><i class="fas fa-link" aria-hidden="true"></i><span>Copy ydke link</span></button>
                        <button type="button" class="dl-btn" data-dl-act="text"><i class="far fa-copy" aria-hidden="true"></i><span>Copy as text</span></button>
                    </div>
                </div>
                <p class="dl-status" role="status" aria-live="polite"></p>
                <div class="dl-odds" aria-busy="true"><p class="dl-hand-note">Simulating opening hands…</p></div>
                ${summaryHtml(deck.summary)}
                ${issuesHtml(list.issues)}
                ${genesysHtml(genesys, n)}
                ${handPanelHtml()}
                <div class="dl-zone">
                    <p class="dl-label">Main Deck <span class="dl-count">${total(list.main)}</span></p>
                    ${groups.filter(g => g.entries.length).map(g => `
                        <p class="dl-sublabel">${g.label} · ${total(g.entries)}</p>
                        <div class="dl-cards">${slotsHtml(g.entries, deck, idMap, `dl${n}`, genesys, record)}</div>`).join('')}
                </div>
                <div class="dl-zone">
                    <p class="dl-label">Extra Deck <span class="dl-count">${total(list.extra)}</span></p>
                    <div class="dl-cards">${slotsHtml(list.extra, deck, idMap, `dl${n}`, genesys, record)}</div>
                </div>
                <div class="dl-foot" data-suggest-anchor>
                    <p class="dl-legend">
                        <span><span class="dl-swatch dl-swatch--generic" aria-hidden="true"></span>Generic cards any deck can run</span>
                        <span><span class="dl-swatch dl-swatch--outside" aria-hidden="true"></span>Outside cards this build makes an exception for</span>
                        <span class="dl-legend-pts"><span class="dl-swatch dl-swatch--pts" aria-hidden="true"></span>Genesys points cost</span>
                    </p>
                    <p class="dl-hint">Staples are topped up from the site’s shared list, so the deck stays legal when the banlist changes. Hover a card for its role (and Genesys cost when enabled); click it for the full text.</p>
                    <button type="button" class="dl-link" data-suggest="${escapeHtml(title)} test deck">Suggest a change to this list</button>
                </div>
            </div>`;

        function decorateCards(rootEl) {
            if (!rootEl) return;
            rootEl.querySelectorAll('.dl-card[data-card-name]').forEach(card => {
                const name = card.dataset.cardName;
                if (!name) return;
                const pts = genesys.getPoints(name);
                const rec = record(name);
                const isLink = rec ? isLinkCard(rec) : card.dataset.isLink === '1';
                const isPendulum = rec ? isPendulumCard(rec) : card.dataset.isPendulum === '1';

                card.querySelectorAll('.dl-card-badge').forEach(b => b.remove());

                if (pts > 0) {
                    card.classList.add('dl-card--pointed');
                    const badge = document.createElement('span');
                    const tier = pts >= 50 ? 'high' : pts >= 20 ? 'mid' : 'low';
                    badge.className = `dl-card-badge dl-card-pts dl-card-pts--${tier}`;
                    badge.textContent = `${pts}p`;
                    badge.title = `${pts} Genesys point${pts === 1 ? '' : 's'}`;
                    card.appendChild(badge);
                } else {
                    card.classList.remove('dl-card--pointed');
                }

                if (isLink || isPendulum) {
                    card.classList.add('dl-card--forbidden');
                    const banBadge = document.createElement('span');
                    banBadge.className = 'dl-card-badge dl-card-ban';
                    banBadge.innerHTML = '<i class="fas fa-ban" aria-hidden="true"></i>';
                    banBadge.title = `Forbidden in Genesys: ${isLink ? 'Link Monster' : 'Pendulum Monster'}`;
                    card.appendChild(banBadge);
                } else {
                    card.classList.remove('dl-card--forbidden');
                }
            });
        }

        decorateCards(container);
        if (loader && loader.loadCards) {
            Promise.resolve(loader.loadCards(idMap.cards)).then(() => {
                decorateCards(container);
            });
        }
        wire(container, { title, list, groups, record, n, decorateCards, loadRoles: () => loadHandRoles(data, record) });
    }

    /**
     * "Draw a hand", the simulated opening hands and the three exports for one list: the test deck's (wire)
     * and the featured list in "Recent Tournament Tops" (tournament-tops.js). `container` holds the
     * [data-dl-act] buttons (hand, ydk, ydke, text), a .dl-status line, handPanelHtml() and, for the
     * simulated hands, a .dl-odds box that fills once loadRoles() has run.
     *   list        { main, extra, side? } of { name, count } entries
     *   groups      [{ label, entries }] of the Main Deck, for the text export
     *   idOf        name -> passcode; `missing` lists the names it has none for
     *   title       the .ydk file's title line; `author` its "created by"; `file` its name
     *   textTitle   the heading of the text export
     *   handKey     prefix for the ids of the cards in hand, unique on the page
     *   loadRoles   () => Promise of handRoles()
     *   decorate    called with the hand's cards whenever they are drawn or their pictures arrive
     * Returns { run(act), loadRoles() }.
     */
    function attachTools(container, ctx) {
        const status = container.querySelector('.dl-status');
        const say = message => { status.textContent = message; };
        const decorate = ctx.decorate || (() => {});
        const exportable = () => {
            if (!ctx.missing || !ctx.missing.length) return true;
            say(`Card data didn't load for ${ctx.missing.join(', ')}, so the list can't be exported. Reload the page to try again.`);
            return false;
        };

        let handSize = 5;
        let draws = 0;
        let shown = null; // the hand on screen: { hand, rest } (rest = the Deck after the draw)
        let roles = null;   // handRoles() of this list
        let loading = null;
        const hand = container.querySelector('.dl-hand');
        const handCards = container.querySelector('.dl-hand-cards');
        const report = container.querySelector('.dl-hand-report');
        const odds = container.querySelector('.dl-odds');

        // A failed read is tried again on the next draw
        function loadRoles() {
            if (roles || loading) return;
            loading = ctx.loadRoles()
                .then(data => { roles = data; })
                .catch(error => console.warn('[DeckList] Hand report unavailable:', error))
                .then(() => {
                    loading = null;
                    paintReport();
                    return paintOdds();
                })
                .catch(error => console.error('[DeckList]', error));
        }

        function drawHand() {
            const pool = expand(ctx.list.main);
            for (let i = pool.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [pool[i], pool[j]] = [pool[j], pool[i]];
            }
            const prefix = `${ctx.handKey}${++draws}`;
            const cards = {};
            shown = { hand: pool.slice(0, handSize), rest: pool.slice(handSize) };
            handCards.innerHTML = shown.hand.map((name, i) => {
                cards[`${prefix}-${i}`] = name;
                return `<div class="dl-hand-slot">
                    <div class="card-placeholder dl-card dl-card--hand" id="${prefix}-${i}" data-card-name="${escapeHtml(name)}" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
                    <ul class="dl-roles" aria-label="Roles of ${escapeHtml(name)}"></ul>
                </div>`;
            }).join('');
            decorate(handCards);
            if (root.CardLoader && root.CardLoader.loadCards) {
                Promise.resolve(root.CardLoader.loadCards(cards)).then(() => decorate(handCards));
            }
            loadRoles();
            paintReport();
        }

        // Role chips under each card, then the verdict, the roles in this hand and the curated lines
        function paintReport() {
            if (!shown) return;
            if (!roles) {
                report.innerHTML = `<p class="dl-hand-note">${loading ? 'Working out what this hand can do…'
                    : 'The card database couldn’t be reached, so this hand isn’t judged. Draw again to retry.'}</p>`;
                return;
            }
            const second = handSize === 6;
            const analysis = analyzeHand(shown.hand, shown.rest, roles, { second });
            const lists = handCards.querySelectorAll('.dl-roles');
            analysis.cards.forEach((c, i) => {
                if (lists[i]) lists[i].innerHTML = c.chips.map(roleChipHtml).join('');
            });
            report.innerHTML = handReportHtml(analysis, roles, second);
        }

        async function paintOdds() {
            if (!odds) return;
            if (!roles) {
                odds.innerHTML = '<p class="dl-hand-note">The card database couldn’t be reached, so the opening hands couldn’t be simulated. Draw a hand to retry.</p>';
            } else if (!roles.starterCopies) {
                odds.innerHTML = `<p class="dl-label">Opening hands</p><p class="dl-hand-note">${escapeHtml(starterCaveat(roles))}</p>`;
            } else {
                odds.innerHTML = oddsHtml(await simulate(ctx.list, roles), roles);
            }
            odds.removeAttribute('aria-busy');
        }

        async function run(act) {
            if (act === 'hand') {
                say('');
                hand.hidden = false;
                drawHand();
                hand.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            } else if (act === 'redraw') {
                drawHand();
            } else if (act === 'hide-hand') {
                hand.hidden = true;
                const opener = container.querySelector('[data-dl-act="hand"]');
                if (opener) opener.focus();
            } else if (act === 'ydk') {
                if (!exportable()) return;
                const blob = new Blob([toYdk(ctx.list, ctx.idOf, ctx.title, ctx.author)], { type: 'text/plain' });
                const a = document.createElement('a');
                a.href = URL.createObjectURL(blob);
                a.download = `${slug(ctx.file || ctx.title) || 'deck'}.ydk`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                say('Downloaded. Open it from your simulator’s deck folder or its deck import.');
            } else if (act === 'ydke') {
                if (!exportable()) return;
                say(await copy(toYdke(ctx.list, ctx.idOf))
                    ? 'Copied the ydke link. Paste it into EDOPro’s or YGO Omega’s deck editor.'
                    : 'Copying was blocked by the browser. Use Download .ydk instead.');
            } else if (act === 'text') {
                say(await copy(toText(ctx.list, ctx.textTitle || ctx.title, ctx.groups))
                    ? 'Copied the list as text.'
                    : 'Copying was blocked by the browser.');
            }
        }

        container.addEventListener('click', event => {
            const sizeBtn = event.target.closest('[data-dl-size]');
            if (sizeBtn) {
                handSize = Number(sizeBtn.dataset.dlSize);
                container.querySelectorAll('[data-dl-size]').forEach(b => b.setAttribute('aria-pressed', String(b === sizeBtn)));
                drawHand();
                return;
            }
            const button = event.target.closest('[data-dl-act]');
            if (button) run(button.dataset.dlAct);
        });

        return { run, loadRoles };
    }

    function wire(container, ctx) {
        const names = [...new Set([...ctx.list.main, ...ctx.list.extra].map(e => e.name))];
        attachTools(container, {
            list: ctx.list,
            groups: ctx.groups.map(g => ({ label: g.label, entries: g.entries })),
            idOf: name => ctx.record(name).id,
            missing: names.filter(name => !(ctx.record(name) && ctx.record(name).id)),
            title: ctx.title,
            textTitle: `${ctx.title} (TCG test deck, ArcheType Nexus)`,
            handKey: `dl${ctx.n}-hand`,
            loadRoles: ctx.loadRoles,
            decorate: ctx.decorateCards
        }).loadRoles();

        function toggleGenesysMode(forceState) {
            const genesysPanel = container.querySelector('.dl-genesys');
            const panel = container.querySelector('.dl-panel');
            if (!genesysPanel || !panel) return;
            const willShow = typeof forceState === 'boolean' ? forceState : genesysPanel.hidden;
            genesysPanel.hidden = !willShow;
            container.classList.toggle('dl-show-genesys', willShow);
            panel.classList.toggle('dl-show-genesys', willShow);
            container.querySelectorAll('[data-dl-act="genesys"]').forEach(b => {
                b.setAttribute('aria-expanded', String(willShow));
                if (b.classList.contains('dl-btn')) b.classList.toggle('dl-btn--active', willShow);
                if (b.classList.contains('dl-chip')) b.classList.toggle('dl-chip--active', willShow);
            });
            container.querySelectorAll('.dl-card[data-title-genesys]').forEach(card => {
                card.title = willShow ? card.dataset.titleGenesys : card.dataset.titleTcg;
            });
            if (willShow) {
                genesysPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        }

        container.addEventListener('click', event => {
            const button = event.target.closest('[data-dl-act^="genesys"]');
            if (button) toggleGenesysMode(button.dataset.dlAct === 'genesys-close' ? false : undefined);
        });
    }

    async function copy(text) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch (error) {
            const area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            let ok = false;
            try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
            area.remove();
            return ok;
        }
    }

    // ---- Dialog ----

    let dialog = null;
    let dialogArchetype = null;
    let opener = null;
    let hashBefore = '';

    const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';

    function closeDialog() {
        if (!dialog || dialog.hidden) return;
        dialog.hidden = true;
        document.documentElement.classList.remove('dl-dialog-open');
        if (location.hash === '#test-deck') history.replaceState(null, '', hashBefore || location.pathname + location.search);
        if (opener && opener.focus) opener.focus();
    }

    function ensureDialog() {
        if (dialog) return dialog;
        dialog = document.createElement('div');
        dialog.className = 'dl-overlay';
        dialog.hidden = true;
        dialog.innerHTML = `
            <div class="dl-dialog" role="dialog" aria-modal="true">
                <button type="button" class="dl-close" aria-label="Close the test deck"><i class="fas fa-times" aria-hidden="true"></i></button>
                <div class="dl-dialog-body"></div>
            </div>`;
        document.body.appendChild(dialog);
        dialog.addEventListener('click', event => {
            if (event.target === dialog || event.target.closest('.dl-close')) closeDialog();
        });
        document.addEventListener('keydown', event => {
            if (dialog.hidden) return;
            if (event.key === 'Escape') {
                closeDialog();
            } else if (event.key === 'Tab') {
                // Keep Tab inside the dialog while it's open.
                const items = [...dialog.querySelectorAll(FOCUSABLE)].filter(el => el.offsetParent !== null);
                if (!items.length) return;
                const first = items[0];
                const last = items[items.length - 1];
                if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
                    event.preventDefault();
                    last.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                    event.preventDefault();
                    first.focus();
                }
            }
        });
        return dialog;
    }

    function open(archetype, trigger) {
        opener = trigger || document.activeElement;
        const overlay = ensureDialog();
        const body = overlay.querySelector('.dl-dialog-body');
        if (dialogArchetype !== archetype) {
            dialogArchetype = archetype;
            render(body, archetype, { headingLevel: 2 }).then(() => {
                const heading = body.querySelector('.dl-title');
                if (heading) overlay.querySelector('.dl-dialog').setAttribute('aria-labelledby', heading.id);
            });
        }
        if (location.hash !== '#test-deck') {
            hashBefore = location.hash;
            history.replaceState(null, '', '#test-deck');
        }
        overlay.hidden = false;
        document.documentElement.classList.add('dl-dialog-open');
        overlay.querySelector('.dl-close').focus();
    }

    return Object.assign(core, { render, open, close: closeDialog, attachTools, handPanelHtml, loadTournamentRoles, compareDecksHtml });
});
