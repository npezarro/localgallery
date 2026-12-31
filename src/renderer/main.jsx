import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { call, on, desk } from './api.js';
import Grid, { forgetBriefs } from './Grid.jsx'; import Viewer from './Viewer.jsx'; import Import, { ImportBar } from './Import.jsx';
import { num, plural, size, long, shutter, short } from './fmt.js'; import { FILE_PRESETS } from '../engine/naming.js';

const ALL = { title: 'All photos', q: {} };
function App() {
  const [st, setSt] = useState(null), [info, setInfo] = useState(null), [place, setPlace] = useState(ALL), [view, setView] = useState(null), [jump, setJump] = useState(0), [search, setSearch] = useState(''), [q, setQ] = useState('');
  const [ui, setUi] = useState({ target: 190, by: 'day', sort: 'desc', info: false }), [sel, setSel] = useState(new Set()), [cursor, setCursor] = useState(null), [open, setOpen] = useState(null), [ver, setVer] = useState(0);
  const [sources, setSources] = useState(null), [imp, setImp] = useState(null), [cards, setCards] = useState([]), [sync, setSync] = useState(null), [dlg, setDlg] = useState(null), [toast, setToast] = useState(null);
  const say = (text, action) => { setToast({ text, action }); clearTimeout(say.t); say.t = setTimeout(() => setToast(null), action ? 12000 : 5000); }, oops = (e) => say(e.message);

  const load = useCallback(async () => { const s = await call('state'); setSt(s); if (s.settings.ui) setUi((u) => ({ ...u, ...s.settings.ui })); const p = s.imports.find((i) => i.state === 'paused' && i.done < i.files); if (p) setImp((o) => o || p); }, []);
  useEffect(() => { load().catch(oops); desk.info().then(setInfo); desk.cards().then(setCards); desk.on('cards', setCards); }, []);
  const facts = useCallback(() => call('facets').then((f) => setSt((s) => s && { ...s, ...f })).catch(() => {}), []);
  const query = useMemo(() => ({ ...place.q, search: q, sort: ui.by === 'folder' ? 'folder' : ui.sort }), [place, q, ui.sort, ui.by]);
  const seq = useRef(0), refresh = useCallback(async () => { const n = ++seq.current, v = await call('view', query); if (n === seq.current) { setView(v); if (!v.n) setOpen(null); } }, [query]);
  useEffect(() => { refresh().catch(oops); setSel(new Set()); setCursor(null); setJump((j) => j + 1); }, [refresh]);
  useEffect(() => { const t = setTimeout(() => setQ(search), 180); return () => clearTimeout(t); }, [search]);
  // While thousands of photos stream in, redraw at most about once a second.
  const later = useRef(0), dirty = useCallback(() => { if (later.current) return; later.current = setTimeout(() => { later.current = 0; refresh().catch(() => {}); facts(); }, 1000); }, [refresh, facts]);
  useEffect(() => { const off = [on('library', (d) => { if (d.offline) say(`${d.offline} isn't connected. Its photos stay listed until it is back.`); if (d.reload) forgetBriefs(); dirty(); }), on('sync', (d) => setSync(d.done ? null : d)), on('import', (d) => { setImp(d); setSt((s) => s && { ...s, importing: d.state === 'running' }); if (d.state !== 'running') dirty(); })]; return () => off.forEach((f) => f()); }, [dirty]);
  const setU = (c) => setUi((u) => { const n = { ...u, ...c }; call('set', 'ui', n).catch(() => {}); return n; });

  const pick = async () => { const p = await desk.pickPhotos(); if (p) setSources(p); }, addFolder = async () => { const d = await desk.pickFolder('Add a folder to the library', info?.pictures); if (d) { await call('addRoot', d); await facts(); } };
  useEffect(() => { if (!info) return; desk.on('open-paths', (p) => setSources(p)); desk.on('menu', (m) => ({ import: pick, 'add-folder': addFolder, sync: () => call('sync'), history: () => setDlg({ kind: 'history' }), keys: () => setDlg({ kind: 'keys' }) })[m]?.()); desk.ready(); }, [info]);

  const change = async (ids, ch) => { const at = new Set(ids); setView((v) => { const n = { ...v }; for (const k of ['rating', 'flag']) if (ch[k] !== undefined) { n[k] = v[k].slice(); for (let i = 0; i < v.n; i++) if (at.has(v.id[i])) n[k][i] = +ch[k]; } return n; }); const facets = await call('update', ids, ch); forgetBriefs(ids); setSt((s) => ({ ...s, facets })); setVer((x) => x + 1); };
  const trash = async (ids) => {
    if (!ids.length || (ids.length > 1 && !(await ask({ title: `Delete ${plural(ids.length, 'photo')}?`, body: 'They go to the Recycle Bin or Trash, together with their RAW files and clips.', ok: 'Delete' })))) return;
    const r = await desk.trash(ids); setSel(new Set()); say(r.failed.length ? `${plural(r.gone, 'photo')} deleted. ${plural(r.failed.length, 'file')} couldn't be moved to the trash and stayed.` : `${plural(r.gone, 'photo')} moved to the trash.`); await refresh(); facts();
  };
  const ask = (o) => new Promise((ok) => setDlg({ kind: 'ask', ...o, done: (v) => { setDlg(null); ok(v); } })), ids = [...sel], folders = useMemo(() => new Map((st?.tree || []).map((f) => [f.id, f])), [st?.tree]);
  useEffect(() => {
    const key = (e) => { if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || dlg || sources || e.ctrlKey || e.metaKey || e.altKey) return; const t = open !== null ? [view.id[open]] : ids; if (e.key.toLowerCase() === 'i') setU({ info: !ui.info }); else if (!t.length) return; else if (/^[0-5]$/.test(e.key)) change(t, { rating: +e.key }); else if (e.key.toLowerCase() === 'f') change(t, { flag: !t.every((i) => view.flag[view.id.indexOf(i)]) }); else if (e.key === 'Delete' || (e.key === 'Backspace' && info?.platform === 'darwin')) trash(t); };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  });
  const drop = (e) => { e.preventDefault(); const p = [...e.dataTransfer.files].map((f) => desk.pathOf(f)).filter(Boolean); if (p.length) setSources(p); };
  if (!st || !info || !view) return <div className="page mid"><p className="dim">Opening your library…</p></div>;
  const goto = (title, q) => { setPlace({ title, q }); setSearch(''); setQ(''); setOpen(null); setSources(null); }, empty = !st.facets.total && !st.roots.length, start = (id) => { setSources(null); setSt((s) => ({ ...s, importing: true })); goto('This import', { importId: id }); };
  const showImport = (id) => goto('This import', { importId: id });
  return (
    <div className="app" onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      <Side st={st} place={place} goto={goto} addFolder={addFolder} cards={cards} openCard={(c) => setSources([c.path])} sync={sync} onRemove={async (r) => { if (await ask({ title: `Stop showing ${r.path}?`, body: 'The photos stay on your disk. Ratings and tags you gave them here are forgotten.', ok: 'Stop showing' })) { await call('removeRoot', r.id); goto(ALL.title, {}); facts(); } }} />
      <main>
        {sources ? <Import key={sources.join('|')} sources={sources} state={st} info={info} onClose={() => { call('closeSession'); setSources(null); }} onStarted={start} /> : <>
          <div className="toolbar"><h1>{place.title}<small>{num(view.n)}</small></h1><input type="search" placeholder="Search names, folders, tags, dates" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="seg" role="group" aria-label="Group by">{[['day', 'Days'], ['month', 'Months'], ['folder', 'Folders']].map(([k, t]) => <button key={k} className={ui.by === k ? 'on' : ''} onClick={() => setU({ by: k })}>{t}</button>)}</div>
            {ui.by !== 'folder' && <button className="order" onClick={() => setU({ sort: ui.sort === 'desc' ? 'asc' : 'desc' })}>{ui.sort === 'desc' ? 'Newest first' : 'Oldest first'}</button>}<input type="range" aria-label="Photo size" min="90" max="340" value={ui.target} onChange={(e) => setU({ target: +e.target.value })} /><button className={ui.info ? 'on' : ''} onClick={() => setU({ info: !ui.info })}>Details</button><button className="solid" onClick={pick}>Import photos</button></div>
          {empty ? <Welcome pick={pick} addFolder={addFolder} cards={cards} openCard={(c) => setSources([c.path])} /> : view.n ? <Grid view={view} by={ui.by} target={ui.target} sel={sel} setSel={setSel} cursor={cursor} setCursor={setCursor} onOpen={setOpen} folders={folders} jump={jump} active={open === null && !dlg} /> : <div className="page mid"><p className="lead">{q ? `Nothing matches “${q}”.` : sync || st.importing ? 'Photos will appear here as they arrive.' : 'Nothing here yet.'}</p></div>}
          {sel.size > 0 && open === null && <Picked ids={ids} view={view} change={change} trash={trash} clear={() => setSel(new Set())} rename={() => setDlg({ kind: 'rename', ids })} copy={async () => { const r = await desk.exportTo(ids); if (r) say(`${plural(r.done, 'file')} copied.${r.failed.length ? ` ${plural(r.failed.length, 'file')} failed.` : ''}`); }} />}
        </>}
        <ImportBar p={imp} onShow={showImport} onDismiss={() => setImp(null)} onErrors={(id) => setDlg({ kind: 'errors', id })} />
      </main>
      {open !== null && view.n > 0 && !sources && <Viewer view={view} index={Math.min(open, view.n - 1)} setIndex={(i) => { setOpen(i); setCursor(i); }} onClose={() => setOpen(null)} info={ui.info} toggleInfo={() => setU({ info: !ui.info })} onRate={(i, n) => change(i, { rating: n })} onFlag={(i, f) => change(i, { flag: f })} onTrash={trash} version={ver} />}
      {ui.info && !sources && <Info ids={open !== null ? [view.id[Math.min(open, view.n - 1)]] : ids} change={change} version={ver} goto={goto} tags={st.facets.tags} over={open !== null} />}
      {dlg && <Dialogs d={dlg} close={() => setDlg(null)} say={say} refresh={refresh} />}
      {toast && <div className="toast" role="status">{toast.text}{toast.action && <button onClick={() => { toast.action.run(); setToast(null); }}>{toast.action.label}</button>}</div>}
    </div>
  );
}

function Side({ st, place, goto, addFolder, cards, openCard, sync, onRemove }) {
  const f = st.facets, [shut, setShut] = useState(new Set()), is = (q) => JSON.stringify(place.q) === JSON.stringify(q), kids = useMemo(() => { const m = new Map(), n = new Map(st.tree.map((x) => [x.id, x.n])); for (const x of st.tree) (m.get(x.parent) || m.set(x.parent, []).get(x.parent)).push(x); const sum = (x) => { let t = x.n; for (const k of m.get(x.id) || []) t += sum(k); n.set(x.id, t); return t; }; for (const x of m.get(null) || []) sum(x); return { m, n }; }, [st.tree]);
  const Row = ({ t, q, n, d = 0, ...p }) => <button className={`row${is(q) ? ' on' : ''}`} style={{ paddingLeft: 14 + d * 14 }} onClick={() => goto(t, q)} {...p}><span>{t}</span>{n !== undefined && <small>{num(n)}</small>}</button>;
  const branch = (x, d) => { const k = (kids.m.get(x.id) || []).filter((c) => kids.n.get(c.id)), root = x.parent === null && st.roots.find((r) => r.path === x.path), closed = shut.has(x.id); return <React.Fragment key={x.id}><div className="frow">{k.length ? <button className="tw" style={{ left: d * 14 }} aria-label={closed ? 'Open' : 'Close'} onClick={() => { const s = new Set(shut); closed ? s.delete(x.id) : s.add(x.id); setShut(s); }}>{closed ? '▸' : '▾'}</button> : null}<Row t={x.name} q={{ folder: x.id }} n={kids.n.get(x.id)} d={d} title={x.path + (root && !root.online ? ' (not connected)' : '')} />{root && <button className="rm" title="Stop showing this folder" onClick={() => onRemove(root)}>×</button>}</div>{!closed && k.map((c) => branch(c, d + 1))}</React.Fragment>; };
  return <nav className="side">
    {cards.map((c) => <button className="card" key={c.path} onClick={() => openCard(c)}><b>{c.name}</b>Import from this card</button>)}
    <Row t="All photos" q={{}} n={f.total} /><Row t="Flagged" q={{ flagged: true }} n={f.flagged} /><Row t="Videos" q={{ kind: 'video' }} n={f.videos} /><Row t="RAW" q={{ kind: 'raw' }} n={f.raw} />
    {f.rated.length > 0 && <><h3>Ratings</h3>{[5, 4, 3, 2, 1].map((r) => { const n = f.rated.filter((x) => x.rating >= r).reduce((s, x) => s + x.n, 0); return n ? <Row key={r} t={`${'★'.repeat(r)}${r < 5 ? ' and up' : ''}`} q={{ minRating: r }} n={n} /> : null; })}</>}
    <h3>Folders<button onClick={addFolder} title="Add a folder to the library">Add</button></h3>{(kids.m.get(null) || []).map((x) => branch(x, 0))}{sync && <p className="dim pad">Checking {sync.root?.split(/[\\/]/).pop()}: {num(sync.read || sync.found)}{sync.total ? ` of ${num(sync.total)}` : ''}</p>}
    {f.tags.length > 0 && <><h3>Tags</h3>{f.tags.map((t) => <Row key={t.id} t={t.name} q={{ tag: t.id }} n={t.n} />)}</>}
    {f.missing > 0 && <Row t="Missing files" q={{ missing: true }} n={f.missing} />}
  </nav>;
}
const Welcome = ({ pick, addFolder, cards, openCard }) => <div className="page mid welcome"><h1>Bring in your photos</h1><p className="lead">Plug in a card or choose a folder. Photos are sorted by day; you name each day, and its folder and files take that name.</p><div className="two">{cards[0] ? <button className="solid" onClick={() => openCard(cards[0])}>Import from {cards[0].name}</button> : <button className="solid" onClick={pick}>Import photos</button>}<button onClick={addFolder}>Show a folder I already have</button></div><p className="dim">You can also drop a folder on this window. Nothing leaves this computer.</p></div>;

function Picked({ ids, view, change, trash, clear, rename, copy }) {
  const [tag, setTag] = useState(''), first = view.id.indexOf(ids[0]), r = ids.length === 1 && first >= 0 ? view.rating[first] : 0;
  return <div className="picked"><b>{plural(ids.length, 'photo')}</b><span className="rate">{[1, 2, 3, 4, 5].map((n) => <button key={n} className={r >= n ? 'on' : ''} aria-label={`${n} stars`} onClick={() => change(ids, { rating: r === n ? 0 : n })}>★</button>)}</span><button onClick={() => change(ids, { flag: !ids.every((i) => view.flag[view.id.indexOf(i)]) })}>⚑ Flag</button><form onSubmit={(e) => { e.preventDefault(); if (tag.trim()) change(ids, { addTags: tag.split(',') }); setTag(''); }}><input placeholder="Add a tag" value={tag} onChange={(e) => setTag(e.target.value)} /></form><button onClick={rename}>Rename…</button><button onClick={copy}>Copy to…</button>{ids.length === 1 && <button onClick={() => desk.reveal(ids[0])}>Show file</button>}<button onClick={() => trash(ids)}>Delete</button><button className="end" onClick={clear}>Clear</button></div>;
}
function Info({ ids, change, version, tags, over }) {
  const [it, setIt] = useState(null), [tag, setTag] = useState(''), [cap, setCap] = useState(''), id = ids.length === 1 ? ids[0] : null;
  useEffect(() => { let on = true; if (id) call('item', id).then((r) => { if (on) { setIt(r); setCap(r?.caption || ''); } }); else setIt(null); return () => { on = false; }; }, [id, version]);
  if (!it) return <aside className={over ? 'info over' : 'info'}><p className="dim">{ids.length ? `${plural(ids.length, 'photo')} selected` : 'Select a photo to see its details.'}</p></aside>;
  const L = ({ t, children }) => (children ? <div className="fact"><dt>{t}</dt><dd>{children}</dd></div> : null);
  return <aside className={over ? 'info over' : 'info'}><h2>{it.name}</h2><textarea placeholder="Caption" value={cap} onChange={(e) => setCap(e.target.value)} onBlur={() => cap !== (it.caption || '') && change([it.id], { caption: cap })} rows={2} />
    <div className="tags">{it.tags.map((t) => <span key={t.id}>{t.name}<button aria-label={`Remove ${t.name}`} onClick={() => change([it.id], { removeTags: [t.name] })}>×</button></span>)}<form onSubmit={(e) => { e.preventDefault(); if (tag.trim()) change([it.id], { addTags: tag.split(',') }); setTag(''); }}><input list="alltags" placeholder="Add a tag" value={tag} onChange={(e) => setTag(e.target.value)} /><datalist id="alltags">{tags.map((t) => <option key={t.id} value={t.name} />)}</datalist></form></div>
    <dl><L t="Taken">{long(it.taken)}{it.taken_src === 'file' ? ' (from the file date)' : it.taken_src === 'name' ? ' (from the file name)' : ''}</L><L t="Camera">{it.camera}</L><L t="Lens">{it.lens}</L><L t="Exposure">{[shutter(it.exposure), it.fnum && `f/${+it.fnum.toFixed(1)}`, it.iso && `ISO ${it.iso}`, it.focal && `${Math.round(it.focal)} mm`].filter(Boolean).join(', ')}</L><L t="Size">{it.w ? `${it.w} × ${it.h}, ${size(it.size)}` : size(it.size)}</L><L t="With it">{it.with.map((w) => w.name).join(', ')}</L><L t="Place">{it.lat != null ? `${it.lat.toFixed(5)}, ${it.lon.toFixed(5)}` : null}</L><L t="Folder">{it.dir}</L></dl><button onClick={() => desk.reveal(it.id)}>Show file in its folder</button></aside>;
}

function Dialogs({ d, close, say, refresh }) {
  const [tpl, setTpl] = useState(FILE_PRESETS[0].tpl), [plan, setPlan] = useState(null), [rows, setRows] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (d.kind === 'rename') { let on = true; call('planRename', d.ids, tpl).then((p) => on && setPlan(p)); return () => { on = false; }; } if (d.kind === 'history') call('imports').then(setRows); if (d.kind === 'errors') call('importErrors', d.id).then(setRows); }, [d, tpl]);
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') (d.done ? d.done(false) : close()); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [d]);
  const wrap = (title, body, foot) => <div className="modal"><div className="dialog" role="dialog" aria-label={title}><header><h2>{title}</h2></header><div className="body">{body}</div><footer>{foot}</footer></div></div>;
  if (d.kind === 'ask') return wrap(d.title, <p>{d.body}</p>, <><button onClick={() => d.done(false)}>Cancel</button><button className="solid" autoFocus onClick={() => d.done(true)}>{d.ok}</button></>);
  if (d.kind === 'rename') return wrap(`Rename ${plural(d.ids.length, 'photo')}`, <><label className="field">New names<select value={FILE_PRESETS.some((p) => p.tpl === tpl) ? tpl : 'custom'} onChange={(e) => setTpl(e.target.value === 'custom' ? '{name} {yyyy}{mm}{dd} {seq}' : e.target.value)}>{FILE_PRESETS.filter((p) => p.id !== 'original').map((p) => <option key={p.id} value={p.tpl}>{p.label}</option>)}<option value="custom">Custom…</option></select></label>{!FILE_PRESETS.some((p) => p.tpl === tpl) && <input className="wide" value={tpl} onChange={(e) => setTpl(e.target.value)} />}<table className="names"><tbody>{plan?.sample.map((m, i) => <tr key={i}><td>{m.from}</td><td>→</td><td><b>{m.to}</b></td></tr>)}</tbody></table>{plan && !plan.count && <p className="dim">These already have the right names.</p>}{plan?.count > 200 && <p className="dim">and {num(plan.count - 200)} more</p>}</>,
    <><button onClick={close}>Cancel</button><button className="solid" disabled={!plan?.count || busy} onClick={async () => { setBusy(true); try { const r = await call('rename', d.ids, tpl); close(); say(`${plural(r.done, 'file')} renamed.${r.failed.length ? ` ${plural(r.failed.length, 'file')} kept their names.` : ''}`, { label: 'Undo', run: async () => { await call('undoRename', r.batch); refresh(); } }); refresh(); } catch (e) { say(e.message); close(); } }}>Rename {plan ? plural(plan.count, 'file') : ''}</button></>);
  if (d.kind === 'history') return wrap('Past imports', !rows ? null : !rows.length ? <p className="dim">You haven't imported anything yet.</p> : <table className="names hist"><tbody>{rows.map((r) => <tr key={r.id}><td>{short(r.started - new Date(r.started).getTimezoneOffset() * 6e4)}</td><td>{num(r.done)} of {num(r.files)} files, {size(r.doneBytes)}<small>{r.source.join(', ')} → {r.dest}</small></td><td>{{ done: 'Finished', paused: 'Paused', cancelled: 'Stopped', running: 'Running' }[r.state]}{r.failed ? `, ${num(r.failed)} failed` : ''}</td><td>{r.state === 'paused' ? <button onClick={() => { call('resumeImport', r.id); close(); }}>Resume</button> : r.failed && r.state === 'done' ? <button onClick={() => { call('retryImport', r.id); close(); }}>Try again</button> : null}</td></tr>)}</tbody></table>, <button onClick={close}>Close</button>);
  if (d.kind === 'errors') return wrap("Files that couldn't be copied", <table className="names"><tbody>{rows?.map((r, i) => <tr key={i}><td>{r.src}<small>{r.error}</small></td></tr>)}</tbody></table>, <><button onClick={close}>Close</button><button className="solid" onClick={() => { call('retryImport', d.id); close(); }}>Try these again</button></>);
  if (d.kind === 'keys') return wrap('Keyboard shortcuts', <table className="names"><tbody>{[['Arrows, Shift', 'Move, extend the selection'], ['Enter or Space', 'Open a photo'], ['0 to 5', 'Rate'], ['F', 'Flag'], ['I', 'Details'], ['Delete', 'Move to the trash'], ['Z, + and −', 'Zoom in the viewer'], ['S', 'Slideshow'], ['Enter in a name', 'Go to the next group (import)']].map(([k, t]) => <tr key={k}><td><b>{k}</b></td><td>{t}</td></tr>)}</tbody></table>, <button onClick={close}>Close</button>);
  return null;
}
createRoot(document.getElementById('root')).render(<App />);
