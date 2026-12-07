// Lootwyn delivery bot — one copy per Roblox delivery account, on the PC/VPS where that account plays.
//
//   node bot.mjs
//
// Every 10 seconds it tells Lootwyn it is online (and its private-server link). When Lootwyn assigns it
// an order, the driver delivers it and reports each step: connecting → trading → delivered / failed.
// The buyer's claim page updates live from those reports. If this program stops, Lootwyn notices within
// ~3 minutes and gives the order to another bot.
//
// It never needs the buyer's password or cookies — only their Roblox username.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const cfgFile = join(HERE, 'bot.config.json');
if (!existsSync(cfgFile)) { console.error('Copy bot.config.example.json to bot.config.json and fill it in first.'); process.exit(1); }
const CFG = JSON.parse(readFileSync(cfgFile, 'utf8'));
if (!/^[a-f0-9]{64}$/.test(CFG.token || '')) { console.error('bot.config.json: "token" must be the 64-character token from the Deliveries page.'); process.exit(1); }
const SITE = String(CFG.site || '').replace(/\/+$/, '');

// stock.json (optional): [{ "k": "mm2-godlies-harvester", "n": "Harvester", "q": 8 }, …] — sent on start so
// the dashboard matches what this account really holds. Leave it out to manage stock on the website.
const stockFile = join(HERE, 'stock.json');
const readStock = () => existsSync(stockFile) ? JSON.parse(readFileSync(stockFile, 'utf8')) : null;

async function call(path, body) {
  const r = await fetch(SITE + path, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + CFG.token },
    body: JSON.stringify(body || {}), signal: AbortSignal.timeout(15000),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
  return d;
}

const driverName = CFG.driver || 'assisted';
const { createDriver } = await import(`./drivers/${driverName.replace(/[^a-z0-9-]/gi, '')}.mjs`);
let paused = false, working = null, first = true;
const driver = await createDriver({ cfg: CFG, onPause: v => { paused = v; beat(); } });

const report = (order, status, msg, extra) => call('/api/bot/progress', { order: order.id, status, msg, ...extra })
  .then(() => console.log(`  → ${status}${msg ? ': ' + msg : ''}`))
  .catch(e => console.log(`  ! couldn't report ${status}: ${e.message}`));

async function beat() {
  try {
    const body = { state: paused ? 'paused' : 'online', serverLink: CFG.serverLink };
    if (first) { const s = readStock(); if (s) body.inventory = s; }
    const d = await call('/api/bot/heartbeat', body);
    if (first) { console.log(`Connected as ${d.bot.user}. ${paused ? 'Paused.' : 'Waiting for orders…'}`); first = false; }
    driver.setBot?.(d.bot.user); // tell the driver which Roblox account it serves (potassium.mjs uses this)
    if (d.order && !working) {
      working = d.order.id;
      driver.deliver(d.order, (status, msg, extra) => report(d.order, status, msg, extra))
        .catch(e => report(d.order, 'failed', e.message))
        .finally(() => { working = null; setTimeout(beat, 500); });
    }
  } catch (e) { console.log(`! ${new Date().toLocaleTimeString()} can't reach Lootwyn: ${e.message} (retrying)`); }
}
beat(); setInterval(beat, 10000);
process.on('SIGINT', () => { console.log('\nStopped. Any order in progress goes back to the queue in a few minutes.'); process.exit(0); });
