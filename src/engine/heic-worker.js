// HEIC without help from the operating system (Windows needs a paid codec for it).
import { parentPort } from 'node:worker_threads';
import { createRequire } from 'node:module';
import fs from 'node:fs';
const heif = createRequire(import.meta.url)('libheif-js/wasm-bundle');
parentPort.on('message', async ({ id, job }) => {
  try {
    const imgs = new heif.HeifDecoder().decode(fs.readFileSync(job.file));
    if (!imgs.length) throw new Error('no image');
    const img = imgs[0], width = img.get_width(), height = img.get_height(), data = new Uint8ClampedArray(width * height * 4);
    await new Promise((ok, no) => img.display({ data, width, height }, (r) => (r ? ok() : no(new Error('decode failed')))));
    for (const i of imgs) i.free?.();
    parentPort.postMessage({ id, result: { width, height, data } }, [data.buffer]);
  } catch (e) { parentPort.postMessage({ id, error: { message: e.message } }); }
});
