#!/usr/bin/env node
// Points git at the tracked hooks in .githooks/ (runs from `npm install` via the
// "prepare" script). Skipped in CI, so the weekly data-update commit is never
// held up by an audit result.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.CI || !fs.existsSync(path.join(ROOT, '.git'))) process.exit(0);

const res = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: ROOT, encoding: 'utf8' });
if (res.status === 0) console.log('git hooks: core.hooksPath -> .githooks (pre-commit CVE check)');
else console.warn(`git hooks: could not set core.hooksPath (${(res.stderr || res.error?.message || '').trim()})`);
