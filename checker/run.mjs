// Lootwyn cloud price checker. GitHub Actions runs this every 15 minutes:
// open each site in a real (headless) Chrome, read every MM2 price, write img/prices.json.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { SITES, COLLECT } from './collectors.mjs';
import { merge, nk } from './merge.mjs';

const OUT = new URL('../img/prices.json', import.meta.url);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : null;

const browser = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
const ctx = await browser.newContext({
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  locale: 'en-US', timezoneId: 'America/New_York', viewport: { width: 1366, height: 900 },
});
await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => undefined }));

const raw = {}, sites = {};
for (const [site, s] of Object.entries(SITES)) {
  const page = await ctx.newPage();
  const t0 = Date.now();
  try {
    await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(site === 'starpets' ? 9000 : 5000);
    const keys = (site === 'eldorado' || site === 'g2g') ? Object.keys(Object.fromEntries((raw.bhopp || []).map(r => [nk(r[0]), 1]))) : [];
    const cap = site === 'eldorado' ? 16 : 12;                       // minutes; a stuck site is skipped, not the whole run
    raw[site] = await Promise.race([page.evaluate(COLLECT, { site, keys }),
      new Promise((_, no) => setTimeout(() => no(new Error(`took longer than ${cap} min`)), cap * 60000))]);
    sites[site] = { name: s.name, base: s.base, ok: raw[site].length > 0, n: raw[site].length };
    log(`${s.name}: ${raw[site].length} prices in ${Math.round((Date.now() - t0) / 1000)}s`);
  } catch (e) {
    sites[site] = { name: s.name, base: s.base, ok: false, n: 0 };
    log(`${s.name}: FAILED (${String(e.message || e).slice(0, 160)})`);
  }
  await page.close();
}
await browser.close();

if (!sites.bhopp.ok || raw.bhopp.length < 100) {
  log('BHOPP could not be read, so the House cost is unknown. Keeping the last good prices.');
  process.exit(prev ? 0 : 1);
}
const data = merge(raw, sites, prev && prev.updated);
// exchange rates for the site's currency switcher (prices stay in USD; the site converts for display)
try {
  const fx = await fetch('https://open.er-api.com/v6/latest/USD').then(r => r.json());
  if (fx && fx.rates) data.fx = { at: fx.time_last_update_utc, rates: fx.rates };
} catch (e) { if (prev && prev.fx) data.fx = prev.fx; }
if (!data.fx && prev && prev.fx) data.fx = prev.fx;
writeFileSync(OUT, JSON.stringify(data));
const withRivals = Object.values(data.items).filter(i => i.c.length).length;
log(`Wrote prices.json: ${Object.keys(data.items).length} House items, ${withRivals} with rival prices.`);
