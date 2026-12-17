// Lootwyn on Cloudflare: serves the built site (./dist) and one live endpoint.
//
//   GET /api/check?k=<item key>   "Check now" on an item page
//
// Re-reads every rival price for ONE item, straight from each site, in a few seconds:
// BHOPP (our cost), Eldorado, G2G, MM2Cheap, Bloxxer, Luger.gg and BloxCart. StarPets needs a full
// browser, so it keeps the price from the last automatic check (marked as such). Each item can be
// re-checked at most once a minute: everyone pressing the button in that minute gets the same answer,
// so the other sites never see more than one lookup per item per minute from us.

import { delivery, strikeOf, event as dEvent, newId, tok as dTok } from './delivery.js';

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
  const r = await env.DB.prepare('SELECT u.id,u.email,u.name,u.role,s.expires,s.seen,s.rowid sid FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').bind(t).first();
  if (!r || r.expires <= Date.now()) return null;
  if (!r.seen || r.seen < Date.now() - 600e3) await env.DB.prepare('UPDATE sessions SET seen=? WHERE token=?').bind(Date.now(), t).run().catch(() => {});   // "last active" on the settings page
  return r;
}
async function limited(env, key, max, windowMs) {           // simple brute-force guard
  const now = Date.now(), r = await env.DB.prepare('SELECT n,reset FROM login_attempts WHERE key=?').bind(key).first();
  if (!r || r.reset < now) { await env.DB.prepare('INSERT OR REPLACE INTO login_attempts(key,n,reset) VALUES(?,1,?)').bind(key, now + windowMs).run(); return false; }
  if (r.n >= max) return true;
  await env.DB.prepare('UPDATE login_attempts SET n=n+1 WHERE key=?').bind(key).run(); return false;
}
async function newSession(env, uid, req) {
  const tok = rand(32), now = Date.now(), days = 30, ua = req ? String(req.headers.get('user-agent') || '').slice(0, 300) : '', cc = req && req.cf && req.cf.country || '';
  await env.DB.prepare('INSERT INTO sessions(token,user_id,expires,created,ua,country,seen) VALUES(?,?,?,?,?,?,?)').bind(tok, uid, now + days * 864e5, now, ua, cc, now).run();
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
    // ?link=1 from the settings page: add this sign-in to the account that's already signed in, instead of signing in
    const h = new Headers({ location: `${OAUTH[p].auth}?${q}`, 'cache-control': 'no-store' });
    h.append('set-cookie', `lw_o=${state}.${p}.${encodeURIComponent(back)}; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    h.append('set-cookie', `lw_ol=${url.searchParams.get('link') === '1' ? '1' : '0'}; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600`);
    return new Response(null, { status: 302, headers: h });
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
  if (/(?:^|;\s*)lw_ol=1/.test(req.headers.get('cookie') || '')) {
    const cur = await me(req, env), nm = p === 'google' ? 'Google' : 'Discord';
    if (!cur) return fail('Sign in first, then connect ' + nm + ' from Settings.');
    const other = await env.DB.prepare(`SELECT id FROM users WHERE ${col}=?`).bind(String(prof.pid)).first();
    if (other && other.id !== cur.id) return fail('That ' + nm + ' account is already used by another Lootwyn account.');
    await env.DB.prepare(`UPDATE users SET ${col}=? WHERE id=?`).bind(String(prof.pid), cur.id).run();
    const lh = new Headers({ location: `${back}${sep}linked=${p}`, 'cache-control': 'no-store' });
    lh.append('set-cookie', 'lw_o=x; Path=/api/auth/oauth; Max-Age=0'); lh.append('set-cookie', 'lw_ol=x; Path=/api/auth/oauth; Max-Age=0');
    return new Response(null, { status: 302, headers: lh });
  }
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
      if (await env.DB.prepare('SELECT 1 FROM users WHERE lower(name)=lower(?)').bind(name).first()) name = name.slice(0, 27) + String(Date.now()).slice(-4);
      const nid = 'u_' + rand(9);
      await env.DB.prepare(`INSERT INTO users(id,email,name,role,created,${col}) VALUES(?,?,?,?,?,?)`).bind(nid, email, name, 'buyer', Date.now(), String(prof.pid)).run();
      u = { id: nid, role: 'buyer' }; fresh = true;
    }
  }
  const full = fresh ? null : await env.DB.prepare('SELECT totp_secret FROM users WHERE id=?').bind(u.id).first();
  if (full && full.totp_secret) {
    const mh = new Headers({ location: `${back}${sep}mfa=${await mfaTicket(env, u.id, back)}`, 'cache-control': 'no-store' });
    mh.append('set-cookie', 'lw_o=x; Path=/api/auth/oauth; Max-Age=0'); return new Response(null, { status: 302, headers: mh });
  }
  const c = await newSession(env, u.id, req);
  const h = new Headers({ location: `${back}${sep}signin=${fresh ? 'new' : 'ok'}`, 'cache-control': 'no-store' });
  h.append('set-cookie', c); h.append('set-cookie', 'lw_o=x; Path=/api/auth/oauth; Max-Age=0');
  return new Response(null, { status: 302, headers: h });
}
const publicUser = (u, app, pf) => ({ id: u.id, email: u.email, name: u.name, role: u.role, seller: app ? { status: app.status, shop: app.shop_name, note: app.note || null } : null,
  avatar: pf && pf.has ? `/api/avatar/${u.id}?v=${pf.updated}` : null, bio: pf && pf.bio || '' });
const profileOf = (env, id) => env.DB.prepare('SELECT bio,avatar IS NOT NULL has,updated FROM profiles WHERE user_id=?').bind(id).first().catch(() => null);
// names that would let someone pose as staff are kept for the team
const RESERVED = /lootwyn|admin|support|staff|moderator|official/i;

async function api(req, env, url) {
  const path = url.pathname, ip = req.headers.get('cf-connecting-ip') || 'x';
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  if (path === '/api/me') {
    const u = await me(req, env); if (!u) return json({ user: null });
    const app = await env.DB.prepare('SELECT status,shop_name,note FROM seller_apps WHERE user_id=?').bind(u.id).first();
    const tf = await env.DB.prepare('SELECT totp_secret IS NOT NULL t FROM users WHERE id=?').bind(u.id).first();
    return json({ user: { ...publicUser(u, app, await profileOf(env, u.id)), suspended: await strikeOf(env, u), twofa: !!(tf && tf.t) } });
  }
  if (path === '/api/account' && req.method === 'GET') return account(req, env);
  if (path === '/api/account/export' && req.method === 'GET') return accountExport(req, env);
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
    if (await env.DB.prepare('SELECT 1 FROM users WHERE lower(name)=lower(?)').bind(name).first()) return json({ error: 'That username is taken. Your profile link uses it, so it has to be unique.' }, 409);
    if (await limited(env, 'signup:' + ip, 10, 3600e3)) return json({ error: 'Too many sign-ups from here. Try again in an hour.' }, 429);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE email=?').bind(email).first()) return json({ error: 'There’s already an account with that email. Sign in instead.' }, 409);
    const id = 'u_' + rand(9), salt = rand(16);
    await env.DB.prepare('INSERT INTO users(id,email,name,pass_hash,pass_salt,role,created) VALUES(?,?,?,?,?,?,?)').bind(id, email, name, await hashPass(pw, salt), salt, 'buyer', Date.now()).run();
    const c = await newSession(env, id, req);
    return json({ user: publicUser({ id, email, name, role: 'buyer' }, null) }, 200, { 'set-cookie': c });
  }
  if (path === '/api/auth/login') {
    const email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || '');
    if (await limited(env, 'login:' + ip, 20, 900e3) || await limited(env, 'login:' + email, 8, 900e3)) return json({ error: 'Too many tries. Wait 15 minutes and try again.' }, 429);
    const u = await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
    if (!u) return json({ error: 'There’s no account with that email yet.', code: 'no_account' }, 404);
    if (!u.pass_hash || !safeEq(await hashPass(pw, u.pass_salt), u.pass_hash)) return json({ error: 'That password is wrong. Check caps lock, or use the eye to see what you typed.' }, 401);
    if (u.totp_secret) return json({ mfa: await mfaTicket(env, u.id, '/') });   // password was right; now the code from their app
    const app = await env.DB.prepare('SELECT status,shop_name,note FROM seller_apps WHERE user_id=?').bind(u.id).first();
    return json({ user: { ...publicUser(u, app, await profileOf(env, u.id)), suspended: await strikeOf(env, u) } }, 200, { 'set-cookie': await newSession(env, u.id, req) });
  }
  if (path === '/api/auth/2fa') {                                  // second step of signing in (password, Google or Discord)
    const t = await env.DB.prepare('SELECT * FROM mfa_tickets WHERE token=?').bind(String(body.ticket || '')).first();
    if (!t || t.expires < Date.now()) return json({ error: 'That sign-in took too long. Please sign in again.', code: 'expired' }, 410);
    if (t.tries >= 5) { await env.DB.prepare('DELETE FROM mfa_tickets WHERE token=?').bind(t.token).run(); return json({ error: 'Too many wrong codes. Please sign in again.', code: 'expired' }, 429); }
    const u = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(t.user_id).first();
    if (!u || !u.totp_secret || !(await secondFactor(env, u, body.code))) { await env.DB.prepare('UPDATE mfa_tickets SET tries=tries+1 WHERE token=?').bind(t.token).run(); return json({ error: 'That code didn’t match. Use the newest 6-digit code for Lootwyn in your app, or a backup code.' }, 401); }
    await env.DB.prepare('DELETE FROM mfa_tickets WHERE token=?').bind(t.token).run();
    const app = await env.DB.prepare('SELECT status,shop_name,note FROM seller_apps WHERE user_id=?').bind(u.id).first();
    const left = JSON.parse(u.totp_codes || '[]').length;
    return json({ user: { ...publicUser(u, app, await profileOf(env, u.id)), suspended: await strikeOf(env, u), twofa: true }, back: t.back, codesLeft: left }, 200, { 'set-cookie': await newSession(env, u.id, req) });
  }
  if (path.startsWith('/api/account/')) return accountPost(req, env, path.slice(13), body);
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
    if (url.pathname === '/api/wallet' || url.pathname.startsWith('/api/wallet/')) {
      if (!env.DB) return Response.json({ error: 'Accounts are not switched on yet.' }, { status: 503 });
      try { const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {}; if (req.method === 'POST') { const o = req.headers.get('origin'); if (o && new URL(o).host !== url.host) return Response.json({ error: 'Bad origin' }, { status: 403 }); } return await wallet(req, env, url, url.pathname, b); } catch (e) { return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 500 }); }
    }
    if (/^\/api\/(me|auth\/|seller\/apply|account)/.test(url.pathname)) {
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

// ---------------- account settings (/settings/) ----------------
const NAME_EVERY = 30 * 864e5;                                     // a username can change once every 30 days
async function account(req, env) {
  const u = await me(req, env); if (!u) return json({ error: 'Sign in first.' }, 401);
  const x = await env.DB.prepare('SELECT created,pass_hash IS NOT NULL pw,google_id IS NOT NULL g,discord_id IS NOT NULL d,name_changed,totp_secret IS NOT NULL tf,totp_codes FROM users WHERE id=?').bind(u.id).first();
  const ss = (await env.DB.prepare('SELECT rowid sid,created,ua,country,seen FROM sessions WHERE user_id=? AND expires>? ORDER BY COALESCE(seen,created) DESC LIMIT 20').bind(u.id, Date.now()).all()).results;
  const st = (await env.DB.prepare('SELECT level,reason,created,until,lifted FROM strikes WHERE user_id=? ORDER BY created DESC LIMIT 20').bind(u.id).all()).results;
  const o = await env.DB.prepare('SELECT COUNT(*) n FROM orders WHERE user_id=?').bind(u.id).first();
  const pf = await profileOf(env, u.id);
  return json({ twofa: !!x.tf, codesLeft: x.tf ? JSON.parse(x.totp_codes || '[]').length : 0, email: u.email, name: u.name, role: u.role, created: x.created, password: !!x.pw, google: !!x.g, discord: !!x.d,
    nameNext: x.name_changed ? x.name_changed + NAME_EVERY : 0, avatar: !!(pf && pf.has), bio: !!(pf && pf.bio), orders: o ? o.n : 0,
    providers: { google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), discord: !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) },
    sessions: ss.map(r => ({ id: r.sid, created: r.created, seen: r.seen || r.created, ua: r.ua || '', country: r.country || '', here: r.sid === u.sid })),
    strikes: st, suspended: await strikeOf(env, u) });
}
async function accountPost(req, env, what, b) {
  const u = await me(req, env); if (!u) return json({ error: 'Sign in first.' }, 401);
  const x = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(u.id).first();
  if (what.startsWith('2fa/')) return twoStep(req, env, what.slice(4), b, u, x);
  if (what === 'name') {
    const name = String(b.name || '').trim();
    if (name === x.name) return json({ ok: true, name });
    if (await strikeOf(env, u)) return json({ error: 'You can’t change your username while your account is suspended.', code: 'suspended' }, 403);
    if (x.name_changed && x.name_changed + NAME_EVERY > Date.now()) return json({ error: 'You can change your username again on ' + new Date(x.name_changed + NAME_EVERY).toUTCString().slice(5, 16) + '.' }, 429);
    if (!/^[A-Za-z0-9_. -]{3,32}$/.test(name)) return json({ error: 'Use 3–32 letters, numbers, spaces, dots or underscores.' }, 400);
    if (RESERVED.test(name) && x.role !== 'admin') return json({ error: 'That name is kept for the Lootwyn team, so nobody can pose as staff.' }, 400);
    if (await env.DB.prepare('SELECT 1 FROM users WHERE lower(name)=lower(?) AND id<>?').bind(name, u.id).first()) return json({ error: 'That username is taken.' }, 409);
    await env.DB.prepare('UPDATE users SET name=?,name_changed=? WHERE id=?').bind(name, Date.now(), u.id).run();
    return json({ ok: true, name, nameNext: Date.now() + NAME_EVERY });
  }
  if (what === 'password') {
    const cur = String(b.current || ''), nw = String(b.next || '');
    if (await limited(env, 'pw:' + u.id, 8, 900e3)) return json({ error: 'Too many tries. Wait 15 minutes.' }, 429);
    if (x.pass_hash && !safeEq(await hashPass(cur, x.pass_salt), x.pass_hash)) return json({ error: 'Your current password is wrong.' }, 401);
    if (nw.length < 8) return json({ error: 'Use at least 8 characters.' }, 400);
    if (nw.toLowerCase() === String(x.email).toLowerCase() || nw.toLowerCase() === String(x.name).toLowerCase()) return json({ error: 'Don’t use your email or username as your password.' }, 400);
    const salt = rand(16);
    await env.DB.batch([env.DB.prepare('UPDATE users SET pass_hash=?,pass_salt=? WHERE id=?').bind(await hashPass(nw, salt), salt, u.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND rowid<>?').bind(u.id, u.sid)]);   // a new password signs out every other device
    return json({ ok: true });
  }
  if (what === 'signout') {                                        // one device, or every other device
    if (b.all) await env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND rowid<>?').bind(u.id, u.sid).run();
    else await env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND rowid=? AND rowid<>?').bind(u.id, +b.id || 0, u.sid).run();
    return json({ ok: true });
  }
  if (what === 'unlink') {                                         // always keep at least one way in
    const p = b.provider === 'google' ? 'google' : b.provider === 'discord' ? 'discord' : '';
    if (!p) return json({ error: 'Unknown sign-in.' }, 400);
    const left = (x.pass_hash ? 1 : 0) + (x.google_id && p !== 'google' ? 1 : 0) + (x.discord_id && p !== 'discord' ? 1 : 0);
    if (!left) return json({ error: 'Set a password first, so you can still get in.' }, 400);
    await env.DB.prepare(`UPDATE users SET ${p}_id=NULL WHERE id=?`).bind(u.id).run();
    return json({ ok: true });
  }
  if (what === 'delete') {
    if (String(b.confirm || '') !== x.name) return json({ error: 'Type your username exactly to confirm.' }, 400);
    if (x.role === 'admin') return json({ error: 'Staff accounts can’t be deleted here.' }, 400);
    if (await strikeOf(env, u)) return json({ error: 'A suspended account can’t be deleted until the suspension ends. Talk to support if you need help.' }, 403);
    const open = await env.DB.prepare("SELECT COUNT(*) n FROM orders WHERE user_id=? AND status NOT IN ('pending','delivered','refunded','cancelled','failed')").bind(u.id).first();
    if (open && open.n) return json({ error: 'You have an order that isn’t finished yet. Wait until it’s delivered or refunded.' }, 409);
    const gone = 'deleted-' + u.id.slice(2) + '@lootwyn.invalid';
    // orders stay for tax and refund records, but the account behind them no longer holds your email, name or picture
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET email=?,name=?,pass_hash=NULL,pass_salt=NULL,google_id=NULL,discord_id=NULL,role='deleted' WHERE id=?").bind(gone, 'Deleted user ' + u.id.slice(2, 6), u.id),
      env.DB.prepare('DELETE FROM profiles WHERE user_id=?').bind(u.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id=?').bind(u.id),
      env.DB.prepare('UPDATE seller_profile SET live=0 WHERE user_id=?').bind(u.id),
    ]);
    return json({ ok: true }, 200, { 'set-cookie': cookie('x', 0) });
  }
  return json({ error: 'Unknown setting.' }, 404);
}
async function accountExport(req, env) {
  const u = await me(req, env); if (!u) return json({ error: 'Sign in first.' }, 401);
  const q = (sql, ...a) => env.DB.prepare(sql).bind(...a).all().then(r => r.results);
  const data = { exported: new Date().toISOString(), account: await env.DB.prepare('SELECT id,email,name,role,created FROM users WHERE id=?').bind(u.id).first(),
    profile: await env.DB.prepare('SELECT bio,updated FROM profiles WHERE user_id=?').bind(u.id).first(),
    orders: await q('SELECT id,items,total,status,created FROM orders WHERE user_id=? ORDER BY created DESC', u.id),
    support: await q('SELECT id,topic,status,created FROM tickets WHERE user_id=? ORDER BY created DESC', u.id),
    signins: await q('SELECT created,seen,ua,country FROM sessions WHERE user_id=?', u.id),
    strikes: await q('SELECT level,reason,created,until,lifted FROM strikes WHERE user_id=?', u.id) };
  return new Response(JSON.stringify(data, null, 2), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'content-disposition': 'attachment; filename="lootwyn-my-data.json"' } });
}

// ---------------- 2-step verification (TOTP, RFC 6238: 30-second, 6-digit codes, works with any authenticator app) ----------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = bytes => { let bits = 0, v = 0, out = ''; for (const b of bytes) { v = (v << 8) | b; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits > 0) out += B32[(v << (5 - bits)) & 31]; return out; };
const b32dec = s => { let bits = 0, v = 0; const out = []; for (const c of s.replace(/[^A-Z2-7]/gi, '').toUpperCase()) { v = (v << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); };
async function totpAt(secret, counter) {
  const key = await crypto.subtle.importKey('raw', b32dec(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8); let c = counter; for (let i = 7; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg)), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}
// returns the matching time step (one step of clock drift allowed either way), or 0
async function totpCheck(secret, code, last) {
  code = String(code || '').replace(/\D/g, ''); if (code.length !== 6) return 0;
  const now = Math.floor(Date.now() / 30000);
  for (const d of [0, -1, 1]) { const step = now + d; if (step > (last || 0) && safeEq(await totpAt(secret, step), code)) return step; }
  return 0;
}
const sha = async s => b64(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const newCodes = () => Array.from({ length: 8 }, () => { const r = rand(8).replace(/[^a-zA-Z0-9]/g, '').toLowerCase().replace(/[01lo]/g, 'x').slice(0, 8).padEnd(8, 'k'); return r.slice(0, 4) + '-' + r.slice(4); });
// a code from the app, or one of the 8 backup codes (each works once). Returns true and records use.
async function secondFactor(env, x, code) {
  const step = await totpCheck(x.totp_secret, code, x.totp_last);
  if (step) { await env.DB.prepare('UPDATE users SET totp_last=? WHERE id=?').bind(step, x.id).run(); return true; }
  const c = String(code || '').trim().toLowerCase().replace(/\s/g, ''); if (!/^[a-z0-9]{4}-?[a-z0-9]{4}$/.test(c)) return false;
  const list = JSON.parse(x.totp_codes || '[]'), h = await sha(c.replace('-', '').replace(/^(.{4})/, '$1-'));
  const i = list.indexOf(h); if (i < 0) return false;
  list.splice(i, 1); await env.DB.prepare('UPDATE users SET totp_codes=? WHERE id=?').bind(JSON.stringify(list), x.id).run(); return true;
}
async function mfaTicket(env, uid, back) {
  const t = rand(24); await env.DB.prepare('INSERT INTO mfa_tickets(token,user_id,expires,back) VALUES(?,?,?,?)').bind(t, uid, Date.now() + 600e3, back || '/').run();
  await env.DB.prepare('DELETE FROM mfa_tickets WHERE expires<?').bind(Date.now()).run(); return t;
}
async function twoStep(req, env, what, b, u, x) {
  if (what === 'start') {                                          // a fresh key; nothing changes until a code proves the app has it
    const sec = b32enc(crypto.getRandomValues(new Uint8Array(20)));
    await env.DB.prepare('UPDATE users SET totp_pending=? WHERE id=?').bind(sec, u.id).run();
    const label = encodeURIComponent('Lootwyn:' + x.name);
    return json({ secret: sec, uri: `otpauth://totp/${label}?secret=${sec}&issuer=Lootwyn&algorithm=SHA1&digits=6&period=30` });
  }
  if (await limited(env, '2fa:' + u.id, 10, 900e3)) return json({ error: 'Too many tries. Wait 15 minutes.' }, 429);
  if (what === 'enable') {
    if (!x.totp_pending) return json({ error: 'Start again: tap “Set up” first.' }, 400);
    const step = await totpCheck(x.totp_pending, b.code, 0);
    if (!step) return json({ error: 'That code didn’t match. Use the newest 6-digit code for Lootwyn in your app, and check your phone’s time is set automatically.' }, 400);
    const codes = newCodes(), hashed = await Promise.all(codes.map(sha));
    await env.DB.batch([env.DB.prepare('UPDATE users SET totp_secret=totp_pending,totp_pending=NULL,totp_last=?,totp_codes=? WHERE id=?').bind(step, JSON.stringify(hashed), u.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id=? AND rowid<>?').bind(u.id, u.sid)]);   // any other signed-in device has to prove itself again
    return json({ ok: true, codes });
  }
  if (!x.totp_secret) return json({ error: '2-step verification isn’t on.' }, 400);
  if (!(await secondFactor(env, x, b.code))) return json({ error: 'That code didn’t match. Use the newest code in your app, or one of your backup codes.' }, 400);
  if (what === 'disable') { await env.DB.prepare('UPDATE users SET totp_secret=NULL,totp_last=NULL,totp_codes=NULL WHERE id=?').bind(u.id).run(); return json({ ok: true }); }
  if (what === 'codes') { const codes = newCodes(); await env.DB.prepare('UPDATE users SET totp_codes=? WHERE id=?').bind(JSON.stringify(await Promise.all(codes.map(sha))), u.id).run(); return json({ ok: true, codes }); }
  return json({ error: 'Unknown setting.' }, 404);
}

// ---------------- store credit (/wallet/): one balance for refunds, cancellations and sellers' earnings ----------------
// Every change is a row in `ledger`. A row counts once `avail` has passed (sellers' earnings wait out the buyer's protection).
const WD_MIN = 10, WD_METHODS = { paypal: 'PayPal', usdt: 'USDT (TRC20)', wise: 'Wise' };
async function balanceOf(env, uid) {
  const t = Date.now(), r = await env.DB.prepare('SELECT COALESCE(SUM(CASE WHEN avail<=? THEN amount END),0) a, COALESCE(SUM(CASE WHEN avail>? AND amount>0 THEN amount END),0) h FROM ledger WHERE user_id=?').bind(t, t, uid).first();
  return { available: r2(r.a), held: r2(r.h) };
}
const needCode = x => x.totp_secret ? json({ error: 'Type the 6-digit code from your authenticator app.', code: 'need_code' }, 401) : null;
async function wallet(req, env, url, path, b) {
  const u = await me(req, env); if (!u) return json({ error: 'Sign in first.' }, 401);
  const x = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(u.id).first();
  const seller = x.role === 'seller' || x.role === 'admin';
  if (path === '/api/wallet' && req.method === 'GET') {
    const hist = (await env.DB.prepare('SELECT id,amount,kind,ref,note,created,avail FROM ledger WHERE user_id=? ORDER BY created DESC,id DESC LIMIT 100').bind(u.id).all()).results;
    const wds = (await env.DB.prepare('SELECT id,amount,method,dest,status,note,created,updated FROM withdrawals WHERE user_id=? ORDER BY created DESC LIMIT 20').bind(u.id).all()).results;
    return json({ ...(await balanceOf(env, u.id)), seller, twofa: !!x.totp_secret, history: hist, withdrawals: wds, min: WD_MIN, methods: WD_METHODS });
  }
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405);
  if (path.startsWith('/api/wallet/admin/')) {
    if (x.role !== 'admin') return json({ error: 'Admins only.' }, 403);
    if (path === '/api/wallet/admin/list') {
      const r = (await env.DB.prepare("SELECT w.*,u.name,u.email FROM withdrawals w JOIN users u ON u.id=w.user_id ORDER BY CASE w.status WHEN 'requested' THEN 0 ELSE 1 END, w.created DESC LIMIT 60").all()).results;
      return json({ withdrawals: r });
    }
    if (path === '/api/wallet/admin/withdrawal') {
      const w = await env.DB.prepare("SELECT * FROM withdrawals WHERE id=? AND status='requested'").bind(+b.id || 0).first();
      if (!w) return json({ error: 'That request isn’t waiting any more.' }, 409);
      const note = String(b.note || '').trim().slice(0, 200);
      if (b.action === 'sent') await env.DB.prepare("UPDATE withdrawals SET status='sent',note=?,updated=? WHERE id=?").bind(note || null, Date.now(), w.id).run();
      else if (b.action === 'reject') {
        if (!note) return json({ error: 'Write the reason, so the seller knows what to fix.' }, 400);
        await env.DB.batch([env.DB.prepare("UPDATE withdrawals SET status='rejected',note=?,updated=? WHERE id=?").bind(note, Date.now(), w.id),
          env.DB.prepare("INSERT INTO ledger(user_id,amount,kind,ref,note,created,avail) VALUES(?,?,'withdrawal_back',?,?,?,?)").bind(w.user_id, w.amount, 'W' + w.id, note, Date.now(), Date.now())]);
      } else return json({ error: 'Unknown action' }, 400);
      return json({ ok: true });
    }
    if (path === '/api/wallet/admin/credit') {                   // goodwill credit or a correction, always with a reason the member sees
      const t = await env.DB.prepare('SELECT id FROM users WHERE lower(email)=lower(?) OR lower(name)=lower(?)').bind(String(b.who || '').trim(), String(b.who || '').trim()).first();
      const amt = r2(+b.amount || 0), note = String(b.note || '').trim().slice(0, 200);
      if (!t) return json({ error: 'No member with that email or username.' }, 404);
      if (!amt || Math.abs(amt) > 5000) return json({ error: 'Enter an amount between -5000 and 5000.' }, 400);
      if (!note) return json({ error: 'Write the reason. The member sees it in their history.' }, 400);
      await env.DB.prepare("INSERT INTO ledger(user_id,amount,kind,ref,note,created,avail) VALUES(?,?,'adjust',?,?,?,?)").bind(t.id, amt, 'admin:' + x.name, note, Date.now(), Date.now()).run();
      return json({ ok: true });
    }
    return json({ error: 'Unknown' }, 404);
  }
  if (await strikeOf(env, u)) return json({ error: 'Your account is suspended, so store credit can’t be used right now.', code: 'suspended' }, 403);
  if (await limited(env, 'wal:' + u.id, 12, 600e3)) return json({ error: 'Too many tries. Wait 10 minutes.' }, 429);
  if (path === '/api/wallet/pay') {                                // buy Lootwyn's own items with store credit
    const raw = (Array.isArray(b.items) ? b.items : []).slice(0, 20), names = {};
    const keys = raw.map(i => { const k = String((i && i.k) || i || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80); if (i && i.n) names[k] = String(i.n).slice(0, 80); return k; }).filter(Boolean);
    if (!keys.length) return json({ error: 'Your cart is empty.' }, 400);
    const its = [];
    for (const k of keys) {
      const r = await check(k, env, req);
      if (r.error || !r.house) return json({ error: 'One of the items isn’t available from Lootwyn right now. Remove it and try again.' }, 409);
      const e = its.find(i => i.k === k); if (e) e.q++; else its.push({ k, n: names[k] || k, q: 1, p: r.house.p });
    }
    const total = r2(its.reduce((s, i) => s + i.p * i.q, 0));
    if (b.expect && Math.abs(+b.expect - total) > 0.005) return json({ error: 'A price just changed. Check the new total and try again.', code: 'price', total }, 409);
    const nc = needCode(x); if (nc && !b.code) return nc;
    if (x.totp_secret && !(await secondFactor(env, x, b.code))) return json({ error: 'That code didn’t match. Use the newest code in your app.', code: 'need_code' }, 401);
    const id = newId(), t = Date.now();
    // take the money only if the balance covers it, in one statement, so two tabs can't spend it twice
    const d = await env.DB.prepare("INSERT INTO ledger(user_id,amount,kind,ref,note,created,avail) SELECT ?,?,'purchase',?,?,?,? WHERE (SELECT COALESCE(SUM(amount),0) FROM ledger WHERE user_id=? AND avail<=?)>=?")
      .bind(u.id, -total, id, its.map(i => i.n + (i.q > 1 ? ' ×' + i.q : '')).join(', ').slice(0, 200), t, t, u.id, t, total).run();
    if (!d.meta.changes) return json({ error: 'Your store credit doesn’t cover this order.', code: 'low' }, 409);
    const claim = dTok(16);
    await env.DB.prepare("INSERT INTO orders(id,user_id,email,items,total,status,method,attempts,created,updated,claim_token) VALUES(?,?,?,?,?,'paid','credit',0,?,?,?)").bind(id, u.id, x.email, JSON.stringify(its), total, t, t, claim).run();
    await dEvent(env, id, 'paid', 'buyer', 'Paid with store credit');
    return json({ ok: true, id, claim, total, ...(await balanceOf(env, u.id)) });
  }
  if (path === '/api/wallet/withdraw') {
    if (!seller) return json({ error: 'Store credit from refunds is spent on Lootwyn. Withdrawals are for sellers’ earnings.' }, 403);
    if (!x.totp_secret) return json({ error: 'Turn on 2-step verification in Settings first. It protects your money.', code: 'need2fa' }, 403);
    const amt = r2(+b.amount || 0), m = WD_METHODS[b.method] ? b.method : '', dest = String(b.to || '').trim().slice(0, 120);
    if (!m) return json({ error: 'Choose how you want to be paid.' }, 400);
    if (dest.length < 4) return json({ error: m === 'usdt' ? 'Paste your TRC20 wallet address.' : 'Type the email or account to pay.' }, 400);
    if (m === 'usdt' && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(dest)) return json({ error: 'That doesn’t look like a TRC20 address. It starts with T and has 34 characters.' }, 400);
    if ((m === 'paypal' || m === 'wise') && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(dest)) return json({ error: 'Type the email address of your ' + WD_METHODS[m] + ' account.' }, 400);
    if (amt < WD_MIN) return json({ error: `The smallest withdrawal is $${WD_MIN}.` }, 400);
    if (!b.code) return needCode(x);
    if (!(await secondFactor(env, x, b.code))) return json({ error: 'That code didn’t match. Use the newest code in your app.', code: 'need_code' }, 401);
    const t = Date.now();
    const d = await env.DB.prepare("INSERT INTO ledger(user_id,amount,kind,ref,note,created,avail) SELECT ?,?,'withdrawal',NULL,?,?,? WHERE (SELECT COALESCE(SUM(amount),0) FROM ledger WHERE user_id=? AND avail<=?)>=?")
      .bind(u.id, -amt, WD_METHODS[m] + ' · ' + dest, t, t, u.id, t, amt).run();
    if (!d.meta.changes) return json({ error: 'That’s more than your available balance.' }, 409);
    const w = await env.DB.prepare("INSERT INTO withdrawals(user_id,amount,method,dest,status,created,updated) VALUES(?,?,?,?,'requested',?,?) RETURNING id").bind(u.id, amt, m, dest, t, t).first();
    await env.DB.prepare('UPDATE ledger SET ref=? WHERE id=(SELECT MAX(id) FROM ledger WHERE user_id=? AND kind=\'withdrawal\')').bind('W' + w.id, u.id).run();
    return json({ ok: true, id: w.id, ...(await balanceOf(env, u.id)) });
  }
  return json({ error: 'Unknown' }, 404);
}
