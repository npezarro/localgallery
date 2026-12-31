import { app, BrowserWindow, ipcMain, dialog, shell, protocol, utilityProcess, MessageChannelMain, Menu, Notification, powerSaveBlocker, nativeTheme, session } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { watchCards } from './cards.js';
import { ThumbHelper, systemThumb } from './thumb-helper.js';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.join(here, '..', '..');
const argv = process.argv.slice(app.isPackaged ? 1 : 2), flag = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1] || ''; };
export const smokeOut = flag('--smoke-ui');
const SITE = 'https://github.com/npezarro/localgallery';

/** A folder called "data" next to the program makes it portable. Otherwise the usual per-user place. */
function dataDir() {
  if (process.env.LOCALGALLERY_DATA_DIR) return process.env.LOCALGALLERY_DATA_DIR;
  if (app.isPackaged) {
    const beside = process.platform === 'darwin' ? path.resolve(process.execPath, '../../../..') : path.dirname(process.execPath), d = path.join(beside, 'data');
    try { fs.accessSync(d, fs.constants.W_OK); return d; } catch {}
  }
  return app.getPath('userData');
}
const DATA = dataDir(); app.setPath('userData', path.join(DATA, 'window')); // browser caches stay out of the library folder

protocol.registerSchemesAsPrivileged([{ scheme: 'lg', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (!smokeOut && !app.requestSingleInstanceLock({ paths: argv.filter((a) => !a.startsWith('-')) })) app.quit();

let win, engine, engineUp, quitting = false, blocker = null, importing = false;
const calls = new Map(); let callId = 0;
export const call = (method, ...args) => engineUp.then(() => new Promise((ok, no) => { const id = ++callId; calls.set(id, { ok, no }); engine.postMessage({ id, method, args }); }));

// macOS makes thumbnails in the background by itself; Windows needs the helper.
const helper = process.platform === 'win32' ? new ThumbHelper(path.join(DATA, 'helper')) : null;
const systemThumbs = (file, edge) => helper ? helper.get(file, edge) : Promise.race([systemThumb(file, edge), new Promise((ok) => setTimeout(ok, 15000, null))]);
function startEngine() {
  const osThumbs = process.platform !== 'linux';
  engine = utilityProcess.fork(path.join(root, 'src/engine/index.js'), [], { serviceName: 'LocalGallery engine', env: { ...process.env, LG_DATA_DIR: DATA, LG_OS_THUMBS: osThumbs ? '1' : '0', UV_THREADPOOL_SIZE: '12', NODE_NO_WARNINGS: '1' }, stdio: 'inherit' });
  engineUp = new Promise((ok, no) => {
    engine.on('message', async (m) => {
      if (m.ready) ok();
      else if (m.osThumb) {
        const data = await systemThumbs(m.file, m.edge);
        engine.postMessage({ osThumbDone: m.osThumb, data });
      } else if (m.event) onEngineEvent(m.event, m.data);
      else if (m.id) { const c = calls.get(m.id); calls.delete(m.id); m.error ? c?.no(Object.assign(new Error(m.error.message), m.error)) : c?.ok(m.result); }
    });
    engine.once('exit', (code) => { no(new Error(`engine stopped (${code})`)); for (const c of calls.values()) c.no(new Error('engine stopped')); calls.clear(); if (!quitting) { startEngine(); connect(); } });
  });
  engineUp.catch(() => {});
}
function connect() { if (!win) return; const { port1, port2 } = new MessageChannelMain(); engine.postMessage({ port: true }, [port1]); win.webContents.postMessage('port', null, [port2]); }

function onEngineEvent(name, d) {
  if (name !== 'import' || !win) return;
  const running = d.state === 'running';
  if (running && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!running && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  importing = running; win.setProgressBar(running && d.bytes ? d.doneBytes / d.bytes : -1);
  if (!running && !win.isFocused() && Notification.isSupported() && !smokeOut) new Notification({ title: d.state === 'done' ? 'Import finished' : 'Import paused', body: d.message || `${d.done.toLocaleString()} files imported${d.failed ? `, ${d.failed} failed` : ''}.` }).show();
}

const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', '3gp': 'video/3gpp' };
const none = (status = 404) => new Response(null, { status });
/** lg://thumb/12  lg://src/5  lg://full/12  lg://file/12 : only photos in the library or on the card being imported. */
async function serve(req) {
  const u = new URL(req.url), id = Number(u.pathname.slice(1)); if (!Number.isInteger(id)) return none(400);
  const image = (b) => (b ? new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'max-age=31536000, immutable' } }) : none());
  try {
    if (u.host === 'thumb') { req.signal?.addEventListener('abort', () => call('dropThumb', id).catch(() => {})); return image(await call('thumb', id)); }
    if (u.host === 'src') return image(await call('srcThumb', id));
    if (u.host === 'full') return image(await call('full', id));
    if (u.host !== 'file') return none();
    const file = await call('pathOf', id); if (!file) return none();
    const { size } = await fs.promises.stat(file), type = TYPES[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream';
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || ''); let start = 0, end = size - 1;
    if (r && (r[1] || r[2])) { if (r[1]) { start = +r[1]; if (r[2]) end = Math.min(+r[2], end); } else start = Math.max(0, size - +r[2]); if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } }); }
    const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), ...(r ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) };
    return new Response(size ? Readable.toWeb(fs.createReadStream(file, { start, end, highWaterMark: 1 << 20 })) : null, { status: r ? 206 : 200, headers });
  } catch { return none(); }
}

function createWindow() {
  win = new BrowserWindow({ width: 1360, height: 880, minWidth: 900, minHeight: 560, show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1b1b' : '#ececea', title: 'LocalGallery', icon: path.join(root, 'assets/icon.png'), autoHideMenuBar: process.platform !== 'darwin', webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' })); win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('did-finish-load', () => connect());
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    if (quitting || !importing || smokeOut) return;
    const c = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Keep importing', 'Pause and close'], defaultId: 0, cancelId: 0, message: 'An import is still running.', detail: 'If you close now it will pause. You can resume it the next time you open LocalGallery.' });
    if (c === 0) e.preventDefault();
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(root, 'dist/index.html'));
}

/** The only network request in the app, and only when someone picks it from the menu. */
async function checkUpdate() {
  const say = (message, detail, buttons = ['OK']) => dialog.showMessageBox(win, { message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 });
  try {
    const r = await fetch('https://api.github.com/repos/npezarro/localgallery/releases/latest', { headers: { accept: 'application/vnd.github+json' } }); if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const v = String((await r.json()).tag_name).replace(/^v/, '');
    if (v.localeCompare(app.getVersion(), undefined, { numeric: true }) <= 0) return say('You have the newest version.', `LocalGallery ${app.getVersion()}`);
    if ((await say(`Version ${v} is available.`, `You have ${app.getVersion()}. Your library and settings stay when you install the new one.`, ['Open the download page', 'Later'])).response === 0) shell.openExternal(`${SITE}/releases/latest`);
  } catch (e) { say("Couldn't check for updates.", e.message); }
}
function menu() {
  const send = (d) => () => win?.webContents.send('menu', d), mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'Import photos…', accelerator: 'CmdOrCtrl+I', click: send('import') }, { label: 'Add a folder to the library…', accelerator: 'CmdOrCtrl+O', click: send('add-folder') }, { label: 'Past imports', click: send('history') }, { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ label: 'Check folders for changes', accelerator: 'F5', click: send('sync') }, { type: 'separator' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'LocalGallery on GitHub', click: () => shell.openExternal(SITE) }, { label: 'Keyboard shortcuts', accelerator: 'F1', click: send('keys') }, { type: 'separator' }, { label: 'Check for updates…', click: checkUpdate }] },
  ]));
}

const folder = async (title, defaultPath) => { const r = await dialog.showOpenDialog(win, { title, defaultPath, properties: ['openDirectory', 'createDirectory'] }); return r.canceled ? null : r.filePaths[0]; };
const handlers = {
  pickFolder: (title, at) => folder(String(title || ''), at), pickPhotos: async () => { const r = await dialog.showOpenDialog(win, { title: 'Choose folders to import from', buttonLabel: 'Import from here', properties: ['openDirectory', 'multiSelections'] }); return r.canceled ? null : r.filePaths; },
  reveal: async (id) => { const p = await call('pathOf', id); if (p) shell.showItemInFolder(p); }, openFile: async (id) => { const p = await call('pathOf', id); return p ? shell.openPath(p) : 'missing'; },
  cards: () => cards.now(),
  trash: async (ids) => {
    const files = await call('filesOf', ids), gone = [], failed = [];
    for (const o of files) { let ok = true; for (const p of [...o.mates.map((m) => m.path), ...o.side, o.path]) { try { await shell.trashItem(p); } catch (e) { if (fs.existsSync(p)) { ok = false; failed.push({ path: p, error: e.message }); } } } if (ok) gone.push(o.id); }
    if (gone.length) await call('forget', gone); return { gone: gone.length, failed };
  },
  exportTo: async (ids) => { const d = await folder('Copy photos to'); return d ? call('exportTo', ids, d) : null; },
  info: () => ({ version: app.getVersion(), platform: process.platform, pictures: app.getPath('pictures'), data: DATA, sep: path.sep }),
};
let cards = { now: () => [] };

app.on('second-instance', (_, __, ___, data) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); if (data?.paths?.length) win.webContents.send('open-paths', data.paths); } });
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!win && app.isReady()) createWindow(); });
app.on('before-quit', (e) => {
  if (quitting) return; e.preventDefault(); quitting = true; cards.stop?.(); helper?.close();
  const end = () => { clearTimeout(t); app.exit(process.exitCode || 0); }, t = setTimeout(end, 8000);
  engine?.on('message', (m) => { if (m.closed) end(); }); engine?.on('exit', end); engine?.postMessage({ quit: true });
});

// Folders dropped on the app's icon, or given on the command line, open the import screen.
let given = smokeOut ? [] : argv.filter((a) => !a.startsWith('-') && fs.existsSync(a)).map((a) => path.resolve(a)).filter((a) => a !== root), windowReady = false;
const openGiven = () => { if (windowReady && given.length && win) { win.webContents.send('open-paths', given); given = []; } };
app.on('open-file', (e, p) => { e.preventDefault(); given.push(p); setTimeout(openGiven, 150); });

app.whenReady().then(async () => {
  for (const [n, f] of Object.entries(handlers)) ipcMain.handle(n, (e, ...a) => { if (e.senderFrame?.url.startsWith('file:') !== true) throw new Error('refused'); return f(...a); });
  ipcMain.on('window-ready', () => { windowReady = true; openGiven(); });
  // The window may not reach the network at all, whatever ends up in it.
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_, done) => done({ cancel: true }));
  session.defaultSession.setPermissionRequestHandler((_, __, done) => done(false));
  protocol.handle('lg', serve); fs.mkdirSync(DATA, { recursive: true });
  startEngine(); menu(); createWindow();
  cards = watchCards((list) => win?.webContents.send('cards', list));
  if (smokeOut) (await import('./smoke.js')).smoke({ win, call, out: smokeOut, shots: flag('--shots'), extra: flag('--extra'), data: DATA, systemThumbs });
});
