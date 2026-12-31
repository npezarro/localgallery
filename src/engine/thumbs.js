// Thumbnails. All of them live in one SQLite file: 100,000 small files would crawl on Windows,
// 100,000 rows do not. What is on screen is made first; the rest is filled in quietly.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Pool } from './pool.js';

const run = promisify(execFile);

const require = createRequire(import.meta.url);
export const EDGE = 400;
const HEIC = new Set(['heic', 'heif', 'hif']);

export function openThumbs(file, readOnly = false) {
  if (!readOnly) fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file, { readOnly });
  if (!readOnly) db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=OFF; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS thumbs(id INTEGER PRIMARY KEY, v INTEGER NOT NULL, data BLOB)');
  return db;
}
export function readSlice(file, off, len) {
  const fd = fs.openSync(file, 'r');
  try { const b = Buffer.allocUnsafe(len); let n = 0; while (n < len) { const r = fs.readSync(fd, b, n, len - n, off + n); if (!r) break; n += r; } return b.subarray(0, n); } finally { fs.closeSync(fd); }
}
const ORIENT = { 2: { flop: 1 }, 3: { rotate: 180 }, 4: { flip: 1 }, 5: { rotate: 90, flop: 1 }, 6: { rotate: 90 }, 7: { rotate: 270, flop: 1 }, 8: { rotate: 270 } };

export class Thumbs {
  constructor(file, { osThumb = null, concurrency } = {}) {
    this.db = openThumbs(file); this.osThumb = osThumb;
    this.sharp = require('sharp'); this.sharp.concurrency(1); this.sharp.cache({ memory: 64, files: 0, items: 50 });
    this.size = concurrency || Math.max(1, Math.min(6, (os.availableParallelism?.() || 2) - 1));
    this.put = this.db.prepare('INSERT INTO thumbs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET v=excluded.v, data=excluded.data');
    this.range = this.db.prepare('SELECT id, v FROM thumbs WHERE id BETWEEN ? AND ?'); this.has = this.db.prepare('SELECT v FROM thumbs WHERE id=?'); this.get = this.db.prepare('SELECT data FROM thumbs WHERE id=? AND v=?');
    this.now = []; this.later = []; this.pending = new Map(); this.active = 0; this.buffer = []; this.paused = false;
  }
  /** Wanted right now. Newest request first: that is what the person just scrolled to. */
  want(item) {
    const p = this.pending.get(item.id); if (p) { if (!p.started && !p.front) { p.front = true; this.now.push(p); } return p.promise; }
    const j = { item, front: true }; j.promise = new Promise((r) => { j.resolve = r; });
    this.pending.set(item.id, j); this.now.push(j); this.#pump(); return j.promise;
  }
  drop(id) { const j = this.pending.get(id); if (j && !j.started) { j.front = false; this.now = this.now.filter((x) => x !== j); if (!j.bg) { this.pending.delete(id); j.resolve(null); } } }
  /** Fill in the background. `next` returns more items, null for "ask again shortly", or an empty list when all is done. */
  fill(next, onIdle) { this.next = next; this.onIdle = onIdle; this.#pump(); }
  pause(on) { this.paused = on; if (!on) this.#pump(); }
  #pump() {
    while (this.active < this.size) {
      let j = this.now.pop();
      if (!j) {
        if (this.paused || this.closed || this.active >= Math.max(1, this.size - 1)) return;
        if (!this.later.length && this.next) { const more = this.next(); if (!more) { this.soon ??= setTimeout(() => { this.soon = null; this.#pump(); }, 4); return; } this.later = more; if (!this.later.length) { this.next = null; this.#flush(); this.onIdle?.(); } }
        const item = this.later.shift(); if (!item) return;
        if (this.pending.has(item.id)) continue;
        j = { item, bg: true }; j.promise = new Promise((r) => { j.resolve = r; }); this.pending.set(item.id, j);
      }
      if (j.started) continue;
      j.started = true; this.active++;
      this.make(j.item).catch(() => null).then((data) => {
        this.buffer.push([j.item.id, j.item.v, data]); if (this.buffer.length >= 32) this.#flush(); else this.timer ??= setTimeout(() => this.#flush(), 400);
        this.pending.delete(j.item.id); j.resolve(data); this.active--; this.#pump();
      });
    }
  }
  #flush() {
    clearTimeout(this.timer); this.timer = null; if (!this.buffer.length || this.closed) return;
    const b = this.buffer; this.buffer = [];
    this.db.exec('BEGIN'); for (const r of b) this.put.run(...r); this.db.exec('COMMIT'); // a null row means "tried, can't": not retried until the file changes
  }
  forget(ids) { const d = this.db.prepare('DELETE FROM thumbs WHERE id=?'); this.db.exec('BEGIN'); for (const i of ids) d.run(i); this.db.exec('COMMIT'); }

  /** JPEG bytes for one picture, or null when this computer can't decode it. */
  async make(it, edge = EDGE) {
    const ext = it.ext, large = edge > 1000;
    if (it.kind === 'raw') {
      // A stored preview of a few hundred pixels is fine for the grid but not for a full window.
      if (large && !it.previews?.some((p) => Math.max(p.w, p.h) >= 1400)) { const r = await this.sips(it, edge); if (r) return r; }
      for (const p of pickPreviews(it.previews, edge)) { const r = await this.#scale(await this.trim(readSlice(it.path, p.off, p.len), it, p), it.orient, edge).catch(() => null); if (r) return r; }
      return this.osThumb ? this.osThumb(it.path, edge) : null;
    }
    if (it.kind === 'video') return this.osThumb ? this.osThumb(it.path, edge) : null;
    if (HEIC.has(ext) && large) return (await this.sips(it, edge)) || this.heic(it.path, edge); // system thumbnails stop at a few hundred pixels
    if (HEIC.has(ext)) { const r = this.osThumb && await this.osThumb(it.path, edge).catch(() => null); return r || this.heic(it.path, edge); }
    try { return await this.#scale(it.path, null, edge); }
    catch (e) { const r = this.osThumb && await this.osThumb(it.path, edge).catch(() => null); if (r) return r; throw e; }
  }
  /** Small previews are often 4:3 with black bars around another shape. Cut the bars off. */
  async trim(jpeg, it, p) {
    if (!it.w || !it.h || Math.max(p.w, p.h) > 700) return jpeg;
    const turned = it.orient >= 5, want = turned ? it.h / it.w : it.w / it.h, has = p.w / p.h; if (Math.abs(want - has) / has < 0.03 || (want > 1) !== (has > 1)) return jpeg;
    const width = want < has ? Math.min(p.w, Math.round(p.h * want)) : p.w, height = want > has ? Math.min(p.h, Math.round(p.w / want)) : p.h;
    return this.sharp(jpeg, { failOn: 'none' }).extract({ left: (p.w - width) >> 1, top: (p.h - height) >> 1, width, height }).jpeg({ quality: 92 }).toBuffer();
  }
  /** orient: null reads it from the file's own EXIF; a number overrides (previews inside raw files don't carry it). */
  async #scale(input, orient, edge) {
    let s = this.sharp(input, { failOn: 'none', limitInputPixels: 1e9, sequentialRead: true });
    if (orient === null) s = s.rotate();
    else { const o = ORIENT[orient]; if (o?.rotate) s = s.rotate(o.rotate); if (o?.flip) s = s.flip(); if (o?.flop) s = s.flop(); }
    return s.resize(edge, edge, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).toColourspace('srgb').jpeg({ quality: edge > 1000 ? 88 : 78 }).toBuffer();
  }
  /** macOS can decode HEIC and most raw formats at full size by itself. */
  async sips(it, edge) {
    if (process.platform !== 'darwin') return null;
    const out = path.join(os.tmpdir(), `lg-${process.pid}-${it.id}.jpg`), longest = Math.max(it.w || 0, it.h || 0);
    try { await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '88', ...(longest && longest <= edge ? [] : ['-Z', String(edge)]), it.path, '--out', out], { timeout: 20000 }); return await fs.promises.readFile(out); }
    catch { return null; } finally { fs.promises.unlink(out).catch(() => {}); }
  }
  async heic(file, edge) {
    this.heicPool ??= new Pool(new URL('./heic-worker.js', import.meta.url), 1);
    const r = await this.heicPool.run({ file });
    return this.sharp(Buffer.from(r.data), { raw: { width: r.width, height: r.height, channels: 4 } }).resize(edge, edge, { fit: 'inside', withoutEnlargement: true }).removeAlpha().jpeg({ quality: edge > 1000 ? 88 : 78 }).toBuffer();
  }
  /** A picture for the full-window viewer when the browser engine can't show the file itself. */
  async full(it, edge = 3840) { return this.make(it, edge); }
  async close() { clearTimeout(this.soon); this.closed = false; this.#flush(); this.closed = true; this.now = []; this.later = []; this.next = null; await this.heicPool?.close(); this.db.close(); }
}
/** Smallest preview that is big enough first, then larger ones, then whatever is left. */
export function pickPreviews(list, edge) {
  const l = [...(list || [])].sort((a, b) => a.w * a.h - b.w * b.h), ok = l.filter((p) => Math.max(p.w, p.h) >= edge);
  return [...ok, ...l.filter((p) => !ok.includes(p)).reverse()];
}
