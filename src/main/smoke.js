// --smoke-ui <result.json> [--shots <folder>]: drives the real window through a whole import and checks
// the files on disk. Run on every packaged build. Uses only a throw-away folder and data directory.
import { app, nativeImage } from 'electron'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { makeCard } from './samples.js';

export async function smoke({ win, call, out, shots, extra, data, systemThumbs }) {
  const res = { ok: false, version: app.getVersion(), platform: `${process.platform}-${process.arch}`, data_dir: data, steps: [] }, t0 = Date.now(), tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lg-smoke-')));
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{${code}})()`), note = (s, x) => res.steps.push({ s, ms: Date.now() - t0, ...x });
  const until = async (what, cond, ms = process.env.CI ? 40000 : 12000) => { const end = Date.now() + ms; for (;;) { const v = await js(`return !!(${cond})`).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 100)); } };
  const shot = async (n) => { if (!shots) return; await new Promise((r) => setTimeout(r, 350)); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, `${n}.png`), (await win.webContents.capturePage()).toPNG()); };
  const click = (sel, text) => js(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>!${JSON.stringify(text || '')}||x.textContent.includes(${JSON.stringify(text || '')}));if(!e)throw new Error('no '+${JSON.stringify(`${sel} ${text || ''}`)});e.click()`);
  const press = (keyCode, modifiers = []) => { for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers }); };
  const problems = []; win.webContents.on('console-message', (e) => { if (e.level === 'error') problems.push(e.message); });
  const timer = setTimeout(() => finish(new Error('the whole test took too long')), 170000);
  const finish = (err) => { clearTimeout(timer); res.ok = !err; if (err) res.error = err.message; res.console = problems.slice(0, 20); fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify(res, null, 2)); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} /* Windows may still hold a file for a moment */ process.exitCode = err ? 1 : 0; app.quit(); };
  try {
    const card = path.join(tmp, 'EOS_DIGITAL'), dest = path.join(tmp, 'Pictures'), n = await makeCard(card); fs.mkdirSync(dest); await call('set', 'dest', dest); note('drew a card', { photos: n });
    win.setContentSize(1360, 860); win.webContents.reload(); await new Promise((r) => win.webContents.once('did-finish-load', r));
    await until('the welcome page', "document.querySelector('.welcome')"); await shot('1-welcome');
    win.webContents.send('open-paths', [card]); await until('three day groups', "document.querySelectorAll('.group').length===3"); await until('pictures from the card', "[...document.querySelectorAll('.strip img')].filter(i=>i.naturalWidth>0).length>20"); note('grouped by day');
    for (const [i, name] of ['Kyoto', 'Nara', 'Osaka at night'].entries()) { await js(`document.querySelector('[data-group="${i}"]').focus()`); await win.webContents.insertText(name); }
    await until('the live path preview', "document.querySelector('.path').textContent.includes('2026-10-26 Kyoto 001')"); await shot('2-import');
    await click('.bar button', 'Options'); await shot('3-options'); await click('.bar button', 'Options');
    await click('.go'); await until('the import to finish', "document.querySelector('.impbar.ok')"); note('imported');
    const files = fs.readdirSync(dest, { recursive: true }).map((f) => f.split(path.sep).join('/')).filter((f) => /\.\w+$/.test(f)).sort(); res.files = files.length;
    for (const want of ['2026-10-26 Kyoto/2026-10-26 Kyoto 001.JPG', '2026-10-27 Nara/2026-10-27 Nara 014.JPG', '2026-10-29 Osaka at night/2026-10-29 Osaka at night 006.JPG']) if (!files.includes(want)) throw new Error(`missing ${want}; have ${files.slice(0, 4)}`);
    const src = fs.readdirSync(path.join(card, 'DCIM/100CANON')).length; if (src !== files.length) throw new Error(`${src} files on the card, ${files.length} imported`);
    await click('.side .row', 'All photos'); await until('the grid', "[...document.querySelectorAll('.tile img')].filter(i=>i.naturalWidth>0).length>=20"); await shot('4-library'); note('thumbnails shown');
    await js("document.querySelector('.tile').click()"); await until('a selection', "document.querySelector('.picked')"); press('5'); await until('five stars', "document.querySelector('.tile .stars')?.textContent.length===5"); press('Enter'); await until('the viewer', "document.querySelector('.stage .full.in')"); press('Right'); await until('the next photo', "document.querySelector('.vname small').textContent.startsWith('2 of')&&document.querySelector('.stage .full.in')"); await shot('5-viewer'); press('Escape'); await until('the grid again', "!document.querySelector('.viewer')"); note('viewed and rated');
    const v = await call('view', { kind: 'raw' }); if (!v.n) throw new Error('no RAW companions recorded');
    const all = await call('view', {}), r = await call('rename', [...all.id], '{name} {seq}'); if (r.failed.length || !fs.existsSync(path.join(dest, '2026-10-26 Kyoto/Kyoto 001.JPG'))) throw new Error('rename failed'); await call('undoRename', r.batch); if (!fs.existsSync(path.join(dest, '2026-10-26 Kyoto/2026-10-26 Kyoto 001.JPG'))) throw new Error('undo failed'); note('renamed and undone');
    win.webContents.send('open-paths', [card]); await until('the card to be recognised', "/you already have/.test(document.body.textContent)"); await until('no groups left', "document.querySelectorAll('.group').length===0"); note('second import finds nothing new');
    if (extra) { // real camera files: does this computer show every one of them?
      const os_ = process.platform !== 'linux'; if (os_) { if (!await systemThumbs(path.join(dest, files[0]), 400)) throw new Error('the system made no thumbnail');
        // Does asking the system for a thumbnail hold up the main process? Longest gap between 5 ms ticks.
        for (const f of fs.readdirSync(extra)) { let last = performance.now(), gap = 0; const tick = setInterval(() => { const n = performance.now(); gap = Math.max(gap, n - last); last = n; }, 5), t = performance.now(); const got = await systemThumbs(path.join(path.resolve(extra), f), 512); const took = performance.now() - t; await new Promise((r) => setTimeout(r, 20)); clearInterval(tick); (res.systemThumbs ??= []).push({ f, took: Math.round(took), blocked: Math.round(gap), bytes: got?.length || 0 }); }
        const slow = res.systemThumbs.filter((x) => x.blocked > 300); if (slow.length) throw new Error(`the app stood still while the system made a thumbnail: ${JSON.stringify(slow)}`); }
      await call('closeSession'); await call('addRoot', path.resolve(extra)); const want = fs.readdirSync(extra).length; let ids = []; for (let i = 0; i < 150 && ids.length < want; i++) { await new Promise((r) => setTimeout(r, 100)); ids = [...(await call('view', { search: path.basename(path.resolve(extra)) })).id]; }
      res.extra = []; for (const id of ids) { const it = await call('item', id), th = await call('thumb', id), x = { name: it.name, taken: new Date(it.taken).toISOString(), size: `${it.w}x${it.h}`, thumb: th?.length || 0 }; if (it.kind === 'video') x.plays = await js(`return await new Promise(r=>{const v=document.createElement('video');v.muted=true;v.onloadeddata=()=>r(v.videoWidth+'x'+v.videoHeight);v.onerror=()=>r('no: '+v.error.message);v.src='lg://file/${id}';setTimeout(()=>r('timed out'),8000)})`); else { const f = await call('full', id), z = f ? nativeImage.createFromBuffer(Buffer.from(f)).getSize() : { width: 0, height: 0 }; x.full = `${z.width}x${z.height}`; if (Math.max(z.width, z.height) < 1600 && (it.previews || process.platform === 'darwin' || it.kind !== 'raw')) x.small = true; } res.extra.push(x); }
      if (res.extra.some((x) => x.small)) throw new Error(`the full-window picture is too small: ${JSON.stringify(res.extra.filter((x) => x.small))}`);
      if (res.extra.length < want) throw new Error(`${want} extra files, ${res.extra.length} listed`); const blank = res.extra.filter((x) => !x.thumb && !(x.name.startsWith('no-preview') && process.platform !== 'darwin') && (os_ || !x.plays)); if (blank.length) throw new Error(`no thumbnail for ${blank.map((x) => x.name)}`); note('real camera files shown', { files: want });
    }
    const bad = problems.filter((p) => !/lg:\/\/src/.test(p)); if (bad.length) throw new Error(`console: ${bad[0]}`); finish();
  } catch (e) { await shot('failed').catch(() => {}); finish(e); }
}
