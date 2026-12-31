// Measures the engine on made-up photos: node scripts/bench.js [pairs] [KB per file] [library size]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { openDb } from '../src/engine/db.js'; import { Library } from '../src/engine/library.js'; import { ImportSession } from '../src/engine/session.js'; import { Importer } from '../src/engine/importer.js';
import { jpeg, cr3 } from '../test/helpers.js';
const pairs = +(process.argv[2] || 10000), kb = +(process.argv[3] || 60), lib200 = +(process.argv[4] || 200000);
const base = fs.mkdtempSync(path.join(process.env.BENCH_DIR || os.tmpdir(), 'lgbench-')); const card = path.join(base, 'DCIM');
const rows = []; const time = async (what, fn, note = () => '') => { const c0 = process.cpuUsage(), t = performance.now(), r = await fn(), ms = performance.now() - t; rows.push([what, ms]); console.log(`${what.padEnd(46)} ${(ms / 1000).toFixed(2).padStart(8)} s   ${note(r, ms)}`); void c0; return r; };
try {
  await time(`make ${pairs * 2} files`, async () => {
    const jp = await jpeg({ date: '2026:01:01 00:00:00', pad: kb * 1000 }), cr = await cr3({ date: '2026:01:01 00:00:00', pad: kb * 1000 }); const spots = (b) => { const o = []; let i = -1; while ((i = b.indexOf('2026:01:01', i + 1)) >= 0) o.push(i); return o; }; const sj = spots(jp), sc = spots(cr);
    for (let i = 0; i < pairs; i++) {
      const dir = path.join(card, `${100 + Math.floor(i / 1000)}CANON`); if (i % 1000 === 0) fs.mkdirSync(dir, { recursive: true });
      const d = new Date(Date.UTC(2026, 0, 1) + i * 86400e3 * 300 / pairs).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, ':');
      for (const [b, s, e] of [[jp, sj, 'JPG'], [cr, sc, 'CR3']]) { for (const o of s) b.write(d, o, 'latin1'); b.writeUInt32LE(i, b.length - 40); if (e === 'JPG') b.writeUInt32LE(i, 400); fs.writeFileSync(path.join(dir, `IMG_${String(i).padStart(5, '0')}.${e}`), b); }
    }
  });
  const db = openDb(path.join(base, 'lib.db')), lib = new Library(db); let s;
  await time('scan: list, read dates, pair, compare', async () => { s = new ImportSession(db, { sources: [card] }); return s.scan(); }, (r, ms) => `${r.files} files, ${r.paired} pairs, ${Math.round(r.files / ms * 1000)}/s`);
  const g = await time('group by day', () => s.group({ mode: 'day' }), (r) => `${r.length} days`);
  const plan = await time('decide every name', () => s.plan({ dest: path.join(base, 'Pictures'), folderTpl: '{yyyy}-{mm}-{dd} {name}', fileTpl: '{folder} {seq}', names: Object.fromEntries(g.map((x, i) => [x.key, `Day ${i}`])) }), (r) => `${r.folders} folders`);
  const imp = new Importer(db, lib, { workers: +process.env.BENCH_WORKERS || undefined }); const id = await time('write the plan to the journal', () => imp.create(plan, { source: [card] }));
  await time('import: copy, check, record', () => imp.run(id), (r, ms) => `${r.done} done, ${r.failed} failed, ${Math.round(r.done / ms * 1000)} files/s, ${(r.doneBytes / ms / 1000).toFixed(0)} MB/s, ${r.workers} at once`);
  await time('plug the same card in again', async () => { const x = new ImportSession(db, { sources: [card] }); return x.scan(); }, (r) => `${r.already} of ${r.total} recognised`);
  await time('re-check the whole library folder', () => lib.sync(lib.roots()[0].id), (r) => `${r.found} files, ${r.added + r.updated + r.missing} changes`);
  await time(`fill the library to ${lib200} photos`, () => db.tx(() => { const have = lib.view({}).n, f = lib.tree().map((x) => x.id); const st = db.raw.prepare("INSERT INTO items(folder,name,kind,size,mtime,taken,day,w,h,rating) VALUES(?,?,'photo',1,?,?,?,6000,4000,?)"); for (let i = have; i < lib200; i++) { const t = Date.UTC(2015, 0, 1) + i * 1.6e6, d = new Date(t); st.run(f[i % f.length], `x${i}.jpg`, t, t, d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(), i % 6); } }));
  await time('open the whole library', () => lib.view({}), (r) => `${r.n} photos`);
  await time('search by word', () => lib.view({ search: 'day 12 x1234' }), (r) => `${r.n} found`);
  await time('4 stars and up', () => lib.view({ minRating: 4 }), (r) => `${r.n} found`);
  console.log(`memory ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB, ${os.cpus().length} cores, ${os.arch()}`); db.close();
} finally { fs.rmSync(base, { recursive: true, force: true }); }
