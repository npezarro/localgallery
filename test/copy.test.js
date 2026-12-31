import test from 'node:test'; import assert from 'node:assert/strict'; import path from 'node:path'; import fs from 'node:fs';
import { openDb } from '../src/engine/db.js'; import { Library } from '../src/engine/library.js'; import { ImportSession } from '../src/engine/session.js'; import { Importer } from '../src/engine/importer.js';
import { tmp, jpeg, write, ls } from './helpers.js';
/** Runs an import with a file system that misbehaves inside the copy workers. */
async function withFault(t, fault, mode = 'copy') {
  const d = tmp(t), db = openDb(path.join(d, 'l.db')), lib = new Library(db), card = path.join(d, 'card'), dest = path.join(d, 'out'); t.after(() => db.close());
  for (let i = 0; i < 8; i++) write(path.join(card, `f${i}.jpg`), await jpeg({ date: '2026:12:30 10:00:00', pad: 30000 }));
  const s = new ImportSession(db, { sources: [card] }); await s.scan(); s.group(); const imp = new Importer(db, lib, { workers: 2, workerOptions: { execArgv: ['--import', new URL('./fault.js', import.meta.url).href], env: { ...process.env, LG_FAULT: fault } } }), id = imp.create(s.plan({ dest, folderTpl: '{yyyy}-{mm}-{dd}', fileTpl: '{original}' }), { mode, source: [card] });
  const res = await imp.run(id); imp.workerOptions = undefined;
  return { res, card, dest, imp, id };
}
test('a full disk pauses with a plain message, then resumes', async (t) => {
  const { res, dest, imp, id } = await withFault(t, 'full'); assert.equal(res.state, 'paused'); assert.match(res.message, /full/); assert.ok(!ls(dest).some((f) => f.includes('lgpart'))); assert.equal((await imp.run(id)).state, 'done'); assert.equal(ls(dest).length, 8);
});
test('a copy that reads back wrong is thrown away and the original kept, even when moving', async (t) => {
  const { res, card, dest } = await withFault(t, 'corrupt', 'move'); assert.equal(res.failed, 8); assert.equal(ls(card).length, 8); assert.equal(ls(dest).length, 0);
});
