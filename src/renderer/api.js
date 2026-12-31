// Calls to the engine go straight over a MessagePort; big answers arrive as typed arrays.
let port, n = 0; const waiting = new Map(), subs = new Map(), queue = [];
window.addEventListener('message', (e) => {
  if (e.source !== window || e.data !== 'engine-port') return;
  if (port) for (const w of waiting.values()) w.no(new Error('The engine restarted. Try that again.')), waiting.clear();
  port = e.ports[0];
  port.onmessage = ({ data: m }) => {
    if (m.event) { for (const f of subs.get(m.event) || []) f(m.data); return; }
    const w = waiting.get(m.id); waiting.delete(m.id); if (!w) return;
    m.error ? w.no(Object.assign(new Error(m.error.message), m.error)) : w.ok(m.result);
  };
  for (const q of queue.splice(0)) port.postMessage(q);
  for (const f of subs.get('connected') || []) f();
});
export const call = (method, ...args) => new Promise((ok, no) => { const id = ++n; waiting.set(id, { ok, no }); const m = { id, method, args }; port ? port.postMessage(m) : queue.push(m); });
export const on = (name, fn) => { const s = subs.get(name) || new Set(); subs.set(name, s); s.add(fn); return () => s.delete(fn); };
export const desk = window.desktop;
