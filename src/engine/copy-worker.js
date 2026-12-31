// Puts one file in place. The rules, in order of importance:
//  1. never replace or damage a file that is already there;
//  2. never leave a half-written file under a real name;
//  3. never remove an original until the copy has been read back and matches.
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { quickHash } from './fingerprint.js';
import { PART } from './walk.js';

const buf = Buffer.allocUnsafeSlow(4 << 20);
const made = new Set(), noClone = new Set();
const err = (code, message) => Object.assign(new Error(message), { code });

function hashFile(file) {
  const h = createHash('sha256'), fd = fs.openSync(file, 'r');
  try { for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}
const exists = (p) => { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

/** Give a finished temporary file its real name without ever replacing another file. */
function place(part, dest) {
  try { fs.linkSync(part, dest); fs.unlinkSync(part); return; }
  catch (e) {
    if (e.code === 'EEXIST') throw e;
    // exFAT, FAT and many network drives have no hard links: check, then rename.
    if (exists(dest)) throw err('EEXIST', 'exists');
    fs.renameSync(part, dest);
  }
}
function freeName(dest) {
  const { dir, name, ext } = path.parse(dest);
  for (let k = 2; k < 10000; k++) { const d = path.join(dir, `${name} (${k})${ext}`); if (!exists(d)) return d; }
  throw err('EEXIST', 'no free name');
}

function run(job, progress) {
  const { src, mode, id } = job; let { dest } = job;
  const st = fs.statSync(src);
  if (path.resolve(src) === path.resolve(dest)) return { dest, size: st.size, mtime: Math.floor(st.mtimeMs), same: true };
  const dir = path.dirname(dest);
  if (!made.has(dir)) { fs.mkdirSync(dir, { recursive: true }); made.add(dir); }

  // A previous run may have finished this file but not lived to record it.
  const there = exists(dest);
  let srcSha;
  if (there) {
    if (there.isFile() && there.size === st.size && (srcSha = hashFile(src)) === hashFile(dest)) {
      if (mode === 'move') fs.unlinkSync(src);
      return { dest, sha: srcSha, size: st.size, mtime: Math.floor(there.mtimeMs), quick: quickHash(dest, st.size), already: true, removed: mode === 'move' };
    }
    dest = freeName(dest);
  }
  const sameDisk = fs.statSync(dir).dev === st.dev;
  if (mode === 'move' && sameDisk) {
    for (;;) {
      try { place(src, dest); break; }
      catch (e) { if (e.code === 'EEXIST') { dest = freeName(dest); continue; } if (e.code === 'EXDEV') break; throw e; }
    }
    if (exists(dest) && !exists(src)) return { dest, size: st.size, mtime: Math.floor(st.mtimeMs), quick: quickHash(dest, st.size), removed: true };
  }

  const part = path.join(dir, `.${id}${PART}`);
  let sha, cloned = false;
  try {
    if (sameDisk && !noClone.has(st.dev)) {
      // Same disk on APFS, ReFS, Btrfs or XFS: the copy shares its blocks, takes no time and no space.
      try { fs.copyFileSync(src, part, fs.constants.COPYFILE_FICLONE_FORCE); cloned = true; } catch { noClone.add(st.dev); try { fs.unlinkSync(part); } catch {} }
    }
    if (!cloned) {
      const h = createHash('sha256'), a = fs.openSync(src, 'r');
      let b;
      try {
        b = fs.openSync(part, 'w');
        let total = 0, told = 0;
        for (let n; (n = fs.readSync(a, buf, 0, buf.length, null)) > 0;) {
          const c = buf.subarray(0, n); h.update(c);
          for (let w = 0; w < n;) w += fs.writeSync(b, c, w, n - w);
          total += n;
          if (total - told >= 32 << 20) { progress(total - told); told = total; }
        }
        if (total !== st.size) throw err('ECHANGED', `the original changed while it was being copied (${total} of ${st.size} bytes)`);
        fs.fsyncSync(b);
      } finally { fs.closeSync(a); if (b !== undefined) fs.closeSync(b); }
      sha = h.digest('hex');
      if ((job.verify || mode === 'move') && hashFile(part) !== sha) throw err('EVERIFY', 'the copy did not match the original');
    }
    fs.utimesSync(part, st.atime, st.mtime);
    for (;;) { try { place(part, dest); break; } catch (e) { if (e.code !== 'EEXIST') throw e; dest = freeName(dest); } }
  } catch (e) { try { fs.unlinkSync(part); } catch {} throw e; }
  let removed = false;
  if (mode === 'move') { fs.unlinkSync(src); removed = true; }
  return { dest, sha, size: st.size, mtime: Math.floor(st.mtimeMs), quick: quickHash(dest, st.size), cloned, removed };
}

parentPort.on('message', ({ id, job }) => {
  try { parentPort.postMessage({ id, result: run(job, (progress) => parentPort.postMessage({ id, progress })) }); }
  catch (e) { made.clear(); parentPort.postMessage({ id, error: { code: e.code || 'EFAIL', message: e.message, path: e.path } }); }
});
