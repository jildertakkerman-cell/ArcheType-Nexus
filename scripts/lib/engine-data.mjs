// scripts/lib/engine-data.mjs
// ProjectIgnis' current card scripts and card databases, for the checks that run every week: probe-search-links.mjs
// (which cards does a script offer?) and probe-search-routes.mjs (does a route work in one turn?). The committed copies
// (assets/data/cards.cdb, cardscripts/) belong to the combo audit and lack thousands of cards; they aren't touched.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const { plain } = createRequire(import.meta.url)('./search-links.js');

const SOURCES = { scripts: 'ProjectIgnis/CardScripts', babel: 'ProjectIgnis/BabelCDB' };

/** Downloads them into a temporary folder, which the caller removes. */
export async function fetchEngine() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-links-engine-'));
    await Promise.all(Object.entries(SOURCES).map(async ([name, repo]) => {
        const res = await fetch(`https://codeload.github.com/${repo}/tar.gz/refs/heads/master`, { signal: AbortSignal.timeout(180000) });
        if (!res.ok) throw new Error(`${repo}: ${res.status}`);
        fs.writeFileSync(path.join(dir, `${name}.tgz`), Buffer.from(await res.arrayBuffer()));
        fs.mkdirSync(path.join(dir, name));
        // Relative names: tar on Windows takes "C:" for another computer
        execFileSync('tar', ['-xzf', `${name}.tgz`, '-C', name, '--strip-components=1'], { cwd: dir });
    }));
    return dir;
}

/** Every card in the engine's databases: the released ones first, then the announced ones. */
export function engineCards(engine) {
    const rows = new Map(), byName = new Map();
    const dir = path.join(engine, 'babel');
    const files = fs.readdirSync(dir).filter(f => /^(cards|release-.*|prerelease-.*)\.cdb$/.test(f) && !/rush|skills/.test(f))
        .sort((a, b) => (b === 'cards.cdb') - (a === 'cards.cdb') || (a < b ? -1 : 1));
    for (const file of files) {
        const db = new DatabaseSync(path.join(dir, file), { readOnly: true });
        for (const row of db.prepare(`SELECT d.id, d.alias, CAST(d.setcode AS TEXT) AS setcode, d.type, d.atk, d.def, d.level,
            CAST(d.race AS TEXT) AS race, d.attribute, t.name FROM datas d JOIN texts t ON t.id = d.id`).all()) {
            if (!rows.has(row.id)) rows.set(row.id, row);
            if (!byName.has(plain(row.name))) byName.set(plain(row.name), row.id);
        }
        db.close();
    }
    return { rows, byName };
}

/** Site card -> the engine's card. By name when the passcode belongs to another card there, or to none. */
export function matchCards(cards, { rows, byName }) {
    const codes = new Map();
    for (const c of cards) {
        const same = rows.get(c.id), named = byName.get(c.plain);
        const code = same && (plain(same.name) === c.plain || !named) ? c.id : named;
        if (code) codes.set(c.id, code);
    }
    return codes;
}

/** Reads a script by its file name; '' when there's none. */
export const scriptReader = engine => {
    const dirs = ['official', 'pre-release', 'pre-errata', '.'].map(d => path.join(engine, 'scripts', d));
    return name => {
        for (const dir of dirs) {
            const file = path.join(dir, name);
            if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
        }
        return '';
    };
};

/** A database row as the engine's core wants it. */
export function cardData(row) {
    const link = (row.type & 0x4000000) !== 0, pendulum = (row.type & 0x1000000) !== 0;
    const setcodes = [];
    for (let s = BigInt.asUintN(64, BigInt(row.setcode)); s; s >>= 16n) if (s & 0xffffn) setcodes.push(Number(s & 0xffffn));
    return {
        code: row.id, alias: row.alias || 0, setcodes, type: row.type, level: row.level & 0xff, attribute: row.attribute, race: BigInt(row.race || 0),
        attack: row.atk, defense: link ? 0 : row.def, lscale: pendulum ? (row.level >> 24) & 0xff : 0, rscale: pendulum ? (row.level >> 16) & 0xff : 0,
        link_marker: link ? row.def : 0, name: row.name
    };
}
export const TOKEN = { alias: 0, setcodes: [], type: 0x4011, level: 1, attribute: 1, race: 1n, attack: 0, defense: 0, lscale: 0, rscale: 0, link_marker: 0, name: 'Token' };
