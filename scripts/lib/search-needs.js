// scripts/lib/search-needs.js
// What a route needs besides its first card, as search-routes.json says it: "a Normal Trap you can activate, and a way to
// send {1} to the GY", with "{1}" for the route's second card. scripts/probe-search-routes.mjs writes those sentences (they
// come from HELP in route-player.mjs and namedFinder() in search-data.js), and it and the builders of the Search map's
// data read them here.
'use strict';

const WAYS = [
    ['send', /\ba way to send \{(\d)\} to the GY$/],
    ['discard', /\ba card effect that discards \{(\d)\}$/],
    ['field', /\ba way to send \{(\d)\} from the field to the GY$/],
    ['tribute', /^a way to Tribute \{(\d)\}$/],
    ['destroy', /^a card effect that destroys \{(\d)\}$/]
];

/**
 * What can happen to a card that its text waits for: "If this card is Tributed: You can add ...". `needs` is what the text
 * has to say, `{}` in `say` is the card; route-player.mjs has a made-up Spell for each `way` that does it. extra: also to one
 * that's still in the Extra Deck; only: the kinds of card it's for, as in cards/index.json; first: only for the card that a
 * route starts with; also: for a card like this too, whatever its text waits for.
 */
const IT = '\\b[Tt]his (?:[\\w/-]+ ){0,4}(?:card|monster)\\b(?: on the field)?', UP_TO = '[^.;\u25cf:]{0,60}?';
const EVENTS = [
    { way: 'tribute', say: 'a way to Tribute {}', needs: new RegExp(`${IT}${UP_TO} (?:is|was) Tributed\\b`) },
    { way: 'destroy', say: 'a card effect that destroys {}', needs: new RegExp(`${IT}${UP_TO} destroyed\\b(?! by battle(?! or))|${IT} leaves the field`) },
    { way: 'field', say: 'a way to send {} from the field to the GY', needs: new RegExp(`${IT}${UP_TO} sent (?:from the (?:hand or )?field )?to (?:the|your) (?:GY|Graveyard)|${IT} leaves the field`) },
    { way: 'banish', say: 'a way to banish {}', needs: new RegExp(`${IT}(?: in your possession)? (?:is|was) banished\\b`) },
    { way: 'return', say: 'a way to return {} to the hand', needs: new RegExp(`${IT}${UP_TO} (?:returned|returns) (?:from the field )?to (?:the|your) hand|${IT} leaves the field`) },
    { way: 'flip', say: 'a card effect that flips {} face-up', needs: /\bFLIP:|\bflipped face-up/, only: [0, 1, 2] },
    { way: 'special', say: 'a card effect that Special Summons {}', needs: new RegExp(`${IT} is (?:Normal or |Normal, Flip,? or |Flip or |Tribute or )?(?:Special )?Summoned`), only: [1],
        also: card => card.level > 6 || /\bCannot be Normal Summoned/i.test(card.text) }, // it has to get to the field somehow
    { way: 'specialDeck', say: 'a card effect that Special Summons {} from the Deck', needs: new RegExp(`${IT} is Special Summoned from (?:the|your) (?:Main )?Deck`), only: [1], first: true },
    { way: 'specialGrave', say: 'a card effect that Special Summons {} from the GY', needs: new RegExp(`${IT} is Special Summoned from (?:the|your) (?:GY|Graveyard)`), only: [1] },
    { way: 'specialMonster', say: 'a monster effect that Special Summons {}', needs: new RegExp(`${IT} is (?:Normal or )?Special Summoned by (?:a|the effect of a) monster(?:'s)?(?: effect)?\\b`), only: [1] },
    { way: 'faceup', say: 'a way to put {} face-up in your Extra Deck', needs: new RegExp(`${IT} is added to your Extra Deck face-up`), only: [0, 1, 2] },
    ...['WATER', 'Dragon'].map(what => ({
        way: `cost${what}`, say: `a ${what} monster’s effect that sends {} to the GY as its cost`, only: [0, 1, 2],
        needs: new RegExp(`${IT} is sent to (?:the|your) (?:GY|Graveyard) to activate (?:a|the effect of a) ${what} monster\\b`)
    })),
    { way: 'ritual', say: 'a way to Ritual Summon {}', needs: /./, only: [2] },
    ...['Fusion', 'Synchro', 'Xyz', 'Link'].map(how => ({
        way: how.toLowerCase(), say: `${how === 'Xyz' ? 'an' : 'a'} ${how} Summon with {} as material`, only: [0, 1, 2, 3, 4, 5, 6],
        // "as Synchro Material", "as material for the Link Summon", "for a Synchro Summon", or as material for any of them
        needs: { test(text) {
            const [part] = new RegExp(`${IT}${UP_TO} (?:as (?:a )?(?:\\w+ )?[Mm]aterial\\b|for (?:a|the) (?:Fusion|Synchro|Xyz|Link) Summon)[^.;\\u25cf:]{0,50}`).exec(text) || [''];
            return part.includes(how) || (!!part && !/\b(?:Fusion|Synchro|Xyz|Link|Ritual)\b/.test(part));
        } }
    })),
    { way: 'destroyOther', say: 'a card effect that destroys another card', needs: /\b[Ii]f (?:another card|a card|a monster)(?:\(s\))? (?:on the field )?(?:is|are) destroyed by (?:a )?card effect/ },
    { way: 'tributeOther', say: 'a way to Tribute another monster', needs: /\b[Ii]f a monster(?:\(s\))? is Tributed\b/ },
    { way: 'detach', say: 'an Xyz Monster’s effect that detaches {}', needs: new RegExp(`${IT} is detached from an Xyz Monster`), only: [0, 1, 2] },
    { way: 'counters', say: 'a way to put counters on {}', needs: /\b[Cc]ounters?\b(?! Traps?\b)/ },
    { way: 'banishOther', say: 'a way to banish another monster', needs: /\b[Ii]f (?:another|a) (?:monster|card)(?:\(s\))? (?:on the field )?(?:is|are) banished\b/ },
    { way: 'place', say: 'a way to place {} in your Spell & Trap Zone', needs: new RegExp(`${IT} is placed in (?:the|your) Spell & Trap Zone`), extra: true },
    { way: 'equip', say: 'a way to equip {} to a monster', needs: new RegExp(`${IT} is equipped to a monster`), extra: true, only: [0, 1, 2, 3, 4, 5, 6] }
];
/**
 * What a card waits for before it gets something out of the Deck: only the sentences about that count, with the list that
 * goes with them. isLast: its text doesn't ask for it, so it's there for when nothing else works.
 */
function eventsIn(card) {
    const parts = card.text.replace(/\s+/g, ' ').replace(/["\u201c][^"\u201d]+["\u201d]/g, name => name.replace(/\./g, '')).split(/(?<=\.)\s+(?!\u25cf)/).filter(part => /\bDeck\b/.test(part));
    const waits = e => parts.some(part => e.needs.test(part)), all = EVENTS.filter(e => !e.only || e.only.includes(card.kind));
    return [...all.filter(waits), ...all.filter(e => !!e.also && parts.length > 0 && !waits(e) && e.also(card)).map(e => ({ ...e, isLast: true }))];
}

/** What a need says of the ways to the GY: { at: which card of the route has to go there, way }; null when it's not about that. */
function toGy(say) {
    for (const [way, form] of WAYS) {
        const [, at] = form.exec(say) || [];
        if (at) return { at: Number(at), way };
    }
    return null;
}

/** Where the card in that place is before it goes to the GY; `landed` says it per card, from the second one on. */
const homeOf = (at, landed) => (at ? landed[at - 1] : 'h');

/** Two needs in one. */
const andSay = (one, more) => `${one}, and ${more}`;
/** How much a need asks for: 0 for nothing, 1 for one thing or an Extra Deck monster with one thing, and 2 for two of them. */
const weightOf = say => (say ? 1 : 0) + (/, and /.test(say) && !/^a way to (?!Ritual)\w+ Summon \{?[^,]*, and (?:1 other|the |a Field Spell)/.test(say) ? 1 : 0) + (/^2 (?:Normal )?Traps you can activate/.test(say) ? 1 : 0);

/**
 * For "a way to send {1} to the GY": which card could do that, one of an archetype of the route's first card. `senders` is
 * from search-routes.json, where they were tried out, the most played ones first. The function it returns takes a need, the
 * route's cards and where they landed, and gives the card or null.
 */
function senderFinder(senders = {}, byId) {
    const lists = new Map(Object.entries(senders).map(([key, ids]) => [key, ids.split(' ').map(id => byId.get(Number(id))).filter(c => c && !c.forbidden)]));
    return (say, cards, landed) => {
        const { at, way } = toGy(say) || {};
        if (way === undefined) return null;
        const list = lists.get(`${cards[at].id} ${homeOf(at, landed)} ${way}`) || [];
        return list.find(c => !cards.includes(c) && c.archetypes.some(a => cards[0].archetypes.includes(a))) || null;
    };
}
/** The same need for a card that's `more` places further on in a route: "a card effect that destroys {0}" becomes "... {2}". */
const shiftSay = (say, more) => say.replace(/\{(\d)\}/g, (_, at) => `{${Number(at) + more}}`);
const suchAs = (say, sender) => (sender ? `${say}, such as ${sender.name}` : say);

/**
 * How an Extra Deck monster can be Summoned by a rule of its own instead of with the materials in its first line, in the
 * words of its text: "Once per turn, you can also Xyz Summon "Zoodiac Drident" by using 1 "Zoodiac" monster ...", or
 * "Special Summoned (from your Extra Deck) by banishing the above cards you control", with that first line before it; ''
 * when it has none. Not for those that only one card's effect Summons, such as "Mask Change".
 */
function ownWayOf(card) {
    const HIDDEN = '\u0001', hide = part => part.replace(/\./g, HIDDEN); // the dots in a name: "P.U.N.K. JAM FEVER!"
    const text = card.text.replace(/^[^]*\[ ?Monster Effect ?\]\s*/, '').split(card.name).join(hide(card.name)).replace(/["\u201c][^"\u201c\u201d\n]*["\u201d]/g, hide);
    const lines = text.split('\n'), parts = text.split(/[.\n\u25cf]/).map(part => part.replace(/^[\s)]+/, '').trim());
    const also = parts.find(part => /\byou can also (?:\w+ )?Summon\b/i.test(part) && !/\bFusion Summon\b/.test(part));
    const [, must = ''] = parts.map(part => /\b(?:must (?:first )?be|can only be) (?:either )?(?:.*?\bor )?(Special Summoned\b.*?\bby (?!["\u201c]|other ways|Fusion Summon).*)$/i.exec(part)).find(Boolean) || [];
    const own = also || must.replace(/,? (?:and|but) (?:cannot|can't) be Special Summoned by other ways.*$/, '');
    const above = /\bthe above\b/.test(own) ? `${lines[0].trim().replace(/\.$/, '')}. ` : '';
    return `${above}${own}`.split(HIDDEN).join('.');
}

module.exports = { EVENTS, eventsIn, andSay, toGy, homeOf, weightOf, senderFinder, shiftSay, suchAs, ownWayOf };
