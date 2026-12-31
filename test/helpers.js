import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto';
import { createRequire } from 'node:module';
export const sharp = createRequire(import.meta.url)('sharp');
const dirs = []; process.on('exit', () => { for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 }); } catch {} }); // at exit: Windows can't delete open files
export const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lg-'))); dirs.push(d); return d; };
export const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

/** A minimal little-endian EXIF block. */
export function exif({ date, sub, model = 'TestCam', make = 'Acme', orient = 1 } = {}) {
  const heap = []; let ptr = 0;
  const str = (s) => { const b = Buffer.from(`${s}\0`, 'latin1'); const at = ptr; heap.push(b); ptr += b.length; return { type: 2, n: b.length, at, b }; };
  const e0 = [[0x010f, str(make)], [0x0110, str(model)], [0x0112, { type: 3, n: 1, v: orient }], [0x8769, null]];
  const e1 = [...(date ? [[0x9003, str(date)]] : []), ...(sub ? [[0x9291, str(sub)]] : [])];
  const o0 = 8, o1 = o0 + 2 + e0.length * 12 + 4, base = o1 + 2 + e1.length * 12 + 4;
  const b = Buffer.alloc(base); b.write('II*\0', 0, 'latin1'); b.writeUInt32LE(8, 4);
  const put = (at, list) => { b.writeUInt16LE(list.length, at); list.forEach(([tag, e], i) => { const o = at + 2 + i * 12; b.writeUInt16LE(tag, o); if (!e) { b.writeUInt16LE(4, o + 2); b.writeUInt32LE(1, o + 4); b.writeUInt32LE(o1, o + 8); return; } b.writeUInt16LE(e.type, o + 2); b.writeUInt32LE(e.n, o + 4); if (e.v !== undefined) b.writeUInt16LE(e.v, o + 8); else if (e.n <= 4) e.b.copy(b, o + 8); else b.writeUInt32LE(base + e.at, o + 8); }); };
  put(o0, e0); put(o1, e1);
  return Buffer.concat([b, ...heap]);
}
let small;
/** A real, decodable JPEG with a camera date and unique content. */
export async function jpeg({ pad = 2000, ...o } = {}) {
  small ??= await sharp({ create: { width: 90, height: 60, channels: 3, background: '#3a7' } }).jpeg().toBuffer();
  const ex = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exif(o)]), seg = (m, d) => { const h = Buffer.alloc(4); h[0] = 0xff; h[1] = m; h.writeUInt16BE(d.length + 2, 2); return Buffer.concat([h, d]); };
  return Buffer.concat([small.subarray(0, 2), seg(0xe1, ex), seg(0xfe, crypto.randomBytes(Math.min(pad, 60000))), small.subarray(2)]);
}
const box = (t, ...d) => { const b = Buffer.concat(d); const h = Buffer.alloc(8); h.writeUInt32BE(b.length + 8); h.write(t, 4, 'latin1'); return Buffer.concat([h, b]); };
/** A CR3 container with the parts that matter: EXIF blocks and a preview. */
export async function cr3(o = {}) {
  const uuid = (hex, ...d) => box('uuid', Buffer.from(hex, 'hex'), ...d), full = exif(o);
  const t = Buffer.from(full); // CMT2 is its own TIFF whose first directory is the EXIF one
  t.writeUInt32LE(t.readUInt32LE(8 + 2 + 3 * 12 + 8), 4);
  const j = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#a53' } }).jpeg().toBuffer(), ph = Buffer.alloc(16); ph.writeUInt16BE(900, 6); ph.writeUInt16BE(600, 8); ph.writeUInt32BE(j.length, 12);
  return Buffer.concat([box('ftyp', Buffer.from('crx \0\0\0\x01crx isom')), box('moov', uuid('85c0b687820f11e08111f4ce462b6a48', box('CMT1', full), box('CMT2', t))), uuid('eaf42b5e1c984b88b9fbb7dc406e4d16', Buffer.alloc(8), box('PRVW', ph, j)), box('mdat', crypto.randomBytes(o.pad || 3000))]);
}
/** An MP4/MOV with a creation time (UTC) and duration. */
export function movie({ utc, seconds = 2, apple } = {}) {
  const mv = Buffer.alloc(100); mv.writeUInt32BE(Math.floor(utc / 1000) + 2082844800, 4); mv.writeUInt32BE(1000, 12); mv.writeUInt32BE(seconds * 1000, 16);
  const key = Buffer.from('com.apple.quicktime.creationdate'), kh = Buffer.alloc(8); kh.writeUInt32BE(key.length + 8); kh.write('mdta', 4);
  const meta = apple ? [box('meta', box('hdlr', Buffer.alloc(24)), box('keys', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), kh, key), box('ilst', box('\0\0\0\x01', box('data', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]), Buffer.from(apple)))))] : [];
  return Buffer.concat([box('ftyp', Buffer.from('qt  \0\0\0\0qt  ')), box('mdat', crypto.randomBytes(5000)), box('moov', box('mvhd', mv), ...meta)]);
}
export const write = (f, b, mtime) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, b); if (mtime) fs.utimesSync(f, mtime / 1000, mtime / 1000); return f; };
export const ls = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(d, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort();
