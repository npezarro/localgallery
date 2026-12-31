// Windows makes thumbnails of videos and HEIC photos on the thread that asks: 20 to 600 ms each, or for ever when a
// codec hangs. So a second copy of the app without a window asks, and this one never waits. It starts when first
// needed, stops when idle, and is replaced when it gets stuck.
import { app, nativeImage } from 'electron';
import { spawn } from 'node:child_process';

export const HELPER = '--thumbnail-helper';

export async function systemThumb(file, edge) {
  try { const im = await nativeImage.createThumbnailFromPath(file, { width: edge, height: edge }); return im.isEmpty() ? null : im.toJPEG(edge > 1000 ? 88 : 78); } catch { return null; }
}

/** The helper's side. */
export function serve() {
  app.setPath('userData', process.env.LG_HELPER_DIR); app.disableHardwareAcceleration();
  process.on('disconnect', () => app.exit(0)); // the app is gone
  app.whenReady().then(() => {
    process.on('message', async ({ id, file, edge }) => { const data = await systemThumb(file, edge); process.send?.({ id, data: data && data.toString('base64') }); });
    process.send?.({ ready: true });
  });
}

/** The app's side: one request at a time, in order. */
export class ThumbHelper {
  constructor(dir, { limit = 15000, idle = 30000 } = {}) { Object.assign(this, { dir, limit, idle, queue: [], child: null, job: null, n: 0, failed: 0, closed: false }); }
  get(file, edge) { if (this.closed) return Promise.resolve(null); return new Promise((ok) => { this.queue.push({ id: ++this.n, file, edge, ok }); this.#next(); }); }
  close() { this.closed = true; for (const j of [this.job, ...this.queue]) j?.ok(null); this.job = null; this.queue = []; this.#stop(); }
  #stop() { clearTimeout(this.timer); const c = this.child; this.child = null; this.ready = false; c?.kill(); }
  #done(data) { clearTimeout(this.timer); const j = this.job; this.job = null; j?.ok(data); this.#next(); }
  #next() {
    if (this.job || this.closed) return;
    clearTimeout(this.timer);
    if (!this.queue.length) { this.timer = setTimeout(() => this.#stop(), this.idle); return; }
    this.job = this.queue.shift();
    if (this.failed >= 3) { systemThumb(this.job.file, this.job.edge).then((d) => this.#done(d)); return; } // it won't start here: slow is better than nothing
    if (!this.child) this.#start();
    this.timer = setTimeout(() => { if (!this.ready) this.failed++; this.#stop(); this.#done(null); }, this.limit);
    if (this.ready) this.#send();
  }
  #send() { const { id, file, edge } = this.job; this.child.send({ id, file, edge }, () => {}); }
  #start() {
    const c = this.child = spawn(process.execPath, app.isPackaged ? [HELPER] : [app.getAppPath(), HELPER, ...(process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : [])], { env: { ...process.env, LG_HELPER_DIR: this.dir }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    const gone = () => { if (this.child !== c) return; if (!this.ready) this.failed++; this.child = null; this.ready = false; if (this.job) this.#done(null); };
    c.on('error', gone); c.on('exit', gone);
    c.on('message', (m) => {
      if (this.child !== c) return;
      if (m.ready) { this.ready = true; this.failed = 0; if (this.job) this.#send(); }
      else if (m.id === this.job?.id) this.#done(m.data ? Buffer.from(m.data, 'base64') : null);
    });
  }
}
