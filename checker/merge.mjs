// Turns raw rows from every site into img/prices.json: for each item the House can buy on BHOPP,
// the cheapest in-stock price on every other site that sells the SAME item, with a link to it.
export const nk = n => String(n).toLowerCase().replace(/\(\s*\d{4}\s*\)/g, '').replace(/^c\.\s*/, 'chroma ').replace(/[^a-z0-9]/g, '');

// Different shops spell items differently: "Harvester Gun 2021", "Ember Sickle Knife", "Mortal Bundle".
function keysOf(name) {
  let n = String(name).toLowerCase()
    .replace(/^murder mystery 2\s*>\s*/, '').replace(/\(\s*\d{4}\s*\)/g, ' ').replace(/\b(19|20)\d\d\b/g, ' ')
    .replace(/^c\.\s*/, 'chroma ').replace(/^(new|godly|ancient|vintage)\s+/, '').replace(/\bbundle\b/g, 'set');
  const full = n.replace(/[^a-z0-9]/g, '');
  const bare = full.replace(/(gun|knife)$/, '');
  return { full, bare };
}

export function merge(raw, sites, prevUpdated) {
  const bh = raw.bhopp || [];
  const items = {};
  for (const [n, p, u, x] of bh) {
    const k = nk(n);
    if (!items[k] || p < items[k].cost) {
      items[k] = { n, cost: p, bu: u, c: [] };
      if (x) {                                              // picture, tags and rarity from BHOPP's catalogue
        if (x.slug) items[k].s = x.slug;
        if (x.tags && x.tags.length) items[k].t = x.tags;
        if (x.rar) items[k].r = x.rar[0].toUpperCase() + x.rar.slice(1);
        if (x.cat) items[k].cat = x.cat;
        if (x.fair) items[k].fp = x.fair;
        if (x.comp && x.comp.length) items[k].comp = x.comp;
      }
    }
  }
  const label = (site, x) => site === 'eldorado' && x ? [x.seller, `${Number(x.reviews).toLocaleString('en-US')} reviews`]
    : site === 'g2g' && x ? [x.seller, `Seller level ${x.level}`] : ['In stock', 'Shop price'];

  for (const site of Object.keys(sites)) {
    if (site === 'bhopp' || !raw[site]) continue;
    const byFull = new Map(), byBare = new Map();
    for (const r of raw[site]) {
      const { full, bare } = keysOf(r[0]);
      (byFull.get(full) || byFull.set(full, []).get(full)).push(r);
      if (bare !== full) (byBare.get(bare) || byBare.set(bare, []).get(bare)).push(r);
    }
    for (const k in items) {
      const it = items[k];
      let cand = byFull.get(k) || byBare.get(k) || [];
      // a set sold under one of its items' names ("Sands Bundle" for the Beachy Set)
      if (!cand.length && it.comp) for (const c of it.comp) { const ak = nk(c) + 'set'; if (!items[ak] && byFull.get(ak)) { cand = byFull.get(ak); break; } }
      if (!cand.length) continue;
      // same name, different item (e.g. two years of "Peppermint"): only trust it if they agree on price
      const ps = cand.map(r => r[1]).sort((a, b) => a - b);
      if (new Set(cand.map(r => r[2])).size > 1 && ps[ps.length - 1] > ps[0] * 1.35) continue;
      const best = cand.reduce((a, b) => (b[1] < a[1] ? b : a));
      // a price wildly off our cost usually means a different item with the same name
      if (best[1] < it.cost * 0.3 || best[1] > it.cost * 8) continue;
      const [who, note] = label(site, best[3]);
      if (!it.r && site === 'eldorado' && best[3] && best[3].rarity) it.r = best[3].rarity;
      it.c.push(best[3] && best[3].m ? [site, Math.round(best[1] * 100) / 100, best[2], who, note, best[3].m] : [site, Math.round(best[1] * 100) / 100, best[2], who, note]);   // m: how to look this offer up again ("Check now")
    }
  }
  for (const k in items) items[k].c.sort((a, b) => a[1] - b[1]);
  return { v: 2, updated: new Date().toISOString(), prev: prevUpdated || null, sites, items };
}
