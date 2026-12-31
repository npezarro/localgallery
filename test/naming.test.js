import test from 'node:test'; import assert from 'node:assert/strict';
import { safeName, folderPath, fileBase, nextSeq, nameFromPath } from '../src/engine/naming.js';
const ms = Date.UTC(2026, 11, 31, 14, 3, 22);
test('folders', () => {
  assert.deepEqual(folderPath('{yyyy}-{mm}-{dd} {name}', { ms, name: 'Kyoto' }), ['2026-12-31 Kyoto']); assert.deepEqual(folderPath('{yyyy}-{mm}-{dd} {name}', { ms, name: '' }), ['2026-12-31']);
  assert.deepEqual(folderPath('{yyyy}/{name}', { ms, name: '' }), ['2026', '2026-12-31']); assert.deepEqual(folderPath('{name}', { ms, name: 'A/B: ../x' }), ['A-B- ..-x']); assert.deepEqual(folderPath('{name}', { ms, name: '..' }), ['2026-12-31']);
});
test('names legal on every system', () => {
  assert.equal(safeName('CON'), '_CON'); assert.equal(safeName('trip. . '), 'trip'); assert.equal(safeName('a<b>|c?*"'), 'abc'); assert.equal(safeName('京都 🍁'), '京都 🍁'); assert.ok(new TextEncoder().encode(safeName('写'.repeat(200))).length <= 120);
});
test('files take the folder name and count on', () => {
  const c = { ms, name: 'Kyoto', folder: '2026-12-31 Kyoto', original: 'IMG_1' };
  assert.equal(fileBase('{folder} {seq}', { ...c, seq: 7 }), '2026-12-31 Kyoto 007'); assert.equal(fileBase('{yyyy}-{mm}-{dd} {HH}.{MM}.{SS}', c), '2026-12-31 14.03.22');
  assert.equal(nextSeq(['2026-12-31 kyoto 001', '2026-12-31 kyoto 041', '2026-12-31 kyoto 900x', 'img_5'], '{folder} {seq}', c), 42); assert.equal(nextSeq([], '{folder} {seq}', c), 1);
});
test('a name is taken from the source folder only when a person chose it', () => {
  assert.equal(nameFromPath('E/DCIM/100CANON'), ''); assert.equal(nameFromPath('Kyoto trip/100CANON'), 'Kyoto trip'); assert.equal(nameFromPath('2026-12-31 Kyoto'), 'Kyoto'); assert.equal(nameFromPath('Photos/2026/2026-12/2026-12-31'), ''); assert.equal(nameFromPath('Camera Roll'), ''); assert.equal(nameFromPath('Anna_wedding'), 'Anna wedding'); assert.equal(nameFromPath('2026 road trip'), '2026 road trip');
});
