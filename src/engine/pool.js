// A small pool of worker threads with batched jobs, per-job progress and crash recovery.
import { Worker } from 'node:worker_threads';

export class Pool {
  constructor(url, size, options = {}) {
    this.url = url; this.options = options;
    this.size = size; this.workers = []; this.idle = []; this.queue = []; this.jobs = new Map(); this.n = 0; this.closed = false;
  }
  #spawn() {
    const w = new Worker(this.url, this.options);
    w.job = null; this.workers.push(w);
    w.on('message', (m) => {
      const j = this.jobs.get(m.id);
      if (!j) return;
      if (m.progress !== undefined) return j.onProgress?.(m.progress);
      this.jobs.delete(m.id); w.job = null;
      m.error ? j.reject(Object.assign(new Error(m.error.message), m.error)) : j.resolve(m.result);
      this.#release(w);
    });
    const died = (why) => {
      if (w.dead) return; w.dead = true;
      this.workers = this.workers.filter((x) => x !== w); this.idle = this.idle.filter((x) => x !== w);
      const j = w.job && this.jobs.get(w.job);
      if (j) { this.jobs.delete(w.job); j.reject(Object.assign(new Error(`worker stopped: ${why}`), { code: 'EWORKER' })); }
      if (!this.closed) this.#pump();
    };
    w.on('error', (e) => died(e.message)); w.on('exit', (c) => died(`exit ${c}`));
    return w;
  }
  #release(w) { if (this.workers.length > this.size) { w.dead = true; this.workers = this.workers.filter((x) => x !== w); w.terminate(); } else this.idle.push(w); this.#pump(); }
  #pump() {
    while (this.queue.length && !this.closed) {
      if (this.workers.length - this.idle.length >= this.size) return;
      const w = this.idle.pop() || this.#spawn();
      const id = this.queue.shift(); w.job = id;
      w.postMessage({ id, job: this.jobs.get(id).job });
    }
  }
  resize(n) { this.size = Math.max(1, n); this.#pump(); }
  run(job, onProgress) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(Object.assign(new Error('closed'), { code: 'ECLOSED' }));
      const id = ++this.n; this.jobs.set(id, { job, resolve, reject, onProgress }); this.queue.push(id); this.#pump();
    });
  }
  get busy() { return this.workers.length - this.idle.length; }
  async close() {
    this.closed = true;
    for (const id of this.queue) { this.jobs.get(id)?.reject(Object.assign(new Error('closed'), { code: 'ECLOSED' })); this.jobs.delete(id); }
    this.queue = [];
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
