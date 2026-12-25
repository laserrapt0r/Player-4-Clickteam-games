// "List View" (ext-data.js), Bullet (ext-draw.js), ink effects of The Games
// Factory and "do not create at start". Run with:
//   node test/kliktopia-rules.test.mjs
// The expected order was read from the high scores of the unmodified
// Arvoesine under Wine, given a score file of our own. No game file needed.

import { strict as assert } from 'node:assert';
import { decodeTgfImage, readInk } from '../src/format/tgf.js';
import { exeBuild, fiveBit, imageToScreen, screenBits } from '../src/format/screencolour.js';
import { bandedStops } from '../src/runtime/render.js';
import { DRAW_EXTENSIONS, flameStep, mode7Pixels } from '../src/runtime/ext-draw.js';
import { ByteReader } from '../src/format/bytereader.js';
import { readAnimation, readObjectCommon } from '../src/format/loaders/objects.js';
import { APP_EXTENSIONS } from '../src/runtime/ext-apps.js';
import { DATA_EXTENSIONS } from '../src/runtime/ext-data.js';
import { convertOldEvents } from '../src/format/oldevents.js';
import { colourInk, distinctPalette, onlyFullValues, paletteInk } from '../src/format/paletteink.js';
import { Instance } from '../src/runtime/instance.js';
import { mciCommand } from '../src/runtime/extensions.js';
import { FrameState } from '../src/runtime/framestate.js';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { Input } from '../src/runtime/input.js';
import { EXTENSIONS } from '../src/runtime/extensions.js';
import { decodeFlic } from '../src/format/knppicture.js';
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

// runs actions/expressions of an extension on an instance of its own
function extension(def, files = {}, data = new Uint8Array(16)) {
  const vfs = new VirtualFS(new Map(Object.entries(files).map(([n, v]) => [n, textToBytes(v)])), 'ext-test');
  const rt = { vfs };
  const inst = { item: { name: 'X' }, objectType: 40 };
  def.create(inst, new ByteReader(data), rt);
  const interp = { rt, expr: (e, i) => e.args[i] };
  return {
    act: (n, ...args) => def.actions[n].executeInstance(interp, { args }, inst),
    get: (n, ...args) => def.expressions[n]({ args: () => args, interp }, {}, {}, inst),
    is: (n) => def.conditions[n].checkInstance(interp, { args: [] }, inst),
    file: (n) => { const b = vfs.read(n); return b && String.fromCharCode(...b); },
  };
}

test('DArray: list file as shipped with Otoczony', () => {
  const FILE1 = '[3EEArray]\r\n=28\r\n=565\r\n=124\r\n\r\n';
  const x = extension(DATA_EXTENSIONS.darray, { 'p4.dat': FILE1 });
  x.act(59, 'p4.dat');
  assert.deepEqual([x.get(0), x.get(3, 0), x.get(3, 2), x.get(3, 3)], [3, 28, 124, 0]);
  x.act(58, 'q.dat');
  assert.equal(x.file('q.dat'), FILE1);
  x.act(17); x.act(9, 500); x.act(8, 'BROO');
  assert.deepEqual([x.get(0), x.get(3, 0), x.get(2, 1), x.get(2, 7)], [2, 500, 'BROO', '']);
});

test('Global Array: file as written by Funny Furries 2 Xmas', () => {
  const FILE2 = `0\t0\t7\t${'0\t'.repeat(297)}`;
  const x = extension(DATA_EXTENSIONS.garray, { 'a.ini': FILE2 });
  x.act(6, 'a.ini');
  assert.deepEqual([x.get(0, 2), x.get(0, 1), x.get(0, 400)], [7, 0, 0]);
  x.act(4, 'b.ini');
  assert.equal(x.file('b.ini'), FILE2);
  x.act(2, 5, 1);
  assert.equal(x.get(0, 1), 5);
});

test('INI++: preset without entry, group without name', () => {
  const x = extension(APP_EXTENSIONS['ini++']);
  x.act(43, 'settings.ini', 0);
  assert.equal(x.get(8, '', 'Sound', 90), 90);
  x.act(14, '', 'Sound', 0, 0);
  assert.equal(x.get(8, '', 'Sound', 90), 0);
  const y = extension(APP_EXTENSIONS['ini++'], { 'settings.ini': '[]\r\nMusic=70\r\nSound=90' });
  y.act(43, 'C:\\GAME\\settings.ini', 0);
  assert.equal(y.get(8, '', 'music', 1), 70);
});

test('Text object: box of the size in the file', () => {
  const t = new Instance({}, { handle: 1, objectType: 3, properties: { text: { width: 480, height: 80, paragraphs: [] } } }, 0, 256);
  t.updateBoundingBox();
  assert.deepEqual([t.x1, t.y1, t.x2, t.y2], [0, 256, 480, 336]);
});

test('PathFind: around obstacles, node by node', () => {
  const x = extension(DATA_EXTENSIONS.pathfind);
  const walk = () => { const p = []; for (let i = 0; i < 9; i++) { p.push(`${x.get(1)},${x.get(2)}`); x.act(7); } return [...new Set(p)].join(' '); };
  x.act(11, 3, 3);
  x.act(2, 1, 0); x.act(2, 1, 1);
  x.act(5, 0, 0); x.act(4, 2, 0);
  assert.equal(x.is(1), false);
  x.act(1);
  assert.equal(x.is(1), true);
  x.act(6);
  assert.equal(walk(), '0,0 0,1 0,2 1,2 2,2 2,1 2,0');
  x.act(2, 1, 0); x.act(2, 1, 1); x.act(2, 1, 2); x.act(1);
  assert.equal(x.is(1), false);
  x.act(4, 5, 5); x.act(1);
  assert.equal(x.is(1), false);
});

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

test('Bullet: spread of the direction and vertical pull (smoke of Samhain)', () => {
  const B = DRAW_EXTENSIONS.bullet;
  const data = new Uint8Array(308), v = new DataView(data.buffer);
  v.setInt16(270, 1500, true); v.setInt16(276, 70, true); v.setInt16(284, 200, true); v.setInt16(294, 75, true);
  const inst = {};
  B.create(inst, new ByteReader(data));
  const draws = [0, 0.5, 1];
  const interp = { expr: (e, i) => e.args[i], positions: () => [{ x: 0, y: 0 }], random: () => draws.shift() };
  B.actions[22].executeInstance(interp, { args: [-30], params: [] }, inst);
  for (let i = 0; i < 3; i++) B.actions[1].executeInstance(interp, { args: [0, -900], params: [] }, inst);
  const angles = inst.ext.list.map((p) => Math.round((Math.atan2(p.dy, p.dx) * 180) / Math.PI));
  assert.deepEqual(angles, [97, 90, 83]); // -90 points down
  const y = [];
  for (let t = 0; t < 70; t++) { B.actions[0].executeInstance(interp, { args: [], params: [] }, inst); y.push(inst.ext.list[1].y); }
  assert.ok(Math.max(...y) > 13 && Math.max(...y) < 21, 'turns below the start'); // original: about 18
  assert.ok(y.at(-1) < -50, 'rises');
});

test('PlatSwing and "move": values measured in Arvoesine and Modarchive Story II', () => {
  const swing = DATA_EXTENSIONS.platswing, inst = {};
  const data = new Uint8Array(80); data.set([0x35, 0x35], 8);
  swing.create(inst, new ByteReader(data));
  const angle = () => swing.expressions[5]({ args: () => [0] }, [], null, inst);
  swing.update(inst);
  assert.equal(angle(), 55); // does not move before action 9
  swing.actions[9].executeInstance({}, { params: [] }, inst);
  for (let t = 0; t < 68; t++) swing.update(inst);
  assert.ok(angle() < -54.9);
  for (let t = 0; t < 69; t++) swing.update(inst);
  assert.ok(angle() > 54.9);
  assert.equal(DATA_EXTENSIONS.move.expressions[7]({ args: () => [] }, [], null, { ext: { angle: 270 } }), 270);
});

test('The Games Factory: ink effect and strength in percent', () => {
  const head = (effect, percent) => { const h = new Uint8Array(68); h[0x27] = effect; h[0x3c] = percent; return readInk(h); };
  assert.deepEqual(head(0, 50), { inkEffect: 0, inkEffectValue: 0 });
  assert.deepEqual(head(8, 50), { inkEffect: 1, inkEffectValue: 64 });
  assert.deepEqual(head(8, 100), { inkEffect: 1, inkEffectValue: 128 });
  assert.deepEqual(head(24, 0), { inkEffect: 5, inkEffectValue: 0 });
  assert.equal(head(1, 50).inkEffect, 0);
});

test('Klik & Play to Click & Create: condition -32 compares the animation picture, -2 counts objects', () => {
  // one group (10-byte head) with one condition of an Active and no action
  const group = (num) => {
    const d = new Uint8Array(24); const v = new DataView(d.buffer);
    v.setInt16(0, -24, true); d[2] = 1;
    v.setUint16(10, 14, true); v.setInt8(12, 2); v.setInt8(13, num);
    return d;
  };
  const num = (n) => convertOldEvents(group(n), { flavor: 'knp', raw: true }).groups[0].conditions[0].num;
  assert.equal(num(-32), -1);
  assert.equal(num(-2), -32);
  assert.equal(num(-3), -33);
});

test('MMF 1 and Fusion, colour mode 6: 15/16-bit screen only when the resolution changes', () => {
  assert.equal(screenBits(6, false), 0);     // Mina of the Pirates, Frikik: 248 stays
  assert.equal(screenBits(4, true, 105), 0); // The Speed Engine
  assert.equal(screenBits(4, true), 0);      // Bernard & Hank (Fusion 2)
  assert.equal(screenBits(4, true, 98), 16); // Puzz Power, Fireworks II
  assert.equal(screenBits(6, true, 98), 16); // Eternal Daughter
  assert.equal(screenBits(6, true, 112), 16); // Streambolt
  assert.equal(screenBits(6, true, 116), 15); // Commando
  assert.equal(screenBits(6, true), 16);     // Battleblade 2 (Fusion 2)
  const shown = (bits) => { const p = new Uint8Array([248, 248, 192, 255, 248, 192, 32, 255, 9, 9, 9, 0]); imageToScreen(p, bits); return [...p]; };
  assert.deepEqual(shown(16), [255, 251, 198, 255, 255, 195, 33, 255, 9, 9, 9, 0]);
  assert.deepEqual(shown(15), [255, 255, 198, 255, 255, 198, 33, 255, 9, 9, 9, 0]);
  const res = (a, b) => new Uint8Array([1, 0xbd, 0, 0xbd, 4, 0xef, 0xfe, 0, 0, 1, 0, 5, 0, 2, 0, a, 0, b, 0]);
  assert.equal(exeBuild(res(105, 0)), 105);
  assert.equal(exeBuild(res(0, 116)), 116);
  assert.equal(exeBuild(new Uint8Array(40)), 0);
});

test('KCMCI: MIDI position in song pointers (sixteenth notes), on request in ms', () => {
  // one track, 480 ticks per quarter, 150 bpm, then 75 bpm after 4 quarters; ends after 8
  const track = [0, 0xff, 0x51, 3, 0x06, 0x1a, 0x80, 0x8f, 0x00, 0xff, 0x51, 3, 0x0c, 0x35, 0x00, 0x8f, 0x00, 0xff, 0x2f, 0];
  const mid = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
  const rt = { tickCount: 0, frameRate: 50, vfs: { read: () => mid }, audio: { playMusic() {}, stopMusic() {} } };
  const inst = {};
  const ask = (item) => { mciCommand(rt, inst, `status bgm ${item}`); return inst.mci.result; };
  mciCommand(rt, inst, 'open a.mid alias bgm');
  assert.equal(ask('length'), '32');
  mciCommand(rt, inst, 'play bgm');
  rt.tickCount = 50; assert.equal(ask('position'), '10');  // 1 s at 150 bpm
  rt.tickCount = 120; assert.equal(ask('position'), '20'); // 1.6 s, then 0.8 s at 75 bpm
  mciCommand(rt, inst, 'set bgm time format milliseconds');
  assert.equal(ask('position'), '2400');
  assert.equal(ask('length'), '4800');
});

test('256 colours: AND, OR and XOR combine palette numbers', () => {
  const grey = (v) => ({ r: v, g: v, b: v });
  const pal = distinctPalette(Array.from({ length: 256 }, (_, i) => grey([0, 191].includes(i) ? 0 : i)));
  assert.equal(new Set(pal.map((c) => `${c.r},${c.g},${c.b}`)).size, 256);
  assert.ok(pal[191].r + pal[191].g + pal[191].b <= 1); // still black
  const px = (i) => [pal[i].r, pal[i].g, pal[i].b, 255];
  const ink = (effect, a, b) => { const to = new Uint8Array(px(a)); paletteInk(effect, pal, to, new Uint8Array(px(b))); return pal.findIndex((c) => c.r === to[0] && c.g === to[1] && c.b === to[2]); };
  assert.equal(ink(4, 0b10100101, 0b11001111), 0b10000101);
  assert.equal(ink(5, 191, 15), 191);
  assert.equal(ink(5, 0, 15), 15);
  assert.equal(ink(3, 0b1100, 0b1010), 0b0110);
  const to = new Uint8Array(px(9)); paletteInk(4, pal, to, new Uint8Array([1, 1, 1, 0]));
  assert.deepEqual([...to], px(9));
});

test('more colours: AND, OR and XOR combine the bits of the colour values', () => {
  const ink = (effect, to, from) => { const t = new Uint8ClampedArray(to); colourInk(effect, t, new Uint8ClampedArray(from)); return [...t]; };
  assert.deepEqual(ink(5, [0x12, 0x80, 0, 255], [0x21, 0x88, 7, 255]), [0x33, 0x88, 7, 255]);
  assert.deepEqual(ink(4, [255, 255, 255, 255], [247, 0, 1, 255]), [247, 0, 1, 255]);
  assert.deepEqual(ink(3, [0xf0, 0xff, 5, 255], [0x3c, 0xff, 0, 255]), [0xcc, 0, 5, 255]);
  assert.deepEqual(ink(5, [1, 2, 3, 255], [255, 255, 255, 0]), [1, 2, 3, 255]);
  assert.equal(onlyFullValues([255, 0, 255, 255, 9, 9, 9, 0]), true);
  assert.equal(onlyFullValues([254, 0, 255, 255]), false);
});

test('objects that do not follow the playfield move with the window', () => {
  const inst = (fixed) => ({ x: 160, y: 120, item: { properties: { flags: { ScrollingIndependant: fixed } } }, setPosition(x, y) { this.x = x; this.y = y; } });
  const state = { instances: [inst(true), inst(false)] };
  const at = () => state.instances.map((i) => [i.x, i.y]);
  const scroll = (x, y) => FrameState.prototype.scrolledTo.call(state, x, y);
  scroll(360, 0); assert.deepEqual(at(), [[520, 120], [160, 120]]);
  scroll(360, 0); assert.deepEqual(at(), [[520, 120], [160, 120]]);
  scroll(100, 50); assert.deepEqual(at(), [[260, 170], [160, 120]]);
});

test('an object with nothing but Appearing and Disappearing goes by itself', () => {
  const only = (...list) => Instance.prototype.onlyAppears.call({ animations: new Map(list.map((i) => [i, { directions: [{ frames: [1] }] }])) });
  assert.equal(only(3, 4), true);   // the birds of Ancient Sword
  assert.equal(only(3), false);
  assert.equal(only(0, 3, 4), false);
});

test('Fusion 2: animation directions keep their number', () => {
  // directions 0, 8, 16, 24 with one picture each (100 + number)
  const d = new Uint8Array(64 + 4 * 10); const v = new DataView(d.buffer);
  [0, 8, 16, 24].forEach((dir, k) => {
    const at = 64 + 10 * k;
    v.setInt16(2 * dir, at, true); v.setUint16(at + 6, 1, true); v.setInt16(at + 8, 100 + dir, true);
  });
  const anim = readAnimation(new ByteReader(d), 0);
  assert.equal(anim.directions.length, 32);
  const shown = (dir) => (anim.directions[dir] || Instance.prototype.closestDirection.call({}, anim, dir)).frames[0];
  assert.deepEqual([0, 8, 16, 24, 17, 7].map(shown), [100, 108, 116, 124, 116, 108]);
});

test('global objects hand their state to the next frame', () => {
  const obj = (name, isGlobal, more) => ({ objectType: 7, handle: 1, item: { name, flags: { Global: isGlobal } }, values: [0], strings: [''], flags: [false], ...more });
  const frame = (...lists) => ({ byHandle: new Map(lists.map((l, i) => [i, l])) });
  const rt = Object.assign(Object.create(RuntimeCore.prototype), { game: {} });
  rt.resetGlobals();
  rt.frameState = frame([obj('a', true, { values: [5], counterValue: 7 }), obj('a', true, { values: [6] })], [obj('b', false, { values: [9] })]);
  rt.saveGlobalObjects();
  rt.frameState = frame([obj('x', true)]); // a frame without the object leaves the state alone
  rt.saveGlobalObjects();
  const next = [obj('a', true), obj('a', true), obj('a', true)], other = obj('b', false);
  rt.frameState = frame(next, [other]);
  rt.restoreGlobalObjects();
  assert.deepEqual(next.map((i) => i.values[0]), [5, 6, 0]);
  assert.equal(next[0].counterValue, 7);
  assert.equal(other.values[0], 0);
  next[0].values[0] = 1; // a copy, not the stored list
  assert.equal(rt.globalObjects.get('7:a')[0].values[0], 5);
  rt.resetGlobals();
  assert.equal(rt.globalObjects.size, 0);
});

test('a resting mouse moves over the playfield when it scrolls', () => {
  const input = { windowX: 10, windowY: 20, toPlayfield: (x, y) => [x + 300, y + 40] };
  Input.prototype._placeMouse.call(input);
  assert.deepEqual([input.mouseX, input.mouseY], [310, 60]);
});

test('GetPix, Power, StringManip', () => {
  const data = new Uint8ClampedArray(2 * 2 * 4); data.set([10, 20, 30, 255], 4);
  const rt = { tickCount: 1, canvas: { width: 2, height: 2, getContext: () => ({ getImageData: () => ({ data }) }) } };
  const inst = {};
  DRAW_EXTENSIONS.getpix.create(inst, null, rt);
  assert.equal(rt.readsScreen, true);
  const get = (n, ...args) => DRAW_EXTENSIONS.getpix.expressions[n]({ args: () => args, interp: { rt } }, {}, {}, inst);
  assert.deepEqual([get(1, 1, 0), get(5, 1, 0), get(1, 5, 0)], [10 | (20 << 8) | (30 << 16), 10, 0]);
  assert.equal(extension(DATA_EXTENSIONS.power).get(0, 2, 5), 32);
  assert.equal(extension(DATA_EXTENSIONS.stringmanip).get(6, '#', 'ab#c#'), 3);
});

// three pictures of 2x1 points: colours 0/1, then 1/1, then 1/0; 100 ms each
function film() {
  const chunk = (type, ...body) => { const n = body.length + 6; return [n & 255, n >> 8, 0, 0, type, 0, ...body]; };
  const record = (...chunks) => { const b = chunks.flat(), n = b.length + 16; return [n & 255, n >> 8, 0, 0, 0xFA, 0xF1, chunks.length, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...b]; };
  const head = new Uint8Array(128); const v = new DataView(head.buffer);
  v.setUint16(4, 0xAF12, true); v.setUint16(6, 3, true); v.setUint16(8, 2, true); v.setUint16(10, 1, true); v.setUint32(16, 100, true); v.setUint32(80, 128, true);
  return Uint8Array.from([...head,
    ...record(chunk(4, 1, 0, 0, 2, 9, 9, 9, 200, 100, 50), chunk(15, 1, 0xFE, 0, 1)),
    ...record(chunk(7, 1, 0, 1, 0, 0, 1, 1, 1)), ...record(chunk(16, 1, 0)), ...record(chunk(13))]);
}

test('FLC: pictures, colour 0 transparent', () => {
  const f = decodeFlic(film(), { clear: true });
  assert.deepEqual([f.frames.length, f.delayMs], [3, 100]);
  assert.deepEqual(f.frames.map((p) => [...p.rgba]), [[9, 9, 9, 0, 200, 100, 50, 255], [200, 100, 50, 255, 200, 100, 50, 255], [200, 100, 50, 255, 9, 9, 9, 0]]);
});

test('KCFLX: play, pause, go to a picture, end, repeat', () => {
  const make = (options) => {
    const path = [...'C:\\x\\a.flc'].map((c) => c.charCodeAt(0));
    const data = Uint8Array.from([options, 0, 4, 0, ...path, 0, ...new Array(320).fill(0)]);
    const rt = { tickCount: 0, frameRate: 50, game: { isOld: 'mmf1' }, vfs: new VirtualFS(new Map([['movies/a.flc', film()]]), 'flc-test') };
    const inst = { x: 100, y: 50, objectType: 40 };
    const def = EXTENSIONS.kcflx;
    def.create(inst, new ByteReader(data), rt);
    const run = (n) => { for (let i = 0; i < n; i++) { rt.tickCount++; def.update(inst, rt); } return inst.flc.frame; };
    const act = (n, ...args) => def.actions[n].executeInstance({ rt, expr: (e, i) => e.args[i] }, { args }, inst);
    return { inst, run, act };
  };
  const a = make(0x88);
  assert.deepEqual([a.run(4), a.run(1), a.run(5), a.inst.flc.done], [0, 1, 2, false]);
  assert.deepEqual([a.run(20), a.inst.flc.done], [2, true]);
  a.act(7, 1); a.act(2);
  assert.equal(a.run(30), 0);
  a.act(3);
  assert.equal(a.run(5), 1);
  a.act(4, 20); // 20 ms per picture
  assert.equal(a.run(1), 2);
  const b = make(0xA8);
  assert.deepEqual([b.run(14), b.run(1), b.run(5)], [2, 0, 1]);
  const c = make(0x8C);
  assert.deepEqual([c.inst.x1, c.inst.x2, c.inst.y1], [99, 101, 49]);
});

test('move: gravity towards an object, thrown back by a surface', () => {
  const inst = {}; const def = DATA_EXTENSIONS.move; def.create(inst);
  const s = inst.ext; s.vx = 100; s.vy = -50; s.target = { x: 0, y: 0 };
  const run = (n, args = [], list = []) => def.actions[n].executeInstance({ expr: (e, i) => args[i], getInstances: () => list }, { params: [{ value: { objectInfo: 1 } }] }, inst);
  run(22, [270]); assert.deepEqual([Math.round(s.vx), Math.round(s.vy)], [-100, -50]);
  run(22, [0]); assert.deepEqual([Math.round(s.vx), Math.round(s.vy)], [-100, 50]);
  run(13, [], [{ x: 0, y: -10 }]); assert.equal(s.angle, 90);
});

test('layers with a scroll coefficient: backdrops and objects move by the rest', () => {
  const thing = (layer, flags = {}) => ({ x: 100, y: 365, layer, item: { properties: { obstacleType: 1, flags } }, setPosition(x, y) { this.x = x; this.y = y; } });
  const layer = (c, on = true) => ({ flags: { xCoefficient: on, yCoefficient: on }, xCoeff: c, yCoeff: c });
  const fs = new FrameState({ game: {} }, { layers: [layer(0.5), layer(1), layer(1.2), layer(0.3, false)], width: 5000, height: 1500 });
  fs.backdrops = [0, 1, 2, 3].map((l) => thing(l));
  fs.instances = [thing(0), thing(0, { ScrollingIndependant: true })];
  const before = fs.obstacles();
  fs.scrolledTo(11, 0); fs.scrolledTo(11, 901);
  assert.deepEqual(fs.backdrops.map((b) => [b.x, b.y]), [[106, 816], [100, 365], [98, 185], [100, 365]]);
  assert.deepEqual(fs.instances.map((i) => [i.x, i.y]), [[106, 816], [111, 1266]]);
  assert.notEqual(fs.obstacles(), before); // moved obstacles are sorted anew
  fs.scrolledTo(0, 0);
  assert.deepEqual(fs.backdrops.map((b) => [b.x, b.y]), Array(4).fill([100, 365]));
});

test('Encryption: every byte plus the key; popup menu: entries with sub-menus', () => {
  const vfs = new VirtualFS(new Map([['a.rep', textToBytes('\\usbkflupsjb^')]]), 'crypt-test');
  const def = EXTENSIONS.encryption;
  const run = (n, args) => def.actions[n].executeInstance({ rt: { vfs }, expr: (e, i) => args[i] }, {});
  run(1, ['a.rep', 1]); assert.equal(vfs.readText('a.rep'), '[trajektoria]');
  run(0, ['a.rep', 1]); assert.equal(vfs.readText('a.rep'), '\\usbkflupsjb^');
  const entry = (depth, sep, text) => `${String.fromCharCode(depth, sep)}\0\0\0\0${text}\0`;
  const data = `\0\0\0\0\x05\0\0\0${entry(0, 0, 'New')}${entry(1, 0, 'Level')}${entry(0, 1, '---')}${entry(0, 0, 'Save')}${entry(0, 0, 'Quit')}`;
  const inst = {}; EXTENSIONS.popupmenu.create(inst, new ByteReader(textToBytes(data)));
  assert.deepEqual(inst.ext.labels, ['Level', 'Save', 'Quit']);
  assert.deepEqual(inst.ext.items.map((i) => [i.text, i.n, i.children?.length]), [['New', undefined, 1], ['---', undefined, undefined], ['Save', 1, undefined], ['Quit', 2, undefined]]);
});

test('Flame: mean of the four neighbours, moved on, less the cooling at the source', () => {
  const heat = new Uint8Array(25); heat[1 * 5 + 2] = 200;
  const cold = flameStep(heat, 5, 5, 0, 1, (x, y) => (x === 1 && y === 1 ? 16 : 2)); // one point down
  const want = new Uint8Array(25);
  want[1 * 5 + 2] = 48; want[3 * 5 + 2] = 48; want[2 * 5 + 1] = 34; want[2 * 5 + 3] = 48;
  assert.deepEqual([...cold], [...want]);
  // object data of the first flame of Solar Rescue: 32 x 152, down, speed 1
  const data = Uint8Array.from('00000000200098001703ab02ac0200000000000000000000b400000001000000'.match(/../g), (h) => parseInt(h, 16));
  const inst = { x: 0, y: 0 };
  DRAW_EXTENSIONS.flame.create(inst, new ByteReader(data), { game: { images: new Map() } });
  assert.deepEqual([inst.ext.width, inst.ext.height, inst.ext.dx, inst.ext.dy].map((v) => v + 0), [32, 152, 0, 1]);
});

test('Mode7ex: rows of the picture as a floor, fog of the object, actions by number', () => {
  const rgba = new Uint8ClampedArray(200 * 200 * 4); // red = column, green = row
  for (let i = 0; i < 40000; i++) { rgba[i * 4] = i % 200; rgba[i * 4 + 1] = Math.floor(i / 200); rgba[i * 4 + 3] = 255; }
  const image = { width: 200, height: 200, rgba };
  const s = { width: 182, height: 65, value: 1000, fog: 0, colour: { r: 0, g: 255, b: 255 } };
  const p = mode7Pixels(s, image), at = (x, r) => [...p.subarray((r * 182 + x) * 4, (r * 182 + x) * 4 + 4)];
  assert.deepEqual(at(91, 49), [100, 180, 0, 255]); // middle; 2400 - 1000 / 50 = 2380
  assert.deepEqual(at(182 - 1, 49), [109, 180, 0, 255]); // 90 * 1000 / (182 * 50) = 9.9
  assert.deepEqual(at(0, 49), [90, 180, 0, 255]);
  const f = mode7Pixels({ ...s, fog: 1000 }, image);
  assert.deepEqual([...f.subarray(91 * 4, 92 * 4)], [0, 255, 255, 255]); // top row: fog only
  const data = new Uint8Array(80), v = new DataView(data.buffer);
  v.setUint16(0, 182, true); v.setUint16(2, 65, true); v.setUint32(52, 0xffff00, true); v.setInt32(56, 1000, true); v.setUint16(76, 608, true);
  const def = DRAW_EXTENSIONS.mode7ex, inst = { x: 0, y: 0, updateBoundingBox() {} };
  def.create(inst, new ByteReader(data));
  assert.deepEqual([inst.ext.width, inst.ext.height, inst.ext.fog, inst.ext.image, inst.ext.value], [182, 65, 1000, 608, 5000]);
  assert.deepEqual(inst.ext.colour, { r: 0, g: 255, b: 255 });
  def.actions[72].executeInstance({ expr: () => 0 }, {}, inst); // must not throw
  def.actions[11].executeInstance({ expr: () => 1234 }, {}, inst);
  assert.equal(inst.ext.value, 1234);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
