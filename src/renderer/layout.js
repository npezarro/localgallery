// Lays out the whole library in one pass: rows of photos at their own shapes, filled to the edge,
// under a heading per day, month or folder. 200,000 photos take a few milliseconds.
export const HEAD = 58, GAP = 4;
export function layout(v, width, target, by = 'day') {
  const top = [], height = [], from = [], to = [], head = []; let y = 0;
  const key = by === 'folder' ? (i) => v.folder[i] : by === 'month' ? (i) => Math.floor(v.day[i] / 100) : (i) => v.day[i];
  const put = (h, a, b, isHead) => { top.push(y); height.push(h); from.push(a); to.push(b); head.push(isHead); y += h + (isHead ? 0 : GAP); };
  for (let i = 0; i < v.n;) {
    const k = key(i); let e = i + 1; while (e < v.n && key(e) === k) e++;
    put(HEAD, i, e, true);
    let a = i, sum = 0;
    for (let j = i; j < e; j++) {
      sum += v.ar[j]; const h = (width - (j - a) * GAP) / sum;
      if (h <= target) { put(Math.max(40, h), a, j + 1, false); a = j + 1; sum = 0; }
    }
    if (a < e) put(target, a, e, false);
    y += 14; i = e;
  }
  return { top, height, from, to, head, total: y, n: top.length };
}
/** First block whose bottom edge is below y. */
export function firstAt(l, y) { let a = 0, b = l.n; while (a < b) { const m = (a + b) >> 1; l.top[m] + l.height[m] < y ? (a = m + 1) : (b = m); } return a; }
export function blockOf(l, index) { let a = 0, b = l.n - 1; while (a < b) { const m = (a + b + 1) >> 1; l.from[m] <= index ? (a = m) : (b = m - 1); } return a; }
/** The photo above or below, nearest by horizontal position. */
export function vertical(l, v, index, dir) {
  const mid = (b, i) => { let x = 0; for (let j = l.from[b]; j < i; j++) x += v.ar[j] * l.height[b] + GAP; return x + (v.ar[i] * l.height[b]) / 2; };
  let b = blockOf(l, index); const x = mid(b, index); do b += dir; while (b >= 0 && b < l.n && l.head[b]); if (b < 0 || b >= l.n) return index;
  let best = l.from[b], d = Infinity; for (let i = l.from[b]; i < l.to[b]; i++) { const m = Math.abs(mid(b, i) - x); if (m < d) { d = m; best = i; } } return best;
}
