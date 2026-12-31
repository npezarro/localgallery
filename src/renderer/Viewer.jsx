import React, { useEffect, useRef, useState } from 'react';
import { call, desk } from './api.js';
const DIRECT = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'webp', 'gif', 'avif', 'bmp']);

export default function Viewer({ view, index, setIndex, onClose, info, toggleInfo, onRate, onFlag, onTrash, version }) {
  const id = view.id[index], [it, setIt] = useState(null), [ready, setReady] = useState(false), [bad, setBad] = useState(false), [z, setZ] = useState({ k: 1, x: 0, y: 0 }), [play, setPlay] = useState(false), stage = useRef(null), img = useRef(null), drag = useRef(null);
  useEffect(() => { let on = true; setReady(false); setBad(false); setZ({ k: 1, x: 0, y: 0 }); call('item', id).then((r) => on && setIt(r)); return () => { on = false; }; }, [id]);
  useEffect(() => { let on = true; call('item', id).then((r) => on && setIt(r)); return () => { on = false; }; }, [version]);
  const cur = it?.id === id ? it : null, ext = cur?.name.split('.').pop().toLowerCase(), src = (i, e) => (DIRECT.has(e) ? `lg://file/${i}` : `lg://full/${i}`);
  // Have the neighbours ready, so moving on is instant.
  useEffect(() => { if (!ready) return; const keep = [index + 1, index - 1].filter((i) => i >= 0 && i < view.n && view.kind[i] !== 2).map(async (i) => { const n = await call('item', view.id[i]); if (!n) return; const im = new Image(); im.src = `${src(n.id, n.name.split('.').pop().toLowerCase())}?v=${n.mtime}`; await im.decode?.().catch(() => {}); return im; }); return () => { void keep; }; }, [ready, index]);
  const go = (d) => { const n = index + d; if (n >= 0 && n < view.n) setIndex(n); else setPlay(false); };
  useEffect(() => { if (!play || (!ready && !bad) || cur?.kind === 'video') return; const t = setTimeout(() => go(1), 4000); return () => clearTimeout(t); }, [play, ready, bad, index, cur]);
  const natural = () => (img.current?.naturalWidth ? img.current.naturalWidth / img.current.clientWidth / (window.devicePixelRatio || 1) : 2);
  const zoom = (k, cx, cy) => setZ((o) => { k = Math.min(Math.max(1, natural() * 4, 8), Math.max(1, k)); if (k === 1) return { k: 1, x: 0, y: 0 }; const r = stage.current.getBoundingClientRect(), px = (cx ?? r.left + r.width / 2) - r.left - r.width / 2, py = (cy ?? r.top + r.height / 2) - r.top - r.height / 2, f = k / o.k; return { k, x: px - (px - o.x) * f, y: py - (py - o.y) * f }; });
  useEffect(() => {
    const key = (e) => {
      if (/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return; const k = e.key;
      if (k === 'Escape' || k === 'Enter') onClose(); else if (k === 'ArrowRight' || k === 'PageDown') go(1); else if (k === 'ArrowLeft' || k === 'PageUp') go(-1); else if (k === '+' || k === '=') zoom(z.k * 1.4); else if (k === '-') zoom(z.k / 1.4); else if (k.toLowerCase() === 'z') zoom(z.k > 1 ? 1 : natural()); else if (k.toLowerCase() === 's') setPlay((p) => !p); else if (k === ' ' && cur?.kind !== 'video') go(1); else return; e.preventDefault(); e.stopPropagation();
    };
    window.addEventListener('keydown', key, true); return () => window.removeEventListener('keydown', key, true);
  });
  return (
    <div className="viewer">
      <header><button onClick={onClose} title="Back (Esc)">← Back</button><span className="vname">{cur?.name}<small>{index + 1} of {view.n.toLocaleString()}</small></span>
        <span className="rate">{[1, 2, 3, 4, 5].map((n) => <button key={n} className={cur && cur.rating >= n ? 'on' : ''} aria-label={`${n} stars`} onClick={() => onRate([id], cur?.rating === n ? 0 : n)}>★</button>)}</span>
        <button className={cur?.flag ? 'on' : ''} onClick={() => onFlag([id], !cur?.flag)} title="Flag (F)">⚑</button><button onClick={() => setPlay(!play)} title="Slideshow (S)">{play ? 'Stop' : 'Slideshow'}</button><button onClick={() => zoom(z.k > 1 ? 1 : natural())} title="Zoom (Z)">{z.k > 1 ? 'Fit' : 'Actual size'}</button><button className={info ? 'on' : ''} onClick={toggleInfo} title="Details (I)">Details</button><button onClick={() => onTrash([id])} title="Delete">Delete</button></header>
      <div className="stage" ref={stage} onWheel={(e) => zoom(z.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX, e.clientY)} onDoubleClick={(e) => { if (cur?.kind !== 'video') zoom(z.k > 1 ? 1 : natural(), e.clientX, e.clientY); }}
        onPointerDown={(e) => { if (z.k > 1 && e.target.tagName !== 'BUTTON') { drag.current = { x: e.clientX - z.x, y: e.clientY - z.y }; e.currentTarget.setPointerCapture(e.pointerId); } }} onPointerMove={(e) => { if (drag.current) setZ((o) => ({ ...o, x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })); }} onPointerUp={() => { drag.current = null; }}>
        {cur && (cur.kind === 'video' ? (bad ? null : <video key={id} src={`lg://file/${id}`} controls autoPlay onError={() => setBad(true)} onEnded={() => play && go(1)} />) : <>
          {!ready && !bad && <img className="under" src={`lg://thumb/${id}?v=${view.v[index]}`} alt="" />}
          {!bad && <img ref={img} key={id} className={ready ? 'full in' : 'full'} src={`${src(id, ext)}?v=${cur.mtime}`} alt={cur.caption || cur.name} draggable={false} onLoad={() => setReady(true)} onError={() => setBad(true)} style={{ transform: `translate(${z.x}px,${z.y}px) scale(${z.k})`, cursor: z.k > 1 ? 'grab' : 'default' }} />}</>)}
        {bad && <div className="cant"><p>This computer can't show {ext?.toUpperCase()} files here.</p><button className="solid" onClick={() => desk.openFile(id)}>Open in its own app</button></div>}
        {index > 0 && <button className="nav l" aria-label="Previous" onClick={() => go(-1)}>‹</button>}{index < view.n - 1 && <button className="nav r" aria-label="Next" onClick={() => go(1)}>›</button>}
      </div>
    </div>
  );
}
