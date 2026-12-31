// readMeta(path): when a photo or video was taken, its size, and where its embedded previews are.
// Reads only headers: a 60 MB raw file costs a few hundred KB of I/O.
import fs from 'node:fs';
import path from 'node:path';
import { readTiff } from './tiff.js';
import { readBmff, utcToLocal } from './bmff.js';
import { applyXmp } from './xmp.js';

const set = (s) => new Set(s.split(' '));
export const PHOTO = set('jpg jpeg jpe jfif heic heif hif avif png webp gif tif tiff bmp');
export const RAW = set('cr3 cr2 crw nef nrw arw srf sr2 dng raf orf ori rw2 rwl pef srw x3f erf mrw 3fr fff iiq kdc dcr mos mef');
export const VIDEO = set('mp4 mov m4v 3gp 3g2 avi mts m2ts mkv webm mpg mpeg wmv insv');
export const SIDECAR = set('xmp aae thm wav lrv');

export const extOf = (name) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };
export function kindOf(name) {
  const e = extOf(name);
  return PHOTO.has(e) ? 'photo' : RAW.has(e) ? 'raw' : VIDEO.has(e) ? 'video' : null;
}

/** Positional reader with one large cached window, so header hopping costs few system calls. */
export class Reader {
  constructor(file, window = 131072) {
    this.fd = fs.openSync(file, 'r');
    this.size = fs.fstatSync(this.fd).size;
    this.window = window;
    this.buf = Buffer.alloc(0); this.at = 0;
    this.get = this.get.bind(this);
  }
  get(off, len) {
    if (off < 0 || off >= this.size || len <= 0) return Buffer.alloc(0);
    len = Math.min(len, this.size - off);
    if (off < this.at || off + len > this.at + this.buf.length) {
      const want = Math.min(Math.max(len, this.window), this.size - off);
      const b = Buffer.allocUnsafe(want);
      const n = fs.readSync(this.fd, b, 0, want, off);
      if (len > this.window * 4) return b.subarray(0, Math.min(n, len));
      this.buf = b.subarray(0, n); this.at = off;
    }
    return this.buf.subarray(off - this.at, off - this.at + len);
  }
  close() { fs.closeSync(this.fd); }
}

function readJpeg(get, base, end, m) {
  let p = base + 2;
  for (let i = 0; i < 64 && p + 4 < end; i++) {
    const h = get(p, 64);
    if (h.length < 4 || h[0] !== 0xff) break;
    const k = h[1];
    if (k === 0xff) { p++; continue; }
    if (k === 0xda || k === 0xd9) break;
    const len = h.readUInt16BE(2);
    if (k === 0xe1) {
      if (h.toString('latin1', 4, 10) === 'Exif\0\0') { try { readTiff(get, p + 10, m); } catch {} }
      else if (h.toString('latin1', 4, 32).startsWith('http://ns.adobe.com/xap/1.0/')) applyXmp(get(p + 33, len - 31).toString('utf8'), m);
    } else if (k >= 0xc0 && k <= 0xcf && k !== 0xc4 && k !== 0xc8 && k !== 0xcc) {
      m.height = h.readUInt16BE(5); m.width = h.readUInt16BE(7); if (k === 0xc3) m.lossless = true;
      break;
    }
    p += 2 + len;
  }
  return m;
}

function readPng(get, size, m) {
  let p = 8;
  for (let i = 0; i < 200 && p + 12 <= size; i++) {
    const h = get(p, 24), len = h.readUInt32BE(0), type = h.toString('latin1', 4, 8);
    if (type === 'IHDR') { m.width = h.readUInt32BE(8); m.height = h.readUInt32BE(12); }
    else if (type === 'eXIf') { try { readTiff(get, p + 8, m); } catch {} }
    else if (type === 'iTXt' && len < 2e6) { const s = get(p + 8, len).toString('utf8'); if (s.startsWith('XML:com.adobe.xmp')) applyXmp(s, m); }
    else if (type === 'IDAT' && m.taken !== undefined) break;
    else if (type === 'IEND') break;
    p += 12 + len;
  }
}

function readWebp(get, size, m) {
  let p = 12;
  for (let i = 0; i < 50 && p + 8 <= size; i++) {
    const h = get(p, 32), type = h.toString('latin1', 0, 4), len = h.readUInt32LE(4);
    if (type === 'VP8X') { m.width = 1 + h.readUIntLE(12, 3); m.height = 1 + h.readUIntLE(15, 3); }
    else if (type === 'VP8 ' && !m.width) { m.width = h.readUInt16LE(14) & 0x3fff; m.height = h.readUInt16LE(16) & 0x3fff; }
    else if (type === 'VP8L' && !m.width) { const b = h.readUInt32LE(9); m.width = 1 + (b & 0x3fff); m.height = 1 + ((b >> 14) & 0x3fff); }
    else if (type === 'EXIF') { const o = get(p + 8, 6).toString('latin1') === 'Exif\0\0' ? 6 : 0; try { readTiff(get, p + 8 + o, m); } catch {} }
    else if (type === 'XMP ') applyXmp(get(p + 8, len).toString('utf8'), m);
    p += 8 + len + (len & 1);
  }
}

/** Last resort for raw formats that hide their preview: find the embedded JPEGs by their markers. */
export function findJpegs(get, size, limit = 24 << 20) {
  const out = [], step = 1 << 20;
  for (let p = 0; p < Math.min(size, limit); p += step) {
    const b = get(p, step + 4);
    let i = -1;
    while ((i = b.indexOf('\xff\xd8\xff', i + 1, 'latin1')) >= 0 && i < step) {
      if (![0xdb, 0xe0, 0xe1, 0xc4].includes(b[i + 3])) continue;
      const m = readJpeg(get, p + i, size, {});
      if (m.width > 100) out.push({ off: p + i, len: 0, w: m.width, h: m.height });
    }
  }
  for (const j of out) j.len = Math.min(size - j.off, 32 << 20);
  return out;
}

const NAME_DATE = /(?:^|[^\d])((?:19|20)\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?(0[1-9]|[12]\d|3[01])(?:[-_.T ]+(?:at )?([01]\d|2[0-3])[-_.:h]?([0-5]\d)(?:[-_.:m]?([0-5]\d)(\d{3})?)?)?(?!\d)/;
/** Dates phones and chat apps put in file names: PXL_20261231_140322123.jpg, IMG-20261231-WA0001.jpg ... */
export function dateFromName(name) {
  const m = NAME_DATE.exec(name);
  if (!m) return undefined;
  const ms = Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] || 12), +(m[5] || 0), +(m[6] || 0), +(m[7] || 0));
  const d = new Date(ms);
  if (d.getUTCDate() !== +m[3]) return undefined;
  return /^PXL_/.test(name) && m[4] ? utcToLocal(ms) : ms; // Pixel phones name files in UTC
}

export function readMeta(file, st) {
  const name = path.basename(file), ext = extOf(name);
  const m = { kind: kindOf(name) };
  let r;
  try {
    r = new Reader(file);
    const { get, size } = r;
    const h = get(0, 16), four = h.toString('latin1', 4, 8), magic = h.toString('latin1', 0, 4);
    if (h[0] === 0xff && h[1] === 0xd8) readJpeg(get, 0, size, m);
    else if (four === 'ftyp' || ['moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(four)) readBmff(get, size, m);
    else if (h.toString('latin1', 0, 15) === 'FUJIFILMCCD-RAW') {
      const o = get(84, 8), off = o.readUInt32BE(0), len = o.readUInt32BE(4);
      readJpeg(get, off, off + len, m);
      (m.previews ??= []).push({ off, len, w: m.width, h: m.height });
    } else if (magic === '\x89PNG') readPng(get, size, m);
    else if (magic === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP') readWebp(get, size, m);
    else if (magic === 'GIF8') { m.width = h.readUInt16LE(6); m.height = h.readUInt16LE(8); }
    else if (magic.startsWith('BM')) { const b = get(18, 8); m.width = Math.abs(b.readInt32LE(0)); m.height = Math.abs(b.readInt32LE(4)); }
    else if (magic.startsWith('II') || magic.startsWith('MM')) readTiff(get, 0, m, { raw: m.kind === 'raw' });
    if (m.kind === 'raw' && !m.previews?.some((p) => (p.w || 9999) >= 600 && p.len > 20000)) {
      const more = findJpegs(get, size);
      if (more.length) m.previews = [...(m.previews || []), ...more];
    }
    if (m.kind === 'raw' && m.previews) {
      // Ask each preview for its own size: directories often give the sensor's. Lossless "JPEGs" are sensor data.
      for (const p of m.previews) { const h = get(p.off, 2), j = h[0] === 0xff && h[1] === 0xd8 ? readJpeg(get, p.off, p.off + p.len, {}) : {}; p.w = j.lossless ? 0 : j.width; p.h = j.height; }
      m.previews = m.previews.filter((p) => p.w > 0 && p.h > 0);
      // Some raw formats describe only their preview in the main directory; EXIF knows the real size.
      for (const d of [{ w: m.exifW, h: m.exifH }, ...m.previews]) if ((d.w || 0) * (d.h || 0) > (m.width || 0) * (m.height || 0)) { m.width = d.w; m.height = d.h; }
    }
  } catch (e) {
    if (['EIO', 'ENOENT', 'EACCES', 'EPERM', 'ENODEV', 'ENXIO'].includes(e.code)) throw e;
    m.damaged = true; // a header we can't parse is still a file worth importing
  } finally { r?.close(); }
  if (m.xmpRaw) { applyXmp(m.xmpRaw, m); delete m.xmpRaw; }

  // Some cameras (Nikon D70) turn the preview but describe the sensor. Go by what people will see.
  if (m.kind === 'raw' && m.previews?.length && !(m.orientation > 1)) { const p = m.previews.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b)); if (p.w && (p.w > p.h) !== (m.width > m.height) && p.w !== p.h) [m.width, m.height] = [m.height, m.width]; }
  if (m.orientation >= 5 && m.width) [m.width, m.height] = [m.height, m.width];
  if (m.previews) m.previews = m.previews.filter((p) => p.off > 0 && p.len > 100 && (!st || p.off < st.size));
  if (m.kind === 'photo' && m.previews) { // for ordinary photos this is only the small EXIF thumbnail
    m.exifThumb = m.previews.find((p) => p.len < 65536) || null; delete m.previews;
  }
  const limit = Date.now() + 366 * 864e5;
  if (m.taken !== undefined && (m.taken > limit || m.taken === 0)) delete m.taken;
  if (m.taken === undefined) {
    const n = dateFromName(name);
    if (n !== undefined && n < limit) { m.taken = n; m.takenSrc = 'name'; }
    else if (m.modified !== undefined && m.modified < limit) { m.taken = m.modified; m.takenSrc = 'exif'; }
    else if (st) { m.taken = utcToLocal(Math.floor(st.mtimeMs)); m.takenSrc = 'file'; }
  }
  delete m.modified;
  if (m.tags) m.tags = [...new Set(m.tags)];
  if (m.make && m.model) m.camera = m.model.toLowerCase().startsWith(m.make.toLowerCase().split(' ')[0]) ? m.model : `${m.make} ${m.model}`;
  else m.camera = m.model || m.make;
  delete m.make; delete m.model; delete m.exifW; delete m.exifH;
  m.ext = ext;
  return m;
}

/** What can be said about a file without opening it. */
export function guessMeta(name, st) {
  const n = dateFromName(name);
  return { kind: kindOf(name), taken: n ?? utcToLocal(Math.floor(st.mtimeMs)), takenSrc: n === undefined ? 'file' : 'name' };
}
