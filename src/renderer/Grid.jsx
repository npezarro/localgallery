import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from 'react';
import { layout, firstAt, blockOf, vertical, GAP, HEAD } from './layout.js';
import { call } from './api.js'; import { day, weekday, month, plural, clock } from './fmt.js';

const briefs = new Map(); export const forgetBriefs = (ids) => (ids ? ids.forEach((i) => briefs.delete(i)) : briefs.clear());
const Star = ({ n }) => <span className="stars" aria-label={`${n} stars`}>{'★'.repeat(n)}</span>;

const Tile = memo(function Tile({ id, v, x, y, w, h, sel, cur, show, rating, flag, kind, brief, index }) {
  const [bad, setBad] = useState(false);
  return (
    <div className={`tile${sel ? ' sel' : ''}${cur ? ' cur' : ''}`} data-i={index} style={{ transform: `translate(${x}px,${y}px)`, width: w, height: h }} title={brief?.name}>
      {show && !bad ? <img src={`lg://thumb/${id}?v=${v}`} alt={brief?.caption || brief?.name || ''} decoding="async" draggable={false} onError={() => setBad(true)} /> : bad ? <div className="nothumb">{(brief?.name || '').split('.').pop()?.toUpperCase() || '…'}<small>{brief?.name}</small></div> : null}
      <button className="pick" data-pick="1" tabIndex={-1} aria-label={sel ? 'Deselect' : 'Select'} />
      {(rating > 0 || flag > 0) && <div className="marks">{flag ? <span className="flagged" aria-label="Flagged">⚑</span> : null}{rating ? <Star n={rating} /> : null}</div>}
      {(kind === 2 || brief?.mates) && <div className="badge">{kind === 2 ? `▶ ${brief?.dur ? clock(brief.dur) : ''}` : brief.mates.map((m) => (/mov|mp4/.test(m) ? 'LIVE' : '+RAW')).join(' ')}</div>}
    </div>
  );
});

export default function Grid({ view, by, target, sel, setSel, cursor, setCursor, onOpen, folders, jump, active }) {
  const box = useRef(null), [width, setWidth] = useState(0), [h, setH] = useState(0), [y, setY] = useState(0), [fast, setFast] = useState(false), [, bump] = useState(0), anchor = useRef(null), last = useRef({ y: 0, t: 0 });
  useLayoutEffect(() => { const el = box.current, ro = new ResizeObserver(() => { setWidth(el.clientWidth - 74); setH(el.clientHeight); }); ro.observe(el); return () => ro.disconnect(); }, []);
  const l = useMemo(() => (width > 100 ? layout(view, width, target, by) : null), [view, width, target, by]);

  // Keep the same photo under the eye when the size, the window or the library changes.
  const keep = useRef({ id: 0, off: 0 }), prev = useRef(null);
  useLayoutEffect(() => {
    if (!l || prev.current === l) return; const el = box.current; prev.current = l; const at = keep.current.id ? view.id.indexOf(keep.current.id) : -1;
    if (at >= 0 && el.scrollTop > 60) el.scrollTop = l.top[blockOf(l, at)] - keep.current.off; setY(el.scrollTop);
  }, [l]);
  useEffect(() => { if (jump) { keep.current = { id: 0, off: 0 }; box.current.scrollTop = 0; setY(0); } }, [jump]);

  const timer = useRef(0);
  const onScroll = () => {
    const el = box.current, t = performance.now(), dy = Math.abs(el.scrollTop - last.current.y), dt = Math.max(8, t - last.current.t); last.current = { y: el.scrollTop, t };
    if (dy / dt > 12 || dy > h * 1.5) setFast(true); clearTimeout(timer.current); timer.current = setTimeout(() => setFast(false), 90); setY(el.scrollTop);
    if (l?.n) { let b = firstAt(l, el.scrollTop + 1); if (l.head[b]) b = Math.min(b + 1, l.n - 1); keep.current = { id: view.id[l.from[b]], off: l.top[b] - el.scrollTop }; }
  };
  const tiles = [], heads = [], need = [];
  if (l) {
    for (let b = firstAt(l, y - 500); b < l.n && l.top[b] < y + h + 700; b++) {
      if (l.head[b]) { heads.push(b); continue; } let x = 0;
      for (let i = l.from[b]; i < l.to[b]; i++) { const id = view.id[i], w = Math.min(view.ar[i] * l.height[b], width); if (!briefs.has(id)) need.push(id); tiles.push(<Tile key={id} index={i} id={id} v={view.v[i]} x={x} y={l.top[b]} w={w} h={l.height[b]} sel={sel.has(id)} cur={cursor === i && active} show={!fast} rating={view.rating[i]} flag={view.flag[i]} kind={view.kind[i]} brief={briefs.get(id)} />); x += w + GAP; }
    }
  }
  useEffect(() => { if (fast || !need.length) return; let on = true; call('brief', need).then((r) => { if (briefs.size > 20000) briefs.clear(); for (const i of need) briefs.set(i, { id: i }); for (const b of r) briefs.set(b.id, b); if (on) bump((n) => n + 1); }).catch(() => {}); return () => { on = false; }; });

  const show = (i) => { const b = blockOf(l, i), el = box.current; if (l.top[b] < el.scrollTop + 10) el.scrollTop = l.top[b] - (l.head[b - 1] ? HEAD : 0) - 10; else if (l.top[b] + l.height[b] > el.scrollTop + h) el.scrollTop = l.top[b] + l.height[b] - h + 16; };
  const range = (a, b) => { const s = new Set(); for (let i = Math.min(a, b); i <= Math.max(a, b); i++) s.add(view.id[i]); return s; };
  const choose = (i, e, toggle) => {
    const id = view.id[i]; setCursor(i);
    if (e.shiftKey && anchor.current !== null) { setSel(new Set([...(e.ctrlKey || e.metaKey ? sel : []), ...range(anchor.current, i)])); return; }
    anchor.current = i; if (toggle || e.ctrlKey || e.metaKey) { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s); } else setSel(new Set([id]));
  };
  useEffect(() => {
    if (!active || !l) return;
    const key = (e) => {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !view.n) return; const c = cursor ?? -1; let to = null;
      if (e.key === 'ArrowRight') to = Math.min(view.n - 1, c + 1); else if (e.key === 'ArrowLeft') to = Math.max(0, c - 1); else if (e.key === 'ArrowDown') to = c < 0 ? 0 : vertical(l, view, c, 1); else if (e.key === 'ArrowUp') to = c < 0 ? 0 : vertical(l, view, c, -1);
      else if (e.key === 'Home') to = 0; else if (e.key === 'End') to = view.n - 1; else if ((e.key === 'Enter' || e.key === ' ') && c >= 0 && e.target.tagName !== 'BUTTON') { e.preventDefault(); onOpen(c); return; }
      else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setSel(new Set(view.id)); return; } else if (e.key === 'Escape') { setSel(new Set()); return; }
      if (to !== null) { e.preventDefault(); choose(to, { shiftKey: e.shiftKey }); show(to); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });
  const hit = (e) => { const t = e.target.closest('[data-i]'); return t ? +t.dataset.i : -1; };
  const headSel = (b) => { const s = new Set(sel); let all = true; for (let i = l.from[b]; i < l.to[b]; i++) if (!s.has(view.id[i])) { all = false; break; } for (let i = l.from[b]; i < l.to[b]; i++) all ? s.delete(view.id[i]) : s.add(view.id[i]); setSel(s); };
  const title = (b) => {
    const i = l.from[b], d = day(view.day[i]), n = plural(l.to[b] - i, 'photo');
    if (by === 'folder') return <><b className="big">{folders.get(view.folder[i])?.name || 'Folder'}</b><span className="sub">{n}</span></>;
    if (by === 'month') return <><b className="big">{month(d)}</b><span className="sub">{n}</span></>;
    let same = true; for (let j = i; j < l.to[b]; j++) if (view.folder[j] !== view.folder[i]) { same = false; break; }
    const f = same && folders.get(view.folder[i])?.name.replace(/^\d{4}-\d\d-\d\d\s*/, '');
    return <><b className="num">{d.getUTCDate()}</b><span className="when"><b>{weekday(d)}{f ? <em>{f}</em> : null}</b><span>{month(d)} · {n}</span></span></>;
  };
  return (
    <div className="gridwrap">
      <div className="grid" ref={box} onScroll={onScroll} tabIndex={-1} onClick={(e) => { const i = hit(e); if (i >= 0) choose(i, e, !!e.target.dataset.pick); else if (!e.target.closest('button')) setSel(new Set()); }} onDoubleClick={(e) => { const i = hit(e); if (i >= 0 && !e.target.dataset.pick) onOpen(i); }}>
        <div className="sheet" style={{ height: l?.total || 0 }}>
          {heads.map((b) => <div className="dayhead" key={`h${view.id[l.from[b]]}`} style={{ transform: `translateY(${l.top[b]}px)` }}>{title(b)}<button className="link" onClick={() => headSel(b)}>Select all</button></div>)}
          {tiles}
        </div>
      </div>
      {l && l.total > h * 2 && <Timeline l={l} view={view} y={y} h={h} by={by} go={(v) => { box.current.scrollTop = v; }} />}
    </div>
  );
}

function Timeline({ l, view, y, h, by, go }) {
  const ref = useRef(null), [over, setOver] = useState(null), max = Math.max(1, l.total - h), H = h - 28;
  const marks = useMemo(() => { const out = []; let year = 0, lastY = -99; for (let b = 0; b < l.n; b++) if (l.head[b]) { const yy = Math.floor(view.day[l.from[b]] / 10000), at = (l.top[b] / l.total) * H; if (yy !== year) { year = yy; if (at - lastY > 20) { out.push({ at, yy }); lastY = at; } } } return out; }, [l, H]);
  const at = (e) => Math.min(1, Math.max(0, (e.clientY - ref.current.getBoundingClientRect().top) / H)), label = (f) => { const b = Math.min(l.n - 1, firstAt(l, f * max + 1)); return month(day(view.day[l.from[b]])); };
  const move = (e) => { const f = at(e); setOver({ f, t: label(f) }); if (e.buttons & 1) go(f * max); };
  if (by === 'folder') return null;
  return <div className="timeline" ref={ref} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); go(at(e) * max); }} onPointerMove={move} onPointerLeave={() => setOver(null)}>
    {marks.map((m) => <span key={m.at} style={{ top: m.at }}>{m.yy}</span>)}<i style={{ top: (y / max) * H }} />{over && <b style={{ top: over.f * H }}>{over.t}</b>}
  </div>;
}
