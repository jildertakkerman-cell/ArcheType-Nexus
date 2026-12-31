// scripts/lib/search-links.js
// Reads from the card texts which cards can get which other cards out of the Deck: add them to the hand, Special
// Summon them, Set or place them, or send or banish them. scripts/build-search-links.js turns the result into the
// Search map's data.
//
// Every effect of the form "<verb> <what> from your Deck <limits>" becomes a list of tests ("Snake-Eye" name, monster,
// Level 1, FIRE, not itself), and every Main Deck card that passes them all is a link. What it leaves out on purpose:
//   - effects open to nearly every card ("send 1 card from your Deck to the GY"). Of "Set 1 Normal Trap from your Deck",
//     which can get well over a thousand, only the Traps are links that get another card out of the Deck from the GY: the
//     ones it goes on with. Their `of` counts them all, so none of these is a short list
//   - effects that depend on the game ("with the same Level the Tributed monster had"), unless they name an archetype:
//     then all its cards count, because each of them can be the one
//   - Special Summons of monsters with their own Summoning rule (Ritual Monsters, "Must be Special Summoned by ..."),
//     unless the effect ignores Summoning conditions
// "1 Ritual Monster mentioned on that card", after "send 1 Ritual Spell", is every Ritual Monster that a Ritual Spell
// mentions; "1 of the Fusion Materials listed on that card" every monster that a Fusion Monster lists.
//
// Which cards belong to a quoted name comes from the duel engine's archetype codes (cards.cdb), because names mislead:
// "Alchemic Magician" isn't a "Magician" card. Cards the engine doesn't have yet go by their name.
'use strict';

const RITUAL = 2, SPELL = 7, TRAP = 8;
const NAME = /["“]([^"”]+)["”]/g;
const ATTRIBUTES = ['LIGHT', 'DARK', 'EARTH', 'WATER', 'FIRE', 'WIND', 'DIVINE'];
const SUBTYPES = ['Tuner', 'Pendulum', 'Union', 'Gemini', 'Flip', 'Spirit', 'Toon'];
const KIND = { add: 'add', 'special summon': 'summon', set: 'set', place: 'set', send: 'gy', banish: 'gy' };
const KINDS = ['add', 'summon', 'set', 'gy'];
const BY_NAME = 'By name', OTHER = 'Other searches'; // see lookingFor

// Not the "Set" in "that cannot be Normal Summoned/Set"
const VERBS = 'add|special summon|(?<!\\/)set|send|place|take|banish|reveal';
const FROM_DECK = '(?:hand, |hand or |hand and\\/or |GY, |GY or |field, |hand, GY, )?(?:Main )?Deck'
    + '(?:,? (?:or|and\\/or) (?:GY|Graveyard|hand|banishment|(?:face-up )?Extra Deck)|, (?:GY|Graveyard|banishment|and\\/or face-up field|Extra Deck)(?:,? (?:or|and\\/or) (?:banishment|GY|Extra Deck))?)?';
const CLAUSE = new RegExp(`\\b(${VERBS})\\b((?:(?!\\b(?:${VERBS}|equip(?! Spell)|discard)\\b)[^.;●])*?)\\bfrom (?:either |among )?(?:your |the )?(${FROM_DECK})`, 'gi');

// "mentioned on that card", "whose name is specifically listed on that revealed monster": which card that is, is the last
// one of these before it
const ON_THAT = /,? ?(?:whose (?:card )?names? (?:is|are) |(?:that|which) (?:is|are) )?(?:specifically )?(?:mentioned|listed|written) on (?:that|it\b|the card)(?: (?:revealed |sent )?(?:card|monster|(?:Ritual|Fusion|Synchro|Xyz) (?:Spell|Monster)))?(?: you revealed)?/i;
const HOST = /(?:["“]([^"”]+)["”] )?\b(Ritual Spell|Fusion Monster|Synchro Monster|Xyz Monster)\b/g;
const HOST_KIND = { 'Fusion Monster': 3, 'Synchro Monster': 4, 'Xyz Monster': 5, 'Ritual Spell': SPELL };

/** Whether a card with this text does something from the GY. */
const FROM_GY = /\bthis card\b[^.;●]{0,90}\b(?:GY|Graveyard)\b/i;
/** "Set 1 Normal Trap from your Deck that can only be activated when an attack is declared". */
const ON_ATTACK = /\bthat can only be activated when an attack is declared\b/i;

const plain = name => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const words = text => new RegExp(`\\b(?:${text})\\b`);

/** What limits the choice after "from your Deck": "to your hand with 1500 or less ATK, except ..." */
function limits(tail) {
    const rest = tail
        .replace(/^,? ?(?:either )?(?:face-up |face-down )?(?:to (?:your|the) (?:hand|GY|Graveyard)|on (?:the top|your field)|in (?:face-up |face-down )?(?:Attack|Defense) Position|face-up|face-down|directly)(?: or (?:Special Summon|Set) it)?/i, '')
        .split(/,? (?:then|also|but (?!not\b)|and (?:if|you|either|add|place|Special)|also|for the rest|until|by |ignoring|to (?:your|the) (?:zone|field))/i)[0];
    return /^,? ?(?:with|whose|that|which|except|but not|of|equal|on which|based|or less|written|mentioned)\b/i.test(rest) ? rest : '';
}

function reader(cards, sets) {
    const main = cards.filter(c => c.kind <= RITUAL || c.kind >= SPELL);
    const byName = new Map(cards.map(c => [c.plain, c]));
    const types = [...new Set(cards.map(c => c.type).filter(Boolean))].sort((a, b) => b.length - a.length);
    const quoted = new Map(cards.map(c => [c.id, [...c.text.matchAll(NAME)].map(m => plain(m[1]))]));
    // "This card is always treated as a "..." card"
    const treated = new Map(cards.map(c => [c.id, [...c.text.matchAll(/always treated as (?:an? )?(.+?) cards?/gi)]
        .flatMap(m => [...m[1].matchAll(NAME)].map(q => plain(q[1])))]));

    const families = new Map();
    /** The cards of a quoted archetype name. */
    function family(name) {
        if (!families.has(name)) {
            // "D/D" and "U.A." are DD and UA in the engine's list
            const codes = sets.names.get(name) || sets.names.get(name.replace(/ /g, ''));
            const byText = c => ` ${c.plain} `.includes(` ${name}`)
                || (name.length > 5 && c.plain.replace(/ /g, '').includes(name.replace(/ /g, '')))
                || treated.get(c.id).some(t => t.includes(name));
            families.set(name, new Set(cards.filter(c => (codes && sets.known.has(c.id) ? codes.has(c.id) : byText(c))).map(c => c.id)));
        }
        return families.get(name);
    }

    /** The cards that are mentioned on a card of this kind: those that a Ritual Spell names, or a Fusion Monster as its materials. */
    function mentionedOn(kind, name) {
        const f = name && family(plain(name)), hosts = cards.filter(c => c.kind === HOST_KIND[kind] && (kind !== 'Ritual Spell' || c.property === 'Ritual') && (!f || f.has(c.id)));
        const fusion = kind === 'Fusion Monster', names = hosts.flatMap(c => [...(fusion ? c.text.split('\n')[0] : c.text).matchAll(NAME)].map(m => plain(m[1])));
        return new Set(names.map(n => byName.get(n)).filter(c => c && (!fusion || c.kind < SPELL)).map(c => c.id));
    }

    /**
     * The tests one "1 Level 4 or lower "X" monster" stands for, or null when the text doesn't say enough. `soFar` is the
     * text up to there. open: it's any Normal Trap.
     */
    function tests(what, limit, self, soFar) {
        const all = [];
        const not = [];
        let named = false;  // names an archetype or a card
        let exact = false;  // names the card itself
        let narrow = 0;     // how much the rest narrows it down; under 1 it's open to nearly every card
        let open = false;
        let s = ` ${what} ${limit} `;

        // ", except "X"", "except a DARK or LIGHT monster"
        s = s.replace(/,? \(?(?:except|but not|other than)\b([^)]*)\)?/i, (_, rest) => {
            const names = [...rest.matchAll(NAME)].map(q => plain(q[1]));
            if (names.length) not.push(c => names.includes(c.plain));
            else {
                const attributes = ATTRIBUTES.filter(a => words(a).test(rest));
                if (attributes.length) not.push(c => attributes.includes(c.attribute));
                if (/Ritual Monster/.test(rest)) not.push(c => c.kind === RITUAL);
                const property = (rest.match(/\b(Continuous|Quick-Play|Field|Equip|Counter|Ritual) (?:Spell|Trap)/) || [])[1];
                if (property) not.push(c => c.property === property);
                const type = types.find(t => words(t).test(rest));
                if (type) not.push(c => c.type === type);
            }
            if (/this card|itself/i.test(rest)) not.push(c => c.id === self.id);
            return ' ';
        });
        s = s.replace(/\bnon-["“]([^"”]+)["”]/gi, (_, n) => { const f = family(plain(n)); not.push(c => f.has(c.id)); return ' '; });
        s = s.replace(new RegExp(`\\bnon-(${types.map(t => t.replace(/[ -]/g, '[ -]')).join('|')}|[A-Z][A-Za-z]+)`, 'g'), (_, w) => {
            if (types.includes(w)) { not.push(c => c.type === w); return ' '; }
            if (ATTRIBUTES.includes(w)) not.push(c => c.attribute === w);
            else if (SUBTYPES.includes(w)) not.push(c => c.subtypes.includes(w));
            else if (w === 'Effect') not.push(c => c.kind !== 0);
            else if (w === 'Ritual') not.push(c => c.kind === RITUAL);
            return ' ';
        });

        // "mentioned on that card"
        const host = ON_THAT.test(s) && [...soFar.matchAll(HOST)].pop();
        if (host) {
            const those = mentionedOn(host[2], host[1]);
            all.push(c => those.has(c.id));
            narrow++;
            s = s.replace(ON_THAT, ' ');
        }

        // "that mentions "X"", "that lists a "Destiny HERO" monster's card name", or without the "that"
        const mentions = '(?:that |which )?(?:specifically )?(?:mentions?|lists?) ';
        s = s.replace(new RegExp(`${mentions}an? ["“]([^"”]+)["”] (?:card|monster)s?(?:'s card name| by name)?(?: in its text)?`, 'gi'), (_, n) => {
            const f = family(plain(n));
            all.push(c => quoted.get(c.id).some(q => byName.has(q) && f.has(byName.get(q).id)));
            named = true;
            return ' ';
        });
        s = s.replace(new RegExp(`${mentions}(?:the (?:card|name)s? (?:of )?)?((?:["“][^"”]+["”](?:,? (?:and\\/or|or|and) )?)+)(?: in its (?:card )?text)?`, 'gi'), (_, list) => {
            const names = [...list.matchAll(NAME)].map(q => plain(q[1]));
            all.push(c => names.some(n => quoted.get(c.id).includes(n)));
            named = true;
            return ' ';
        });

        const names = [...s.matchAll(NAME)];
        if (names.length) {
            named = true;
            const last = names[names.length - 1];
            const after = s.slice(last.index + last[0].length).trim();
            const list = names.map(q => plain(q[1]));
            // "Snake-Eye" monster: an archetype. "Exchange of the Spirit": a card.
            // Each word may fit only one of the alternatives, or a long phrase takes exponential time to refuse.
            if (/^(?:(?:\([^)]*\)|[a-z][a-z-]*|\d+|non-[a-z-]*[^\sa-z-]\S*) )*(?:monsters?|cards?|spells?|traps?|spells?\/traps?|tuners?)\b/i.test(after)) {
                const f = list.map(family);
                all.push(c => f.some(x => x.has(c.id)));
            } else {
                exact = list.some(n => byName.has(n));
                if (exact) all.push(c => list.includes(c.plain));
                else { const f = list.map(family); all.push(c => f.some(x => x.has(c.id))); }
            }
            s = s.replace(NAME, ' ');
        }

        if (!exact) {
            // The kind of card is in the phrase itself; the limits mention other cards ("whose Level equals the number of Spells")
            const main = what.replace(NAME, ' ');
            const spells = /\bspells?\b/i.test(main), traps = /\btraps?\b/i.test(main), monsters = /\bmonsters?\b|\btuners?\b/i.test(main);
            if (/\b(?:Fusion|Synchro|Xyz|Link) Monster/.test(main)) return null; // from the Extra Deck
            if (spells || traps || monsters) all.push(c => (monsters && c.kind <= RITUAL) || (spells && c.kind === SPELL) || (traps && c.kind === TRAP));
            const properties = [...s.matchAll(/\b(Continuous|Quick-Play|Field|Equip|Counter)\b/g)].map(m => m[1]);
            if (/\bRitual Spell/.test(s)) properties.push('Ritual');
            if (properties.length) { narrow++; all.push(c => (monsters && c.kind <= RITUAL) || properties.includes(c.property)); }
            else if (/\bNormal (?:Spell|Trap)/.test(s)) all.push(c => (monsters && c.kind <= RITUAL) || c.property === 'Normal');
            if (/\bRitual (?:\S+ ){0,2}monster/i.test(s)) { narrow++; all.push(c => c.kind === RITUAL || c.kind >= SPELL); }
            if (/\bNormal (?:\S+ ){0,2}monster/i.test(s)) { narrow++; all.push(c => c.kind === 0 || c.kind >= SPELL); }
            if (/\bEffect Monster/.test(main)) all.push(c => c.kind !== 0);
            for (const sub of SUBTYPES) if (words(`${sub}(?! Scale| Zone)`).test(s)) { narrow++; all.push(c => c.subtypes.includes(sub)); }

            const level = s.match(/\bLevel (\d+)(?:(?: ?- ?| to )(\d+)|((?:~\d+)+))?(?: or (lower|below|higher))?/i);
            if (level) {
                narrow += .5;
                const a = Number(level[1]);
                const others = (level[3] || '').match(/\d+/g);
                if (level[2]) all.push(c => c.level >= a && c.level <= Number(level[2]));
                else if (others) all.push(c => [a, ...others.map(Number)].includes(c.level));
                else if (/lower|below/i.test(level[4] || '')) all.push(c => c.level > 0 && c.level <= a);
                else if (level[4]) all.push(c => c.level >= a);
                else all.push(c => c.level === a);
            }
            // "1500 or less ATK", "1500 ATK and 200 DEF", "0 ATK and DEF", "? ATK"
            const stats = [...s.matchAll(/(\d+|\?)( or (?:less|lower|more|higher))? (ATK|DEF)(?:( and | or |\/)(DEF)\b)?/g)];
            for (const [, value, how, stat, , also] of stats) {
                narrow += .5;
                for (const key of [stat, also].filter(Boolean).map(k => k.toLowerCase())) {
                    if (value === '?') { narrow++; all.push(c => c.kind <= RITUAL && c[key] < 0); continue; }
                    const n = Number(value);
                    all.push(c => c.kind <= RITUAL && c[key] >= 0 && (!how ? c[key] === n : /less|lower/.test(how) ? c[key] <= n : c[key] >= n));
                }
            }
            const attributes = ATTRIBUTES.filter(a => words(a).test(s));
            if (attributes.length) { narrow++; all.push(c => attributes.includes(c.attribute)); }
            let left = s;
            // Longest first, each taken out once found: "Beast-Warrior" and "Winged Beast" aren't "Beast"
            const wanted = types.filter(t => { const re = new RegExp(`\\b${t.replace(/[ -]/g, '[ -]')}(?:-Type)?\\b`); if (!re.test(left)) return false; left = left.replace(new RegExp(re, 'g'), ' '); return true; });
            if (wanted.length) { narrow++; all.push(c => wanted.includes(c.type)); }

            if (/\bcannot be Normal Summoned/i.test(s)) {
                narrow += .5;
                all.push(c => /\bcannot be Normal Summoned/i.test(c.text) || c.kind === RITUAL);
                s = s.replace(/\b(?:that|which) cannot be Normal Summoned[^,]*/gi, ' ');
            }

            // What's still there and depends on the game, or on something this reader doesn't know
            const unknown = /\b(?:same|equal|equals|different (?:original )?(?:Type|Attribute|Level)|than|total|declared|excavated|this effect|those|that|whose|which|based on|written|mentioned|following|difference|combined)\b/i.test(s
                .replace(/with (?:the same|different|a different|its own|a) (?:card |original )?names?(?: (?:from|than) [^,]*)?/gi, ' ').replace(/that (?:target|card|monster)'s name/gi, ' ').replace(/whose name[^,]*/gi, ' '));
            if (!named && !narrow && /\bNormal Traps?\b/.test(what) && !spells && !monsters) {
                open = true;
                if (ON_ATTACK.test(limit)) all.push(c => /^When\b[^:]*\bdeclares an attack\b/.test(c.text));
            }
            if (!named && !open && (narrow < 1 || unknown)) return null;
        }
        return all.length ? { named, open, test: c => all.every(t => t(c)) && !not.some(t => t(c)) } : null;
    }

    // Monsters no plain "Special Summon 1 monster from your Deck" can bring out
    const ownRule = (c, by) => {
        // "Must be Special Summoned by a card effect", or by a "Drytron" card effect
        const effect = c.text.match(/\bmust (?:first )?be Special Summoned (?:by|with) (?:the effect of )?(?:an? )?(?:["“]([^"”]+)["”] )?(?:cards?|monsters?)(?:'s)?(?: effects?)?\b/i);
        if (effect) return !!effect[1] && !family(plain(effect[1])).has(by.id);
        return c.kind === RITUAL || /\bmust (?:first )?be (?:\w+ )?Summoned\b|\bcannot be Special Summoned\b(?! from| during| the turn| while| if| by)/i.test(c.text);
    };

    const goesOn = new Map();
    /** Whether a Normal Trap gets something out of the Deck and has an effect in the GY. */
    function leadsOn(c) {
        if (!goesOn.has(c)) goesOn.set(c, FROM_GY.test(c.text) && read(c, false).length > 0);
        return goesOn.get(c);
    }

    /**
     * Every link that starts at this card: [{ to, kind, say, named, of, want, open }], `of` = how many cards the effect can get, `want` = the part of the sentence that says which.
     * open: the effect can get any Normal Trap, so these are only the ones it goes on with; without `any` they aren't there.
     */
    function read(card, any = true) {
        const best = new Map();
        // Full stops inside a name ("R.B." monster) don't end the sentence
        const text = card.text.replace(/\s+/g, ' ').replace(NAME, q => q.replace(/\./g, '\u2024'));
        const clauses = [...text.matchAll(CLAUSE)];
        clauses.forEach((m, n) => {
            const verb = m[1].toLowerCase(), end = m.index + m[0].length;
            const tail = text.slice(end).match(/^[^.;●]*/)[0];
            const before = text.slice(0, m.index);
            // The sentence as the page quotes it, without the next search in it
            const next = clauses[n + 1] ? clauses[n + 1].index : Infinity;
            const lead = (before.match(/\badd (?:it )?to your hand,? or $/i) || [''])[0];
            let say = (lead + (next < end + tail.length ? text.slice(m.index, next).replace(/,?(?: (?:then|and|or|also|if you do|you can|either|it to your hand|to your hand|immediately after this effect resolves))*,? $/i, '') : m[0] + tail))
                .replace(/\u2024/g, '.').trim();
            let what = m[2];
            if (/opponent'?s? (?:hand|field|side|Deck)|to (?:your|their) opponent|\btheir\b/i.test(m[0] + tail.split(/, (?:then|also|but|and|your opponent)\b/i)[0])) return;
            if (verb === 'send' && /from (?:the|your) (?:field|hand)/i.test(what)) return;
            // "place 1 card from your hand on the bottom of the Deck" and other traffic into the Deck
            if (verb === 'place' && /\b(?:top|bottom) of (?:the|your) Deck/i.test(say)) return;
            // "you cannot Special Summon monsters from the Deck", "each time you add a card from the Deck"
            if (/\b(?:cannot|can't|neither player can|if you|each time|when(?:ever)?|would)(?: \w+){0,3} $/i.test(before.slice(-30)) && !/you can $/i.test(before)) return;

            what = what.replace(/^\s*(?:to (?:your|the) (?:hand|GY|Graveyard),?|directly|face-up|face-down)/i, '')
                .replace(/^\s*(?:or|and\/or) (?:Special Summon|Set|add)\b/i, '').replace(/\bdirectly\b/gi, '')
                .replace(/\b(?:face-up |face-down )?(?:in|on) your (?:[\w &-]+? Zones?|field),?/gi, ' ')
                .replace(/\bLevel \d+(?:, \d+)*,? or \d+/gi, x => x.replace(/,? or |, /g, '~')); // "Level 3, 4, or 5" is one thing
            const turned = !what.replace(/[,\s]/g, ''); // "add from your Deck to your hand, 1 ..."
            if (turned) what = tail.replace(/^(?: to your hand)?,? /i, '').split(/, (?:then|but|also|and)\b/i)[0];
            const lastName = [...what.matchAll(NAME)].pop();
            if (lastName) what = what.replace(/\b(mentions?|lists?) it\b/gi, (_, w) => `${w} "${lastName[1]}"`);
            const limit = turned ? '' : limits(tail);
            // "add to your hand, or Special Summon, 1 ...", "take 1 ... and either add it to your hand or send it to the GY"
            // Taking or revealing cards says what happens to them later in the sentence
            const later = verb === 'take' || verb === 'reveal';
            if (verb === 'reveal' && !/\b(?:[2-9]|any number)\b/.test(what)) return;
            const kinds = new Set(later ? [] : [KIND[verb]]);
            if (lead) kinds.add('add');
            if (later && /\badd\b|\bto your hand\b/i.test(tail)) kinds.add('add');
            if (verb === 'reveal' && /\bSpecial Summon\b/i.test(tail)) kinds.add('summon');
            // "Banish 1 Normal Trap from your Deck, and Set 1 card with the same name directly from your Deck"
            const [, twin] = verb === 'banish' && /\band (Set|Special Summon|add) 1 (?:card|monster) with the same name\b/i.exec(tail) || [];
            if (twin) {
                kinds.clear();
                kinds.add(KIND[twin.toLowerCase()]);
                say = m[0] + /^.*?\bwith the same name\b(?: directly)?(?: from (?:your|the) Deck)?/i.exec(tail)[0];
            }
            for (const [, v] of tail.matchAll(later ? /\b(Special Summon|Set|place|send) (?:it|them|that|both)\b/gi : /\bor (Special Summon|Set|place|send) (?:it|them|that)\b/gi)) kinds.add(KIND[v.toLowerCase()]);
            // "1 "X" monster or 1 Level 4 FIRE monster": each on its own
            const options = what.split(/,? (?:or|and|and\/or|plus) (?=(?:up to )?(?:\d|an? |any )[^"]*(?:["“]|monster|spell|trap|card|[A-Z]))|, (?=(?:up to )?\d )|(?<=\b(?:cards?|monsters?|spells?|traps?)),? (?:or )?(?=["“])/i).filter(o => o.trim());
            for (const option of options) {
                const t = tests(option, limit, card, text.slice(0, end) + tail);
                if (!t || (t.open && !any)) continue;
                const free = /ignoring (?:its|their) Summoning conditions/i.test(tail);
                const fits = main.filter(c => c.id !== card.id && t.test(c));
                for (const kind of kinds) {
                    const got = kind === 'summon' && !free ? fits.filter(c => !ownRule(c, card)) : fits;
                    for (const c of t.open ? got.filter(leadsOn) : got) {
                        const key = `${kind}${c.id}`;
                        const old = best.get(key);
                        if (!old || (t.named && !old.named)) best.set(key, { to: c, kind, say, named: t.named, of: got.length, want: `${option} ${limit}`, ...(t.open && { open: true }) });
                    }
                }
            }
        });
        return [...best.values()];
    }

    /**
     * Why a card fits a sentence that names something else: 'a "Blaze Accelerator" card' for Blaze Cannon in "add 1 "Blaze
     * Accelerator" card". Empty when its own name says it, or its text doesn't.
     */
    function treatedAs(card, say) {
        const clause = card.text.match(/always treated as (an? )?(?:card )?((?:["“][^"”]+["”](?:,? and |, )?)+)( cards?)?/i);
        if (!clause) return '';
        // Not the names after "except", or in "1 card that mentions "Umi""
        const wanted = [...say.replace(/\b(?:except|mentions?|lists?)\b[^.;"“]*["“][^"”]+["”]/gi, ' ').matchAll(NAME)].map(m => plain(m[1]));
        const has = (name, part) => ` ${name}`.includes(` ${part}`);
        const names = [...clause[2].matchAll(NAME)].map(m => m[1]);
        const at = names.findIndex(name => wanted.some(w => has(plain(name), w) && !has(card.plain, w)));
        if (at < 0) return '';
        if (!clause[1] && !clause[3]) return `"${names[at]}"`;
        return `${/^[aeiou]/i.test(names[at]) ? 'an' : at === 0 && clause[1] ? clause[1].trim() : 'a'} "${names[at]}" card`;
    }

    /** What a link's search looks for, in a few words, as far as the card it finds fits that: "Equip Spells", "Machine monsters". */
    function lookingFor({ to, named, want, say }) {
        if (named) return BY_NAME;
        const text = (want || say).replace(NAME, ' ').replace(/,? \(?(?:except|but not|other than)\b[^)]*\)?/i, ' ').replace(/\bnon-[\w-]+/g, ' ');
        const has = word => new RegExp(`\\b${word.replace(/[ -]/g, '[ -]')}\\b`).test(text);
        if (to.kind >= SPELL) {
            return to.property && has(to.property) ? `${to.property} ${to.kind === SPELL ? 'Spells' : 'Traps'}` : OTHER;
        }
        if (/\bmaterials?\b/i.test(text)) return 'Fusion Materials';
        // "Beast" isn't meant in "Winged Beast" or "Beast-Warrior"
        const longer = types.filter(t => t !== to.type && t.includes(to.type)).reduce((left, t) => left.replace(new RegExp(`\\b${t}\\b`, 'g'), ' '), text);
        if (to.type && new RegExp(`\\b${to.type}\\b`).test(longer)) return `${to.type} monsters`;
        const sub = SUBTYPES.find(s => has(s) && to.subtypes.includes(s));
        if (sub) return `${sub} ${sub === 'Pendulum' ? 'Monsters' : 'monsters'}`; // as the cards write it
        if (to.kind === RITUAL && has('Ritual')) return 'Ritual Monsters';
        if (to.kind === 0 && has('Normal')) return 'Normal Monsters';
        if (to.attribute && has(to.attribute)) return `${to.attribute} monsters`;
        return /\bLevels?\b|\bATK\b|\bDEF\b/.test(text) ? 'Level or stats' : OTHER;
    }

    return { read, family, treatedAs, lookingFor };
}

module.exports = { reader, plain, KINDS, BY_NAME, OTHER };
