# Security checks: dependencies and code

Every `git commit` runs `.githooks/pre-commit`, which runs `scripts/audit-gate.mjs`:

- **npm**: `npm audit` against `package-lock.json` (dependencies and devDependencies).
- **Python**: the exact `==` pins in `requirements.txt`, looked up on [osv.dev](https://osv.dev).

The commit is blocked when an advisory at or above `blockAt` (default `high`) is open.
Lower ones are counted in the one-line summary. The check takes about two seconds.

## Setup

`npm install` runs the `prepare` script, which sets `git config core.hooksPath .githooks`.
It does nothing in CI (`CI` is set there), so the weekly data-update commit is never blocked.

## When a commit is blocked

1. **Fix it**: npm: `npm audit fix`, then stage `package-lock.json`. Python: raise the pin
   in `requirements.txt` to the fixed version and run `python -m pip install -r requirements.txt`.
2. **Accept it** when there is no fix and the issue can't be reached here: add an entry to
   `allow` in `audit-policy.json`:

   ```json
   { "id": "GHSA-xxxx-xxxx-xxxx", "package": "css-what",
     "reason": "only parses our own selectors", "expires": "2027-03-31" }
   ```

   When the expiry date passes, the entry stops counting and the advisory blocks again.
3. **Bypass once**: `SKIP_CVE_CHECK=1 git commit …` or `git commit --no-verify`.

## Other settings (audit-policy.json)

| Key | Values | Meaning |
| --- | --- | --- |
| `blockAt` | `low`, `moderate`, `high`, `critical` | Lowest severity that blocks |
| `onError` | `warn` (default), `block` | Offline or registry down: let the commit through with a warning, or stop it |

## Weekly scan on GitHub

`.github/workflows/security-scan.yml` runs every Monday at 04:00 UTC, on pushes to main that
change code, and by hand (Actions tab > Security Scan > Run workflow). It has three jobs:

- **CodeQL**: scans our own JavaScript (including the inline scripts in `pages/*.html`), the
  Python scripts and the workflow files for known weakness patterns such as XSS, injection and
  unsafe workflow inputs. Results go to Security > Code scanning. Settings, including the
  generated data files it skips, are in `.github/codeql/codeql-config.yml`.
- **Dependency CVEs**: the same check as the pre-commit hook, so a CVE published during a
  week with no commits still shows up.
- **Open code scanning alerts**: lists every open alert in the run summary and fails the run
  while one in site code or a workflow is high or critical, so GitHub emails you. In
  `scripts/` (local tooling, never served) only critical findings fail it, such as command
  or code injection. Dismiss a false positive in the Security tab (with a reason) and the
  next run passes. The thresholds are `FAIL_AT` and `SCRIPTS_FAIL_AT` in the workflow.

CodeQL calls Yu-Gi-Oh card passcodes "passwords", so findings about logging, storing or
hashing a `passcode` are false positives: no code here handles real passwords (sign-in is
Supabase OAuth).

### Known false positives (first scan, 2026-12-16)

Dismiss these once in Security > Code scanning ("False positive" unless noted). Dismissed
alerts stay dismissed on later runs.

| Rule | Where | Why it's safe |
| --- | --- | --- |
| js/xss-through-dom | `pages/Elfnote Deck Analysis.html` | The value comes from a `<select>` whose options the page defines |
| js/clear-text-storage-of-sensitive-data | `assets/js/card-loader.js` | A card passcode in the card cache, not a password |
| js/insecure-randomness (2) | `assets/js/small-world-finder.js` | `Math.random()` only makes DOM element ids |
| js/incomplete-multi-character-sanitization | `assets/js/combo-system.js` (vote bar) | Tags are stripped, then `& " < >` are escaped |
| js/incomplete-multi-character-sanitization | `assets/js/main-reliable-optimized.js` | Strips comments from an SVG icon shown as an `<img>` data URL, which can't run scripts |
| js/incomplete-sanitization | `assets/js/combo-system.js` (arrow colour) | Replaces the single `#` in a colour value |
| js/incomplete-sanitization | `pages/Beginners-Guide.html`, `scripts/beginners-guide/script.html` | Constant labels with one `&` each |
| js/incomplete-url-substring-sanitization | `assets/js/combo-system.js` (markdown links) | Only picks the YouTube icon; the links come from our own combo JSON ("Won't fix") |
| js/client-side-unvalidated-url-redirection (2) | `assets/js/card-browser.js` | The link is `encodeURIComponent(file)`, so it can't become a `javascript:` URL |

## Manual run

```sh
npm run audit:deps              # same check as the hook
npm run audit:deps -- --all     # also list advisories below the threshold and accepted ones
```
