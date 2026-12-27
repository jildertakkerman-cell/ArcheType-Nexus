-- Real cards without data
--
-- 49 released cards can't be found on the site, because the database either
--   * has them as "Anime Only" rows without a passcode or any other data (37 cards, such as Chaos Ruler, the
--     Chaotic Magical Dragon and SPYRAL Resort), or
--   * doesn't have them at all (12 cards, such as Cosmic Quasar Dragon).
--
-- This fills in the 37 rows, adds the 12 cards, and links each to its archetype. The data comes from YGOProDeck.
-- Existing archetype links, actions and tags of the 37 stay as they are. Rows that have a passcode are never
-- touched, so running it a second time changes nothing.
--
-- The All cards page shows these cards either way: scripts/build-all-cards.js takes them from YGOProDeck until they
-- are here. The archetype card browser, deck pages and card tags need them in the database.
--
-- Run this file by hand in the Supabase SQL editor, once. The last statement lists the cards: 49 rows, all with a
-- passcode, format TCG (or OCG for Aroma Strategy, which has no TCG release yet).

begin;

create temporary table if not exists real_cards (
  cardname text, passcode bigint, cardtype text, attribute text, property text, types text, level int, atk int, def int,
  link int, pendulumscale int, tcgreleasedate date, ocgreleasedate date, archetypename text, description text
);
truncate real_cards;

insert into real_cards (cardname, passcode, cardtype, attribute, property, types, level, atk, def, link, pendulumscale, tcgreleasedate, ocgreleasedate, archetypename, description) values
  -- In the database without data
  ('Alsei, the Sylvan High Protector', 10406322, 'XYZ Monster', 'LIGHT', null, 'Plant', 8, 2300, 3200, null, null, '2014-01-24', '2013-11-16', 'Sylvan',
   E'2 Level 8 monsters\r\nOnce per turn: You can declare 1 card name; excavate the top card of your Deck, and if it is the declared card, add it to your hand. Otherwise, send it to the Graveyard. If a card is sent from your Deck to the Graveyard by a card effect (except during the Damage Step): You can detach 1 Xyz Material from this card, then target 1 card on the field; place that target on either the top or bottom of the Deck. You can only use this effect of "Alsei, the Sylvan High Protector" once per turn.'),
  ('Artifact Ignition', 29223325, 'Spell Card', null, 'Quick-Play', null, null, null, null, null, null, '2014-05-16', '2014-02-15', 'Artifact',
   E'Target 1 Spell/Trap Card on the field; destroy that target, and if you do, Set 1 "Artifact" monster directly from your Deck to your Spell & Trap Zone as a Spell Card. If this card in its owner''s possession is destroyed by an opponent''s card: Your opponent skips their next Battle Phase. (You must have an "Artifact" monster in your Main Deck to activate this card.)'),
  ('Black Luster Soldier - Legendary Swordsman', 70551291, 'Ritual Effect Monster', 'EARTH', null, 'Warrior', 8, 3000, 2500, null, null, '2023-03-09', '2022-02-19', 'Black Luster Soldier',
   E'You can Ritual Summon this card with "Chaos Form" or "Super Soldier Ritual". Must be Ritual Summoned. During your Draw Phase, before you draw: You can reveal this card in your hand; give up your normal draw this turn, and if you do, add 1 Ritual Spell from your Deck to your hand. Your opponent cannot activate cards or effects during your Battle Phase. When this attacking card, that was Ritual Summoned using a Normal Monster, destroys an opponent''s monster by battle: You can shuffle all cards your opponent controls into the Deck.'),
  ('Black Sonic', 72930878, 'Trap Card', null, 'Normal', null, null, null, null, null, null, '2014-04-25', '2014-05-17', 'Blackwing',
   E'When an opponent''s monster declares an attack on a "Blackwing" monster you control: Banish all face-up Attack Position monsters your opponent controls. If you control exactly 3 "Blackwing" monsters (and no other monsters), you can activate this card from your hand.'),
  ('Branded Sword', 81767888, 'Trap Card', null, 'Normal', null, null, null, null, null, null, '2022-04-14', '2021-12-04', 'Branded',
   E'Banish any number of "Branded" Spells/Traps from your GY; Special Summon that many "Iceblade Tokens" (Dragon/DARK/Level 8/ATK 2500/DEF 2000). You can banish this card from your GY, then target 1 of your banished monsters that is "Fallen of Albaz" or mentions it; add that monster to your hand. You can only use 1 "Branded Sword" effect per turn, and only once that turn.'),
  ('Chaos Grepher', 18859369, 'Effect Monster', 'LIGHT', null, 'Warrior', 4, 1700, 1600, null, null, '2022-05-05', '2020-09-19', 'Chaos',
   E'While face-up on the field, this card is also DARK-Attribute. You can discard 1 LIGHT or DARK monster; send 1 LIGHT or DARK monster with a different Attribute from your Deck to the GY, but for the rest of this turn, you cannot Special Summon monsters with the same name the sent monster had in the GY. You can only use this effect of "Chaos Grepher" once per turn.'),
  ('Chaos Nephthys', 24226942, 'Effect Monster', 'DARK', null, 'Winged Beast', 8, 2400, 1600, null, null, '2022-02-10', '2021-10-16', 'Chaos',
   E'Cannot be Normal Summoned/Set. Must be Special Summoned by its own effect. If a card(s) on the field is destroyed by a card effect: You can banish 1 LIGHT and 1 DARK monster from your GY, except "Chaos Nephthys"; Special Summon this card from the GY (if it was there when the card was destroyed) or hand (even if not). You can only use this effect of "Chaos Nephthys" once per turn. If this card is Special Summoned: You can target 1 card your opponent controls and 2 cards in their GY; banish them.'),
  ('Chaos Ruler, the Chaotic Magical Dragon', 3040496, 'Synchro Monster', 'DARK', null, 'Dragon', 8, 3000, 2500, null, null, '2020-08-06', '2020-04-18', 'Chaos',
   E'1 Tuner + 1+ non-Tuner monsters\r\nIf this card is Synchro Summoned: You can excavate the top 5 cards of your Deck, and if you do, you can add 1 excavated LIGHT or DARK monster to your hand, also send the remaining cards to the GY. You can banish 1 LIGHT and 1 DARK monster from your hand and/or GY, except this card; Special Summon this card from your GY, but banish it when it leaves the field. You can only use each effect of "Chaos Ruler, the Chaotic Magical Dragon" once per turn.'),
  ('Conductor of Nephthys', 8454126, 'Ritual Effect Monster', 'WIND', null, 'Spellcaster', 2, 2000, 0, null, null, '2020-11-05', '2020-08-08', 'Nephthys',
   E'You can Ritual Summon this card with "Rebirth of Nephthys". If this card is Ritual Summoned: You can Special Summon 1 "Nephthys" Ritual Monster from your hand or Deck, except "Conductor of Nephthys" (this is treated as a Ritual Summon). If this card is Tributed or destroyed by a "Nephthys" card effect: You can activate this effect; during the next Standby Phase, destroy up to 3 "Nephthys" cards, except Ritual Monsters, 1 each from your hand, Deck, and field. You can only use each effect of "Conductor of Nephthys" once per turn.'),
  ('Confiras de Nouvelles', 53618197, 'Ritual Effect Monster', 'DARK', null, 'Warrior', 2, 800, 1850, null, null, '2023-06-01', '2023-03-18', 'Nouvelles',
   E'You can Ritual Summon this card with a "Recipe" card. If this card is Special Summoned: You can target 1 Spell/Trap on the field; destroy it. When a card or effect is activated that targets this card on the field, or when this card is targeted for an attack (Quick Effect): You can Tribute this card and 1 Attack Position monster on either field, and if you do, Special Summon 1 Level 3 or 4 "Nouvelles" Ritual Monster from your hand or Deck. You can only use each effect of "Confiras de Nouvelles" once per turn.'),
  ('Contract with the Void', 19828680, 'Spell Card', null, 'Normal', null, null, null, null, null, null, '2022-05-05', '2020-12-28', 'Void',
   E'If you have 3 or more other cards in your hand: Discard your entire hand, then you can Special Summon 1 "Infernity" monster or 1 Level 8 DARK Dragon Synchro Monster from your GY.'),
  ('Crystal Shark', 98881700, 'Effect Monster', 'WATER', null, 'Fish', 5, 1100, 800, null, null, '2022-06-16', '2021-11-20', 'Shark',
   E'If this card is used for the Xyz Summon of a "Number" monster, it can be treated as a Level 3 or 4 monster. If this card is in your hand or GY: You can target 1 WATER monster on the field; Special Summon this card (but banish this card when it leaves the field), and if you do, halve that monster''s ATK, also, you cannot Special Summon monsters from the Extra Deck for the rest of this turn, except Xyz Monsters. You can only use this effect of "Crystal Shark" once per turn.'),
  ('Cyberdark Chimera', 5370235, 'Effect Monster', 'DARK', null, 'Machine', 4, 800, 2100, null, null, '2021-10-14', '2021-05-15', 'Cyberdark',
   E'You can discard 1 Spell/Trap; add 1 "Power Bond" from your Deck to your hand, you can only use Dragon or Machine "Cyber" monsters as Fusion Material this turn, also once when you Fusion Summon this turn, you can also banish monster(s) from your GY as material. If this card is sent to the GY: You can send 1 "Cyberdark" monster from your Deck to the GY, with a different name from the cards in your GY. You can only use each effect of "Cyberdark Chimera" once per turn.'),
  ('Cybernetic Horizon', 63031396, 'Spell Card', null, 'Normal', null, null, null, null, null, null, '2021-10-14', '2021-05-15', 'Cyberdark',
   E'(This card is always treated as a "Cyberdark" card.)\r\nSend 2 Dragon and/or Machine "Cyber" monsters with different Attributes to the GY, 1 each from your hand and Deck; add 1 Dragon or Machine "Cyber" monster from your Deck to your hand, and if you do, send 1 Machine "Cyber" Fusion Monster from your Extra Deck to the GY. You can only activate 1 "Cybernetic Horizon" per turn. You cannot Special Summon monsters from the Extra Deck the turn you activate this card, except Machine monsters.'),
  ('Darklord Enchantment', 87990236, 'Trap Card', null, 'Normal', null, null, null, null, null, null, '2016-11-17', '2016-08-06', 'Darklord',
   E'Send 1 "Darklord" monster from your hand or face-up field to the GY; take control of 1 face-up monster your opponent controls until the End Phase. You can only activate 1 "Darklord Enchantment" per turn.'),
  ('Dragocytos Corrupted Nethersoul Dragon', 21435914, 'Synchro Monster', 'DARK', null, 'Dragon', 10, 4000, 2000, null, null, '2015-03-19', '2015-03-21', null,
   E'1 DARK Tuner + 1 non-Tuner Dragon-Type monster\r\nCannot be destroyed by battle. When this card destroys an opponent''s monster by battle and sends it to the Graveyard: You can activate this effect; this card can make a second attack on an opponent''s monster in a row. During your Standby Phase: You can target 1 face-up monster your opponent controls; its ATK becomes half its current ATK, and if it does, inflict damage to your opponent equal to that lost ATK.'),
  ('Gimmick Puppet Shadow Feeler', 34620088, 'Effect Monster', 'DARK', null, 'Machine', 8, 1000, 1000, null, null, '2014-03-28', '2014-03-21', 'Gimmick Puppet',
   E'Cannot be destroyed by battle. When you take battle damage from an opponent''s direct attack while this card is in your Graveyard: You can Special Summon this card from your Graveyard in face-up Attack Position, and if you do, take 1000 damage. You can only use this effect of "Gimmick Puppet Shadow Feeler" once per turn. If this card is an Xyz Material and would be sent to the Graveyard, banish it instead.'),
  ('Hierophant of Prophecy', 92918648, 'XYZ Monster', 'DARK', null, 'Spellcaster', 7, 2800, 2600, null, null, '2012-08-18', '2012-04-14', 'Spellbook',
   E'2 Level 7 Spellcaster-Type monsters\r\n Once per turn: You can detach 1 Xyz Material from this card; destroy Spell/Trap Card(s) your opponent controls, up to the number of "Spellbook" Spell Cards in your Graveyard.'),
  ('Magicalized Duston Mop', 24845628, 'Spell Card', null, 'Equip', null, null, null, null, null, null, '2013-11-08', '2013-07-20', 'Duston',
   E'You can only control 1 "Magicalized Duston Mop". The equipped monster cannot be Tributed, or be used as a Fusion, Synchro, or Xyz Material for a Summon. When this card you control is destroyed by an opponent''s card effect and sent to your Graveyard: You can add 1 "Duston" monster from your Deck to your hand.'),
  ('Master Peace, the True Dracoslayer', 34079868, 'Effect Monster', 'LIGHT', null, 'Dragon', 8, 2950, 2950, null, null, '2016-08-04', '2016-04-09', 'Dracoslayer',
   E'Cannot be Normal Summoned/Set. Must be Special Summoned (from your hand) by Tributing 1 "Dracoslayer" monster and 1 "Dracoverlord" monster, and cannot be Special Summoned by other ways. Once per turn, during either player''s turn, when a card or effect is activated: You can negate the activation, and if you do, destroy that card. If this card in its owner''s control is destroyed by an opponent''s card (by battle or card effect): You can Special Summon 1 "Dracoslayer" monster and 1 "Dracoverlord" monster from your Deck.'),
  ('Metamorformation', 46500985, 'Spell Card', null, 'Field', null, null, null, null, null, null, '2016-08-04', '2016-04-09', 'Metalfoes',
   E'All "Metalfoes" monsters you control gain 300 ATK and DEF. While a "Metalfoes" card is in your Pendulum Zone, "Metalfoes" monsters you control, except Effect Monsters, are unaffected by your opponent''s card effects.'),
  ('Number 24: Dragulas the Vampiric Dragon', 93713837, 'XYZ Monster', 'DARK', null, 'Wyrm', 6, 2400, 2800, null, null, '2016-08-18', '2016-05-14', null,
   E'2 Level 6 monsters\r\nOnce per turn, during either player''s turn: You can detach 1 Xyz Material from this card, then target 1 face-up monster on the field that was Special Summoned from the Extra Deck; change it to face-down Defense Position. If this face-up card in its owner''s control is sent to your Graveyard or banished by your opponent''s card effect: You can Special Summon this card in face-down Defense Position. If this card is flipped face-up: Send 1 card on the field to the Graveyard.'),
  ('Number 5: Doom Chimera Dragon', 90126061, 'XYZ Monster', 'DARK', null, 'Dragon', 5, 0, 0, null, null, '2019-05-02', '2018-03-10', null,
   E'2+ Level 5 monsters\r\nGains 1000 ATK for each material attached to it. This card with material can attack all monsters your opponent controls once each. At the end of the Battle Phase, if this card battled: You can activate one of the following effects.\r\n● Target 1 monster in your GY; attach it to this card as material.\r\n● Target 1 card in your opponent''s GY; place it on top of their Deck.'),
  ('Number C43: High Manipulator of Chaos', 32446630, 'XYZ Monster', 'DARK', null, 'Fiend', 3, 0, 0, null, null, '2014-05-16', '2014-02-15', 'Chaos',
   E'4 Level 3 DARK monsters\r\n All Tokens you control can make a second attack during each Battle Phase. If this card has "Number 43: Manipulator of Souls" as an Xyz Material, it gains this effect.\r\n● Once per turn: You can detach 1 Xyz Material from this card; Special Summon 1 "Manipulator Token" (Fiend-Type/DARK/Level 1/ATK ?/DEF ?). (When Summoned, its ATK and DEF each become equal to half the opponent''s current LP.)'),
  ('Number C65: King Overfiend', 49195710, 'XYZ Monster', 'DARK', null, 'Fiend', 3, 1600, 0, null, null, '2013-11-08', '2013-07-20', null,
   E'3 Level 3 DARK monsters\r\nOnce per turn: You can detach 1 Xyz Material from this card, then target 1 face-up monster your opponent controls; it loses 1000 ATK and DEF. While this card has "Number 65: Djinn Buster" as an Xyz Material, it gains this effect.\r\n● Effect Monsters your opponent controls cannot activate their effects.'),
  ('Number C69: Heraldry Crest of Horror', 11522979, 'XYZ Monster', 'LIGHT', null, 'Psychic', 5, 4000, 1800, null, null, '2014-01-24', '2013-11-16', 'Heraldry',
   E'4 Level 5 monsters\r\nWhen an opponent''s monster declares an attack: You can destroy all cards your opponent controls. If this card has "Number 69: Heraldry Crest" as an Xyz Material, it gains this effect.\r\n● Once per turn: You can detach 1 Xyz Material from this card, then target 1 face-up Xyz Monster your opponent controls; this card gains ATK equal to that face-up monster''s original ATK, and if it gains ATK this way, this card''s name becomes that monster''s, and it gains that monster''s original effect. These effects last until the End Phase.'),
  ('Number Wall', 847915, 'Trap Card', null, 'Continuous', null, null, null, null, null, null, '2013-07-12', '2013-08-10', null,
   E'Activate only if you control a "Number" monster. "Number" monsters on the field cannot be destroyed by card effects, and cannot be destroyed by battle except with another "Number" monster. When a "Number" monster you control is destroyed, destroy this card.'),
  ('Performapal Dag Daggerman', 17540705, 'Pendulum Effect Monster', 'EARTH', null, 'Warrior', 5, 2000, 600, null, 2, '2017-02-09', '2016-10-08', 'Performapal',
   E'[ Pendulum Effect ] \r\nDuring your Main Phase, if this card was activated this turn: You can target 1 "Performapal" monster in your Graveyard; add it to your hand. You can only use this effect of "Performapal Dag Daggerman" once per turn.\r\n\r\n[ Monster Effect ] \r\nDuring your Main Phase, if this card was Pendulum Summoned this turn: You can send 1 "Performapal" monster from your hand to the Graveyard; draw 1 card. You can only use this effect of "Performapal Dag Daggerman" once per turn.'),
  ('Performapal Gumgumouton', 8384771, 'Pendulum Effect Monster', 'EARTH', null, 'Beast', 5, 900, 2400, null, 1, '2016-08-04', '2016-04-09', 'Performapal',
   E'[ Pendulum Effect ] \r\nOnce per turn, when an attack is declared involving a monster you control and an opponent''s monster: You can activate this effect; that monster you control cannot be destroyed by that battle.\r\n\r\n[ Monster Effect ] \r\nOnce per turn, when an attack is declared involving a monster you control and an opponent''s monster: You can activate this effect; that monster you control cannot be destroyed by that battle.'),
  ('Predaplant Pterapenthes', 26308721, 'Effect Monster', 'DARK', null, 'Plant', 3, 300, 2100, null, null, '2017-02-23', '2016-11-12', 'Predaplant',
   E'When this card inflicts battle damage to your opponent: You can target 1 face-up monster your opponent controls; place 1 Predator Counter on it, and if it is Level 2 or higher, it becomes Level 1 as long as it has a Predator Counter. Once per turn: You can target 1 monster your opponent controls with a Level less than or equal to this card''s; take control of it until the End Phase.'),
  ('Ritual Beast Tamer Zefrawendi', 23166823, 'Pendulum Effect Monster', 'WIND', null, 'Psychic', 3, 1500, 1000, null, 7, '2015-05-14', '2015-02-14', 'Ritual Beast',
   E'[ Pendulum Effect ] \r\nYou cannot Pendulum Summon monsters, except "Ritual Beast" and "Zefra" monsters. This effect cannot be negated.\r\n\r\n[ Monster Effect ] \r\nWhen this card is Normal or Pendulum Summoned: You can add 1 face-up "Zefra" monster from your Extra Deck to your hand, except "Ritual Beast Tamer Zefrawendi". You can only Special Summon "Ritual Beast Tamer Zefrawendi(s)" once per turn.'),
  ('SPYRAL GEAR - Big Red', 30979619, 'Spell Card', null, 'Equip', null, null, null, null, null, null, '2016-08-04', '2017-09-09', 'SPYRAL',
   E'Activate this card by targeting 1 "SPYRAL" monster in your Graveyard; Special Summon it, and if you do, equip this card to it. It cannot be destroyed by battle. You can only activate 1 "SPYRAL GEAR - Big Red" per turn.'),
  ('SPYRAL GEAR - Drone', 4474060, 'Effect Monster', 'WIND', null, 'Machine', 1, 100, 100, null, null, '2016-08-04', '2017-09-09', 'SPYRAL',
   E'If this card is Normal or Special Summoned: You can look at the top 3 cards of your opponent''s Deck, and if you do, place them on top of their Deck in any order. (Quick Effect): You can Tribute this card, then target 1 "SPYRAL" monster you control; it gains 500 ATK for each card your opponent controls. You can banish this card and 1 "SPYRAL" card from your GY, then target 1 "SPYRAL Super Agent" in your GY; add it to your hand.'),
  ('SPYRAL MISSION - Assault', 27642961, 'Spell Card', null, 'Continuous', null, null, null, null, null, null, '2016-11-03', '2017-09-09', 'SPYRAL',
   E'Destroy this card during your 3rd End Phase after activation. Once per turn, if a "SPYRAL" monster you control destroys a monster by battle, or if you destroy a card(s) on the field with a "SPYRAL" monster''s effect you control: You can draw 1 card. You can banish this card from your Graveyard; Special Summon 1 "SPYRAL" monster from your hand.'),
  ('SPYRAL Resort', 54631665, 'Spell Card', null, 'Field', null, null, null, null, null, null, '2016-11-03', '2017-09-09', 'SPYRAL',
   E'Your opponent cannot target other "SPYRAL" cards you control with card effects. Once per turn: You can add 1 "SPYRAL" monster from your Deck to your hand. Once per turn, during your End Phase, shuffle 1 monster from your Graveyard into the Deck or destroy this card.'),
  ('Satellarknight Zefrathuban', 96223501, 'Pendulum Effect Monster', 'LIGHT', null, 'Warrior', 4, 0, 2100, null, 1, '2015-05-14', '2015-02-14', 'Tellarknight',
   E'[ Pendulum Effect ] \r\nYou cannot Pendulum Summon monsters, except "tellarknight" and "Zefra" monsters. This effect cannot be negated.\r\n\r\n[ Monster Effect ] \r\nIf this card is Normal, Flip, or Pendulum Summoned: You can target 1 other "tellarknight" or "Zefra" card in your Monster Zone or Pendulum Zone, and 1 face-up card your opponent controls; destroy them. You can only use this effect of "Satellarknight Zefrathuban" once per turn.'),
  ('Scrap Mind Reader', 67038874, 'Tuner Monster', 'EARTH', null, 'Machine', 1, 0, 0, null, null, '2010-11-06', '2011-09-17', 'Scrap',
   E'Once per turn, while this card is in your Graveyard during your Main Phase 2, you can select 1 face-up "Scrap" monster you control, except "Scrap Mind Reader". Destroy that monster and Special Summon this card from the Graveyard. If you do, remove this card from play when it is removed from the field. If this card is used as a Synchro Material Monster, all other Synchro Material Monsters must be "Scrap" monsters.'),
  -- Not in the database
  ('Aroma Strategy', 24672129, 'Trap Card', null, 'Continuous', null, null, null, null, null, null, null, '2026-09-26', 'Aroma',
   E'Once per turn: You can declare 1 card name; reveal the top card of your Deck, and if it is the declared card, you can apply this effect based on its card type. If it is not, destroy this card.\r\n● Monster: Special Summon it.\r\n● Spell/Trap: Set it.\r\nIf this card is destroyed by card effect: You can Special Summon 1 "Harpie" monster from your Deck or GY.'),
  ('Cosmic Quasar Dragon', 37442336, 'Synchro Monster', 'LIGHT', null, 'Dragon', 12, 4000, 4000, null, null, '2023-07-27', '2023-04-22', 'Cosmic Synchro Monster',
   E'1 Tuner Synchro Monster + 2+ non-Tuner Synchro Monsters\r\nMust first be Synchro Summoned with the above materials. Once per turn: You can target face-up cards on the field, up to the number of monsters used as Synchro Material for this card +1; negate their effects. This effect''s activation and effect cannot be negated. (Quick Effect): You can banish this Synchro Summoned card; Special Summon 1 Dragon Synchro Monster from your Extra Deck that requires 2+ non-Tuner Synchro Monsters as material. (This is treated as a Synchro Summon.)'),
  ('Court of Cards', 28340377, 'Trap Card', null, 'Continuous', null, null, null, null, null, null, '2021-07-08', '2021-09-25', 'Knight',
   E'If you control no monsters, or only control "Queen''s Knight", "King''s Knight", and/or "Jack''s Knight": You can Special Summon 1 "Queen''s Knight", "King''s Knight", or "Jack''s Knight" from your hand or GY. You can banish up to 1 each "Queen''s Knight", "King''s Knight", and/or "Jack''s Knight" from your hand and/or GY; draw the same number of cards you banished. You can only use 1 "Court of Cards" effect per turn, and only once that turn.'),
  ('Curse of Dragon, the Magical Knight Dragon', 72064891, 'Fusion Monster', 'DARK', null, 'Dragon', 5, 2000, 1500, null, null, '2022-05-19', '2021-03-19', 'Curse of Dragon',
   E'1 Warrior monster + 1 Level 5 or higher Dragon monster\r\nIf you Fusion Summon a Level 7 Dragon Fusion Monster, you can also banish monsters from your GY as material. If this card is Fusion Summoned: You can target 1 Spell/Trap in your GY that mentions "Gaia the Dragon Champion"; add it to your hand. You can only use this effect of "Curse of Dragon, the Magical Knight Dragon" once per turn.'),
  ('Dark Infant @Ignister', 74567889, 'Link Monster', 'DARK', null, 'Cyberse', null, 500, null, 1, null, '2021-06-03', '2021-01-16', '@Ignister',
   E'1 non-Link "@Ignister" monster\r\nIf this card is Link Summoned: You can add 1 "Ignister A.I.Land" from your Deck to your hand. When a Cyberse monster with 2300 original ATK activates its effect (Quick Effect): You can move this card to your Main Monster Zone this card points to, then, you can change it to any Attribute until the end of this turn. You can only use each effect of "Dark Infant @Ignister" once per turn.'),
  ('Divine Dragon Lord Felgrand', 60681103, 'Effect Monster', 'LIGHT', null, 'Dragon', 8, 2800, 2800, null, null, '2016-07-07', '2016-02-06', null,
   E'If this card is Special Summoned from the Graveyard: You can target 1 monster your opponent controls or in their Graveyard; banish it, and if you do, this card gains ATK and DEF equal to the banished monster''s original Level/Rank x 100. If this card destroys an opponent''s monster by battle: You can target 1 Level 7 or 8 Dragon-Type monster in the Graveyard, except "Divine Dragon Lord Felgrand"; Special Summon it to your field.'),
  ('Downerd Magician', 72167543, 'XYZ Monster', 'DARK', null, 'Spellcaster', 4, 2100, 200, null, null, '2014-01-24', '2013-11-16', null,
   E'2 Level 4 Spellcaster-Type monsters\r\nDuring your Main Phase 2, you can also Xyz Summon this card by using a Rank 3 or lower Xyz Monster you control as the Xyz Material. (Xyz Materials attached to that monster also become Xyz Materials on this card.) This card gains 200 ATK for each Xyz Material attached to it. If this card attacks a Defense Position monster, inflict piercing battle damage to your opponent. If this card attacked or was attacked, after damage calculation: Detach 1 Xyz Material from this card.'),
  ('Mischief of the Yokai', 29795530, 'Trap Card', null, 'Normal', null, null, null, null, null, null, '2010-11-06', '2011-09-17', null,
   E'Each face-up monster on the field loses 2 Levels, until the End Phase. You can remove from play this card from your Graveyard to select 1 face-up monster, and reduce its Level by 1, until the End Phase. This effect cannot be activated the turn this card is sent to the Graveyard.'),
  ('Number 49: Fortune Tune', 16259549, 'XYZ Monster', 'LIGHT', null, 'Winged Beast', 3, 400, 900, null, null, '2013-07-12', '2013-08-10', null,
   E'2 Level 3 monsters\r\nDuring each of your Standby Phases: Gain 500 Life Points. This card cannot be targeted by card effects. If this face-up card would be destroyed, you can detach 1 Xyz Material from this card instead. When this card is sent from the field to the Graveyard: Target 2 Level 3 monsters in your Graveyard; shuffle them both into the Deck, and if you do, return this card from your Graveyard to the Extra Deck. You can only use this effect of "Number 49: Fortune Tune" once per turn.'),
  ('Number 57: Tri-Head Dust Dragon', 53244294, 'XYZ Monster', 'FIRE', null, 'Dragon', 4, 100, 2600, null, null, '2013-07-12', '2013-08-10', null,
   E'3 Level 4 monsters\r\nWhen this card is Special Summoned: You can target 1 monster your opponent controls; this card gains ATK equal to that monster''s current ATK. If your opponent controls more cards than you do: You can detach 1 Xyz Material from this card, then choose 1 unused Main Monster Zone or Spell & Trap Zone; while this card is face-up on the field, that zone cannot be used.'),
  ('Planckton', 10282757, 'Trap Card', null, 'Normal', null, null, null, null, null, null, '2015-04-16', '2014-09-13', null,
   E'Apply these effects until the end of this turn.\r\n● Rank 3 or lower Xyz Monsters gain 500 ATK and DEF.\r\n● Rank 4 or higher Xyz Monsters cannot attack.'),
  ('Princess Cologne', 75574498, 'XYZ Monster', 'LIGHT', null, 'Fairy', 4, 500, 2200, null, null, '2013-07-12', '2013-08-10', null,
   E'2 Level 4 monsters\r\nWhen this card is Xyz Summoned: You can target 1 "Box of Friends" in your Graveyard; Special Summon that target. If you control another monster, your opponent cannot target this card with cards, effects, or for attacks. If a face-up Normal Monster(s) you control is destroyed by battle or by card effect and sent to the Graveyard: You can detach 1 Xyz Material from this card; Special Summon 1 Normal Monster from your Deck or Graveyard in face-up Defense Position.');

update cards c
set passcode = r.passcode, cardtype = r.cardtype, attribute = r.attribute, property = r.property, types = r.types,
    level = r.level, atk = r.atk, def = r.def, link = r.link, pendulumscale = r.pendulumscale,
    description = r.description, format = case when r.tcgreleasedate is null then 'OCG' else 'TCG' end,
    tcgreleasedate = r.tcgreleasedate, ocgreleasedate = r.ocgreleasedate,
    modifiedon = now()
from real_cards r
where c.cardname = r.cardname
  and c.passcode is null
  and c.format = 'Anime Only'
  and not exists (select 1 from cards other where other.passcode = r.passcode);

insert into cards (cardname, passcode, cardtype, attribute, property, types, level, atk, def, link, pendulumscale,
                   description, format, tcgreleasedate, ocgreleasedate)
select cardname, passcode, cardtype, attribute, property, types, level, atk, def, link, pendulumscale,
       description, case when tcgreleasedate is null then 'OCG' else 'TCG' end, tcgreleasedate, ocgreleasedate
from real_cards r
where not exists (select 1 from cards c where c.passcode = r.passcode or c.cardname = r.cardname);

insert into archetypecards (archetypeid, cardid)
select a.archetypeid, c.cardid
from real_cards r
join cards c on c.passcode = r.passcode
join archetypes a on a.archetypename = r.archetypename
where not exists (select 1 from archetypecards x where x.archetypeid = a.archetypeid and x.cardid = c.cardid);

commit;

select c.cardname, c.passcode, c.format, c.cardtype, c.tcgreleasedate
from cards c
join real_cards r on r.passcode = c.passcode
order by c.cardname;
