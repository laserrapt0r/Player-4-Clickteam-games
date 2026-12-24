// "List View" (ext-data.js), Bullet (ext-draw.js), ink effects of The Games
// Factory and "do not create at start". Run with:
//   node test/kliktopia-rules.test.mjs
// The expected order was read from the high scores of the unmodified
// Arvoesine under Wine, given a score file of our own. No game file needed.

import { strict as assert } from 'node:assert';
import { decodeTgfImage, fiveBit, readInk } from '../src/format/tgf.js';
import { bandedStops } from '../src/runtime/render.js';
import { DRAW_EXTENSIONS } from '../src/runtime/ext-draw.js';
import { ByteReader } from '../src/format/bytereader.js';
import { readObjectCommon } from '../src/format/loaders/objects.js';
import { DATA_EXTENSIONS } from '../src/runtime/ext-data.js';
import { FrameState } from '../src/runtime/framestate.js';
import { VirtualFS, textToBytes } from '../src/runtime/vfs.js';

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name} — ${e.message}`); }
};

const LV = DATA_EXTENSIONS.listview;
const u16 = (v) => String.fromCharCode(v & 255, v >> 8);
const text = (v) => u16(v.length + 1) + v + '\0';
const ROWS = [['A', '5', '1'], ['B', '1000', '2'], ['C', '-', '3'], ['D', '100', '4'], ['E', '30', '5'], ['F', '100', '6'], ['G', '9', '7']];
const FILE = `ListView${u16(3)}${u16(7)}${[128, 64, 64].map((w) => u16(w) + u16(0) + text('Column')).join('')}${ROWS.flat().map(text).join('')}`;

function list() {
  const data = new Uint8Array(236);
  const v = new DataView(data.buffer);
  v.setInt32(0, 320, true); v.setInt32(4, 200, true);
  v.setInt32(120, 3, true); v.setInt32(124, 8, true);
  [128, 64, 64].forEach((w, i) => v.setInt16(148 + 2 * i, w, true));
  data.set(textToBytes('Column\0'.repeat(3) + 'Item\0\0\0'.repeat(8)), 157);
  const vfs = new VirtualFS(new Map([['scores.sav', textToBytes(FILE)]]), 'listview-test');
  const interp = { rt: { vfs }, expr: (e, i) => e[i] };
  const inst = { x1: 10, y1: 20 };
  LV.create(inst, new ByteReader(data), interp.rt);
  return {
    inst, vfs,
    act: (n, ...args) => LV.actions[n].executeInstance(interp, args, inst),
    get: (y, x) => LV.expressions[4]({ args: () => [y, x] }, [], null, inst),
    count: () => LV.expressions[10]({ args: () => [] }, [], null, inst),
    names: () => inst.ext.rows.map((r) => r[0]).join(''),
  };
}

test('List View: editor data (columns, lines, size)', () => {
  const l = list();
  assert.equal(l.count(), 8);
  assert.deepEqual([l.get(7, 0), l.get(7, 1), l.get(8, 0)], ['Item', '', '']);
  assert.deepEqual([l.inst.x2, l.inst.y2], [330, 220]);
});

test('List View: load, sort by number (stable, "-" first), save', () => {
  const l = list();
  l.act(10, 'C:\\GAME\\scores.sav');
  assert.equal(l.count(), 7);
  l.act(9, 'C:\\GAME\\copy.sav');
  assert.deepEqual(l.vfs.read('C:\\GAME\\copy.sav'), textToBytes(FILE));
  l.act(29, 1);
  assert.equal(l.names(), 'CAGEDFB');
  l.act(10, 'C:\\GAME\\missing.sav');
  assert.equal(l.count(), 7);
});

test('List View: insert, set, delete a line, delete all', () => {
  const l = list();
  l.act(10, 'scores.sav');
  l.act(3, 7); // behind the last line: nothing
  assert.equal(l.count(), 7);
  l.act(3, 0);
  l.act(0, 0, 'NEW');
  l.act(1, 0, 1, 14125);
  assert.deepEqual([l.get(0, 0), l.get(0, 1), l.get(0, 2), l.get(1, 0)], ['NEW', '14125', '', 'B']);
  l.act(24);
  assert.equal(l.count(), 0);
});

test('TGF/CnC, colour mode 6: 15-bit colours, gradient in bands', () => {
  assert.deepEqual([0, 8, 16, 24, 32, 192, 200, 248].map(fiveBit), [0, 8, 16, 24, 33, 198, 206, 255]);
  const rec = new Uint8Array(26);
  rec[10] = 1; rec[12] = 1; rec[14] = 6;
  rec[24] = 0x22; rec[25] = 0x7c; // 31, 1, 2
  assert.deepEqual([...decodeTgfImage(rec, 0, null).rgba.slice(0, 3)], [255, 8, 16]);
  // Wipe 'em! frame 4: 192 -> 255 over 200 pixels
  const stops = [];
  const grey = (v) => ({ r: v, g: v, b: v });
  bandedStops({ addColorStop: (at, c) => stops.push([Math.round(at * 200), c]) }, grey(192), grey(255), 200);
  assert.equal(new Set(stops.map((v) => v[1])).size, 8);
  assert.deepEqual(stops.slice(1, 3).map((v) => v[0]), [26, 26]);
});

// ObjectCommon with nothing but its head; flags at 16, create flags at 18
function common(build, createFlags) {
  const data = new Uint8Array(64);
  const v = new DataView(data.buffer);
  v.setInt16(18, createFlags, true);
  for (let i = 0; i < 8; i++) v.setInt16(20 + 2 * i, -1, true);
  return readObjectCommon(new ByteReader(data), 2, { build });
}

test('"do not create at start" is bit 1 of the create flags', () => {
  for (const build of [257, 290]) {
    assert.deepEqual([0, 2, 4, 6].map((f) => common(build, f).flags.DoNotCreateAtStart), [false, true, false, true], `build ${build}`);
  }
  const made = [];
  const items = new Map([[1, { properties: common(257, 2) }], [2, { properties: common(257, 4) }]]);
  FrameState.prototype.populate.call({
    rt: { game: { frameItems: items } },
    frame: { instances: [{ objectInfo: 1 }, { objectInfo: 2 }] },
    createInstance: (item) => made.push(item),
  });
  assert.deepEqual(made, [items.get(2)]);
});

test('Bullet: ring of 180 particles as in the original (radius per tick)', () => {
  const B = DRAW_EXTENSIONS.bullet;
  const data = new Uint8Array(308);
  const v = new DataView(data.buffer);
  v.setInt16(270, 3000, true); v.setInt16(284, 200, true); v.setInt16(294, 20, true);
  const inst = {};
  B.create(inst, new ByteReader(data));
  const interp = { expr: (e, i) => e.args[i], positions: () => [{ x: 465, y: 320 }] };
  for (let i = 179; i >= 0; i--) B.actions[1].executeInstance(interp, { args: [0, i * 20], params: [] }, inst);
  assert.equal(inst.ext.list.length, 180);
  const measured = { 4: 11.5, 5: 14.5, 6: 17, 7: 20, 8: 22.5, 9: 25.5, 10: 28, 11: 31, 12: 33.25, 13: 35.75, 14: 38.25 };
  for (let tick = 1; tick <= 20; tick++) {
    B.actions[0].executeInstance(interp, { args: [], params: [] }, inst);
    if (!(tick in measured)) continue;
    for (const p of inst.ext.list) assert.ok(Math.abs(Math.hypot(p.x - 465, p.y - 320) - measured[tick]) < 0.7, `tick ${tick}`);
  }
  assert.equal(inst.ext.list.length, 0);
});

test('The Games Factory: ink effect and strength in percent', () => {
  const head = (effect, percent) => { const h = new Uint8Array(68); h[0x27] = effect; h[0x3c] = percent; return readInk(h); };
  assert.deepEqual(head(0, 50), { inkEffect: 0, inkEffectValue: 0 });
  assert.deepEqual(head(8, 50), { inkEffect: 1, inkEffectValue: 64 });
  assert.deepEqual(head(8, 100), { inkEffect: 1, inkEffectValue: 128 });
  assert.deepEqual(head(24, 0), { inkEffect: 5, inkEffectValue: 0 });
  assert.equal(head(1, 50).inkEffect, 0);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
