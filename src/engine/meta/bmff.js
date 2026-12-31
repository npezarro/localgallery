// ISO base media boxes: HEIC/HEIF/AVIF, Canon CR3, MP4 and MOV.
import { readTiff, exifDate, Tiff, applyExifIfd, applyGpsIfd } from './tiff.js';
import { applyXmp } from './xmp.js';

const CANON = '85c0b687820f11e08111f4ce462b6a48';
const CANON_PREVIEW = 'eaf42b5e1c984b88b9fbb7dc406e4d16';
const XMP_UUID = 'be7acfcb97a942e89c71999491e3afac';
const EPOCH_1904 = 2082844800;

/** Walk the boxes in [start, end). Yields {type, off, body, end}. Only headers are read. */
function* boxes(get, start, end) {
  let p = start;
  while (p + 8 <= end) {
    const h = get(p, 32);
    if (h.length < 8) return;
    let size = h.readUInt32BE(0), hdr = 8;
    const type = h.toString('latin1', 4, 8);
    if (size === 1) { if (h.length < 16) return; size = Number(h.readBigUInt64BE(8)); hdr = 16; }
    else if (size === 0) size = end - p;
    if (size < hdr) return;
    let uuid;
    if (type === 'uuid') { uuid = h.toString('hex', hdr, hdr + 16); hdr += 16; }
    yield { type, uuid, off: p, body: p + hdr, end: Math.min(p + size, end) };
    p += size;
  }
}
const find = (get, box, type) => { for (const b of boxes(get, box.body, box.end)) if (b.type === type) return b; };

function canonBlock(get, box, m, start = box.body) {
  for (const b of boxes(get, start, box.end)) {
    if (b.type === 'CMT1') readTiff(get, b.body, m);
    else if (b.type === 'CMT2') { const t = new Tiff(get, b.body); applyExifIfd(t, t.ifd(t.first).tags, m); }
    else if (b.type === 'CMT4') { const t = new Tiff(get, b.body); applyGpsIfd(t, t.ifd(t.first).tags, m); }
    else if (b.type === 'THMB') {
      const h = get(b.body, 16);
      const v = h[0], len = h.readUInt32BE(8);
      if (len > 100) (m.previews ??= []).push({ off: b.body + (v === 0 ? 16 : 16), len, w: h.readUInt16BE(4), h: h.readUInt16BE(6) });
    }
  }
}

function track(get, trak, m, isRaw) {
  const mdia = find(get, trak, 'mdia');
  if (!mdia) return;
  const hdlr = find(get, mdia, 'hdlr');
  const kind = hdlr && get(hdlr.body + 8, 4).toString('latin1');
  if (kind !== 'vide') return;
  if (!isRaw) {
    const tk = find(get, trak, 'tkhd');
    if (tk) {
      const b = get(tk.body, 104);
      const o = b[0] === 1 ? 52 : 40; // matrix
      if (b.length >= o + 44) {
        const a = b.readInt32BE(o), c = b.readInt32BE(o + 4);
        const w = b.readUInt32BE(o + 36) >>> 16, h = b.readUInt32BE(o + 40) >>> 16;
        if (w && h) { const side = a === 0 && c !== 0; m.width = side ? h : w; m.height = side ? w : h; }
      }
    }
    return;
  }
  // CR3: the first track is a full-size JPEG.
  const stbl = (() => { const mi = find(get, mdia, 'minf'); return mi && find(get, mi, 'stbl'); })();
  if (!stbl) return;
  const stsd = find(get, stbl, 'stsd');
  const ent = stsd && get(stsd.body + 8, 90);
  if (!ent || ent.length < 90 || ent.toString('latin1', 4, 8) !== 'CRAW') return;
  const w = ent.readUInt16BE(32), h = ent.readUInt16BE(34);
  if (w * h > (m.width || 0) * (m.height || 0)) { m.width = w; m.height = h; }
  const sub = get(stsd.body + 8, 200).toString('latin1');
  if (!sub.includes('JPEG')) return;
  const sz = find(get, stbl, 'stsz'), co = find(get, stbl, 'co64') || find(get, stbl, 'stco');
  if (!sz || !co) return;
  const s = get(sz.body, 16), c = get(co.body, 16);
  const len = s.readUInt32BE(4) || s.readUInt32BE(12);
  const off = co.type === 'co64' ? Number(c.readBigUInt64BE(8)) : c.readUInt32BE(8);
  if (len > 1000) (m.previews ??= []).push({ off, len, w, h });
}

function appleMeta(get, meta, m) {
  // QuickTime 'meta' has no version field; ISO 'meta' does.
  const probe = get(meta.body, 8);
  const start = probe.toString('latin1', 4, 8).match(/^(hdlr|keys|ilst)$/) ? meta.body : meta.body + 4;
  let keys = [], ilst;
  for (const b of boxes(get, start, meta.end)) {
    if (b.type === 'keys') {
      const d = get(b.body, Math.min(b.end - b.body, 65536));
      let p = 8;
      for (let i = d.readUInt32BE(4); i > 0 && p + 8 <= d.length; i--) { const n = d.readUInt32BE(p); if (n < 8) break; keys.push(d.toString('utf8', p + 8, p + n)); p += n; }
    } else if (b.type === 'ilst') ilst = b;
  }
  if (!ilst || !keys.length) return;
  for (const b of boxes(get, ilst.body, ilst.end)) {
    const key = keys[Buffer.from(b.type, 'latin1').readUInt32BE(0) - 1];
    const data = find(get, b, 'data');
    if (!key || !data) continue;
    const val = get(data.body + 8, Math.min(data.end - data.body - 8, 4096)).toString('utf8');
    if (key === 'com.apple.quicktime.creationdate') {
      const d = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)([+-]\d\d):?(\d\d)/.exec(val);
      if (d) { m.taken = Date.UTC(+d[1], d[2] - 1, +d[3], +d[4], +d[5], +d[6]); m.takenSrc = 'video'; m.offsetMin = +d[7] * 60 + Math.sign(+d[7] || 1) * +d[8]; }
    } else if (key === 'com.apple.quicktime.make') m.make ??= val;
    else if (key === 'com.apple.quicktime.model') m.model ??= val;
    else if (key === 'com.apple.quicktime.location.ISO6709') iso6709(val, m);
  }
}
function iso6709(v, m) {
  const g = /^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/.exec(v);
  if (g && (+g[1] || +g[2])) { m.lat = +g[1]; m.lon = +g[2]; }
}

/** Movie timestamps are UTC, photo timestamps are wall clock. Bring them to this computer's wall clock. */
const utcToLocal = (ms) => ms - new Date(ms).getTimezoneOffset() * 60000;

function movie(get, moov, m, isRaw) {
  let created;
  for (const b of boxes(get, moov.body, moov.end)) {
    if (b.type === 'mvhd') {
      const h = get(b.body, 32), v1 = h[0] === 1;
      const secs = v1 ? Number(h.readBigUInt64BE(4)) : h.readUInt32BE(4);
      const scale = h.readUInt32BE(v1 ? 20 : 12);
      const dur = v1 ? Number(h.readBigUInt64BE(24)) : h.readUInt32BE(16);
      if (scale && dur && !isRaw) m.duration = dur / scale;
      if (secs > EPOCH_1904) created = (secs - EPOCH_1904) * 1000;
    } else if (b.type === 'trak') track(get, b, m, isRaw);
    else if (b.type === 'uuid' && b.uuid === CANON) canonBlock(get, b, m);
    else if (b.type === 'meta') appleMeta(get, b, m);
    else if (b.type === 'udta') {
      for (const u of boxes(get, b.body, b.end)) {
        if (u.type === 'meta') appleMeta(get, u, m);
        else if (u.type === '\xa9xyz') iso6709(get(u.body + 4, Math.min(64, u.end - u.body - 4)).toString('latin1'), m);
        else if (u.type === 'CNTH') { // older Canon: an EXIF thumbnail carrying the camera's own clock
          const d = find(get, u, 'CNDA');
          if (d) { const at = get(d.body, 64).indexOf('Exif\0\0', 0, 'latin1'); if (at > 0) { const t = {}; try { readTiff(get, d.body + at + 6, t); } catch {} if (t.taken !== undefined) { m.taken = t.taken; m.takenSrc = 'exif'; } m.make ??= t.make; m.model ??= t.model; } }
        }
      }
    }
  }
  if (m.taken === undefined && created !== undefined) { m.taken = utcToLocal(created); m.takenSrc = 'video'; }
}

function heifMeta(get, meta, m) {
  const items = new Map(); let loc = null, primary = 0, iprp = null, idat = null;
  for (const b of boxes(get, meta.body + 4, meta.end)) {
    const len = b.end - b.body;
    if (b.type === 'pitm') { const d = get(b.body, 8); primary = d[0] ? d.readUInt32BE(4) : d.readUInt16BE(4); }
    else if (b.type === 'iinf') {
      const v = get(b.body, 1)[0];
      for (const e of boxes(get, b.body + (v ? 8 : 6), b.end)) {
        if (e.type !== 'infe') continue;
        const d = get(e.body, Math.min(96, e.end - e.body));
        const wide = d[0] >= 3;
        const id = wide ? d.readUInt32BE(4) : d.readUInt16BE(4);
        const o = (wide ? 8 : 6) + 2;
        items.set(id, { type: d.toString('latin1', o, o + 4), rest: d.toString('latin1', o + 4) });
      }
    } else if (b.type === 'iloc') loc = get(b.body, Math.min(len, 1 << 20));
    else if (b.type === 'iprp') iprp = b;
    else if (b.type === 'idat') idat = b;
  }
  const where = new Map();
  if (loc) {
    const v = loc[0]; let p = 4;
    const os = loc[p] >> 4, ls = loc[p] & 15, bs = loc[p + 1] >> 4, is = v ? loc[p + 1] & 15 : 0; p += 2;
    const rd = (n) => { let x = 0; for (let i = 0; i < n; i++) x = x * 256 + loc[p++]; return x; };
    const n = v < 2 ? rd(2) : rd(4);
    for (let i = 0; i < n && p < loc.length; i++) {
      const id = v < 2 ? rd(2) : rd(4);
      const method = v ? rd(2) & 15 : 0;
      rd(2); const base = rd(bs); const ext = rd(2);
      for (let k = 0; k < ext; k++) { if (is) rd(is); const o = rd(os), l = rd(ls); if (!k) where.set(id, { off: base + o + (method === 1 && idat ? idat.body : 0), len: l }); }
    }
  }
  for (const [id, it] of items) {
    const w = where.get(id);
    if (!w) continue;
    if (it.type === 'Exif') {
      const h = get(w.off, 4); if (h.length < 4) continue;
      try { readTiff(get, w.off + 4 + h.readUInt32BE(0), m); } catch {}
    } else if (it.type === 'mime' && it.rest.includes('rdf+xml')) applyXmp(get(w.off, w.len).toString('utf8'), m);
  }
  m.width = m.height = 0;
  if (iprp) {
    const props = [], ipco = find(get, iprp, 'ipco'), ipma = find(get, iprp, 'ipma');
    if (ipco) for (const b of boxes(get, ipco.body, ipco.end)) {
      if (b.type === 'ispe') { const d = get(b.body, 12); props.push({ w: d.readUInt32BE(4), h: d.readUInt32BE(8) }); }
      else if (b.type === 'irot') props.push({ rot: get(b.body, 1)[0] & 3 });
      else props.push(null);
    }
    let mine = [];
    if (ipma) {
      const d = get(ipma.body, Math.min(ipma.end - ipma.body, 1 << 20));
      const wide = d[0] >= 1, big = d[3] & 1; let p = 4; let n = d.readUInt32BE(p); p += 4;
      while (n-- > 0 && p < d.length - 3) {
        const id = wide ? d.readUInt32BE(p) : d.readUInt16BE(p); p += wide ? 4 : 2;
        const c = d[p++]; const l = [];
        for (let i = 0; i < c; i++) { l.push(big ? d.readUInt16BE(p) & 0x7fff : d[p] & 0x7f); p += big ? 2 : 1; }
        if (id === primary) mine = l.map((i) => props[i - 1]).filter(Boolean);
      }
    }
    const size = mine.find((x) => x.w) || props.filter((x) => x?.w).sort((a, b) => b.w * b.h - a.w * a.h)[0];
    const rot = mine.find((x) => x.rot !== undefined)?.rot || 0;
    if (size) { m.width = rot & 1 ? size.h : size.w; m.height = rot & 1 ? size.w : size.h; }
  }
  m.orientation = 1; // rotation is part of the image itself in HEIF; decoders already apply it
}

export function readBmff(get, size, m) {
  const brand = get(8, 4).toString('latin1');
  const isRaw = brand === 'crx ';
  const isStill = /^(hei|hev|mif|msf|avi|j2k)/.test(brand); // Sony MP4s also carry a top-level 'meta' box
  for (const b of boxes(get, 0, size)) {
    if (b.type === 'moov') movie(get, b, m, isRaw);
    else if (b.type === 'meta' && isStill) heifMeta(get, b, m);
    else if (b.type === 'uuid' && b.uuid === CANON_PREVIEW) {
      for (const p of boxes(get, b.body + 8, b.end)) if (p.type === 'PRVW') {
        const h = get(p.body, 16), len = h.readUInt32BE(12);
        if (len > 1000) (m.previews ??= []).push({ off: p.body + 16, len, w: h.readUInt16BE(6), h: h.readUInt16BE(8) });
      }
    } else if (b.type === 'uuid' && b.uuid === XMP_UUID && b.end - b.body < 4e6) applyXmp(get(b.body, b.end - b.body).toString('utf8'), m);
    else if (isRaw && b.type === 'mdat') break;
  }
  return m;
}
export { exifDate, utcToLocal };
