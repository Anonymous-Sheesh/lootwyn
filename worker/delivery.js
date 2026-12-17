// Lootwyn delivery: orders, the delivery queue, delivery bots and their stock.
//
//  Buyer      POST /api/claim            order number + email + Roblox username + method  → queued
//             GET  /api/order?id=&email= live status, the bot to meet, private-server link
//  Bot        POST /api/bot/heartbeat    (Bearer token) online/busy, server link → its current order, if any
//             POST /api/bot/progress     connecting | trading | delivered | failed
//  Admin      GET  /api/admin/delivery   everything for the dashboard
//             POST /api/admin/order      create | paid | requeue | assign | delivered | cancel | refunded
//             POST /api/admin/bot        create (returns its token once) | update | token | remove
//             POST /api/admin/stock      set a bot's quantity of one item
//
// A bot never takes an order it doesn't hold stock for. A failed delivery goes back into the queue
// (another bot may take it); after 3 failures it waits for a person ("retry_required").

const MAX_TRIES = 3, BOT_OFFLINE_MS = 90e3, CLAIM_HOLD_MS = 20 * 60e3;
const STATUS = ['payment_pending', 'paid', 'queued', 'bot_assigned', 'connecting', 'trading', 'delivered', 'failed', 'retry_required', 'cancelled', 'refunded'];
const enc = new TextEncoder();
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const tok = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const now = () => Date.now();
const cleanUser = s => String(s || '').trim().replace(/^@/, '');
const okUser = s => /^[A-Za-z0-9_]{3,32}$/.test(s);

// Suspensions climb a ladder; staff can skip to any step (or straight to permanent for the worst cases)
export const LADDER = [[1, '1 day'], [3, '3 days'], [7, '1 week'], [30, '1 month'], [180, '6 months'], [365, '1 year'], [null, 'permanent']];
// the suspension in force right now, if any. Suspended people can still sign in, read the reason and appeal.
export async function strikeOf(env, u) {
  if (!u) return null;
  const s = await env.DB.prepare('SELECT * FROM strikes WHERE user_id=? AND lifted IS NULL AND (until IS NULL OR until>?) ORDER BY created DESC LIMIT 1').bind(u.id, now()).first().catch(() => null);
  if (s) return { level: s.level, label: LADDER[s.level] ? LADDER[s.level][1] : 'permanent', reason: s.reason, until: s.until, held: s.held || 0, release: s.release_at, since: s.created };
  if (u.role === 'banned') return { level: 6, label: 'permanent', reason: 'Recorded before written reasons existed. Ask support and we will put it in writing.', until: null, held: 0, release: null, since: null };
  return null;
}
const suspended = s => json({ error: `Your account is suspended${s.until ? ' until ' + new Date(s.until).toUTCString().slice(5, 16) : ''}, so this is paused. You can still read the reason and appeal from Help.`, code: 'suspended' }, 403);
// pictures people attach in support chats: kept only until the ticket closes (and never more than 30 days)
async function saveFile(env, ticketId, f) {
  if (!f) return null;
  const m = String(f.data || '').match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new Error('Only pictures (PNG, JPG or WebP) can be attached.');
  if (m[2].length > 1500000) throw new Error('That picture is too big. Try a screenshot instead.');
  const r = await env.DB.prepare('INSERT INTO ticket_files(ticket_id,mime,name,size,data,t) VALUES(?,?,?,?,?,?)').bind(ticketId, m[1], String(f.name || 'picture').slice(0, 80), Math.round(m[2].length * .75), m[2], now()).run();
  return r.meta.last_row_id;
}
// a conversation where we replied and then heard nothing for 24 hours closes itself, politely
async function autoClose(env) {
  const old = (await env.DB.prepare("SELECT id FROM tickets WHERE status='waiting' AND updated<? LIMIT 20").bind(now() - 24 * 3600e3).all()).results;
  for (const t of old) await env.DB.batch([
    env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t) VALUES(?,?,?,?,?)').bind(t.id, 'sys', 'Lootwyn', 'Closed automatically after 24 hours without a reply. Start a new conversation any time.', now()),
    env.DB.prepare("UPDATE tickets SET status='closed',unread_user=1,updated=? WHERE id=?").bind(now(), t.id),
    env.DB.prepare('DELETE FROM ticket_files WHERE ticket_id=?').bind(t.id)]);
  await env.DB.prepare('DELETE FROM ticket_files WHERE t<?').bind(now() - 30 * 864e5).run();
  // closed conversations are deleted for everyone 30 days after they close, so support never bloats
  const gone = (await env.DB.prepare("SELECT id FROM tickets WHERE status='closed' AND updated<? LIMIT 200").bind(now() - 30 * 864e5).all()).results;
  if (gone.length) await env.DB.batch(gone.flatMap(t => [env.DB.prepare('DELETE FROM ticket_msgs WHERE ticket_id=?').bind(t.id), env.DB.prepare('DELETE FROM ticket_files WHERE ticket_id=?').bind(t.id), env.DB.prepare('DELETE FROM tickets WHERE id=?').bind(t.id)]));
}
const dropTicket = (env, id) => env.DB.batch([env.DB.prepare('DELETE FROM ticket_msgs WHERE ticket_id=?').bind(id), env.DB.prepare('DELETE FROM ticket_files WHERE ticket_id=?').bind(id), env.DB.prepare('DELETE FROM tickets WHERE id=?').bind(id)]);
const MSGQ = 'SELECT m.who,m.name,m.body,m.t,m.file_id,(f.id IS NOT NULL) file_ok FROM ticket_msgs m LEFT JOIN ticket_files f ON f.id=m.file_id WHERE m.ticket_id=? ORDER BY m.t,m.id';

async function event(env, id, status, who, msg) {
  await env.DB.prepare('INSERT INTO order_events(order_id,t,status,who,msg) VALUES(?,?,?,?,?)').bind(id, now(), status, who, msg || null).run();
}
async function setStatus(env, id, status, who, msg, extra = {}) {
  const sets = ['status=?', 'updated=?'], vals = [status, now()];
  for (const [k, v] of Object.entries(extra)) { sets.push(k + '=?'); vals.push(v); }
  await env.DB.prepare(`UPDATE orders SET ${sets.join(',')} WHERE id=?`).bind(...vals, id).run();
  await event(env, id, status, who, msg);
}
// take traded items off a bot's stock: the trades from index `from` (already-done trades were taken off as they finished)
async function takeStock(env, botId, o, from = 0, to = Infinity) {
  for (const t of tradesFor(items(o)).slice(from, to)) for (const w of t)
    await env.DB.prepare('UPDATE bot_stock SET qty=MAX(0,qty-?) WHERE bot_id=? AND item=?').bind(w.q, botId, w.k).run();
}
async function botLog(env, bot, kind, msg) {
  await env.DB.prepare('INSERT INTO bot_log(bot_id,t,kind,msg) VALUES(?,?,?,?)').bind(bot, now(), kind, msg).run();
}

// Roblox's public user lookup: the name must exist (and not be banned) before we queue anything
async function robloxUser(name) {
  try {
    const r = await fetch('https://users.roblox.com/v1/usernames/users', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ usernames: [name], excludeBannedUsers: true }), signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return { unknown: true };
    const d = (await r.json()).data || [];
    return d[0] ? { id: String(d[0].id), name: d[0].name, display: d[0].displayName } : null;
  } catch (e) { return { unknown: true }; }       // Roblox didn't answer: accept the name, the bot checks in game
}

const items = o => JSON.parse(o.items || '[]');
const noteOf = o => { try { return JSON.parse(o.note || '{}') || {}; } catch (e) { return {}; } };
// MM2's trade window holds 4 different items per side (any number of copies each), so a big order is
// split into several trades, all from the same bot: [[{k,n,q}…up to 4], …]
export const TRADE_SLOTS = 4;
export function tradesFor(list) {
  const m = new Map();
  for (const w of list) { const x = m.get(w.k); if (x) x.q += w.q; else m.set(w.k, { k: w.k, n: w.n, q: w.q }); }
  const all = [...m.values()], out = [];
  for (let i = 0; i < all.length; i += TRADE_SLOTS) out.push(all.slice(i, i + TRADE_SLOTS));
  return out;
}
const newId = () => 'LW-' + tok(4).toUpperCase().replace(/(.{4})/, '$1-');

// the bot (online, enabled, free) that holds every item of the order, least busy first
async function pickBot(env, order) {
  const want = tradesFor(items(order)).slice(noteOf(order).td || 0).flat();
  const bots = (await env.DB.prepare(`SELECT * FROM bots WHERE enabled=1 AND owner_id IS NULL AND state='online' AND current_order IS NULL AND last_seen>? ORDER BY delivered ASC`).bind(now() - BOT_OFFLINE_MS).all()).results;
  for (const b of bots) {
    const st = (await env.DB.prepare('SELECT item,qty FROM bot_stock WHERE bot_id=?').bind(b.id).all()).results;
    const has = Object.fromEntries(st.map(s => [s.item, s.qty]));
    if (want.every(w => (has[w.k] || 0) >= w.q)) return b;
  }
  return null;
}
async function assign(env, order, bot, who) {
  // take the order only if it is still queued and the bot is still free (two bots can't grab one order)
  const r = await env.DB.prepare(`UPDATE orders SET status='bot_assigned',bot_id=?,updated=? WHERE id=? AND status='queued'`).bind(bot.id, now(), order.id).run();
  if (!r.meta.changes) return false;
  const b = await env.DB.prepare('UPDATE bots SET current_order=?,state=? WHERE id=? AND current_order IS NULL').bind(order.id, 'busy', bot.id).run();
  if (!b.meta.changes) { await env.DB.prepare(`UPDATE orders SET status='queued',bot_id=NULL WHERE id=?`).bind(order.id).run(); return false; }
  await event(env, order.id, 'bot_assigned', who, `Delivery bot ${bot.roblox_user} is on it`);
  await botLog(env, bot.id, 'assigned', order.id);
  return true;
}
// hand queued orders to free bots, oldest order first
async function dispatch(env) {
  const q = (await env.DB.prepare(`SELECT * FROM orders WHERE status='queued' ORDER BY created ASC LIMIT 20`).all()).results;
  for (const o of q) { const b = await pickBot(env, o); if (b) await assign(env, o, b, 'system'); }
  // a bot that went silent mid-delivery hands its order back
  const gone = (await env.DB.prepare(`SELECT * FROM bots WHERE current_order IS NOT NULL AND last_seen<?`).bind(now() - BOT_OFFLINE_MS * 2).all()).results;
  for (const b of gone) await failed(env, b, b.current_order, 'The delivery bot disconnected', 'system');
}
async function failed(env, bot, orderId, why, who) {
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(orderId).first();
  await env.DB.prepare(`UPDATE bots SET current_order=NULL,state=CASE WHEN state='busy' THEN 'online' ELSE state END,failed=failed+1 WHERE id=?`).bind(bot.id).run();
  await botLog(env, bot.id, 'failed', `${orderId}: ${why}`);
  if (!o || !['bot_assigned', 'connecting', 'trading'].includes(o.status)) return;
  const tries = o.attempts + 1;
  if (tries >= MAX_TRIES) await setStatus(env, o.id, 'retry_required', who, `${why}. A person will finish this delivery.`, { attempts: tries, bot_id: null });
  else await setStatus(env, o.id, 'queued', who, `${why}. Trying again (attempt ${tries + 1} of ${MAX_TRIES}).`, { attempts: tries, bot_id: null });
}

// one step of a delivery, from a bot program (who='bot:…') or an admin driving a bot from the website
async function progress(env, ctx, bot, body, who) {
  const id = String(body.order || ''), st = String(body.status || ''), msg = String(body.msg || '').slice(0, 300);
  if (id !== bot.current_order) return json({ error: 'That order is not assigned to this bot' }, 409);
  if (st === 'connecting') { await setStatus(env, id, 'connecting', who, msg || `${bot.roblox_user} is waiting for you in game`); await botLog(env, bot.id, 'connecting', id); }
  else if (st === 'trading' || st === 'trade_done') {
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first(), n = noteOf(o), total = tradesFor(items(o)).length;
    const k = Math.max(1, Math.min(total, Math.floor(+body.trade) || (n.td || 0) + 1)), of = total > 1 ? ` (trade ${k} of ${total})` : '';
    if (st === 'trading') { n.ts = k; await setStatus(env, id, 'trading', who, (msg || 'Trade sent — check the items and accept') + of, { note: JSON.stringify(n) }); await botLog(env, bot.id, 'trading', id + of); }
    else {
      if (k > (n.td || 0)) await takeStock(env, bot.id, o, n.td || 0, k);
      n.td = Math.max(n.td || 0, k);
      await setStatus(env, id, 'trading', who, `Trade ${k} of ${total} accepted${k < total ? ' — next trade coming' : ''}`, { note: JSON.stringify(n) });
      await botLog(env, bot.id, 'trade_done', `${id} ${k}/${total}`);
    }
  }
  else if (st === 'delivered') {
    const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();
    await takeStock(env, bot.id, o, noteOf(o).td || 0);
    await env.DB.prepare(`UPDATE bots SET current_order=NULL,state='online',delivered=delivered+1 WHERE id=?`).bind(bot.id).run();
    await setStatus(env, id, 'delivered', who, msg || 'Trade completed — items delivered');
    await botLog(env, bot.id, 'delivered', id);
    await dispatch(env);
  } else if (st === 'failed') { await failed(env, bot, id, msg || 'The trade didn’t go through', who); await dispatch(env); }
  else return json({ error: 'Unknown status' }, 400);
  return json({ ok: true });
}

// what the buyer may see: no other buyer's data, no bot tokens
async function publicOrder(env, o) {
  const ev = (await env.DB.prepare('SELECT t,status,msg FROM order_events WHERE order_id=? ORDER BY t ASC,id ASC').bind(o.id).all()).results;
  let bot = null;
  if (o.bot_id && ['bot_assigned', 'connecting', 'trading'].includes(o.status)) {
    const b = await env.DB.prepare('SELECT roblox_user,roblox_id,server_link,state,last_seen FROM bots WHERE id=?').bind(o.bot_id).first();
    if (b) bot = { user: b.roblox_user, id: b.roblox_id, link: o.method === 'server' ? b.server_link : null, online: now() - (b.last_seen || 0) < BOT_OFFLINE_MS };
  }
  const ahead = o.status === 'queued' ? (await env.DB.prepare(`SELECT COUNT(*) n FROM orders WHERE status='queued' AND created<?`).bind(o.created).first()).n : 0;
  const tr = tradesFor(items(o)), n = noteOf(o);
  return { id: o.id, status: o.status, items: items(o), trades: tr, tradesDone: o.status === 'delivered' ? tr.length : Math.min(n.td || 0, tr.length), tradeSent: n.ts || 0, total: o.total, robloxUser: o.roblox_user, method: o.method, created: o.created, updated: o.updated, attempts: o.attempts, ahead, bot, events: ev };
}

async function findOrder(env, id, email, c) {
  c = String(c || '');
  if (/^[a-f0-9]{32}$/.test(c)) return env.DB.prepare('SELECT * FROM orders WHERE claim_token=?').bind(c).first();   // the one-click claim link
  id = String(id || '').trim().toUpperCase(); email = String(email || '').trim().toLowerCase();
  if (!/^LW-[0-9A-F]{4}-[0-9A-F]{4}$/.test(id) || !email) return null;
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(id).first();
  return o && o.email === email ? o : null;          // same answer for "no such order" and "wrong email"
}

async function botAuth(req, env) {
  const t = ((req.headers.get('authorization') || '').match(/^Bearer ([a-f0-9]{64})$/) || [])[1];
  if (!t) return null;
  return env.DB.prepare('SELECT * FROM bots WHERE token_hash=? AND enabled=1').bind(await sha(t)).first();
}

export async function delivery(req, env, url, ctx, me, limited) {
  const path = url.pathname, ip = req.headers.get('cf-connecting-ip') || 'x';
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};

  // ---------- delivery bots (the program on the Windows machines) ----------
  if (path.startsWith('/api/bot/')) {
    const bot = await botAuth(req, env);
    if (!bot) return json({ error: 'Unknown bot token' }, 401);
    if (path === '/api/bot/heartbeat') {
      const state = ['online', 'paused'].includes(body.state) ? body.state : 'online';
      const link = typeof body.serverLink === 'string' && /^https:\/\/www\.roblox\.com\/(share\?code=[a-f0-9]+&type=Server|games\/\d+[^\s"<>]*privateServerLinkCode=\w+)/.test(body.serverLink) ? body.serverLink : bot.server_link;
      const keep = bot.current_order ? 'busy' : state;
      await env.DB.prepare('UPDATE bots SET last_seen=?,state=?,server_link=? WHERE id=?').bind(now(), keep, link, bot.id).run();
      if (bot.state === 'offline') await botLog(env, bot.id, 'online', 'connected');
      if (Array.isArray(body.inventory)) {                     // the bot reports what it really holds
        for (const s of body.inventory.slice(0, 500)) {
          if (!s || typeof s.k !== 'string' || !(s.q >= 0)) continue;
          await env.DB.prepare('INSERT INTO bot_stock(bot_id,item,name,qty) VALUES(?,?,?,?) ON CONFLICT(bot_id,item) DO UPDATE SET qty=excluded.qty,name=excluded.name').bind(bot.id, s.k.slice(0, 80), String(s.n || s.k).slice(0, 80), Math.floor(s.q)).run();
        }
      }
      ctx.waitUntil(dispatch(env));
      const o = bot.current_order ? await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(bot.current_order).first() : null;
      return json({ ok: true, bot: { id: bot.id, user: bot.roblox_user }, order: o ? { id: o.id, status: o.status, items: items(o), trades: tradesFor(items(o)), tradesDone: noteOf(o).td || 0, robloxUser: o.roblox_user, robloxId: noteOf(o).rid || null, method: o.method } : null });
    }
    if (path === '/api/bot/progress') return progress(env, ctx, bot, body, 'bot:' + bot.id);
    return json({ error: 'Not found' }, 404);
  }

  // ---------- buyers ----------
  if (path === '/api/order' && req.method === 'GET') {
    if (await limited(env, 'order:' + ip, 120, 600e3)) return json({ error: 'Too many lookups. Wait a few minutes.' }, 429);
    const o = await findOrder(env, url.searchParams.get('id'), url.searchParams.get('email'), url.searchParams.get('c'));
    if (!o) return json({ error: 'We couldn’t find an order with that number and email.' }, 404);
    return json({ order: await publicOrder(env, o) });
  }
  if (path === '/api/claim' && req.method === 'POST') {
    if (await limited(env, 'claim:' + ip, 20, 600e3)) return json({ error: 'Too many tries. Wait 10 minutes.' }, 429);
    const o = await findOrder(env, body.id, body.email, body.c);
    if (!o) return json({ error: 'We couldn’t find an order with that number and email.' }, 404);
    if (o.status === 'payment_pending') return json({ error: 'This order hasn’t been paid yet.' }, 409);
    if (!['paid', 'queued', 'retry_required'].includes(o.status)) return json({ order: await publicOrder(env, o) });   // already under way
    const name = cleanUser(body.robloxUser), method = body.method === 'friend' ? 'friend' : 'server';
    if (!okUser(name)) return json({ error: 'Roblox usernames are 3–32 letters, numbers or underscores (not your display name).' }, 400);
    const ru = await robloxUser(name);
    if (!ru) return json({ error: `Roblox has no account called “${name}”. Check the spelling — it’s your username, not your display name.` }, 400);
    const real = ru.name || name, note = JSON.stringify({ rid: ru.id || null, display: ru.display || null });
    await setStatus(env, o.id, 'queued', 'buyer', `Delivery to ${real} (${method === 'friend' ? 'add the bot as a friend' : 'join the bot’s private server'})`, { roblox_user: real, method, note });
    await dispatch(env);
    const fresh = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(o.id).first();
    return json({ order: await publicOrder(env, fresh), roblox: ru.unknown ? null : ru });
  }
  if (path === '/api/settings' && req.method === 'GET') {
    const r = (await env.DB.prepare('SELECT key,value FROM settings').all()).results;
    return Response.json(Object.fromEntries(r.map(x => [x.key, JSON.parse(x.value)])), { headers: { 'cache-control': 'public, max-age=20' } });
  }
  if (path === '/api/my-orders' && req.method === 'GET') {
    const u = await me(req, env); if (!u) return json({ orders: [] });
    const r = (await env.DB.prepare('SELECT * FROM orders WHERE user_id=? OR email=? ORDER BY created DESC LIMIT 50').bind(u.id, u.email).all()).results;
    return json({ orders: r.map(o => ({ id: o.id, status: o.status, items: items(o), total: o.total, created: o.created, email: o.email })) });
  }

  // ---------- profiles: a picture and a short bio for everyone; public page /profile/?id= ----------
  if (path === '/api/profile') {
    const u = await me(req, env); if (!u) return json({ error: 'Sign in first.' }, 401);
    const cur = await env.DB.prepare('SELECT bio,avatar,updated FROM profiles WHERE user_id=?').bind(u.id).first();
    if (req.method === 'GET') return json({ bio: cur && cur.bio || '', avatar: cur && cur.avatar ? `/api/avatar/${u.id}?v=${cur.updated}` : null });
    { const sus = await strikeOf(env, u); if (sus) return suspended(sus); }
    if (await limited(env, 'pf:' + u.id, 40, 3600e3)) return json({ error: 'Too many changes in a row. Try again in a while.' }, 429);
    const bio = 'bio' in body ? String(body.bio || '').replace(/[\u0000-\u0009\u000b-\u001f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 300) : (cur && cur.bio || '');
    if (/(https?:\/\/|www\.|discord|t\.me\/|telegram|instagram|\binsta\b|snap ?chat|\bsnap\b|whats ?app|wa\.me|\bkik\b|wechat|skype|tiktok|facebook|twitter|\.(com|gg|net|io)\b)/i.test(bio)) return json({ error: 'Links and other apps (Discord, Instagram, Snapchat, Telegram…) can’t go in a bio. Deals off Lootwyn aren’t protected, so we keep them out.' }, 400);
    let av = cur && cur.avatar || null;
    if (body.avatar === null) av = null;
    else if (typeof body.avatar === 'string') {
      if (!/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(body.avatar) || body.avatar.length > 140000) return json({ error: 'That picture didn’t work. Try a different photo.' }, 400);
      av = body.avatar;
    }
    const t = now();
    await env.DB.prepare('INSERT INTO profiles(user_id,bio,avatar,updated) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio,avatar=excluded.avatar,updated=excluded.updated').bind(u.id, bio || null, av, t).run();
    return json({ ok: true, bio, avatar: av ? `/api/avatar/${u.id}?v=${t}` : null });
  }
  {
    const am = path.match(/^\/api\/avatar\/(u_[A-Za-z0-9_-]{3,40})$/);
    if (am) {
      const p = await env.DB.prepare('SELECT avatar FROM profiles WHERE user_id=?').bind(am[1]).first();
      const m = p && p.avatar && p.avatar.match(/^data:(image\/(?:webp|jpeg|png));base64,(.+)$/);
      if (!m) return new Response('Not found', { status: 404 });
      const bin = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
      return new Response(bin, { headers: { 'content-type': m[1], 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
    }
    const pm = path.match(/^\/api\/people\/([^/]{1,100})$/);
    if (pm) {      // by username (what people share), or by id
      let key = ''; try { key = decodeURIComponent(pm[1]).trim(); } catch (e) {}
      const q = 'SELECT u.id,u.name,u.role,u.created,p.bio,p.avatar IS NOT NULL has,p.updated FROM users u LEFT JOIN profiles p ON p.user_id=u.id WHERE ';
      const x = /^u_[A-Za-z0-9_-]{3,40}$/.test(key) ? await env.DB.prepare(q + 'u.id=?').bind(key).first() : await env.DB.prepare(q + 'lower(u.name)=lower(?) ORDER BY u.created LIMIT 1').bind(key).first();
      if (!x || await strikeOf(env, x)) return json({ error: 'This profile isn’t available.' }, 404);
      const sp = x.role === 'seller' || x.role === 'admin' ? await env.DB.prepare('SELECT live FROM seller_profile WHERE user_id=?').bind(x.id).first() : null;
      const listed = sp ? (await env.DB.prepare('SELECT COUNT(DISTINCT item) n FROM seller_stock WHERE user_id=? AND qty>0').bind(x.id).first()).n : 0;
      return json({ profile: { id: x.id, name: x.name, role: x.role === 'admin' ? 'team' : x.role, joined: x.created, bio: x.bio || '', avatar: x.has ? `/api/avatar/${x.id}?v=${x.updated}` : null, seller: sp ? { live: !!sp.live, listed } : null, reviews: [] } });
    }
  }

  // ---------- support tickets: a real conversation with the Lootwyn team (Messages page) ----------
  if (path.startsWith('/api/support/')) {
    const u = await me(req, env);
    const mine = async () => {
      if (!u) return [];
      const ts = (await env.DB.prepare('SELECT * FROM tickets WHERE user_id=? OR email=? ORDER BY updated DESC LIMIT 50').bind(u.id, u.email).all()).results;
      for (const t of ts) { t.msgs = (await env.DB.prepare(MSGQ).bind(t.id).all()).results; delete t.gkey; }
      return ts;
    };
    if (path === '/api/support/mine') { await autoClose(env); return json({ tickets: await mine(), signedIn: !!u }); }
    const k = String(url.searchParams.get('k') || body.k || '');
    const mineOrKey = async id => {
      const t = await env.DB.prepare('SELECT * FROM tickets WHERE id=?').bind(String(id || '')).first();
      if (!t) return null;
      if (u && (t.user_id === u.id || t.email === u.email)) return t;
      return /^[a-f0-9]{32}$/.test(k) && t.gkey === k ? t : null;
    };
    if (path === '/api/support/thread') {      // one conversation, for the help window (signed in, or a guest with its key)
      await autoClose(env);
      const t = await mineOrKey(url.searchParams.get('id'));
      if (!t) return json({ error: 'Conversation not found' }, 404);
      t.msgs = (await env.DB.prepare(MSGQ).bind(t.id).all()).results; delete t.gkey;
      return json({ ticket: t });
    }
    const fm = path.match(/^\/api\/support\/file\/(\d+)$/);
    if (fm) {
      const f = await env.DB.prepare('SELECT f.mime,f.data,t.user_id,t.email,t.gkey FROM ticket_files f JOIN tickets t ON t.id=f.ticket_id WHERE f.id=?').bind(+fm[1]).first();
      if (!f) return new Response('This picture was deleted when the conversation closed.', { status: 410 });
      if (!(u && (u.role === 'admin' || f.user_id === u.id || f.email === u.email)) && !(/^[a-f0-9]{32}$/.test(k) && f.gkey === k)) return new Response('Not allowed', { status: 403 });
      return new Response(Uint8Array.from(atob(f.data), c => c.charCodeAt(0)), { headers: { 'content-type': f.mime, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
    }
    if (path === '/api/support/eta') {          // honest wait time: the measured median of the last 30 days, else the time staff set
      const cfg = await env.DB.prepare("SELECT value FROM settings WHERE key='support'").first().catch(() => null);
      const set = cfg ? JSON.parse(cfg.value) : {};
      const r = (await env.DB.prepare("SELECT (SELECT MIN(m.t) FROM ticket_msgs m WHERE m.ticket_id=t.id AND m.who='staff')-t.created d FROM tickets t WHERE t.created>?").bind(now() - 30 * 864e5).all()).results.map(x => x.d).filter(d => d > 0).sort((a, b) => a - b);
      const measured = r.length >= 5 ? Math.max(1, Math.round(r[r.length >> 1] / 60e3)) : null;
      const waiting = (await env.DB.prepare("SELECT COUNT(*) n FROM tickets WHERE status='open' AND unread_staff=1").first()).n;
      return Response.json({ mins: measured || set.eta || 180, measured: !!measured, waiting }, { headers: { 'cache-control': 'public, max-age=60' } });
    }
    if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
    if (path === '/api/support/ticket') {
      if (await limited(env, 'tk:' + ip, 8, 3600e3)) return json({ error: 'Too many tickets from here. Wait an hour, or reply in your open ticket.' }, 429);
      const email = (u ? u.email : String(body.email || '')).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'Add the email we should reply to.' }, 400);
      const topic = String(body.topic || 'Something else').slice(0, 80), msg = String(body.message || '').trim().slice(0, 4000);
      if (msg.length < 5) return json({ error: 'Tell us what happened (a sentence is enough).' }, 400);
      const id = 'TCK-' + tok(3).toUpperCase(), order = String(body.order || '').trim().toUpperCase().slice(0, 20) || null, gkey = tok(16);
      // appeals and account questions go by who the person is, not by which menu they tapped (a seller's appeal belongs with seller support)
      const sellerish = !!u && (u.role === 'seller' || u.role === 'admin' || !!(await env.DB.prepare("SELECT 1 FROM seller_apps WHERE user_id=? AND status IN ('approved','pending')").bind(u.id).first()));
      const side = ['Appeal', 'Account'].includes(topic) || !['buyer', 'seller'].includes(body.side) ? (sellerish ? 'seller' : 'buyer') : body.side;
      const t0 = now(), log = Array.isArray(body.transcript) ? body.transcript.slice(0, 30) : [];
      let fid = null; try { fid = await saveFile(env, id, body.file); } catch (e) { return json({ error: e.message }, 400); }
      await env.DB.batch([
        env.DB.prepare('INSERT INTO tickets(id,user_id,email,name,topic,order_id,status,unread_user,unread_staff,created,updated,side,gkey) VALUES(?,?,?,?,?,?,?,0,1,?,?,?,?)').bind(id, u ? u.id : null, email, u ? u.name : null, topic, order, 'open', t0, t0, side, gkey),
        // what the assistant already said and what they picked, so nobody has to repeat themselves
        ...log.map((m, i) => env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t) VALUES(?,?,?,?,?)').bind(id, m && m.who === 'bot' ? 'bot' : 'user', m && m.who === 'bot' ? 'Lootwyn Assistant' : (u ? u.name : email), String(m && m.body || '').slice(0, 1500), t0 - (log.length - i))),
        env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t,file_id) VALUES(?,?,?,?,?,?)').bind(id, 'user', u ? u.name : email, msg, t0, fid),
      ]);
      return json({ ok: true, id, key: gkey });
    }
    if (path === '/api/support/reply') {
      const t = await mineOrKey(body.id);
      if (!t) return json({ error: u ? 'Conversation not found' : 'Sign in to reply.' }, u ? 404 : 401);
      if (t.status === 'closed') return json({ error: 'This conversation is closed. Start a new one if you need more help.', code: 'closed' }, 409);
      const msg = String(body.message || '').trim().slice(0, 4000); if (!msg && !body.file) return json({ error: 'Write a message first.' }, 400);
      if (await limited(env, 'tr:' + (u ? u.id : t.id), 60, 3600e3)) return json({ error: 'Slow down a little.' }, 429);
      let fid = null; try { fid = await saveFile(env, t.id, body.file); } catch (e) { return json({ error: e.message }, 400); }
      await env.DB.batch([env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t,file_id) VALUES(?,?,?,?,?,?)').bind(t.id, 'user', u ? u.name : t.email, msg, now(), fid),
        env.DB.prepare("UPDATE tickets SET status='open',unread_staff=1,updated=? WHERE id=?").bind(now(), t.id)]);
      return json({ ok: true });
    }
    if (path === '/api/support/close') {      // the customer says it's solved
      const t = await mineOrKey(body.id);
      if (!t) return json({ error: 'Conversation not found' }, 404);
      if (t.status === 'closed') return json({ ok: true });
      await env.DB.batch([env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t) VALUES(?,?,?,?,?)').bind(t.id, 'sys', 'Lootwyn', 'You closed this conversation.', now()),
        env.DB.prepare("UPDATE tickets SET status='closed',unread_user=0,updated=? WHERE id=?").bind(now(), t.id),
        env.DB.prepare('DELETE FROM ticket_files WHERE ticket_id=?').bind(t.id)]);
      return json({ ok: true });
    }
    if (path === '/api/support/delete') {     // the customer deletes a closed conversation for good (everyone's copy)
      const t = await mineOrKey(body.id);
      if (!t) return json({ error: 'Conversation not found' }, 404);
      if (t.status !== 'closed') return json({ error: 'Close the conversation first.' }, 409);
      await dropTicket(env, t.id); return json({ ok: true });
    }
    if (path === '/api/support/read') {
      const t = await mineOrKey(body.id);
      if (t) await env.DB.prepare('UPDATE tickets SET unread_user=0 WHERE id=?').bind(t.id).run();
      return json({ ok: true });
    }
    return json({ error: 'Not found' }, 404);
  }

  // ---------- game requests with real votes ----------
  if (path === '/api/requests') {
    if (req.method === 'GET') {
      const u = await me(req, env);
      const r = (await env.DB.prepare(`SELECT r.id,r.game,r.cat,r.status,r.note,(SELECT COUNT(*) FROM game_votes v WHERE v.req_id=r.id AND v.kind='vote') votes,(SELECT COUNT(*) FROM game_votes v WHERE v.req_id=r.id AND v.kind='sell') sellers FROM game_requests r ORDER BY votes DESC, r.created DESC LIMIT 50`).all()).results;
      let mineV = [];
      if (u) mineV = (await env.DB.prepare('SELECT req_id,kind FROM game_votes WHERE user_id=?').bind(u.id).all()).results;
      return json({ requests: r, mine: mineV });
    }
    const u = await me(req, env); if (!u) return json({ error: 'Sign in to request or vote.' }, 401);
    { const sus = await strikeOf(env, u); if (sus) return suspended(sus); }
    if (body.vote) {
      const kind = body.kind === 'sell' ? 'sell' : 'vote', id = Math.floor(+body.vote);
      if (kind === 'sell' && u.role !== 'seller' && u.role !== 'admin') return json({ error: 'Only approved sellers can say they’d sell it.' }, 403);
      await env.DB.prepare('INSERT OR IGNORE INTO game_votes(req_id,user_id,kind,t) VALUES(?,?,?,?)').bind(id, u.id, kind, now()).run();
      return json({ ok: true });
    }
    const game = String(body.game || '').trim().replace(/\s+/g, ' ').slice(0, 40), cat = ['Items', 'Currency', 'Accounts', 'Top-ups', 'Boosting'].includes(body.cat) ? body.cat : 'Items';
    if (game.length < 2) return json({ error: 'Type the game’s name.' }, 400);
    if (await limited(env, 'rq:' + u.id, 10, 86400e3)) return json({ error: 'That’s enough requests for today.' }, 429);
    await env.DB.prepare('INSERT OR IGNORE INTO game_requests(game,cat,by_user,created) VALUES(?,?,?,?)').bind(game, cat, u.id, now()).run();
    const r = await env.DB.prepare('SELECT id FROM game_requests WHERE game=? AND cat=?').bind(game, cat).first();
    await env.DB.prepare("INSERT OR IGNORE INTO game_votes(req_id,user_id,kind,t) VALUES(?,?,'vote',?)").bind(r.id, u.id, now()).run();
    return json({ ok: true });
  }

  // ---------- sellers: their accounts, stock with prices, delivery mode, going live ----------
  if (path.startsWith('/api/seller/')) {
    const u = await me(req, env);
    if (!u) return json({ error: 'Sign in first.' }, 401);
    if (u.role !== 'seller' && u.role !== 'admin') return json({ error: 'Your seller application hasn’t been approved yet.' }, 403);
    if (req.method === 'POST') { const origin = req.headers.get('origin'); if (origin && new URL(origin).host !== url.host) return json({ error: 'Bad origin' }, 403); }
    const sus = await strikeOf(env, u);
    if (sus && req.method === 'POST') return suspended(sus);
    if (req.method === 'POST' && u.role === 'seller') {            // sellers hold buyers' money and items: 2-step verification is required
      const tf = await env.DB.prepare('SELECT totp_secret IS NOT NULL t FROM users WHERE id=?').bind(u.id).first();
      if (!tf || !tf.t) return json({ error: 'Turn on 2-step verification in Settings to keep selling. It takes about a minute.', code: 'need2fa' }, 403);
    }
    const prof = async () => (await env.DB.prepare('SELECT * FROM seller_profile WHERE user_id=?').bind(u.id).first()) || { mode: 'manual', live: 0, step: 1 };
    if (path === '/api/seller/me') {
      const [p, acc, st] = [await prof(), (await env.DB.prepare('SELECT * FROM seller_accounts WHERE user_id=? ORDER BY created').bind(u.id).all()).results, (await env.DB.prepare('SELECT account,item,name,qty,price FROM seller_stock WHERE user_id=? ORDER BY name').bind(u.id).all()).results];
      const bots = (await env.DB.prepare('SELECT id,label,roblox_user,roblox_id,last_seen,current_order,delivered,failed,enabled FROM bots WHERE owner_id=?').bind(u.id).all()).results.map(b => ({ ...b, online: now() - (b.last_seen || 0) < BOT_OFFLINE_MS }));
      const app = await env.DB.prepare('SELECT shop_name FROM seller_apps WHERE user_id=?').bind(u.id).first();
      return json({ profile: p, accounts: acc, stock: st, bots, shop: app ? app.shop_name : u.name, orders: [], earnings: { total: 0, pending: 0 }, suspended: sus });
    }
    if (path === '/api/seller/profile') {
      const p = await prof(), mode = ['manual', 'bot'].includes(body.mode) ? body.mode : p.mode, step = Math.max(1, Math.min(4, Math.floor(+body.step) || p.step));
      let live = body.live === undefined ? p.live : (body.live ? 1 : 0);
      if (live) {
        const n = (await env.DB.prepare('SELECT COUNT(*) n FROM seller_stock WHERE user_id=? AND qty>0 AND price>0').bind(u.id).first()).n;
        if (!n) return json({ error: 'Add at least one item with a price before going live.' }, 400);
      }
      await env.DB.prepare('INSERT INTO seller_profile(user_id,mode,live,step,updated) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode,live=excluded.live,step=excluded.step,updated=excluded.updated').bind(u.id, mode, live, step, now()).run();
      return json({ ok: true });
    }
    if (path === '/api/seller/account') {
      const name = cleanUser(body.robloxUser);
      if (body.action === 'remove') {
        const a = await env.DB.prepare('SELECT * FROM seller_accounts WHERE user_id=? AND roblox_user=?').bind(u.id, name).first();
        if (!a) return json({ error: 'No such account' }, 404);
        const st = [env.DB.prepare('DELETE FROM seller_stock WHERE user_id=? AND account=?').bind(u.id, name), env.DB.prepare('DELETE FROM seller_accounts WHERE user_id=? AND roblox_user=?').bind(u.id, name)];
        if (a.bot_id) st.push(env.DB.prepare('DELETE FROM bot_stock WHERE bot_id=?').bind(a.bot_id), env.DB.prepare('DELETE FROM bots WHERE id=? AND owner_id=? AND current_order IS NULL').bind(a.bot_id, u.id));
        await env.DB.batch(st); return json({ ok: true });
      }
      if (!okUser(name)) return json({ error: 'Roblox usernames are 3–32 letters, numbers or underscores (not the display name).' }, 400);
      const n = (await env.DB.prepare('SELECT COUNT(*) n FROM seller_accounts WHERE user_id=?').bind(u.id).first()).n;
      if (n >= 10) return json({ error: 'You can add up to 10 accounts.' }, 400);
      const ru = await robloxUser(name);
      if (!ru) return json({ error: `Roblox has no account called “${name}”. Check the spelling.` }, 400);
      const real = ru.name || name;
      await env.DB.prepare('INSERT OR IGNORE INTO seller_accounts(user_id,roblox_user,roblox_id,created) VALUES(?,?,?,?)').bind(u.id, real, ru.id || null, now()).run();
      return json({ ok: true, account: { roblox_user: real, roblox_id: ru.id || null } });
    }
    if (path === '/api/seller/stock') {
      // account '' = "by hand": items the seller delivers themselves, not tied to any bot
      const a = body.account ? await env.DB.prepare('SELECT * FROM seller_accounts WHERE user_id=? AND roblox_user=?').bind(u.id, String(body.account)).first() : { roblox_user: '', bot_id: null };
      if (!a) return json({ error: 'That account isn’t in your shop any more. Refresh the page.' }, 400);
      const k = String(body.k || '').slice(0, 80), q = Math.max(0, Math.min(9999, Math.floor(+body.q || 0))), pr = body.price == null || body.price === '' ? null : Math.round(Math.max(0, Math.min(100000, +body.price)) * 100) / 100;
      if (!/^[a-z0-9]+-[a-z0-9-]+$/.test(k)) return json({ error: 'Pick an item from the list.' }, 400);
      if (q === 0) await env.DB.prepare('DELETE FROM seller_stock WHERE user_id=? AND account=? AND item=?').bind(u.id, a.roblox_user, k).run();
      else await env.DB.prepare('INSERT INTO seller_stock(user_id,account,item,name,qty,price,updated) VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,account,item) DO UPDATE SET qty=excluded.qty,price=COALESCE(excluded.price,seller_stock.price),name=excluded.name,updated=excluded.updated').bind(u.id, a.roblox_user, k, String(body.n || k).slice(0, 80), q, pr, now()).run();
      if (a.bot_id) {   // a bot account: keep what the delivery queue sees in step
        if (q === 0) await env.DB.prepare('DELETE FROM bot_stock WHERE bot_id=? AND item=?').bind(a.bot_id, k).run();
        else await env.DB.prepare('INSERT INTO bot_stock(bot_id,item,name,qty) VALUES(?,?,?,?) ON CONFLICT(bot_id,item) DO UPDATE SET qty=excluded.qty').bind(a.bot_id, k, String(body.n || k).slice(0, 80), q).run();
      }
      return json({ ok: true });
    }
    if (path === '/api/seller/botpower') {   // switch one bot (or all of them) on or off; its items stay on sale, delivered by hand while off
      const on = body.on ? 1 : 0;
      if (body.all) await env.DB.prepare('UPDATE bots SET enabled=? WHERE owner_id=?').bind(on, u.id).run();
      else {
        const a = await env.DB.prepare('SELECT bot_id FROM seller_accounts WHERE user_id=? AND roblox_user=?').bind(u.id, String(body.account || '')).first();
        if (!a || !a.bot_id) return json({ error: 'That account isn’t set up as a bot yet.' }, 400);
        await env.DB.prepare('UPDATE bots SET enabled=? WHERE id=? AND owner_id=?').bind(on, a.bot_id, u.id).run();
      }
      const any = (await env.DB.prepare('SELECT COUNT(*) n FROM bots WHERE owner_id=? AND enabled=1').bind(u.id).first()).n;
      await env.DB.prepare("INSERT INTO seller_profile(user_id,mode,live,step,updated) VALUES(?,?,0,1,?) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode,updated=excluded.updated").bind(u.id, any ? 'bot' : 'manual', now()).run();
      return json({ ok: true, mode: any ? 'bot' : 'manual' });
    }
    if (path === '/api/seller/price') {     // one price for an item across all the seller's accounts
      const k = String(body.k || ''), pr = Math.round(Math.max(0, Math.min(100000, +body.price || 0)) * 100) / 100;
      await env.DB.prepare('UPDATE seller_stock SET price=?,updated=? WHERE user_id=? AND item=?').bind(pr || null, now(), u.id, k).run();
      return json({ ok: true });
    }
    if (path === '/api/seller/bot') {        // turn one of the seller's accounts into a delivery bot (they run bot/ on their own PC)
      const a = await env.DB.prepare('SELECT * FROM seller_accounts WHERE user_id=? AND roblox_user=?').bind(u.id, String(body.account || '')).first();
      if (!a) return json({ error: 'Pick one of your accounts.' }, 400);
      const t = tok(32);
      if (a.bot_id && await env.DB.prepare('SELECT id FROM bots WHERE id=?').bind(a.bot_id).first()) {
        await env.DB.prepare('UPDATE bots SET token_hash=? WHERE id=? AND owner_id=?').bind(await sha(t), a.bot_id, u.id).run();
      } else {
        const id = 'b_' + tok(5);
        await env.DB.prepare('INSERT INTO bots(id,label,roblox_user,roblox_id,token_hash,state,created,owner_id) VALUES(?,?,?,?,?,?,?,?)').bind(id, a.roblox_user.slice(0, 24), a.roblox_user, a.roblox_id, await sha(t), 'offline', now(), u.id).run();
        await env.DB.prepare('UPDATE seller_accounts SET bot_id=? WHERE user_id=? AND roblox_user=?').bind(id, u.id, a.roblox_user).run();
        const st = (await env.DB.prepare('SELECT item,name,qty FROM seller_stock WHERE user_id=? AND account=?').bind(u.id, a.roblox_user).all()).results;
        for (const x of st) await env.DB.prepare('INSERT OR REPLACE INTO bot_stock(bot_id,item,name,qty) VALUES(?,?,?,?)').bind(id, x.item, x.name, x.qty).run();
      }
      return json({ ok: true, token: t });
    }
    return json({ error: 'Not found' }, 404);
  }

  // ---------- admin ----------
  if (path.startsWith('/api/admin/')) {
    const u = await me(req, env);
    if (!u || u.role !== 'admin') return json({ error: 'Admins only' }, 403);
    if (req.method === 'POST') { const origin = req.headers.get('origin'); if (origin && new URL(origin).host !== url.host) return json({ error: 'Bad origin' }, 403); }
    const who = 'admin:' + u.name;
    if (path === '/api/admin/delivery') {
      await dispatch(env);
      const [orders, bots, stock, log] = await Promise.all([
        env.DB.prepare('SELECT * FROM orders ORDER BY CASE WHEN status IN (\'retry_required\',\'queued\',\'bot_assigned\',\'connecting\',\'trading\',\'paid\') THEN 0 ELSE 1 END, created DESC LIMIT 200').all(),
        env.DB.prepare('SELECT id,label,roblox_user,roblox_id,state,current_order,server_link,last_seen,delivered,failed,enabled,created,test,owner_id FROM bots ORDER BY test, owner_id IS NOT NULL, created').all(),
        env.DB.prepare('SELECT * FROM bot_stock ORDER BY bot_id,name').all(),
        env.DB.prepare('SELECT * FROM bot_log ORDER BY t DESC LIMIT 150').all(),
      ]);
      const t = now();
      return json({
        now: t,
        orders: orders.results.map(o => ({ ...o, items: items(o) })),
        bots: bots.results.map(b => ({ ...b, online: t - (b.last_seen || 0) < BOT_OFFLINE_MS })),
        stock: stock.results, log: log.results,
      });
    }
    if (path === '/api/admin/order') {
      const a = body.action;
      if (a === 'create') {
        const email = String(body.email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'Enter the buyer’s email.' }, 400);
        const its = (Array.isArray(body.items) ? body.items : []).filter(i => i && i.k && i.q > 0).slice(0, 30)
          .map(i => ({ k: String(i.k).slice(0, 80), n: String(i.n || i.k).slice(0, 80), q: Math.min(99, Math.floor(i.q)), p: Math.max(0, +i.p || 0) }));
        if (!its.length) return json({ error: 'Add at least one item.' }, 400);
        const id = newId(), total = Math.round(its.reduce((s, i) => s + i.p * i.q, 0) * 100) / 100, st = body.paid ? 'paid' : 'payment_pending';
        const buyer = await env.DB.prepare('SELECT id FROM users WHERE email=?').bind(email).first();
        await env.DB.prepare('INSERT INTO orders(id,user_id,email,items,total,status,attempts,created,updated,claim_token) VALUES(?,?,?,?,?,?,0,?,?,?)').bind(id, buyer ? buyer.id : null, email, JSON.stringify(its), total, st, now(), now(), tok(16)).run();
        await event(env, id, st, who, st === 'paid' ? 'Payment received' : 'Order created, waiting for payment');
        const ct = (await env.DB.prepare('SELECT claim_token FROM orders WHERE id=?').bind(id).first()).claim_token;
        return json({ ok: true, id, claim: ct });
      }
      const o = await env.DB.prepare('SELECT * FROM orders WHERE id=?').bind(String(body.id || '')).first();
      if (!o) return json({ error: 'No such order' }, 404);
      const freeBot = async () => { if (o.bot_id) await env.DB.prepare(`UPDATE bots SET current_order=NULL,state=CASE WHEN state='busy' THEN 'online' ELSE state END WHERE id=? AND current_order=?`).bind(o.bot_id, o.id).run(); };
      if (a === 'link') {
        let ct = o.claim_token; if (!ct) { ct = tok(16); await env.DB.prepare('UPDATE orders SET claim_token=? WHERE id=?').bind(ct, o.id).run(); }
        return json({ ok: true, claim: ct });
      }
      if (a === 'paid') { if (o.status !== 'payment_pending') return json({ error: 'Already paid' }, 409); await setStatus(env, o.id, 'paid', who, 'Payment received'); }
      else if (a === 'requeue') {
        if (!o.roblox_user) return json({ error: 'The buyer hasn’t claimed it yet (no Roblox username).' }, 409);
        await freeBot(); await setStatus(env, o.id, 'queued', who, 'Back in the delivery queue', { bot_id: null, attempts: 0 }); await dispatch(env);
      } else if (a === 'assign') {
        const b = await env.DB.prepare('SELECT * FROM bots WHERE id=?').bind(String(body.bot || '')).first();
        if (!b || b.current_order) return json({ error: 'That bot is busy or missing' }, 409);
        if (!o.roblox_user) return json({ error: 'The buyer hasn’t claimed it yet.' }, 409);
        await freeBot(); await env.DB.prepare(`UPDATE orders SET status='queued',bot_id=NULL WHERE id=?`).bind(o.id).run();
        if (!await assign(env, { ...o, status: 'queued' }, b, who)) return json({ error: 'Couldn’t assign it, try again' }, 409);
      } else if (a === 'delivered') {
        if (o.bot_id) {
          await takeStock(env, o.bot_id, o, noteOf(o).td || 0);
          await env.DB.prepare(`UPDATE bots SET delivered=delivered+1 WHERE id=?`).bind(o.bot_id).run();
        }
        await freeBot(); await setStatus(env, o.id, 'delivered', who, body.msg ? String(body.msg).slice(0, 300) : 'Items delivered');
      } else if (a === 'cancel' || a === 'refunded') {
        await freeBot(); await setStatus(env, o.id, a === 'cancel' ? 'cancelled' : 'refunded', who, a === 'cancel' ? 'Order cancelled' : 'Refunded to store credit', { bot_id: null });
        // a paid order that is cancelled or refunded goes back to the buyer as store credit (once, never for test orders)
        if (o.user_id && !o.test && !['payment_pending', 'cancelled', 'refunded'].includes(o.status)
            && !(await env.DB.prepare("SELECT 1 FROM ledger WHERE user_id=? AND ref=? AND kind IN ('refund','cancel')").bind(o.user_id, o.id).first()))
          await env.DB.prepare('INSERT INTO ledger(user_id,amount,kind,ref,note,created,avail) VALUES(?,?,?,?,?,?,?)').bind(o.user_id, o.total, a === 'cancel' ? 'cancel' : 'refund', o.id, a === 'cancel' ? 'Order cancelled' : 'Order refunded', now(), now()).run();
      }
      else return json({ error: 'Unknown action' }, 400);
      return json({ ok: true });
    }
    if (path === '/api/admin/bot') {
      const a = body.action;
      if (a === 'create') {
        const label = String(body.label || '').trim().slice(0, 24), ru = cleanUser(body.robloxUser);
        if (!label || !okUser(ru)) return json({ error: 'Give the bot a label and its Roblox username.' }, 400);
        const info = await robloxUser(ru); if (!info) return json({ error: `Roblox has no account called “${ru}”.` }, 400);
        const id = 'b_' + tok(5), t = tok(32);
        await env.DB.prepare('INSERT INTO bots(id,label,roblox_user,roblox_id,token_hash,state,created) VALUES(?,?,?,?,?,?,?)').bind(id, label, info.name || ru, info.id || null, await sha(t), 'offline', now()).run();
        await botLog(env, id, 'created', `by ${u.name}`);
        return json({ ok: true, id, token: t });               // shown once; only its hash is kept
      }
      const b = await env.DB.prepare('SELECT * FROM bots WHERE id=?').bind(String(body.id || '')).first();
      if (!b) return json({ error: 'No such bot' }, 404);
      if (a === 'token') { const t = tok(32); await env.DB.prepare('UPDATE bots SET token_hash=? WHERE id=?').bind(await sha(t), b.id).run(); await botLog(env, b.id, 'token', 'new token'); return json({ ok: true, token: t }); }
      if (a === 'enable' || a === 'disable') { await env.DB.prepare('UPDATE bots SET enabled=? WHERE id=?').bind(a === 'enable' ? 1 : 0, b.id).run(); await botLog(env, b.id, a, u.name); return json({ ok: true }); }
      if (a === 'link') {
        const l = String(body.link || '');
        if (l && !/^https:\/\/www\.roblox\.com\/(share\?code=[a-f0-9]+&type=Server|games\/\d+[^\s"<>]*privateServerLinkCode=\w+)/.test(l)) return json({ error: 'Paste the private server’s share link (roblox.com/share?code=…&type=Server).' }, 400);
        await env.DB.prepare('UPDATE bots SET server_link=? WHERE id=?').bind(l || null, b.id).run(); return json({ ok: true });
      }
      if (a === 'remove') {
        if (b.current_order) return json({ error: 'It is delivering an order right now.' }, 409);
        await env.DB.batch([env.DB.prepare('DELETE FROM bot_stock WHERE bot_id=?').bind(b.id), env.DB.prepare('DELETE FROM bots WHERE id=?').bind(b.id)]);
        return json({ ok: true });
      }
      return json({ error: 'Unknown action' }, 400);
    }
    if (path === '/api/admin/drive') {          // the admin acts as a bot from the Delivery desk (test bots, or a PC without the program)
      const b = await env.DB.prepare('SELECT * FROM bots WHERE id=?').bind(String(body.bot || '')).first();
      if (!b) return json({ error: 'No such bot' }, 404);
      if (body.status === 'online' || body.status === 'offline') {
        await env.DB.prepare('UPDATE bots SET last_seen=?,state=? WHERE id=?').bind(body.status === 'online' ? now() : 0, b.current_order ? 'busy' : body.status, b.id).run();
        if (body.status === 'online') await dispatch(env);
        return json({ ok: true });
      }
      return progress(env, ctx, b, { ...body, order: b.current_order && String(body.order || b.current_order) }, who);
    }
    if (path === '/api/admin/test') {           // test deliveries: a test bot with stock + a paid test order, all marked test=1
      if (body.action === 'cleanup') {
        const ids = (await env.DB.prepare('SELECT id FROM orders WHERE test=1').all()).results.map(r => r.id);
        const bots = (await env.DB.prepare('SELECT id FROM bots WHERE test=1').all()).results.map(r => r.id);
        const st = [];
        for (const id of ids) st.push(env.DB.prepare('DELETE FROM order_events WHERE order_id=?').bind(id));
        for (const id of bots) st.push(env.DB.prepare('DELETE FROM bot_stock WHERE bot_id=?').bind(id), env.DB.prepare('DELETE FROM bot_log WHERE bot_id=?').bind(id));
        st.push(env.DB.prepare('DELETE FROM orders WHERE test=1'), env.DB.prepare('DELETE FROM bots WHERE test=1'));
        await env.DB.batch(st);
        return json({ ok: true, orders: ids.length, bots: bots.length });
      }
      const its = (Array.isArray(body.items) ? body.items : []).filter(i => i && i.k).slice(0, 20)
        .map(i => ({ k: String(i.k).slice(0, 80), n: String(i.n || i.k).slice(0, 80), q: Math.max(1, Math.min(9, Math.floor(+i.q) || 1)), p: Math.max(0, +i.p || 0) }));
      if (!its.length) return json({ error: 'Pick at least one item' }, 400);
      let b = await env.DB.prepare('SELECT * FROM bots WHERE test=1 ORDER BY created LIMIT 1').first();
      if (!b) {
        const ru = cleanUser(body.botUser) || 'Roblox', info = await robloxUser(ru);
        const id = 'b_test' + tok(3);
        await env.DB.prepare('INSERT INTO bots(id,label,roblox_user,roblox_id,token_hash,state,server_link,last_seen,created,test) VALUES(?,?,?,?,?,?,?,?,?,1)')
          .bind(id, 'TestBot', (info && info.name) || ru, (info && info.id) || null, await sha(tok(32)), 'online', 'https://www.roblox.com/share?code=0000000000000000000000000000test&type=Server', now(), now()).run();
        await botLog(env, id, 'created', 'test bot by ' + u.name);
        b = await env.DB.prepare('SELECT * FROM bots WHERE id=?').bind(id).first();
      }
      for (const w of its) await env.DB.prepare('INSERT INTO bot_stock(bot_id,item,name,qty) VALUES(?,?,?,?) ON CONFLICT(bot_id,item) DO UPDATE SET qty=MAX(qty,excluded.qty)').bind(b.id, w.k, w.n, w.q + 5).run();
      await env.DB.prepare('UPDATE bots SET last_seen=?,enabled=1 WHERE id=?').bind(now(), b.id).run();
      const id = newId(), total = Math.round(its.reduce((s, i) => s + i.p * i.q, 0) * 100) / 100;
      const ct = tok(16);
      await env.DB.prepare(`INSERT INTO orders(id,user_id,email,items,total,status,attempts,created,updated,test,claim_token) VALUES(?,?,?,?,?,'paid',0,?,?,1,?)`).bind(id, u.id, u.email, JSON.stringify(its), total, now(), now(), ct).run();
      await event(env, id, 'paid', who, 'Payment received (test order — nobody was charged)');
      return json({ ok: true, id, email: u.email, bot: b.id, claim: ct });
    }
    if (path === '/api/admin/users') {
      const r = (await env.DB.prepare(`SELECT u.id,u.email,u.name,u.role,u.created,(SELECT COUNT(*) FROM orders o WHERE o.user_id=u.id OR o.email=u.email) orders,(SELECT MAX(created) FROM sessions s WHERE s.user_id=u.id) last,(SELECT COUNT(*) FROM strikes x WHERE x.user_id=u.id AND x.lifted IS NULL) strikes FROM users u ORDER BY u.created DESC LIMIT 500`).all()).results;
      for (const x of r) x.suspended = await strikeOf(env, x);
      return json({ users: r });
    }
    if (path === '/api/admin/user') {
      const role = ['buyer', 'seller', 'admin'].includes(body.role) ? body.role : null;
      if (!role) return json({ error: 'Unknown role' }, 400);
      if (body.id === u.id && role !== 'admin') return json({ error: 'You can’t remove your own admin access.' }, 409);
      await env.DB.prepare('UPDATE users SET role=? WHERE id=?').bind(role, String(body.id || '')).run();
      return json({ ok: true });
    }
    if (path === '/api/admin/suspend') {
      const uid = String(body.id || ''), x = await env.DB.prepare('SELECT id,role FROM users WHERE id=?').bind(uid).first();
      if (!x) return json({ error: 'No such account' }, 404);
      if (uid === u.id) return json({ error: 'You can’t suspend yourself.' }, 409);
      if (body.lift) {
        await env.DB.batch([env.DB.prepare('UPDATE strikes SET lifted=? WHERE user_id=? AND lifted IS NULL AND (until IS NULL OR until>?)').bind(now(), uid, now()),
          env.DB.prepare("UPDATE users SET role='buyer' WHERE id=? AND role='banned'").bind(uid)]);
        return json({ ok: true });
      }
      const lv = Math.max(0, Math.min(6, Math.floor(+body.level) || 0)), reason = String(body.reason || '').trim().slice(0, 500);
      if (reason.length < 8) return json({ error: 'Write the reason they will see: which rule, and what happened.' }, 400);
      const held = Math.max(0, Math.round((+body.held || 0) * 100) / 100), days = Math.max(0, Math.min(180, Math.floor(+body.days || 7)));
      const until = LADDER[lv][0] ? now() + LADDER[lv][0] * 864e5 : null;
      await env.DB.batch([
        env.DB.prepare('INSERT INTO strikes(user_id,level,reason,held,release_at,until,by,created) VALUES(?,?,?,?,?,?,?,?)').bind(uid, lv, reason, held, now() + days * 864e5, until, u.name, now()),
        env.DB.prepare('UPDATE seller_profile SET live=0,updated=? WHERE user_id=?').bind(now(), uid),      // listings pause
        env.DB.prepare('UPDATE bots SET enabled=0 WHERE owner_id=?').bind(uid)]);                         // their bots stop taking orders
      return json({ ok: true, until });
    }
    if (path === '/api/admin/sellers') {
      const r = (await env.DB.prepare('SELECT a.*,u.email,u.name FROM seller_apps a JOIN users u ON u.id=a.user_id ORDER BY CASE a.status WHEN \'pending\' THEN 0 ELSE 1 END, a.updated DESC').all()).results;
      return json({ apps: r });
    }
    if (path === '/api/admin/seller') {
      const st = ['approved', 'rejected', 'pending'].includes(body.status) ? body.status : null;
      if (!st) return json({ error: 'Unknown status' }, 400);
      const uid = String(body.user || '');
      await env.DB.prepare('UPDATE seller_apps SET status=?,note=?,updated=? WHERE user_id=?').bind(st, String(body.note || '').slice(0, 500) || null, now(), uid).run();
      if (st === 'approved') await env.DB.prepare(`UPDATE users SET role='seller' WHERE id=? AND role='buyer'`).bind(uid).run();
      return json({ ok: true });
    }
    if (path === '/api/admin/settings') {
      const k = String(body.key || '');
      if (!['banner', 'pricing', 'support'].includes(k)) return json({ error: 'Unknown setting' }, 400);
      let v = body.value;
      if (k === 'banner') v = { on: !!(v && v.on), text: String(v && v.text || '').slice(0, 200), tone: ['info', 'sale', 'warn'].includes(v && v.tone) ? v.tone : 'info', link: /^(#|\/|https:\/\/)/.test(v && v.link || '') ? String(v.link).slice(0, 200) : '' };
      if (k === 'support') v = { eta: Math.max(5, Math.min(2880, Math.floor(+(v && v.eta)) || 180)) };
      if (k === 'pricing') { const d = { minMarkup: 10, goodMarkup: 25, undercut: 1, defMarkup: 30, share: 25 }; v = Object.fromEntries(Object.keys(d).map(x => [x, Math.max(0, Math.min(x === 'share' ? 90 : 500, +(v && v[x]) >= 0 ? +v[x] : d[x]))])); }
      await env.DB.prepare('INSERT INTO settings(key,value,updated,by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated=excluded.updated,by=excluded.by').bind(k, JSON.stringify(v), now(), u.name).run();
      return json({ ok: true, value: v });
    }
    if (path === '/api/admin/tickets') {
      await autoClose(env);
      const ts = (await env.DB.prepare("SELECT t.*,COALESCE(t.side,CASE WHEN x.role IN ('seller','admin') THEN 'seller' ELSE 'buyer' END) side FROM tickets t LEFT JOIN users x ON x.id=t.user_id ORDER BY CASE t.status WHEN 'open' THEN 0 ELSE 1 END, t.updated DESC LIMIT 200").all()).results;
      for (const t of ts) delete t.gkey;
      for (const t of ts) t.msgs = (await env.DB.prepare(MSGQ).bind(t.id).all()).results;
      return json({ tickets: ts });
    }
    if (path === '/api/admin/ticket') {
      const t = await env.DB.prepare('SELECT * FROM tickets WHERE id=?').bind(String(body.id || '')).first();
      if (!t) return json({ error: 'No such ticket' }, 404);
      if (body.delete) { await dropTicket(env, t.id); return json({ ok: true }); }
      const st = [];
      let msg = String(body.message || '').trim().slice(0, 4000), fid = null;
      try { fid = await saveFile(env, t.id, body.file); } catch (e) { return json({ error: e.message }, 400); }
      if (msg === '(picture)' && fid) msg = '';
      if (msg || fid) st.push(env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t,file_id) VALUES(?,?,?,?,?,?)').bind(t.id, 'staff', 'Lootwyn support', msg, now(), fid));
      const status = ['open', 'waiting', 'closed'].includes(body.status) ? body.status : (msg || fid ? 'waiting' : t.status);
      st.push(env.DB.prepare('UPDATE tickets SET status=?,unread_staff=0,unread_user=?,updated=? WHERE id=?').bind(status, msg || fid ? 1 : t.unread_user, now(), t.id));
      if (status === 'closed') st.push(env.DB.prepare('DELETE FROM ticket_files WHERE ticket_id=?').bind(t.id));   // attachments go once it's done
      if (status === 'closed' && t.status !== 'closed') st.push(env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t) VALUES(?,?,?,?,?)').bind(t.id, 'sys', 'Lootwyn', 'Lootwyn support closed this conversation. Start a new one if you need anything else.', now() + 1));
      if (status !== 'closed' && t.status === 'closed') st.push(env.DB.prepare('INSERT INTO ticket_msgs(ticket_id,who,name,body,t) VALUES(?,?,?,?,?)').bind(t.id, 'sys', 'Lootwyn', 'Lootwyn support reopened this conversation.', now()));
      await env.DB.batch(st); return json({ ok: true });
    }
    if (path === '/api/admin/request') {
      const st = ['collecting', 'review', 'added', 'declined'].includes(body.status) ? body.status : null;
      if (body.remove) { await env.DB.batch([env.DB.prepare('DELETE FROM game_votes WHERE req_id=?').bind(+body.id), env.DB.prepare('DELETE FROM game_requests WHERE id=?').bind(+body.id)]); return json({ ok: true }); }
      if (!st) return json({ error: 'Unknown status' }, 400);
      await env.DB.prepare('UPDATE game_requests SET status=?,note=? WHERE id=?').bind(st, String(body.note || '').slice(0, 200) || null, +body.id).run();
      return json({ ok: true });
    }
    if (path === '/api/admin/stock') {
      const b = await env.DB.prepare('SELECT id FROM bots WHERE id=?').bind(String(body.bot || '')).first();
      const k = String(body.k || '').slice(0, 80), q = Math.floor(+body.q);
      if (!b || !k || !(q >= 0)) return json({ error: 'Pick a bot, an item and a quantity' }, 400);
      if (q === 0) await env.DB.prepare('DELETE FROM bot_stock WHERE bot_id=? AND item=?').bind(b.id, k).run();
      else await env.DB.prepare('INSERT INTO bot_stock(bot_id,item,name,qty) VALUES(?,?,?,?) ON CONFLICT(bot_id,item) DO UPDATE SET qty=excluded.qty').bind(b.id, k, String(body.n || k).slice(0, 80), q).run();
      await botLog(env, b.id, 'stock', `${body.n || k} → ${q} (${u.name})`);
      await dispatch(env);
      return json({ ok: true });
    }
    return json({ error: 'Not found' }, 404);
  }
  return null;
}

export { dispatch, event, newId, tok };
