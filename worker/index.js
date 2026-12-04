// Lootwyn on Cloudflare: serves the built site (./dist) and one live endpoint.
//
//   GET /api/check?k=<item key>   "Check now" on an item page
//
// Re-reads every rival price for ONE item, straight from each site, in a few seconds:
// BHOPP (our cost), Eldorado, G2G, MM2Cheap, Bloxxer, Luger.gg and BloxCart. StarPets needs a full
// browser, so it keeps the price from the last automatic check (marked as such). Each item can be
// re-checked at most once a minute: everyone pressing the button in that minute gets the same answer,
// so the other sites never see more than one lookup per item per minute from us.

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

async function bhoppCost(slug) {
  const d = await get(`${BH_API}/games/mm2/products/${encodeURIComponent(slug)}/offers`);
  const ps = (d.offers || []).filter(o => o.quantity > 0).map(o => o.amount / 100).sort((a, b) => a - b);
  return ps[0] || null;
}

let FEED = null, FEED_AT = 0;
async function feed(env, req) {
  if (!FEED || Date.now() - FEED_AT > 60000) {
    const r = await env.ASSETS.fetch(new Request(new URL('/img/prices.json', req.url)));
    FEED = await r.json(); FEED_AT = Date.now();
  }
  return FEED;
}

async function check(k, env, req) {
  const P = await feed(env, req), it = P.items[k];
  if (!it) return { error: 'unknown item' };
  const out = { k, at: new Date().toISOString(), cost: it.cost, costLive: false, c: [], live: [], kept: [] };
  const jobs = [];
  if (it.s) jobs.push(bhoppCost(it.s).then(p => { if (p) { out.cost = p; out.costLive = true; } }).catch(() => {}));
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
  return out;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === '/api/geo') {          // the visitor's country, for the currency suggestion (no location permission)
      return Response.json({ country: (req.cf && req.cf.country) || null }, { headers: { 'cache-control': 'private, no-store' } });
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
