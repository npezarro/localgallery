// The library: folders being watched, what is in them, and everything people attach to photos.
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { dayOf } from './db.js';
import { walk } from './walk.js';
import { Pool } from './pool.js';
import { stackFolder, baseOf } from './stack.js';
import { fileBase, natural, nextSeq, seqPattern } from './naming.js';
import { extOf, guessMeta } from './meta/index.js';

const META = new URL('./meta-worker.js', import.meta.url);
const KINDS = ['photo', 'raw', 'video'];
const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

export class Library {
  constructor(db, { onEvent = () => {}, workers } = {}) { this.db = db; this.emit = onEvent; this.workers = workers || Math.min(4, Math.max(2, os.availableParallelism?.() || 2)); this.watchers = new Map(); this.folderCache = new Map(); }

  // ---- folders -------------------------------------------------------------------------------
  roots() { return this.db.all('SELECT * FROM roots ORDER BY path'); }
  addRoot(dir) {
    dir = path.resolve(dir);
    const has = this.roots();
    const over = has.find((r) => inside(r.path, dir));
    if (over) return over.id; // already covered
    return this.db.tx(() => {
      const id = Number(this.db.run('INSERT INTO roots(path,added) VALUES(?,?)', dir, Date.now()).lastInsertRowid);
      for (const r of has) if (inside(dir, r.path)) { this.db.run('UPDATE folders SET root=? WHERE root=?', id, r.id); this.db.run('DELETE FROM roots WHERE id=?', r.id); this.unwatch(r.path); }
      this.folderCache.clear(); this.#folder(dir, id);
      this.db.run('UPDATE folders SET parent=(SELECT id FROM folders WHERE path=?) WHERE parent IS NULL AND root=? AND path<>?', dir, id, dir);
      return id;
    });
  }
  /** Stop showing a folder. Files on disk are not touched; ratings and tags for them are forgotten. */
  removeRoot(id) {
    const r = this.db.get('SELECT * FROM roots WHERE id=?', id); if (!r) return;
    this.unwatch(r.path);
    this.db.tx(() => {
      this.db.run('DELETE FROM item_tags WHERE item IN (SELECT i.id FROM items i JOIN folders f ON f.id=i.folder WHERE f.root=?)', id);
      this.db.run('DELETE FROM items WHERE folder IN (SELECT id FROM folders WHERE root=?)', id);
      this.db.run('DELETE FROM folders WHERE root=?', id); this.db.run('DELETE FROM roots WHERE id=?', id);
    });
    this.folderCache.clear(); this.emit('library', { reload: true });
  }
  #folder(dir, root) {
    const c = this.folderCache.get(dir); if (c) return c;
    let r = this.db.get('SELECT id FROM folders WHERE path=?', dir);
    if (!r) {
      const top = this.db.get('SELECT path FROM roots WHERE id=?', root).path;
      const parent = dir === top || !inside(top, dir) ? null : this.#folder(path.dirname(dir), root);
      r = { id: Number(this.db.run('INSERT INTO folders(root,path,parent,name) VALUES(?,?,?,?)', root, dir, parent, path.basename(dir) || dir).lastInsertRowid) };
    }
    this.folderCache.set(dir, r.id); return r.id;
  }
  tree() {
    const n = new Map(this.db.all('SELECT folder, count(*) n FROM items WHERE missing=0 AND lead IS NULL GROUP BY folder').map((r) => [r.folder, r.n]));
    return this.db.all('SELECT id, parent, root, name, path FROM folders').map((f) => ({ ...f, n: n.get(f.id) || 0 })).sort((a, b) => natural(a.name, b.name));
  }

  // ---- adding files --------------------------------------------------------------------------
  #upsert(folder, f, m, extra = {}) {
    const taken = m.taken ?? 0;
    const vals = [m.kind, f.size, f.mtime, taken, m.takenSrc ?? m.src ?? null, dayOf(taken), m.width ?? m.w ?? null, m.height ?? m.h ?? null, m.orientation ?? m.orient ?? null, m.duration ?? m.dur ?? null, m.camera ?? null, m.lens ?? null, m.iso ?? null, m.fnum ?? null, m.exposure ?? null, m.focal ?? null, m.lat ?? null, m.lon ?? null, m.previews ? JSON.stringify(m.previews) : null, extra.quick ?? null, extra.sha ?? null, m.damaged ? 1 : 0, f.cloud ? 1 : 0];
    this.#vacate(folder, f.name, f);
    const old = this.db.get('SELECT id FROM items WHERE folder=? AND name=?', folder, f.name);
    let id;
    if (old) {
      id = old.id;
      this.db.run('UPDATE items SET kind=?,size=?,mtime=?,taken=?,taken_src=?,day=?,w=?,h=?,orient=?,dur=?,camera=?,lens=?,iso=?,fnum=?,exposure=?,focal=?,lat=?,lon=?,previews=?,quick=?,sha=?,damaged=?,cloud=?,missing=0 WHERE id=?', ...vals, id);
    } else {
      id = Number(this.db.run('INSERT INTO items(kind,size,mtime,taken,taken_src,day,w,h,orient,dur,camera,lens,iso,fnum,exposure,focal,lat,lon,previews,quick,sha,damaged,cloud,folder,name,lead,rating,caption,import,added) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', ...vals, folder, f.name, extra.lead ?? null, m.rating || 0, m.caption ?? null, extra.importId ?? null, Date.now()).lastInsertRowid);
      for (const t of [...(m.tags || []), ...(extra.tags || [])]) this.#tag(id, t);
    }
    return id;
  }
  /** A deleted photo's record may still hold this name. Unless it is the same file back again, let it go.
   *  The time must match exactly: frames of an uncompressed raw burst share a size and are a fraction of a second apart. */
  #vacate(folder, name, same) {
    const r = this.db.get('SELECT id, size, mtime FROM items WHERE folder=? AND name=? AND missing=1', folder, name);
    if (!r || (same && r.size === same.size && r.mtime === same.mtime)) return;
    this.db.run('DELETE FROM item_tags WHERE item=?', r.id); this.db.run('DELETE FROM items WHERE id=?', r.id);
  }
  /** An import moved a file that was in the library already: same photo, new place. */
  relocate(id, { dest, quick, sha, tags = [], lead, importId }) {
    const dir = path.dirname(dest), folder = this.#folder(dir, this.rootFor(dir) ?? this.addRoot(dir)), name = path.basename(dest); this.#vacate(folder, name);
    this.db.run('UPDATE items SET folder=?, name=?, quick=?, sha=coalesce(?,sha), lead=?, import=?, missing=0 WHERE id=?', folder, name, quick ?? null, sha ?? null, lead ?? null, importId, id);
    for (const t of tags) this.#tag(id, t); return id;
  }
  insertImported({ dest, size, mtime, quick, sha, meta, tags, lead, importId }) {
    const dir = path.dirname(dest);
    let root = this.rootFor(dir); root ??= this.addRoot(dir);
    return this.#upsert(this.#folder(dir, root), { name: path.basename(dest), size, mtime }, meta, { quick, sha, tags, lead, importId });
  }
  rootFor(dir) { return this.roots().find((r) => inside(r.path, dir))?.id; }
  changed(ids) { this.emit('library', { added: ids.length, ids: ids.length <= 5000 ? ids : undefined }); }

  /** Bring the database in line with what is on disk. Unchanged files cost one stat each. */
  async sync(rootId, { signal } = {}) {
    const { db } = this, root = db.get('SELECT * FROM roots WHERE id=?', rootId); if (!root) return;
    try { await fsp.access(root.path); } catch { db.run('UPDATE roots SET online=0 WHERE id=?', rootId); this.emit('library', { offline: root.path }); return { offline: true }; }
    const before = new Map();
    for (const r of db.all('SELECT i.id, i.name, i.size, i.mtime, i.missing, i.cloud, f.path dir FROM items i JOIN folders f ON f.id=i.folder WHERE f.root=?', rootId)) before.set(path.join(r.dir, r.name), r);
    const here = new Set(), fresh = [], stats = { found: 0, read: 0, added: 0, updated: 0, missing: 0 };
    const errors = await walk(root.path, { signal, onDir: (dir, list) => {
      for (const x of list) {
        if (x.kind === 'side') continue;
        const p = path.join(dir, x.name), old = before.get(p); here.add(p); stats.found++;
        if (!old || old.size !== x.size || Math.abs(old.mtime - x.mtime) > (old.missing ? 0 : 2000) || (old.cloud && !x.cloud)) fresh.push({ ...x, dir, path: p, old });
        else if (old.missing) db.run('UPDATE items SET missing=0 WHERE id=?', old.id);
      }
      if (stats.found % 500 < list.length) this.emit('sync', { root: root.path, ...stats });
    } });
    if (signal?.aborted) return stats;
    const gone = [...before].filter(([p, r]) => !here.has(p) && !r.missing && !errors.some((e) => inside(e.path, p)));
    // An empty folder where thousands of photos used to be is an unplugged drive, not a deletion.
    if (!here.size && gone.length > 20) { db.run('UPDATE roots SET online=0 WHERE id=?', rootId); this.emit('library', { offline: root.path }); return { offline: true }; }
    // Moved or renamed outside the app: same size, time and type. Keep its rating and tags.
    const lost = new Map(); for (const [p, r] of gone) { const k = `${r.size}:${r.mtime}:${extOf(p)}`; const l = lost.get(k); l ? l.push(r) : lost.set(k, [r]); }
    const arrived = new Map(); for (const f of fresh) { if (f.old && !f.old.missing) continue; const k = `${f.size}:${f.mtime}:${extOf(f.name)}`; if (lost.has(k)) { const l = arrived.get(k); l ? l.push(f) : arrived.set(k, [f]); } }
    const pool = new Pool(META, this.workers), folders = new Set();
    try {
      for (const [k, list] of arrived) await this.#pairMoved(lost.get(k), list, pool);
      const jobs = [];
      for (let i = 0; i < fresh.length; i += 64) {
        const b = fresh.slice(i, i + 64), known = b.filter((f) => !f.moved && !f.cloud);
        jobs.push((known.length ? pool.run({ op: 'meta', files: known.map((f) => ({ path: f.path, size: f.size, mtime: f.mtime })) }) : Promise.resolve([])).then((ms) => {
          if (signal?.aborted) return;
          const by = new Map(known.map((f, k) => [f, ms[k]])), ids = [];
          db.tx(() => { for (const f of b) {
            const folder = this.#folder(f.dir, rootId); folders.add(folder);
            if (f.moved) { this.#vacate(folder, f.name); db.run('UPDATE items SET folder=?, name=?, missing=0 WHERE id=?', folder, f.name, f.moved.id); f.moved.kept = true; stats.updated++; continue; }
            const m = f.cloud ? guessMeta(f.name, { mtimeMs: f.mtime }) : by.get(f); if (m.error) { errors.push({ path: f.path, error: m.error }); continue; }
            ids.push(this.#upsert(folder, f, m)); f.old ? stats.updated++ : stats.added++;
          } });
          stats.read += b.length; this.emit('sync', { root: root.path, ...stats, total: fresh.length }); if (ids.length) this.changed(ids);
        }, (e) => { if (e.code !== 'ECLOSED') throw e; }));
      }
      await Promise.all(jobs);
    } finally { await pool.close(); }
    db.tx(() => { for (const [, r] of gone) if (!r.kept) { db.run('UPDATE items SET missing=1 WHERE id=?', r.id); stats.missing++; } });
    this.restack([...folders]);
    db.run('UPDATE roots SET online=1, scanned=? WHERE id=?', Date.now(), rootId);
    this.emit('sync', { root: root.path, ...stats, done: true });
    if (stats.added || stats.updated || stats.missing) this.emit('library', { reload: true });
    return { ...stats, errors };
  }
  /** Decide which vanished photo each new file is. Cards store times in steps of up to two seconds and the frames of an
   *  uncompressed raw burst share one size, so several can look alike: then the name decides, then the fingerprint an
   *  import stored, then the moment it was taken. Whatever is still unclear is not guessed. */
  async #pairMoved(from, list, pool) {
    if (from.length === 1 && list.length === 1) { list[0].moved = from[0]; return; }
    const pair = (keyOld, keyNew) => {
      const count = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (k) m.set(k, m.has(k) ? null : r); } return m; };
      const a = count(from.filter((r) => !r.paired), keyOld), b = count(list.filter((f) => !f.moved), keyNew);
      for (const [k, f] of b) { const r = a.get(k); if (f && r) { f.moved = r; r.paired = true; } }
    };
    pair((r) => r.name, (f) => f.name);
    const open = list.filter((f) => !f.moved && !f.cloud); if (!open.length || from.every((r) => r.paired)) return;
    const more = new Map(from.filter((r) => !r.paired).map((r) => [r, this.db.get('SELECT quick, taken, taken_src src FROM items WHERE id=?', r.id)]));
    const files = open.map((f) => ({ path: f.path, size: f.size, mtime: f.mtime })), got = new Map();
    const [quick, meta] = await Promise.all(['quick', 'meta'].map((op) => pool.run({ op, files })));
    open.forEach((f, i) => got.set(f, { quick: typeof quick[i] === 'string' ? quick[i] : null, taken: meta[i].taken, src: meta[i].takenSrc ?? meta[i].src }));
    pair((r) => more.get(r)?.quick, (f) => got.get(f)?.quick);
    // Only a time the camera wrote says anything here; a time taken from the file itself is the same for all of them.
    const when = (x) => x?.taken && x.src !== 'file' && x.src !== 'name' ? x.taken : null;
    pair((r) => { const x = more.get(r); return x?.quick ? null : when(x); }, (f) => when(got.get(f)));
  }
  restack(folders) {
    const { db } = this;
    db.tx(() => { for (const id of folders) {
      const files = db.all('SELECT id,name,kind,taken,taken_src takenSrc,dur,lead FROM items WHERE folder=? AND missing=0', id);
      const lead = stackFolder(files);
      for (const f of files) { const l = lead.get(f)?.id ?? null; if (l !== f.lead) db.run('UPDATE items SET lead=? WHERE id=?', l, f.id); }
    } });
  }
  watch() {
    for (const r of this.roots()) {
      if (this.watchers.has(r.path)) continue;
      try {
        let t; const w = fs.watch(r.path, { recursive: true, persistent: false }, (_, name) => {
          if (this.hold || (name && /\.lg(part|ren)$/.test(String(name)))) return;
          clearTimeout(t); t = setTimeout(() => { if (!this.hold) this.sync(r.id).catch(() => {}); }, 3000);
        });
        w.on('error', () => this.unwatch(r.path)); this.watchers.set(r.path, w);
      } catch { /* network drives often can't be watched; they are checked at start-up */ }
    }
  }
  unwatch(p) { this.watchers.get(p)?.close(); this.watchers.delete(p); }

  // ---- looking -------------------------------------------------------------------------------
  /** The whole result as compact columns: 100,000 photos travel to the window as about 1.5 MB. */
  view({ folder, deep = true, tag, minRating, flagged, kind, importId, search, untagged, from, to, sort = 'desc', missing } = {}) {
    const w = [`i.missing=${missing ? 1 : 0}`, 'i.lead IS NULL'], a = [];
    if (folder) {
      const f = this.db.get('SELECT path FROM folders WHERE id=?', folder); if (!f) return empty();
      if (deep) { const pre = f.path.endsWith(path.sep) ? f.path : f.path + path.sep; w.push('i.folder IN (SELECT id FROM folders WHERE id=? OR substr(path,1,?)=?)'); a.push(folder, pre.length, pre); }
      else { w.push('i.folder=?'); a.push(folder); }
    }
    if (tag) { w.push('i.id IN (SELECT item FROM item_tags WHERE tag=?)'); a.push(tag); }
    if (untagged) w.push('i.id NOT IN (SELECT item FROM item_tags)');
    if (minRating) { w.push('i.rating>=?'); a.push(minRating); }
    if (flagged) w.push('i.flag=1');
    if (kind === 'raw') w.push("(i.kind='raw' OR EXISTS(SELECT 1 FROM items c WHERE c.lead=i.id AND c.kind='raw'))");
    else if (kind) { w.push('i.kind=?'); a.push(kind); }
    if (importId) { w.push('i.import=?'); a.push(importId); }
    if (from) { w.push('i.day>=?'); a.push(from); }
    if (to) { w.push('i.day<=?'); a.push(to); }
    for (const word of String(search || '').trim().split(/\s+/).filter(Boolean).slice(0, 8)) {
      const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
      const date = /^(\d{4})(?:-(\d\d))?(?:-(\d\d))?$/.exec(word);
      w.push(`(i.name LIKE ? ESCAPE '\\' OR i.caption LIKE ? ESCAPE '\\' OR i.camera LIKE ? ESCAPE '\\' OR i.folder IN (SELECT id FROM folders WHERE name LIKE ? ESCAPE '\\') OR i.id IN (SELECT item FROM item_tags JOIN tags ON tags.id=tag WHERE tags.name LIKE ? ESCAPE '\\')${date ? ' OR i.day BETWEEN ? AND ?' : ''})`);
      a.push(like, like, like, like, like);
      if (date) a.push(+date[1] * 10000 + +(date[2] || 0) * 100 + +(date[3] || 0), +date[1] * 10000 + +(date[2] || 99) * 100 + +(date[3] || 99));
    }
    const dir = sort === 'asc' ? 'ASC' : 'DESC', order = sort === 'folder' ? '(SELECT path FROM folders WHERE id=i.folder), i.taken, i.id' : `i.taken ${dir}, i.id ${dir}`;
    const st = this.db.raw.prepare(`SELECT i.id, i.day, i.w, i.h, i.kind, i.rating, i.flag, i.folder, i.mtime FROM items i WHERE ${w.join(' AND ')} ORDER BY ${order}`);
    st.setReturnArrays?.(true);
    const rows = st.all(...a), n = rows.length;
    const out = { n, id: new Uint32Array(n), day: new Uint32Array(n), ar: new Float32Array(n), kind: new Uint8Array(n), rating: new Uint8Array(n), flag: new Uint8Array(n), folder: new Uint32Array(n), v: new Uint32Array(n) };
    for (let i = 0; i < n; i++) { const r = rows[i]; out.id[i] = r[0]; out.day[i] = r[1]; out.ar[i] = r[2] > 0 && r[3] > 0 ? Math.min(4, Math.max(0.3, r[2] / r[3])) : 1.5; out.kind[i] = KINDS.indexOf(r[4]); out.rating[i] = r[5]; out.flag[i] = r[6]; out.folder[i] = r[7]; out.v[i] = Math.floor(r[8] / 1000) % 4294967295; }
    return out;
  }
  facets() {
    const { db } = this;
    return {
      total: db.get('SELECT count(*) n FROM items WHERE missing=0 AND lead IS NULL').n, files: db.get('SELECT count(*) n, sum(size) b FROM items WHERE missing=0'),
      videos: db.get("SELECT count(*) n FROM items WHERE missing=0 AND lead IS NULL AND kind='video'").n,
      raw: db.get("SELECT count(DISTINCT coalesce(lead,id)) n FROM items WHERE missing=0 AND kind='raw'").n,
      flagged: db.get('SELECT count(*) n FROM items WHERE missing=0 AND lead IS NULL AND flag=1').n,
      missing: db.get('SELECT count(*) n FROM items WHERE missing=1 AND lead IS NULL').n,
      rated: db.all('SELECT rating, count(*) n FROM items WHERE missing=0 AND lead IS NULL AND rating>0 GROUP BY rating'),
      tags: db.all('SELECT t.id, t.name, count(i.id) n FROM tags t LEFT JOIN item_tags x ON x.tag=t.id LEFT JOIN items i ON i.id=x.item AND i.missing=0 AND i.lead IS NULL GROUP BY t.id ORDER BY t.name'),
    };
  }
  pathOf(id) { const r = this.db.get('SELECT f.path dir, i.name FROM items i JOIN folders f ON f.id=i.folder WHERE i.id=?', id); return r && path.join(r.dir, r.name); }
  idOf(file) { return this.db.get('SELECT i.id FROM items i JOIN folders f ON f.id=i.folder WHERE f.path=? AND i.name=?', path.dirname(file), path.basename(file))?.id ?? null; }
  item(id) {
    const r = this.db.get('SELECT i.*, f.path dir FROM items i JOIN folders f ON f.id=i.folder WHERE i.id=?', id); if (!r) return null;
    r.path = path.join(r.dir, r.name); r.previews = r.previews ? JSON.parse(r.previews) : null;
    r.tags = this.db.all('SELECT t.id, t.name FROM item_tags x JOIN tags t ON t.id=x.tag WHERE x.item=? ORDER BY t.name', id);
    r.with = this.db.all('SELECT id, name, kind, size FROM items WHERE lead=? AND missing=0', id);
    return r;
  }
  /** Names and badges for the photos currently on screen. */
  brief(ids) {
    return ids.slice(0, 1000).map((id) => { const r = this.db.get('SELECT id,name,rating,flag,caption,dur,damaged,(SELECT group_concat(name,\'/\') FROM items c WHERE c.lead=items.id AND c.missing=0) mates FROM items WHERE id=?', id); if (r) r.mates = r.mates ? [...new Set(r.mates.split('/').map((n) => extOf(n)))] : null; return r; }).filter(Boolean);
  }

  // ---- marking -------------------------------------------------------------------------------
  #tag(item, name) {
    name = String(name).replace(/\s+/g, ' ').trim().slice(0, 100); if (!name) return;
    let t = this.db.get('SELECT id FROM tags WHERE name=?', name); t ??= { id: Number(this.db.run('INSERT INTO tags(name) VALUES(?)', name).lastInsertRowid) };
    this.db.run('INSERT OR IGNORE INTO item_tags VALUES(?,?)', item, t.id);
  }
  update(ids, { rating, flag, caption, addTags = [], removeTags = [] }) {
    this.db.tx(() => { for (const id of ids) {
      if (rating !== undefined) this.db.run('UPDATE items SET rating=? WHERE id=?', Math.max(0, Math.min(5, rating | 0)), id);
      if (flag !== undefined) this.db.run('UPDATE items SET flag=? WHERE id=?', flag ? 1 : 0, id);
      if (caption !== undefined) this.db.run('UPDATE items SET caption=? WHERE id=?', caption || null, id);
      for (const t of addTags) this.#tag(id, t);
      for (const t of removeTags) this.db.run('DELETE FROM item_tags WHERE item=? AND tag=(SELECT id FROM tags WHERE name=?)', id, t);
    } this.db.run('DELETE FROM tags WHERE id NOT IN (SELECT tag FROM item_tags)'); });
  }
  /** Every file that makes up the chosen photos: the photo, its raw, its clip and any sidecars on disk. */
  filesOf(ids) {
    const out = [];
    for (const id of ids) {
      const lead = this.pathOf(id); if (!lead) continue;
      const mates = this.db.all('SELECT id FROM items WHERE lead=? AND missing=0', id).map((r) => ({ id: r.id, path: this.pathOf(r.id) }));
      const known = new Set([lead, ...mates.map((m) => m.path)]), side = [];
      out.push({ id, path: lead, mates, side, known });
    }
    const dirs = new Map();
    for (const o of out) {
      const d = path.dirname(o.path); let by = dirs.get(d);
      if (!by) { by = new Map(); try { for (const n of fs.readdirSync(d)) if (/\.(xmp|aae|thm|wav|lrv)$/i.test(n)) { const b = baseOf(n).toLowerCase(); (by.get(b) || by.set(b, []).get(b)).push(path.join(d, n)); } } catch {} dirs.set(d, by); }
      for (const s of by.get(baseOf(path.basename(o.path)).toLowerCase()) || []) o.side.push(s);
      delete o.known;
    }
    return out;
  }
  /** Copy photos somewhere else (a USB stick, a folder to send), never replacing anything. */
  async exportTo(ids, dir) {
    let done = 0; const failed = [];
    for (const o of this.filesOf(ids)) for (const p of [o.path, ...o.mates.map((m) => m.path)]) {
      const { name, ext } = path.parse(p);
      for (let k = 1; ; k++) {
        try { await fsp.copyFile(p, path.join(dir, k === 1 ? name + ext : `${name} (${k})${ext}`), fs.constants.COPYFILE_EXCL); done++; break; }
        catch (e) { if (e.code !== 'EEXIST' || k > 999) { failed.push({ path: p, error: e.code }); break; } }
      }
    }
    return { done, failed };
  }
  forget(ids) { this.db.tx(() => { for (const id of ids) { this.db.run('DELETE FROM item_tags WHERE item=?', id); this.db.run('DELETE FROM items WHERE id=? OR lead=?', id, id); } }); this.emit('library', { reload: true }); }

  // ---- renaming ------------------------------------------------------------------------------
  /** Preview or perform "name these after the folder they are in" (or any other template). */
  planRename(ids, tpl) {
    const by = new Map();
    for (const o of this.filesOf(ids)) { const d = path.dirname(o.path); (by.get(d) || by.set(d, []).get(d)).push(o); }
    const out = [];
    for (const [dir, list] of by) {
      const rows = new Map(list.map((o) => [o.id, this.db.get('SELECT taken, camera, name FROM items WHERE id=?', o.id)]));
      list.sort((a, b) => rows.get(a.id).taken - rows.get(b.id).taken || natural(a.path, b.path));
      const mine = new Set(list.map((o) => baseOf(path.basename(o.path)).toLowerCase()));
      const taken = new Set(fs.readdirSync(dir).map((n) => baseOf(n).toLowerCase()).filter((b) => !mine.has(b)));
      const leaf = path.basename(dir), ctx0 = { ms: 0, name: leaf, folder: leaf };
      let n = tpl.includes('{seq}') ? nextSeq(taken, tpl, ctx0) : 1; const digits = Math.max(3, String(n + list.length - 1).length);
      // Renaming only part of a folder: photos that already follow the pattern keep their number.
      const good = tpl.includes('{seq}') && n > 1 ? seqPattern(tpl, ctx0) : null;
      for (const o of list) { const b = baseOf(path.basename(o.path)); if (good?.test(b) && !taken.has(b.toLowerCase())) { o.keep = true; taken.add(b.toLowerCase()); } }
      if (good) n = nextSeq(taken, tpl, ctx0);
      for (const o of list) {
        if (o.keep) continue;
        const r = rows.get(o.id), ctx = { ms: r.taken, name: leaf.replace(/^\d{4}-\d\d-\d\d\s*/, '') || leaf, folder: leaf, original: baseOf(r.name), camera: r.camera, digits };
        let base = fileBase(tpl, { ...ctx, seq: n++ });
        for (let k = 2, b0 = base; taken.has(base.toLowerCase()); k++) base = tpl.includes('{seq}') ? fileBase(tpl, { ...ctx, seq: n++ }) : `${b0} (${k})`;
        taken.add(base.toLowerCase());
        for (const p of [o.path, ...o.mates.map((m) => m.path), ...o.side]) { const nm = path.basename(p), to = path.join(dir, base + nm.slice(baseOf(nm).length)); if (to !== p) out.push({ from: p, to }); }
      }
    }
    return out;
  }
  /** Renames in two steps so names can be swapped, never replacing a file. Undoable as one action. */
  rename(moves) {
    if (!moves.length) return { batch: null, done: 0, failed: [] };
    const batch = Date.now(), failed = [], temp = []; this.hold = true;
    // Written down first: if the power goes between the two steps, recover() puts the names back.
    this.db.tx(() => moves.forEach((m, i) => this.db.run('INSERT INTO renames(batch,at,src,dest,undone) VALUES(?,?,?,?,2)', batch, i, m.from, m.to)));
    try {
      moves.forEach((m, i) => { const t = path.join(path.dirname(m.from), `.${batch}-${i}.lgren`); try { fs.renameSync(m.from, t); temp.push({ ...m, t }); } catch (e) { failed.push({ path: m.from, error: e.code }); } });
      for (const m of temp) {
        let to = m.to; if (fs.existsSync(to)) { failed.push({ path: m.from, error: 'EEXIST' }); to = m.from; }
        try { fs.renameSync(m.t, to); m.at = to; } catch (e) { failed.push({ path: m.from, error: e.code }); try { fs.renameSync(m.t, m.from); } catch {} m.at = m.from; }
      }
      this.db.tx(() => {
        const ids = temp.map((m) => this.db.get('SELECT i.id FROM items i JOIN folders f ON f.id=i.folder WHERE f.path=? AND i.name=?', path.dirname(m.from), path.basename(m.from))?.id);
        ids.forEach((id, i) => { if (id) this.db.run('UPDATE items SET name=? WHERE id=?', `\u0001${i}-${batch}`, id); });
        this.db.run('DELETE FROM renames WHERE batch=? AND undone=2', batch);
        temp.forEach((m, i) => { if (ids[i]) { const { folder } = this.db.get('SELECT folder FROM items WHERE id=?', ids[i]); this.#vacate(folder, path.basename(m.at)); this.db.run('UPDATE items SET name=? WHERE id=?', path.basename(m.at), ids[i]); } if (m.at !== m.from) this.db.run('INSERT INTO renames(batch,at,src,dest) VALUES(?,?,?,?)', batch, Date.now(), m.from, m.at); });
      });
    } finally { setTimeout(() => { this.hold = false; }, 4000).unref?.(); }
    this.emit('library', { reload: true });
    return { batch, done: temp.filter((m) => m.at !== m.from).length, failed };
  }
  recover() {
    const rows = this.db.all('SELECT * FROM renames WHERE undone=2');
    for (const r of rows) {
      const t = path.join(path.dirname(r.src), `.${r.batch}-${r.at}.lgren`);
      if (fs.existsSync(t)) { let to = r.src; for (let k = 2; fs.existsSync(to); k++) { const p = path.parse(r.src); to = path.join(p.dir, `${p.name} (${k})${p.ext}`); } fs.renameSync(t, to); }
      this.db.run('DELETE FROM renames WHERE id=?', r.id);
    }
    return rows.length;
  }
  undoRename(batch) {
    const rows = this.db.all('SELECT * FROM renames WHERE batch=? AND undone=0', batch);
    const r = this.rename(rows.map((x) => ({ from: x.dest, to: x.src })));
    this.db.run('UPDATE renames SET undone=1 WHERE batch=?', batch); return r;
  }
}
const empty = () => ({ n: 0, id: new Uint32Array(0), day: new Uint32Array(0), ar: new Float32Array(0), kind: new Uint8Array(0), rating: new Uint8Array(0), flag: new Uint8Array(0), folder: new Uint32Array(0), v: new Uint32Array(0) });
