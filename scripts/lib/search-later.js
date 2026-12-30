// scripts/lib/search-later.js
// Why a card that finds another one has no route to it on turn one: "Find a route" on the Search map lists those apart,
// "In the Battle Phase" and so on. The reason is read from the sentence of the card's text that does the search.
// scripts/build-search-links.js uses it for the links that scripts/probe-search-routes.mjs found no route for.
'use strict';

const TRAP = 8;
/** The reasons, in the order the page has them. The last one is for searches that don't say why not. */
const REASONS = ['battle', 'trap', 'opponent', 'later', 'chance', 'unknown'];

const flat = text => text.replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim();
/** The part of a card's text that this search is in: from the start of its sentence, or of its line in a list, to its end. */
function sentenceOf(card, say) {
    // The materials of an Extra Deck monster are a line of their own
    const text = card.kind >= 3 && card.kind <= 6 ? card.text.replace(/^((?:[^]*\[ ?Monster Effect ?\]\s*)?[^\n]*)\n/, '$1 ] ') : card.text;
    const all = flat(text), find = flat(say).replace(/\.$/, '').toLowerCase(), low = all.toLowerCase();
    let at = low.indexOf(find);
    if (at < 0) at = low.indexOf(find.slice(0, 40));
    if (at < 0) return null;
    // A name can have a dot or a colon in it: "D.D.", "Dr. Frankenderp"
    const open = all.replace(/"[^"]*"/g, name => name.replace(/[^"]/g, '_'));
    let from = 0;
    for (const m of open.matchAll(/[.)]\s+(?=[A-Z(\u25cf"])|\u25cf\s*|\]\s/g)) {
        if (m.index >= at) break;
        from = m.index + m[0].length;
    }
    const end = open.slice(at + find.length).search(/\.(?=\s|$)|\s\u25cf/), to = end < 0 ? all.length : at + find.length + end;
    // "Activate 1 of these effects; ... ● Add 1 ...": what comes before the list goes for each of them
    const list = open.lastIndexOf('\u25cf', at), lead = list < 0 ? '' : all.slice(0, list).split(/(?<=\.)\s+(?=[A-Z("])/).filter(part => /[:;,]\s*$|\beffects?\b[^.]*\.?\s*$/.test(part.replace(/\u25cf.*$/, ''))).at(-1) || '';
    return { lead: lead.replace(/\u25cf.*$/, '').trim(), before: all.slice(from, at).trim(), quote: all.slice(from, to).trim() };
}

const BATTLE = /\bBattle (?:Phase|Step)\b|\bby battle\b|\bbattle(?:s|d| damage)\b|\bdamage (?:calculation|step)\b(?!\))|\b(?:declares?|declared) an attack\b|\battack is declared\b|\battacked\b|\bthis card attacks?\b/i;
const BY_EFFECT = /\bby battle\b[^:]*\beffect\b|(?<!Summoned by the )\beffect\b[^:]*\bby battle\b/i; // "destroyed by battle or card effect" can be done without a battle
const OPPONENT = /\b(?:when|if|while|during|after|each time)\b[^.;]*\b(?:your )?opponent(?:'s)?\b/i;
const THEIRS = /\btarget\b[^.;:]*\byour opponent (?:controls|has)\b/i; // there's nothing of theirs to target yet
// "... up to the number of monsters your opponent controls", but not "then, if your opponent controls a monster, you can ..."
const OF_THEIRS = /\byour opponent (?:controls|has)\b|(?<!\b(?:to|on) )\byour opponent's (?:banished|GY|Graveyard|hand|field)\b/i, MAYBE = /[,;]\s+(?:(?:and|but|then|also),? )*(?:you can|if(?! you do\b)|when)\b.*$/i;
const LATER = /\bStandby Phase\b|\bDraw Phase\b|\b(?:in|during|of) (?:the|your) next turn\b|\bfollowing turn\b|\bprevious turn\b|\bexcept (?:the|during the) turn (?:this card|it) (?:was|is)\b|\bnormal draw\b|\bturn after\b|\blast turn\b/i;
const CHANCE = /\btoss a coin\b|\bcoin toss\b|\broll a (?:six-sided )?die\b|\byour opponent (?:randomly |then )?(?:chooses|picks|selects|adds)\b/i;

/** Why this search isn't one for turn one: { reason: a place in REASONS, quote: what the card says }. */
function whyLater(card, say) {
    const { lead, before, quote } = sentenceOf(card, say) || { lead: '', before: '', quote: flat(say) };
    /** What a part waits for, and not what it does before the search. */
    const waitsFor = part => {
        const all = part.replace(/"[^"]*"/g, '""').replace(/\(except during the Damage Step\)|\b(?:and )?not during the Damage Step\b|\beven during [^,:;]*|\bMain (?:Phase )?(?:or|and|\/) ?Battle Phase\b/gi, '');
        return /^[^]*?:(?=\s|$)/.exec(all)?.[0] || all;
    };
    const own = reasonIn(card, waitsFor(before), before, quote);
    if (own !== 'unknown' && own !== 'trap') return { reason: REASONS.indexOf(own), quote };
    const both = lead ? reasonIn(card, `${waitsFor(lead)} ${waitsFor(before)}`, before, quote) : own;
    if (both === 'unknown' && OF_THEIRS.test(waitsFor(before).replace(/^[^]*?:(?=\s|$)/, '') + quote.slice(before.length).replace(MAYBE, ''))) return { reason: REASONS.indexOf('opponent'), quote };
    return { reason: REASONS.indexOf(both), quote: both === own ? quote : `${lead.replace(/\.$/, '')} \u2026 ${quote}` };
}
function reasonIn(card, early, before, quote) {
    const inGy = /\bfrom (?:your|the) (?:GY|Graveyard)\b|\bin (?:your|the) (?:GY|Graveyard)\b|\bthis card\b[^.;:]*\b(?:sent|destroyed|banished|leaves)\b/i.test(early);
    return BATTLE.test(BY_EFFECT.test(early) ? early.replace(/\bby battle\b/gi, '') : early) ? 'battle' : LATER.test(early) || /\bnext (?:Standby|Draw) Phase\b/i.test(quote) ? 'later' : card.kind === TRAP && !inGy ? 'trap' : OPPONENT.test(early) || THEIRS.test(before) ? 'opponent' : CHANCE.test(quote) ? 'chance' : 'unknown';
}

module.exports = { REASONS, whyLater };
