// Draws pictures for the self-test and the screenshots, so neither needs anyone's real photos.
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const sharp = createRequire(import.meta.url)('sharp');
const rnd = (s) => () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9), ((s ^ (s >>> 13)) >>> 0) / 4294967296);
const SKY = [['#f7c58b', '#e2725b', '#6b4d7a'], ['#bfe0f2', '#7fb4d8', '#3f78a8'], ['#fbe3c0', '#f0a868', '#b8604d'], ['#1b2a49', '#31456f', '#7a6a8f'], ['#d8e6e4', '#a9c4c4', '#6f9298'], ['#ffd9a0', '#f58f6c', '#53406b']];
const hex = (h, s, l) => `hsl(${h.toFixed(0)} ${s.toFixed(0)}% ${l.toFixed(0)}%)`;
function scene(seed, w, h) {
  const r = rnd(seed * 7919 + 13), sky = SKY[Math.floor(r() * SKY.length)], hue = 90 + r() * 140, sun = [w * (0.15 + r() * 0.7), h * (0.15 + r() * 0.35), h * (0.04 + r() * 0.07)], out = [];
  const ridge = (base, amp, fill) => { let d = `M0 ${h} L0 ${base}`; const n = 7 + Math.floor(r() * 6); for (let i = 0; i <= n; i++) d += ` S ${((i - 0.5) * w) / n} ${base - r() * amp} ${(i * w) / n} ${base - r() * amp * 0.7}`; return `<path d="${d} L${w} ${h} Z" fill="${fill}"/>`; };
  out.push(`<rect width="${w}" height="${h}" fill="url(#s)"/><circle cx="${sun[0]}" cy="${sun[1]}" r="${sun[2] * 3}" fill="#fff" opacity=".14"/><circle cx="${sun[0]}" cy="${sun[1]}" r="${sun[2]}" fill="#fff6dc" opacity=".92"/>`);
  for (let i = 0; i < 4; i++) out.push(ridge(h * (0.55 + i * 0.12), h * (0.3 - i * 0.05), hex(hue + i * 12, 16 + i * 8, 56 - i * 13)));
  const kind = Math.floor(r() * 4);
  if (kind === 0) for (let i = 0; i < 26; i++) { const x = r() * w, y = h * (0.78 + r() * 0.2), t = h * (0.08 + r() * 0.16); out.push(`<path d="M${x} ${y - t} L${x + t * 0.27} ${y} L${x - t * 0.27} ${y} Z" fill="${hex(hue + 10, 32, 13 + r() * 13)}"/>`); }
  if (kind === 1) { out.push(`<rect y="${h * 0.72}" width="${w}" height="${h * 0.28}" fill="${sky[1]}"/><rect y="${h * 0.72}" width="${w}" height="${h * 0.28}" fill="#10253c" opacity=".35"/>`); for (let i = 0; i < 40; i++) out.push(`<rect x="${sun[0] - h * 0.2 + r() * h * 0.4}" y="${h * (0.73 + r() * 0.26)}" width="${h * (0.03 + r() * 0.12)}" height="${h * 0.005}" fill="#fff3d0" opacity="${0.25 + r() * 0.5}"/>`); }
  if (kind === 2) for (let i = 0; i < 15; i++) { const x = (i * w) / 15, t = h * (0.18 + r() * 0.36), bw = w / 15 - 5; out.push(`<rect x="${x}" y="${h - t}" width="${bw}" height="${t}" fill="${hex(220 + r() * 50, 17, 13 + r() * 14)}"/>`); for (let k = 0; k < 14; k++) if (r() > 0.45) out.push(`<rect x="${x + 7 + (k % 3) * bw * 0.3}" y="${h - t + 12 + Math.floor(k / 3) * h * 0.045}" width="${bw * 0.15}" height="${h * 0.018}" fill="#ffd98a" opacity=".9"/>`); }
  if (kind === 3) for (let i = 0; i < 110; i++) out.push(`<circle cx="${r() * w}" cy="${h * (0.8 + r() * 0.2)}" r="${h * (0.004 + r() * 0.013)}" fill="${hex(r() * 60 + 330, 70, 60 + r() * 20)}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">${sky.map((c, i) => `<stop offset="${i / 2.4}" stop-color="${c}"/>`).reverse().join('')}</linearGradient></defs>${out.join('')}</svg>`;
}
const box = (t, ...d) => { const b = Buffer.concat(d), h = Buffer.alloc(8); h.writeUInt32BE(b.length + 8); h.write(t, 4, 'latin1'); return Buffer.concat([h, b]); };
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');
/** Canon-style raw container around a JPEG preview. */
function raw(jpeg, ms, w, h) {
  const s = Buffer.from(`${stamp(ms)}\0`), t = Buffer.alloc(8 + 2 + 12 + 4 + s.length); t.write('II*\0', 0, 'latin1'); t.writeUInt32LE(8, 4); t.writeUInt16LE(1, 8); t.writeUInt16LE(0x9003, 10); t.writeUInt16LE(2, 12); t.writeUInt32LE(s.length, 14); t.writeUInt32LE(26, 18); s.copy(t, 26);
  const p = Buffer.alloc(16); p.writeUInt16BE(w, 6); p.writeUInt16BE(h, 8); p.writeUInt32BE(jpeg.length, 12); const id = (x) => Buffer.from(x, 'hex');
  return Buffer.concat([box('ftyp', Buffer.from('crx \0\0\0\0crx isom')), box('moov', box('uuid', id('85c0b687820f11e08111f4ce462b6a48'), box('CMT2', t))), box('uuid', id('eaf42b5e1c984b88b9fbb7dc406e4d16'), Buffer.alloc(8), box('PRVW', p, jpeg)), box('mdat', Buffer.alloc(4000, 1))]);
}
/** A pretend memory card: `days` = [[date, photos], ...]. Every third photo also has a RAW. */
export async function makeCard(dir, days = [['2026-10-26', 9], ['2026-10-27', 14], ['2026-10-29', 6]], long = 1200) {
  const jobs = []; let n = 1200;
  for (const [day, count] of days) for (let i = 0; i < count; i++) {
    const no = ++n, up = no % 5 === 2, w = up ? Math.round(long / 1.5) : long, h = up ? long : Math.round(long / 1.5), ms = Date.parse(`${day}T08:20:00Z`) + i * 1.9e6 + (no % 7) * 61e3;
    jobs.push(async () => {
      const d = path.join(dir, 'DCIM', '100CANON'), base = path.join(d, `IMG_${no}`); await fs.promises.mkdir(d, { recursive: true });
      const j = await sharp(Buffer.from(scene(no, w, h))).withExif({ IFD0: { Make: 'Canon', Model: 'Canon EOS R6' }, IFD2: { DateTimeOriginal: stamp(ms), ISOSpeedRatings: '200', FNumber: '28/10', ExposureTime: '1/250', FocalLength: '35/1' } }).jpeg({ quality: 86 }).toBuffer();
      await fs.promises.writeFile(`${base}.JPG`, j); if (no % 3 === 0) await fs.promises.writeFile(`${base}.CR3`, raw(await sharp(j).jpeg().toBuffer(), ms, w, h));
    });
  }
  for (let i = 0; i < jobs.length; i += 4) await Promise.all(jobs.slice(i, i + 4).map((f) => f())); return jobs.length;
}
