// The window gets a MessagePort to the engine and a short list of things only the desktop can do.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
ipcRenderer.on('port', (e) => window.postMessage('engine-port', '*', e.ports));
const allowed = ['pickFolder', 'pickPhotos', 'trash', 'reveal', 'openFile', 'cards', 'info', 'exportTo'];
contextBridge.exposeInMainWorld('desktop', {
  ...Object.fromEntries(allowed.map((n) => [n, (...a) => ipcRenderer.invoke(n, ...a)])),
  on: (name, fn) => { if (['cards', 'menu', 'open-paths'].includes(name)) ipcRenderer.on(name, (_, d) => fn(d)); },
  pathOf: (file) => webUtils.getPathForFile(file),
  ready: () => ipcRenderer.send('window-ready'),
});
