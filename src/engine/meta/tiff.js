// TIFF/EXIF directory reader. Used for EXIF blocks and for every TIFF-shaped raw format.
// `get(offset, length)` returns a Buffer (possibly short) so the same code reads from memory or disk.

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4, 8, 8, 8, 8];

export class Tiff {
  constructor(get, base = 0) {
    this.get = get;
    this.base = base;
    const h = get(base, 8);
    if (h.length < 8) throw new Error('short TIFF header');
    const bo = h.toString('latin1', 0, 2);
    if (bo !== 'II' && bo !== 'MM') throw new Error('not TIFF');
    this.le = bo === 'II';
    this.first = this.le ? h.readUInt32LE(4) : h.readUInt32BE(4);
  }
  u16(b, o) { return this.le ? b.readUInt16LE(o) : b.readUInt16BE(o); }
  u32(b, o) { return this.le ? b.readUInt32LE(o) : b.readUInt32BE(o); }

  /** Read one directory: Map(tag -> {type, count, value offset}) plus the next directory's offset. */
  ifd(off) {
    const tags = new Map();
    const head = this.get(this.base + off, 2);
    if (head.length < 2) return { tags, next: 0 };
    const n = this.u16(head, 0);
    if (!n || n > 1000) return { tags, next: 0 };
    const b = this.get(this.base + off + 2, n * 12 + 4);
    for (let i = 0; i < n && i * 12 + 12 <= b.length; i++) {
      const o = i * 12;
      const type = this.u16(b, o + 2);
      const count = this.u32(b, o + 4);
      const size = (TYPE_SIZE[type] || 1) * count;
      tags.set(this.u16(b, o), {
        type, count, size,
        inline: size <= 4 ? Buffer.from(b.subarray(o + 8, o + 12)) : null,
        off: this.u32(b, o + 8),
      });
    }
    const next = b.length >= n * 12 + 4 ? this.u32(b, n * 12) : 0;
    return { tags, next };
  }

  bytes(e, max = 65536) {
    if (!e) return null;
    if (e.inline) return e.inline.subarray(0, e.size);
    return this.get(this.base + e.off, Math.min(e.size, max));
  }
  str(e) {
    const b = this.bytes(e, 4096);
    if (!b) return undefined;
    const z = b.indexOf(0);
    const s = b.toString('utf8', 0, z < 0 ? b.length : z).trim();
    return s || undefined;
  }
  nums(e, max = 64) {
    if (!e) return [];
    const b = this.bytes(e, max * 8);
    const sz = TYPE_SIZE[e.type] || 1;
    const out = [];
    for (let i = 0; i < Math.min(e.count, max) && (i + 1) * sz <= b.length; i++) {
      const o = i * sz;
      switch (e.type) {
        case 3: out.push(this.u16(b, o)); break;
        case 8: out.push(this.le ? b.readInt16LE(o) : b.readInt16BE(o)); break;
        case 4: case 13: out.push(this.u32(b, o)); break;
        case 9: out.push(this.le ? b.readInt32LE(o) : b.readInt32BE(o)); break;
        case 5: { const d = this.u32(b, o + 4); out.push(d ? this.u32(b, o) / d : 0); break; }
        case 10: {
          const [a, d] = this.le ? [b.readInt32LE(o), b.readInt32LE(o + 4)] : [b.readInt32BE(o), b.readInt32BE(o + 4)];
          out.push(d ? a / d : 0); break;
        }
        case 11: out.push(this.le ? b.readFloatLE(o) : b.readFloatBE(o)); break;
        case 12: out.push(this.le ? b.readDoubleLE(o) : b.readDoubleBE(o)); break;
        default: out.push(b[o]);
      }
    }
    return out;
  }
  num(e) { return this.nums(e, 1)[0]; }
}

/** "2026:12:31 14:03:22" -> floating milliseconds (the camera's wall clock, held as if it were UTC). */
export function exifDate(s, subsec) {
  const m = /^\s*(\d{4})[:\-/.](\d{1,2})[:\-/.](\d{1,2})[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/.exec(s || '');
  if (!m) return undefined;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => +(x || 0));
  if (y < 1800 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59) return undefined;
  const frac = subsec && /^\d+/.test(subsec) ? Math.floor(+`0.${/^\d+/.exec(subsec)[0]}` * 1000) : 0;
  return Date.UTC(y, mo - 1, d, h, mi, Math.min(se, 59), frac);
}

const gps = (t, ref, e) => {
  const v = t.nums(e, 3);
  if (v.length < 2) return undefined;
  const deg = v[0] + v[1] / 60 + (v[2] || 0) / 3600;
  if (!Number.isFinite(deg) || deg > 180) return undefined;
  return /^[SW]/i.test(t.str(ref) || '') ? -deg : deg;
};

export function applyExifIfd(t, ex, m) {
  const orig = exifDate(t.str(ex.get(0x9003)), t.str(ex.get(0x9291)));
  const digi = exifDate(t.str(ex.get(0x9004)), t.str(ex.get(0x9292)));
  if (orig !== undefined || digi !== undefined) { m.taken = orig ?? digi; m.takenSrc = 'exif'; }
  const off = /^([+-])(\d\d):(\d\d)/.exec(t.str(ex.get(0x9011)) || t.str(ex.get(0x9010)) || '');
  if (off) m.offsetMin = (off[1] === '-' ? -1 : 1) * (+off[2] * 60 + +off[3]);
  m.exposure ??= t.num(ex.get(0x829a));
  m.fnum ??= t.num(ex.get(0x829d));
  m.iso ??= t.num(ex.get(0x8827));
  m.focal ??= t.num(ex.get(0x920a));
  m.lens ??= t.str(ex.get(0xa434));
  const w = t.num(ex.get(0xa002)), h = t.num(ex.get(0xa003));
  if (w > 1 && h > 1) { m.exifW = w; m.exifH = h; }
}

export function applyGpsIfd(t, g, m) {
  const lat = gps(t, g.get(1), g.get(2)), lon = gps(t, g.get(3), g.get(4));
  if (lat !== undefined && lon !== undefined && (lat || lon)) { m.lat = lat; m.lon = lon; }
}

/**
 * Read IFD0, its chain, SubIFDs, EXIF and GPS. Collects embedded JPEGs (absolute file offsets)
 * into m.previews so thumbnails of raw files never need a raw decoder.
 */
export function readTiff(get, base, m, { raw = false } = {}) {
  const t = new Tiff(get, base);
  const seen = new Set();
  const queue = [[t.first, 'main']];
  let index = 0;
  while (queue.length && index < 24) {
    const [off, where] = queue.shift();
    if (!off || seen.has(off)) continue;
    seen.add(off);
    const { tags, next } = t.ifd(off);
    if (!tags.size) continue;
    if (index === 0) {
      m.make ??= t.str(tags.get(0x010f));
      m.model ??= t.str(tags.get(0x0110));
      const o = t.num(tags.get(0x0112));
      if (o >= 1 && o <= 8) m.orientation ??= o;
      m.caption ??= t.str(tags.get(0x010e));
      const r = t.num(tags.get(0x4746));
      if (r >= 1 && r <= 5) m.rating ??= r;
      const xp = tags.get(0x9c9e); // Windows "Tags" field, UTF-16
      if (xp) m.tags = [...(m.tags || []), ...t.bytes(xp).toString('utf16le').replace(/\0+$/, '').split(';').map((s) => s.trim()).filter(Boolean)];
      if (tags.has(0x02bc)) m.xmpRaw ??= t.bytes(tags.get(0x02bc), 1 << 20).toString('utf8');
      const modified = exifDate(t.str(tags.get(0x0132)));
      if (modified !== undefined) m.modified = modified;
      // Panasonic RW2 keeps its preview JPEG in a private tag.
      const pana = tags.get(0x002e);
      if (raw && pana && pana.size > 1000) (m.previews ??= []).push({ off: base + pana.off, len: pana.size });
    }
    if (tags.has(0x8769)) applyExifIfd(t, t.ifd(t.num(tags.get(0x8769))).tags, m);
    if (tags.has(0x8825)) applyGpsIfd(t, t.ifd(t.num(tags.get(0x8825))).tags, m);

    const w = t.num(tags.get(0x0100)), h = t.num(tags.get(0x0101));
    if (w > 0 && h > 0 && w * h > (m.width || 0) * (m.height || 0)) { m.width = w; m.height = h; }
    const jo = t.num(tags.get(0x0201)), jl = t.num(tags.get(0x0202));
    if (jo && jl > 100) (m.previews ??= []).push({ off: base + jo, len: jl, w, h });
    const comp = t.num(tags.get(0x0103)), photo = t.num(tags.get(0x0106));
    const so = tags.get(0x0111), sl = tags.get(0x0117);
    // Strip-stored JPEG. Sensor data is also "JPEG" (lossless), so the colour space must say it's a picture.
    if (so && sl && so.count === 1 && (comp === 6 || comp === 7) && (photo === 6 || photo === 2 || (photo === undefined && index === 0))) {
      const len = t.num(sl);
      if (len > 100) (m.previews ??= []).push({ off: base + t.num(so), len, w, h });
    }
    if (tags.has(0x014a)) for (const s of t.nums(tags.get(0x014a), 8)) queue.push([s, 'sub']);
    if (where === 'main' && next) queue.push([next, 'main']);
    index++;
  }
  return m;
}
