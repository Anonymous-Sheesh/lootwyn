// Lootwyn cloud price checker. GitHub Actions runs this every 15 minutes:
// open each site in a real (headless) Chrome, read every MM2 price, write img/prices.json.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { SITES, COLLECT } from './collectors.mjs';
import { merge, nk } from './merge.mjs';
import { cleanBg } from './clean.mjs';

const OUT = new URL('../img/prices.json', import.meta.url);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;

const browser = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
const ctx = await browser.newContext({
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1366, height: 900 },
});
await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }));

const raw = {}, sites = {}, SFX = {};
for (const [site, s] of Object.entries(SITES)) {
  const page = await ctx.newPage();
  const t0 = Date.now();
  try {
    await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(site === 'starpets' ? 9000 : 5000);
    const keys = (site === 'eldorado' || site === 'g2g') ? Object.keys(Object.fromEntries((raw.bhopp || []).map(r => [nk(r[0]), 1]))) : [];
    const cap = site === 'eldorado' ? 16 : 12;                       // minutes; a stuck site is skipped, not the whole run
    const sets = site === 'eldorado' ? (raw.bhopp || []).filter(r => r[3] && r[3].cat === 'bundles').map(r => ({ n: r[0] })) : [];
    raw[site] = await Promise.race([page.evaluate(COLLECT, { site, keys, sets }),
      new Promise((_, no) => setTimeout(() => no(new Error(`took longer than ${cap} min`)), cap * 60000))]);
    const fxRow = raw[site].find(r => r[0] === '__fx__');           // that site's own exchange rates (see collectors.mjs)
    if (fxRow) { SFX[site] = fxRow[3].rates; raw[site] = raw[site].filter(r => r !== fxRow); log(`${s.name}: its own rates for ${Object.keys(SFX[site]).length} currencies`); }
    sites[site] = { name: s.name, base: s.base, ok: raw[site].length > 0, n: raw[site].length };
    log(`${s.name}: ${raw[site].length} prices in ${Math.round((Date.now() - t0) / 1000)}s`);
  } catch (e) {
    sites[site] = { name: s.name, base: s.base, ok: false, n: 0 };
    log(`${s.name}: FAILED (${String(e.message || e).slice(0, 160)})`);
  }
  await page.close();
}

// Pictures and history from BHOPP's catalogue
const bhx = (raw.bhopp || []).map(r => r[3]).filter(x => x && x.slug);
const IMGDIR = new URL('../img/bh/', import.meta.url), HISTDIR = new URL('../img/hist/', import.meta.url);
mkdirSync(IMGDIR, { recursive: true }); mkdirSync(HISTDIR, { recursive: true });
try {                                                     // item pictures: download new or changed ones only
  const sharp = (await import('sharp')).default;
  const srcF = new URL('_src.json', IMGDIR); const src = existsSync(srcF) ? JSON.parse(readFileSync(srcF, 'utf8')) : {};
  let got = 0, bad = 0;
  const todo = bhx.filter(x => x.img && (src[x.slug] !== x.img || !existsSync(new URL(x.slug + '.webp', IMGDIR))));
  const worker = async () => { while (todo.length) { const x = todo.shift();
    try { const r = await fetch(x.img, { signal: AbortSignal.timeout(20000) }); if (!r.ok) throw 0;
      const buf = Buffer.from(await r.arrayBuffer());
      let out = await sharp(buf).resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).webp({ quality: 86, alphaQuality: 90 }).toBuffer();
      out = (await cleanBg(out)) || out;                    // a few pictures come with a grey backdrop: clear it
      writeFileSync(new URL(x.slug + '.webp', IMGDIR), out);
      src[x.slug] = x.img; got++; } catch (e) { bad++; } } };
  await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
  writeFileSync(srcF, JSON.stringify(src, null, 0));
  log(`Pictures: ${got} new, ${bad} failed, ${Object.keys(src).length} in total.`);
} catch (e) { log('Pictures: skipped (' + String(e.message || e).slice(0, 120) + ')'); }
const stampF = new URL('_at', HISTDIR);
const histAge = existsSync(stampF) ? Date.now() - statSync(stampF).mtimeMs : Infinity;
if (bhx.length && histAge > 3 * 3600e3) {                 // sales and value history: every 3 hours is plenty (it is daily data)
  const page = await ctx.newPage();
  try {
    await page.goto(SITES.bhopp.base + '/mm2/market', { waitUntil: 'domcontentloaded', timeout: 90000 });
    const h = await Promise.race([page.evaluate(COLLECT, { site: 'bhopp-history', keys: bhx.map(x => x.slug) }),
      new Promise((_, no) => setTimeout(() => no(new Error('took longer than 10 min')), 10 * 60000))]);
    let w = 0;
    for (const [slug, v] of Object.entries(h)) {
      if (!v.s.length && !v.v.length) continue;
      const f = new URL(slug + '.json', HISTDIR), j = JSON.stringify(v);
      if (!existsSync(f) || readFileSync(f, 'utf8') !== j) { writeFileSync(f, j); w++; }
    }
    writeFileSync(stampF, new Date().toISOString());
    log(`History: ${Object.keys(h).length} items read, ${w} files changed.`);
  } catch (e) { log('History: FAILED (' + String(e.message || e).slice(0, 160) + ')'); }
  await page.close();
}
// Trade values (the Supreme Values list numbers, as BHOPP publishes them), every run
let svVals = null;
if (bhx.length) { const page = await ctx.newPage();
  try {
    await page.goto(SITES.bhopp.base + '/mm2/market', { waitUntil: 'domcontentloaded', timeout: 90000 });
    svVals = await Promise.race([page.evaluate(COLLECT, { site: 'bhopp-values', keys: bhx.map(x => x.slug) }),
      new Promise((_, no) => setTimeout(() => no(new Error('took longer than 5 min')), 5 * 60000))]);
    log(`Trade values: ${Object.keys(svVals).length} items`);
  } catch (e) { svVals = null; log('Trade values: FAILED (' + String(e.message || e).slice(0, 160) + ')'); }
  await page.close(); }
await browser.close();

if (!sites.bhopp.ok || raw.bhopp.length < 100) {
  log('BHOPP could not be read, so the House cost is unknown. Keeping the last good prices.');
  process.exit(prev ? 0 : 1);
}
const data = merge(raw, sites, prev && prev.updated);
for (const it of Object.values(data.items)) if (it.s && existsSync(new URL(it.s + '.webp', IMGDIR))) it.im = 1;   // we have its picture
// how many sold in the last 7 and 30 days (BHOPP's daily sales): drives the "Popular" sort on the site
{ const day = d => Math.floor(new Date(d + 'T12:00:00Z') / 864e5), today = Math.floor(Date.now() / 864e5);
  for (const it of Object.values(data.items)) { const f = it.s && new URL(it.s + '.json', HISTDIR); if (!f || !existsSync(f)) continue;
    try { const s = JSON.parse(readFileSync(f, 'utf8')).s || []; let a = 0, b = 0;
      for (const [d, , n] of s) { const age = today - day(d); if (age < 7) a += n || 0; if (age < 30) b += n || 0; }
      if (a) it.p7 = a; if (b) it.p30 = b; } catch (e) {} } }
// exchange rates for the site's currency switcher (prices stay in USD; the site converts for display)
try {
  const fx = await fetch('https://open.er-api.com/v6/latest/USD').then(r => r.json());
  if (fx && fx.rates) data.fx = { at: fx.time_last_update_utc, rates: fx.rates };
} catch (e) { if (prev && prev.fx) data.fx = prev.fx; }
if (!data.fx && prev && prev.fx) data.fx = prev.fx;
// each marketplace's own conversion rates (kept from the last run for a site that didn't answer this time)
data.sfx = { ...((prev && prev.sfx) || {}), ...SFX };
// trade values per House item: [value, value a week ago, date]
const CATS = { ancient: 'ancients', godly: 'godlies', chroma: 'chromas', unique: 'uniques', vintage: 'vintages', legendary: 'legendaries', rare: 'rares', uncommon: 'uncommons', common: 'commons' };
if (svVals && Object.keys(svVals).length > 100) {
  data.sv = {}; data.svAt = new Date().toISOString();
  for (const [k, it] of Object.entries(data.items)) { const x = it.s && svVals[it.s]; if (!x) continue;
    const cat = it.cat === 'bundles' ? 'sets' : it.cat === 'pet' ? 'pets' : CATS[String(it.r || '').toLowerCase()] || '';
    data.sv['bh:' + k] = [x[0], null, null, null, '', x[1] ? Math.round((x[0] - x[1]) / x[1] * 10000) / 100 : null, '/mm2/' + cat, it.n]; }
  // our own record of every value change, so the chart keeps going between history refreshes
  const HF = new URL('../img/svh.json', import.meta.url);
  const H = existsSync(HF) ? JSON.parse(readFileSync(HF, 'utf8')) : {};
  const today = data.svAt.slice(0, 10); let ch = 0;
  for (const [k, x] of Object.entries(data.sv)) { const a = H[k] || (H[k] = []); const last = a[a.length - 1];
    if (!last || last[1] !== x[0]) { if (last && last[0] === today) last[1] = x[0]; else a.push([today, x[0]]); ch++; } }
  writeFileSync(HF, JSON.stringify(H));
  log(`Trade values: ${Object.keys(data.sv).length} House items, ${ch} changes recorded.`);
} else if (prev && prev.sv) { data.sv = prev.sv; data.svAt = prev.svAt; }
writeFileSync(OUT, JSON.stringify(data));
const withRivals = Object.values(data.items).filter(i => i.c.length).length;
log(`Wrote prices.json: ${Object.keys(data.items).length} House items, ${withRivals} with rival prices.`);

// done: exit even if a library left a timer or connection open (it kept the job alive until the 90-minute limit)
process.exit(0);
