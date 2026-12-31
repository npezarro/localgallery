// Fast recursive listing. Many directories at once, natural order inside each, nothing fatal:
// an unreadable folder is reported and skipped.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { kindOf, extOf, SIDECAR } from './meta/index.js';

const SKIP_DIR = /^(\$recycle\.bin|system volume information|\.trash.*|\.spotlight-v100|\.fseventsd|\.temporaryitems|node_modules|@eadir|\.git|.*\.(photoslibrary|lrdata|lrlibrary|cocatalog|app))$/i;
export const PART = '.lgpart';
// OneDrive, iCloud and the like show files that aren't really on this computer. Opening one downloads it,
// so a library scan must not. Such a file has a size but occupies no blocks.
const CLOUD = /onedrive|cloudstorage|mobile documents|icloud|dropbox|google ?drive|\bbox\b/i;
const cloudAware = process.platform === 'win32' || process.platform === 'darwin';

export async function walk(root, { onDir, signal, recursive = true, concurrency = 16 } = {}) {
  const errors = []; let active = 0, wake;
  const queue = [root];
  await new Promise((resolve, reject) => {
    wake = () => {
      if (signal?.aborted) return active ? undefined : resolve();
      while (active < concurrency && queue.length) {
        const dir = queue.pop(); active++;
        one(dir).then(() => { active--; wake(); }, (e) => { active--; e.root ? reject(e) : wake(); });
      }
      if (!active && !queue.length) resolve();
    };
    wake();
  });
  return errors;

  async function one(dir) {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); }
    catch (e) { if (dir === root) throw Object.assign(e, { root: true }); errors.push({ path: dir, error: e.code }); return; }
    const files = [];
    for (const e of ents) {
      if (e.name.startsWith('._') || (e.name.startsWith('.') && e.isDirectory())) continue;
      if (e.isDirectory()) { if (recursive && !SKIP_DIR.test(e.name)) queue.push(path.join(dir, e.name)); }
      else if (e.isFile()) { const kind = kindOf(e.name) || (SIDECAR.has(extOf(e.name)) ? 'side' : null); if (kind && !e.name.startsWith('.')) files.push({ name: e.name, kind }); }
    }
    const out = [];
    for (let i = 0; i < files.length; i += 64) {
      await Promise.all(files.slice(i, i + 64).map(async (f) => {
        try { const st = await fsp.stat(path.join(dir, f.name)); out.push({ name: f.name, kind: f.kind, size: st.size, mtime: Math.floor(st.mtimeMs), cloud: cloudAware && st.blocks === 0 && st.size > 4096 && CLOUD.test(dir) || undefined }); }
        catch (e) { errors.push({ path: path.join(dir, f.name), error: e.code }); }
      }));
      if (signal?.aborted) return;
    }
    await onDir?.(dir, out);
  }
}
