import test from 'node:test'; import assert from 'node:assert/strict'; import path from 'node:path'; import fs from 'node:fs'; import { fork } from 'node:child_process';
import { openDb } from '../src/engine/db.js'; import { Library } from '../src/engine/library.js'; import { ImportSession } from '../src/engine/session.js'; import { Importer } from '../src/engine/importer.js';
import { tmp, jpeg, cr3, movie, write, ls, sha } from './helpers.js';

const TPL = { folderTpl: '{yyyy}-{mm}-{dd} {name}', fileTpl: '{folder} {seq}' };
function rig(t) { const d = tmp(t), db = openDb(path.join(d, 'lib.db')), lib = new Library(db, { workers: 2 }), imp = new Importer(db, lib, { workers: 2 }); t.after(() => db.close()); return { d, db, lib, imp, card: path.join(d, 'card'), dest: path.join(d, 'Pictures') }; }
async function scan(r, src = r.card, opt = {}) { const s = new ImportSession(r.db, { sources: [src], workers: 2 }); s.sum = await s.scan(); s.g = s.group(opt); return s; }
async function go(r, s, extra = {}, mode = 'copy') { const names = extra.names || {}; const id = r.imp.create(s.plan({ dest: r.dest, ...TPL, ...extra, names }), { mode, source: s.sources }); return { id, res: await r.imp.run(id) }; }

test('by day, named by folder, RAW and JPEG and sidecar stay together', async (t) => {
  const r = rig(t);
  write(path.join(r.card, 'DCIM/100CANON/IMG_0010.JPG'), await jpeg({ date: '2026:12:30 10:00:00' })); write(path.join(r.card, 'DCIM/100CANON/IMG_0010.CR3'), await cr3({ date: '2026:12:30 10:00:00' })); write(path.join(r.card, 'DCIM/100CANON/IMG_0010.CR3.xmp'), '<x/>');
  write(path.join(r.card, 'DCIM/100CANON/IMG_0009.JPG'), await jpeg({ date: '2026:12:30 09:00:00' })); write(path.join(r.card, 'DCIM/101CANON/IMG_0001.JPG'), await jpeg({ date: '2026:12:31 08:00:00' }));
  const s = await scan(r); assert.equal(s.g.length, 2); assert.deepEqual([s.g[0].count, s.g[0].paired], [2, 1]);
  const { res } = await go(r, s, { names: { [s.g[0].key]: 'Kyoto' }, tags: { [s.g[0].key]: ['Japan'] } });
  assert.deepEqual([res.state, res.done, res.files, res.failed], ['done', 5, 5, 0]);
  assert.deepEqual(ls(r.dest), ['2026-12-30 Kyoto/2026-12-30 Kyoto 001.JPG', '2026-12-30 Kyoto/2026-12-30 Kyoto 002.CR3', '2026-12-30 Kyoto/2026-12-30 Kyoto 002.CR3.xmp', '2026-12-30 Kyoto/2026-12-30 Kyoto 002.JPG', '2026-12-31/2026-12-31 001.JPG']);
  assert.equal(sha(path.join(r.dest, '2026-12-30 Kyoto/2026-12-30 Kyoto 002.CR3')), sha(path.join(r.card, 'DCIM/100CANON/IMG_0010.CR3')));
  const v = r.lib.view({}); assert.equal(v.n, 3); const pair = r.lib.item(r.lib.idOf(path.join(r.dest, '2026-12-30 Kyoto/2026-12-30 Kyoto 002.JPG'))); assert.deepEqual(pair.with.map((x) => x.kind), ['raw']); assert.deepEqual(pair.tags.map((x) => x.name), ['Japan']);
  assert.equal(r.lib.roots().length, 1); assert.equal(ls(r.card).length, 5);
});
test('the same card again brings only what is new, and numbering continues', async (t) => {
  const r = rig(t); write(path.join(r.card, 'A.JPG'), await jpeg({ date: '2026:12:30 10:00:00' })); let s = await scan(r); await go(r, s);
  fs.rmSync(path.join(r.dest, '2026-12-30/2026-12-30 001.JPG')); // even after the person deleted it
  write(path.join(r.card, 'B.JPG'), await jpeg({ date: '2026:12:30 11:00:00' })); fs.copyFileSync(path.join(r.card, 'B.JPG'), path.join(r.card, 'C.JPG'));
  write(path.join(r.dest, '2026-12-30/2026-12-30 005.jpg'), 'mine'); s = await scan(r); assert.equal(s.sum.already, 2); assert.equal(s.g[0].count, 1); await go(r, s);
  assert.deepEqual(ls(r.dest), ['2026-12-30/2026-12-30 005.jpg', '2026-12-30/2026-12-30 006.JPG']); assert.equal(fs.readFileSync(path.join(r.dest, '2026-12-30/2026-12-30 005.jpg'), 'utf8'), 'mine');
});
test('a file that appears after planning is never replaced', async (t) => {
  const r = rig(t); write(path.join(r.card, 'A.JPG'), await jpeg({ date: '2026:12:30 10:00:00' })); const s = await scan(r); const id = r.imp.create(s.plan({ dest: r.dest, ...TPL }), { source: s.sources });
  write(path.join(r.dest, '2026-12-30/2026-12-30 001.JPG'), 'precious'); await r.imp.run(id);
  assert.equal(fs.readFileSync(path.join(r.dest, '2026-12-30/2026-12-30 001.JPG'), 'utf8'), 'precious'); assert.ok(fs.existsSync(path.join(r.dest, '2026-12-30/2026-12-30 001 (2).JPG')));
});
test('bursts keep their order and same-second names do not collide', async (t) => {
  const r = rig(t); for (const [n, sub] of [['c', '10'], ['a', '30'], ['b', '20']]) write(path.join(r.card, `${n}.jpg`), await jpeg({ date: '2026:12:30 10:00:00', sub }));
  const s = await scan(r); const p = s.plan({ dest: r.dest, ...TPL }); assert.deepEqual(p.rows.map((x) => x.f.name), ['c.jpg', 'b.jpg', 'a.jpg']);
  assert.deepEqual(s.plan({ dest: r.dest, folderTpl: '{name}', fileTpl: '{HH}.{MM}.{SS}' }).rows.map((x) => path.basename(x.dest)), ['10.00.00.jpg', '10.00.00 (2).jpg', '10.00.00 (3).jpg']);
});
test('Live Photo clip follows its still; an unrelated clip with the same name does not', async (t) => {
  const r = rig(t), local = Date.UTC(2026, 11, 30, 10, 0, 1), utc = local + new Date(local).getTimezoneOffset() * 60000;
  write(path.join(r.card, 'IMG_1.JPG'), await jpeg({ date: '2026:12:30 10:00:00' })); write(path.join(r.card, 'IMG_1.MOV'), movie({ utc, seconds: 2 }));
  write(path.join(r.card, 'IMG_2.JPG'), await jpeg({ date: '2026:12:30 11:00:00' })); write(path.join(r.card, 'IMG_2.MOV'), movie({ utc, seconds: 2 }));
  assert.equal((await scan(r)).g[0].count, 3);
});
test('grouping: late nights, gaps, folders, merge, split, camera clock', async (t) => {
  const r = rig(t); for (const [n, d, dir, model] of [['1', '2026:12:30 22:00:00', 'Party', 'A'], ['2', '2026:12:31 01:30:00', 'Party', 'A'], ['3', '2026:12:31 12:00:00', '100CANON', 'B']]) write(path.join(r.card, dir, `${n}.jpg`), await jpeg({ date: d, model }));
  const s = await scan(r); assert.deepEqual(s.g.map((g) => g.count), [1, 2]);
  const late = s.group({ dayStart: 4 }); assert.deepEqual(late.map((g) => g.count), [2, 1]); assert.equal(new Date(late[0].date).getUTCDate(), 30); assert.equal(late[0].suggested, 'Party'); assert.equal(late[1].suggested, '');
  assert.deepEqual(s.group({ mode: 'gap', gapHours: 6 }).map((g) => g.count), [2, 1]); assert.deepEqual(s.group({ mode: 'folder' }).map((g) => g.count), [1, 2]);
  assert.deepEqual(s.group({ shift: { 'Acme B': -13 * 60 } }).map((g) => g.count), [2, 1]);
  let g = s.group({}); s.merge(g[1].key); g = s.group({}); assert.equal(g.length, 1); s.split(s.items(g[0].key)[2].i); assert.deepEqual(s.group({}).map((x) => x.count), [2, 1]);
});
test('many RAW+JPEG pairs: every companion is recorded and attached', async (t) => {
  const r = rig(t); for (let i = 0; i < 150; i++) { write(path.join(r.card, `IMG_${i}.JPG`), await jpeg({ date: '2026:12:30 10:00:00' })); write(path.join(r.card, `IMG_${i}.CR3`), await cr3({ date: '2026:12:30 10:00:00' })); }
  const { res } = await go(r, await scan(r)); assert.deepEqual([res.done, res.files], [300, 300]); assert.equal(r.lib.view({}).n, 150); assert.equal(r.lib.view({ kind: 'raw' }).n, 150);
  assert.equal(r.db.get("SELECT count(*) n FROM items c JOIN items p ON p.id=c.lead WHERE substr(c.name,1,length(c.name)-4)=substr(p.name,1,length(p.name)-4)").n, 150);
});
test('move: same disk, verified, sources gone, nothing lost', async (t) => {
  const r = rig(t), want = new Set(); for (let i = 0; i < 12; i++) want.add(sha(write(path.join(r.card, `m${i}.jpg`), await jpeg({ date: `2026:12:30 10:00:${String(i).padStart(2, '0')}` }))));
  const { res } = await go(r, await scan(r), {}, 'move'); assert.equal(res.done, 12); assert.equal(ls(r.card).length, 0); assert.deepEqual(new Set(ls(r.dest).map((f) => sha(path.join(r.dest, f)))), want);
});
test('moving photos that are already in the library keeps their ratings and tags', async (t) => {
  const r = rig(t), f = path.join(r.dest, 'mess/a.jpg'); write(f, await jpeg({ date: '2026:12:30 10:00:00' })); write(path.join(r.dest, 'mess/a.CR3'), await cr3({ date: '2026:12:30 10:00:00' })); const root = r.lib.addRoot(r.dest); await r.lib.sync(root); const a = r.lib.idOf(f); r.lib.update([a], { rating: 4, addTags: ['keep'] });
  const s = await scan(r, path.join(r.dest, 'mess'), { showKnown: true }); const { res } = await go(r, s, {}, 'move'); assert.equal(res.done, 2); const it = r.lib.item(a); assert.equal(it.path, path.join(r.dest, '2026-12-30/2026-12-30 001.JPG'.replace('JPG', 'jpg'))); assert.deepEqual([it.rating, it.tags[0].name, it.with.length], [4, 'keep', 1]); await r.lib.sync(root); assert.deepEqual([r.lib.view({}).n, r.lib.facets().missing], [1, 0]);
});
test('pulling the card pauses, plugging it back resumes', async (t) => {
  const r = rig(t); for (let i = 0; i < 60; i++) write(path.join(r.card, `p${i}.jpg`), await jpeg({ date: '2026:12:30 10:00:00', pad: 50000 }));
  const s = await scan(r), id = r.imp.create(s.plan({ dest: r.dest, ...TPL }), { source: s.sources }); fs.renameSync(r.card, `${r.card}-out`);
  const a = await r.imp.run(id); assert.equal(a.state, 'paused'); assert.match(a.message, /disconnected/); assert.equal(a.failed, 0);
  fs.renameSync(`${r.card}-out`, r.card); const b = await r.imp.run(id); assert.equal(b.state, 'done'); assert.equal(ls(r.dest).length, 60);
});
test('one unreadable photo is reported and the rest arrive; retry finishes it', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const r = rig(t); for (let i = 0; i < 5; i++) write(path.join(r.card, `p${i}.jpg`), await jpeg({ date: '2026:12:30 10:00:00' })); const s = await scan(r), id = r.imp.create(s.plan({ dest: r.dest, ...TPL }), { source: s.sources });
  fs.chmodSync(path.join(r.card, 'p2.jpg'), 0); const a = await r.imp.run(id); assert.deepEqual([a.state, a.done, a.failed], ['done', 4, 1]); assert.match(r.imp.errors(id)[0].error, /permission/i);
  fs.chmodSync(path.join(r.card, 'p2.jpg'), 0o644); assert.equal((await r.imp.retry(id)).done, 5);
});
test('killed mid-import: resuming gives every photo exactly once', async (t) => {
  const r = rig(t), want = new Set(); for (let i = 0; i < 400; i++) want.add(sha(write(path.join(r.card, `k${i}.jpg`), await jpeg({ date: '2026:12:30 10:00:00', pad: 59000 }))));
  const s = await scan(r), id = r.imp.create(s.plan({ dest: r.dest, ...TPL }), { source: s.sources });
  let kills = 0;
  for (let round = 0; round < 3; round++) {
    const c = fork(new URL('./run-import.js', import.meta.url), [path.join(r.d, 'lib.db'), String(id)], { stdio: 'ignore' });
    await new Promise((ok) => { const n0 = fs.existsSync(r.dest) ? ls(r.dest).length : 0; const iv = setInterval(() => { if ((fs.existsSync(r.dest) ? ls(r.dest).length : 0) > n0 + 40) c.kill('SIGKILL'); }, 5); c.on('exit', (code, sig) => { clearInterval(iv); if (sig) kills++; ok(); }); });
  }
  assert.ok(kills >= 1, 'the import was really interrupted');
  const res = await r.imp.run(id); assert.equal(res.state, 'done'); const got = ls(r.dest);
  assert.equal(got.length, 400); assert.deepEqual(new Set(got.map((f) => sha(path.join(r.dest, f)))), want); assert.equal(r.lib.view({}).n, 400); assert.ok(!got.some((f) => f.includes('.lgpart')));
});
