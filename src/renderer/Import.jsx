import React, { useEffect, useMemo, useRef, useState } from 'react';
import { call, on, desk } from './api.js';
import { num, plural, size, secs, short, time, weekday, clock } from './fmt.js';
import { folderPath, fileBase, FOLDER_PRESETS, FILE_PRESETS } from '../engine/naming.js';

const ROW = 176;
const MODES = [['day', 'Day'], ['gap', 'Time gap'], ['folder', 'Source folder'], ['one', 'All together']];

export default function Import({ sources, state, info, onClose, onStarted }) {
  const [phase, setPhase] = useState('scan'), [prog, setProg] = useState({}), [sum, setSum] = useState(null), [err, setErr] = useState(null), [groups, setGroups] = useState([]);
  const [opt, setOpt] = useState({ mode: 'day', gapHours: 4, dayStart: 0, ...state.settings.group, shift: {}, showKnown: false });
  const [dest, setDest] = useState(state.settings.dest || info.pictures), [folderTpl, setFolderTpl] = useState(state.settings.folderTpl || FOLDER_PRESETS[0].tpl), [fileTpl, setFileTpl] = useState(state.settings.fileTpl || FILE_PRESETS[0].tpl);
  const [mode, setMode] = useState('copy'), [verify, setVerify] = useState(true), [names, setNames] = useState({}), [tags, setTags] = useState({}), [skip, setSkip] = useState(new Set()), [exclude, setExclude] = useState(new Set()), [detail, setDetail] = useState(null), [more, setMore] = useState(false), [free, setFree] = useState(null);
  const [tally, setTally] = useState({ count: 0, bytes: 0 }), list = useRef(null), [y, setY] = useState(0), [h, setH] = useState(600);

  useEffect(() => { const off = on('scan', setProg); let live = true; call('scan', sources).then((s) => { if (live) { setSum(s); setPhase('review'); } }, (e) => { if (live && e.code !== 'ECANCELLED') { setErr(e.message); setPhase('error'); } }); return () => { live = false; off(); }; }, [sources]);
  const regroup = () => call('group', opt).then(setGroups, (e) => setErr(e.message));
  useEffect(() => { if (phase === 'review') regroup(); }, [phase, JSON.stringify(opt)]);
  useEffect(() => { call('space', dest).then(setFree, () => setFree(null)); }, [dest]);
  useEffect(() => { const el = list.current; if (!el) return; const ro = new ResizeObserver(() => setH(el.clientHeight)); ro.observe(el); return () => ro.disconnect(); }, [phase]);

  useEffect(() => { let on = true; if (groups.length) call('tally', { skip: [...skip], exclude: [...exclude] }).then((t) => on && setTally(t), () => {}); else setTally({ count: 0, bytes: 0 }); return () => { on = false; }; }, [groups, skip, exclude]);
  const name = (g) => names[g.key] ?? g.suggested ?? '';
  const { count, bytes } = tally, short_ = mode === 'copy' && free != null && bytes > free;
  const sample = (g) => { const parts = folderPath(folderTpl, { ms: g.date, name: name(g) }); return { parts, file: fileBase(fileTpl, { ms: fileTpl.includes('{HH}') ? g.from : g.date, name: name(g), folder: parts.at(-1), original: 'IMG_0001', seq: 1, digits: Math.max(3, String(g.count).length) }) }; };
  const fill = (i) => { const v = name(groups[i]), n = { ...names }; for (let k = i + 1; k < groups.length; k++) if (!name(groups[k])) n[groups[k].key] = v; setNames(n); };
  const start = async () => {
    setErr(null); setPhase('starting');
    try { const all = {}, tg = {}; for (const g of groups) { all[g.key] = name(g); const t = (tags[g.key] || '').split(',').map((s) => s.trim()).filter(Boolean); if (t.length) tg[g.key] = t; } onStarted(await call('startImport', { mode, verify, dest, folderTpl, fileTpl, names: all, tags: tg, skip: [...skip], exclude: [...exclude] })); }
    catch (e) { setErr(e.message); setPhase('review'); }
  };

  if (phase === 'scan') return <div className="page mid"><h1>Looking through your photos</h1><p className="lead">{num(prog.found)} found, {size(prog.bytes)}</p><progress max={prog.found || 1} value={prog.read || 0} /><p className="dim">{prog.phase === 'comparing' ? 'Checking which ones you already have' : `Reading dates: ${num(prog.read)}`}</p><button onClick={onClose}>Cancel</button></div>;
  if (phase === 'error') return <div className="page mid"><h1>That place can't be read</h1><p className="lead">{err}</p><button onClick={onClose}>Back to the library</button></div>;
  if (sum && !sum.total) return <div className="page mid"><h1>No photos or videos here</h1><p className="lead">{sources.join(', ')}</p><button onClick={onClose}>Back to the library</button></div>;
  const a = Math.max(0, Math.floor(y / ROW) - 2), b = Math.min(groups.length, Math.ceil((y + h) / ROW) + 2);
  return (
    <div className="page import">
      <header className="imphead">
        <div><h1>{plural(sum?.total - (opt.showKnown ? 0 : sum?.already || 0), 'new photo')}{sum?.kinds.video ? ' and videos' : ''}</h1>
          <p className="dim">{sum?.already ? <>{plural(sum.already, 'photo')} you already have {opt.showKnown ? 'are shown too. ' : 'are left out. '}<button className="link" onClick={() => setOpt({ ...opt, showKnown: !opt.showKnown })}>{opt.showKnown ? 'Leave them out' : 'Show them'}</button> </> : null}{sum?.paired ? `${num(sum.paired)} have a RAW or clip that stays with them. ` : null}{sum?.errorCount ? <span className="warn">{plural(sum.errorCount, 'file')} couldn't be read.</span> : null}</p></div>
        <div className="seg" role="group" aria-label="Group by">{MODES.map(([k, t]) => <button key={k} className={opt.mode === k ? 'on' : ''} onClick={() => setOpt({ ...opt, mode: k })}>{t}</button>)}</div>
        {opt.mode === 'gap' && <label className="inline">New group after<input type="range" min="0.5" max="72" step="0.5" value={opt.gapHours} onChange={(e) => setOpt({ ...opt, gapHours: +e.target.value })} /><b>{opt.gapHours} h</b></label>}
      </header>
      <div className="groups" ref={list} onScroll={(e) => setY(e.currentTarget.scrollTop)}>
        <div style={{ height: groups.length * ROW + 20, position: 'relative' }}>
          {groups.slice(a, b).map((g, k) => { const i = a + k, off = skip.has(g.key), s = sample(g), d = new Date(g.date); return (
            <section key={g.key} className={`group${off ? ' off' : ''}`} style={{ top: i * ROW }}>
              <div className="tab"><input type="checkbox" checked={!off} aria-label="Import this group" onChange={() => setSkip((o) => { const n = new Set(o); off ? n.delete(g.key) : n.add(g.key); return n; })} /><span className="date"><b>{short(g.date)}</b><small>{weekday(d)}, {time(g.from)}{g.to !== g.from ? ` to ${g.to - g.from > 864e5 ? short(g.to) : time(g.to)}` : ''}</small></span>
                <input className="gname" data-group={i} placeholder="Name this folder" value={name(g)} disabled={off} onChange={(e) => setNames({ ...names, [g.key]: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const next = list.current.querySelector(`[data-group="${i + 1}"]`); if (next) next.focus(); else list.current.scrollTop += ROW; } }} />
                <input className="gtags" placeholder="Tags, comma separated" value={tags[g.key] || ''} disabled={off} onChange={(e) => setTags({ ...tags, [g.key]: e.target.value })} />
                <span className="acts">{name(g) && groups.slice(i + 1).some((x) => !name(x)) ? <button className="link" onClick={() => fill(i)} title="Give the unnamed groups below this name">Use for all below</button> : null}{i > 0 && <button className="link" onClick={() => call('merge', g.key).then(regroup)}>Join with above</button>}</span></div>
              <button className="strip" onClick={() => setDetail(g)} title="See all, leave some out, or split">{g.cover.map((c) => <img key={c} src={`lg://src/${c}?s=${sum.total}-${sources.length}`} alt="" loading="lazy" onError={(e) => { e.target.classList.add('gone'); }} />)}<span className="all">{plural(g.count, 'photo')}<small>{size(g.bytes)}</small></span></button>
              <div className="path">{s.parts.map((p, n) => <span key={n}>{p}<i>/</i></span>)}<b>{s.file}.{g.ext}</b>{g.known ? <em>{plural(g.known, 'photo')} already in your library</em> : null}</div>
            </section>); })}
        </div>
      </div>
      <footer className="impfoot">
        {more && <div className="more">
          <label>Folders<select value={FOLDER_PRESETS.some((p) => p.tpl === folderTpl) ? folderTpl : 'custom'} onChange={(e) => setFolderTpl(e.target.value === 'custom' ? '{yyyy}/{mm} {name}' : e.target.value)}>{FOLDER_PRESETS.map((p) => <option key={p.id} value={p.tpl}>{p.label}</option>)}<option value="custom">Custom…</option></select>{!FOLDER_PRESETS.some((p) => p.tpl === folderTpl) && <input value={folderTpl} onChange={(e) => setFolderTpl(e.target.value)} title="{yyyy} {mm} {dd} {name}, and / for a subfolder" />}</label>
          <label>File names<select value={FILE_PRESETS.some((p) => p.tpl === fileTpl) ? fileTpl : 'custom'} onChange={(e) => setFileTpl(e.target.value === 'custom' ? '{name} {yyyy}{mm}{dd} {seq}' : e.target.value)}>{FILE_PRESETS.map((p) => <option key={p.id} value={p.tpl}>{p.label}</option>)}<option value="custom">Custom…</option></select>{!FILE_PRESETS.some((p) => p.tpl === fileTpl) && <input value={fileTpl} onChange={(e) => setFileTpl(e.target.value)} title="{folder} {name} {seq} {original} {camera} {yyyy} {mm} {dd} {HH} {MM} {SS}" />}</label>
          <label>A day starts at<select value={opt.dayStart} onChange={(e) => setOpt({ ...opt, dayStart: +e.target.value })}>{[0, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n ? `${n} am, so late nights stay together` : 'midnight'}</option>)}</select></label>
          <label>Originals<select value={mode} onChange={(e) => setMode(e.target.value)}><option value="copy">Leave them where they are (copy)</option><option value="move">Remove each one after its copy is checked (move)</option></select></label>
          {mode === 'copy' && <label className="check"><input type="checkbox" checked={verify} onChange={(e) => setVerify(e.target.checked)} />Read every copy back and compare it</label>}
          {sum?.cameras.length > 0 && <div className="cams"><span>Camera clock was wrong by</span>{sum.cameras.slice(0, 6).map((c) => <label key={c.name}>{c.name}<input type="number" step="0.5" min="-48" max="48" value={(opt.shift[c.name] || 0) / 60 || ''} placeholder="0" onChange={(e) => setOpt({ ...opt, shift: { ...opt.shift, [c.name]: Math.round(+e.target.value * 60) } })} />h</label>)}</div>}
        </div>}
        <div className="bar"><button onClick={onClose}>Cancel</button><button className={more ? 'on' : ''} onClick={() => setMore(!more)}>Options</button>
          <button className="dest" onClick={async () => { const d = await desk.pickFolder('Where should photos go?', dest); if (d) setDest(d); }} title="Change where photos go">Into <b>{dest}</b>{free != null && <small className={short_ ? 'warn' : ''}>{size(free)} free</small>}</button>
          {err && <span className="warn">{err}</span>}{mode === 'move' && !err && <span className="warn">Originals will be removed</span>}
          <button className="solid go" disabled={!count || phase === 'starting' || short_ || state.importing} onClick={start}>{phase === 'starting' ? 'Starting…' : state.importing ? 'Another import is running' : `Import ${plural(count, 'photo')} (${size(bytes)})`}</button></div>
      </footer>
      {detail && <Detail g={detail} exclude={exclude} setExclude={setExclude} onClose={() => setDetail(null)} onSplit={(i) => call('split', i).then(regroup).then(() => setDetail(null))} />}
    </div>
  );
}

function Detail({ g, exclude, setExclude, onClose, onSplit }) {
  const [items, setItems] = useState([]), [y, setY] = useState(0), box = useRef(null), [w, setW] = useState(900), [h, setH] = useState(600), S = 150;
  useEffect(() => { let on = true; (async () => { let all = []; for (let o = 0; o < g.count; o += 2000) { all = all.concat(await call('groupItems', g.key, o, 2000)); if (!on) return; setItems(all); } })(); return () => { on = false; }; }, [g]);
  useEffect(() => { const el = box.current; setW(el.clientWidth); setH(el.clientHeight); const k = (e) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  const cols = Math.max(1, Math.floor(w / S)), rows = Math.ceil(items.length / cols), a = Math.max(0, Math.floor(y / S) - 1) * cols, b = Math.min(items.length, (Math.ceil((y + h) / S) + 1) * cols);
  const flip = (i) => setExclude((o) => { const n = new Set(o); n.has(i) ? n.delete(i) : n.add(i); return n; }), inn = useMemo(() => items.filter((x) => !exclude.has(x.i)).length, [items, exclude]);
  return <div className="modal" onClick={(e) => e.target === e.currentTarget && onClose()}><div className="dialog wide"><header><h2>{short(g.date)}: {num(inn)} of {num(g.count)} chosen</h2><span className="dim">Click a photo to leave it out</span><button onClick={onClose}>Done</button></header>
    <div className="cells" ref={box} onScroll={(e) => setY(e.currentTarget.scrollTop)}><div style={{ height: rows * S, position: 'relative' }}>{items.slice(a, b).map((x, k) => { const n = a + k; return <div key={x.i} className={`cell${exclude.has(x.i) ? ' out' : ''}`} style={{ left: (n % cols) * S, top: Math.floor(n / cols) * S }} onClick={() => flip(x.i)} title={`${x.name}, ${short(x.taken)} ${time(x.taken)}`}><img src={`lg://src/${x.i}?s=d`} alt={x.name} /><span>{time(x.taken)}{x.paired?.length ? ` +${x.paired.join('+')}` : ''}{x.dur ? ` ${clock(x.dur)}` : ''}</span>{n > 0 && <button onClick={(e) => { e.stopPropagation(); onSplit(x.i); }}>Split here</button>}</div>; })}</div></div></div></div>;
}

/** The strip along the bottom while an import runs, stays paused, or has just finished. */
export function ImportBar({ p, onShow, onDismiss, onErrors }) {
  if (!p) return null; const f = p.bytes ? p.doneBytes / p.bytes : p.files ? p.done / p.files : 0;
  if (p.state === 'running') return <div className="impbar"><i style={{ width: `${f * 100}%` }} /><span><b>Importing {num(p.done)} of {num(p.files)}</b> {p.rate ? `${size(p.rate)}/s` : ''}{p.eta != null && p.elapsed > 4000 ? `, about ${secs(p.eta)} left` : ''}{p.failed ? <em className="warn"> {num(p.failed)} failed</em> : null}</span><small>{p.name}</small><button onClick={() => onShow(p.id)}>Show</button><button onClick={() => call('pauseImport')}>Pause</button></div>;
  if (p.state === 'paused') return <div className="impbar hold"><span><b>Import paused at {num(p.done)} of {num(p.files)}.</b> {p.message}</span><button onClick={() => call('cancelImport', p.id).then(onDismiss)}>Stop here</button><button className="solid" onClick={() => call('resumeImport', p.id)}>Resume</button></div>;
  if (p.state === 'done') return <div className="impbar ok"><span><b>{plural(p.done, 'file')} imported.</b> {p.failed ? <em className="warn">{plural(p.failed, 'file')} couldn't be copied. The originals are untouched.</em> : `${p.checked ? 'Every copy was checked against its original.' : 'All copies are in place.'}${p.mode === 'move' ? '' : ' Your originals are still where they were.'}`}</span>{p.failed ? <button onClick={() => onErrors(p.id)}>See which</button> : null}<button onClick={() => onShow(p.id)}>Show photos</button><button onClick={onDismiss} aria-label="Dismiss">Close</button></div>;
  return null;
}
