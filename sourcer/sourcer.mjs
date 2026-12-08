// sourcer/sourcer.mjs — the BHOPP buying half of the pipeline.
//
// plain words: when lootwyn sells an item it doesn't own yet, this buys it
// from BHOPP and walks the chat with the human seller:
//   1. places the order (cheapest listing)
//   2. chats automatically: says our bot's roblox username, answers the link
//   3. watches for the seller's server link
//   4. hands a join + receive job to the game driver (the same driver that
//      delivers to buyers — one driver, two directions)
//   5. confirms the order on BHOPP so the seller gets their escrow money
//
// every "seller is a human" case has a deadline (the exact ones you pasted:
// seller away, seller slow, seller cancels, support refund):
//   no seller word in 15 min  -> cancel + refund -> re-source next cheapest
//   nothing delivered in 45m  -> cancel + refund -> re-source next cheapest
//   seller cancels mid-chat   -> caught from the order status lines -> refund
//   trade had wrong items     -> bot never confirms -> refund path
//
// Four blocks below are marked `// FILL:` — they need the one-time 10-minute
// capture from sourcer/README.md (the four internet addresses bhopp.com
// calls when a human shops). Everything else is done.
//
// Runs on your own PC. Node 18+, zero installs.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import readline from 'node:readline/promises';

const here = dirname(fileURLToPath(import.meta.url));

// ---------------- deadlines ----------------

const kFirstReplyMs = 15 * 60_000; // seller says anything at all within 15 min
const kDeliverMs = 45 * 60_000; // items in the bot's hands within 45 min of paying
const kPollMs = 5_000;
const kResolveMs = 20_000;

const SHARE_RE = /https:\/\/www\.roblox\.com\/share\?code=[0-9a-f]+&type=server/i;

export class SourcerError extends Error {
  constructor(code, detail) {
    super(detail || code);
    this.code = code;
  }
}

// ---------------- config ----------------

export function loadCfg(path = join(here, 'sourcer.config.json')) {
  if (!existsSync(path))
    throw new SourcerError(
      'no-config',
      'copy sourcer/sourcer.config.example.json to sourcer/sourcer.config.json and fill it in first'
    );
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  cfg.tokenFile = cfg.tokenFile || join(here, 'sourcer.token.txt');
  if (existsSync(cfg.tokenFile)) cfg.token = readFileSync(cfg.tokenFile, 'utf8').trim();
  return cfg;
}

// The site's own pages talk to this API (it's in every saved bhopp page's
// source) and carry a token stored in localStorage under "bhopp.token".
// If the capture shows different headers, adjust here — not in the FILLs.
async function bhoppFetch(cfg, method, url, body) {
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cfg.token ? { authorization: `Bearer ${cfg.token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000), // a hung chat read must not hang the loop
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* some endpoints answer plain text — callers treat null json as "ok, no body" */
  }
  if (!res.ok)
    throw new SourcerError(
      'bhopp-http',
      `${method} ${url} -> ${res.status} ${text.slice(0, 200)}`
    );
  return json;
}

// ======================= THE FOUR FILL BLOCKS ==============================
// How to fill each: sourcer/README.md, "the 10-minute capture".
// In short: Chrome logged into bhopp.com -> F12 -> Network -> Fetch/XHR ->
// buy the cheapest listing once by hand -> every request that matters shows
// up; right-click each -> Copy -> Copy as fetch, and paste the URL + body
// shape into the matching block. The auth token never goes in code — it
// lives in sourcer.token.txt (see README).
// ==========================================================================

// FILL: place an order.
// Expected return: { orderId: string, seller: string, cost: number }
// Example shape once captured:
//   const r = await bhoppFetch(cfg, 'POST',
//     'https://api.sublimelistings.com:5000/orders',
//     { listingId: item.listingId, quantity: qty });
//   return { orderId: String(r.id), seller: r.seller.username, cost: r.total };
export async function placeOrder(cfg, { item, qty }) {
  throw new SourcerError(
    'fill',
    'placeOrder is not filled yet — do the 10-minute capture in sourcer/README.md'
  );
}

// FILL: read the chat of one order.
// Expected return: array of messages, oldest first:
//   [{ from: 'me' | 'seller' | 'system', text: 'hi', at: 1765... }]
// 'system' is the status lines you see in the chat ("Order placed",
// "Order cancelled by the seller", "Support reviewed this order and
// refunded the buyer in full"). If the endpoint only returns raw rows,
// map them here so the rest of this file never changes.
export async function fetchMessages(cfg, orderId) {
  throw new SourcerError('fill', 'fetchMessages is not filled yet — see sourcer/README.md');
}

// FILL: send one chat message on an order.
export async function sendMessage(cfg, orderId, text) {
  throw new SourcerError('fill', 'sendMessage is not filled yet — see sourcer/README.md');
}

// FILL: confirm the order — the button you press when the items arrived.
// This is what releases the seller's escrow money. Only ever called AFTER
// the game driver verified the items are in our inventory.
export async function confirmOrder(cfg, orderId) {
  throw new SourcerError('fill', 'confirmOrder is not filled yet — see sourcer/README.md');
}

// FILL: cancel an order that never arrived / ask for the refund.
// Covers the outcomes you screenshotted: your own cancel button,
// "cancelled by the seller", "support reviewed and refunded". If cancel and
// refund are separate endpoints, do both here.
export async function cancelOrder(cfg, orderId, reason) {
  throw new SourcerError('fill', 'cancelOrder is not filled yet — see sourcer/README.md');
}

// ---------------------------------------------------------------------------
// below this line: done, no filling needed
// ---------------------------------------------------------------------------

const grab = (s, re) => {
  const m = String(s).match(re);
  return m ? m[1] : null;
};

// roblox.com/share?code=…&type=Server -> { placeId, jobId }.
// Works right now with zero FILLs:  node sourcer.mjs resolve "<link>"
export async function resolveShareLink(url) {
  let res;
  try {
    res = await fetch(url, {
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(kResolveMs), // never let one link hang the loop
    });
  } catch (e) {
    throw new SourcerError('link-dead', `could not reach ${url} (${e.message})`);
  }
  const placeId =
    grab(res.url, /placeId=(\d+)/i) || grab(res.url, /roblox\.com\/games\/(\d+)\//i);
  const jobId = grab(res.url, /gameInstanceId=([0-9a-f-]{16,})/i);
  if (placeId && jobId) return { placeId: Number(placeId), jobId };

  // some share pages render a Join button instead of redirecting — scan the page
  const body = await res.text();
  const p2 =
    grab(body, /"placeId"\s*:\s*"?(\d+)/) ||
    grab(body, /placeId=(\d+)/) ||
    grab(body, /roblox\.com\/games\/(\d+)\//);
  const j2 =
    grab(body, /gameInstanceId=([0-9a-f-]{16,})/) ||
    grab(body, /"gameInstanceId"\s*:\s*"?([0-9a-f-]{16,})/);
  if (p2 && j2) return { placeId: Number(p2), jobId: j2 };

  throw new SourcerError(
    'link-parse',
    'could not read placeId/jobId from that link — open it once in a browser, wait for it to load, and paste the address bar URL here'
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withTimeout(promise, ms, code, why) {
  let t;
  try {
    return await Promise.race([
      promise,
      new Promise((_, rej) => {
        t = setTimeout(() => rej(new SourcerError(code, why || 'timed out')), ms);
      }),
    ]);
  } finally {
    clearTimeout(t);
  }
}

// The whole purchase, start to finish, every deadline enforced.
//
// onJob(job) receives, in order:
//   { kind: 'join',  placeId, jobId }  — join the seller's server
//   { kind: 'trade', mode: 'receive', id, with, items, of }  — accept + verify
// (bot.mjs wires onJob to the game driver; the CLI dry-run asks you to do
// it by hand and press Enter.)
//
// report(stage, detail) gets human-readable progress lines.
export async function buyAndReceive(cfg, { item, qty, botUser, onJob, report = () => {} }) {
  if (!cfg.token)
    throw new SourcerError(
      'no-token',
      'no bhopp token found — put it in sourcer.token.txt (sourcer/README.md shows where)'
    );
  const endsAt = Date.now() + (cfg.deliverWindowMs || kDeliverMs);
  const firstBy = Date.now() + (cfg.firstReplyMs || kFirstReplyMs);
  const pollMs = cfg.pollMs || kPollMs;

  const giveUp = async (code, why) => {
    report('failed', `${why} — cancelling and asking for the money back`);
    try {
      await withTimeout(cancelOrder(cfg, order.orderId, why), kResolveMs, 'cancel-timeout');
    } catch {
      /* BHOPP support / auto-refund still covers us — the money is escrowed */
    }
    throw new SourcerError(code, why);
  };

  report('placing', `${qty} x ${item}`);
  const order = await placeOrder(cfg, { item, qty });
  report('placed', `order ${order.orderId} from ${order.seller}, $${order.cost}`);

  await sendMessage(
    cfg,
    order.orderId,
    `hi! my roblox username is ${botUser} — ready whenever you are`
  );

  // chat loop: wait for the seller's server link, bail on every failure case
  let server = null;
  let askedAgain = false;
  while (Date.now() < endsAt) {
    await sleep(pollMs);
    let msgs;
    try {
      msgs = await fetchMessages(cfg, order.orderId);
    } catch (e) {
      report('retry', 'chat read failed, trying again: ' + e.message);
      continue;
    }

    // status lines: seller cancelled / support refunded
    const sys = (msgs || []).find(
      (m) => m.from === 'system' && /cancel|refund|dispute/i.test(m.text || '')
    );
    if (sys) return giveUp('seller-cancelled', 'BHOPP says: ' + sys.text);

    const linkMsg = (msgs || []).find((m) => m.from === 'seller' && SHARE_RE.test(m.text || ''));
    if (linkMsg) {
      try {
        server = await withTimeout(
          resolveShareLink(SHARE_RE.exec(linkMsg.text)[0]),
          kResolveMs,
          'link-dead',
          'the seller link did not open'
        );
        break;
      } catch (e) {
        if (!askedAgain) {
          askedAgain = true;
          report('retry', e.message + ' — asking the seller for a fresh link');
          await sendMessage(cfg, order.orderId, 'the link did not open for me — could you send it again?');
        }
      }
      continue;
    }

    if (Date.now() > firstBy && !(msgs || []).some((m) => m.from === 'seller'))
      return giveUp('seller-silent', 'seller said nothing for 15 minutes');
  }
  if (!server) return giveUp('seller-slow', 'no working server link before the deadline');

  report('joining', `seller's server ${server.jobId}`);
  await onJob({ kind: 'join', placeId: server.placeId, jobId: server.jobId });

  report('receiving', `waiting for ${order.seller}'s trade`);
  try {
    await onJob({
      kind: 'trade',
      mode: 'receive',
      id: order.orderId,
      with: order.seller,
      items: [{ k: item, q: qty }], // bot.mjs translates to the driver's item shape when wired
      of: qty,
      waitPlayer: order.seller,
      limit: qty,
    });
  } catch (e) {
    // never confirm an order for items we did not verify in inventory
    return giveUp('bad-trade', 'the trade did not check out: ' + (e.message || e));
  }

  report('confirming', 'telling BHOPP the items arrived');
  await confirmOrder(cfg, order.orderId);
  return { ok: true, orderId: order.orderId, seller: order.seller, cost: order.cost };
}

// ---------------- CLI ----------------
const isMain =
  process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\\/g, '/');
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (cmd === 'resolve') {
      const r = await resolveShareLink(rest[0]);
      console.log('placeId:', r.placeId);
      console.log('jobId:  ', r.jobId);
    } else if (cmd === 'watch') {
      const cfg = loadCfg();
      console.log(`watching chat of order ${rest[0]} — Ctrl+C to stop`);
      let seen = 0;
      for (;;) {
        const msgs = (await fetchMessages(cfg, rest[0])) || [];
        if (msgs.length >= seen) {
          for (const m of msgs.slice(seen))
            console.log(`${new Date().toLocaleTimeString()}  ${m.from}: ${m.text}`);
        } else {
          seen = 0; // snapshot shrank (short window) — start the printover
        }
        seen = msgs.length;
        await sleep(kPollMs);
      }
    } else if (cmd === 'buy') {
      const cfg = loadCfg();
      const item = rest[0];
      const qty = Number(rest[1] || 1);
      const r = await buyAndReceive(cfg, {
        item,
        qty,
        botUser: cfg.botUser,
        onJob: async (job) => {
          console.log('\ngame job:', JSON.stringify(job));
          if (job.kind === 'join') {
            await rl.question('join that server now (open the link from the chat), then press Enter...');
          } else {
            await rl.question('do the trade by hand and check your items, then press Enter...');
          }
        },
        report: (stage, detail) => console.log(`[${stage}] ${detail}`),
      });
      console.log('done:', JSON.stringify(r));
    } else {
      console.log(`usage:
  node sourcer.mjs resolve "<share-link>"   works right now, no setup
  node sourcer.mjs watch <order-id>         live chat view (needs the FILLs)
  node sourcer.mjs buy <item> <qty>         dry run: auto-chat + you trade by
                                            hand + it confirms (needs the FILLs)`);
    }
  } catch (e) {
    console.error(e.code ? `[${e.code}] ${e.message}` : e);
    process.exit(1);
  } finally {
    rl.close();
  }
}
