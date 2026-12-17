// Builds the public website into ../dist: one real HTML page per item/game/page, so Google can index them.
// It runs the app itself in headless Chrome, visits every page, and saves the finished HTML.
//   node build.mjs [siteUrl]
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync, statSync, createReadStream, cpSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { dirname, join, extname } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const DIST = join(ROOT, 'dist');
const SITE = (process.argv[2] || process.env.SITE_URL || 'https://lootwyn.gg').replace(/\/$/, '');
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, 'assets'), { recursive: true });
mkdirSync(join(DIST, 'img', 'mm2'), { recursive: true });

// 1) split the single-file app into a page shell + cached CSS/JS files
let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const app = scripts[scripts.length - 1][1];
const h8 = s => createHash('sha256').update(s).digest('hex').slice(0, 10);
const cssName = `app.${h8(css)}.css`, jsName = `app.${h8(app)}.js`;
writeFileSync(join(DIST, 'assets', cssName), css);
writeFileSync(join(DIST, 'assets', jsName), app);
html = html.replace(/<style>[\s\S]*?<\/style>/, `<link rel="stylesheet" href="/assets/${cssName}">`);
html = html.replace(scripts[scripts.length - 1][0], `<script src="/assets/${jsName}" defer></script>`);
html = html.replace('<head>', `<head>\n<meta name="lw-mode" content="path"><meta name="lw-site" content="${SITE}">`);
html = html.replace(/<link rel="icon"[^>]*>/, '<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png">');
writeFileSync(join(DIST, 'shell.html'), html);

// 2) item images as their own files; prices next to them
const mm2 = JSON.parse(readFileSync(join(ROOT, 'img', 'mm2.json'), 'utf8'));
for (const [k, b64] of Object.entries(mm2.items)) writeFileSync(join(DIST, 'img', 'mm2', `${k}.webp`), Buffer.from(b64, 'base64'));
writeFileSync(join(DIST, 'img', 'prices.json'), readFileSync(join(ROOT, 'img', 'prices.json')));
// brand: icons Google and phones look for at the site root
for (const [src, dst] of [['icon.svg', 'favicon.svg'], ['favicon-48.png', 'favicon-48.png'], ['apple-touch-icon.png', 'apple-touch-icon.png'], ['icon-512.png', 'icon-512.png'], ['logo.svg', 'logo.svg']])
  if (existsSync(join(ROOT, 'brand', src))) writeFileSync(join(DIST, dst), readFileSync(join(ROOT, 'brand', src)));
// self-hosted fonts (Figtree + Bricolage Grotesque, SIL Open Font License)
if (existsSync(join(ROOT, 'fonts'))) cpSync(join(ROOT, 'fonts'), join(DIST, 'fonts'), { recursive: true, filter: f => !/\.txt$/.test(f) });
// small scripts loaded only when needed (QR code for 2-step verification)
if (existsSync(join(ROOT, 'js'))) cpSync(join(ROOT, 'js'), join(DIST, 'js'), { recursive: true });
if (existsSync(join(ROOT, 'img', 'svh.json'))) writeFileSync(join(DIST, 'img', 'svh.json'), readFileSync(join(ROOT, 'img', 'svh.json')));
for (const d of ['bh', 'hist']) if (existsSync(join(ROOT, 'img', d))) cpSync(join(ROOT, 'img', d), join(DIST, 'img', d), { recursive: true, filter: f => !/\/_[^/]*$/.test(f) });
log(`${Object.keys(mm2.items).length} item images written, plus BHOPP pictures and history`);

// 3) serve dist locally (every unknown path gets the shell, like the live host) and render each page
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.xml': 'application/xml', '.txt': 'text/plain', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const p = decodeURIComponent(req.url.split('?')[0]);
  const f = join(DIST, p);
  if (p !== '/' && existsSync(f) && statSync(f).isFile()) { res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream' }); return createReadStream(f).pipe(res); }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(readFileSync(join(DIST, 'shell.html')));
}).listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', timezoneId: 'America/New_York' })).newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 200)));
await page.goto(base + '/', { waitUntil: 'load' });
await page.waitForFunction(() => window.__LW && window.__LW.ready(), null, { timeout: 30000 });
await page.waitForTimeout(800);
const routes = await page.evaluate(() => window.__LW.routes());
const urls = [];
for (const r of routes) {
  const path = await page.evaluate(r => { window.__LW.nav(r); return location.pathname; }, r);
  if (urls.includes(path)) continue;
  await page.waitForTimeout(15);
  let out = await page.evaluate(() => {
    const d = document.documentElement.cloneNode(true);
    d.querySelectorAll('#toast,.apanel .alist').forEach(n => { n.innerHTML = ''; n.classList.remove('on'); });
    d.querySelectorAll('#curask,.curm,.apanel').forEach(n => n.classList.remove('on'));
    // live-only widgets: the help button/panel and the branded dropdowns are rebuilt by the script on every visit
    d.querySelectorAll('#hlp,#hlpBtn,.fs-btn,.fs-pop').forEach(n => n.remove());
    d.querySelectorAll('#hlInline').forEach(n => { n.innerHTML = ''; });
    d.querySelectorAll('select[data-fs]').forEach(n => { n.removeAttribute('data-fs'); n.classList.remove('fs-native'); n.removeAttribute('aria-hidden'); n.removeAttribute('tabindex'); if (!n.className) n.removeAttribute('class'); });
    d.querySelector('body').classList.remove('hl-open');
    d.removeAttribute('data-theme');
    return '<!DOCTYPE html>\n' + d.outerHTML;
  });
  out = out.replace(/<script src="\/assets\/[^"]+" defer=""><\/script>/, `<script src="/assets/${jsName}" defer></script>`);
  const file = join(DIST, path, 'index.html');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, out);
  urls.push(path);
}
log(`${urls.length} pages rendered${errors.length ? `, ${errors.length} page errors: ${errors.slice(0, 3).join(' | ')}` : ''}`);

// 404 page, sitemap, robots
await page.evaluate(() => { history.pushState({}, '', '/this-page-does-not-exist/'); window.dispatchEvent(new PopStateEvent('popstate')); });
await page.waitForTimeout(50);
writeFileSync(join(DIST, '404.html'), '<!DOCTYPE html>\n' + (await page.evaluate(() => document.documentElement.outerHTML)));
await browser.close(); server.close();
rmSync(join(DIST, 'shell.html'));

const prices = JSON.parse(readFileSync(join(ROOT, 'img', 'prices.json'), 'utf8'));
const lastmod = (prices.updated || new Date().toISOString()).slice(0, 10);
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
writeFileSync(join(DIST, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.filter(u => u !== '/claim/').map(u => `<url><loc>${esc(SITE + u)}</loc><lastmod>${lastmod}</lastmod><changefreq>${u.split('/').length > 3 ? 'hourly' : 'daily'}</changefreq></url>`).join('\n') + '\n</urlset>\n');
// the delivery-bot program sellers download from their dashboard (assisted driver only)
try {
  const tmp = join(DIST, '..', '.botzip', 'lootwyn-bot'); rmSync(join(tmp, '..'), { recursive: true, force: true }); mkdirSync(join(tmp, 'drivers'), { recursive: true });
  for (const f of ['bot.mjs', 'package.json', 'bot.config.example.json', 'README.md']) cpSync(join(ROOT, 'bot', f), join(tmp, f));
  for (const f of ['assisted.mjs', 'README.md']) cpSync(join(ROOT, 'bot', 'drivers', f), join(tmp, 'drivers', f));
  writeFileSync(join(tmp, 'start.bat'), '@echo off\r\ncd /d %~dp0\r\nnode bot.mjs\r\npause\r\n');
  mkdirSync(join(DIST, 'downloads'), { recursive: true });
  execFileSync('zip', ['-qr', join(DIST, 'downloads', 'lootwyn-bot.zip'), 'lootwyn-bot'], { cwd: join(tmp, '..') });
} catch (e) { console.log('bot zip skipped:', e.message); }

if (/workers\.dev/.test(SITE)) writeFileSync(join(DIST, 'robots.txt'), 'User-agent: *\nDisallow: /\n');   // test address: keep it out of Google until lootwyn.gg is live
else writeFileSync(join(DIST, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /cart/\nDisallow: /orders/\nDisallow: /wallet/\nDisallow: /claim/\n\nSitemap: ${SITE}/sitemap.xml\n`);
log(`sitemap.xml with ${urls.length} addresses for ${SITE}`);
if (errors.length) process.exitCode = 1;
