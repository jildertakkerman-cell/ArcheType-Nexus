#!/usr/bin/env node
// Dependency CVE gate: checks the npm lockfile (via `npm audit`) and the pinned
// Python packages in requirements.txt (via the OSV database, osv.dev) for known
// vulnerabilities, and fails when an advisory at or above the policy threshold
// is open. Used by the pre-commit hook (.githooks/pre-commit) and by
// `npm run audit:deps`.
//
// Policy lives in audit-policy.json:
//   blockAt   lowest severity that blocks: "low" | "moderate" | "high" | "critical"
//   onError   what to do when a check cannot run (offline, registry down):
//             "warn" lets the commit through, "block" stops it
//   allow     accepted advisories, each { "id": "GHSA-…", "package": "name",
//             "reason": "why it is safe here", "expires": "YYYY-MM-DD" }.
//             An expired entry stops counting, so the advisory blocks again.
//
// Flags:  --all   list every advisory, not just the blocking ones
// Skip once:  SKIP_CVE_CHECK=1 git commit …   (or git commit --no-verify)

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POLICY_FILE = path.join(ROOT, 'audit-policy.json');
const REQUIREMENTS_FILE = path.join(ROOT, 'requirements.txt');
const LEVELS = ['info', 'low', 'moderate', 'high', 'critical'];
const showAll = process.argv.includes('--all');
const tag = 'CVE check:';

if (process.env.SKIP_CVE_CHECK === '1') {
    console.log(`${tag} skipped (SKIP_CVE_CHECK=1)`);
    process.exit(0);
}

const policy = { blockAt: 'high', onError: 'warn', allow: [], ...readPolicy() };
const blockRank = LEVELS.indexOf(policy.blockAt);
if (blockRank < 0) fail(`unknown blockAt "${policy.blockAt}" in audit-policy.json (use ${LEVELS.slice(1).join(', ')})`);

const today = new Date().toISOString().slice(0, 10);
const allowById = new Map();
for (const entry of policy.allow || []) {
    if (!entry.id) continue;
    if (entry.expires && entry.expires < today) {
        console.log(`${tag} allow entry ${entry.id} (${entry.package || '?'}) expired on ${entry.expires}; it no longer applies`);
        continue;
    }
    allowById.set(entry.id, entry);
}

const errors = [];
const advisories = [...npmAdvisories(), ...(await pythonAdvisories())]
    .map(a => ({ ...a, allowed: allowById.get(a.id) }))
    .sort((a, b) => LEVELS.indexOf(b.severity) - LEVELS.indexOf(a.severity) || a.pkg.localeCompare(b.pkg));

const blocking = advisories.filter(a => LEVELS.indexOf(a.severity) >= blockRank && !a.allowed);
const allowed = advisories.filter(a => a.allowed);
const below = advisories.filter(a => LEVELS.indexOf(a.severity) < blockRank && !a.allowed);

if (blocking.length) {
    console.error(`\n${tag} ${blocking.length} advisor${blocking.length === 1 ? 'y' : 'ies'} at or above "${policy.blockAt}". Commit blocked.\n`);
    blocking.forEach(a => printAdvisory(a, console.error));
    console.error(`\nFix:     npm: npm audit fix (then stage package-lock.json)`);
    console.error(`         Python: raise the pin in requirements.txt, then pip install -r requirements.txt`);
    console.error(`Accept:  add the id to "allow" in audit-policy.json with a reason and an expiry date`);
    console.error(`Bypass:  SKIP_CVE_CHECK=1 git commit …   or   git commit --no-verify\n`);
}

if (showAll) {
    if (below.length) {
        console.log(`\nBelow "${policy.blockAt}" (not blocking):`);
        below.forEach(a => printAdvisory(a, console.log));
    }
    if (allowed.length) {
        console.log(`\nAccepted in audit-policy.json:`);
        allowed.forEach(a => printAdvisory(a, console.log, `accepted until ${a.allowed.expires || 'no expiry'}: ${a.allowed.reason || 'no reason given'}`));
    }
}

// From here on, set process.exitCode instead of calling process.exit(): the OSV
// fetches leave sockets closing, and exiting under them aborts Node on Windows
// ("Assertion failed: !(handle->flags & UV_HANDLE_CLOSING) ... async.c").
if (errors.length) {
    const msg = `${tag} could not finish: ${errors.join('; ')}`;
    if (policy.onError === 'block') {
        console.error(`${msg}. Commit blocked because onError is "block" in audit-policy.json.`);
        process.exitCode = 1;
    } else {
        console.warn(`${msg}. Run \`npm run audit:deps\` once you're back online.`);
    }
}
if (blocking.length) process.exitCode = 1;

if (!process.exitCode) {
    const counts = LEVELS.slice(1).reverse()
        .map(l => [l, advisories.filter(a => a.severity === l).length])
        .filter(([, n]) => n)
        .map(([l, n]) => `${n} ${l}`);
    const extras = [
        allowed.length && `${allowed.length} accepted`,
        below.length && !showAll && 'details: npm run audit:deps -- --all',
    ].filter(Boolean).join('; ');
    console.log(`${tag} OK (${counts.length ? counts.join(', ') : 'no known vulnerabilities'}${extras ? `; ${extras}` : ''}; blocking at ${policy.blockAt}+)`);
}

// ---------------------------------------------------------------------------

function npmAdvisories() {
    // shell: true so Windows finds npm.cmd; the command has no outside input.
    const res = spawnSync('npm audit --json --fetch-retries=1 --fetch-timeout=20000', {
        cwd: ROOT,
        shell: true,
        encoding: 'utf8',
        timeout: 60000,
        maxBuffer: 64 * 1024 * 1024,
    });
    let data = null;
    try { data = JSON.parse(res.stdout || ''); } catch { /* handled below */ }
    if (!data || data.error || !data.vulnerabilities) {
        const stderrLine = (res.stderr || '').split('\n').map(l => l.trim())
            .find(l => l && !/complete log of this run/i.test(l));
        errors.push(`npm audit failed (${data?.message || data?.error?.summary || res.error?.message || stderrLine || 'no output'})`);
        return [];
    }
    // Each vulnerability's `via` holds advisory objects (the package's own CVEs)
    // and strings (it only depends on a vulnerable package). Only the objects count.
    const out = [];
    const seen = new Set();
    for (const [pkg, vuln] of Object.entries(data.vulnerabilities)) {
        for (const via of vuln.via || []) {
            if (typeof via !== 'object') continue;
            const id = (via.url || '').split('/').pop() || `npm-${via.source}`;
            if (seen.has(`${pkg}|${id}`)) continue;
            seen.add(`${pkg}|${id}`);
            out.push({
                ecosystem: 'npm', pkg, id,
                severity: via.severity,
                title: via.title,
                url: via.url,
                affects: via.range,
                where: (vuln.nodes || []).join(', '),
                fix: describeNpmFix(vuln.fixAvailable),
            });
        }
    }
    return out;
}

async function pythonAdvisories() {
    if (!fs.existsSync(REQUIREMENTS_FILE)) return [];
    const pins = [];
    for (const raw of fs.readFileSync(REQUIREMENTS_FILE, 'utf8').split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim();
        if (!line) continue;
        const m = line.match(/^([A-Za-z0-9._-]+)(?:\[[^\]]*\])?\s*==\s*([^\s;]+)/);
        if (m) pins.push({ name: m[1].toLowerCase(), version: m[2] });
        else console.warn(`${tag} requirements.txt: "${line}" is not pinned with ==, so it can't be checked`);
    }
    const results = await Promise.all(pins.map(async pin => {
        try {
            const res = await fetch('https://api.osv.dev/v1/query', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ package: { name: pin.name, ecosystem: 'PyPI' }, version: pin.version }),
                signal: AbortSignal.timeout(20000),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return { pin, vulns: (await res.json()).vulns || [] };
        } catch (err) {
            errors.push(`OSV lookup for ${pin.name} failed (${err.message})`);
            return { pin, vulns: [] };
        }
    }));

    const out = [];
    for (const { pin, vulns } of results) {
        // OSV lists the same issue as GHSA-… and PYSEC-…; keep one per issue,
        // preferring the GHSA record because it carries a severity rating.
        const ghsaIds = new Set(vulns.filter(v => v.id.startsWith('GHSA-')).map(v => v.id));
        for (const v of vulns) {
            if (!v.id.startsWith('GHSA-') && (v.aliases || []).some(a => ghsaIds.has(a))) continue;
            const rated = (v.database_specific?.severity || '').toLowerCase();
            const fixed = [...new Set((v.affected || []).flatMap(a => (a.ranges || [])
                .flatMap(r => (r.events || []).map(e => e.fixed).filter(Boolean))))];
            out.push({
                ecosystem: 'pip', pkg: pin.name, id: v.id,
                // Unrated records are treated as high so they can't slip through.
                severity: LEVELS.includes(rated) ? rated : 'high',
                title: (v.summary || v.details || '').split('\n')[0].slice(0, 140) + (LEVELS.includes(rated) ? '' : ' [severity not rated]'),
                url: `https://osv.dev/vulnerability/${v.id}`,
                affects: pin.version,
                where: 'requirements.txt',
                fix: fixed.length ? `${pin.name}==${fixed.join(' or ')}` : 'none published yet',
            });
        }
    }
    return out;
}

function printAdvisory(a, log, note) {
    log(`  ${a.severity.toUpperCase().padEnd(8)} ${a.ecosystem} ${a.pkg} ${a.affects}  ${a.id}`);
    log(`           ${a.title}`);
    log(`           ${a.url}`);
    log(`           in: ${a.where || '?'}   fix: ${a.fix}`);
    if (note) log(`           ${note}`);
}

function describeNpmFix(fix) {
    if (fix === true) return 'npm audit fix';
    if (fix && typeof fix === 'object') {
        return `${fix.name}@${fix.version}${fix.isSemVerMajor ? ' (major version change: check before applying)' : ''}`;
    }
    return 'none published yet';
}

function readPolicy() {
    if (!fs.existsSync(POLICY_FILE)) return {};
    try {
        return JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8'));
    } catch (err) {
        fail(`audit-policy.json is not valid JSON: ${err.message}`);
    }
}

function fail(msg) {
    console.error(`${tag} ${msg}`);
    process.exit(1);
}
