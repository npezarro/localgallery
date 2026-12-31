// Runs an import: hands files to copy workers, records every result, survives anything.
// All state lives in the database, so closing the app, pulling the card or losing power
// costs at most the files in flight. Resuming picks up where it stopped.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { Pool } from './pool.js';

const COPY = new URL('./copy-worker.js', import.meta.url);
const RETRY = new Set(['EBUSY', 'EIO', 'EPERM', 'EMFILE', 'EAGAIN', 'EVERIFY', 'EWORKER', 'UNKNOWN']);
const DEST_FULL = new Set(['ENOSPC', 'EDQUOT']);
const LADDER = [2, 4, 8];
const human = (n) => { const u = ['bytes', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${n >= 100 || !i ? Math.round(n) : n.toFixed(1)} ${u[i]}`; };

export function freeSpace(dir) {
  let d = path.resolve(dir);
  for (;;) { try { const s = fs.statfsSync(d); return Number(s.bavail) * Number(s.bsize); } catch (e) { const up = path.dirname(d); if (e.code !== 'ENOENT' || up === d) return undefined; d = up; } }
}
const devOf = (p) => { let d = path.resolve(p); for (;;) { try { return fs.statSync(d).dev; } catch { const up = path.dirname(d); if (up === d) return -1; d = up; } } };

export class Importer {
  constructor(db, library, { onEvent = () => {}, workers, workerOptions } = {}) { this.db = db; this.workerOptions = workerOptions; this.library = library; this.emit = onEvent; this.fixed = workers; this.active = null; }

  /** Write the plan down. After this the import can be finished even by a later run of the app. */
  create(plan, { mode = 'copy', verify = true, source = [], options = {} }) {
    const { db } = this;
    const sameDisk = mode === 'move' && plan.rows.every((r, i, a) => i > 0 && a[i - 1].f.dir === r.f.dir ? true : devOf(r.f.src) === devOf(plan.dest));
    const free = freeSpace(plan.dest);
    if (!sameDisk && free !== undefined && free < plan.bytes + 200e6) {
      throw Object.assign(new Error(`Not enough room: this import needs ${human(plan.bytes)} and ${human(Math.max(0, free))} is free on the destination.`), { code: 'ENOSPC', need: plan.bytes, free });
    }
    return db.tx(() => {
      const id = Number(db.run('INSERT INTO imports(started,state,source,dest,mode,options) VALUES(?,?,?,?,?,?)', Date.now(), 'paused', JSON.stringify(source), plan.dest, mode, JSON.stringify({ ...options, verify })).lastInsertRowid);
      const ids = [];
      for (const r of plan.rows) {
        const f = r.f;
        const meta = f.kind === 'side' ? null : JSON.stringify({ kind: f.kind, taken: r.taken, src: f.takenSrc, w: f.w, h: f.h, orient: f.orient, dur: f.dur, camera: f.camera, lens: f.lens, iso: f.iso, fnum: f.fnum, exposure: f.exposure, focal: f.focal, lat: f.lat, lon: f.lon, rating: f.rating, caption: f.caption, tags: f.tags, previews: f.previews, damaged: f.damaged });
        ids.push(Number(db.run('INSERT INTO import_files(import,src,dest,size,mtime,lead,meta,tags) VALUES(?,?,?,?,?,?,?,?)', id, f.src, r.dest, f.size, f.mtime, r.lead === null ? null : ids[r.lead], meta, r.tags?.length ? JSON.stringify(r.tags) : null).lastInsertRowid));
      }
      return id;
    });
  }

  progress(id) {
    const r = this.db.all('SELECT state, count(*) n, sum(size) b FROM import_files WHERE import=? GROUP BY state', id);
    const o = { id, files: 0, bytes: 0, done: 0, doneBytes: 0, failed: 0 };
    for (const x of r) { o.files += x.n; o.bytes += x.b || 0; if (x.state === 'done') { o.done = x.n; o.doneBytes = x.b || 0; } if (x.state === 'error') o.failed = x.n; }
    return o;
  }
  list(limit = 50) {
    return this.db.all('SELECT * FROM imports ORDER BY id DESC LIMIT ?', limit).map((r) => ({ ...r, source: JSON.parse(r.source), options: JSON.parse(r.options), running: this.active?.id === r.id, ...this.progress(r.id) }));
  }
  errors(id) { return this.db.all("SELECT src, dest, error FROM import_files WHERE import=? AND state='error' ORDER BY id LIMIT 1000", id); }

  pause() { if (this.active) { this.active.stop = 'paused'; return this.active.promise; } }
  async cancel(id) {
    if (this.active?.id === id) { this.active.stop = 'cancelled'; await this.active.promise; }
    this.db.run("UPDATE imports SET state='cancelled', finished=? WHERE id=? AND state<>'done'", Date.now(), id);
    this.db.run('UPDATE import_files SET meta=NULL WHERE import=?', id);
  }
  retry(id) { this.db.run("UPDATE import_files SET state='todo', error=NULL WHERE import=? AND state='error'", id); return this.run(id); }

  run(id) {
    if (this.active) throw new Error('An import is already running.');
    const a = (this.active = { id, stop: null });
    a.promise = this.#run(a).finally(() => { this.active = null; });
    return a.promise;
  }

  /** Remove half-written temporary files an interrupted run of this import left behind. */
  #sweep(id) {
    const mine = new RegExp(`^\\.${id}-\\d+\\.lgpart$`);
    for (const d of new Set(this.db.all("SELECT dest FROM import_files WHERE import=? AND state<>'done'", id).map((r) => path.dirname(r.dest)))) {
      try { for (const n of fs.readdirSync(d)) if (mine.test(n)) fs.unlinkSync(path.join(d, n)); } catch {}
    }
  }

  async #run(a) {
    const { db } = this, id = a.id;
    const imp = db.get('SELECT * FROM imports WHERE id=?', id), opt = JSON.parse(imp.options), sources = JSON.parse(imp.source);
    db.run("UPDATE imports SET state='running', message=NULL WHERE id=?", id);
    this.library.addRoot(imp.dest); this.library.hold = true;
    this.#sweep(id);
    const maxW = Math.max(4, Math.min(8, (os.availableParallelism?.() || 4) * 2)); // copies mostly wait for disks, not for the processor
    const pool = new Pool(COPY, this.fixed || 2, this.workerOptions);
    const settled = new Map(), held = []; let done = [];
    const p = this.progress(id); let live = 0, message = null, lastName = '';
    const t0 = Date.now(), b0 = p.doneBytes, win = []; let copied = 0, files = 0;

    // Leads already finished in an earlier run, so their companions can be attached.
    for (const r of db.all("SELECT id, dest FROM import_files f WHERE import=? AND lead IS NULL AND state='done' AND EXISTS(SELECT 1 FROM import_files c WHERE c.lead=f.id AND c.state<>'done')", id)) settled.set(r.id, this.library.idOf(r.dest));

    /** Record finished files. A companion waits until its photo is recorded, so it can point at it. */
    const flush = (last = false) => {
      const batch = [...held.splice(0), ...done]; done = [];
      if (!batch.length) return;
      const settling = new Set(batch.filter((d) => !d.row.lead).map((d) => d.row.id)), ready = [];
      for (const d of batch) (!d.row.lead || last || settled.has(d.row.lead) || settling.has(d.row.lead)) ? ready.push(d) : held.push(d);
      ready.sort((x, y) => (x.row.lead ? 1 : 0) - (y.row.lead ? 1 : 0));
      const added = [];
      db.tx(() => {
        for (const d of ready) {
          const { row } = d;
          if (d.error) { db.run("UPDATE import_files SET state='error', error=? WHERE id=?", d.error, row.id); if (!row.lead) settled.set(row.id, null); continue; }
          const r = d.result;
          let item = null;
          if (row.meta) {
            const x = { dest: r.dest, size: r.size, mtime: r.mtime, quick: r.quick, sha: r.sha, meta: JSON.parse(row.meta), tags: row.tags ? JSON.parse(row.tags) : [], lead: row.lead ? settled.get(row.lead) ?? null : null, importId: id };
            const was = r.removed ? this.library.idOf(row.src) : null;
            item = was ? this.library.relocate(was, x) : this.library.insertImported(x);
            added.push(item);
            db.run('INSERT OR IGNORE INTO seen VALUES(?,?,?)', r.size, r.quick, id);
          }
          if (!row.lead) settled.set(row.id, item);
          db.run("UPDATE import_files SET state='done', sha=?, dest=?, error=NULL, meta=NULL, src_removed=? WHERE id=?", r.sha ?? null, r.dest, r.removed ? 1 : 0, row.id);
        }
      });
      if (added.length) this.library.changed(added);
    };
    const report = (force) => {
      const now = Date.now(); win.push([now, copied, files]); while (win.length > 2 && now - win[0][0] > 6000) win.shift();
      const dt = (now - win[0][0]) / 1000, rate = dt > 0.3 ? (copied - win[0][1]) / dt : 0, fps = dt > 0.3 ? (files - win[0][2]) / dt : 0;
      const doneB = b0 + copied, left = p.bytes - doneB;
      this.emit('import', { id, state: 'running', files: p.files, done: p.done, failed: p.failed, bytes: p.bytes, doneBytes: doneB, rate, fps, eta: rate > 0 ? Math.max(0, Math.round(left / rate)) : null, name: lastName, workers: pool.size, elapsed: now - t0, force });
    };
    const timer = setInterval(() => { flush(); report(); }, 250);

    // Find out how many copies at once this pair of disks likes: try each step for two seconds, then keep
    // the lowest one that is within 10% of the best. Fewer is kinder to cards and spinning disks.
    let rung = 0, mark = null; const rungs = LADDER.filter((n) => n <= maxW), speeds = [];
    const work = () => copied + files * 200e3;
    const tune = this.fixed ? null : setInterval(() => {
      const now = Date.now(); if (!mark) { mark = { t: now, w: work() }; return; } // the first half second of a step is still the old one
      if (now - mark.t < 1900) return;
      speeds.push((work() - mark.w) / (now - mark.t)); mark = null;
      if (++rung < rungs.length) return pool.resize(rungs[rung]);
      const best = Math.max(...speeds); pool.resize(rungs[speeds.findIndex((v) => v >= best * 0.9)]); clearInterval(tune);
    }, 500);

    const one = async (row) => {
      live++; let partial = 0;
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            const result = await pool.run({ id: `${id}-${row.id}`, src: row.src, dest: row.dest, mode: imp.mode, verify: opt.verify }, (n) => { partial += n; copied += n; });
            copied += result.size - partial; files++; p.done++; lastName = path.basename(result.dest);
            done.push({ row, result }); return;
          } catch (e) {
            copied -= partial; partial = 0;
            if (e.code === 'ECLOSED') return;
            const gone = sources.length && !sources.some((s) => fs.existsSync(s));
            if (gone) { a.stop ||= 'paused'; message ||= 'The source was disconnected. Connect it again and choose Resume.'; return; }
            if (DEST_FULL.has(e.code)) { a.stop ||= 'paused'; message ||= 'The destination is full. Free some space and choose Resume.'; return; }
            if (e.code === 'EROFS' || !fs.existsSync(path.parse(imp.dest).root) || (e.code === 'ENOENT' && fs.existsSync(row.src))) { a.stop ||= 'paused'; message ||= `The destination can't be written to (${e.code}). Check the drive and choose Resume.`; return; }
            if (RETRY.has(e.code) && attempt < 2 && !a.stop) { await new Promise((r) => setTimeout(r, 300 * (attempt + 1))); continue; }
            done.push({ row, error: explain(e) }); p.failed++; return;
          }
        }
      } finally { live--; a.wake?.(); }
    };
    try {
      let after = 0, buf = [];
      while (!a.stop) {
        if (!buf.length) { buf = db.all("SELECT id,src,dest,size,lead,meta,tags FROM import_files WHERE import=? AND state='todo' AND id>? ORDER BY id LIMIT 500", id, after); if (!buf.length) break; after = buf.at(-1).id; }
        while (buf.length && live < pool.size * 2) one(buf.shift());
        await new Promise((r) => { a.wake = r; });
      }
      while (live) await new Promise((r) => { a.wake = r; });
    } finally {
      clearInterval(timer); clearInterval(tune);
      flush(true);
      await pool.close();
      setTimeout(() => { this.library.hold = false; }, 4000).unref?.();
    }
    const end = this.progress(id);
    if (!a.stop) this.library.restack(db.all('SELECT DISTINCT folder FROM items WHERE import=?', id).map((r) => r.folder));
    const state = a.stop || 'done';
    db.run('UPDATE imports SET state=?, finished=?, message=? WHERE id=?', state, state === 'done' ? Date.now() : null, message, id);
    const res = { ...end, state, message, elapsed: Date.now() - t0, workers: pool.size, checked: !!(opt.verify || imp.mode === 'move'), mode: imp.mode };
    this.emit('import', res);
    return res;
  }
}

const explain = (e) => ({
  EVERIFY: "The copy didn't match the original after three tries. The original is untouched.",
  EACCES: 'No permission to read or write this file.', EPERM: 'The system refused to read or write this file.',
  ENOENT: 'The file is no longer there.', EIO: 'The disk or card could not read this file.', EBUSY: 'Another program has this file open.',
}[e.code] || e.message);
