// scripts/lib/tournament-tops-format.js
// How an assets/data/tournament-tops/<archetype>.json file is written, by scripts/build-tournament-tops.js and by
// scripts/probe-generic-searchers.mjs --tops, so neither rewrites what the other left alone.

'use strict';

// Writes one top-level key per line inside the lists, so a week's diff shows which tops changed
function format(result) {
    const lines = Object.entries(result).map(([k, v]) => {
        if (Array.isArray(v) && v.length && typeof v[0] === 'object') {
            return ` ${JSON.stringify(k)}: [\n${v.map(x => `  ${JSON.stringify(x)}`).join(',\n')}\n ]`;
        }
        if (v && typeof v === 'object' && !Array.isArray(v) && k === 'featured') {
            const inner = Object.entries(v).map(([fk, fv]) => `  ${JSON.stringify(fk)}: ${JSON.stringify(fv)}`);
            return ` ${JSON.stringify(k)}: {\n${inner.join(',\n')}\n }`;
        }
        return ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`;
    });
    return `{\n${lines.join(',\n')}\n}\n`;
}

module.exports = { format };
