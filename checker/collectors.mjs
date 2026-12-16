// Each collector runs inside the real site's page (page.evaluate), so it uses the site's own
// data the same way a visitor's browser does. Every row: [name, priceUSD, path, extra?]
export const SITES = {
  bhopp:    { name: 'BHOPP',     base: 'https://bhopp.com',       url: 'https://bhopp.com/mm2/market?sort=price_desc' },
  eldorado: { name: 'Eldorado',  base: 'https://www.eldorado.gg', url: 'https://www.eldorado.gg/mm2-shop/i/204-2-0' },
  g2g:      { name: 'G2G',       base: 'https://www.g2g.com',     url: 'https://www.g2g.com/categories/rbl-item?q=murder+mystery+2&fa=b08c318c%3A928871b7' },
  mm2cheap: { name: 'MM2Cheap',  base: 'https://mm2.cheap',       url: 'https://mm2.cheap/' },
  bloxxer:  { name: 'Bloxxer',   base: 'https://bloxxer.gg',      url: 'https://bloxxer.gg/collections/murder-mystery-2' },
  luger:    { name: 'Luger.gg',  base: 'https://luger.gg',        url: 'https://luger.gg/collections/murder-mystery-2' },
  bloxcart: { name: 'BloxCart',  base: 'https://bloxcart.com',    url: 'https://bloxcart.com/store/murder-mystery-2/' },
  starpets: { name: 'StarPets',  base: 'https://starpets.gg',      url: 'https://starpets.gg/mm2' },
};

export const COLLECT = async ({ site, keys, sets }) => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const T0 = Date.now(), budget = ms => Date.now() - T0 < ms;           // hard time limit per site
  const fetch = (u, o = {}) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), 20000); return window.fetch(u, { ...o, signal: c.signal }).finally(() => clearTimeout(t)); };
  const rows = [];
  const add = (name, price, url, extra) => { price = +price; if (name && price > 0) rows.push(extra ? [name, price, url, extra] : [name, price, url]); };
  const nk = n => String(n).toLowerCase().replace(/\(\s*\d{4}\s*\)/g, '').replace(/^c\.\s*/, 'chroma ').replace(/[^a-z0-9]/g, '');

  if (site === 'bhopp') {
    // BHOPP's own data feed (the one its market page reads): every MM2 item with its cheapest
    // offer, picture, tags and rarity. Prices there are in cents.
    const API = 'https://api.sublimelistings.com:5000';
    try {
      for (let p = 1, pages = 1; p <= pages && p <= 60; p++) {
        const d = await (await fetch(`${API}/market?game=mm2&page=${p}`)).json();
        pages = d.pages || 1;
        for (const it of d.items || []) {
          if (!(it.minPrice > 0) || !(it.stock > 0)) continue;
          add(it.name, it.minPrice / 100, `/mm2/products/${it.slug}`, { slug: it.slug, img: it.avatar || '', tags: it.tags || [],
            rar: it.rarity || '', cat: it.category || '', fair: it.fairPrice ? it.fairPrice / 100 : null, sellers: it.sellers || 0 });
        }
        await sleep(150);
      }
      // what each set contains (Beachy Set = Beachy + Sands), so shops that call it "Sands Bundle" still match
      for (const r of rows) { const x = r[3]; if (!x || x.cat !== 'bundles') continue;
        try { const d = await (await fetch(`${API}/games/mm2/products/${encodeURIComponent(x.slug)}`)).json();
          x.comp = ((d.product && d.product.bundle) || []).map(b => b.name).filter(Boolean); } catch (e) {}
        await sleep(100); }
    } catch (e) { rows.length = 0; }
    if (!rows.length) {                                       // feed down: read the market page like a visitor
      for (let i = 0; i < 80; i++) {
        const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === 'Load more');
        if (!b) break; b.click(); await sleep(1500);
      }
      document.querySelectorAll('a[href^="/mm2/products/"]').forEach(a => {
        const n = a.querySelector('h2')?.innerText.trim(); const ps = [...a.querySelectorAll('p')].map(p => p.innerText.trim());
        const i = ps.indexOf('$'); if (i >= 0) add(n, ps[i + 1].replace(/,/g, ''), a.getAttribute('href'));
      });
    }
  }

  else if (site === 'bhopp-values') {
    // today's trade value for each item. BHOPP publishes the Supreme Values list numbers
    // (checked: 365 of 374 items identical), and unlike supremevalues.com it can be read from the cloud.
    const API = 'https://api.sublimelistings.com:5000';
    const out = {}; const todo = [...keys];
    const worker = async () => { while (todo.length && budget(4 * 60000)) { const slug = todo.shift();
      try { const v = await fetch(`${API}/games/mm2/products/${encodeURIComponent(slug)}/values?range=7d`).then(r => r.ok ? r.json() : null);
        const pts = ((v && v.points) || []).filter(x => x.value != null);
        if (pts.length) out[slug] = [pts[pts.length - 1].value, pts[0].value, pts[pts.length - 1].date];
      } catch (e) {} await sleep(80); } };
    await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
    return out;
  }

  else if (site === 'bhopp-history') {
    // daily market sales (average price, number sold) and trade value for each item
    const API = 'https://api.sublimelistings.com:5000';
    const out = {}; const todo = [...keys];
    const one = async slug => {
      try {
        const [s, v] = await Promise.all(['sales', 'values'].map(w => fetch(`${API}/games/mm2/products/${encodeURIComponent(slug)}/${w}?range=1y`).then(r => r.ok ? r.json() : null)));
        const S = ((s && s.points) || []).map(x => [x.date, x.avgPrice == null ? null : x.avgPrice / 100, x.sold || 0]);
        const V = ((v && v.points) || []).map(x => [x.date, x.value == null ? null : x.value]);
        while (S.length && S[0][1] == null) S.shift();            // the year view is padded with empty days before the first sale
        while (V.length && V[0][1] == null) V.shift();
        out[slug] = { s: S, v: V };
      } catch (e) {}
    };
    const worker = async () => { while (todo.length && budget(8 * 60000)) { await one(todo.shift()); await sleep(120); } };
    await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
    return out;
  }

  else if (site === 'eldorado') {
    const want = new Set(keys || []);
    async function J(u) { for (const w of [0, 20000, 45000, 90000]) { if (w) await sleep(w); const r = await fetch(u); if (r.status === 429) continue; try { return await r.json(); } catch (e) {} } throw new Error('blocked'); }
    const prods = [];
    for (let p = 1, tp = 1; p <= tp; p++) {
      const r = await J(`/api/v2/item-management/products?gameId=204&category=CustomItem&pageIndex=${p}&pageSize=24&useOfferAttributeSearch=true&useAutoDeliveryScores=true`);
      tp = r.totalPages || 1; (r.results || []).forEach(x => prods.push([x.productIdentifier, x.name, (x.rarity || {}).name || ''])); await sleep(250);
    }
    for (const [id, name, rar] of prods) {
      if (!budget(14 * 60000)) break;
      if (want.size && !want.has(nk(name)) && !want.has(nk('Chroma ' + name))) continue;
      const offs = [];
      try {
        for (let p = 1, tp = 1; p <= tp && p <= 6; p++) {
          const r = await J(`/api/v1/item-management/products/${id}?pageIndex=${p}&pageSize=50&useAutoDeliveryScores=true`);
          tp = r.totalPages || 1;
          (r.results || []).forEach(o => { const u = o.userOrderInfo || {}; const pr = ((o.offer.attributes || []).find(a => a.id === 'mm2-properties') || { values: [{}] }).values[0]?.name || '';
            offs.push([o.user.username, +o.offer.pricePerUnitInUSD.amount, u.ratingCount || 0, Math.round((u.reviewScore || 0) * 10) / 10, pr, +o.offer.quantity || 0, o.offer.id]); });
          await sleep(500);
        }
      } catch (e) { continue; }
      for (const chroma of [false, true]) {
        const ok = offs.filter(o => (chroma ? o[4] === 'Chroma' : o[4] !== 'Chroma') && o[2] >= 20 && o[3] >= 95 && o[5] > 0).sort((a, b) => a[1] - b[1]);
        // link straight to that seller's own offer page (/poi/<offer id>), not the item list
        if (ok.length) add((chroma ? 'Chroma ' : '') + name, ok[0][1], ok[0][6] ? `/mm2-shop/poi/${ok[0][6]}` : `/mm2-shop/pi/${id}?mm2-properties=${chroma ? 'chroma' : 'common'}`, { seller: ok[0][0], reviews: ok[0][2], rarity: rar, m: { pid: id, ch: chroma ? 1 : 0 } });
      }
      await sleep(600);
    }
    // Sets are not products on Eldorado: sellers list them as "Other" items with their own titles.
    // Search each set by name, keep only offers that really are that set, cheapest trusted seller wins.
    const T1 = Date.now(), rating = new Map();
    const norm = t => ' ' + String(t).toLowerCase().replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
    const trusted = async uid => { if (!rating.has(uid)) { try { const d = await J(`/api/orders/reviews/${uid}?pageIndex=1&pageSize=1`);
        const u = d.userOrderInfo || {}; rating.set(uid, [u.ratingCount || 0, u.reviewScore || 0]); } catch (e) { rating.set(uid, [0, 0]); } await sleep(250); }
      const [n, sc] = rating.get(uid); return n >= 20 && sc >= 95 ? n : 0; };
    for (const set of sets || []) {
      if (Date.now() - T1 > 4 * 60000 || !budget(15 * 60000)) break;
      const name = norm(set.n), chroma = / chroma /.test(name), full = / full /.test(name);
      const base = name.replace(/ (set|chroma|full) /g, ' ').trim();
      if (!base) continue;
      let res = [];
      try { res = (await J(`/api/v1/item-management/offers?gameId=204&category=CustomItem&searchQuery=${encodeURIComponent(set.n)}&pageIndex=1&pageSize=50`)).results || []; } catch (e) { continue; }
      const ok = res.map(o => { const t = norm(o.offer.offerTitle || ''); const pr = ((o.offer.attributes || []).find(a => a.id === 'mm2-properties') || { values: [{}] }).values[0]?.name || '';
          return { o, t, pr, p: +((o.offer.pricePerUnitInUSD || {}).amount) }; })
        .filter(x => x.p > 0 && +x.o.offer.quantity > 0 && x.t.includes(' ' + base + ' ') && / (set|bundle) /.test(x.t)
          && / chroma /.test(x.t) === chroma && (x.pr === 'Chroma') === chroma && / full /.test(x.t) === full)
        .sort((a, b) => a.p - b.p);
      for (const x of ok.slice(0, 8)) {
        const n = await trusted(x.o.user.id);
        if (n) { add(set.n, x.p, `/mm2-shop/oi/${x.o.offer.id}`, { seller: x.o.user.username, reviews: n, rarity: 'Set', m: { set: set.n } }); break; }
      }
      await sleep(400);
    }
  }

  else if (site === 'bloxxer' || site === 'luger' || site === 'mm2cheap') {
    const base = site === 'luger' ? '/collections/murder-mystery-2/products.json' : '/products.json';
    for (let p = 1; p < 30; p++) {
      const r = await fetch(`${base}?limit=250&page=${p}`).then(r => r.json()).catch(() => ({ products: [] }));
      if (!r.products || !r.products.length) break;
      r.products.filter(x => site !== 'bloxxer' || x.tags.some(t => /mm2|murder/i.test(t))).forEach(x => {
        const v = x.variants.filter(v => v.available); if (!v.length) return;
        add(x.title, Math.min(...v.map(v => +v.price)), `/products/${x.handle}`, { type: x.product_type || '' });
      });
      await sleep(300);
    }
  }

  else if (site === 'bloxcart') {
    const seen = new Set();
    for (const c of ['guns', 'knives', 'pets', 'bundles']) for (let p = 1; p < 40; p++) {
      const u = (await fetch(`/store/murder-mystery-2/products/${c}/?page=${p}`).then(r => r.text()).catch(() => '')).replace(/\\"/g, '"');
      const re = /\{"id":"(\d+)","variantId":"[^"]+","slug":"([^"]+)","name":"((?:[^"\\]|\\.)*)","game":"mm2","category":"([^"]+)"[^{}]*?"stock":(\d+),"price":\{"amount":([\d.]+),"currency":"USD"\},"discountPrice":\{"amount":([\d.]+)/g;
      let m, n = 0;
      while ((m = re.exec(u))) { if (seen.has(m[1])) continue; seen.add(m[1]); n++; if (+m[5] > 0) add(m[3], +m[7] > 0 ? Math.min(+m[6], +m[7]) : +m[6],  // the lower of the two is what the buyer pays (the other is the crossed-out price)
 `/murder-mystery-2/products/${m[4]}/${m[2]}-p${(+m[1]).toString(36)}`, { type: m[4] }); }
      if (!n) break; await sleep(300);
    }
  }

  else if (site === 'starpets') {
    const st = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$pinia.state.value;
    if (st.selectedCurrency.currency !== 'usd') { st.selectedCurrency.currency = 'usd'; await sleep(4000); }
    const el = [...document.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || document.scrollingElement;
    el.scrollTop = 0; await sleep(800);
    const M = new Map(); let stale = 0;
    for (let i = 0; i < 900 && stale < 15 && budget(6 * 60000); i++) {
      const b = M.size;
      document.querySelectorAll('a[href*="/mm2/shop/"]').forEach(a => M.set(a.getAttribute('href'), a.innerText));
      const more = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === 'Show more');
      if (more) { more.scrollIntoView(); more.click(); await sleep(900); }
      el.scrollTop += 700; window.scrollBy(0, 700); await sleep(450); stale = M.size === b ? stale + 1 : 0;
    }
    for (const [href, t] of M) {
      if (/Not available/.test(t)) continue;
      const parts = t.split('\n').map(s => s.trim()).filter(Boolean);
      const pi = parts.findIndex(s => /^[\d.,]+ \$$/.test(s)); if (pi < 0) continue;
      const name = parts.slice(pi + 1).find(s => !/^\+\d/.test(s) && !/^\d{4}$/.test(s));
      const year = parts.slice(pi + 1).find(s => /^\d{4}$/.test(s)) || '';
      add((parts[0] === 'C' ? 'Chroma ' : '') + name, parts[pi].replace(/[ $,]/g, ''), href, { type: href.split('/')[3], year });
    }
  }

  else if (site === 'g2g') {
    // 1) list every MM2 item group; 2) for the items we sell, open the group sorted cheapest first and
    // take the cheapest seller with a real track record (level 20+), linking to THAT seller's offer page.
    const want = new Set(keys || []);
    const kOf = t => { let n = String(t).toLowerCase().replace(/\(\s*\d{4}\s*\)/g, ' ').replace(/\b(19|20)\d\d\b/g, ' ').replace(/^c\.\s*/, 'chroma ').replace(/\bbundle\b/g, 'set').replace(/[^a-z0-9]/g, ''); return [n, n.replace(/(gun|knife)$/, '')]; };
    const groups = [];
    for (let p = 1; p < 40; p++) {
      const r = await fetch(`https://sls.g2g.com/offer/search?seo_term=rbl-item&q=murder+mystery+2&filter_attr=b08c318c:928871b7&page_size=100&page=${p}&sort=recommended&currency=USD&country=US`).then(r => r.json()).catch(() => ({}));
      const res = (r.payload && r.payload.results) || []; if (!res.length) break;
      res.forEach(x => { if (/^Murder Mystery 2 > /.test(x.title)) groups.push(x); });
      await sleep(400);
    }
    const todo = groups.filter(x => !want.size || kOf(x.title.replace(/^Murder Mystery 2 > /, '')).some(k => want.has(k)));
    const worker = async () => {
      while (todo.length && budget(10 * 60000)) {
        const x = todo.shift(), title = x.title.replace(/^Murder Mystery 2 > /, '');
        const g = x.offer_group.split('/').filter(Boolean).map(s => s.replace('#', ':')).filter(s => !s.startsWith('b08c318c'));
        const fa = ['b08c318c:928871b7', ...g].join('|');
        try {
          const r = await fetch(`https://sls.g2g.com/offer/search?seo_term=rbl-item&filter_attr=${encodeURIComponent(fa)}&sort=lowest_price&group=0&page_size=20&page=1&currency=USD&country=US`).then(r => r.json());
          const list = ((r.payload && r.payload.results) || []).filter(o => o.available_qty > 0);
          const o = list.find(o => (o.user_level || 0) >= 20);
          // If the cheapest seller is also a trusted one, link the item page sorted cheapest-first (that seller is shown first);
          // otherwise link straight to the trusted seller's own offer, so the price on the page is the price we show.
          const url = o && o === list[0]
            ? `/categories/rbl-item/offer/group?fa=${encodeURIComponent(fa)}&q=murder%20mystery%202&sort=lowest_price`
            : o && `/categories/rbl-item/offer/${o.offer_id}`;
          if (o) add(title, +o.display_price, url, { seller: o.username, level: o.user_level, m: { fa } });
        } catch (e) {}
        await sleep(250);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  // Each marketplace converts USD with its own rate (usually a few % worse than the bank's). Record the rate it really uses
  // for every currency it offers, checking the answer is in that currency before keeping it. Shops that only sell in USD get nothing.
  const PROBE = ['EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'RON', 'TRY', 'UAH', 'PKR', 'INR', 'AED', 'SAR', 'QAR', 'KWD', 'JPY', 'KRW', 'CNY', 'HKD', 'SGD', 'MYR', 'PHP', 'IDR', 'THB', 'BRL', 'MXN', 'ARS', 'ZAR', 'NGN', 'EGP'];
  const fx = {};
  try {
    if (site === 'eldorado') {
      const ck = v => { for (const d of ['', ';domain=.eldorado.gg', ';domain=www.eldorado.gg']) document.cookie = `eldoradogg_currencyPreference=${v};path=/${d}${v ? ';max-age=900' : ';max-age=0'}`; };
      for (const C of PROBE) {
        ck(''); ck(C);
        const r = await fetch('/api/v1/item-management/offers?gameId=204&category=CustomItem&pageIndex=1&pageSize=1').then(r => r.json()).catch(() => null);
        const x = r && r.results && r.results[0] && r.results[0].offer.exchangeRate;
        if (x && x.currency === C && x.exchangeRate > 0) fx[C] = +x.exchangeRate;
        await sleep(200);
      }
      ck(''); ck('USD');
    } else if (site === 'g2g') {
      const q = C => fetch(`https://sls.g2g.com/offer/search?seo_term=rbl-item&q=murder+mystery+2&filter_attr=b08c318c:928871b7&page_size=20&sort=highest_price&currency=${C}&country=US`).then(r => r.json()).then(r => (r.payload && r.payload.results) || []).catch(() => []);
      const usd = new Map((await q('USD')).filter(o => +o.display_price >= 20).map(o => [o.offer_id || o.offer_group, +o.display_price]));
      for (const C of PROBE) {
        const v = (await q(C)).filter(o => o.display_currency === C && usd.has(o.offer_id || o.offer_group)).map(o => +o.display_price / usd.get(o.offer_id || o.offer_group)).sort((a, b) => a - b);
        if (v.length) fx[C] = Math.round(v[v.length >> 1] * 1e6) / 1e6;
        await sleep(250);
      }
    } else if (site === 'starpets') {
      const st = document.querySelector('#__nuxt').__vue_app__.config.globalProperties.$pinia.state.value;
      st.selectedCurrency.currency = 'eur'; await sleep(5000);
      const r = (st['currency-rate'] || {}).rates || {};
      if (r['usd-eur'] > 0) fx.EUR = +r['usd-eur'];
      st.selectedCurrency.currency = 'usd'; await sleep(1500);
    }
  } catch (e) {}
  if (Object.keys(fx).length) rows.push(['__fx__', 0, '', { rates: fx }]);
  return rows;
};
