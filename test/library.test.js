import test from 'node:test'; import assert from 'node:assert/strict'; import path from 'node:path'; import fs from 'node:fs';
import { openDb } from '../src/engine/db.js'; import { Library } from '../src/engine/library.js'; import { Thumbs } from '../src/engine/thumbs.js';
import { tmp, jpeg, cr3, write, ls, sha, sharp } from './helpers.js';
async function rig(t, n = 4) { const d = tmp(t), db = openDb(path.join(d, 'l.db')), lib = new Library(db), root = path.join(d, 'Pics'); t.after(() => db.close()); for (let i = 0; i < n; i++) write(path.join(root, i % 2 ? 'Beach' : 'City/Night', `IMG_${i}.jpg`), await jpeg({ date: `2026:0${1 + i}:01 10:00:00` })); const id = lib.addRoot(root); await lib.sync(id); return { d, db, lib, root, id }; }
test('sync finds, updates, hides and restores; moves keep ratings', async (t) => {
  const { lib, root, id } = await rig(t); assert.equal(lib.view({}).n, 4); const f = path.join(root, 'Beach/IMG_1.jpg'), it = lib.idOf(f); lib.update([it], { rating: 5, addTags: ['sea'] });
  fs.renameSync(f, path.join(root, 'moved.jpg')); fs.rmSync(path.join(root, 'Beach/IMG_3.jpg')); await lib.sync(id);
  assert.equal(lib.view({}).n, 3); assert.equal(lib.item(it).path, path.join(root, 'moved.jpg')); assert.equal(lib.item(it).rating, 5); assert.equal(lib.facets().missing, 1);
  fs.renameSync(root, `${root}x`); assert.equal((await lib.sync(id)).offline, true); assert.equal(lib.view({}).n, 3);
});
test('views: folder, tag, rating, search by word and date', async (t) => {
  const { lib, root } = await rig(t); const city = lib.tree().find((f) => f.name === 'City').id; assert.equal(lib.view({ folder: city }).n, 2); assert.equal(lib.view({ folder: city, deep: false }).n, 0);
  const a = lib.idOf(path.join(root, 'Beach/IMG_1.jpg')); lib.update([a], { addTags: ['Sea 50%'], caption: 'waves' }); for (const q of ['waves', 'beach img_1', '50%', '2026-02']) assert.deepEqual([...lib.view({ search: q }).id], [a], q);
  assert.equal(lib.view({ search: '%' }).n, 1); assert.equal(lib.view({ search: '2026' }).n, 4); const v = lib.view({ sort: 'asc' }); assert.deepEqual([...v.day], [20260101, 20260201, 20260301, 20260401]);
});
test('rename by folder, swap-safe, undo restores every name', async (t) => {
  const { lib, root } = await rig(t); write(path.join(root, 'Beach/IMG_1.CR3'), await cr3({ date: '2026:02:01 10:00:00' })); write(path.join(root, 'Beach/IMG_1.xmp'), 'x'); await lib.sync(lib.roots()[0].id);
  const before = ls(root), h = new Map(before.map((f) => [f, sha(path.join(root, f))])); const plan = lib.planRename([...lib.view({}).id], '{folder} {seq}'); const r = lib.rename(plan); assert.equal(r.failed.length, 0);
  assert.deepEqual(ls(root), ['Beach/Beach 001.CR3', 'Beach/Beach 001.jpg', 'Beach/Beach 001.xmp', 'Beach/Beach 002.jpg', 'City/Night/Night 001.jpg', 'City/Night/Night 002.jpg']); assert.equal(lib.view({}).n, 4); assert.equal(lib.planRename([...lib.view({}).id], '{folder} {seq}').length, 0);
  const [b1, b2] = ['Beach 001.jpg', 'Beach 002.jpg'].map((n) => lib.idOf(path.join(root, 'Beach', n))); assert.equal(lib.planRename([b1], '{folder} {seq}').length, 0); assert.equal(lib.planRename([b2], '{folder} {seq}').length, 0);
  lib.undoRename(r.batch); assert.deepEqual(ls(root), before); for (const [f, s] of h) assert.equal(sha(path.join(root, f)), s);
});
test('a rename cut off half way is put back at the next start', async (t) => {
  const { lib, root, db } = await rig(t); const f = path.join(root, 'Beach/IMG_1.jpg'); db.run('INSERT INTO renames(batch,at,src,dest,undone) VALUES(?,?,?,?,2)', 77, 0, f, path.join(root, 'Beach/x.jpg')); fs.renameSync(f, path.join(root, 'Beach/.77-0.lgren')); assert.equal(lib.recover(), 1); assert.ok(fs.existsSync(f));
});
test('adding a parent folder absorbs the child; removing keeps files', async (t) => {
  const { lib, root, d } = await rig(t); lib.addRoot(d); assert.equal(lib.roots().length, 1); assert.equal(lib.view({}).n, 4); lib.removeRoot(lib.roots()[0].id); assert.equal(lib.view({}).n, 0); assert.equal(ls(root).length, 4);
});
test('thumbnails: upright, stored, raw from preview, broken file gives null', async (t) => {
  const d = tmp(t), th = new Thumbs(path.join(d, 't.db'), { concurrency: 2 }); t.after(() => th.close()); const big = write(path.join(d, 'a.jpg'), await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#357' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
  const m = await sharp(await th.want({ id: 1, v: 1, path: big, kind: 'photo', ext: 'jpg' })).metadata(); assert.deepEqual([m.width, m.height], [267, 400]);
  const c = write(path.join(d, 'b.cr3'), await cr3({ date: '2026:01:01 00:00:00' })); const { readMeta } = await import('../src/engine/meta/index.js'); const r = await sharp(await th.want({ id: 2, v: 1, path: c, kind: 'raw', ext: 'cr3', orient: 8, previews: readMeta(c, fs.statSync(c)).previews })).metadata(); assert.deepEqual([r.width, r.height], [267, 400]);
  assert.equal(await th.want({ id: 3, v: 1, path: write(path.join(d, 'c.jpg'), 'nope'), kind: 'photo', ext: 'jpg' }), null);
});
test('a new photo under a deleted photo\'s name starts clean; renames and moves onto such a name work', async (t) => {
  const { lib, root, id } = await rig(t); const f = path.join(root, 'Beach/IMG_1.jpg'), a = lib.idOf(f); lib.update([a], { rating: 5, addTags: ['old'] }); fs.rmSync(f); await lib.sync(id); assert.equal(lib.facets().missing, 1);
  write(f, await jpeg({ date: '2026:09:09 10:00:00' }), Date.UTC(2026, 8, 9)); await lib.sync(id); const b = lib.item(lib.idOf(f)); assert.deepEqual([b.rating, b.tags.length], [0, 0]);
  fs.rmSync(f); await lib.sync(id); const g = path.join(root, 'Beach/IMG_3.jpg'), k = lib.idOf(g); lib.update([k], { rating: 3 }); const r = lib.rename([{ from: g, to: f }]); assert.equal(r.done, 1); assert.equal(lib.item(k).path, f); assert.equal(lib.item(k).rating, 3);
  const c = path.join(root, 'City/Night/IMG_0.jpg'), h = lib.idOf(c); fs.rmSync(f); await lib.sync(id); fs.renameSync(c, f); await lib.sync(id); assert.equal(lib.item(h).path, f);
});
