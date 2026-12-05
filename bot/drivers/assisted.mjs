// Assisted driver: Lootwyn does the queue, the buyer page, retries and stock; a person at this PC does
// the in-game part (the same thing BHOPP sellers do by hand), with one key per step.
//
//   J  buyer is in the server / friend request accepted   → buyer sees "meeting"
//   T  trade request sent                                  → buyer sees "accept the trade"
//   D  trade accepted — on a big order (more than 4 different items) this moves to the next trade;
//      after the last one the order is delivered and stock goes down
//   F  failed (buyer didn't show, declined…)               → back to the queue / another bot
//   P  pause / resume taking new orders
import readline from 'node:readline';

export async function createDriver({ cfg, onPause }) {
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  let waiter = null, paused = false;
  process.stdin.on('keypress', (s, k) => {
    if (k && k.ctrl && k.name === 'c') process.emit('SIGINT');
    const key = (k && k.name || '').toLowerCase();
    if (key === 'p' && !waiter) { paused = !paused; console.log(paused ? 'Paused — no new orders.' : 'Resumed.'); onPause(paused); return; }
    if (waiter && 'jtdf'.includes(key)) { const w = waiter; waiter = null; w(key); }
  });
  const next = () => new Promise(r => { waiter = r; });
  const ding = () => cfg.sound !== false && process.stdout.write('\x07');
  console.log('Keys: J joined · T trade sent · D delivered · F failed · P pause');

  return {
    async deliver(order, report) {
      ding();
      const line = '─'.repeat(56), trades = order.trades && order.trades.length ? order.trades : [order.items];
      let k = Math.min(order.tradesDone || 0, trades.length - 1);
      console.log(`\n${line}\nNEW ORDER ${order.id}\n  to:   ${order.robloxUser}` +
        `${order.robloxId ? `  (roblox.com/users/${order.robloxId}/profile)` : ''}\n  how:  ${order.method === 'friend' ? 'they send YOU a friend request, then join you' : 'they join your private server'}`);
      trades.forEach((t, n) => console.log(`  trade ${n + 1}${n < k ? ' (done)' : ''}: ${t.map(i => `${i.n} ×${i.q}`).join(', ')}`));
      console.log(`${line}\nDouble-check the username in the trade window matches exactly before sending.`);
      const show = () => trades.length > 1 && console.log(`\n→ Trade ${k + 1} of ${trades.length}: ${trades[k].map(i => `${i.n} ×${i.q}`).join(', ')}  (T sent · D accepted)`);
      show();
      for (;;) {
        const key = await next();
        if (key === 'j') await report('connecting', `${order.robloxUser} is with the bot`);
        else if (key === 't') await report('trading', 'Trade sent — check the items and accept', { trade: k + 1 });
        else if (key === 'd') {
          if (k < trades.length - 1) { await report('trade_done', '', { trade: k + 1 }); k++; show(); continue; }
          await report('delivered'); console.log('Done. Waiting for the next order…'); return;
        } else if (key === 'f') {
          const why = await ask('Why did it fail? (Enter for "Buyer didn’t join") ');
          await report('failed', why || 'Buyer didn’t join in time'); return;
        }
      }
    },
  };

  function ask(q) {
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    return new Promise(r => rl.question(q, a => { rl.close(); if (process.stdin.isTTY) process.stdin.setRawMode(true); r(a.trim().slice(0, 200)); }));
  }
}
