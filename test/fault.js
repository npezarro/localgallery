// Preloaded into copy workers by copy.test.js.
import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const f = process.env.LG_FAULT; const clone = fs.copyFileSync; fs.copyFileSync = (a, b, m) => { if (m) throw Object.assign(new Error('no clone'), { code: 'ENOTSUP' }); return clone(a, b, m); };
const w = fs.writeSync; let n = 0;
if (f === 'full') fs.writeSync = (...a) => { if (++n > 2) throw Object.assign(new Error('full'), { code: 'ENOSPC' }); return w(...a); };
if (f === 'corrupt') { fs.writeSync = (fd, b, o, l) => { const c = Buffer.from(b.subarray(o, o + l)); c[c.length >> 1] ^= 1; return w(fd, c, 0, l); }; const s = fs.statSync; fs.statSync = (p, ...r) => { const x = s(p, ...r); if (x && x.isDirectory()) x.dev += 1; return x; }; }
syncBuiltinESMExports();
