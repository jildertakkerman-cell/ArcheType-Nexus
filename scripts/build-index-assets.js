/**
 * Pre-builds fast homepage assets from the canonical `assets/js/archetypes-data.js`:
 *   1. `assets/emblems/<slug>.webp` — 160x160 crisp transparent WebP raster emblems
 *      (eliminates 2.3MB of inline SVGs, 3,370 SMIL animations, and 322 GaussianBlur filters on scroll)
 *   2. `assets/js/archetypes-index.js` — lightweight (~115KB raw / ~30KB gzip) homepage index
 *      with pre-populated release dates & official-archetype flags for instant 0-network-wait rendering.
 *
 * Usage:
 *   node scripts/build-index-assets.js [--force]
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'assets', 'js', 'archetypes-data.js');
const SUPABASE_CFG_PATH = path.join(ROOT, 'assets', 'js', 'supabase-config.js');
const EMBLEM_DIR = path.join(ROOT, 'assets', 'emblems');
const OUT_INDEX_PATH = path.join(ROOT, 'assets', 'js', 'archetypes-index.js');

const FORCE = process.argv.includes('--force');

function slugify(name, usedSlugs) {
  let base = name
    .replace(/@/g, 'at-')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'archetype';
  let slug = base;
  let n = 2;
  while (usedSlugs.has(slug)) {
    slug = `${base}-${n++}`;
  }
  usedSlugs.add(slug);
  return slug;
}

function normalizeCategoryName(name) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');
}

function toStaticSvgForRaster(rawSvg) {
  let svg = (rawSvg || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/(<[a-zA-Z0-9]+\b[^>]*?\bopacity=")0("[^>]*?>\s*<animate\b[^>]*?\battributeName="opacity")/gi, '$10.75$2')
    .replace(/<animate(?:Transform|Motion)?\b[\s\S]*?(?:\/>|<\/animate(?:Transform|Motion)?>)/gi, '')
    .replace(/<set\b[\s\S]*?(?:\/>|<\/set>)/gi, '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!/xmlns=/.test(svg)) {
    svg = svg.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  // Ensure explicit 160x160 intrinsic size for crisp 1:1 canvas rasterization
  svg = svg.replace(/<svg\b([^>]*)>/i, (_, attrs) => {
    const cleaned = attrs
      .replace(/\bwidth\s*=\s*"[^"]*"/gi, '')
      .replace(/\bheight\s*=\s*"[^"]*"/gi, '');
    return `<svg width="160" height="160"${cleaned}>`;
  });

  return svg;
}

async function fetchSupabaseDates() {
  try {
    const cfgSrc = fs.readFileSync(SUPABASE_CFG_PATH, 'utf8');
    const urlMatch = cfgSrc.match(/url:\s*'([^']+)'/);
    const keyMatch = cfgSrc.match(/anonKey:\s*'([^']+)'/);
    if (!urlMatch || !keyMatch) return null;

    const resp = await fetch(`${urlMatch[1]}/rest/v1/rpc/get_archetype_dates`, {
      method: 'POST',
      headers: {
        apikey: keyMatch[1],
        Authorization: `Bearer ${keyMatch[1]}`,
        'Content-Type': 'application/json'
      },
      body: '{}'
    });
    if (!resp.ok) return null;
    const rows = await resp.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;

    // Announced cards keep their real date, also when it is still to come. Capping it at the
    // build day would leave that day in the index as if it were a release date.
    const map = new Map();
    for (const r of rows) {
      if (!r.archetype_name) continue;
      map.set(r.archetype_name.toLowerCase(), {
        earliest: r.first_release || null,
        latest: r.latest_release || null
      });
    }
    return map;
  } catch (err) {
    console.warn('[build-index-assets] Supabase dates skipped:', err.message);
    return null;
  }
}

async function fetchOfficialArchetypeSet() {
  try {
    const resp = await fetch('https://db.ygoprodeck.com/api/v7/archetypes.php');
    if (!resp.ok) return null;
    const list = await resp.json();
    return new Set(list.map(a => normalizeCategoryName(a.archetype_name)));
  } catch (err) {
    console.warn('[build-index-assets] Official archetype list skipped:', err.message);
    return null;
  }
}

(async () => {
  const src = fs.readFileSync(DATA_PATH, 'utf8');
  const archetypes = new Function(`${src}\nreturn archetypes;`)();
  console.log(`Loaded ${archetypes.length} archetypes from archetypes-data.js`);

  fs.mkdirSync(EMBLEM_DIR, { recursive: true });

  const [datesMap, officialSet] = await Promise.all([
    fetchSupabaseDates(),
    fetchOfficialArchetypeSet()
  ]);
  console.log(`Dates fetched: ${datesMap ? datesMap.size : 0} | Official names: ${officialSet ? officialSet.size : 0}`);

  const usedSlugs = new Set();
  const toRasterize = [];
  const slimEntries = [];

  for (const a of archetypes) {
    const slug = slugify(a.name, usedSlugs);
    const relIconPath = `assets/emblems/${slug}.webp`;
    const absIconPath = path.join(EMBLEM_DIR, `${slug}.webp`);

    if (a.icon && (FORCE || !fs.existsSync(absIconPath))) {
      toRasterize.push({
        name: a.name,
        absIconPath,
        dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(toStaticSvgForRaster(a.icon))}`
      });
    }

    let firstReleaseDate = a.firstReleaseDate ?? null;
    let latestReleaseDate = a.latestReleaseDate ?? null;
    let fromAPI = false;

    if (firstReleaseDate === null || firstReleaseDate === undefined) {
      const d = datesMap ? datesMap.get(a.name.toLowerCase()) : null;
      if (d) {
        firstReleaseDate = d.earliest;
        latestReleaseDate = d.latest;
        fromAPI = true;
      } else {
        firstReleaseDate = null;
        latestReleaseDate = null;
        fromAPI = false;
      }
    } else {
      fromAPI = false;
    }

    if (officialSet && officialSet.size > 0) {
      fromAPI = officialSet.has(normalizeCategoryName(a.name));
    }

    slimEntries.push({
      name: a.name,
      description: a.description,
      filepath: a.filepath,
      iconPath: relIconPath,
      firstReleaseDate,
      latestReleaseDate,
      fromAPI
    });
  }

  if (toRasterize.length > 0) {
    console.log(`Rasterizing ${toRasterize.length} emblems to 160x160 WebP...`);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 200, height: 200 } });
      await page.setContent('<!DOCTYPE html><html><body style="margin:0;background:transparent;"></body></html>');

      const BATCH = 40;
      for (let i = 0; i < toRasterize.length; i += BATCH) {
        const slice = toRasterize.slice(i, i + BATCH);
        const results = await page.evaluate(async (items) => {
          const out = [];
          for (const item of items) {
            const b64 = await new Promise((resolve, reject) => {
              const img = new Image();
              img.onload = () => {
                const c = document.createElement('canvas');
                c.width = 160;
                c.height = 160;
                const ctx = c.getContext('2d');
                ctx.clearRect(0, 0, 160, 160);
                ctx.drawImage(img, 0, 0, 160, 160);
                const webpUrl = c.toDataURL('image/webp', 0.9);
                resolve(webpUrl.split(',')[1]);
              };
              img.onerror = () => reject(new Error(`Failed SVG decode for ${item.name}`));
              img.src = item.dataUrl;
            });
            out.push(b64);
          }
          return out;
        }, slice);

        for (let j = 0; j < slice.length; j++) {
          fs.writeFileSync(slice[j].absIconPath, Buffer.from(results[j], 'base64'));
        }
      }
    } finally {
      await browser.close();
    }
  } else {
    console.log('All 160x160 WebP emblems are already up to date.');
  }

  const outJs = `// Auto-generated lightweight homepage index (run \`npm run build:index\` after editing archetypes-data.js)\nwindow.ARCHETYPES_INDEX = ${JSON.stringify(slimEntries)};\n`;
  fs.writeFileSync(OUT_INDEX_PATH, outJs, 'utf8');

  const webpFiles = fs.readdirSync(EMBLEM_DIR).filter(f => f.endsWith('.webp'));
  const totalWebpBytes = webpFiles.reduce((s, f) => s + fs.statSync(path.join(EMBLEM_DIR, f)).size, 0);
  console.log({
    emblemCount: webpFiles.length,
    avgEmblemKB: Number((totalWebpBytes / Math.max(1, webpFiles.length) / 1024).toFixed(2)),
    totalEmblemsKB: Math.round(totalWebpBytes / 1024),
    archetypesIndexKB: Number((Buffer.byteLength(outJs, 'utf8') / 1024).toFixed(1))
  });
})();
