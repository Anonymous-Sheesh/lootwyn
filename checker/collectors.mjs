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

export const COLLECT = async ({ site, keys }) => {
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

  else if (site === 'supreme') {
    // Supreme Values, the value list MM2 traders use. Every category page carries each item's value,
    // range, demand and stability in its HTML, so we read the pages the same way a visitor's browser does.
    const cats = ['sets', 'uniques', 'evos', 'ancients', 'vintages', 'chromas', 'godlies', 'legendaries', 'rares', 'uncommons', 'commons', 'pets', 'misc'];
    const num = t => { t = String(t || '').trim().replace(/,/g, ''); const m = t.match(/^([\d.]+)\s*([kKmM]?)$/); return m ? Math.round(+m[1] * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1)) : null; };
    const out = [];
    for (const c of cats) {
      const r = await fetch('/mm2/' + c); if (!r.ok) throw new Error(c + ' ' + r.status);
      const d = new DOMParser().parseFromString(await r.text(), 'text/html');
      let n0 = 0;
      for (const e of d.querySelectorAll('.itemcolumn')) {
        const a = e.querySelector('.itemlink'); if (!a) continue;
        const v = +e.dataset.value; if (!(v > 0)) continue;
        const rg = (e.querySelector('.itemrange')?.textContent || '').split('-').map(num);
        out.push({ c, n: a.textContent.trim(), u: a.getAttribute('href') || '/mm2/' + c, v,
          lo: rg.length === 2 ? rg[0] : null, hi: rg.length === 2 ? rg[1] : null,
          d: +e.dataset.demand || null, r: +e.dataset.rarity || null, st: e.dataset.stability || '', ch: e.dataset.changepct != null ? +e.dataset.changepct : null });
        n0++;
      }
      if (!n0) throw new Error('no items on ' + c);              // a challenge page or a new layout: keep the last good values
      await sleep(700);
    }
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
        if (ok.length) add((chroma ? 'Chroma ' : '') + name, ok[0][1], ok[0][6] ? `/mm2-shop/poi/${ok[0][6]}` : `/mm2-shop/pi/${id}?mm2-properties=${chroma ? 'chroma' : 'common'}`, { seller: ok[0][0], reviews: ok[0][2], rarity: rar });
      }
      await sleep(600);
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
          if (o) add(title, +o.display_price, url, { seller: o.username, level: o.user_level });
        } catch (e) {}
        await sleep(250);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  return rows;
};
