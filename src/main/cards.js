// Notices memory cards and cameras that mount as drives: anything removable with a DCIM folder on it.
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

async function candidates() {
  if (process.platform === 'win32') return Array.from({ length: 23 }, (_, i) => `${String.fromCharCode(68 + i)}:\\`);
  const tops = process.platform === 'darwin' ? ['/Volumes'] : [`/media/${os.userInfo().username}`, `/run/media/${os.userInfo().username}`];
  const out = []; for (const t of tops) try { for (const n of await fsp.readdir(t)) out.push(path.join(t, n)); } catch {} return out;
}
export function watchCards(onChange, every = 4000) {
  const busy = new Set(); let list = [], stopped = false, timer;
  const look = async (d) => { if (busy.has(d)) return null; busy.add(d); try { await fsp.access(path.join(d, 'DCIM')); return { path: d, name: process.platform === 'win32' ? `Card in ${d.slice(0, 2)}` : path.basename(d) }; } catch { return null; } finally { busy.delete(d); } };
  const tick = async () => {
    // A dead network drive can take a minute to answer; it must not hold up the others.
    const found = (await Promise.all((await candidates()).map((d) => Promise.race([look(d), new Promise((r) => setTimeout(r, 2500, null))])))).filter(Boolean);
    if (JSON.stringify(found) !== JSON.stringify(list)) { list = found; onChange(list); }
    if (!stopped) timer = setTimeout(tick, every);
  };
  tick(); return { now: () => list, stop: () => { stopped = true; clearTimeout(timer); } };
}
