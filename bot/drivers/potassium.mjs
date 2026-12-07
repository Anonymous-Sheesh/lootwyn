// Potassium driver — fully automatic in-game delivery. No keys, no person.
//
// The website side is untouched: bot.mjs still calls deliver(order, report) and
// gets the same connecting / trading / trade_done / delivered / failed reports,
// so the queue, the buyer's page, retries and "Needs a person" all keep working.
// The in-game half is lw-driver.lua (drop it into Potassium's auto-execute
// folder): it finds this daemon on localhost and does the trade inside Roblox.
//
// One copy of the bot folder per Roblox account. To run several accounts on one
// PC (Potassium multi-instance), give each copy its own "listen" port in
// bot.config.json (8765, 8766, …) — each game client scans ports 8765–8774 and
// locks onto the daemon that answers for its own username. bot.mjs tells this
// driver the username after the first heartbeat (or pin it with "botUser").
//
// Localhost endpoints this daemon serves:
//   GET  /hello?bot=NAME       → {"ok":true} when this daemon serves NAME
//   GET  /next?bot=NAME&seq=N  → the current job when it changed, else 204
//   POST /event                → progress from the game:
//        { type: "state", status: "connecting" | "trading", msg }
//        { type: "trade_done", trade }  { type: "failed", msg }  { type: "log", msg }
// A job is one of:
//   { seq, kind: "trade", mode: "send" | "receive", with, items: [{k,n,q}], trade, of, waitPlayer, limit }
//   { seq, kind: "join", placeId, jobId }        ← for the BHOPP sourcer (receiving stock)

import http from 'node:http';

// ── tuning ────────────────────────────────────────────────────────────────────────
const kBuyerJoinMs  = 10 * 60_000;  // buyer must appear in the server within 10 min
const kTradeMs      = 8 * 60_000;   // one trade must finish within 8 min
const kClientDeadMs = 30_000;       // game silent this long = client gone

export async function createDriver({ cfg }) {
  const PORT = Number.isInteger(+cfg.listen) && +cfg.listen > 0 ? +cfg.listen : 8765;
  let botName = cfg.botUser || '';  // filled by bot.mjs after the first heartbeat
  let job = null;
  let seqCounter = (Date.now() / 1000) | 0;  // survives restarts: never collides with what the game remembers
  let lastPoll = 0;
  const q = [];                    // events from the game, in order
  let wake = null;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const ok = body => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body || { ok: true })); };
    const no = code => { res.writeHead(code, { 'content-type': 'application/json' }); res.end('{"ok":false}'); };

    if (u.pathname === '/hello')
      return botName && u.searchParams.get('bot') === botName ? ok() : no(404);

    if (u.pathname === '/next') {
      if (!botName || u.searchParams.get('bot') !== botName) return no(404);
      lastPoll = Date.now();
      if (job && +u.searchParams.get('seq') !== job.seq) return ok(job);
      res.writeHead(204); return res.end();               // nothing new
    }

    if (u.pathname === '/event' && req.method === 'POST') {
      let b = '';
      req.on('data', c => b += c);
      return req.on('end', () => {
        let ev; try { ev = JSON.parse(b || '{}'); } catch { return no(400); }
        if (ev.type === 'log') console.log('  [game]', ev.msg || '');
        else if (ev.type) { q.push(ev); if (wake) { const w = wake; wake = null; w(); } }
        return ok();
      });
    }
    return no(404);
  });
  await new Promise((res, rej) => { server.once('error', rej); server.listen(PORT, '127.0.0.1', res); });
  console.log(`Potassium driver: listening on 127.0.0.1:${PORT}` +
    (botName ? ` for ${botName}.` : ' — waiting for the first heartbeat to learn the bot\'s name.'));

  const waitEvent = ms => new Promise((resolve, reject) => {
    const t = setTimeout(() => { wake = null; reject(new Error('timed out')); }, ms);
    const step = () => { if (q.length) { clearTimeout(t); wake = null; resolve(q.shift()); } else wake = step; };
    step();
  });

  return {
    setBot(name) { if (name) { botName = String(name); console.log(`Game clients: I serve ${botName}.`); } },

    async deliver(order, report) {
      const trades = order.trades && order.trades.length ? order.trades : [order.items];
      let k = Math.min(order.tradesDone || 0, trades.length - 1);
      const line = '─'.repeat(56);
      console.log(`\n${line}\nAUTO ORDER ${order.id} → ${order.robloxUser}` +
        `${order.robloxId ? `  (roblox.com/users/${order.robloxId}/profile)` : ''}\n` +
        trades.map((t, n) => `  trade ${n + 1}${n < k ? ' (done)' : ''}: ${t.map(i => `${i.n} ×${i.q}`).join(', ')}`).join('\n') + `\n${line}`);

      // the game client must be polling before we accept the order
      if (Date.now() - lastPoll > kClientDeadMs) {
        await new Promise(r => setTimeout(r, 5000));
        if (Date.now() - lastPoll > kClientDeadMs) {
          await report('failed', 'Bot game client not responding — is Roblox open with lw-driver.lua loaded?');
          return;
        }
      }
      q.length = 0;  // nothing older than this order

      for (;;) {
        job = { seq: ++seqCounter, kind: 'trade', mode: 'send', id: order.id, with: order.robloxUser,
                items: trades[k], trade: k + 1, of: trades.length, waitPlayer: kBuyerJoinMs, limit: kTradeMs };
        let ev;
        try { ev = await waitEvent(kBuyerJoinMs + kTradeMs); }
        catch { job = null; await report('failed', 'Trade timed out'); return; }
        if (ev.id && order.id && ev.id !== order.id) continue;   // stale event from an earlier order

        if (ev.type === 'state' && ev.status === 'connecting') await report('connecting', ev.msg || '');
        else if (ev.type === 'state' && ev.status === 'trading') await report('trading', ev.msg || 'Trade sent', { trade: k + 1 });
        else if (ev.type === 'trade_done') {
          await report('trade_done', '', { trade: k + 1 });
          if (k < trades.length - 1) { k++; continue; }
          job = null; await report('delivered'); console.log('Delivered. Waiting for the next order…'); return;
        }
        else if (ev.type === 'delivered') { job = null; await report('delivered'); console.log('Delivered. Waiting for the next order…'); return; }
        else if (ev.type === 'failed') { job = null; await report('failed', ev.msg || 'Trade failed'); return; }
        else if (ev.type === 'state') await report(ev.status, ev.msg || '');

        if (Date.now() - lastPoll > kClientDeadMs) {
          job = null; await report('failed', 'Bot game client stopped responding'); return;
        }
      }
    },
  };
}
