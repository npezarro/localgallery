// Files that are really one picture: RAW + JPEG, a Live Photo and its clip, and their sidecars.
import { extOf, SIDECAR } from './meta/index.js';

/** "IMG_1.CR3.xmp" and "IMG_1.xmp" both belong to "IMG_1". */
export function baseOf(name) {
  let e = extOf(name), b = e ? name.slice(0, -e.length - 1) : name;
  if (SIDECAR.has(e)) { const e2 = extOf(b); if (e2 && e2.length <= 4 && /^[a-z]\w*$/.test(e2)) b = b.slice(0, -e2.length - 1); }
  return b;
}
const RANK = { photo: 0, raw: 1, video: 2, side: 3 };
const WINDOW = 10_000;
const vague = (f) => f.takenSrc === 'file' || f.takenSrc === 'name';

/** Given the files of ONE folder, returns Map(file -> its lead file). Orphan sidecars map to null. */
export function stackFolder(files) {
  const by = new Map(), lead = new Map();
  for (const f of files) { const k = baseOf(f.name).toLowerCase().normalize('NFC'); const l = by.get(k); l ? l.push(f) : by.set(k, [f]); }
  for (const g of by.values()) {
    if (g.length === 1) { if (g[0].kind === 'side') lead.set(g[0], null); continue; }
    g.sort((a, b) => RANK[a.kind] - RANK[b.kind]);
    const heads = [];
    for (const f of g) {
      if (f.kind === 'side') { lead.set(f, heads[0] || null); continue; }
      const h = heads.find((x) => {
        const near = Math.abs((x.taken ?? 0) - (f.taken ?? 0)) <= WINDOW || vague(x) || vague(f);
        if (f.kind === 'raw') return x.kind === 'photo' && near;
        // A clip joins a still only when it looks like a Live Photo; otherwise it would be hidden behind it.
        if (f.kind === 'video') return x.kind === 'photo' && Math.abs((x.taken ?? 0) - (f.taken ?? 0)) <= WINDOW && f.dur > 0 && f.dur <= 6;
        return false;
      });
      if (h) lead.set(f, h); else heads.push(f);
    }
  }
  return lead;
}
