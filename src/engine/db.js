// One SQLite file holds the library. Photos themselves are never stored in it or changed by it.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = [`
CREATE TABLE roots(id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, added INTEGER, scanned INTEGER, online INTEGER DEFAULT 1);
CREATE TABLE folders(id INTEGER PRIMARY KEY AUTOINCREMENT, root INTEGER NOT NULL, path TEXT NOT NULL UNIQUE, parent INTEGER, name TEXT NOT NULL);
CREATE TABLE items(
  id INTEGER PRIMARY KEY AUTOINCREMENT, folder INTEGER NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
  size INTEGER NOT NULL, mtime INTEGER NOT NULL, taken INTEGER NOT NULL, taken_src TEXT, day INTEGER NOT NULL,
  w INTEGER, h INTEGER, orient INTEGER, dur REAL, camera TEXT, lens TEXT, iso INTEGER, fnum REAL, exposure REAL, focal REAL,
  lat REAL, lon REAL, previews TEXT, quick TEXT, sha TEXT,
  lead INTEGER,                 -- the photo this file accompanies (raw of a JPEG, clip of a Live Photo)
  rating INTEGER NOT NULL DEFAULT 0, flag INTEGER NOT NULL DEFAULT 0, caption TEXT,
  import INTEGER, added INTEGER, missing INTEGER NOT NULL DEFAULT 0, damaged INTEGER NOT NULL DEFAULT 0,
  cloud INTEGER NOT NULL DEFAULT 0, -- listed by OneDrive/iCloud but not downloaded: never opened in the background
  UNIQUE(folder, name));
CREATE INDEX items_taken ON items(taken, id);
CREATE INDEX items_size ON items(size);
CREATE INDEX items_lead ON items(lead) WHERE lead IS NOT NULL;
CREATE TABLE tags(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
CREATE TABLE item_tags(item INTEGER NOT NULL, tag INTEGER NOT NULL, PRIMARY KEY(item, tag)) WITHOUT ROWID;
CREATE INDEX item_tags_tag ON item_tags(tag, item);
-- Remembers everything ever imported, so a card can be plugged in again without making copies,
-- even after a photo was moved, renamed or deleted from the library.
CREATE TABLE seen(size INTEGER NOT NULL, quick TEXT NOT NULL, import INTEGER, PRIMARY KEY(size, quick)) WITHOUT ROWID;
CREATE TABLE imports(id INTEGER PRIMARY KEY AUTOINCREMENT, started INTEGER, finished INTEGER, state TEXT NOT NULL, source TEXT, dest TEXT, mode TEXT, options TEXT, message TEXT);
CREATE TABLE import_files(
  id INTEGER PRIMARY KEY AUTOINCREMENT, import INTEGER NOT NULL, src TEXT NOT NULL, dest TEXT NOT NULL,
  size INTEGER, mtime INTEGER, lead INTEGER, meta TEXT, tags TEXT,
  state TEXT NOT NULL DEFAULT 'todo', sha TEXT, error TEXT, src_removed INTEGER DEFAULT 0);
CREATE INDEX import_files_state ON import_files(import, state);
CREATE TABLE renames(id INTEGER PRIMARY KEY AUTOINCREMENT, batch INTEGER NOT NULL, at INTEGER, src TEXT, dest TEXT, undone INTEGER DEFAULT 0);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
`];

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000; PRAGMA cache_size=-65536; PRAGMA temp_store=MEMORY;');
  const v = db.prepare('PRAGMA user_version').get().user_version;
  if (v > SCHEMA.length) throw new Error('This library was made by a newer version of LocalGallery.');
  for (let i = v; i < SCHEMA.length; i++) tx(db, () => { db.exec(SCHEMA[i]); db.exec(`PRAGMA user_version=${i + 1}`); });
  const cache = new Map();
  /** Prepared statement, compiled once. */
  const q = (sql) => { let s = cache.get(sql); if (!s) cache.set(sql, (s = db.prepare(sql))); return s; };
  return {
    raw: db, q,
    get: (sql, ...a) => q(sql).get(...a), all: (sql, ...a) => q(sql).all(...a), run: (sql, ...a) => q(sql).run(...a),
    tx: (fn) => tx(db, fn), close: () => { cache.clear(); db.close(); },
    setting(k, val) {
      if (val === undefined) { const r = q('SELECT value FROM settings WHERE key=?').get(k); return r ? JSON.parse(r.value) : undefined; }
      q('INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, JSON.stringify(val));
      return val;
    },
  };
}
let depth = 0;
function tx(db, fn) {
  if (depth) return fn();
  db.exec('BEGIN IMMEDIATE'); depth++;
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; } finally { depth--; }
}
export const dayOf = (ms) => { const d = new Date(ms); return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(); };
