// Folder and file naming. Pure functions, shared by the importer and the window's live preview.

export const FOLDER_PRESETS = [
  { id: 'date-name', label: '2026-12-31 Kyoto', tpl: '{yyyy}-{mm}-{dd} {name}' },
  { id: 'year/date-name', label: '2026 / 2026-12-31 Kyoto', tpl: '{yyyy}/{yyyy}-{mm}-{dd} {name}' },
  { id: 'year/month/date-name', label: '2026 / 12 / 2026-12-31 Kyoto', tpl: '{yyyy}/{mm}/{yyyy}-{mm}-{dd} {name}' },
  { id: 'year/name', label: '2026 / Kyoto', tpl: '{yyyy}/{name}' },
  { id: 'name', label: 'Kyoto', tpl: '{name}' },
];
export const FILE_PRESETS = [
  { id: 'folder', label: 'Folder name + number', tpl: '{folder} {seq}' },
  { id: 'name', label: 'Group name + number', tpl: '{name} {seq}' },
  { id: 'datetime', label: 'Date and time', tpl: '{yyyy}-{mm}-{dd} {HH}.{MM}.{SS}' },
  { id: 'name-orig', label: 'Folder name + original name', tpl: '{folder} {original}' },
  { id: 'original', label: 'Keep original names', tpl: '{original}' },
];

const p2 = (n) => String(n).padStart(2, '0');
export function dateParts(ms) {
  const d = new Date(ms); // floating time: read with the UTC getters
  return { yyyy: String(d.getUTCFullYear()).padStart(4, '0'), mm: p2(d.getUTCMonth() + 1), dd: p2(d.getUTCDate()), HH: p2(d.getUTCHours()), MM: p2(d.getUTCMinutes()), SS: p2(d.getUTCSeconds()) };
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** One path component that is legal on Windows, macOS and exFAT alike. */
export function safeName(s, max = 120) {
  let n = String(s ?? '').normalize('NFC')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, '')
    .replace(/[<>"|?*]/g, '').replace(/[:/\\]/g, '-')
    .replace(/\s+/g, ' ').trim();
  while (byteLength(n) > max) n = [...n].slice(0, -1).join('');
  n = n.replace(/[. ]+$/, '').replace(/^ +/, '');
  if (RESERVED.test(n)) n = `_${n}`;
  return n === '.' || n === '..' ? '' : n;
}
const enc = new TextEncoder();
const byteLength = (s) => enc.encode(s).length;

export function render(tpl, ctx) {
  return tpl.replace(/\{(\w+)\}/g, (all, k) => (k in ctx ? ctx[k] ?? '' : all));
}
/** Tidy what an empty field leaves behind: "2026-12-31 " or " 001" or "2026 -  - x". */
const tidy = (s) => s.replace(/\s{2,}/g, ' ').replace(/^[\s\-_]+(?=\S)|[\s\-_]+$/g, '').trim();

/** Relative folder path, as an array of safe components. */
export function folderPath(tpl, { ms, name }) {
  const ctx = { ...dateParts(ms), name: safeName(name) };
  const parts = tpl.split('/').map((p) => safeName(tidy(render(p, ctx)))).filter(Boolean);
  // A template like "{name}" with no name typed yet must still go somewhere sensible.
  if (!ctx.name && !/\{(yyyy|mm|dd)\}/.test(tpl.split('/').pop())) parts.push(`${ctx.yyyy}-${ctx.mm}-${ctx.dd}`);
  return parts.length ? parts : [`${ctx.yyyy}-${ctx.mm}-${ctx.dd}`];
}

/** File name without extension. `folder` is the last component of the destination folder. */
export function fileBase(tpl, { ms, name, folder, original, camera, seq, digits = 3 }) {
  const ctx = {
    ...dateParts(ms), name: safeName(name) || folder, folder, original, camera: safeName(camera || ''),
    seq: seq === undefined ? undefined : String(seq).padStart(digits, '0'),
  };
  return safeName(tidy(render(tpl, ctx)), 200) || original;
}

/** What {seq} counts up from in a folder that already has files in it. */
export function nextSeq(existingBases, tpl, ctx) {
  const re = seqPattern(tpl, ctx);
  if (!re) return 1;
  let max = 0;
  for (const b of existingBases) { const m = re.exec(b); if (m) max = Math.max(max, +m[1]); }
  return max + 1;
}
/** Matches names the template would give in this folder; group 1 is the number. */
export function seqPattern(tpl, ctx) {
  const token = '7777777';
  const s = fileBase(tpl, { ...ctx, seq: token });
  const i = s.indexOf(token);
  if (i < 0) return null;
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${esc(s.slice(0, i))}(\\d{1,7})${esc(s.slice(i + token.length))}(?: \\(\\d+\\))?$`, 'i');
}

// Folder names cameras, phones and computers make up. They say nothing about the pictures.
const GENERIC = [
  /^dcim$/i, /^\d{3}[a-z0-9_]{5}$/i, /^\d{3}_\w+$/i, /^\d{3}(canon|nikon|nd|msdcf|_?pana|olymp|apple|media|gopro|fuji|cano).*$/i,
  /^(camera( roll| uploads)?|photos?|pictures?|images?|videos?|movies|downloads?|desktop|documents|import(ed|s)?|new folder.*|untitled.*|backup|raws?|jpe?gs?|originals?|edited|edits|exports?|private|avchd|bdmv|stream|clip|m4root|xavc.*|misc|(sd|memory)? ?card|no name|removable disk|eos_digital|screenshots?|whatsapp( images| video)?|internal storage|phone|media|dump|inbox|temp|tmp|users?|home|volumes|sent|all)$/i,
  /^[a-z]:?$/i, /^\d+$/, /^\d{4}[-_. ]?\d{0,2}[-_. ]?\d{0,2}$/, /^\d{1,2}[-_. ]\d{1,2}[-_. ]\d{2,4}$/,
];
const LEAD_DATE = /^(?:19|20)\d\d[-_. ]?(?:0[1-9]|1[0-2])[-_. ]?(?:0[1-9]|[12]\d|3[01])?(?:[\s_.-]+|$)/;

/** A human name hiding in a source path, nearest folder first: ".../Kyoto trip/100CANON/x.jpg" -> "Kyoto trip". */
export function nameFromPath(relDir) {
  for (const raw of String(relDir).split(/[\\/]/).filter(Boolean).reverse()) {
    if (GENERIC.some((g) => g.test(raw.trim()))) continue;
    const s = raw.replace(LEAD_DATE, '').replace(/[_]+/g, ' ').trim();
    if (s && !GENERIC.some((g) => g.test(s))) return safeName(s);
  }
  return '';
}

/** "IMG_9" before "IMG_10". */
const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const natural = (a, b) => coll.compare(a, b);
