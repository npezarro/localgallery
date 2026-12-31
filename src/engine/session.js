// An import being prepared: what is on the card, what is new, and how it splits into groups.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { walk } from './walk.js';
import { Pool } from './pool.js';
import { stackFolder } from './stack.js';
import { dayOf } from './db.js';
import { nameFromPath, natural, folderPath, fileBase, nextSeq } from './naming.js';
import { baseOf } from './stack.js';
import { extOf } from './meta/index.js';

const META = new URL('./meta-worker.js', import.meta.url);
const BATCH = 32;
/** A drive's own label ("NIKON D70", "SANDISK") is never a name for the photos on it. */
const isVolume = (p) => path.parse(p).root === p || /^\/(Volumes|mnt|media(\/[^/]+)?|run\/media\/[^/]+)\/[^/]+$/.test(p);

export class ImportSession {
  constructor(db, { sources, recursive = true, onProgress, workers }) {
    this.db = db; this.sources = sources.map((s) => path.resolve(s)); this.recursive = recursive;
    this.onProgress = onProgress || (() => {}); this.abort = new AbortController();
    this.files = []; this.leads = []; this.errors = []; this.noBreak = new Set(); this.breaks = new Set();
    this.workers = workers || Math.min(4, Math.max(2, os.availableParallelism?.() || 2));
    this.stats = { found: 0, read: 0, bytes: 0, phase: 'listing' };
  }
  cancel() { this.abort.abort(); }

  async scan() {
    const pool = new Pool(META, this.workers); this.pool = pool;
    const pending = new Set(); let batch = [], last = 0;
    const tick = (force) => { const n = Date.now(); if (force || n - last > 120) { last = n; this.onProgress({ ...this.stats }); } };
    const send = () => {
      if (!batch.length) return;
      const b = batch; batch = [];
      const p = pool.run({ op: 'meta', files: b.map((f) => ({ path: f.src, size: f.size, mtime: f.mtime })) }).then((r) => {
        r.forEach((m, i) => { const f = b[i]; if (m.error) { f.bad = m.error; this.errors.push({ path: f.src, error: m.error }); } else this.#take(f, m); });
        this.stats.read += b.length; tick();
      }, (e) => { if (e.code !== 'ECLOSED') for (const f of b) { f.bad = e.code || e.message; this.errors.push({ path: f.src, error: f.bad }); } });
      pending.add(p); p.finally(() => pending.delete(p));
    };
    try {
      for (const root of this.sources) {
        const st = await fs.promises.stat(root);
        const base = st.isDirectory() ? root : path.dirname(root);
        const add = (dir, list) => {
          const rel = path.relative(base, dir), top = isVolume(base) ? '' : path.basename(base);
          for (const x of list) {
            const f = { i: this.files.length, src: path.join(dir, x.name), dir, rel: path.join(top, rel), name: x.name, kind: x.kind, size: x.size, mtime: x.mtime };
            this.files.push(f); this.stats.bytes += x.size;
            if (x.kind !== 'side') { this.stats.found++; batch.push(f); if (batch.length >= BATCH) send(); }
          }
          tick();
        };
        if (st.isDirectory()) this.errors.push(...await walk(root, { onDir: add, signal: this.abort.signal, recursive: this.recursive }));
        else { const { kindOf } = await import('./meta/index.js'); const kind = kindOf(root); if (kind) add(base, [{ name: path.basename(root), kind, size: st.size, mtime: Math.floor(st.mtimeMs) }]); }
      }
      send(); await Promise.all(pending);
      if (this.abort.signal.aborted) throw Object.assign(new Error('cancelled'), { code: 'ECANCELLED' });
      this.stats.phase = 'comparing'; tick(true);
      this.#stack();
      await this.#findKnown(pool);
      this.stats.phase = 'ready'; tick(true);
    } finally { await pool.close(); this.pool = null; }
    return this.summary();
  }

  #take(f, m) {
    f.taken = m.taken; f.takenSrc = m.takenSrc; f.w = m.width; f.h = m.height; f.orient = m.orientation; f.dur = m.duration; f.camera = m.camera;
    f.lens = m.lens; f.iso = m.iso; f.fnum = m.fnum; f.exposure = m.exposure; f.focal = m.focal; f.lat = m.lat; f.lon = m.lon;
    f.rating = m.rating; f.caption = m.caption; f.tags = m.tags; f.previews = m.previews; f.exifThumb = m.exifThumb; f.damaged = m.damaged;
  }

  #stack() {
    const dirs = new Map();
    for (const f of this.files) { if (f.bad) continue; const l = dirs.get(f.dir); l ? l.push(f) : dirs.set(f.dir, [f]); }
    this.leads = []; this.members = new Map();
    for (const list of dirs.values()) {
      const lead = stackFolder(list);
      for (const f of list) {
        const l = lead.get(f);
        if (l === undefined) this.leads.push(f);
        else if (l) { f.lead = l.i; const m = this.members.get(l.i); m ? m.push(f) : this.members.set(l.i, [f]); }
      }
    }
  }

  /** Mark photos that were imported before, and repeats within this source. */
  async #findKnown(pool) {
    const { db } = this;
    const known = new Set(db.all('SELECT DISTINCT size FROM seen').map((r) => r.size));
    const lib = new Set(db.all('SELECT DISTINCT size FROM items WHERE missing=0').map((r) => r.size));
    const main = this.files.filter((f) => f.kind !== 'side' && !f.bad);
    const counts = new Map(); for (const f of main) counts.set(f.size, (counts.get(f.size) || 0) + 1);
    const check = main.filter((f) => known.has(f.size) || lib.has(f.size) || counts.get(f.size) > 1);
    const hash = async (list, set) => {
      const jobs = [];
      for (let i = 0; i < list.length; i += BATCH) { const b = list.slice(i, i + BATCH); jobs.push(pool.run({ op: 'quick', files: b.map((f) => ({ path: f.src, size: f.size })) }).then((r) => r.forEach((q, k) => { if (typeof q === 'string') set(b[k], q); }))); }
      await Promise.all(jobs);
    };
    await hash(check, (f, q) => { f.quick = q; });
    // Library photos that were never fingerprinted but could match by size.
    const sizes = [...new Set(check.map((f) => f.size))].filter((s) => lib.has(s));
    const todo = [];
    for (const s of sizes) for (const r of db.all('SELECT i.id, f.path dir, i.name, i.size, i.mtime FROM items i JOIN folders f ON f.id=i.folder WHERE i.size=? AND i.quick IS NULL AND i.missing=0', s)) todo.push({ id: r.id, src: path.join(r.dir, r.name), size: r.size });
    const got = []; await hash(todo, (f, q) => got.push([q, f.id]));
    db.tx(() => { for (const [q, id] of got) db.run('UPDATE items SET quick=? WHERE id=?', q, id); });
    const here = new Set();
    // Oldest path first, so the copy that is kept is predictable.
    for (const f of check.sort((a, b) => natural(a.src, b.src))) {
      if (!f.quick) continue;
      const k = `${f.size}:${f.quick}`;
      if (db.get('SELECT 1 FROM seen WHERE size=? AND quick=?', f.size, f.quick) || db.get('SELECT 1 FROM items WHERE size=? AND quick=? AND missing=0', f.size, f.quick)) f.known = 'imported';
      else if (here.has(k)) f.known = 'repeat'; else here.add(k);
    }
    for (const l of this.leads) {
      const all = [l, ...(this.members.get(l.i) || []).filter((m) => m.kind !== 'side')];
      l.dup = all.every((f) => f.known) ? l.known : null;
    }
  }

  summary() {
    const n = { photo: 0, raw: 0, video: 0 }; let dup = 0, paired = 0;
    const cams = new Map();
    for (const f of this.leads) { n[f.kind]++; if (f.dup) dup++; if (this.members.get(f.i)?.some((m) => m.kind !== 'side')) paired++; if (f.camera) cams.set(f.camera, (cams.get(f.camera) || 0) + 1); }
    return { total: this.leads.length, files: this.files.length, bytes: this.stats.bytes, kinds: n, already: dup, paired, errors: this.errors.slice(0, 200), errorCount: this.errors.length, cameras: [...cams].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })), sources: this.sources };
  }

  /** The time used for grouping and naming, after correcting a camera's clock. */
  time(f) { return f.taken + (this.shift?.[f.camera] || 0) * 60000; }

  /**
   * mode: day | gap | folder | one. Groups are runs of a sorted list, so merging two neighbours is
   * removing a boundary and splitting is adding one. A group's key is its first photo.
   */
  group({ mode = 'day', gapHours = 4, dayStart = 0, shift = {}, showKnown = false, kinds } = {}) {
    this.shift = shift; this.opts = { mode, gapHours, dayStart, showKnown };
    const list = this.leads.filter((f) => (showKnown || !f.dup) && (!kinds || kinds[f.kind] !== false));
    const byTime = (a, b) => this.time(a) - this.time(b) || natural(a.name, b.name) || a.i - b.i;
    list.sort(mode === 'folder' ? (a, b) => natural(a.rel, b.rel) || byTime(a, b) : byTime);
    const dayMs = (f) => this.time(f) - dayStart * 3600e3;
    const groups = []; let cur, prev;
    for (const f of list) {
      let cut = !prev;
      if (prev) {
        if (mode === 'day') cut = dayOf(dayMs(prev)) !== dayOf(dayMs(f));
        else if (mode === 'gap') cut = this.time(f) - this.time(prev) > gapHours * 3600e3;
        else if (mode === 'folder') cut = prev.rel !== f.rel;
        if (cut && this.noBreak.has(f.i)) cut = false;
        if (this.breaks.has(f.i)) cut = true;
      }
      if (cut) groups.push((cur = { key: f.i, items: [] }));
      cur.items.push(f); prev = f;
    }
    this.groups = groups;
    for (const g of groups) g.date = dayMs(g.items.reduce((a, b) => (this.time(a) <= this.time(b) ? a : b)));
    return groups.map((g) => this.#describe(g));
  }
  #describe(g) {
    const n = { photo: 0, raw: 0, video: 0 }; let bytes = 0, paired = 0, known = 0; const names = new Map(), dirs = new Set();
    let a = Infinity, b = -Infinity;
    for (const f of g.items) {
      n[f.kind]++; bytes += f.size; if (f.dup) known++;
      const m = this.members.get(f.i); if (m) { for (const x of m) bytes += x.size; if (m.some((x) => x.kind === 'raw')) paired++; }
      const t = this.time(f); if (t < a) a = t; if (t > b) b = t;
      dirs.add(f.rel);
      f.hint ??= nameFromPath(f.rel); if (f.hint) names.set(f.hint, (names.get(f.hint) || 0) + 1);
    }
    const top = [...names].sort((x, y) => y[1] - x[1])[0];
    const cover = []; const step = Math.max(1, g.items.length / 24);
    for (let i = 0; cover.length < 24 && Math.floor(i) < g.items.length; i += step) cover.push(g.items[Math.floor(i)].i);
    return { key: g.key, ext: extOf(g.items[0].name).toUpperCase(), date: g.date, from: a, to: b, count: g.items.length, kinds: n, paired, bytes, known, folders: [...dirs].slice(0, 5), suggested: top && top[1] >= g.items.length * 0.6 ? top[0] : '', cover };
  }
  items(key, offset = 0, limit = 500) {
    const g = this.groups?.find((x) => x.key === key);
    return g ? g.items.slice(offset, offset + limit).map((f) => ({ i: f.i, name: f.name, kind: f.kind, taken: this.time(f), src: f.takenSrc, size: f.size, dur: f.dur, dup: f.dup, w: f.w, h: f.h, paired: this.members.get(f.i)?.filter((m) => m.kind !== 'side').map((m) => extOf(m.name).toUpperCase()) })) : [];
  }
  /** How many photos and bytes an import with these choices would bring in. */
  tally({ skip = [], exclude = [] }) {
    const a = new Set(skip), b = new Set(exclude); let count = 0, bytes = 0;
    for (const g of this.groups || []) if (!a.has(g.key)) for (const f of g.items) if (!b.has(f.i)) { count++; bytes += f.size; for (const m of this.members.get(f.i) || []) bytes += m.size; }
    return { count, bytes };
  }
  merge(key) { const at = this.groups.findIndex((g) => g.key === key); if (at > 0) { this.noBreak.add(key); this.breaks.delete(key); return this.groups[at - 1].key; } }
  split(i) { this.breaks.add(i); this.noBreak.delete(i); }

  /** Decide every destination path. Nothing is written yet. */
  plan({ dest, folderTpl, fileTpl, names = {}, tags = {}, skip = [], exclude = [] }) {
    const skipG = new Set(skip), skipI = new Set(exclude), used = new Map(), rows = [], counters = new Map();
    dest = path.resolve(dest);
    const folder = (dir) => {
      let u = used.get(dir);
      if (!u) {
        u = new Set();
        try { for (const n of fs.readdirSync(dir)) u.add(baseOf(n).toLowerCase().normalize('NFC')); } catch {}
        used.set(dir, u);
      }
      return u;
    };
    // First pass: how many photos each folder gets, so numbers are wide enough to sort.
    const todo = [], incoming = new Map();
    for (const g of this.groups) {
      if (skipG.has(g.key)) continue;
      const items = g.items.filter((f) => !skipI.has(f.i));
      if (!items.length) continue;
      const parts = folderPath(folderTpl, { ms: g.date, name: names[g.key] });
      const dir = path.join(dest, ...parts);
      incoming.set(dir, (incoming.get(dir) || 0) + items.length);
      todo.push({ g, items, dir, leaf: parts.at(-1) });
    }
    for (const { g, items, dir, leaf } of todo) {
      const u = folder(dir), name = names[g.key] || '';
      for (const f of items) {
        const ctx = { ms: fileTpl.includes('{HH}') ? this.time(f) : g.date, name, folder: leaf, original: baseOf(f.name), camera: f.camera };
        let base;
        if (fileTpl.includes('{seq}')) {
          const ck = `${dir}\n${fileBase(fileTpl, { ...ctx, seq: 0 })}`;
          let c = counters.get(ck);
          if (!c) { const n = nextSeq(u, fileTpl, ctx); counters.set(ck, (c = { n, digits: Math.max(3, String(n + incoming.get(dir) - 1).length) })); }
          do base = fileBase(fileTpl, { ...ctx, seq: c.n++, digits: c.digits }); while (u.has(base.toLowerCase()));
        } else {
          base = fileBase(fileTpl, ctx);
          for (let k = 2, b0 = base; u.has(base.toLowerCase().normalize('NFC')); k++) base = `${b0} (${k})`;
        }
        u.add(base.toLowerCase().normalize('NFC'));
        const group = rows.length;
        const put = (x, lead) => rows.push({ f: x, dest: path.join(dir, base + suffix(x.name)), lead, tags: lead === null ? tags[g.key] : undefined, taken: this.time(x.taken === undefined ? f : x) });
        put(f, null);
        for (const m of this.members.get(f.i) || []) put(m, group);
      }
    }
    return { rows, bytes: rows.reduce((s, r) => s + r.f.size, 0), folders: incoming.size, count: rows.filter((r) => r.lead === null).length, dest };
  }
}
/** Everything after the base name: ".CR3", or ".CR3.xmp" for a sidecar named after a full file name. */
function suffix(name) { return name.slice(baseOf(name).length); }
