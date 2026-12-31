// Quick fingerprint: size plus the start, middle and end of the file. Three small reads (72 KB) decide whether
// a 60 MB photo has been imported before. Never used to decide whether an original may be deleted.
import fs from 'node:fs';
import { createHash } from 'node:crypto';

const N = 24576;
export function quickHash(file, size) {
  const fd = fs.openSync(file, 'r');
  try {
    size ??= fs.fstatSync(fd).size;
    const h = createHash('sha256').update(String(size));
    const buf = Buffer.allocUnsafe(N);
    const spots = size <= 3 * N ? [0, N, 2 * N] : [0, Math.floor(size / 2) - N / 2, size - N];
    for (const at of spots) { if (at >= size && at) break; const n = fs.readSync(fd, buf, 0, Math.min(N, size - at), at); h.update(buf.subarray(0, n)); }
    return h.digest('base64url').slice(0, 27);
  } finally { fs.closeSync(fd); }
}
