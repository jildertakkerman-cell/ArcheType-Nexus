// scripts/lib/route-player.mjs
// Plays a route out in ocgcore: with its first card in hand on turn one, does each card get the next one out of the
// Deck, in that same turn? Used by scripts/probe-search-routes.mjs. createPlayer() has
//   check     plays a route
//   offers    which Extra Deck monsters can be Summoned with what a route leaves on the field, or by its last card
//   lacking   which cards such a monster doesn't get after that route, though it does otherwise
//   unmade    the same for Extra Deck monsters that can be Summoned with it, or by its effect
//   sends     whether a certain card is "a way to send it to the GY"
//   materials cards that a Fusion Monster can be made of
//
// One duel plays one way of making the choices (which effect, which card to pay with, whether to summon something
// first). Every choice with more than one answer is a "choice point"; answers[k] is the answer to the k-th one, 0 when
// it isn't given. solve() starts with all zeros and then tries other answers, first in the duels that came furthest.
//
// The Deck only has the route's other cards and some Normal Monsters, and the opponent does nothing. When it doesn't
// work with the first card alone, check() adds
//   - partners: cards in the Deck that a step can't do without, such as a Ritual Spell for "send 1 Ritual Spell from your
//     Deck to the GY; add 1 Ritual Monster mentioned on that card". Nothing is done with them but what the step does.
//   - one or two plain cards, or a way to send one of the route's cards to the GY, in the order of HELP.
//   - what the text of the card it can't get past asks for, which namedFinder() in lib/search-data.js reads: a card of a
//     certain name or kind on the field ("if you control a "Regenesis" monster"), in hand, in the GY, in the other Pendulum
//     Zone, banished or face-up in the Extra Deck; a Trap that has to be activated; or something that has to happen to the
//     card, such as being destroyed, Tributed, flipped face-up or used as material (EVENTS in lib/search-needs.js).
//   - two of those things, or one of them and one more entry of HELP: "a card effect that flips Prediction Princess
//     Tarotreith face-up, and a way to Ritual Summon it".
// What has to happen to a card is done by a Spell that's made up here and does nothing else, so a route never counts on what
// a certain card does for it. What's on the field from the start can't be material for the monsters a route makes.
// A route can also start in the Extra Deck: then it needs a way to Summon that monster.
// One in between can be sent from there to the GY, by the effect or as the cost of the card before it, and do something then:
// "Nadir Servant sends Titaniklad the Ash Dragon, and that gets Dogmatika Ecclesia, the Virtuous in the End Phase" ("buries").
//
// What the materials of an Extra Deck monster are isn't decided here either. offers() plays the route with the whole
// Extra Deck there, and at the end the engine lists what it lets a player Summon.

import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { engineCards, scriptReader, cardData, TOKEN } from './engine-data.mjs';

const { EVENTS, andSay } = createRequire(import.meta.url)('./search-needs.js');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_STEPS = 600;          // messages in one duel
const MAX_ACTIONS = 14;         // plays in one Main Phase
const MAX_DUELS = 80;           // per route and per kind of help
const MAX_PAIR_DUELS = 24;       // when it takes two things
const MAX_PAIRS = 24;           // of two things
const NORMAL_SPELL = 0x2, NORMAL_TRAP = 0x4, EFFECT_MONSTER = 0x21, SYNCHRO = 0x2000, XYZ = 0x800000;
const MAX_ANSWERS = 8;          // tried per choice point
const MAX_REVEALS = 48;         // tried of the cards to reveal or send away first
const ASKS = 3;                 // the kind of hint that says what the next choice is for (HINT_SELECTMSG)
const SHOWS = 10;               // ... and the one that shows which card does something (HINT_CARD)

const FILLER = 32452818;        // Beaver Warrior, an EARTH Normal Monster
const TRAP = 4206964;           // Trap Hole
const FUSE = 999999979;         // a Spell that's made up here: it picks materials for a Fusion Monster
/** A Normal Trap that's made up here and does nothing. It's Set from the start, so it can be activated. */
export const READY_TRAP = 999999978;
const MONSTERS = {              // a plain monster of every Attribute
    EARTH: 15734813, WATER: 46821314, FIRE: 48094997, WIND: 31987274, LIGHT: 46533533, DARK: 34743446
};
const ATTRIBUTES = Object.keys(MONSTERS);
/** The same ones, but they can't be materials: "1 other monster" wouldn't say which one is needed for that. */
const UNFIT = new Map([FILLER, ...Object.values(MONSTERS)].map((code, i) => [code, 999999980 + i]));
/** Any monster, for "2 other monsters on your field". */
export const PLAIN = UNFIT.get(FILLER);
/** What the rest of the Deck is: the one or the other, for Lua that takes a card of it. */
const FILLERS = `${FILLER},${PLAIN}`;
/** The Attributes that a card text names. */
export const attributesIn = text => ATTRIBUTES.filter(a => new RegExp(`\\b${a}\\b`).test(text));

/**
 * The ways to the GY after which a card can go on. Each is a Spell that's made up here and does only that: sending the
 * card from where it is ("send"), discarding it, or sending it from the field after it was Summoned from the hand.
 * `needs` is what the card's text has to say, `{}` in `say` is the card. toGy() in search-needs.js reads these sentences.
 */
const TO_GY = [
    { way: 'send', code: 999999991, say: 'a way to send {} to the GY', needs: /\bthis card\b[^.;●]{0,90}\b(?:GY|Graveyard)\b/i, from: 'LOCATION_HAND|LOCATION_ONFIELD|LOCATION_EXTRA', reason: 'REASON_EFFECT' },
    { way: 'discard', code: 999999992, say: 'a card effect that discards {}', needs: /\bthis card\b[^.;●:]{0,60}\bdiscarded\b/i, from: 'LOCATION_HAND', reason: 'REASON_EFFECT|REASON_DISCARD' },
    { way: 'field', code: 999999993, say: 'a way to send {} from the field to the GY', needs: /\bthis (?:face-up )?card\b[^.;●:]{0,60}\bfield\b[^.;●:]{0,40}\b(?:GY|Graveyard)\b/i, from: 'LOCATION_ONFIELD', reason: 'REASON_EFFECT' }
];
/**
 * What else can happen to a card (EVENTS in search-needs.js): per way where it can be then, how, as Lua with that card as tc, and
 * the letters of those places. Material goes to the GY as it would for that Summon, which its own effect is told about.
 */
const material = how => ({ from: how === 'FUSION' ? 'LOCATION_HAND|LOCATION_MZONE' : 'LOCATION_MZONE', at: how === 'FUSION' ? 'hf' : 'f',
    act: `Duel.SendtoGrave(tc,REASON_MATERIAL|REASON_${how}) Duel.RaiseSingleEvent(tc,EVENT_BE_MATERIAL,e,REASON_${how},tp,tp,0) Duel.RaiseEvent(tc,EVENT_BE_MATERIAL,e,REASON_${how},tp,tp,0)` });
const HAPPENS = {
    tribute: { from: 'LOCATION_HAND|LOCATION_MZONE', at: 'hf', act: 'Duel.Release(tc,REASON_EFFECT)' },
    destroy: { from: 'LOCATION_HAND|LOCATION_ONFIELD', at: 'hfs', act: 'Duel.Destroy(tc,REASON_EFFECT)' },
    banish: { from: 'LOCATION_HAND|LOCATION_ONFIELD|LOCATION_GRAVE', at: 'hfsg', act: 'Duel.Remove(tc,POS_FACEUP,REASON_EFFECT)' },
    return: { from: 'LOCATION_ONFIELD', at: 'fs', act: 'Duel.SendtoHand(tc,nil,REASON_EFFECT)' },
    flip: { from: 'LOCATION_MZONE', at: 'f', act: 'Duel.ChangePosition(tc,POS_FACEUP_DEFENSE)' },
    special: { from: 'LOCATION_HAND|LOCATION_GRAVE|LOCATION_REMOVED', at: 'hgb', act: 'Duel.SpecialSummon(tc,0,tp,tp,false,false,POS_FACEUP)' },
    ritual: { from: 'LOCATION_HAND|LOCATION_GRAVE', at: 'hg', act: 'Duel.SpecialSummon(tc,SUMMON_TYPE_RITUAL,tp,tp,false,true,POS_FACEUP) tc:CompleteProcedure()' },
    fusion: material('FUSION'), synchro: material('SYNCHRO'), xyz: material('XYZ'), link: material('LINK'),
    place: { from: 'LOCATION_HAND|LOCATION_MZONE|LOCATION_EXTRA', at: 'hfe', act: `if Duel.MoveToField(tc,tp,tp,LOCATION_SZONE,POS_FACEUP,true) then
            local e2=Effect.CreateEffect(e:GetHandler())
            e2:SetType(EFFECT_TYPE_SINGLE)
            e2:SetProperty(EFFECT_FLAG_CANNOT_DISABLE)
            e2:SetCode(EFFECT_CHANGE_TYPE)
            e2:SetValue(TYPE_SPELL|TYPE_CONTINUOUS)
            e2:SetReset(RESET_EVENT|(RESETS_STANDARD&~RESET_TURN_SET))
            tc:RegisterEffect(e2)
        end` },
    equip: { from: 'LOCATION_HAND|LOCATION_GRAVE|LOCATION_MZONE|LOCATION_EXTRA', at: 'hgfe', act: `local mc=Duel.GetMatchingGroup(Card.IsCode,tp,LOCATION_DECK,0,nil,FILLERS):GetFirst()
        Duel.SpecialSummon(mc,0,tp,tp,true,true,POS_FACEUP)
        if Duel.Equip(tp,tc,mc) then
            local e2=Effect.CreateEffect(e:GetHandler())
            e2:SetType(EFFECT_TYPE_SINGLE)
            e2:SetCode(EFFECT_EQUIP_LIMIT)
            e2:SetReset(RESET_EVENT|RESETS_STANDARD)
            e2:SetValue(aux.TRUE)
            tc:RegisterEffect(e2)
        end` }
};
Object.assign(HAPPENS, {
    specialDeck: { from: 'LOCATION_HAND', at: 'h', act: 'Duel.SendtoDeck(tc,nil,0,REASON_RULE) Duel.SpecialSummon(tc,0,tp,tp,false,false,POS_FACEUP)' },
    specialGrave: { from: 'LOCATION_HAND|LOCATION_GRAVE', at: 'hg', act: 'if not tc:IsLocation(LOCATION_GRAVE) then Duel.SendtoGrave(tc,REASON_RULE) end Duel.SpecialSummon(tc,0,tp,tp,false,false,POS_FACEUP)' },
    specialMonster: { from: 'LOCATION_HAND|LOCATION_GRAVE', at: 'hg', act: 'Duel.SpecialSummon(tc,0,tp,tp,false,false,POS_FACEUP)', monster: {} },
    faceup: { from: 'LOCATION_HAND|LOCATION_ONFIELD', at: 'hfs', act: 'Duel.SendtoExtraP(tc,tp,REASON_EFFECT)' },
    costWATER: { from: 'LOCATION_HAND|LOCATION_MZONE', at: 'hf', act: 'Duel.SendtoGrave(tc,REASON_COST)', monster: { attribute: 0x2 }, cost: true },
    costDragon: { from: 'LOCATION_HAND|LOCATION_MZONE', at: 'hf', act: 'Duel.SendtoGrave(tc,REASON_COST)', monster: { race: 0x2000n }, cost: true },
    detach: { from: 'LOCATION_HAND|LOCATION_MZONE', at: 'hf', monster: { type: EFFECT_MONSTER | XYZ }, cost: true,
        act: `local mc=Duel.GetMatchingGroup(Card.IsCode,tp,LOCATION_DECK,0,nil,FILLERS):GetFirst()
        Duel.SpecialSummon(mc,0,tp,tp,true,true,POS_FACEUP)
        Duel.Overlay(mc,Group.FromCards(tc))
        Duel.SendtoGrave(tc,REASON_COST)` },
    // As many of every kind as it can have
    counters: { from: 'LOCATION_ONFIELD', at: 'fs', act: `for kind=1,0xfff do
            local n=0
            while n<12 and tc:IsCanAddCounter(kind,1) do tc:AddCounter(kind,1) n=n+1 end
        end` },
    // "Special Summoned by the effect of a "Gladiator Beast" monster": one that is a card of every archetype, and of every Type
    specialNamed: { from: 'LOCATION_HAND|LOCATION_GRAVE', at: 'hg', act: 'Duel.SpecialSummon(tc,GLADIATOR,tp,tp,false,false,POS_FACEUP)', monster: { type: EFFECT_MONSTER | SYNCHRO, race: 0x3ffffffn, attribute: 0x7f, isAll: true } },
    // To a card of a certain kind, which namedFinder() put among the banished ones or in hand
    summonNamed: { act: 'Duel.SpecialSummon(Duel.GetFieldGroup(tp,LOCATION_REMOVED,0):GetFirst(),0,tp,tp,true,true,POS_FACEUP)' },
    destroyNamed: { act: 'local tc=Duel.GetFieldGroup(tp,LOCATION_REMOVED,0):GetFirst() Duel.SpecialSummon(tc,0,tp,tp,true,true,POS_FACEUP) Duel.Destroy(tc,REASON_EFFECT)' },
    normalNamed: { act: 'Duel.Summon(tp,Duel.GetMatchingGroup(Card.IsSummonable,tp,LOCATION_HAND,0,nil,true,nil):GetFirst(),true,nil)' }
});
for (const [way, act] of [['destroyOther', 'Duel.Destroy(tc,REASON_EFFECT)'], ['tributeOther', 'Duel.Release(tc,REASON_EFFECT)'], ['banishOther', 'Duel.Remove(tc,POS_FACEUP,REASON_EFFECT)']]) {
    HAPPENS[way] = { act: `local tc=Duel.GetMatchingGroup(Card.IsCode,tp,LOCATION_DECK,0,nil,FILLERS):GetFirst()
        Duel.SpecialSummon(tc,0,tp,tp,true,true,POS_FACEUP)
        ${act}` };
}
Object.values(HAPPENS).forEach((h, i) => { h.code = 999999940 + i; }); // READY_TRAP, FUSE and UNFIT have the numbers from 999999978 on
const FLIP = 'flip', eventOf = way => EVENTS.find(e => e.way === way) || {};
/** The same for an Extra Deck monster that a route starts with: a Spell that Summons it the way it says, or any way. */
const SUMMONS = [['Fusion', 0x40, 'SUMMON_TYPE_FUSION'], ['Synchro', 0x2000, 'SUMMON_TYPE_SYNCHRO'], ['Xyz', 0x800000, 'SUMMON_TYPE_XYZ'], ['Link', 0x4000000, 'SUMMON_TYPE_LINK'], ['Special', 0, '0']]
    .map(([how, type, reason], i) => ({ way: how, type, reason, code: 999999994 + i, say: `a way to ${how} Summon {0}` }));
/** Which of them could do something for a card with this text. */
export const waysIn = text => TO_GY.filter(w => w.needs.test(text)).map(w => w.way);
/**
 * Whether a card with this text may Summon from the Extra Deck by its effect: "effect", or "rules" when that goes by the
 * monster's own rules ("immediately after this effect resolves, Synchro Summon 1 monster using monsters you control").
 */
export const summonsIn = text => (/\b(?:Synchro|Xyz|Link) Summon (?:1|a|an|it|using)\b/.test(text.replace(/^.*?\bmaterials?\b.*?\n/i, '')) ? 'rules'
    : /\bFusion Summon\b|\bSummon\b[^.;●]*\bExtra Deck\b/.test(text) ? 'effect' : '');
/** Whether it matters for a card with this text in which zone it is. */
export const inCenter = text => /\bcenter Main Monster Zone\b|\bthis card's column\b/.test(text);
/** Whether a card with this script asks which Type or Attribute to declare. */
export const declares = script => /\bAnnounce\w*(?:Race|Attribute)\b/.test(script);
/** Whether an Extra Deck monster with this text wants materials that differ in Type or Attribute, or that aren't of a certain one. */
export const mixes = text => /\bdifferent [^,;.]*(?:Type|Attribute)|\bnon-(?:LIGHT|DARK|EARTH|WATER|FIRE|WIND|DIVINE)\b/.test(text.split('\n').slice(0, 2).join(' '));
/** Whether a card with this text may have an effect after it's sent to the GY or banished. */
export const goesOn = text => /\bthis card\b[^.;●]{0,90}\b(?:GY|Graveyard|banished)\b/i.test(text);

/**
 * What a route can need besides its first card, in the order it's tried. "any" is a monster whose Attribute none of the
 * route's cards name; "{1}" in `say` is the route's second card. A verdict refers to one by its place here, so new ones
 * go at the end (and VERSION goes up in probe-search-routes.mjs).
 */
export const HELP = [
    { say: '' },
    { say: '1 other card in hand', hand: ['trap'] },
    { say: '1 other monster in hand', hand: ['any'] },
    { say: '1 other monster on your field', field: ['any'] },
    ...ATTRIBUTES.flatMap(a => [
        { say: `1 other ${a} monster in hand`, hand: [a], only: a },
        { say: `1 other ${a} monster on your field`, field: [a], only: a }
    ]),
    { say: '2 other cards in hand', hand: ['any', 'trap'] },
    ...[0, 1, 2].flatMap(at => TO_GY.map(({ say, way, code }) => ({ say: say.replace('{}', `{${at}}`), at, way, sender: code }))),
    // For routes that start in the Extra Deck. `also` is what's left of it when other cards make the monster
    ...SUMMONS.flatMap(({ say, way, type, code }) => [[0, ''], [1, ', and 1 other card in hand', 'hand', 'trap'], [2, ', and 1 other monster in hand', 'hand', 'any'], [3, ', and 1 other monster on your field', 'field', 'any']]
        .map(([also, more, where, card]) => ({ say: say + more, at: 0, way, type, sender: code, also, ...(where && { [where]: [card] }) }))),
    // For a step that Fusion Summons
    ...[1, 2, 3].map(at => ({ say: `the Fusion Materials for {${at}} in hand or on your field`, at, materials: true }))
];

const CORE_SCRIPTS = ['constant.lua', 'utility.lua'];
const FUSION = 0x40, EXTRA_DECK = FUSION | 0x2000 | 0x800000 | 0x4000000; // and Synchro, Xyz and Link Monsters
const SUMMON_IT = 509n;         // the engine asks which card to Special Summon (HINTMSG_SPSUMMON)
const PATHS = 16;               // duels to see how a route's cards can end up on the field
const EFFECT_PATHS = 16;        // duels to see what its last card's effects can Summon
const FEW_ALIKE = 3;            // the same cards with another Type or Attribute, to try each with the whole Extra Deck
/**
 * Lua that keeps Extra Deck monsters from being Summoned by their own rules until IS_OPEN, and those in the Extra Deck
 * from being Fusion Materials: Heavy Polymerization would try them all with each other, which never ends. With HIDE no
 * effect sees them at all, so that everything goes as it does without them.
 */
const SHUT = `IS_OPEN=false
HIDE=false
LAST=0
local hides=function(s,o) return HIDE and ((s|o)&LOCATION_EXTRA)~=0 end
local others=function(f) return function(c,...) return c:GetCardID()>LAST and (not f or f(c,...)) end end
for _,name in ipairs({'GetMatchingGroup','GetMatchingGroupCount','GetFirstMatchingCard','IsExistingMatchingCard'}) do
    local all=Duel[name]
    Duel[name]=function(f,p,s,o,...) return all(hides(s,o) and others(f) or f,p,s,o,...) end
end
local choose,group=Duel.SelectMatchingCard,Duel.GetFieldGroup
Duel.SelectMatchingCard=function(who,f,p,s,o,...) return choose(who,hides(s,o) and others(f) or f,p,s,o,...) end
Duel.GetFieldGroup=function(p,s,o) return hides(s,o) and group(p,s,o):Filter(others(),nil) or group(p,s,o) end
Duel.GetFieldGroupCount=function(p,s,o) return #Duel.GetFieldGroup(p,s,o) end
local register=Card.RegisterEffect
Card.RegisterEffect=function(c,e,...)
    if e:GetCode()==EFFECT_SPSUMMON_PROC and c:IsType(TYPE_FUSION|TYPE_SYNCHRO|TYPE_XYZ|TYPE_LINK) then
        local condition=e:GetCondition()
        e:SetCondition(function(...) return IS_OPEN and (not condition or condition(...)) end)
    end
    return register(c,e,...)
end
local material=Card.IsCanBeFusionMaterial
Card.IsCanBeFusionMaterial=function(c,...) return not (c:IsLocation(LOCATION_EXTRA) and c:IsFacedown()) and material(c,...) end`;
/**
 * Lua for cards that declare a Type or Attribute: they still ask, but become all of them at once. What can be Summoned with
 * such a card is all that could be with one of the Types and Attributes, but for what mixes() finds.
 */
const ALL_KINDS = `for name,all in pairs({AnnounceRace=RACE_ALL,AnnounceAttribute=ATTRIBUTE_ALL}) do
    local ask=Duel[name]
    Duel[name]=function(...) ask(...) return all end
end
Card.IsRaceExcept=aux.TRUE
Card.IsAttributeExcept=aux.TRUE`;
/** Which cards that's about: those that were there before all others. */
const SHUT_END = 'for c in Duel.GetFieldGroup(0,LOCATION_EXTRA,0):Iter() do LAST=math.max(LAST,c:GetCardID()) end';
/** What's on the field already is no material for the monsters that a route makes. */
const NO_MATERIALS = `for c in Duel.GetFieldGroup(0,LOCATION_MZONE,0):Iter() do
    for _,code in ipairs({EFFECT_CANNOT_BE_FUSION_MATERIAL,EFFECT_CANNOT_BE_SYNCHRO_MATERIAL,EFFECT_CANNOT_BE_XYZ_MATERIAL,EFFECT_CANNOT_BE_LINK_MATERIAL}) do
        local e1=Effect.CreateEffect(c)
        e1:SetType(EFFECT_TYPE_SINGLE)
        e1:SetProperty(EFFECT_FLAG_CANNOT_DISABLE+EFFECT_FLAG_UNCOPYABLE)
        e1:SetCode(code)
        e1:SetValue(1)
        c:RegisterEffect(e1)
    end
end`;
/**
 * Lua that says which of these monsters could be Summoned right now with the materials in their first line, for those that
 * can also be Summoned by a rule of their own. 1173 is what the engine's Xyz Summon with materials is called there.
 */
const USUAL = codes => `HIDE=false
for _,code in ipairs({${codes}}) do
    local c=Duel.GetFieldGroup(0,LOCATION_EXTRA,0):Filter(Card.IsOriginalCode,nil,code):GetFirst()
    for _,e in ipairs({c:GetOwnEffects()}) do
        local value,condition=e:GetValue(),e:GetCondition()
        if e:GetCode()==EFFECT_SPSUMMON_PROC and (value==SUMMON_TYPE_SYNCHRO or value==SUMMON_TYPE_LINK or (value==SUMMON_TYPE_XYZ and e:GetDescription()==1173)) and (not condition or condition(e,c)) then
            Debug.Message('usual '..code)
            break
        end
    end
end`;
const LOOKS = 1 | 2 | 16 | 64 | 128; // of a card on the field: passcode, position, Level, Attribute and Type
const FIELD_SPELL = 0x80000;
const PAGE = 65536;             // bytes; the engine's memory grows by whole ones

/** Makes the engine; { lib, memory: everything it knows, a WebAssembly.Memory }. */
async function catchMemory(make) {
    const { instantiate } = WebAssembly;
    let memory = null;
    WebAssembly.instantiate = async (...args) => {
        const made = await instantiate.apply(WebAssembly, args);
        memory = Object.values((made.instance || made).exports).find(e => e instanceof WebAssembly.Memory) || memory;
        return made;
    };
    try {
        const lib = await make();
        if (!memory) throw new Error("the duel engine's memory was not found");
        return { lib, memory };
    } finally {
        WebAssembly.instantiate = instantiate;
    }
}

/** Loads the engine once; { check, codes: the passcodes it knows }. */
export async function createPlayer(engine) {
    const { rows } = engineCards(engine);
    const {
        default: createCore, OcgDuelMode: Mode, OcgLocation: L, OcgPosition: P, OcgMessageType: M, OcgResponseType: R,
        OcgProcessResult, SelectIdleCMDAction: Idle
    } = await import(pathToFileURL(path.join(ROOT, 'node_modules/@n1xx1/ocgcore-wasm/dist/index.js')).href);
    const { lib, memory } = await catchMemory(() => createCore({ sync: true }));
    const LANDED = { [L.HAND]: 'h', [L.MZONE]: 'f', [L.SZONE]: 's', [L.GRAVE]: 'g', [L.REMOVED]: 'b', [L.EXTRA]: 'e' };

    const readScript = scriptReader(engine), scripts = new Map();
    TO_GY.forEach(({ code, from, reason }) => scripts.set(`c${code}.lua`, `local s,id=GetID()
function s.initial_effect(c)
    local e1=Effect.CreateEffect(c)
    e1:SetType(EFFECT_TYPE_ACTIVATE)
    e1:SetCode(EVENT_FREE_CHAIN)
    e1:SetOperation(function(e,tp) Duel.SendtoGrave(Duel.SelectMatchingCard(tp,aux.TRUE,tp,${from},0,1,1,e:GetHandler()),${reason}) end)
    c:RegisterEffect(e1)
end`));
    SUMMONS.forEach(({ code, type, reason }) => scripts.set(`c${code}.lua`, `local s,id=GetID()
function s.initial_effect(c)
    local e1=Effect.CreateEffect(c)
    e1:SetType(EFFECT_TYPE_ACTIVATE)
    e1:SetCode(EVENT_FREE_CHAIN)
    e1:SetOperation(function(e,tp)
        local tc=Duel.SelectMatchingCard(tp,aux.TRUE,tp,LOCATION_EXTRA,0,1,1,nil):GetFirst()
        if not tc:IsCanBeSpecialSummoned(e,${reason},tp,${!type},${!type}) then return end
        if tc:IsType(TYPE_XYZ) then
            local all=Duel.GetMatchingGroup(Card.IsCode,tp,LOCATION_DECK,0,nil,${FILLERS})
            local two=Group.CreateGroup()
            for m in aux.Next(all) do if #two<math.max(2,tc.minxyzct or 2) then two:AddCard(m) end end
            Duel.Overlay(tc,two)
        end
        Duel.SpecialSummon(tc,${reason},tp,tp,${!type},${!type},POS_FACEUP)
        tc:CompleteProcedure()
    end)
    c:RegisterEffect(e1)
end`));
    // The engine puts a made-up Xyz or Synchro Monster in the Extra Deck instead of the hand
    Object.values(HAPPENS).forEach(({ code, from, act, monster, cost }) => scripts.set(`c${code}.lua`, `local s,id=GetID()
function s.initial_effect(c)
    local e1=Effect.CreateEffect(c)
    ${monster ? 'e1:SetType(EFFECT_TYPE_IGNITION) e1:SetRange(LOCATION_HAND|LOCATION_EXTRA) e1:SetCountLimit(1)' : 'e1:SetType(EFFECT_TYPE_ACTIVATE) e1:SetCode(EVENT_FREE_CHAIN)'}
    e1:${cost ? 'SetCost' : 'SetOperation'}(function(e,tp,eg,ep,ev,re,r,rp,chk)
        ${cost ? `if chk==0 then return Duel.IsExistingMatchingCard(aux.TRUE,tp,${from},0,1,e:GetHandler()) end` : ''}
        ${from ? `local tc=Duel.SelectMatchingCard(tp,aux.TRUE,tp,${from},0,1,1,e:GetHandler()):GetFirst()` : ''}
        ${act.replace('FILLERS', FILLERS).replace('GLADIATOR', '101')}
    end)
    c:RegisterEffect(e1)
end`));
    UNFIT.forEach(code => scripts.set(`c${code}.lua`, `local s,id=GetID()
function s.initial_effect(c)
    for _,code in ipairs({EFFECT_CANNOT_BE_FUSION_MATERIAL,EFFECT_CANNOT_BE_SYNCHRO_MATERIAL,EFFECT_CANNOT_BE_XYZ_MATERIAL,EFFECT_CANNOT_BE_LINK_MATERIAL}) do
        local e1=Effect.CreateEffect(c)
        e1:SetType(EFFECT_TYPE_SINGLE)
        e1:SetProperty(EFFECT_FLAG_CANNOT_DISABLE+EFFECT_FLAG_UNCOPYABLE)
        e1:SetCode(code)
        e1:SetValue(1)
        c:RegisterEffect(e1)
    end
end`));
    scripts.set(`c${FUSE}.lua`, `local s,id=GetID()
function s.initial_effect(c)
    local e1=Effect.CreateEffect(c)
    e1:SetType(EFFECT_TYPE_ACTIVATE)
    e1:SetCode(EVENT_FREE_CHAIN)
    e1:SetOperation(function(e,tp)
        local tc=Duel.GetMatchingGroup(Card.IsCode,tp,LOCATION_EXTRA,0,nil,WANTED):GetFirst()
        local mg=Duel.GetMatchingGroup(function(c) return c:IsCanBeFusionMaterial(tc) and not c:IsCode(${UNFIT.get(FILLER)}) end,tp,LOCATION_DECK+LOCATION_EXTRA,0,tc)
        if tc:CheckFusionMaterial(mg,nil,PLAYER_NONE) then Duel.Remove(Duel.SelectFusionMaterial(tp,tc,mg,nil,PLAYER_NONE),POS_FACEUP,REASON_RULE) end
    end)
    c:RegisterEffect(e1)
end`);
    scripts.set(`c${READY_TRAP}.lua`, `local s,id=GetID()
function s.initial_effect(c)
    local e1=Effect.CreateEffect(c)
    e1:SetType(EFFECT_TYPE_ACTIVATE)
    e1:SetCode(EVENT_FREE_CHAIN)
    c:RegisterEffect(e1)
end`);
    const script = name => {
        if (!scripts.has(name)) {
            const code = Number((/^c(\d+)\.lua$/.exec(name) || [])[1]), alias = code && rows.has(code) ? rows.get(code).alias : 0;
            scripts.set(name, readScript(name) || (alias ? readScript(`c${alias}.lua`) : ''));
        }
        return scripts.get(name);
    };
    const allSets = [...new Set([...rows.values()].flatMap(row => cardData(row).setcodes))];
    const data = new Map([...TO_GY, ...SUMMONS, ...Object.values(HAPPENS), { code: FUSE }].map(({ code, monster }) => [code, { ...TOKEN, code, ...(monster ? { type: EFFECT_MONSTER, level: 12, ...monster, ...(monster.isAll && { setcodes: allSets }) } : { type: NORMAL_SPELL, level: 0, attribute: 0, race: 0n }) }]));
    if (new Set([...data.keys(), READY_TRAP, ...UNFIT.values()]).size < data.size + 1 + UNFIT.size) throw new Error('two made-up cards have the same number');
    data.set(READY_TRAP, { ...TOKEN, code: READY_TRAP, type: NORMAL_TRAP, level: 0, attribute: 0, race: 0n });
    UNFIT.forEach((code, real) => data.set(code, { ...cardData(rows.get(real)), code, alias: 0 }));
    const isUnfit = new Set(UNFIT.values());
    const card = code => {
        if (!data.has(code)) data.set(code, rows.has(code) ? cardData(rows.get(code)) : { ...TOKEN, code });
        return data.get(code);
    };
    const alias = code => (rows.has(code) && rows.get(code).alias) || code;
    const same = (a, b) => a === b || alias(a) === alias(b);
    const isExtra = code => rows.has(code) && !!(rows.get(code).type & EXTRA_DECK);
    const nameOf = code => (rows.has(code) ? rows.get(code).name : code === READY_TRAP ? 'a Normal Trap' : (HELP.find(h => h.sender === code) || { say: `#${code}` }).say.replace(/ \{\d\}/, ' it'));
    // The same functions for every duel, as the wasm binding never lets go of them
    const side = { startingLP: 8000, startingDrawCount: 0, drawCountPerTurn: 1 };
    let heard = [];                         // what the engine says, for USUAL
    const setup = {
        flags: Mode.MODE_MR5 | Mode.PSEUDO_SHUFFLE, seed: [1n, 1n, 1n, 1n], team1: side, team2: side,
        cardReader: card, scriptReader: name => script(path.posix.basename(name)), errorHandler: (_, text) => { if (heard.length < 1000) heard.push(text); }
    };

    // Reading the engine's own scripts takes ten times as long as a duel does. So it's done once, and every duel starts
    // with the memory as it was then. That's the first 2 MB; a duel that needs more takes it from right above those.
    const first = lib.createDuel(setup);
    CORE_SCRIPTS.forEach(name => lib.loadScript(first, name, script(name)));
    const isBlank = at => new BigUint64Array(memory.buffer, at, PAGE / 8).every(n => !n);
    const snapshot = () => {
        let used = memory.buffer.byteLength;
        while (isBlank(used - PAGE)) used -= PAGE;
        return new Uint8Array(memory.buffer, 0, used).slice();
    };
    const plain = snapshot();
    let table = plain, dirty = 0;           // what a duel starts with, and up to where the last one may have written
    const newDuel = () => {
        const now = new Uint8Array(memory.buffer);
        now.set(table);
        if (dirty > table.length) now.fill(0, table.length, dirty);
        for (let at = Math.max(dirty, table.length); at < now.length && !isBlank(at); at += PAGE) now.fill(0, at, at + PAGE);
        dirty = table.length;
        return first;
    };
    /** The memory with these cards on the table already: reading their scripts is what takes the time. */
    const setTable = (location, codes, before = '', after = '') => {
        table = plain;
        newDuel();
        if (before) lib.loadScript(first, 'before.lua', before);
        codes.forEach(code => lib.duelNewCard(first, { team: 0, duelist: 0, code, controller: 0, location, sequence: 0, position: P.FACEDOWN }));
        if (after) lib.loadScript(first, 'after.lua', after);
        const made = snapshot();
        dirty = made.length;
        return made;
    };
    /** Does something with other cards on the table. */
    const at = (other, act) => {
        table = other;
        try { return act(); } finally { table = plain; }
    };

    /** The first free place a card can go to, or the center one. */
    const place = (mask, player, center) => {
        const taken = Number(BigInt.asUintN(32, BigInt(mask)));
        if (center) for (const [location, bit] of [[L.MZONE, 2], [L.SZONE, 10]]) if (!(taken & (1 << bit))) return { player, location, sequence: 2 };
        for (const [whose, location, from, n] of [[0, L.MZONE, 0, 7], [0, L.SZONE, 8, 8], [1, L.MZONE, 16, 7], [1, L.SZONE, 24, 8]]) {
            for (let sequence = 0; sequence < n; sequence++) {
                if (!(taken & (1 << (from + sequence)))) return { player: player === 1 ? 1 - whose : whose, location, sequence };
            }
        }
        return { player: 0, location: L.MZONE, sequence: 0 };
    };

    /**
     * One duel. { ok, stage: how many of the route's cards were fetched, landed: where each went, used: the partners that
     * something was done with, points, log }. Besides cards, `help` can have
     *   acts      made-up Spells in hand that do something to one of the route's cards, [{ code, at: which, way }]
     *   hand, field, set, grave, pzone, banished, faceup   passcodes of other cards that are there, faceup in the Extra Deck;
     *             those for a Pendulum Zone are in hand and get activated
     *   center    monsters go to the center Main Monster Zone, and Spells and Traps to the zone behind it
     *   unfit     no materials but the route's cards
     *   materials what's on the field is there to be Fusion Material, also with unfit
     *   idle      called whenever there's something to choose, with the message and which time it is; true stops the duel
     *   open      the time from which on Extra Deck monsters can be Summoned by their own rules, with allOf()
     *   summons   a Set to add what the last card can Special Summon from the Extra Deck
     *   gets      a Set to add what the monster before the last card can get out of the Deck
     *   byEffect  the Extra Deck monsters have to be Summoned by an effect: the materials are there already
     *   buries    the Extra Deck monsters after the first card have to be sent to the GY by the card before them
     *   moved     called with every card that goes somewhere, and where
     *   isCard    the sender is a real card, and the route only counts when that sends its card to the GY
     *   home      where the route's first card is: h hand, f field, s Set, or in the Field Zone
     *   before    Lua to start with
     */
    function play(route, help, answers) {
        const duel = newDuel();
        const points = [], log = [], partners = help.deck || [], used = new Set(), acts = help.acts || [], resolved = new Set();
        const extraFirst = isExtra(route[0]), end = route.length - 1;
        let stage = 0, landed = '', done = false, links = [], working = 0, chosen = 0, actions = 0, refused = false, asked = 0n, later = 0, arrived = false, sent = !help.isCard;
        const pick = (options, all = false, apart = false) => {
            if (options.length < 2) return options[0];
            const answer = answers[points.length] || 0;
            points.push({ n: options.length, stage, all, apart });
            return options[Math.min(answer, options.length - 1)];
        };
        const say = response => lib.duelSetResponse(duel, response);
        /** The Types or Attributes to declare: any of them for what comes after the route, and else the first one or that of its next card. */
        const declare = ({ available, count }, its) => {
            const all = [];
            for (let bit = 1n; bit <= BigInt(available); bit <<= 1n) if (BigInt(available) & bit) all.push(bit);
            const next = stage < end ? BigInt(card(route[stage + 1])[its]) : 0n;
            const first = pick(stage < end ? [...new Set([all[0], ...all.filter(bit => next & bit)])] : all, true, true);
            return [first, ...all.filter(bit => bit !== first)].slice(0, Math.max(1, count || 1));
        };
        const inRoute = code => route.findIndex(c => same(c, code));
        // Which card to choose: the next one of the route from the Deck, then something outside the route, and one of
        // its own cards only when nothing else will do
        const worth = c => {
            // What the card before it takes out of the Deck can't be got by the monster that it sent to the GY
            if (help.buries && c.location === L.DECK && working && !same(working, route[stage]) && inRoute(c.code) > stage) return 3;
            if (!sent && working === help.sender && same(c.code, route[0]) && LANDED[c.location] === help.home) return -1;
            if ((c.location === L.DECK || (help.buries && c.location === L.EXTRA)) && route[stage + 1] && same(c.code, route[stage + 1])) return 0;
            const at = inRoute(c.code);
            return at < 0 ? 1 : at < stage ? 2 : 3;
        };
        /** The orders in which to choose from these cards: every different card once at the front. */
        const orders = cards => {
            const list = cards.map((c, i) => ({ code: c.code, location: c.location, i, worth: worth(c) })).sort((a, b) => a.worth - b.worth), seen = new Set();
            return list.filter(c => !seen.has(`${c.code}:${c.location}`) && seen.add(`${c.code}:${c.location}`))
                .map(c => [c.i, ...list.filter(o => o.i !== c.i).map(o => o.i)]);
        };
        /** Which cards are there to choose from, for those who want to know. */
        const look = cards => {
            if (help.gets && stage === end - 1 && same(working, route[stage])) cards.filter(c => c.location === L.DECK && c.controller === 0).forEach(c => help.gets.add(c.code));
            if (help.summons && stage === end && same(working, route[end]) && asked === SUMMON_IT) {
                const extra = cards.filter(c => c.location === L.EXTRA && c.controller === 0);
                extra.forEach(c => help.summons.add(c.code));
                if (extra.length) done = true;
            }
        };
        const some = m => {
            const n = Math.max(1, m.min);
            // "Reveal 1 Fusion Monster in your Extra Deck, and Special Summon ...": which one it is, matters
            const all = !!help.summons && asked !== SUMMON_IT && stage === end && same(working, route[end]) && m.selects.every(c => c.location === L.EXTRA);
            // The opponent doesn't choose what helps
            const chosen = m.player === 0 ? pick(orders(m.selects), all).slice(0, n)
                : m.selects.map((c, i) => ({ i, worth: worth(c) })).sort((a, b) => b.worth - a.worth).slice(0, n).map(c => c.i);
            chosen.map(i => m.selects[i].code).filter(code => partners.includes(code)).forEach(code => used.add(code));
            return chosen;
        };
        /** Which card a made-up Spell is for: the route's, from where it landed; -1 when it isn't there. */
        const toSend = ({ at, way }, cards) => {
            const home = at ? landed[at - 1] : extraFirst ? 'e' : 'h', { at: places } = HAPPENS[way] || {};
            return cards.findIndex(c => same(c.code, route[at]) && (places ? places.includes(LANDED[c.location]) && (way !== FLIP || c.position & P.FACEDOWN) : way === 'field' ? c.location !== L.HAND && c.location !== L.EXTRA : LANDED[c.location] === home));
        };
        /** Whether something is about to happen to the card that has to go on, in one of these ways. */
        const waits = (...ways) => acts.some(act => act.at === stage && ways.includes(act.way));

        const answer = {
            [M.SELECT_IDLECMD](m) {
                if (m.player !== 0 || ++actions > MAX_ACTIONS || (help.idle && help.idle(m, { duel, stage, actions, points, log }))) { done = true; return; }
                const plays = [], seen = new Set();
                const add = (cards, action, wanted) => cards.forEach((c, index) => {
                    if (c.controller !== 0 || !wanted(inRoute(c.code))) return;
                    const key = action === Idle.SELECT_SUMMON ? `summon ${c.code}` : `${action} ${index}`;
                    if (!seen.has(key) && seen.add(key)) plays.push({ action, index });
                });
                const its = at => at === stage, others = at => at >= 0 && at !== stage;
                add(m.activates, Idle.SELECT_ACTIVATE, its);
                add(m.special_summons, Idle.SELECT_SPECIAL_SUMMON, its);
                add(m.summons, Idle.SELECT_SUMMON, its);
                if (help.sender && stage === help.at) m.activates.forEach((c, index) => { if (c.code === help.sender) plays.push({ action: Idle.SELECT_ACTIVATE, index }); });
                acts.filter(act => act.at === stage).forEach(({ code }) => { const index = m.activates.findIndex(c => c.code === code); if (index >= 0) plays.push({ action: Idle.SELECT_ACTIVATE, index }); });
                if (!sent) [[m.special_summons, Idle.SELECT_SPECIAL_SUMMON], [m.summons, Idle.SELECT_SUMMON]].forEach(([cards, action]) => cards.forEach((c, index) => { if (c.code === help.sender) plays.push({ action, index }); }));
                const trap = help.set ? m.activates.findIndex(c => c.code === READY_TRAP) : -1;
                if (trap >= 0) plays.push({ action: Idle.SELECT_ACTIVATE, index: trap });
                const scale = help.pzone ? m.activates.findIndex(c => help.pzone.includes(c.code) && c.location === L.HAND) : -1;
                if (scale >= 0) plays.push({ action: Idle.SELECT_ACTIVATE, index: scale });
                add(m.activates, Idle.SELECT_ACTIVATE, others);
                add(m.special_summons, Idle.SELECT_SPECIAL_SUMMON, others);
                add(m.summons, Idle.SELECT_SUMMON, at => at < 0);
                add(m.summons, Idle.SELECT_SUMMON, others);
                if (waits(FLIP)) add(m.monster_sets, Idle.SELECT_MONSTER_SET, its);
                if (waits('field', 'send', 'destroy', 'banish')) add(m.spell_sets, Idle.SELECT_SPELL_SET, its);
                if (m.to_ep) plays.push({ action: Idle.TO_EP, index: null });
                if (!plays.length) { done = true; return; }
                const play = pick(plays);
                if (help.open === actions + 1) lib.loadScript(duel, 'open.lua', 'IS_OPEN=true');
                say({ type: R.SELECT_IDLECMD, ...play });
            },
            [M.SELECT_BATTLECMD]() { done = true; },
            [M.SELECT_CHAIN](m) {
                const mine = m.player !== 0 ? [] : m.selects.map((c, i) => ({ i, at: !sent && c.code === help.sender ? stage : inRoute(c.code) })).filter(c => c.at >= 0)
                    .sort((a, b) => (b.at === stage) - (a.at === stage)).map(c => c.i);
                say({ type: R.SELECT_CHAIN, index: pick(!m.forced || !m.selects.length ? [...mine, null] : mine.length ? mine : [0]) });
            },
            [M.SELECT_EFFECTYN]() { say({ type: R.SELECT_EFFECTYN, yes: pick([true, false]) }); },
            [M.SELECT_YESNO]() { say({ type: R.SELECT_YESNO, yes: pick([true, false]) }); },
            [M.SELECT_OPTION](m) { say({ type: R.SELECT_OPTION, index: pick(m.options.map((_, i) => i)) }); },
            [M.SELECT_CARD](m) {
                look(m.selects);
                const act = acts.find(({ code }) => code === working), its = act ? toSend(act, m.selects) : null;
                if (its === -1) done = true;
                else say({ type: R.SELECT_CARD, indicies: its === null ? some(m) : [its] });
            },
            [M.SELECT_TRIBUTE](m) { say({ type: R.SELECT_TRIBUTE, indicies: some(m) }); },
            [M.SELECT_UNSELECT_CARD](m) {
                look(m.select_cards);
                const enough = m.can_finish && chosen >= Math.max(1, m.min);
                chosen = enough ? 0 : chosen + 1;
                const index = enough ? null : pick(orders(m.select_cards))[0];
                if (index !== null && partners.includes(m.select_cards[index].code)) used.add(m.select_cards[index].code);
                say({ type: R.SELECT_UNSELECT_CARD, index });
            },
            [M.SELECT_SUM](m) {
                const worth = i => m.selects[i].amount & 0xffff, must = m.selects_must.reduce((sum, c) => sum + (c.amount & 0xffff), 0), list = [];
                for (let i = 0, sum = must; i < m.selects.length && sum < m.amount; i++) {
                    list.push(i);
                    sum += worth(i);
                }
                // When the first ones are too much together, others may be exactly enough
                const exactly = (from, left) => {
                    if (!left) return [];
                    for (let i = from; i < m.selects.length; i++) {
                        const rest = worth(i) <= left && exactly(i + 1, left - worth(i));
                        if (rest) return [i, ...rest];
                    }
                    return null;
                };
                say({ type: R.SELECT_SUM, indicies: exactly(0, m.amount - must) || list });
            },
            [M.SELECT_PLACE](m) { say({ type: R.SELECT_PLACE, places: [place(m.field_mask, m.player, help.center)] }); },
            [M.SELECT_DISFIELD](m) { say({ type: R.SELECT_DISFIELD, places: [place(m.field_mask, m.player)] }); },
            [M.SELECT_POSITION](m) { say({ type: R.SELECT_POSITION, position: [P.FACEUP_ATTACK, P.FACEUP_DEFENSE, P.FACEDOWN_DEFENSE].find(p => m.positions & p) }); },
            [M.SELECT_COUNTER](m) { say({ type: R.SELECT_COUNTER, counters: m.cards.map((_, i) => (i ? 0 : m.count)) }); },
            [M.SORT_CARD]() { say({ type: R.SORT_CARD, order: null }); },
            [M.SORT_CHAIN]() { say({ type: R.SORT_CARD, order: null }); },
            [M.ANNOUNCE_NUMBER](m) { say({ type: R.ANNOUNCE_NUMBER, value: pick(m.options.map((_, i) => i)) }); },
            [M.ANNOUNCE_RACE](m) { say({ type: R.ANNOUNCE_RACE, races: declare(m, 'race') }); },
            [M.ANNOUNCE_ATTRIB](m) { say({ type: R.ANNOUNCE_ATTRIB, attributes: declare(m, 'attribute').map(Number) }); },
            // An Extra Deck monster isn't what such a card gets, so then it's the one that's there
            [M.ANNOUNCE_CARD]() { say({ type: R.ANNOUNCE_CARD, card: stage < end && !isExtra(route[stage + 1]) ? route[stage + 1] : route[stage] }); },
            [M.ROCK_PAPER_SCISSORS]() { say({ type: R.ROCK_PAPER_SCISSORS, value: 1 }); }
        };
        const watch = {
            [M.NEW_TURN](m) { if (m.player === 1) done = true; },
            [M.HINT](m) {
                if (m.hint_type === ASKS) asked = BigInt(m.hint);
                else if (m.hint_type === SHOWS && !working) later = Number(m.hint);
            },
            [M.WIN]() { done = true; },
            [M.RETRY]() { refused = done = true; }, // the engine didn't take the answer
            [M.CHAINING](m) { links[m.chain_size] = working = m.code; log.push(`Uses ${nameOf(m.code)}`); },
            [M.CHAIN_SOLVING](m) { working = links[m.chain_size]; resolved.add(alias(working)); },
            [M.CHAIN_END]() { links = []; working = later = 0; },
            // Which card of the Deck it is, is luck, as soon as there's more than the route's own
            [M.RANDOM_SELECTED](m) { if ((partners.length || help.gets) && m.cards.some(c => c.location === L.DECK)) done = true; },
            [M.SUMMONING](m) { log.push(`Normal Summons ${nameOf(m.code)}`); },
            // The next card leaves the Deck, and it's the card before it that does it. Being put on top of the Deck
            // isn't leaving it. An Extra Deck monster can also be Summoned with what's on the field.
            [M.MOVE](m) {
                const next = route[stage + 1], { from, to } = m;
                if (help.moved) help.moved(m.card, to.location);
                if (to.location === L.GRAVE && working === help.sender && same(m.card, route[0])) sent = true;
                if (from.controller !== 0 || !LANDED[to.location]) return;
                // "During the End Phase of this turn, add 1 ...": that's no chain anymore. It may show which card it is
                const mine = working ? same(working, route[stage]) : from.location === L.DECK && (later ? same(later, route[stage]) : resolved.has(alias(route[stage]))), up = from.location === L.EXTRA && to.location === L.MZONE;
                if (up && extraFirst && !stage && same(m.card, route[0])) arrived = true;
                if (help.gets && mine && stage === end - 1 && from.location === L.DECK) help.gets.add(m.card);
                if (help.summons && mine && stage === end && up) { help.summons.add(m.card); done = true; }
                const summoned = up && (mine || (!working && !help.byEffect)), buried = mine && from.location === L.EXTRA && to.location === L.GRAVE;
                if (!next || !same(m.card, next) || !(from.location === L.DECK ? mine : help.buries ? buried : summoned)) return;
                if (!sent) { done = true; return; }
                stage++;
                landed += from.location === L.DECK || mine ? LANDED[to.location] : 'x';
                log.push(`=> ${from.location === L.DECK ? 'gets' : help.buries ? 'sends' : 'Summons'} ${nameOf(next)} (${landed.at(-1)})`);
                if (stage === end && !help.idle && !help.summons) done = true;
            }
        };

        try {
            const put = (code, location, sequence = 0, position = P.FACEDOWN, player = 0) =>
                lib.duelNewCard(duel, { team: player, duelist: 0, code, controller: player, location, sequence, position });
            [...route.slice(1), ...partners].forEach(code => put(code, isExtra(code) ? L.EXTRA : L.DECK));
            const filler = help.unfit ? UNFIT.get(FILLER) : FILLER;
            for (let i = 0; i < 8; i++) [0, 1].forEach(player => put(filler, L.DECK, 0, P.FACEDOWN, player));
            const isField = card(route[0]).type & FIELD_SPELL;
            if (help.home === 's') put(route[0], L.SZONE, isField ? 5 : 2, isField ? P.FACEUP_ATTACK : P.FACEDOWN);
            else if (help.home === 'f') put(route[0], L.MZONE, 3, P.FACEUP_ATTACK);
            else put(route[0], extraFirst ? L.EXTRA : L.HAND);
            (help.hand || []).forEach(code => put(code, L.HAND));
            if (help.sender && !(help.field || []).includes(help.sender)) put(help.sender, L.HAND);
            (help.field || []).forEach((code, i) => {
                const { type } = card(code), spell = !(type & 1);
                put(code, spell ? L.SZONE : L.MZONE, type & FIELD_SPELL ? 5 : i, P.FACEUP_ATTACK);
            });
            (help.set || []).forEach((code, i) => put(code, L.SZONE, 4 - i));
            acts.forEach(({ code }) => put(code, L.HAND));
            [['grave', L.GRAVE], ['banished', L.REMOVED], ['faceup', L.EXTRA], ['pzone', L.HAND]].forEach(([where, location]) => (help[where] || []).forEach(code => put(code, location, 0, location === L.HAND ? P.FACEDOWN : P.FACEUP_ATTACK)));
            if (help.unfit && !help.materials && (help.field || []).some(code => !isUnfit.has(code))) lib.loadScript(duel, 'unfit.lua', NO_MATERIALS);
            if (help.before) lib.loadScript(duel, 'before.lua', help.before);
            if (help.open === 0) lib.loadScript(duel, 'open.lua', 'IS_OPEN=true');
            lib.startDuel(duel);
            for (let step = 0; step < MAX_STEPS && !done; step++) {
                const status = lib.duelProcess(duel);
                for (const m of lib.duelGetMessage(duel)) {
                    if (done) break;
                    if (watch[m.type]) watch[m.type](m);
                    else if (answer[m.type]) answer[m.type](m);
                }
                if (status === OcgProcessResult.END) break;
            }
        } catch (err) {
            log.push(`Stopped: ${err.message}`);
        }
        return { ok: stage === end, stage, landed, used: [...used], points, log, refused, arrived, answers };
    }

    /** Looks for a way of making the choices that plays the whole route. */
    function solve(route, help, most = MAX_DUELS) {
        const open = [{ answers: [], stage: 0, changed: 0 }];
        let best = null, duels = 0;
        while (open.length && duels < most) {
            open.sort((a, b) => b.stage - a.stage || a.changed - b.changed);
            const { answers, changed } = open.shift(), result = play(route, help, answers);
            duels++;
            if (!best || result.stage > best.stage) best = result;
            if (result.ok) break;
            result.points.forEach(({ n, stage }, k) => {
                if (k < answers.length) return;
                for (let other = 1; other < Math.min(n, MAX_ANSWERS); other++) {
                    open.push({ answers: [...answers, ...Array(k - answers.length).fill(0), other], stage, changed: changed + 1 });
                }
            });
        }
        return { ...best, duels };
    }

    /** The cards to play with for an entry of HELP; `unfit` when a route Summons with its own cards. */
    const helpOf = ({ hand = [], field = [], at, way, sender, materials = false }, attributes, unfit) => {
        const card = kind => {
            const code = kind === 'trap' ? TRAP : kind === 'any' ? MONSTERS[ATTRIBUTES.find(a => !attributes.includes(a))] || FILLER : MONSTERS[kind];
            return (unfit && UNFIT.get(code)) || code;
        };
        return { hand: hand.map(card), field: field.map(card), acts: sender ? [{ code: sender, at, way }] : [], unfit, materials };
    };
    /** The same for something that namedFinder() read in the text of the route's card in that place, with one of its `fields`. */
    const helpNamed = ({ spell, act, acts = [] }, codes, at, unfit) => ({ [spell || 'field']: codes, acts: [...acts, ...(act ? [{ code: (HAPPENS[act] || TO_GY.find(w => w.way === act)).code, at, way: act }] : [])], unfit });
    const PLACES = ['hand', 'field', 'set', 'grave', 'pzone', 'banished', 'faceup', 'acts'];
    const both = (a, b) => ({ ...Object.fromEntries(PLACES.map(where => [where, [...(a[where] || []), ...(b[where] || [])]])), unfit: a.unfit || b.unfit });
    const sayAt = (say, at) => say.replace('{}', `{${at}}`);
    /** The places in HELP to try for a route that starts in the Extra Deck, the usual way to Summon its first card first. */
    const helpForExtra = code => {
        const how = SUMMONS.find(w => w.type & rows.get(code).type).way, of = way => HELP.flatMap((h, need) => (h.way === way && !h.at ? [need] : []));
        return [...of(how), ...of('Special'), ...of('send')];
    };

    /**
     * What an Extra Deck monster that a route starts with may need by its text, together with a way to Summon it: `usual` for
     * its own, else any other. Some things can also happen to it when it's still in the Extra Deck.
     */
    const withSummon = (code, named, usual) => [
        ...(usual ? named.filter(n => n.act && eventOf(n.act).extra) : []),
        ...SUMMONS.filter(w => (usual ? w.type & rows.get(code).type : !w.type))
            .flatMap(({ way, say: how, code }) => named.map(n => ({ ...n, say: andSay(how, n.say), acts: [{ code, at: 0, way }] })))
    ];

    /**
     * Whether a route works, and with how little.
     * @param {{ attributes: string[], ways: string[][], named?: object[][], partners: number[][], pairs?: string[], center?: boolean[], needs?: number[], just?: number[], materials?: number[], only?: string, buries?: boolean }} about
     *   the Attributes its cards' texts name; per card waysIn() its text, and what namedFinder() read there; per step the
     *   cards that it may need in the Deck or Extra Deck as well; for a route of more steps, which two things together to try;
     *   per card whether it matters in which zone it is. When the last card is a Fusion Monster: the places in
     *   HELP to try, and what materials() said. When it's known already: the need that isn't in HELP, by its `say`.
     *   just: of HELP only those places, before what's in `named`
     *   buries: its Extra Deck monsters after the first card are sent to the GY, not Summoned
     * @returns {{ ok: boolean, need: number, landed: string, partners: number[], stage: number, duels: number, log: string[] }}
     *   need: a place in HELP, or -1 when it's the one that `say` names; landed: per card where it went (h hand, f field, s Spell & Trap Zone, g GY, b banished, e
     *   face-up in the Extra Deck, x the field, Summoned with the route's own cards); partners: those it can't do without
     */
    function check(route, { attributes, ways, named = [], partners, pairs = null, center = [], needs = null, just = null, materials = [], only = '', buries = false }) {
        const deck = [], extraFirst = isExtra(route[0]), makes = !buries && route.slice(1).some(isExtra); // deck: the partners so far
        let duels = 0, best = null, stuck = 0;
        let most = needs || only ? MAX_DUELS / 4 : MAX_DUELS;
        const inCenter = center.some(Boolean);
        const attempt = (help, partners) => {
            const result = solve(route, { ...help, deck: partners, center: inCenter, buries }, most);
            duels += result.duels;
            return result;
        };
        /** Without partners, and else with those of the step it can't get past, if there are any. */
        const further = help => {
            const alone = attempt(help, []);
            if (alone.ok) return { ...alone, alone: true };
            for (let last = alone; ; last = null) {
                const result = last && !deck.length ? last : attempt(help, deck);
                const more = result.ok ? [] : (partners[result.stage] || []).filter(code => !deck.includes(code) && !route.some(c => same(c, code)));
                if (!more.length) return result;
                deck.push(...more);
            }
        };
        /** The same with as few partners as it can; it's known that it can't do without any. */
        const fewest = (help, result) => {
            let few = [...deck], last = { ...result, partners: few };
            const without = list => {
                const next = attempt(help, list);
                if (next.ok) { few = list; last = { ...next, partners: list }; }
            };
            if (result.used.length && result.used.length < few.length) without(result.used);
            [...few].reverse().forEach(code => { if (few.length > 1) without(few.filter(c => c !== code)); });
            return last;
        };
        /** Whether an entry of HELP could get the card in that place further. */
        const mayHelp = ({ only, at, way, type, sender }, stuck) => !(only && !attributes.includes(only)) && !(sender && type === undefined && (at !== stuck || !ways[at].includes(way)));
        for (const need of only ? [] : needs || just || (extraFirst ? helpForExtra(route[0]) : HELP.keys())) {
            const { type } = HELP[need];
            if (!needs && !just && (HELP[need].materials || (extraFirst ? type === 0 && best.arrived : type !== undefined) || !mayHelp(HELP[need], stuck))) continue;
            const help = { ...helpOf(HELP[need], attributes, makes), byEffect: !!needs };
            if (HELP[need].materials) materials.forEach(code => help[isExtra(code) ? 'field' : 'hand'].push(code));
            const result = further(help);
            if (result.ok) {
                const how = result.alone ? { ...result, partners: [] } : fewest(help, result);
                return { ...how, need, duels };
            }
            if (!best) stuck = result.stage;
            if (!best || result.stage > best.stage || (result.stage === best.stage && result.arrived)) best = result;
        }
        /** Tries it with this help; what check() returns when it works. */
        const works = (help, say) => {
            const result = further(help);
            return { result, how: result.ok && { ...(result.alone ? { ...result, partners: [] } : fewest(help, result)), need: -1, say, duels } };
        };
        const apart = codes => !codes.some(code => route.some(c => same(c, code)));
        const inOne = more => more.say && more.type === undefined && !more.materials;
        // A card of a certain name on the field, a Spell or something that happens to it, which only its own text can tell
        const inHelp = o => HELP.some(h => inOne(h) && h.say === sayAt(o.say, stuck) && mayHelp(h, stuck)); // tried already
        const others = needs ? [] : extraFirst ? (only ? [true, false] : [best.arrived]).flatMap(usual => withSummon(route[0], named[0] || [], usual)) : (named[stuck] || []).filter(o => !inHelp(o) && !(stuck && eventOf(o.act).first));
        for (const one of others.filter(o => !only || sayAt(o.say, 0) === only)) {
            const say = sayAt(one.say, extraFirst ? 0 : stuck);
            for (const codes of one.fields.filter(apart)) {
                const { result, how } = works(helpNamed(one, codes, extraFirst ? 0 : stuck, makes || extraFirst), say);
                if (how) return how;
                if (one.spell !== 'set' || one.acts || result.stage <= stuck) continue;
                for (const more of HELP.filter(more => inOne(more) && mayHelp(more, result.stage))) {
                    const { how } = works({ ...helpOf(more, attributes, makes), set: codes }, andSay(say, more.say));
                    if (how) return how;
                }
            }
        }
        // Two of those things: something that happens to it or a card that has to be there, and that or any other card
        if (needs || extraFirst || only || (pairs && !pairs.length)) return { ...best, need: 0, partners: [], duels };
        most = MAX_PAIR_DUELS;
        const asked = others.filter(o => o.spell !== 'set' && o.fields.some(apart)).map(o => ({ say: sayAt(o.say, stuck), isEvent: !!o.act, help: helpNamed(o, o.fields.find(apart), stuck, makes) }));
        const basic = HELP.filter(h => inOne(h) && !h.sender && !(h.hand && h.hand.length > 1) && mayHelp(h, stuck)).map(h => ({ say: h.say, help: helpOf(h, attributes, makes) }));
        const events = [...HELP.filter(h => inOne(h) && h.sender && mayHelp(h, stuck)).map(h => ({ say: h.say, isEvent: true, help: helpOf(h, attributes, makes) })), ...asked.filter(o => o.isEvent)], there = asked.filter(o => !o.isEvent);
        const two = [...events.flatMap(a => [...there, ...basic].map(b => [a, b])), ...there.flatMap((a, i) => [...there.slice(i + 1), ...basic].map(b => [a, b])), ...events.flatMap(a => events.filter(b => b !== a).map(b => [a, b]))].map(([a, b]) => ({ say: andSay(a.say, b.say), help: both(a.help, b.help) }));
        for (const { say, help } of two.filter(o => !pairs || pairs.includes(o.say)).slice(0, MAX_PAIRS)) {
            const { how } = works(help, say);
            if (how) return how;
        }
        return { ...best, need: 0, partners: [], duels };
    }

    /**
     * The ways a duel can go on after the route's last card, starting with the first one: calls each(answers), which
     * plays them, for `most` at most. More where every answer to a question counts, such as which card to reveal. The other
     * Types and Attributes to declare come after all that, as there are so many that nothing else would get its turn, and
     * also those on the way to the last card; not without `declare`. Returns whether there are any.
     */
    function explore(route, first, most, each, declare = true) {
        const later = [];
        const go = (open, most) => {
            for (let n = 0; open.length && n < most; n++) {
                const answers = open.shift(), { points } = each(answers);
                points.forEach(({ n, stage, all, apart }, k) => {
                    if (k < answers.length ? !apart || answers !== first : stage !== route.length - 1 && !apart) return;
                    const tried = Math.min(n, all ? MAX_REVEALS : MAX_ANSWERS / 2), list = apart ? later : open;
                    if (all && list === open) most += tried;
                    const now = answers[k] || 0, until = [...answers.slice(0, k), ...Array(Math.max(0, k - answers.length)).fill(0)];
                    for (let other = 0; other < tried; other++) if (other !== now) list.push([...until, other, ...answers.slice(k + 1)]);
                });
            }
        };
        go([first], most);
        const more = later.length > 0;
        if (declare) go(later, later.length + most);
        return more;
    }

    const extraTables = new Map();
    /** The table with the whole Extra Deck on it. Its monsters can't be Summoned by their own rules until IS_OPEN, as finding out which can takes the engine a tenth of a second every time there's something to choose. */
    const allOf = codes => {
        const key = codes.join(' ');
        if (!extraTables.has(key)) extraTables.set(key, setTable(L.EXTRA, codes, SHUT, SHUT_END));
        return extraTables.get(key);
    };
    const onField = duel => lib.duelQueryLocation(duel, { flags: LOOKS, controller: 0, location: L.MZONE })
        .filter(c => c && c.position & P.FACEUP && !isUnfit.has(c.code)).map(c => `${c.code}:${c.level}:${c.attribute}:${c.race}`).sort();
    const codesOf = cards => cards.map(card => card.split(':').slice(0, 2).join(':')).sort().join(' '); // without their Attribute and Type

    /**
     * Which of these Extra Deck monsters can be Summoned with the cards a route leaves on the field, or by its last card's
     * effect. { need, partners } is how the route itself works, summons what summonsIn() its last card's text, `mixed`
     * those of the monsters that mixes() is about, and `own` those with a rule of their own to be Summoned by.
     * @returns {[number, string, number][]}  passcode, x or f as in check() or o when it's by that rule, and what else it needs: a place in HELP
     */
    function offers(route, { attributes, summons }, { need, partners }, codes, mixed = [], own = []) {
        const last = route.length - 1, found = new Map(), odd = mixed.filter(code => codes.includes(code));
        const helped = need => ({ ...helpOf(HELP[need], attributes, true), deck: partners });
        const help = helped(need), start = last ? solve(route, help) : { ok: true, answers: [] };
        if (!start.ok) return [];

        const positions = new Map(); // what's on the field and which cards did something -> how to get there
        explore(route, start.answers, PATHS, answers => play(route, { ...help, idle: (m, { duel, stage, actions, points, log }) => {
            if (stage !== last) return false;
            const cards = onField(duel), used = [...new Set(log.filter(line => line.startsWith('Uses')))].sort(), key = [...cards, ...used].join('|');
            // The last card has to do something for it: be there, or have had an effect
            const helps = cards.some(card => same(Number(card.split(':')[0]), route[last])) || used.includes(`Uses ${nameOf(route[last])}`);
            const choices = points.map(({ apart }, i) => (apart ? '' : answers[i] || 0)).join(); // all but what it declared
            if (cards.length && helps && !positions.has(key)) positions.set(key, { cards, used, choices, answers, time: actions });
            return false;
        } }, answers));
        // Another one has the same cards and more, without doing more for it
        const lesser = (a, b) => b.cards.length > a.cards.length && a.cards.every(c => b.cards.includes(c)) && b.used.every(u => a.used.includes(u));
        const all = [...positions.values()], best = all.filter(a => !all.some(b => lesser(a, b)));
        const whole = allOf(codes);
        /** What the engine lets a player Summon there, with that table to start `from`: [passcode, x or o]. */
        const summonsAt = ({ cards, answers, time }, from, before = '') => {
            const got = new Map(), isIt = duel => (before ? codesOf(onField(duel)) === codesOf(cards) : `${onField(duel)}` === `${cards}`);
            at(from, () => play(route, { ...help, open: time, before: `HIDE=true\n${before}`, idle: (m, { duel, actions }) => {
                if (actions < time) return false;
                if (!isIt(duel)) return true;
                m.special_summons.filter(c => c.location === L.EXTRA).forEach(({ code }) => got.set(code, own.includes(code) ? 'o' : 'x'));
                const either = [...got].filter(([code, how]) => how === 'o' && !(card(code).type & FUSION)).map(([code]) => code); // a Fusion Summon takes an effect
                if (either.length) {
                    heard = [];
                    lib.loadScript(duel, 'usual.lua', USUAL(either));
                    either.filter(code => heard.includes(`usual ${code}`)).forEach(code => got.set(code, 'x'));
                }
                return true;
            } }, answers));
            return [...got];
        };
        // The same cards with another Type or Attribute, by the one that they declare: that can be some 180 of them, too many
        // to try each with the whole Extra Deck. So first with all Types and Attributes at once, and then only what that gives and
        // what it can't tell about
        const alike = new Map();
        best.forEach(a => { const key = [codesOf(a.cards), ...a.used, a.choices].join('|'); alike.set(key, [...(alike.get(key) || []), a]); });
        const add = list => list.forEach(([code, how]) => { if (!found.has(code) || how === 'x') found.set(code, [code, how, need]); });
        alike.forEach(([first, ...others]) => {
            add(summonsAt(first, whole));
            if (others.length <= FEW_ALIKE) { others.forEach(a => add(summonsAt(a, whole))); return; }
            const maybe = [...new Set([...summonsAt(first, whole, ALL_KINDS).map(([code]) => code), ...odd])].filter(code => !found.has(code));
            if (!maybe.length) return;
            const few = setTable(L.EXTRA, maybe, SHUT, SHUT_END);
            others.forEach(a => add(summonsAt(a, few)));
        });

        if (summons) {
            /** What its effect can Summon, with that table to start `from`, and whether there's more to declare. */
            const madeAt = (other, from, declare, before = '') => {
                const got = new Set(), help = { ...helped(other), before, summons: got, ...(summons === 'rules' && { open: 0 }) };
                const more = at(from, () => explore(route, last ? solve(route, { ...help, summons: null, idle: () => false }, EFFECT_PATHS).answers : [], EFFECT_PATHS, answers => play(route, help, answers), declare));
                return { got, more };
            };
            for (const other of last || need ? [need] : [0, 1, 2, 3]) {
                const { got, more } = madeAt(other, whole, false);
                const maybe = more ? [...new Set([...madeAt(other, whole, false, ALL_KINDS).got, ...odd])].filter(code => !got.has(code)) : []; // as above
                if (maybe.length) madeAt(other, setTable(L.EXTRA, maybe, SHUT, SHUT_END), true).got.forEach(code => got.add(code));
                got.forEach(code => { if (!found.has(code)) found.set(code, [code, 'f', other]); });
                if (got.size) break;
            }
        }
        // Some can only be Summoned in their own way, which isn't what their first line says
        if (!positions.size && isExtra(route[0]) && HELP[need].type) return offers(route, { attributes, summons }, { need: HELP.findIndex(h => h.type === 0), partners }, codes, mixed, own);
        return [...found.values()].filter(([code]) => !route.includes(code));
    }

    const crowds = new Map(); // the last few tables with a monster's goals in the Deck or Extra Deck
    const crowdOf = (location, codes, ...more) => {
        const key = `${location} ${codes}`;
        if (!crowds.has(key)) {
            if (crowds.size > 7) crowds.delete(crowds.keys().next().value);
            crowds.set(key, setTable(location, codes, ...more));
        }
        return crowds.get(key);
    };
    /**
     * After a route that ends with an Extra Deck monster: which of these cards doesn't it get? `goals` are those it gets
     * when it's Summoned some other way, or with `buries` in how the route works when it's sent to the GY some other way, all with the same thing next to it in hand or on the field, `need`, or one of the
     * Spells that namedFinder() read in its text, `more`; with `at` that's what the card in that place of the route needs.
     */
    function lacking(route, { attributes, materials }, { need, partners, buries = false }, goals, beside, more = { fields: [[]], spell: 'hand' }) {
        const help = { ...helpOf(HELP[need], attributes, !buries), deck: partners, buries }, got = new Set(), crowd = crowdOf(L.DECK, [...goals, ...beside]);
        if (HELP[need].materials) materials.forEach(code => help[isExtra(code) ? 'field' : 'hand'].push(code));
        /** Tries them one by one; most of the time the first one's duel shows them all. */
        const tryAll = (help, misses) => {
            for (const code of goals) {
                if (got.has(code)) continue;
                if (solve([...route, code], help, MAX_DUELS / 2).ok) got.add(code);
                else if (!misses--) return;
            }
        };
        for (const codes of more.fields) {
            const all = { ...help, ...both(help, helpNamed(more, codes, more.at ?? route.length - 1, !buries)) }, had = [...got];
            at(crowd, () => tryAll({ ...all, gets: got }, 1));
            const own = { ...all, deck: [...new Set([...partners, ...beside])] };
            // The others in the Deck can have done a part of it, such as being a Tribute: a few without them tell
            const some = goals.filter(code => got.has(code) && !had.includes(code)).filter((_, i, { length }) => [0, length >> 1, length - 1].includes(i));
            const helped = !some.every(code => solve([...route, code], own, MAX_DUELS / 2).ok);
            if (helped) {
                got.clear();
                had.forEach(code => got.add(code));
            }
            // And they can be in the way
            tryAll(own, helped ? goals.length : 2);
            if (goals.every(code => got.has(code))) break;
        }
        return goals.filter(code => !got.has(code));
    }

    /**
     * After a route that ends with an Extra Deck monster: which of these others can't be Summoned with it there, or by its
     * effect? `goals` are those that can be when it's there some other way, with nothing else but the cards in `beside` in the Deck.
     * It can be that an effect on the way only lets you Summon Synchro Monsters, or that a Spell has to be activated first.
     */
    function unmade(route, { attributes, materials }, { need, partners }, goals, beside) {
        const help = { ...helpOf(HELP[need], attributes, true), deck: partners }, got = new Set(), last = route.length - 1;
        if (HELP[need].materials) materials.forEach(code => help[isExtra(code) ? 'field' : 'hand'].push(code));
        const start = solve(route, help);
        if (!start.ok) return []; // offers() got there in a way that isn't found here, so this can't tell
        // Most of the time the engine lists them all in one duel
        at(crowdOf(L.EXTRA, goals, SHUT, SHUT_END), () => play(route, { ...help, before: 'HIDE=true\nIS_OPEN=true', idle: (m, { stage }) => {
            if (stage === last) m.special_summons.filter(c => c.location === L.EXTRA && goals.includes(c.code)).forEach(c => got.add(c.code));
            return got.size === goals.length;
        } }, start.answers));
        const own = { ...help, deck: [...new Set([...partners, ...beside])] };
        return goals.filter(code => !got.has(code) && !solve([...route, code], own).ok);
    }

    /**
     * Whether `sender` sends the first card of a one-step route to the GY from its `home`, so that it gets the second one.
     * It starts in hand or else on the field, and `deck` has what the two of them may need there.
     */
    function sends(sender, route, home, deck) {
        const isMonster = !!(card(sender).type & 1);
        let duels = 0;
        const ok = [[], ...(isMonster ? [[sender]] : [])].some(field => {
            const result = solve(route, { field, at: 0, sender, isCard: true, home, deck }, MAX_DUELS / 2);
            duels += result.duels;
            return result.ok;
        });
        return { ok, duels };
    }

    /** Cards from the pool that this Fusion Monster can be made of, the first ones that will do; none when there aren't any. */
    function materials(code, pool) {
        const used = [];
        play([FUSE], { unfit: true, deck: [code, ...pool], before: `WANTED=${alias(code)}`, moved: (card, to) => { if (to === L.REMOVED) used.push(card); } }, []);
        return used;
    }
    return { check, offers, lacking, unmade, sends, materials, codes: new Set(rows.keys()) };
}
