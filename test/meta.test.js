import test from 'node:test'; import assert from 'node:assert/strict'; import path from 'node:path'; import fs from 'node:fs';
import { readMeta, dateFromName, kindOf } from '../src/engine/meta/index.js'; import { applyXmp } from '../src/engine/meta/xmp.js';
import { tmp, jpeg, cr3, movie, write } from './helpers.js';
const at = (...a) => Date.UTC(a[0], a[1] - 1, ...a.slice(2));
const meta = (f) => readMeta(f, fs.statSync(f));

test('camera date, sub-second and camera from a JPEG', async (t) => {
  const f = write(path.join(tmp(t), 'a.jpg'), await jpeg({ date: '2026:12:31 14:03:22', sub: '37', orient: 6 })); const m = meta(f);
  assert.equal(m.taken, at(2026, 12, 31, 14, 3, 22, 370)); assert.equal(m.takenSrc, 'exif'); assert.equal(m.camera, 'Acme TestCam'); assert.deepEqual([m.width, m.height], [60, 90]);
});
test('CR3: date from its EXIF box, preview located', async (t) => {
  const f = write(path.join(tmp(t), 'a.CR3'), await cr3({ date: '2026:05:06 07:08:09', model: 'EOS' })); const m = meta(f);
  assert.equal(m.taken, at(2026, 5, 6, 7, 8, 9)); assert.equal(m.previews[0].w, 900); assert.equal(fs.readFileSync(f).readUInt16BE(m.previews[0].off), 0xffd8);
});
test('movie times are UTC and become wall clock; Apple local time wins', (t) => {
  const d = tmp(t), utc = at(2026, 7, 1, 20, 0, 0);
  const a = meta(write(path.join(d, 'a.mp4'), movie({ utc, seconds: 3 }))); assert.equal(a.taken, utc - new Date(utc).getTimezoneOffset() * 60000); assert.equal(a.duration, 3);
  const b = meta(write(path.join(d, 'b.mov'), movie({ utc, apple: '2026-07-02T05:00:00+0900' }))); assert.equal(b.taken, at(2026, 7, 2, 5)); assert.equal(b.offsetMin, 540);
});
test('dates in file names', () => {
  assert.equal(dateFromName('IMG_20261231_140322.jpg'), at(2026, 12, 31, 14, 3, 22)); assert.equal(dateFromName('IMG-20261231-WA0001.jpg'), at(2026, 12, 31, 12));
  assert.equal(dateFromName('Screenshot 2026-12-31 at 14.03.22.png'), at(2026, 12, 31, 14, 3, 22)); assert.equal(dateFromName('IMG_1234.jpg'), undefined); assert.equal(dateFromName('20261399.jpg'), undefined); assert.equal(dateFromName('_1220260101234.jpg'), undefined);
});
test('damaged or empty files still get a date and never throw', (t) => {
  const d = tmp(t), when = at(2020, 1, 2, 3); for (const [n, b] of [['a.jpg', Buffer.alloc(0)], ['b.cr3', Buffer.from('....ftypcrx garbage')], ['c.nef', Buffer.from('II*\0\xff\xff\xff\x7f', 'latin1')], ['d.heic', Buffer.alloc(40, 255)]]) assert.equal(meta(write(path.join(d, n), b, when)).takenSrc, 'file', n);
});
test('ratings, tags and captions other programs wrote', () => {
  const m = applyXmp('<x xmp:Rating="4"><dc:subject><rdf:Bag><rdf:li>Kyoto</rdf:li><rdf:li>R&amp;D</rdf:li></rdf:Bag></dc:subject><dc:description><rdf:Alt><rdf:li xml:lang="x">Gate</rdf:li></rdf:Alt></dc:description></x>', {});
  assert.deepEqual([m.rating, m.tags, m.caption], [4, ['Kyoto', 'R&D'], 'Gate']);
});
test('kinds', () => { assert.equal(kindOf('A.JPG'), 'photo'); assert.equal(kindOf('x.cr3'), 'raw'); assert.equal(kindOf('x.MOV'), 'video'); assert.equal(kindOf('x.txt'), null); assert.equal(kindOf('.jpg'), null); });
