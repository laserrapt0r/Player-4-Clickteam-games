// Extension modules without a corpus game: stores, strings, loops, layers …
// (src/runtime/ext-data.js) on small stand-ins of the interpreter.
//
//   node test/ext-module.test.mjs

import { strict as assert } from 'node:assert';
import { EXTENSIONS } from '../src/runtime/extensions.js';
import { EventInterpreter } from '../src/runtime/events/interpreter.js';
import { parseRtf } from '../src/format/rtf.js';
import { Instance } from '../src/runtime/instance.js';
import { FrameState } from '../src/runtime/framestate.js';
import { md5 } from '../src/runtime/md5.js';
import { systemText, textInCharset } from '../src/runtime/render.js';
import { CONDITIONS } from '../src/runtime/events/conditions.js';
import { decodeBmp, encodeBmp } from '../src/runtime/bmp.js';

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}: ${e.stack || e.message}`); }
};

const files = new Map();
const rt = {
  game: { unicode: false, isOld: null }, extGlobals: new Map(), frameRate: 50, time: 0,
  vfs: {
    read: (n) => files.get(n) ?? null,
    readText: (n) => files.get(n) ?? '',
    write: (n, d) => { files.set(n, d); return true; },
  },
};
const COMPARE = [(a, b) => a === b, (a, b) => a !== b, (a, b) => a <= b, (a, b) => a < b, (a, b) => a >= b, (a, b) => a > b];
const interp = {
  rt, conditionsByName: new Map(), expr: (e, i) => e.args[i],
  cmp: (e, a, b) => COMPARE[e.comparison ?? 0](a, b),
};
// EDITDATA reader
function reader(bytes = []) {
  const u = new Uint8Array(bytes); const dv = new DataView(u.buffer); let o = 0;
  return {
    i32: () => { o += 4; return dv.getInt32(o - 4, true); }, u32: () => { o += 4; return dv.getUint32(o - 4, true); },
    i16: () => { o += 2; return dv.getInt16(o - 2, true); }, u16: () => { o += 2; return dv.getUint16(o - 2, true); },
    byte: () => dv.getUint8(o++), skip: (n) => { o += n; }, tell: () => o, size: u.length,
    string: () => { let s = ''; while (u[o]) s += String.fromCharCode(u[o++]); return s; },
  };
}
const i32s = (...v) => [...new Uint8Array(new Int32Array(v).buffer)];
function make(name, bytes = [], item = name) {
  const def = EXTENSIONS[name];
  assert.ok(def, `${name} fehlt`);
  const inst = { item: { name: item }, objectType: 32, extDef: def };
  def.create(inst, reader(bytes), rt);
  return {
    inst,
    act: (n, ...args) => { assert.ok(def.actions[n], `${name}: Aktion ${n}`); def.actions[n].executeInstance(interp, { args, params: [], state: {} }, inst); },
    cond: (n, args = [], comparison = 0) => def.conditions[n].checkInstance(interp, { args, comparison, state: {} }, inst),
    expr: (n, ...args) => def.expressions[n]({ args: () => args, interp }, {}, {}, inst),
  };
}

test('kcarray: Zellen, Basis 1, Vergrößern, Datei hin und zurück', () => {
  const a = make('kcarray', i32s(4, 3, 1, 1 | 4));
  a.act(14, 42, 2, 3); // Wert, X, Y
  assert.equal(a.expr(6, 2, 3), 42);
  assert.equal(a.expr(6, 1, 1), 0);
  assert.equal(a.expr(0), 2);
  a.act(13, 7, 9);
  assert.equal(a.expr(11), 9);
  a.act(11, 'feld.arr');
  const b = make('kcarray', i32s(1, 1, 1, 1 | 4));
  b.act(9, 'feld.arr');
  assert.deepEqual([b.expr(11), b.expr(12), b.expr(6, 2, 3), b.expr(5, 9)], [9, 3, 42, 7]);
  const t = make('kcarray', i32s(3, 1, 1, 2));
  t.act(16, 'Grüße', 1);
  t.act(11, 'text.arr');
  const u = make('kcarray', i32s(1, 1, 1, 2));
  u.act(9, 'text.arr');
  assert.equal(u.expr(8, 1), 'Grüße');
  files.set('kaputt.arr', new Uint8Array([67, 78, 67]));
  u.act(9, 'kaputt.arr');
  assert.equal(u.expr(8, 1), 'Grüße', 'unlesbare Datei ändert nichts');
});

test('globale Felder teilen ihren Inhalt über den Objektnamen', () => {
  const a = make('kcarray', i32s(2, 2, 1, 1 | 8), 'Karte');
  a.act(13, 5, 1);
  assert.equal(make('kcarray', i32s(2, 2, 1, 1 | 8), 'Karte').expr(5, 1), 5);
  assert.equal(make('kcarray', i32s(2, 2, 1, 1 | 8), 'Andere').expr(5, 1), 0);
});

test('1000 globale Werte: setzen, rechnen, vergleichen', () => {
  const g = make('kc1000gv');
  g.act(0, 17, 5); g.act(1, 17, 3); g.act(2, 17, 1);
  assert.equal(g.expr(0, 17), 7);
  assert.equal(g.expr(0, 18), 0);
  assert.equal(g.cond(0, [17, 7]), true);
  assert.equal(g.cond(0, [17, 7], 5), false);
  g.act(3);
  assert.equal(g.expr(0, 17), 0);
});

test('AssArray: Werte und Texte nach Namen', () => {
  const a = make('assarray', [0, 0, 0, 0, 0, 0, 0, 0, 0]);
  a.act(0, 'Leben', 3); a.act(1, 'Leben', 'drei'); a.act(28, 'Leben', 2);
  assert.deepEqual([a.expr(0, 'Leben'), a.expr(1, 'Leben'), a.expr(0, 'x'), a.expr(1, 'x')], [5, 'drei', 0, '']);
  assert.equal(a.cond(0, ['Leben']), true);
  a.act(2, 'Leben');
  assert.equal(a.cond(0, ['Leben']), false);
});

test('parser: Teile, Listen, Ersetzen, MD5', () => {
  const p = make('parser', [0, 0, 0, 0, ...new TextEncoder().encode('a,b;;c'), 0]);
  p.act(6, ','); p.act(6, ';');
  assert.deepEqual([p.expr(0), p.expr(1), p.expr(27), p.expr(29, 3), p.expr(29, 9)], ['a,b;;c', 6, 3, 'c', '']);
  p.act(0, 'banane');
  assert.deepEqual([p.expr(2, 3), p.expr(3, 2), p.expr(4, 1, 3), p.expr(5, 'an'), p.expr(6, 'an', 2), p.expr(6, 'x', 1)], ['ban', 'ne', 'ana', 2, 3, -1]);
  assert.equal(p.expr(10, 'an', '-'), 'b--e');
  p.act(0, 'abc');
  assert.equal(p.expr(41), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(md5(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5('a'.repeat(64)), '014842d480b571495a4a0363793f7367');
});

test('Winkel: 0 = rechts, gegen den Uhrzeiger', () => {
  const a = make('anglecalc');
  assert.equal(a.expr(0, 0, 0, 10, 0), 0);
  const up = a.expr(0, 0, 0, 0, -10), down = a.expr(0, 0, 0, 0, 10);
  assert.equal((((up - down) % 360) + 360) % 360, 180);
});

test('move: Fallkurve wie am Original gemessen', () => {
  const m = make('move');
  const ball = { x: 305, y: 0, setPosition(x, y) { this.x = x; this.y = y; } };
  interp.getInstances = () => [ball];
  m.act(2, 0); m.act(9, 800); m.act(3, 2000); m.act(4, 270);
  const steps = [];
  for (let i = 0; i < 90; i++) { const y = ball.y; m.inst.extDef.update(m.inst); steps.push(ball.y - y); }
  // The Modarchive Story II under Wine: +0.2 pixels per tick up to 8.2
  assert.equal(steps.slice(0, 40).reduce((a, b) => a + b), 164);
  assert.deepEqual(steps.slice(60, 70).sort(), [8, 8, 8, 8, 8, 8, 8, 8, 9, 9]);
  assert.equal(ball.x, 305);
  assert.deepEqual([m.expr(0), m.expr(4)], [270, 0]);
  m.act(20); const y = ball.y; m.inst.extDef.update(m.inst);
  assert.equal(ball.y, y, 'angehalten');
  m.act(21); m.act(10, 0); m.act(11, -800); m.act(3, 0); m.inst.extDef.update(m.inst);
  assert.equal(ball.y, y - 8, 'nach oben');
});

test('Gruppen mit gleicher Nummer: der Zeiger entscheidet', () => {
  const list = [{ index: 9 }, { index: 222 }];
  const ip = Object.assign(Object.create(EventInterpreter.prototype), { containersById: new Map([[2, list], [3, [{ index: 5 }]]]) });
  const find = (from, pointer, id = 2) => ip.containerForPointer({ group: { index: from }, params: [{ value: { id, pointer } }] })?.index;
  assert.equal(find(4, 346), 9);
  assert.equal(find(17, -1176), 9);
  assert.equal(find(100, 50), 222);
  assert.equal(find(100, 50, 3), 5);
  assert.equal(find(1, 5, 77), undefined);
});

test('Farbe ersetzen, Text als Zahl', () => {
  const game = { images: new Map([[7, { width: 2, height: 1, rgba: new Uint8Array([255, 0, 0, 255, 0, 0, 0, 0]) }]]) };
  const inst = Object.create(Instance.prototype);
  Object.assign(inst, { rt: { game, recolored: new Map([[3, [[0xff0000, 0x0000ff]]]]) }, handle: 3, frameIndex: 0, currentDir: { frames: [7] } });
  assert.deepEqual([...inst.currentImage().rgba], [0, 0, 255, 255, 0, 0, 0, 0]);
  assert.equal(inst.currentImageHandle, inst.currentImageHandle);
  inst.rt.recolored = null;
  assert.equal(inst.currentImageHandle, 7);
});

test('RTF: Schriften, Farben, Ausrichtung, Sonderzeichen', () => {
  const p = parseRtf('{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0\\froman Times New Roman;}{\\f1\\fnil Arial;}}{\\colortbl;\\red0\\green0\\blue255;}'
    + '{\\*\\generator x;}\\pard\\qc\\f1\\fs28\\cf1\\b Gr\\\'fc\\\'dfe\\b0  \\u8364?\\par\r\n\\pard rechts\\{\\}\\par}');
  assert.equal(p.length, 2);
  assert.equal(p[0].align, 'center');
  assert.deepEqual(p[0].runs.map((r) => [r.text, r.face, r.size, r.bold, r.color.b]), [['Grüße', 'Arial', 28, true, 255], [' €', 'Arial', 28, false, 255]]);
  assert.deepEqual([p[1].align, p[1].runs[0].text], ['left', 'rechts{}']);
  parseRtf('{\\rtf1 {\\fonttbl'); parseRtf('}}}\\'); parseRtf('');
});

test('BMP: schreiben und lesen', () => {
  const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 1, 2, 3, 255, 9, 8, 7, 255, 250, 251, 252, 255]);
  const r = decodeBmp(encodeBmp(3, 2, data));
  assert.deepEqual([r.width, r.height], [3, 2]);
  assert.deepEqual([...(r.rgba ?? r.data)], [...data]);
  let bad;
  try { bad = decodeBmp(new Uint8Array([66, 77, 1, 2])); } catch { bad = null; }
  assert.ok(!bad, 'abgeschnittene Datei');
});

test('Position: unendlich und NaN werden zur kleinsten Ganzzahl', () => {
  const inst = Object.create(Instance.prototype);
  inst.updateBoundingBox = () => {};
  inst.setPosition(Math.log10(0), NaN);
  assert.deepEqual([inst.x, inst.y], [-2147483648, -2147483648]);
  inst.setPosition(1.5, -3);
  assert.deepEqual([inst.x, inst.y], [1.5, -3]);
});

test('Texte im Zeichensatz der Schrift', () => {
  assert.equal(textInCharset('Rozdzielczo\x9c\xe6', 238), 'Rozdzielczość');
  assert.equal(textInCharset('Gr\xfc\xdfe', 0), 'Grüße');
  assert.equal(textInCharset('\x84a\x93', 1), '„a“');
  assert.equal(textInCharset('Größe Ω', 238), 'Größe Ω'); // already Unicode
  assert.equal(textInCharset('\xe6', undefined), '\xe6');
  // texts without a font (message boxes, menus): the character set of the game's fonts
  const bank = (...sets) => ({ fontBank: new Map(sets.map((charSet, i) => [i, { charSet }])) });
  assert.equal(systemText(bank(0, 238, 0), 'wyj\x9c\xe6'), 'wyjść');
  assert.equal(systemText(bank(0, 0), '\x84Gr\xfc\xdfe\x93'), '„Grüße“');
  assert.equal(systemText({ ...bank(238), unicode: true }, '\xe6'), '\xe6');
});

test('Frame-Beginn weiter hinten in der Zeile: nur im ersten Takt', () => {
  assert.equal(CONDITIONS.StartOfFrame.check({ loopCount: 1 }), true);
  assert.equal(CONDITIONS.StartOfFrame.check({ loopCount: 50 }), false);
});

test('RGBA-Effekt: Deckkraft aus dem obersten Byte', () => {
  const at = (inkEffect, blend) => new Instance({ game: {} }, { handle: 1, objectType: 2, inkEffect, blend, properties: {} }, 0, 0).alpha;
  assert.equal(at(0x1000, 0), 0);
  assert.equal(at(0x1000, 155), 155);
  assert.equal(at(9, 0), undefined);
});

test('Hindernisse in der Nähe: Raster findet dasselbe wie alle Boxen', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const fs = new FrameState({ game: {} }, { width: 2000, height: 1000 });
  for (let i = 0; i < 300; i++) {
    const x1 = rnd(2400) - 200, y1 = rnd(1200) - 100;
    fs.backdrops.push({ id: i, item: { properties: { obstacleType: 1 } }, x1, y1, x2: x1 + 1 + rnd(300), y2: y1 + 1 + rnd(90) });
  }
  const touches = (b, x1, y1, x2, y2) => b.x1 < x2 && b.x2 > x1 && b.y1 < y2 && b.y2 > y1;
  for (let k = 0; k < 500; k++) {
    const x1 = rnd(2600) - 300 + 0.5, y1 = rnd(1300) - 150, x2 = x1 + rnd(200), y2 = y1 + rnd(200);
    const near = fs.obstaclesNear(x1, y1, x2, y2);
    assert.deepEqual(near.filter((b) => touches(b, x1, y1, x2, y2)).map((b) => b.id),
      fs.backdrops.filter((b) => touches(b, x1, y1, x2, y2)).map((b) => b.id));
  }
});

test('alle Erweiterungen: Aufbau der Tabellen', () => {
  for (const [name, def] of Object.entries(EXTENSIONS)) {
    assert.equal(name, name.toLowerCase());
    for (const c of Object.values(def.conditions ?? {})) assert.ok(c.check || c.checkInstance, `${name}: Bedingung`);
    for (const a of Object.values(def.actions ?? {})) assert.ok(a.execute || a.executeInstance, `${name}: Aktion`);
    for (const x of Object.values(def.expressions ?? {})) assert.equal(typeof x, 'function', `${name}: Ausdruck`);
  }
});

process.exit(failures ? 1 : 0);
