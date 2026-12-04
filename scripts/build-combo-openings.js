// scripts/build-combo-openings.js
// The curated combo lines (assets/data/combos/*-combos.json) as openings: the cards each one starts
// with in hand and the other cards it needs. The test deck's hand report (assets/js/decklist.js) reads
// this one small file instead of 60 combo files, and offers the lines whose cards are all in the list.
//
//   node scripts/build-combo-openings.js           write assets/data/combo-openings.json
//   node scripts/build-combo-openings.js --check   only compare; exits 1 when the file is out of date
//
// Run it after adding or editing a combo line (the weekly workflow does too). No network.

'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'assets', 'data');
const COMBO_DIR = path.join(DATA_DIR, 'combos');
const OUT_FILE = path.join(DATA_DIR, 'combo-openings.json');

// Where a line's cards may start for it to be an opening (tokens wait in zone-vanish); a line that
// starts from a board or a filled GY, such as an opponent's-turn line, isn't one
const OPENING_ZONES = new Set(['zone-hand', 'zone-deck', 'zone-extra', 'zone-vanish']);

// A few combo files start with a byte-order mark, which JSON.parse refuses
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));

function openings() {
    const lines = [];
    for (const file of fs.readdirSync(COMBO_DIR).filter(f => f.endsWith('-combos.json')).sort()) {
        const data = readJson(path.join(COMBO_DIR, file));
        Object.entries(data.combos || {}).forEach(([key, combo]) => {
            if (!Array.isArray(combo.cards)) return;
            // Player 0 plays the line, unless it's shown from player 1's side (replay lines going second)
            const player = combo.viewPlayer || 0;
            const own = combo.cards.filter(c => (c.player || 0) === player && c.name && !c.isToken && !c.isDummy && !/^Any\b/i.test(c.name));
            // A line recorded from a replay starts with the whole opening hand, hand traps it never
            // touches included: only the cards its steps use are needed. Steps name cards by id (older
            // files by name).
            const used = new Set((combo.steps || []).map(s => s && s.card).filter(Boolean));
            const played = own.filter(c => used.has(c.id) || used.has(c.name));
            const cards = played.length ? played : own;
            if (cards.some(c => !OPENING_ZONES.has(c.zone))) return;
            const hand = cards.filter(c => c.zone === 'zone-hand').map(c => c.name);
            if (!hand.length) return;
            const title = combo.title || key;
            const turn = (/^going (first|second)/i.exec(title) || [])[1];
            lines.push({
                source: data.archetype || file.replace(/-combos\.json$/, ''),
                title,
                turn: turn ? turn.toLowerCase() : null,
                hand,
                needs: [...new Set(cards.map(c => c.name))].filter(n => !hand.includes(n))
            });
        });
    }
    return lines;
}

// One line per combo, so a change shows up as one line in a diff
const text = `{\n"lines": [\n${openings().map(line => JSON.stringify(line)).join(',\n')}\n]\n}\n`;

if (process.argv.includes('--check')) {
    const current = fs.existsSync(OUT_FILE) ? fs.readFileSync(OUT_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
        console.log('assets/data/combo-openings.json is out of date: run node scripts/build-combo-openings.js');
        process.exitCode = 1;
    } else console.log('assets/data/combo-openings.json is up to date.');
} else {
    fs.writeFileSync(OUT_FILE, text);
    console.log(`Wrote ${JSON.parse(text).lines.length} combo openings to assets/data/combo-openings.json.`);
}
