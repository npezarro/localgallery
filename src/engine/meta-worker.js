import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import { readMeta } from './meta/index.js';
import { quickHash } from './fingerprint.js';

const ops = {
  meta: (f) => readMeta(f.path, f.size === undefined ? fs.statSync(f.path) : { size: f.size, mtimeMs: f.mtime }),
  quick: (f) => quickHash(f.path, f.size),
};
parentPort.on('message', ({ id, job }) => {
  parentPort.postMessage({ id, result: job.files.map((f) => { try { return ops[job.op](f); } catch (e) { return { error: e.code || e.message }; } }) });
});
