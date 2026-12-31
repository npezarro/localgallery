// The engine process. Owns the database, the disks and the workers, so the window never waits for them.
// Speaks a small call/reply protocol with the window (over a MessagePort) and with the main process.
import path from 'node:path';
import { openDb } from './db.js';
import { Library } from './library.js';
import { ImportSession } from './session.js';
import { Importer, freeSpace } from './importer.js';
import { Thumbs, readSlice } from './thumbs.js';
import { extOf } from './meta/index.js';

export function createEngine({ dataDir, osThumb, emit }) {
  const db = openDb(path.join(dataDir, 'library.db'));
  const thumbs = new Thumbs(path.join(dataDir, 'thumbs.db'), { osThumb });
  const lib = new Library(db, { onEvent: (n, d) => { emit(n, d); if (n === 'library' && (d.added || d.reload)) fillThumbs(); } });
  const importer = new Importer(db, lib, { onEvent: (n, d) => emit(n, d) });
  lib.recover();
  // A run that never got to say how it ended was cut off; it can be resumed.
  db.run("UPDATE imports SET state='paused', message='LocalGallery closed before this import finished.' WHERE state='running'");

  let closing = false, session = null, scanning = null, syncAbort = new AbortController(), syncing = Promise.resolve();
  const srcCache = new Map();
  const asThumb = (r) => ({ id: r.id, v: r.mtime, path: path.join(r.dir, r.name), kind: r.kind, ext: extOf(r.name), orient: r.orient, w: r.w, h: r.h, previews: r.previews ? JSON.parse(r.previews) : null });
  const THUMB_ROW = 'SELECT i.id, i.name, i.kind, i.orient, i.w, i.h, i.previews, i.mtime, f.path dir FROM items i JOIN folders f ON f.id=i.folder';
  let cursor = 0;
  function fillThumbs() {
    cursor = Number.MAX_SAFE_INTEGER;
    thumbs.fill(() => {
      // One slice per turn: with 200,000 photos this must not hold up the window.
      const rows = db.all('SELECT id, mtime FROM items WHERE id<? AND missing=0 AND cloud=0 AND lead IS NULL ORDER BY id DESC LIMIT 1000', cursor);
      if (!rows.length) return [];
      const have = new Map(thumbs.range.all(rows.at(-1).id, rows[0].id).map((r) => [r.id, r.v])), need = rows.filter((r) => have.get(r.id) !== r.mtime);
      cursor = rows.at(-1).id;
      return need.length ? need.map((r) => asThumb(db.get(`${THUMB_ROW} WHERE i.id=?`, r.id))) : null;
    });
  }
  const syncAll = (ids) => { const run = async () => { for (const id of ids ?? lib.roots().map((r) => r.id)) await lib.sync(id, { signal: syncAbort.signal }).catch((e) => emit('sync', { error: e.message, done: true })); fillThumbs(); lib.watch(); }; return (syncing = syncing.then(run, run)); };
  const need = () => { if (!session?.groups && !session) throw new Error('No import is open.'); return session; };
  // Photos that were already in the destination folder join the library once the import is through.
  const run = (p, dest) => { thumbs.pause(true); p.catch((e) => emit('import', { state: 'paused', message: e.message })).finally(() => { if (closing) return; thumbs.pause(false); const root = dest && lib.rootFor(dest); root ? syncAll([root]) : fillThumbs(); }); };

  const api = {
    state: () => ({ roots: lib.roots(), facets: lib.facets(), tree: lib.tree(), settings: { dest: db.setting('dest'), folderTpl: db.setting('folderTpl'), fileTpl: db.setting('fileTpl'), group: db.setting('group'), ui: db.setting('ui') }, imports: importer.list(20) }),
    set: (k, v) => { if (!['dest', 'folderTpl', 'fileTpl', 'group', 'ui'].includes(k)) throw new Error('unknown setting'); return db.setting(k, v); },
    view: (q) => lib.view(q), brief: (ids) => lib.brief(ids), item: (id) => lib.item(id), facets: () => ({ facets: lib.facets(), tree: lib.tree(), roots: lib.roots() }),
    update: (ids, ch) => { lib.update(ids, ch); return lib.facets(); },
    pathOf: (id) => lib.pathOf(id), filesOf: (ids) => lib.filesOf(ids), forget: (ids) => { lib.forget(ids); thumbs.forget(ids); },
    exportTo: (ids, dir) => lib.exportTo(ids, dir),
    planRename: (ids, tpl) => { const p = lib.planRename(ids, tpl); return { count: p.length, sample: p.slice(0, 200).map((m) => ({ from: path.basename(m.from), to: path.basename(m.to), dir: path.basename(path.dirname(m.from)) })) }; },
    rename: (ids, tpl) => lib.rename(lib.planRename(ids, tpl)), undoRename: (b) => lib.undoRename(b),
    addRoot: (dir) => { const id = lib.addRoot(dir); syncAll([id]); return id; }, removeRoot: (id) => lib.removeRoot(id), sync: () => { syncAll(); },

    scan: async (sources) => {
      await api.closeSession();
      const s = (session = new ImportSession(db, { sources, onProgress: (p) => emit('scan', p) })); srcCache.clear();
      scanning = s.scan(); try { return { ...(await scanning), free: undefined }; } finally { scanning = null; }
    },
    group: (o) => { db.setting('group', { mode: o.mode, gapHours: o.gapHours, dayStart: o.dayStart }); return need().group(o); },
    groupItems: (k, a, n) => need().items(k, a, n), tally: (o) => need().tally(o), merge: (k) => need().merge(k), split: (i) => need().split(i),
    space: (dir) => freeSpace(dir),
    startImport: ({ mode, verify, ...o }) => {
      if (importer.active) throw new Error('Another import is still running.');
      const s = need(), plan = s.plan(o); if (!plan.rows.length) throw new Error('Nothing is selected to import.');
      for (const k of ['dest', 'folderTpl', 'fileTpl']) db.setting(k, o[k]);
      const id = importer.create(plan, { mode, verify, source: s.sources, options: { folderTpl: o.folderTpl, fileTpl: o.fileTpl } }); session = null; run(importer.run(id), o.dest); return id;
    },
    closeSession: async () => { if (session) { session.cancel(); if (scanning) await scanning.catch(() => {}); session = null; } },
    pauseImport: () => importer.pause(), cancelImport: (id) => importer.cancel(id), resumeImport: (id) => { run(importer.run(id)); }, retryImport: (id) => { run(importer.retry(id)); },
    imports: () => importer.list(50), importErrors: (id) => importer.errors(id), importing: () => !!importer.active,

    thumb: async (id) => { const r = db.get(`${THUMB_ROW} WHERE i.id=?`, id); if (!r) return null; const h = thumbs.has.get(id); if (h?.v === r.mtime) return thumbs.get.get(id, r.mtime).data; return thumbs.want(asThumb(r)); },
    dropThumb: (id) => thumbs.drop(id),
    /** Preview of a photo still on the card: its own small EXIF picture when it has one. */
    srcThumb: async (i) => {
      const f = session?.files[i]; if (!f) return null;
      let b = srcCache.get(i);
      if (b === undefined) {
        const mate = session.members?.get(i)?.find((m) => m.previews), it = { path: f.src, kind: f.kind, ext: extOf(f.name), orient: f.orient, w: f.w, h: f.h, previews: f.previews };
        try {
          if (f.exifThumb) {
            const raw = readSlice(f.src, f.exifThumb.off, f.exifThumb.len), o = await thumbs.sharp(raw).metadata(), cut = await thumbs.trim(raw, f, { w: o.width, h: o.height }), turn = { 3: 180, 6: 90, 8: 270 }[f.orient];
            b = turn ? await thumbs.sharp(cut).rotate(turn).jpeg({ quality: 80 }).toBuffer() : cut;
          } else b = await thumbs.make(mate && f.kind === 'photo' ? { path: mate.src, kind: 'raw', ext: extOf(mate.name), orient: mate.orient, previews: mate.previews } : it, 240);
        } catch { b = null; }
        if (srcCache.size > 3000) srcCache.delete(srcCache.keys().next().value); srcCache.set(i, b);
      }
      return b;
    },
    /** Large picture for the viewer, for files the browser engine can't draw itself. */
    full: async (id, edge = 3840) => { const r = db.get(`${THUMB_ROW} WHERE i.id=?`, id); return r && thumbs.full(asThumb(r), edge).catch(() => null); },
  };
  fillThumbs();
  if (lib.roots().length) syncAll();
  return { api, db, lib, importer, thumbs, async close() { closing = true; syncAbort.abort(); await api.closeSession(); await importer.pause(); await thumbs.close(); for (const r of lib.roots()) lib.unwatch(r.path); db.close(); } };
}

// ---- running inside Electron's utility process ----
if (process.parentPort) {
  const main = process.parentPort, ports = new Set(), waits = new Map(); let n = 0;
  const osThumb = process.env.LG_OS_THUMBS === '1' ? (file, edge) => new Promise((ok) => { const id = ++n; waits.set(id, ok); main.postMessage({ osThumb: id, file, edge }); }) : null;
  const engine = createEngine({ dataDir: process.env.LG_DATA_DIR, osThumb, emit: (name, data) => { for (const p of ports) p.postMessage({ event: name, data }); main.postMessage({ event: name, data }); } });
  const answer = (port) => async ({ data: m }) => {
    if (m.port) return;
    try { if (!Object.hasOwn(engine.api, m.method)) throw new Error(`unknown call ${m.method}`); port.postMessage({ id: m.id, result: await engine.api[m.method](...(m.args || [])) }); }
    catch (e) { port.postMessage({ id: m.id, error: { message: e.message, code: e.code } }); }
  };
  main.on('message', (e) => {
    if (e.data.port) { const [p] = e.ports; ports.add(p); p.on('message', answer(p)); p.on('close', () => ports.delete(p)); p.start(); return; }
    if (e.data.osThumbDone) { waits.get(e.data.osThumbDone)?.(e.data.data ? Buffer.from(e.data.data) : null); waits.delete(e.data.osThumbDone); return; }
    if (e.data.quit) { engine.close().finally(() => { main.postMessage({ closed: true }); setTimeout(() => process.exit(0), 50); }); return; }
    answer(main)(e);
  });
  main.postMessage({ ready: true });
}
