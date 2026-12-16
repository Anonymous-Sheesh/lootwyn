// Lootwyn on Cloudflare: serves the built site (./dist) and one live endpoint.
//
//   GET /api/check?k=<item key>   "Check now" on an item page
//
// Re-reads every rival price for ONE item, straight from each site, in a few seconds:
// BHOPP (our cost), Eldorado, G2G, MM2Cheap, Bloxxer, Luger.gg and BloxCart. StarPets needs a full
// browser, so it keeps the price from the last automatic check (marked as such). Each item can be
// re-checked at most once a minute: everyone pressing the button in that minute gets the same answer,
// so the other sites never see more than one lookup per item per minute from us.

import { delivery } from './delivery.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BH_API = 'https://api.sublimelistings.com:5000';
const SITES = {
  eldorado: 'https://www.eldorado.gg', g2g: 'https://www.g2g.com', mm2cheap: 'https://mm2.cheap',
  bloxxer: 'https://bloxxer.gg', luger: 'https://luger.gg', bloxcart: 'https://bloxcart.com', starpets: 'https://starpets.gg',
};
const r2 = x => Math.round(x * 100) / 100;

async function get(url, as = 'json', ms = 7000) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: as === 'json' ? 'application/json' : 'text/html' }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return as === 'json' ? r.json() : r.text();
}

// ---- one lookup per site, each returns [price, path, seller, note] or null (not available / not trusted)
const CHECK = {
  async eldorado(c) {
    const m = c[5] || {};
    if (m.pid) {                                                  // a normal item: its product page, cheapest trusted seller
      const d = await get(`${SITES.eldorado}/api/v1/item-management/products/${m.pid}?pageIndex=1&pageSize=50&useAutoDeliveryScores=true`);
      const ok = (d.results || []).map(o => { const u = o.userOrderInfo || {}; const pr = ((o.offer.attributes || []).find(a => a.id === 'mm2-properties') || { values: [{}] }).values[0]?.name || '';
          return { p: +o.offer.pricePerUnitInUSD.amount, n: u.ratingCount || 0, sc: u.reviewScore || 0, ch: pr === 'Chroma', q: +o.offer.quantity || 0, id: o.offer.id, who: o.user.username }; })
        .filter(o => o.ch === !!m.ch && o.n >= 20 && o.sc >= 95 && o.q > 0).sort((a, b) => a.p - b.p);
      return ok[0] ? [ok[0].p, `/mm2-shop/poi/${ok[0].id}`, ok[0].who, `${ok[0].n.toLocaleString('en-US')} reviews`] : null;
    }
    if (m.set) {                                                  // a set: search its name, real set listings only
      const norm = t => ' ' + String(t).toLowerCase().replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
      const name = norm(m.set), chroma = / chroma /.test(name), full = / full /.test(name), base = name.replace(/ (set|chroma|full) /g, ' ').trim();
      const d = await get(`${SITES.eldorado}/api/v1/item-management/offers?gameId=204&category=CustomItem&searchQuery=${encodeURIComponent(m.set)}&pageIndex=1&pageSize=50`);
      const list = (d.results || []).map(o => { const t = norm(o.offer.offerTitle || ''); const pr = ((o.offer.attributes || []).find(a => a.id === 'mm2-properties') || { values: [{}] }).values[0]?.name || '';
          return { o, t, pr, p: +((o.offer.pricePerUnitInUSD || {}).amount) }; })
        .filter(x => x.p > 0 && +x.o.offer.quantity > 0 && x.t.includes(' ' + base + ' ') && / (set|bundle) /.test(x.t)
          && / chroma /.test(x.t) === chroma && (x.pr === 'Chroma') === chroma && / full /.test(x.t) === full)
        .sort((a, b) => a.p - b.p);
      for (const x of list.slice(0, 4)) {
        const f = await get(`${SITES.eldorado}/api/orders/reviews/${x.o.user.id}?pageIndex=1&pageSize=1`).catch(() => null);
        const u = (f && f.userOrderInfo) || {};
        if ((u.ratingCount || 0) >= 20 && (u.reviewScore || 0) >= 95) return [x.p, `/mm2-shop/oi/${x.o.offer.id}`, x.o.user.username, `${u.ratingCount.toLocaleString('en-US')} reviews`];
      }
      return null;
    }
    throw new Error('no lookup info');
  },
  async g2g(c) {
    const fa = (c[5] || {}).fa; if (!fa) throw new Error('no lookup info');
    const r = await get(`https://sls.g2g.com/offer/search?seo_term=rbl-item&filter_attr=${encodeURIComponent(fa)}&sort=lowest_price&group=0&page_size=20&page=1&currency=USD&country=US`);
    const list = ((r.payload && r.payload.results) || []).filter(o => o.available_qty > 0);
    const o = list.find(o => (o.user_level || 0) >= 20); if (!o) return null;
    const url = o === list[0] ? `/categories/rbl-item/offer/group?fa=${encodeURIComponent(fa)}&q=murder%20mystery%202&sort=lowest_price` : `/categories/rbl-item/offer/${o.offer_id}`;
    return [+o.display_price, url, o.username, `Seller level ${o.user_level}`];
  },
  // the three Shopify shops: the product's own JSON
  async shop(c) {
    const d = await get(SITES[c[0]] + c[2].split('?')[0] + '.js');
    const v = (d.variants || []).filter(v => v.available).map(v => v.price / 100).sort((a, b) => a - b);
    return v.length ? [v[0], c[2], 'In stock', 'Shop price'] : null;
  },
  async bloxcart(c) {
    const h = (await get(SITES.bloxcart + c[2], 'text')).replace(/\\"/g, '"');
    const m = h.match(/"stock":(\d+),"price":\{"amount":([\d.]+),"currency":"USD"\},"discountPrice":\{"amount":([\d.]+)/);
    if (!m) throw new Error('price not found');
    if (!(+m[1] > 0)) return null;
    return [+m[3] > 0 ? Math.min(+m[2], +m[3]) : +m[2], c[2], 'In stock', 'Shop price'];   // the lower one is what the buyer pays
  },
};
CHECK.mm2cheap = CHECK.bloxxer = CHECK.luger = CHECK.shop;


// ---------------- House price, worked out on the server from the LIVE BHOPP cost ----------------
// Same rule as the site (index.html quote()). The price a buyer is charged always comes from here,
// never from the browser, and it is never below cost + the minimum markup.
const PR = { minMarkup: 10, goodMarkup: 25, undercut: 1, defMarkup: 30, share: 25 };
const fl2 = x => Math.floor(x * 100 + 1e-6) / 100;
const ceil2 = x => Math.ceil(x * 100 - 1e-6) / 100;
const under = (x, cost) => { const floor = ceil2(cost * (1 + PR.minMarkup / 100));
  let p = fl2(x - Math.max(0.01, x * PR.undercut / 100, (x - cost) * PR.share / 100));
  if (p < floor) { const q = fl2(x - Math.max(0.01, x * PR.undercut / 100)); p = q >= floor ? floor : q; } return p; };
function houseQuote(cost, comps) {
  if (!(cost > 0)) return null;                                     // BHOPP sold out: the House can't sell it
  const floor = ceil2(cost * (1 + PR.minMarkup / 100));
  if (!comps.length) return { p: r2(cost * (1 + PR.defMarkup / 100)), st: 'nc', floor };
  const tiers = [...new Set(comps.map(c => c[1]))].sort((a, b) => a - b).map(x => { const p = under(x, cost); return { p, beat: comps.filter(c => c[1] > p) }; }).filter(t => t.p >= floor && t.beat.length);
  if (!tiers.length) return { p: floor, st: 'pz', floor };
  const hasEl = comps.some(c => c[0] === 'eldorado');
  let pool = hasEl ? tiers.filter(t => t.beat.some(c => c[0] === 'eldorado')) : tiers; if (!pool.length) pool = tiers;
  const good = pool.filter(t => t.p >= cost * (1 + PR.goodMarkup / 100));
  const t = good.length ? good[0] : pool[pool.length - 1];
  return { p: Math.max(t.p, floor), st: t.beat.length === comps.length ? 'all' : 'ok', floor };
}

async function bhoppCost(slug) {
  const d = await get(`${BH_API}/games/mm2/products/${encodeURIComponent(slug)}/offers`);
  const ps = (d.offers || []).filter(o => o.quantity > 0).map(o => o.amount / 100).sort((a, b) => a - b);
  return ps[0] || null;
}


// ---------------- accounts (email + password; Discord and Google sign-in plug in here later) ----------------
const enc = new TextEncoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const rand = n => b64(crypto.getRandomValues(new Uint8Array(n))).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' })[c]);
async function hashPass(pw, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: 100000 }, key, 256));
}
const safeEq = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
const cookie = (tok, maxAge) => `lw_s=${tok}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
const getTok = req => ((req.headers.get('cookie') || '').match(/(?:^|;\s*)lw_s=([A-Za-z0-9_-]{20,})/) || [])[1];
async function me(req, env) {
  const t = getTok(req); if (!t) return null;
  const r = await env.DB.prepare('SELECT u.id,u.email,u.name,u.role,s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').bind(t).first();
  return r && r.expires > Date.now() ? r : null;
}
async function limited(env, key, max, windowMs) {           // simple brute-force guard
  const now = Date.now(), r = await env.DB.prepare('SELECT n,reset FROM login_attempts WHERE key=?').bind(key).first();
  if (!r || r.reset < now) { await env.DB.prepare('INSERT OR REPLACE INTO login_attempts(key,n,reset) VALUES(?,1,?)').bind(key, now + windowMs).run(); return false; }
  if (r.n >= max) return true;
  await env.DB.prepare('UPDATE login_attempts SET n=n+1 WHERE key=?').bind(key).run(); return false;
}
async function newSession(env, uid) {
  const tok = rand(32), now = Date.now(), days = 30;
  await env.DB.prepare('INSERT INTO sessions(token,user_id,expires,created) VALUES(?,?,?,?)').bind(tok, uid, now + days * 864e5, now).run();
  return cookie(tok, days * 86400);
}
// ---- Sign in with Google / Discord (OAuth). Keys are Worker secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
// DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET. Until a pair is set, that button stays "Soon".
const OAUTH = {
  google: { auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', scope: 'openid email profile', extra: { prompt: 'select_account' } },
  discord: { auth: 'https://discord.com/oauth2/authorize', token: 'https://discord.com/api/oauth2/token', scope: 'identify email', extra: { prompt: 'none' } },
};
const oKeys = (env, p) => p === 'google' ? [env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET] : [env.DISCORD_CLIENT_ID, env.DISCORD_CLIENT_SECRET];
const safeBack = b => (typeof b === 'string' && /^\/(?!\/)[A-Za-z0-9\-._~\/]*$/.test(b) && b.length < 200 ? b : '/');
async function oauth(req, env, url, p, step) {
  const [id, secret] = oKeys(env, p), ip = req.headers.get('cf-connecting-ip') || 'x';
  const go = (to, extraHeaders = {}) => new Response(null, { status: 302, headers: { location: to, 'cache-control': 'no-store', ...extraHeaders } });
  const redirect = `${url.origin}/api/auth/oauth/${p}/callback`;
  if (!id || !secret || !env.DB) return go('/?signin_error=' + encodeURIComponent('That sign-in option isn’t switched on yet.'));
  if (step === 'start') {
    if (await limited(env, 'oauth:' + ip, 30, 600e3)) return go('/?signin_error=' + encodeURIComponent('Too many tries. Wait a few minutes.'));
    const state = rand(24), back = safeBack(url.searchParams.get('back'));
    const q = new URLSearchParams({ client_id: id, redirect_uri: redirect, response_type: 'code', scope: OAUTH[p].scope, state, ...OAUTH[p].extra });
    return go(`${OAUTH[p].auth}?${q}`, { 'set-cookie': `lw_o=${state}.${p}.${encodeURIComponent(back)}; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600` });
  }
  // callback
  const ck = ((req.headers.get('cookie') || '').match(/(?:^|;\s*)lw_o=([A-Za-z0-9_-]+)\.(google|discord)\.([^;]*)/) || []);
  const back = safeBack(decodeURIComponent(ck[3] || '%2F')), sep = back.includes('?') ? '&' : '?';
  const fail = m => go(`${back}${sep}signin_error=${encodeURIComponent(m)}`, { 'set-cookie': 'lw_o=x; Path=/api/auth/oauth; Max-Age=0' });
  if (url.searchParams.get('error')) return fail('Sign-in was cancelled.');
  if (!ck[1] || ck[2] !== p || !safeEq(ck[1], url.searchParams.get('state') || '')) return fail('That sign-in link expired. Please try again.');
  let prof;
  try {
    const t = await fetch(OAUTH[p].token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: redirect }) }).then(r => r.json());
    if (!t.access_token) return fail('Couldn’t finish signing in. Please try again.');
    const u = await fetch(p === 'google' ? 'https://openidconnect.googleapis.com/v1/userinfo' : 'https://discord.com/api/users/@me', { headers: { authorization: 'Bearer ' + t.access_token } }).then(r => r.json());
    prof = p === 'google' ? { pid: u.sub, email: u.email, ok: u.email_verified === true || u.email_verified === 'true', name: u.given_name || u.name }
                          : { pid: u.id, email: u.email, ok: u.verified === true, name: u.global_name || u.username };
  } catch (e) { return fail('Couldn’t reach ' + (p === 'google' ? 'Google' : 'Discord') + '. Please try again.'); }
  if (!prof.pid) return fail('Couldn’t finish signing in. Please try again.');
  if (!prof.email || !prof.ok) return fail(`Your ${p === 'google' ? 'Google' : 'Discord'} account needs a verified email first.`);
  const email = String(prof.email).toLowerCase(), col = p === 'google' ? 'google_id' : 'discord_id';
  let u = await env.DB.prepare(`SELECT * FROM users WHERE ${col}=?`).bind(String(prof.pid)).first(), fresh = false;
  if (!u) {
    u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
    if (u) {
      // first time this account uses this provider: the provider has proved the email is theirs. If someone else had
      // signed up with that email and a password first, that password stops working (only staff accounts keep theirs).
      await env.DB.prepare(`UPDATE users SET ${col}=?${u.role === 'admin' ? '' : ',pass_hash=NULL,pass_salt=NULL'} WHERE id=?`).bind(String(prof.pid), u.id).run();
      if (u.pass_hash && u.role !== 'admin') await env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id).run();
    } else {
      let name = String(prof.name || email.split('@')[0]).replace(/[^A-Za-z0-9_. -]/g, '').trim().slice(0, 32);
      if (name.length < 3 || RESERVED.test(name)) name = 'Player' + rand(2).replace(/[^0-9a-z]/gi, '').slice(0, 4);
      const nid = 'u_' + rand(9);
      await env.DB.prepare(`INSERT INTO users(id,email,name,role,created,${col}) VALUES(?,?,?,?,?,?)`).bind(nid, email, name, 'buyer', Date.now(), String(prof.pid)).run();
      u = { id: nid, role: 'buyer' }; fresh = true;
    }
  }
  if (u.role === 'banned') return fail((await suspendedMsg(env, u)).error);
  const c = await newSession(env, u.id);
  const h = new Headers({ location: `${back}${sep}signin=${fresh ? 'new' : 'ok'}`, 'cache-control': 'no-store' });
  h.append('set-cookie', c); h.append('set-cookie', 'lw_o=x; Path=/api/auth/oauth; Max-Age=0');
  return new Response(null, { status: 302, headers: h });
}
const publicUser = (u, app, pf) => ({ id: u.id, email: u.email, name: u.name, role: u.role, seller: app ? { status: app.status, shop: app.shop_name, note: app.note || null } : null,
  avatar: pf && pf.has ? `/api/avatar/${u.id}?v=${pf.updated}` : null, bio: pf && pf.bio || '' });
const profileOf = (env, id) => env.DB.prepare('SELECT bio,avatar IS NOT NULL has,updated FROM profiles WHERE user_id=?').bind(id).first().catch(() => null);
// names that would let someone pose as staff are kept for the team
const RESERVED = /lootwyn|admin|support|staff|moderator|official/i;
// a suspended account always gets its reason in writing, what is held and until when, and how to appeal
async function suspendedMsg(env, u) {
  const s = await env.DB.prepare('SELECT reason,held,release_at FROM suspensions WHERE user_id=?').bind(u.id).first().catch(() => null);
  const when = s && s.release_at ? new Date(s.release_at).toISOString().slice(0, 10) : null;
  return { error: `This account is suspended. Reason: ${s && s.reason ? s.reason.replace(/[.\s]+$/, '') : 'not recorded yet — ask support and we will put it in writing'}.` + (s && s.held > 0 ? ` $${(+s.held).toFixed(2)} is held to refund buyers on affected orders${when ? `; anything not needed is paid out by ${when}` : ''}.` : ''), code: 'suspended', reason: s && s.reason || null, held: s && s.held || 0, release: when };
}

async function api(req, env, url) {
  const path = url.pathname, ip = req.headers.get('cf-connecting-ip') || 'x';
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  if (path === '/api/me') {
    const u = await me(req, env); if (!u) return json({ user: null });
    const app = await env.DB.prepare('SELECT status,shop_name,note FROM seller_apps WHERE user_id=?').bind(u.id).first();
    return json({ user: publicUser(u, app, await profileOf(env, u.id)) });
  }
  if (path === '/api/auth/providers') return json({ google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), discord: !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) });
  const om = path.match(/^\/api\/auth\/oauth\/(google|discord)\/(start|callback)$/);
  if (om && req.method === 'GET') return oauth(req, env, url, om[1], om[2]);
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  const origin = req.headers.get('origin'); if (origin && new URL(origin).host !== url.host) return json({ error: 'Bad origin' }, 403);   // only our own pages may sign in or apply
  if (path === '/api/auth/signup') {
    const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || ''), name = String(body.name || '').trim().slice(0, 32);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: 'That email address doesn’t look right.' }, 400);
    if (pw.length < 8) return json({ error: 'Use at least 8 characters for your password.' }, 400);
    if (!/^[A-Za-z0-9_. -]{3,32}$/.test(name)) return json({ error: 'Pick a username of 3–32 letters, numbers, spaces, dots or underscores.' }, 400);
    if (RESERVED.test(name)) return json({ error: 'That name is kept for the Lootwyn team, so nobody can pose as staff. Pick another.' }, 400);
    if (await limited(env, 'signup:' + ip, 10, 3600e3)) return json({ error: 'Too many sign-ups from here. Try again in an hour.' }, 429);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE email=?').bind(email).first()) return json({ error: 'There’s already an account with that email. Sign in instead.' }, 409);
    const id = 'u_' + rand(9), salt = rand(16);
    await env.DB.prepare('INSERT INTO users(id,email,name,pass_hash,pass_salt,role,created) VALUES(?,?,?,?,?,?,?)').bind(id, email, name, await hashPass(pw, salt), salt, 'buyer', Date.now()).run();
    const c = await newSession(env, id);
    return json({ user: publicUser({ id, email, name, role: 'buyer' }, null) }, 200, { 'set-cookie': c });
  }
  if (path === '/api/auth/login') {
    const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || '');
    if (await limited(env, 'login:' + ip, 20, 900e3) || await limited(env, 'login:' + email, 8, 900e3)) return json({ error: 'Too many tries. Wait 15 minutes and try again.' }, 429);
    const u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
    if (!u) return json({ error: 'There’s no account with that email yet.', code: 'no_account' }, 404);
    if (u.role === 'banned') return json(await suspendedMsg(env, u), 403);
    if (!u.pass_hash || !safeEq(await hashPass(pw, u.pass_salt), u.pass_hash)) return json({ error: 'That password is wrong. Check caps lock, or use the eye to see what you typed.' }, 401);
    const app = await env.DB.prepare('SELECT status,shop_name,note FROM seller_apps WHERE user_id=?').bind(u.id).first();
    return json({ user: publicUser(u, app, await profileOf(env, u.id)) }, 200, { 'set-cookie': await newSession(env, u.id) });
  }
  if (path === '/api/auth/logout') {
    const t = getTok(req); if (t) await env.DB.prepare('DELETE FROM sessions WHERE token=?').bind(t).run();
    return json({ ok: true }, 200, { 'set-cookie': cookie('x', 0) });
  }
  if (path === '/api/seller/apply') {
    const u = await me(req, env); if (!u) return json({ error: 'Sign in first.' }, 401);
    const shop = String(body.shop || '').trim().slice(0, 32), games = Array.isArray(body.games) ? body.games.map(String).slice(0, 12) : [];
    if (!/^[A-Za-z0-9_. -]{3,32}$/.test(shop)) return json({ error: 'Pick a shop name of 3–32 letters or numbers.' }, 400);
    if (!games.length) return json({ error: 'Choose at least one game you’ll sell.' }, 400);
    if (!body.agree) return json({ error: 'Please accept the seller rules.' }, 400);
    const now = Date.now(), cc = (req.cf && req.cf.country) || null;
    await env.DB.prepare(`INSERT INTO seller_apps(user_id,shop_name,games,experience,other_sites,country,status,created,updated) VALUES(?,?,?,?,?,?,'pending',?,?)
      ON CONFLICT(user_id) DO UPDATE SET shop_name=excluded.shop_name,games=excluded.games,experience=excluded.experience,other_sites=excluded.other_sites,status='pending',updated=excluded.updated`)
      .bind(u.id, shop, JSON.stringify(games), String(body.experience || '').slice(0, 1000), String(body.sites || '').slice(0, 500), cc, now, now).run();
    return json({ ok: true, seller: { status: 'pending', shop } });
  }
  return json({ error: 'Not found' }, 404);
}

let FEED = null, FEED_AT = 0;
async function feed(env, req) {
  if (!FEED || Date.now() - FEED_AT > 60000) {
    const r = await env.ASSETS.fetch(new Request(new URL('/img/prices.json', req.url)));
    FEED = await r.json(); FEED_AT = Date.now();
  }
  return FEED;
}

let RULES_AT = 0;
async function loadRules(env) {        // House pricing rules saved by an admin (Admin → Site & prices) apply to checkout too
  if (!env.DB || Date.now() - RULES_AT < 30000) return;
  RULES_AT = Date.now();
  try { const r = await env.DB.prepare("SELECT value FROM settings WHERE key='pricing'").first(); if (r) Object.assign(PR, JSON.parse(r.value)); } catch (e) {}
}
async function check(k, env, req) {
  await loadRules(env);
  const P = await feed(env, req), it = P.items[k];
  if (!it) return { error: 'unknown item' };
  const out = { k, at: new Date().toISOString(), cost: it.cost, costLive: false, c: [], live: [], kept: [] };
  const jobs = [];
  if (it.s) jobs.push(bhoppCost(it.s).then(p => { out.cost = p; out.costLive = true; }).catch(() => {}));   // p null = sold out on BHOPP
  for (const c of it.c || []) {
    const fn = CHECK[c[0]];
    if (!fn) { out.c.push(c); out.kept.push(c[0]); continue; }      // StarPets: last automatic check
    jobs.push(fn(c).then(v => {
      if (v) { out.c.push([c[0], r2(v[0]), v[1], v[2], v[3], c[5]].filter(x => x !== undefined)); out.live.push(c[0]); }
      // v === null: sold out or no trusted seller right now, so it is left out
    }).catch(() => { out.c.push(c); out.kept.push(c[0]); }));          // site didn't answer: keep the last price
  }
  await Promise.all(jobs);
  out.c.sort((a, b) => a[1] - b[1]);
  out.house = houseQuote(out.cost, out.c.filter(c => c[1] > 0));
  // if BHOPP didn't answer, only trust the saved cost while it is recent (checks run every 15 minutes)
  if (!out.costLive && Date.now() - new Date(P.updated) > 60 * 60000) out.house = null;
  return out;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/api/geo') {          // the visitor's country, for the currency suggestion (no location permission)
      return Response.json({ country: (req.cf && req.cf.country) || null }, { headers: { 'cache-control': 'private, no-store' } });
    }
    if (/^\/api\/(me|auth\/|seller\/apply)/.test(url.pathname)) {
      if (!env.DB) return Response.json({ error: 'Accounts are not switched on yet.' }, { status: 503 });
      try { return await api(req, env, url); } catch (e) { return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 500 }); }
    }
    if (url.pathname === '/api/rbx-avatar') {      // a Roblox headshot (their API has no CORS), cached a day
      const id = (url.searchParams.get('id') || '').replace(/\D/g, '').slice(0, 20);
      if (!id) return new Response(null, { status: 404 });
      try {
        const d = await get(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=150x150&format=Png&isCircular=false`);
        const u = d.data && d.data[0] && d.data[0].imageUrl;
        if (u && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//.test(u)) return new Response(null, { status: 302, headers: { location: u, 'cache-control': 'public, max-age=86400' } });
      } catch (e) {}
      return new Response(null, { status: 404 });
    }
    if (/^\/api\/(bot\/|admin\/|seller\/(?!apply)|support\/|requests$|claim$|order$|my-orders$|settings$|profile$|avatar\/|people\/)/.test(url.pathname)) {
      if (!env.DB) return Response.json({ error: 'Not switched on yet.' }, { status: 503 });
      try { return (await delivery(req, env, url, ctx, me, limited)) || Response.json({ error: 'Not found' }, { status: 404 }); }
      catch (e) { return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 500 }); }
    }
    if (url.pathname === '/api/quote') {       // the price checkout charges: live cost, server-side rule, valid 10 minutes
      const k = (url.searchParams.get('k') || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
      const r = await check(k, env, req);
      if (r.error || !r.house) return Response.json({ ok: false, reason: r.error || 'not available right now' }, { status: 409, headers: { 'cache-control': 'no-store' } });
      return Response.json({ ok: true, k, price: r.house.p, cost: r.cost, costLive: r.costLive, at: r.at, validUntil: new Date(Date.now() + 10 * 60000).toISOString() }, { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/api/check') {
      const k = (url.searchParams.get('k') || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
      if (!k) return Response.json({ error: 'missing item' }, { status: 400 });
      const cache = caches.default, key = new Request(`https://check.lootwyn/${k}`);
      const hit = await cache.match(key);
      if (hit) return hit;
      const body = await check(k, env, req);
      const res = Response.json(body, { status: body.error ? 404 : 200, headers: { 'cache-control': 'public, max-age=60' } });
      if (!body.error) ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    }
    return env.ASSETS.fetch(req);
  },
};
