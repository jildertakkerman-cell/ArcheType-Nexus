/* ==========================================================================
   ReplayReport — turns a duel's move log into the facts the Match report shows
   (pages/Replay-Analyzer.html, drawn by assets/js/replay-analyzer.js).

   Everything is counted from the move log, so the report, the chart and the
   board can't disagree. The one exception is cards in hand and on the field:
   older logs lose a card now and then, and then the raw duel messages
   (`replaySteps`) are counted instead. The back end's own
   `resourceAnalysis.snapshots` aren't used: they count too many cards in hand.

   `log` is a move log in the board's terms: rbBoardLog() for an analysis,
   ReplayV2.toMoveLog() for a v2 replay combo.

   Nothing here touches the DOM, and Node can require() it.
   ========================================================================== */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.ReplayReport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const NORMAL_SUMMONS = new Set(['normal-summon', 'tribute-summon']);
    const EXTRA_SUMMONS = new Set(['synchro-summon', 'xyz-summon', 'fusion-summon', 'contact-fusion', 'link-summon']);
    const SPECIAL_SUMMONS = new Set(['special-summon', 'ritual-summon', 'pendulum-summon', ...EXTRA_SUMMONS]);
    const NEGATIONS = new Set(['effect-negate', 'effect-disabled']);

    const ON_MONSTER_ZONE = /^(monster-zone-|extra-monster-zone-)/;
    const ON_FIELD = /^(monster-zone-|extra-monster-zone-|spell-zone-|field-spell$)/;

    // ── Words ──────────────────────────────────────────────────────────────

    const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
    const word = n => NUMBERS[n] || String(n);
    const lower = s => s.charAt(0).toLowerCase() + s.slice(1);
    const points = n => Number(n).toLocaleString('en-US');
    const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);
    const listing = items => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
    const unique = items => [...new Set(items)];
    // Up to three card names, or how many there are when naming them all wouldn't read
    // well: "Hajun, the Winged Mayakashi, Yuki-Musume, the Ice Mayakashi and …"
    const naming = (names, one = 'monster') => (names.length > 3 || (names.length > 2 && names.some(n => n.includes(',')))
        ? `${lower(word(names.length))} ${one}s` : listing(names.map(n => (n === 'Token' ? 'a Token' : n))));
    const possessive = name => (/s$/i.test(name) ? `${name}’` : `${name}’s`);

    // ── Counts per move ────────────────────────────────────────────────────

    // Cards in hand and on the field after every move, off the log itself
    function countFromLog(log) {
        const cards = new Map();   // id → { player, zone }
        return log.map(step => {
            if (step.type !== 'attack') {
                (step.actions || []).forEach(a => { if (!a.still) cards.set(a.id, { player: a.player, zone: a.to || '' }); });
            }
            const hand = [0, 0], field = [0, 0];
            cards.forEach(({ player, zone }) => {
                if (zone === 'hand') hand[player]++;
                else if (ON_FIELD.test(zone)) field[player]++;
            });
            return { hand, field };
        });
    }

    // The same off the raw messages. They aren't the log's entries, so each message is
    // lined up with the entry it belongs to: by turn, by phase, then by card.
    function countFromMessages(messages, log) {
        const HAND = 2, MONSTERS = 4, SPELLS = 8, MATERIAL = 0x80;
        const PHASE_IDS = {
            PHASE_DRAW: 'draw', PHASE_STANDBY: 'standby', PHASE_MAIN1: 'main1',
            PHASE_BATTLE_START: 'battle', PHASE_MAIN2: 'main2', PHASE_END: 'end',
        };
        const onField = location => !(location & MATERIAL) && !!(location & (MONSTERS | SPELLS));
        const hand = [0, 0], field = [0, 0];
        const at = new Map();      // log entry → counts once it's done
        const turnEnds = [];
        let turn = 0, entry = 0;
        const lineUp = (fits, from, reach = log.length) => {
            for (let i = from; i < Math.min(log.length, from + reach); i++) {
                if (fits(log[i])) { entry = i; return; }
            }
        };
        const note = () => at.set(entry, { hand: [...hand], field: [...field] });

        messages.forEach(({ type, details: d = {} }) => {
            if (type === 'MSG_NEW_TURN') {
                turnEnds.push({ hand: [...hand], field: [...field] });
                turn++;
                lineUp(s => s.type === 'turn-change' && s.turn === turn, 0);
            } else if (type === 'MSG_NEW_PHASE') {
                const phase = PHASE_IDS[d.phaseName];
                lineUp(s => s.type === 'phase-change' && s.turn === turn && s.phase === phase, 0);
            } else if (type === 'MSG_DRAW') {
                hand[d.player] += d.count;
                lineUp(s => s.type === 'draw', entry + (turn ? 1 : 0), 12);
            } else if (type === 'MSG_MOVE') {
                if (d.oldLocation === HAND) hand[d.oldController]--;
                if (d.newLocation === HAND) hand[d.newController]++;
                if (onField(d.oldLocation)) field[d.oldController]--;
                if (onField(d.newLocation)) field[d.newController]++;
                lineUp(s => (s.actions || []).some(a => a.code === d.code), entry, 14);
            } else {
                return;
            }
            note();
        });
        turnEnds.push({ hand: [...hand], field: [...field] });

        let last = { hand: [0, 0], field: [0, 0] };
        const counts = log.map((_, i) => (last = at.get(i) || last));
        const broken = counts.some(c => [...c.hand, ...c.field].some(n => !(n >= 0)));
        return { counts, turnEnds, broken };
    }

    function countCards(log, messages, turns) {
        const fromLog = countFromLog(log);
        if (!messages || !messages.length) return fromLog;
        const raw = countFromMessages(messages, log);
        if (raw.broken || raw.turnEnds.length !== turns.length + 1) return fromLog;
        const total = c => [c.hand[0] + c.field[0], c.hand[1] + c.field[1]].join();
        const agrees = turns.every((t, i) => total(fromLog[t.end]) === total(raw.turnEnds[i + 1]));
        return agrees ? fromLog : raw.counts;
    }

    // The amount in an lp-* entry's label. It's the last number; a player's name can hold others.
    function lpAmount(step) {
        const m = /(\d+)\D*$/.exec(step.label || '');
        return m ? parseInt(m[1], 10) : null;
    }

    // Life points after every move, or null for a log that doesn't track them (v2 replay combos)
    function countLifePoints(log, start, tracked) {
        if (!tracked && !log.some(s => String(s.type || '').startsWith('lp-'))) return null;
        const lp = [...start];
        return log.map(step => {
            const amount = String(step.type || '').startsWith('lp-') ? lpAmount(step) : null;
            if (amount !== null && (step.player === 0 || step.player === 1)) {
                if (step.type === 'lp-recover') lp[step.player] += amount;
                else if (step.type === 'lp-update') lp[step.player] = amount;
                else lp[step.player] = Math.max(0, lp[step.player] - amount);
            }
            return [...lp];
        });
    }

    // ── What happened ──────────────────────────────────────────────────────

    const cardOf = a => ({ id: a.id, code: a.code, name: a.name || 'a card' });

    // Every effect that was used, with what stopped it if anything did
    function findEffects(log) {
        const effects = [];
        let chain = [], chains = 0;
        const close = () => {
            chains++;
            chain.forEach(e => {
                if (!e.stopped) return;
                // The answer is the next link up that went through and is the other player's.
                // Without one, it was a card on the field that negates by itself.
                e.stoppedBy = chain.find(by => by.link > e.link && by.player !== e.player && !by.stopped) || null;
            });
            chain = [];
        };
        log.forEach((step, i) => {
            if (step.type === 'effect-activate') {
                const a = (step.actions || [])[0];
                const link = step.chainLink || 1;
                if (!chain.length || link <= chain[chain.length - 1].link) close();
                const effect = {
                    step: i, link, chain: chains, turn: step.turn, player: step.player ?? a?.player ?? 0,
                    card: a ? cardOf(a) : { code: 0, name: 'a card' }, stopped: !!(step.negated || step.disabled), stoppedAt: i,
                };
                chain.push(effect);
                effects.push(effect);
            } else if (NEGATIONS.has(step.type)) {
                const hit = chain.find(e => e.link === step.chainLink);
                if (hit) { hit.stopped = true; hit.stoppedAt = i; }
            }
        });
        close();
        return effects;
    }

    function findSummons(log) {
        const out = [];
        log.forEach((step, i) => {
            const special = SPECIAL_SUMMONS.has(step.type);
            if (!special && !NORMAL_SUMMONS.has(step.type)) return;
            (step.actions || []).filter(a => ON_MONSTER_ZONE.test(a.to || '')).forEach(a => {
                out.push({ step: i, turn: step.turn, phase: step.phase, player: step.player ?? a.player, special, extra: EXTRA_SUMMONS.has(step.type), token: !!a.isToken, card: cardOf(a) });
            });
        });
        return out;
    }

    // Attacks, each with the battle damage that came straight out of it
    function findAttacks(log) {
        const out = [];
        log.forEach((step, i) => {
            if (step.type !== 'attack') return;
            const [by, target] = step.actions || [];
            const attack = { step: i, turn: step.turn, player: step.player ?? by?.player ?? 0, card: by ? cardOf(by) : { code: 0, name: 'A monster' }, target: target ? cardOf(target) : null, damage: 0, dealtTo: null };
            for (let k = i + 1; k < log.length; k++) {
                const { type } = log[k];
                if (type === 'lp-damage') {
                    attack.damage = lpAmount(log[k]) || 0;
                    attack.dealtTo = log[k].player;
                    attack.damageStep = k;
                    break;
                }
                if (type === 'attack' || type === 'effect-activate' || type === 'phase-change' || type === 'turn-change') break;
            }
            out.push(attack);
        });
        return out;
    }

    // Face-up or face-down monsters a player has at the end of a move, in the order they arrived
    function monstersAt(log, end, player) {
        const cards = new Map();
        for (let i = 0; i <= end; i++) {
            if (log[i].type === 'attack') continue;
            (log[i].actions || []).forEach(a => {
                if (a.still) return;
                cards.delete(a.id);
                if (a.player === player && ON_MONSTER_ZONE.test(a.to || '')) cards.set(a.id, cardOf(a));
            });
        }
        return [...cards.values()];
    }

    const WIN_TYPES = { 0: 'surrender', 1: 'points', 2: 'deck-out', 3: 'time', 4: 'connection' };

    function findWinner(data, log, turns, attacks, lp) {
        const message = (data.replaySteps || []).find(s => s.type === 'MSG_WIN')?.details;
        const over = log.find(s => s.type === 'game-over');
        const player = [message?.player, over?.player, data.tempoAnalysis?.winner?.player].find(p => p === 0 || p === 1);
        if (player === undefined) return null;
        let how = message ? (WIN_TYPES[message.type] || 'card') : 'points';
        const lastAttack = attacks[attacks.length - 1];
        const loser = 1 - player;
        if (how === 'points') {
            const zero = lp ? lp.findIndex(([a, b]) => (loser ? b : a) <= 0) : -1;
            how = zero < 0 ? 'unknown' : lastAttack && lastAttack.damageStep === zero && lastAttack.player === player ? 'attack' : 'damage';
        }
        return { player, how, turn: turns.length ? turns[turns.length - 1].n : data.tempoAnalysis?.winner?.turnsToWin || 0, attack: how === 'attack' ? lastAttack : null };
    }

    // ── A turn in words ────────────────────────────────────────────────────

    function describeTurn(turn, facts) {
        const { names, winner, isLast } = facts;
        const me = names[turn.player], opponent = names[1 - turn.player];
        const { stops, summons, attacks, sets, effects, recovered, burned } = turn;
        const own = summons.filter(s => s.player === turn.player);
        const special = own.filter(s => s.special);
        const normal = own.filter(s => !s.special);
        const hits = attacks.filter(a => a.player === turn.player && a.dealtTo === 1 - turn.player && a.damage > 0);
        const damage = hits.reduce((sum, a) => sum + a.damage, 0);
        const arrived = new Set(own.map(s => s.card.id));
        const board = turn.monsters.filter(c => arrived.has(c.id) && !/token/i.test(c.name));
        const boss = [...special].reverse().find(s => s.extra && board.some(c => c.id === s.card.id))
            || [...special].reverse().find(s => board.some(c => c.id === s.card.id));

        let title, key = turn.start;
        const told = new Set();
        if (isLast && winner) {
            const winnerName = names[winner.player], loserName = names[1 - winner.player];
            title = {
                attack: winner.attack && `${winner.attack.card.name} attacks for the win`,
                damage: `${winnerName} wins with effect damage`,
                surrender: `${loserName} surrenders`,
                'deck-out': `${loserName} can’t draw a card`,
                time: `${loserName} runs out of time`,
                connection: `${loserName} leaves the duel`,
                card: `${winnerName} wins by a card effect`,
                unknown: `${winnerName} wins`,
            }[winner.how];
            key = winner.attack ? winner.attack.step : turn.end;
            if (winner.attack && attacks.length === 1) told.add('battle');
        } else if (stops.length > 2) {
            title = `${word(stops.length)} effects are stopped`;
            key = stops[stops.length - 1].stoppedAt;
        } else if (damage >= 1000 && special.length > 2) {
            title = `${word(special.length)} Special Summons, then ${points(damage)} damage`;
            key = hits[0].step;
            told.add('count');
        } else if (stops.length === 1 && !(boss && special.length > (stops[0].stoppedBy ? 7 : 2))) {
            const [{ card, stoppedBy, stoppedAt }] = stops;
            title = stoppedBy ? `${stoppedBy.card.name} stops ${card.name}` : `${card.name} is negated`;
            key = stoppedAt;
            told.add('stops');
        } else if (stops.length === 2) {
            title = 'Two effects are stopped';
            key = stops[1].stoppedAt;
        } else if (damage) {
            title = hits.length === 1 ? `${hits[0].card.name} attacks for ${points(damage)}` : `${word(hits.length)} attacks deal ${points(damage)} damage`;
            key = hits[hits.length - 1].step;
            if (hits.length === 1 && attacks.length === 1) told.add('battle');
        } else if (boss && special.length > 2) {
            title = `${word(special.length)} Special Summons bring out ${boss.card.name}`;
            key = boss.step;
            told.add('count');
        } else if (boss) {
            title = `${me} brings out ${boss.card.name}`;
            key = boss.step;
            if (board.length === 1) told.add('summons');
        } else if (special.length) {
            const last = special[special.length - 1];
            title = `${me} Special Summons ${last.card.name}`;
            key = last.step;
        } else if (normal.length) {
            title = `${me} Normal Summons ${normal[0].card.name}`;
            key = normal[0].step;
            if (own.length === 1 && turn.monsters.length) told.add('summons');
        } else if (sets.length) {
            title = `${me} sets ${sets.length === 1 ? 'a card' : `${lower(word(sets.length))} cards`}`;
            key = sets[0];
            told.add('sets');
        } else if (effects.some(e => e.player === turn.player)) {
            const effect = effects.find(e => e.player === turn.player);
            title = `${me} uses ${effect.card.name}`;
            key = effect.step;
        } else {
            title = `${me} passes`;
        }

        const text = [];
        if (stops.length && !told.has('stops')) {
            const lines = unique(stops.map(({ card, stoppedBy }) => (stoppedBy ? `${stoppedBy.card.name} stops ${card.name}.` : `${card.name} is negated.`)));
            text.push(...lines.slice(0, 3));
            if (lines.length > 3) text.push(`${word(lines.length - 3)} more ${plural(lines.length - 3, 'effect is', 'effects are')} stopped.`);
        }
        if (!told.has('summons') && own.length) {
            const count = special.length && !told.has('count') && !(boss && special.length === 1)
                ? `${me} Special Summons ${naming(special.map(s => s.card.name))}` : '';
            const kept = isLast && winner ? ''
                : `ends the turn ${turn.monsters.length ? `with ${naming(turn.monsters.map(c => c.name))}` : 'without monsters'}`;
            if (count && kept) text.push(`${count}, and ${kept}.`);
            else if (count) text.push(`${count}.`);
            else if (kept) text.push(`${me} ${kept}.`);
        }
        if (attacks.length && !told.has('battle')) {
            const direct = hits.filter(a => !a.target);
            const others = attacks.filter(a => a.player === turn.player && a.target);
            if (direct.length) {
                const by = unique(direct.map(a => a.card.name));
                const who = naming(by);
                text.push(`${who.charAt(0).toUpperCase()}${who.slice(1)} ${by.length === 1 ? 'attacks' : 'attack'} directly for ${points(direct.reduce((sum, a) => sum + a.damage, 0))} damage.`);
            }
            if (others.length === 1) {
                const [a] = others;
                text.push(`${a.card.name} attacks ${a.target.name}${a.damage && a.dealtTo !== turn.player ? ` for ${points(a.damage)}` : ''}.`);
            } else if (others.length > 1) {
                text.push(`${me} attacks ${possessive(opponent)} monsters ${others.length === 2 ? 'twice' : `${lower(word(others.length))} times`}.`);
            }
        }
        [0, 1].forEach(p => {
            if (recovered[p]) text.push(`${names[p]} gains ${points(recovered[p])} LP.`);
            if (burned[p]) text.push(`${names[p]} takes ${points(burned[p])} effect damage.`);
        });
        if (sets.length && !told.has('sets') && text.length < 3) text.push(`${me} sets ${sets.length === 1 ? 'a card' : `${lower(word(sets.length))} cards`}.`);
        if (!text.length) {
            [turn.player, 1 - turn.player].forEach(p => {
                const used = unique(effects.filter(e => e.player === p).map(e => e.card.name)).filter(n => !title.includes(n));
                if (used.length) text.push(`${names[p]} uses ${naming(used, 'effect')}.`);
            });
        }

        // The cards worth a picture when nothing was stopped: what the turn player brought out,
        // the monsters that are still there first
        const pictures = unique([...board.map(c => c.id), ...[...own].reverse().map(s => s.card.id)])
            .map(id => own.find(s => s.card.id === id))
            .filter(s => s && !s.token)
            .slice(0, 6)
            .sort((a, b) => a.step - b.step)
            .map(s => s.card);

        return { title, text: text.join(' '), key, pictures };
    }

    // ── The report ─────────────────────────────────────────────────────────

    function playerNames(given) {
        const names = [0, 1].map(p => String((given || [])[p] || '').trim() || (p ? 'Opponent' : 'Player 1'));
        return names[0] === names[1] ? names.map((n, p) => `${n} (${p + 1})`) : names;
    }

    // A deck's most common archetypes with how many of its cards are in them.
    // `archetypeOf` is passcode → archetype, from the card database.
    function archetypesIn(deck, archetypeOf) {
        const tally = new Map();
        [...(deck?.main || []), ...(deck?.extra || [])].forEach(code => {
            const archetype = archetypeOf(code);
            if (archetype) tally.set(archetype, (tally.get(archetype) || 0) + 1);
        });
        return [...tally].sort((x, y) => y[1] - x[1]);
    }

    // The one or two archetypes a deck is built around
    function mainArchetypes(deck, archetypeOf) {
        const [first, ...others] = archetypesIn(deck, archetypeOf);
        if (!first || first[1] < 5) return [];
        // "Rose" says nothing next to "Rose Dragon"
        const second = others.find(([name]) => !first[0].includes(name) && !name.includes(first[0]));
        return [first, second].filter(a => a && a[1] >= 5 && a[1] >= first[1] * 0.4).map(([name]) => name);
    }

    // What a deck is: "Destiny HERO and Adventurer"
    const deckTheme = (deck, archetypeOf) => listing(mainArchetypes(deck, archetypeOf));

    // The passcode of the card that stands for a player: the monster that did the most in
    // this duel, or else the one their deck has the most copies of. 0 when there's none.
    function faceCard(report, player, deck, { archetypeOf, isMonster }) {
        const theme = archetypesIn(deck, archetypeOf)[0]?.[0];
        const score = new Map();
        const add = (code, n) => { if (code) score.set(code, (score.get(code) || 0) + n); };
        report.summons.filter(s => s.player === player && !s.token).forEach(s => add(s.card.code, s.extra ? 3 : 1));
        report.attacks.filter(a => a.player === player && score.has(a.card.code)).forEach(a => add(a.card.code, 0.5 + a.damage / 1000));
        const { winner } = report;
        if (winner?.attack && winner.player === player) add(winner.attack.card.code, 6);
        if (!score.size) [...(deck?.main || []), ...(deck?.extra || [])].filter(isMonster).forEach(code => add(code, 1));
        [...score.keys()].forEach(code => { if (theme && archetypeOf(code) === theme) add(code, 3); });
        return [...score].sort((x, y) => y[1] - x[1])[0]?.[0] || 0;
    }

    /**
     * @param {object} input
     * @param {Array}  input.log      the move log in the board's terms
     * @param {object} [input.data]   the back end's analysis; absent for a v2 replay combo
     * @param {string[]} input.names  both players
     * @param {number[]} [input.startLP]
     */
    function build({ log, data = {}, names, startLP = [8000, 8000] }) {
        names = playerNames(names);
        const turns = [];
        log.forEach((step, i) => {
            if (step.type !== 'turn-change') return;
            if (turns.length) turns[turns.length - 1].end = i - 1;
            turns.push({ n: step.turn, player: step.player === 1 ? 1 : 0, start: i, end: log.length - 1 });
        });

        const cards = countCards(log, data.replaySteps, turns);
        const lp = countLifePoints(log, startLP, !!data.resourceAnalysis);   // an analysis logs every change
        const effects = findEffects(log);
        const summons = findSummons(log);
        const attacks = findAttacks(log);
        const winner = findWinner(data, log, turns, attacks, lp);
        const battleSteps = new Set(attacks.map(a => a.damageStep));

        turns.forEach((turn, i) => {
            const within = x => x.step >= turn.start && x.step <= turn.end;
            turn.effects = effects.filter(within);
            turn.stops = turn.effects.filter(e => e.stopped);
            turn.summons = summons.filter(within);
            turn.attacks = attacks.filter(within);
            turn.sets = [];
            turn.recovered = [0, 0];
            turn.burned = [0, 0];
            for (let k = turn.start; k <= turn.end; k++) {
                const { type, player } = log[k];
                if ((type === 'set' || type === 'set-monster') && player === turn.player) turn.sets.push(k);
                if (type === 'lp-recover') turn.recovered[player] += lpAmount(log[k]) || 0;
                if (type === 'lp-damage' && !battleSteps.has(k)) turn.burned[player] += lpAmount(log[k]) || 0;
            }
            turn.monsters = monstersAt(log, turn.end, turn.player);
            turn.cards = [0, 1].map(p => cards[turn.end].hand[p] + cards[turn.end].field[p]);
            turn.lp = lp ? lp[turn.end] : null;
            turn.actions = [0, 1].map(p => turn.effects.filter(e => e.player === p).length + turn.summons.filter(s => s.player === p).length);
            Object.assign(turn, describeTurn(turn, { names, winner, isLast: i === turns.length - 1 }));
        });

        const stats = [0, 1].map(p => {
            const used = effects.filter(e => e.player === p);
            const stopped = used.filter(e => e.stopped).length;
            const mine = summons.filter(s => s.player === p);
            const special = mine.filter(s => s.special).length;
            return {
                effects: used.length,
                stopped,
                through: used.length ? Math.round((used.length - stopped) / used.length * 100) : null,
                special,
                normal: mine.length - special,
                actions: used.length + mine.length,
            };
        });

        // Turns on which Nibiru, the Primal Being could have been used: five or more
        // monsters summoned by the turn player before the Battle Phase
        const nibiru = turns
            .map(t => ({ n: t.n, player: t.player, summons: t.summons.filter(s => s.player === t.player && !['battle', 'main2', 'end'].includes(s.phase)).length }))
            .filter(t => t.summons >= 5);

        const openingHands = [0, 1].map(p => log.slice(0, turns.length ? turns[0].start : 0)
            .flatMap(s => (s.type === 'draw' ? s.actions || [] : []))
            .filter(a => a.player === p && a.to === 'hand')
            .map(a => a.code));

        return { names, log, moves: log.length, turns, cards, lp, startLP, effects, stops: effects.filter(e => e.stopped), summons, attacks, winner, stats, nibiru, openingHands };
    }

    // "Inf wins on turn 5", or what there is to say about a duel without a winner
    function headline({ winner, turns, names, moves }) {
        if (winner) return `${names[winner.player]} wins${winner.turn ? ` on turn ${winner.turn}` : ''}`;
        const n = turns.length;
        return n ? `${word(n)} ${plural(n, 'turn')}, ${moves} moves` : `${moves} moves`;
    }

    return { build, headline, mainArchetypes, deckTheme, faceCard, points, plural, listing, possessive };
});
