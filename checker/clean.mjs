// remove a flat or see-through backdrop that touches the picture's edges (flood fill from the border)
import sharp from 'sharp';
export async function cleanBg(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, N = W * H;
  const at = i => i * 4;
  // the backdrop colour: the most common visible colour on the border
  const cnt = new Map(); let vis = 0;
  const border = [];
  for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) border.push(y * W, y * W + W - 1);
  for (const p of border) { const o = at(p); if (data[o + 3] > 20) { vis++; const k = (data[o] >> 3) + ',' + (data[o + 1] >> 3) + ',' + (data[o + 2] >> 3); cnt.set(k, (cnt.get(k) || 0) + 1); } }
  if (vis < border.length * 0.15) return null;                        // edges already clear: nothing to do
  const [kr, kg, kb] = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0][0].split(',').map(v => v * 8 + 4);
  const near = o => data[o + 3] < 235 && Math.abs(data[o] - kr) + Math.abs(data[o + 1] - kg) + Math.abs(data[o + 2] - kb) < 48;
  const seen = new Uint8Array(N), st = [];
  for (const p of border) { const o = at(p); if (data[o + 3] <= 20 || near(o)) { seen[p] = 1; st.push(p); } }
  while (st.length) { const p = st.pop(), o = at(p); data[o + 3] = 0;
    const x = p % W, y = (p / W) | 0;
    for (const q of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1]) {
      if (q < 0 || seen[q]) continue; const oq = at(q);
      if (data[oq + 3] <= 20 || near(oq)) { seen[q] = 1; st.push(q); } } }
  return sharp(data, { raw: { width: W, height: H, channels: 4 } }).webp({ quality: 86, alphaQuality: 90 }).toBuffer();
}
