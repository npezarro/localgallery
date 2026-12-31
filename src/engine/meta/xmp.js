// Just enough XMP to keep the ratings, tags and captions other programs already wrote.
const unesc = (s) => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos));/gi, (_, d, h, n) =>
  d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n.toLowerCase()]);

const prop = (x, name) => {
  const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`).exec(x) || new RegExp(`<${name}[^>]*>([^<]*)</${name}>`).exec(x);
  return m ? unesc(m[1]).trim() : undefined;
};
const list = (x, name) => {
  const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(x);
  if (!m) return [];
  return [...m[1].matchAll(/<rdf:li[^>]*>([^<]*)<\/rdf:li>/g)].map((r) => unesc(r[1]).trim()).filter(Boolean);
};

export function applyXmp(x, m) {
  if (!x || x.length > 4e6) return m;
  const rating = Number(prop(x, 'xmp:Rating') ?? prop(x, 'xap:Rating'));
  if (rating >= 1 && rating <= 5) m.rating = Math.round(rating);
  const tags = [...list(x, 'dc:subject'), ...list(x, 'MicrosoftPhoto:LastKeywordXMP').map((t) => t.split('/').pop())];
  if (tags.length) m.tags = [...(m.tags || []), ...tags];
  const cap = list(x, 'dc:description')[0];
  if (cap) m.caption = cap;
  if (m.taken === undefined) {
    const d = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d))?/.exec(prop(x, 'exif:DateTimeOriginal') || prop(x, 'photoshop:DateCreated') || '');
    if (d) { m.taken = Date.UTC(+d[1], d[2] - 1, +d[3], +d[4], +d[5], +(d[6] || 0)); m.takenSrc = 'xmp'; }
  }
  return m;
}
