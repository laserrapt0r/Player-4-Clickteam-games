// Extensions without a picture of their own: fast loops (kcfloop), number
// and text stores (kcarray, kcstore, gstorex, 1000 Global Values, AssArray,
// darray, garray), path finding, strings (parser, StringManip), clock, trigonometry (kcamath,
// AdvDir), layers, keyboard/joystick, "Platform movement", pause (TimeX).
//
// Sources: names and numbers of the actions, conditions and expressions
// from anaconda (mmfparser/player/extensions/*.py) and Chowdren
// (chowdren/writers/extensions/*.py); where neither knows an entry it is
// derived from the way the games use it (noted at the entry). Indices are
// extension-local as in extensions.js. All code here is written for this
// player.

import { ByteReader } from '../format/bytereader.js';
import { APP_DRIVE, APP_DIR, bytesToText, textToBytes } from './vfs.js';
import { t } from '../i18n.js';
import { md5 } from './md5.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = (v) => Math.trunc(num(v));

// short forms: act((inst, arg, interp, e) => …), cond(…), expr(n, (inst, a, ev) => …)
export const act = (fn) => ({ executeInstance(interp, e, inst) { fn(inst, (i) => interp.expr(e, i), interp, e); } });
export const cond = (fn) => ({ poll: true, checkInstance: (interp, e, inst) => !!fn(inst, (i) => interp.expr(e, i), interp, e) });
export const expr = (n, fn) => (ev, st, tok, inst) => { const a = n ? ev.args(st, n) : []; return inst ? fn(inst, a, ev) : 0; };
export const nothing = { executeInstance() {} };

// condition that the extension itself triggers, once per call of fireExt
// (`payload` is handed to `match`); as a further condition of an event it
// is answered by `match` with the last payload
export function eventCondition(match = () => true) {
  return {
    checkInstance(interp, e, inst) {
      if (e.triggered) {
        const p = e.state.payload; // (stays for further instances)
        if (p === undefined || (p.inst && p.inst !== inst)) return false;
        inst.ext.payload = p;
        return !!match(inst, p, (i) => interp.expr(e, i), interp);
      }
      return inst.ext.payload !== undefined && !!match(inst, inst.ext.payload, (i) => interp.expr(e, i), interp);
    },
  };
}
export function fireExt(rt, inst, num, payload = true) {
  const ev = rt.events;
  for (const e of ev?.conditionsByName.get(`ext:${inst.objectType}:${num}`) || []) {
    if (e.triggered) ev.generateFor(e, payload);
  }
}

// ------------------------------------------------------- kcfloop / gffloop
// 30 numbered loops: start(slot, count), stop(slot); "on loop" runs its
// event once per round; the position keeps its last value.
const LOOP_SLOTS = 30;
const FastLoops = {
  create(inst) { inst.ext = { loops: [] }; },
  conditions: {
    0: { // On loop (slot)
      checkInstance(interp, e, inst) {
        const slot = int(interp.expr(e, 0));
        if (e.triggered) {
          const p = e.state.payload; // (stays for further instances)
          return p !== undefined && p.slot === slot && p.inst === inst;
        }
        return !!inst.ext.loops[slot]?.running;
      },
    },
    1: { poll: true, checkInstance: (interp, e, inst) => interp.cmp(e, inst.ext.loops[int(interp.expr(e, 0))]?.index ?? 0, interp.expr(e, 1)) },
  },
  actions: {
    0: act((inst, a, interp) => runLoop(interp, inst, int(a(0)), int(a(1)))),
    1: act((inst, a) => { const l = inst.ext.loops[int(a(0))]; if (l) l.index = int(a(1)); }),
    2: act((inst, a) => { const l = inst.ext.loops[int(a(0))]; if (l) l.running = false; }),
  },
  expressions: {
    0: expr(1, (inst, [s]) => inst.ext.loops[int(s)]?.index ?? 0),
    1: expr(1, (inst, [s]) => inst.ext.loops[int(s)]?.count ?? 0),
  },
};

function runLoop(interp, inst, slot, count) {
  if (slot < 0 || slot >= LOOP_SLOTS || count <= 0) return;
  const loop = { index: 0, count, running: true };
  inst.ext.loops[slot] = loop;
  const conds = (interp.conditionsByName.get(`ext:${inst.objectType}:-81`) || []).filter((e) => e.triggered);
  interp.runRounds(loop, count, `slot ${slot}`, () => {
    for (const e of conds) {
      if (!loop.running) break;
      interp.generateFor(e, { slot, inst });
    }
  });
}

// ---------------------------------------------------------------- kcarray
// EDITDATA: i32 X, Y, Z size, u32 flags (1 numbers, 2 text, 4 base 1,
// 8 global). Global arrays share their contents by object name.
const ArrayObject = {
  create(inst, r, rt) {
    let size = [1, 1, 1], flags = 1;
    try { size = [r.i32(), r.i32(), r.i32()].map((v) => Math.max(1, v)); flags = r.i32(); } catch { /* short */ }
    const base = flags & 4 ? 1 : 0;
    const text = (flags & 2) !== 0;
    const fresh = () => ({ size, base, text, cells: new Map(), pos: [0, 0, 0] });
    inst.ext = flags & 8 ? sharedStore(rt, inst, 'array', fresh) : fresh();
  },
  conditions: {
    0: cond((inst) => inst.ext.pos[0] >= inst.ext.size[0] - 1),
    1: cond((inst) => inst.ext.pos[1] >= inst.ext.size[1] - 1),
    2: cond((inst) => inst.ext.pos[2] >= inst.ext.size[2] - 1),
  },
  actions: {
    0: act((inst, a) => { inst.ext.pos[0] = int(a(0)) - inst.ext.base; }),
    1: act((inst, a) => { inst.ext.pos[1] = int(a(0)) - inst.ext.base; }),
    2: act((inst, a) => { inst.ext.pos[2] = int(a(0)) - inst.ext.base; }),
    3: act((inst) => { inst.ext.pos[0]++; }),
    4: act((inst) => { inst.ext.pos[1]++; }),
    5: act((inst) => { inst.ext.pos[2]++; }),
    6: act((inst, a) => writeCell(inst.ext, inst.ext.pos, num(a(0)))),
    7: act((inst, a) => writeCell(inst.ext, inst.ext.pos, str(a(0)))),
    8: act((inst) => inst.ext.cells.clear()),
    9: act((inst, a, interp) => loadArray(interp.rt, inst.ext, str(a(0)))),
    11: act((inst, a, interp) => saveArray(interp.rt, inst.ext, str(a(0)))),
    13: act((inst, a) => writeCell(inst.ext, at(inst.ext, [a(1)]), num(a(0)))),
    14: act((inst, a) => writeCell(inst.ext, at(inst.ext, [a(1), a(2)]), num(a(0)))),
    15: act((inst, a) => writeCell(inst.ext, at(inst.ext, [a(1), a(2), a(3)]), num(a(0)))),
    16: act((inst, a) => writeCell(inst.ext, at(inst.ext, [a(1)]), str(a(0)))),
    17: act((inst, a) => writeCell(inst.ext, at(inst.ext, [a(1), a(2)]), str(a(0)))),
    18: act((inst, a) => writeCell(inst.ext, at(inst.ext, [a(1), a(2), a(3)]), str(a(0)))),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.pos[0] + inst.ext.base),
    1: expr(0, (inst) => inst.ext.pos[1] + inst.ext.base),
    2: expr(0, (inst) => inst.ext.pos[2] + inst.ext.base),
    3: expr(0, (inst) => num(readCell(inst.ext, inst.ext.pos))),
    4: expr(0, (inst) => str(readCell(inst.ext, inst.ext.pos))),
    5: expr(1, (inst, a) => num(readCell(inst.ext, at(inst.ext, a)))),
    6: expr(2, (inst, a) => num(readCell(inst.ext, at(inst.ext, a)))),
    7: expr(3, (inst, a) => num(readCell(inst.ext, at(inst.ext, a)))),
    8: expr(1, (inst, a) => str(readCell(inst.ext, at(inst.ext, a)))),
    9: expr(2, (inst, a) => str(readCell(inst.ext, at(inst.ext, a)))),
    10: expr(3, (inst, a) => str(readCell(inst.ext, at(inst.ext, a)))),
    11: expr(0, (inst) => inst.ext.size[0]),
    12: expr(0, (inst) => inst.ext.size[1]),
    13: expr(0, (inst) => inst.ext.size[2]),
  },
};

function sharedStore(rt, inst, kind, make) {
  const all = (rt.extGlobals ??= new Map());
  const key = `${kind}:${inst.item.name}`;
  if (!all.has(key)) all.set(key, make());
  return all.get(key);
}

const at = (s, list) => [0, 1, 2].map((i) => (i < list.length ? int(list[i]) - s.base : 0));
const readCell = (s, p) => s.cells.get(p.join()) ?? (s.text ? '' : 0);
// writing beyond the size enlarges the array
function writeCell(s, p, v) {
  if (p.some((x) => x < 0 || x > 0xffffff)) return;
  s.pos = p;
  s.size = s.size.map((n, i) => Math.max(n, p[i] + 1));
  s.cells.set(p.join(), v);
}

// Array files: "CNC ARRAY" header, two version words, X, Y, Z size, flags
// (1 numbers, 2 text), then the cells, X fastest; numbers i32, texts with an
// i32 length before them.
const ARRAY_MAGIC = 'CNC ARRAY';

function loadArray(rt, s, name) {
  const data = rt.vfs.read(name);
  if (!data) return;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const latin = (o, n) => { let x = ''; for (let i = 0; i < n; i++) x += String.fromCharCode(data[o + i]); return x; };
  if (data.length < 30 || latin(0, 9) !== ARRAY_MAGIC) return;
  let o = 10 + 4;
  const size = [0, 4, 8].map((d) => dv.getInt32(o + d, true));
  const flags = dv.getInt32(o + 12, true);
  o += 16;
  if (size.some((n) => n < 1 || n > 0xffffff) || size[0] * size[1] * size[2] > data.length) return;
  s.cells.clear();
  s.size = size;
  for (let z = 0; z < size[2]; z++) {
    for (let y = 0; y < size[1]; y++) {
      for (let x = 0; x < size[0]; x++) {
        if (o + 4 > data.length) return;
        const v = dv.getInt32(o, true);
        o += 4;
        if (flags & 2) {
          if (v < 0 || o + v > data.length) return;
          if (v) s.cells.set(`${x},${y},${z}`, latin(o, v));
          o += v;
        } else if (v) s.cells.set(`${x},${y},${z}`, v);
      }
    }
  }
}

function saveArray(rt, s, name) {
  const out = [];
  const i32 = (v) => out.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255);
  const text = (v) => { for (const c of str(v)) out.push(c.charCodeAt(0) & 255); };
  text(ARRAY_MAGIC); out.push(0);
  out.push(2, 0, 0, 0);
  s.size.forEach(i32);
  i32(s.text ? 2 : 1);
  for (let z = 0; z < s.size[2]; z++) {
    for (let y = 0; y < s.size[1]; y++) {
      for (let x = 0; x < s.size[0]; x++) {
        const v = s.cells.get(`${x},${y},${z}`);
        if (s.text) { i32(str(v).length); text(v); } else i32(int(v));
      }
    }
  }
  rt.vfs.write(name, new Uint8Array(out));
}

// ------------------------------- kcstore, gstorex, 1000 Global Values
// Numbered values and texts, kept for the whole game. Reading an unused
// place gives 0 or "". kcstore (derived: The Spirit Engine, Zenek Zombie,
// Solar Rescue): 0 set value, 1 set text (or number, by the parameter),
// 5 set text, 12 load, 13 save.
const storeOf = (rt, inst) => sharedStore(rt, inst, 'store', () => ({ values: new Map(), texts: new Map() }));
const setValue = act((inst, a) => inst.ext.values.set(int(a(0)), num(a(1))));
const setText = act((inst, a) => inst.ext.texts.set(int(a(0)), str(a(1))));
const addValue = act((inst, a) => { const k = int(a(0)); inst.ext.values.set(k, (inst.ext.values.get(k) ?? 0) + num(a(1))); });
const subValue = act((inst, a) => { const k = int(a(0)); inst.ext.values.set(k, (inst.ext.values.get(k) ?? 0) - num(a(1))); });
const compareStored = { poll: true, checkInstance: (interp, e, inst) => interp.cmp(e, inst.ext.values.get(int(interp.expr(e, 0))) ?? 0, interp.expr(e, 1)) };
const storedValue = expr(1, (inst, [k]) => inst.ext.values.get(int(k)) ?? 0);
const storedText = expr(1, (inst, [k]) => inst.ext.texts.get(int(k)) ?? '');

const DataStore = {
  create(inst, r, rt) { inst.ext = storeOf(rt, inst); },
  conditions: { 0: compareStored },
  actions: {
    0: setValue,
    1: { // number: add to the value; text: set the text
      executeInstance(interp, e, inst) {
        const k = int(interp.expr(e, 0)), v = interp.expr(e, 1);
        if (typeof v === 'string') inst.ext.texts.set(k, v);
        else inst.ext.values.set(k, (inst.ext.values.get(k) ?? 0) + num(v));
      },
    },
    2: subValue,
    5: setText,
    12: act((inst, a, interp) => {
      try {
        const d = JSON.parse(interp.rt.vfs.readText(str(a(0))) || 'null');
        if (d?.values) { inst.ext.values = new Map(d.values); inst.ext.texts = new Map(d.texts); }
      } catch { /* a file of the original program */ }
    }),
    13: act((inst, a, interp) => interp.rt.vfs.write(str(a(0)), JSON.stringify({ values: [...inst.ext.values], texts: [...inst.ext.texts] }))),
  },
  expressions: { 0: storedValue, 1: storedText },
};

const GlobalStore = {
  create(inst, r, rt) { inst.ext = storeOf(rt, inst); },
  conditions: { 0: compareStored },
  actions: { 0: setValue, 1: setText, 2: setText, 3: subValue },
  expressions: { 0: storedValue, 1: storedText, 2: storedText },
};

// 1000 Global Values: 0 set, 1 add, 2 subtract, 3 clear all
const ThousandValues = {
  create(inst, r, rt) { inst.ext = storeOf(rt, inst); },
  conditions: { 0: compareStored },
  actions: { 0: setValue, 1: addValue, 2: subValue, 3: act((inst) => inst.ext.values.clear()) },
  expressions: { 0: storedValue },
};

// --------------------------------------------------------------- AssArray
// "Associative array": values and texts by name. EDITDATA: u32, i16 width,
// i16 height, u8 global.
const AssArray = {
  create(inst, r, rt) {
    let global = false;
    try { r.skip(8); global = r.byte() !== 0; } catch { /* short */ }
    const fresh = () => ({ map: new Map() });
    inst.ext = global ? sharedStore(rt, inst, 'names', fresh) : fresh();
  },
  conditions: {
    0: cond((inst, a) => inst.ext.map.has(str(a(0)))),
    2: cond((inst) => inst.ext.map.size === 0), // derived (Mina of the Pirates)
  },
  actions: {
    0: act((inst, a) => { entryOf(inst, a(0)).n = num(a(1)); }),
    1: act((inst, a) => { entryOf(inst, a(0)).s = str(a(1)); }),
    2: act((inst, a) => inst.ext.map.delete(str(a(0)))),
    3: act((inst) => inst.ext.map.clear()),
    // the second parameter is the original's file option word
    8: act((inst, a, interp) => interp.rt.vfs.write(str(a(0)), JSON.stringify([...inst.ext.map]))),
    9: act((inst, a, interp) => {
      try { const d = JSON.parse(interp.rt.vfs.readText(str(a(0))) || 'null'); if (Array.isArray(d)) inst.ext.map = new Map(d); } catch { /* a file of the original program */ }
    }),
    24: nothing, 25: nothing, 26: nothing, 27: nothing,
    28: act((inst, a) => { entryOf(inst, a(0)).n += num(a(1)); }),
    29: act((inst, a) => { entryOf(inst, a(0)).n -= num(a(1)); }),
  },
  expressions: {
    0: expr(1, (inst, [k]) => inst.ext.map.get(str(k))?.n ?? 0),
    1: expr(1, (inst, [k]) => inst.ext.map.get(str(k))?.s ?? ''),
    10: expr(1, (inst, [i]) => [...inst.ext.map.keys()][int(i)] ?? ''),
  },
};
function entryOf(inst, key) {
  const k = str(key);
  let x = inst.ext.map.get(k);
  if (!x) { x = { n: 0, s: '' }; inst.ext.map.set(k, x); }
  return x;
}

// ----------------------------------------------------------------- parser
// "String Parser": source text, substrings, list elements between
// delimiters. Positions are 0-based, elements and occurrences 1-based.
const EDITDATA_TEXT = 4; // i16 width, i16 height, then the source text
function splitList(text, delimiters) {
  const list = delimiters.filter(Boolean);
  if (!list.length) return [text];
  const out = [];
  let from = 0;
  for (let i = 0; i < text.length;) {
    const d = list.find((x) => text.startsWith(x, i));
    if (d) { out.push(text.slice(from, i)); i += d.length; from = i; } else i++;
  }
  out.push(text.slice(from));
  return out.filter((x) => x !== '');
}
function occurrences(text, part) {
  const out = [];
  if (!part) return out;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) out.push(i);
  return out;
}

const StringParser = {
  create(inst, r, rt) {
    let text = '';
    try { r.skip(EDITDATA_TEXT); text = r.string(!!rt.game.unicode); } catch { /* short */ }
    inst.ext = { text, delimiters: [] };
  },
  conditions: {},
  actions: {
    0: act((inst, a) => { inst.ext.text = str(a(0)); }),
    6: act((inst, a) => { inst.ext.delimiters.push(str(a(0))); }),
    11: act((inst, a) => { inst.ext.fallback = str(a(0)); }),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.text),
    1: expr(0, (inst) => inst.ext.text.length),
    2: expr(1, (inst, [n]) => inst.ext.text.slice(0, Math.max(0, int(n)))),
    3: expr(1, (inst, [n]) => (int(n) > 0 ? inst.ext.text.slice(-int(n)) : '')),
    4: expr(2, (inst, [i, n]) => inst.ext.text.substr(Math.max(0, int(i)), Math.max(0, int(n)))),
    5: expr(1, (inst, [p]) => occurrences(inst.ext.text, str(p)).length),
    6: expr(2, (inst, [p, n]) => occurrences(inst.ext.text, str(p))[int(n) - 1] ?? -1),
    10: expr(2, (inst, [a, b]) => (str(a) ? inst.ext.text.split(str(a)).join(str(b)) : inst.ext.text)),
    27: expr(0, (inst) => elements(inst).length),
    29: expr(1, (inst, [n]) => elements(inst)[int(n) - 1] ?? ''),
    41: expr(0, (inst) => md5(inst.ext.text)),
  },
};
const elements = (inst) => splitList(inst.ext.text, inst.ext.delimiters.length ? inst.ext.delimiters : [inst.ext.fallback]);

// StringManip (derived: Zenek Zombie "replace the name", Final Vision
// "'*' times length - 7" as a masked text length)
const StringManip = {
  create(inst) { inst.ext = {}; },
  conditions: { 9: cond((inst, a) => str(a(0)).includes(str(a(1)))) },
  actions: {},
  expressions: {
    // length of a text without the given sign: Final Vision types its texts
    // letter by letter up to this number (derived)
    6: expr(2, (inst, [sign, text]) => (str(sign) ? str(text).split(str(sign)).join('') : str(text)).length),
    19: expr(3, (inst, [text, a, b]) => (str(a) ? str(text).split(str(a)).join(str(b)) : str(text))),
  },
};

// ChangeAnim: speed of the animations of an object (Within a Deep Forest: a
// little different for every lava lake)
const AnimationSpeed = {
  create(inst) { inst.ext = {}; },
  conditions: {},
  actions: { 0: act((inst, a, interp, e) => { const v = int(a(1)); for (const o of objectsOf(interp, e, 0)) { o.speedForced = true; o.forcedSpeed = v; o.updateAnimSpeed(); } }) },
  expressions: {},
};

// Power (derived: The Elf Brothers, "25 * power(2, n - 1)")
const Power = { create(inst) { inst.ext = {}; }, conditions: {}, actions: {}, expressions: { 0: expr(2, (inst, [a, b]) => num(num(a) ** num(b))) } };

// MouseWheel (derived: DownCounter changes the weapon): 1 up, 2 down
const MouseWheel = {
  create(inst) { inst.ext = {}; },
  conditions: { 1: cond((inst, a, interp) => interp.rt.input.wheelUp), 2: cond((inst, a, interp) => interp.rt.input.wheelDown) },
  actions: {},
  expressions: {},
};

// ------------------------------------------------------------ TimeX
const TimeX = {
  create(inst) { inst.ext = { last: new Map(), key: null }; },
  conditions: {
    0: { // Every n ms
      poll: true,
      checkInstance(interp, e, inst) {
        const every = Math.max(1, num(interp.expr(e, 0)));
        const now = interp.rt.time * 1000;
        const last = e.state.last ?? 0;
        if (now < last) e.state.last = 0;
        if (now - last < every) return false;
        e.state.last = now;
        return true;
      },
    },
    10: cond((inst, a, interp) => interp.rt.paused),
    12: cond((inst, a, interp) => interp.rt.input.isDown(keyByName(a(0)))),
  },
  actions: {
    0: act((inst, a, interp) => { // pause for n ms
      const rt = interp.rt;
      rt.pauseTicks = Math.max(rt.pauseTicks || 0, Math.round((num(a(0)) * (rt.frameRate || 50)) / 1000));
    }),
    5: act((inst, a, interp) => { interp.rt.pause(inst.ext.key); }),
    6: act((inst, a) => { inst.ext.key = keyByName(a(0)) || null; }),
  },
  expressions: {},
};

// key names as the extensions write them ("escape", "f1", "P", "ctrl left")
const KEY_NAMES = {
  escape: 27, esc: 27, enter: 13, return: 13, space: 32, 'space bar': 32, spacebar: 32, tab: 9, backspace: 8, shift: 16,
  'left shift': 16, 'right shift': 16, ctrl: 17, control: 17, 'left ctrl': 17, 'right ctrl': 17, 'left control': 17, 'right control': 17,
  alt: 18, 'left alt': 18, 'right alt': 18, up: 38, down: 40, left: 37, right: 39, 'up arrow': 38, 'down arrow': 40,
  'left arrow': 37, 'right arrow': 39, insert: 45, ins: 45, delete: 46, del: 46, home: 36, end: 35, 'page up': 33, 'page down': 34,
  pageup: 33, pagedown: 34, pause: 19, 'caps lock': 20, '+': 107, '-': 109, '*': 106, '/': 111, ',': 188, '.': 190,
};
export function keyByName(name) {
  const n = str(name).trim().toLowerCase();
  if (KEY_NAMES[n]) return KEY_NAMES[n];
  const f = /^f(\d{1,2})$/.exec(n);
  if (f) return 111 + Number(f[1]);
  const p = /^(?:num(?:pad)?|keypad) ?(\d)$/.exec(n);
  if (p) return 96 + Number(p[1]);
  return /^[a-z0-9]$/.test(n) ? n.toUpperCase().charCodeAt(0) : 0;
}
export function keyName(vk) {
  if (vk >= 112 && vk <= 123) return `F${vk - 111}`;
  if ((vk >= 48 && vk <= 57) || (vk >= 65 && vk <= 90)) return String.fromCharCode(vk);
  if (vk >= 96 && vk <= 105) return `Num ${vk - 96}`;
  return Object.keys(KEY_NAMES).find((k) => KEY_NAMES[k] === vk) || '';
}

// ------------------------------------------------------------------ ctrlX
// Keyboard by key name; changes the player keys; "simulate key".
const CTRLX_PLAYER_KEYS = { 7: 'up', 8: 'down', 9: 'left', 10: 'right', 11: 'button1', 12: 'button2', 38: 'button3', 39: 'button4' };
const setPlayerKey = (name) => act((inst, a, interp) => {
  const player = interp.rt.players[int(a(0)) - 1];
  const vk = keyByName(a(1));
  if (player?.keys && vk) player.keys[name] = vk;
});
const pressSimulated = (toVk) => act((inst, a, interp) => simulate(interp.rt, toVk(a(0))));
const releaseSimulated = (toVk) => act((inst, a, interp) => interp.rt.input.releaseVk(toVk(a(0))));
function simulate(rt, vk) { if (vk > 0 && vk < 256) rt.input.pressVk(vk); }

const CtrlX = {
  create(inst) { inst.ext = {}; },
  conditions: {
    0: cond((inst, a, interp) => interp.rt.input.isDown(keyByName(a(0)))),
    1: cond((inst, a, interp) => interp.rt.input.wasPressed(keyByName(a(0)))),
    3: cond((inst, a, interp) => interp.rt.input.isDown(keyByName(a(0)))), // derived (Arvoesine, next to 0)
    4: cond((inst, a, interp) => interp.rt.input.down.size > 0),
    5: cond((inst, a, interp) => interp.rt.input.isDown(int(a(0)))),
    9: cond((inst, a, interp) => interp.rt.input.anyPressed),
  },
  actions: {
    ...Object.fromEntries(Object.entries(CTRLX_PLAYER_KEYS).map(([k, n]) => [k, setPlayerKey(n)])),
    // derived (Core of Innocence): 1–6 like 7–12 with a key code
    ...Object.fromEntries(['up', 'down', 'left', 'right', 'button1', 'button2'].map((n, i) => [i + 1, act((inst, a, interp) => {
      const player = interp.rt.players[int(a(0)) - 1];
      const vk = int(a(1));
      if (player?.keys && vk > 0 && vk < 256) player.keys[n] = vk;
    })])),
    40: act((inst, a, interp) => { const p = interp.rt.players[int(a(0)) - 1]; const vk = int(a(1)); if (p?.keys && vk > 0 && vk < 256) p.keys.button3 = vk; }),
    41: act((inst, a, interp) => { const p = interp.rt.players[int(a(0)) - 1]; const vk = int(a(1)); if (p?.keys && vk > 0 && vk < 256) p.keys.button4 = vk; }),
    15: nothing, 16: nothing, 23: nothing, 29: nothing, 32: nothing, // system keys, key state on/off
    30: pressSimulated(keyByName), 31: releaseSimulated(keyByName),
    33: pressSimulated(int), 34: releaseSimulated(int),
  },
  expressions: {
    0: expr(0, (inst, a, ev) => keyName(ev.interp.rt.input.lastKey)),
    1: expr(0, (inst, a, ev) => ev.interp.rt.input.lastKey),
    3: expr(1, (inst, [vk]) => keyName(int(vk))),
  },
};

// -------------------------------------------------------------- joystick
// Reads the browser's gamepads (1-based number; buttons 1-based).
function pad(n) {
  const pads = globalThis.navigator?.getGamepads ? navigator.getGamepads() : [];
  const p = pads[int(n) - 1];
  return p && p.connected ? p : null;
}
// 0 = none, 1 up, 2 up-right, 3 right … 8 up-left? The games compare with
// 0/1/2 (Mina, Core of Innocence): bits like the player controls (1 up,
// 2 down, 4 left, 8 right)
function padDirection(p) {
  if (!p) return 0;
  const b = (i) => !!p.buttons[i]?.pressed;
  const [x = 0, y = 0] = p.axes;
  return (b(12) || y < -0.5 ? 1 : 0) | (b(13) || y > 0.5 ? 2 : 0) | (b(14) || x < -0.5 ? 4 : 0) | (b(15) || x > 0.5 ? 8 : 0);
}
const down = (n, k) => !!pad(n)?.buttons[int(k) - 1]?.pressed;
const anyDown = (n) => !!pad(n)?.buttons.some((b) => b.pressed);
const edge = (get, wanted) => ({
  poll: true,
  checkInstance(interp, e) {
    const now = get(interp.expr(e, 0), interp.expr(e, 1));
    const before = e.state.padTick === interp.rt.tickCount - 1 ? e.state.pad : now && !wanted;
    e.state.pad = now;
    e.state.padTick = interp.rt.tickCount;
    return now === wanted && before === !wanted;
  },
});
const Joystick = {
  create(inst) { inst.ext = {}; },
  conditions: {
    0: cond((inst, a) => down(a(0), a(1))),
    1: cond((inst, a) => anyDown(a(0))),
    2: cond((inst, a) => !!pad(a(0))),
    4: edge(down, true),
    5: edge(down, true),
    6: edge(down, false),
    7: edge((n) => anyDown(n), true),
    17: cond((inst, a) => padDirection(pad(a(0))) === int(a(1))),
    27: { // direction changed
      poll: true,
      checkInstance(interp, e) {
        const d = padDirection(pad(interp.expr(e, 0)));
        const changed = d !== (e.state.dir ?? 0);
        e.state.dir = d;
        return changed;
      },
    },
  },
  actions: { 0: nothing, 1: nothing },
  expressions: {
    0: expr(1, (inst, [n]) => Math.round((pad(n)?.axes[0] ?? 0) * 1000)),
    1: expr(1, (inst, [n]) => Math.round((pad(n)?.axes[1] ?? 0) * 1000)),
    2: expr(1, (inst, [n]) => Math.round((pad(n)?.axes[2] ?? 0) * 1000)),
    22: expr(1, (inst, [n]) => 1 + (pad(n)?.buttons.findIndex((b) => b.pressed) ?? -1)), // number of the pressed button (settings of Arvoesine)
  },
};

// ----------------------------------------------------- directions, angles
const RAD = Math.PI / 180;
const wrap = (v, n) => ((v % n) + n) % n;
// mathematical angle in degrees (0 right, 90 up) between two points
const angleBetween = (x1, y1, x2, y2) => wrap(Math.atan2(num(y1) - num(y2), num(x2) - num(x1)) / RAD, 360);
const distance = (x1, y1, x2, y2) => Math.hypot(num(x2) - num(x1), num(y2) - num(y1));

function turnToward(from, to, step) {
  const diff = wrap(num(to) - num(from) + 180, 360) - 180;
  return wrap(Math.abs(diff) <= num(step) ? num(to) : num(from) + Math.sign(diff) * num(step), 360);
}

const AdvDir = {
  create(inst) { inst.ext = { nearest: [] }; },
  conditions: {
    0: { // distance of two positions
      poll: true,
      checkInstance(interp, e) {
        const p = interp.positions(e, e.params[0]?.value)[0];
        const q = interp.positions(e, e.params[1]?.value)[0];
        return !!p && !!q && interp.cmp(e, Math.trunc(distance(p.x, p.y, q.x, q.y)), interp.expr(e, 2));
      },
    },
  },
  actions: {
    1: { // find the nearest object to a position
      executeInstance(interp, e, inst) {
        const p = interp.positions(e, e.params[1]?.value)[0];
        const oi = e.params[0]?.value?.objectInfo;
        if (!p || oi === undefined) return;
        inst.ext.nearest = [...interp.getInstances(e, oi)].sort((a, b) => distance(a.x, a.y, p.x, p.y) - distance(b.x, b.y, p.x, p.y));
      },
    },
  },
  expressions: {
    0: expr(4, (inst, a) => Math.round(angleBetween(...a) / 11.25) % 32),
    1: expr(4, (inst, a) => angleBetween(...a)),
    2: expr(4, (inst, a) => Math.trunc(distance(...a))),
    4: expr(4, (inst, a) => Math.trunc(distance(...a))), // (derived: pull towards the mouse in Within a Deep Forest)
    5: expr(3, (inst, a) => turnToward(...a)),
    8: expr(1, (inst, [n]) => inst.ext.nearest[int(n)]?.id ?? 0),
  },
};

const AngleCalc = { create(inst) { inst.ext = {}; }, conditions: {}, actions: {}, expressions: { 0: expr(4, (inst, a) => Math.trunc(angleBetween(...a))) } };
const AngleC = { create(inst) { inst.ext = {}; }, conditions: {}, actions: {}, expressions: { 2: expr(4, (inst, a) => angleBetween(...a)) } };

// ------------------------------------------------------ kcamath / gfamath
// Trigonometry for products without fractions: results of sine/cosine are
// scaled by 1000 (Dark Wars: x = cos(angle) * speed / 1000), distances and
// angles too. "Precision" (action 0) changes the digits of the text form
// only, the games divide by the same 1000 whatever they set. Expressions 14
// and up refer to the point set by action 1 (object), which is the centre
// they measure from; with two arguments: the offsets from it.
const from = (inst, x, y) => { const o = inst.ext.origin; return o && !o.destroying ? [o.x, o.y, num(x), num(y)] : [0, 0, num(x), num(y)]; };
const AdvancedMath = {
  create(inst) { inst.ext = { origin: null, digits: 3 }; },
  conditions: {},
  actions: {
    0: act((inst, a) => { inst.ext.digits = int(a(0)); }),
    1: { executeInstance(interp, e, inst) { inst.ext.origin = interp.getInstances(e, e.params[0]?.value?.objectInfo)[0] || null; } },
  },
  expressions: {
    1: expr(1, (inst, [v]) => Math.abs(num(v))),
    7: expr(1, (inst, [v]) => Math.trunc(Math.sin(num(v) * RAD) * 1000)),
    8: expr(1, (inst, [v]) => Math.trunc(Math.cos(num(v) * RAD) * 1000)),
    14: expr(2, (inst, [x, y]) => Math.round(angleBetween(...from(inst, x, y)) / 11.25) % 32),
    15: expr(2, (inst, [x, y]) => Math.trunc(distance(0, 0, x, y) * 1000)),
    16: expr(2, (inst, [x, y]) => Math.trunc(distance(...from(inst, x, y)) * 1000)),
    17: expr(2, (inst, [x, y]) => Math.trunc(angleBetween(0, 0, x, y) * 1000)),
    18: expr(2, (inst, [x, y]) => Math.trunc(angleBetween(...from(inst, x, y)) * 1000)),
  },
};

// ---------------------------------------------------------------- kcclock
// Date and time of the computer. EDITDATA: i16 width, i16 height, 16
// colours, u16 type … (drawn by ext-draw.js)
const now = (fn) => expr(0, () => fn(new Date()));
export const clockExpressions = {
  0: now((d) => Math.trunc(d.getMilliseconds() / 10)),
  1: now((d) => d.getSeconds()),
  2: now((d) => d.getMinutes()),
  3: now((d) => d.getHours()),
  4: now((d) => d.getDay()),
  5: now((d) => d.getDate()),
  6: now((d) => d.getMonth() + 1),
  7: now((d) => d.getFullYear()),
};

// ------------------------------------------------------------------ layer
// "Layer object": drawing order and layers. Object parameters use the
// event's selection, numbers are 1-based.
const objectsOf = (interp, e, i) => { const oi = e.params[i]?.value?.objectInfo; return oi === undefined ? [] : interp.getInstances(e, oi); };
const sameLayer = (list, inst) => list.filter((i) => (i.layer || 0) === (inst.layer || 0));
// put `inst` directly before/after `other` in the drawing order
function moveBeside(rt, inst, other, after) {
  const list = rt.frameState.instances;
  const i = list.indexOf(inst);
  if (i < 0 || !other || other === inst) return;
  list.splice(i, 1);
  const k = list.indexOf(other);
  if (k < 0) list.splice(i, 0, inst);
  else { list.splice(k + (after ? 1 : 0), 0, inst); inst.layer = other.layer; }
  rt.frameState.version++;
}
function shift(rt, inst, by) {
  const group = sameLayer(rt.frameState.instances, inst);
  const i = group.indexOf(inst);
  const k = Math.max(0, Math.min(group.length - 1, i + by));
  if (i >= 0 && k !== i) moveBeside(rt, inst, group[k], k > i);
}
function setLevel(rt, inst, level) { const group = sameLayer(rt.frameState.instances, inst); shift(rt, inst, level - 1 - group.indexOf(inst)); }
const onObjects = (fn) => ({ executeInstance(interp, e) { for (const o of [...objectsOf(interp, e, 0)]) fn(interp, e, o); } });
function sortBy(rt, key, decreasing) {
  const fs = rt.frameState;
  // only the places of the active objects are exchanged
  const places = [];
  fs.instances.forEach((inst, i) => { if (inst.objectType === 2) places.push(i); });
  const sorted = places.map((i) => fs.instances[i]).map((inst, i) => ({ inst, i, k: key(inst) }))
    .sort((a, b) => (decreasing ? b.k - a.k : a.k - b.k) || a.i - b.i);
  places.forEach((p, i) => { fs.instances[p] = sorted[i].inst; });
  fs.version++;
}
const layerByName = (rt, name) => (rt.frameState.frame.layers || []).find((l) => str(l.name).toLowerCase() === str(name).toLowerCase());
const layerAt = (rt, n) => rt.frameState.frame.layers?.[int(n) - 1];
const layerShown = (l) => !!l && (l.shown ?? (l.visible !== false && !(l.visible == null && l.flags?.visible === false)));
const byFixed = (rt, id) => rt.frameState.instances.find((i) => i.id === int(id));
const atFront = (rt, inst) => !!inst && sameLayer(rt.frameState.instances, inst).at(-1) === inst;
const atBack = (rt, inst) => !!inst && sameLayer(rt.frameState.instances, inst)[0] === inst;

const LayerObject = {
  create(inst) { inst.ext = {}; },
  conditions: {
    0: cond((inst, a, interp) => atBack(interp.rt, byFixed(interp.rt, a(0)))),
    1: cond((inst, a, interp) => atFront(interp.rt, byFixed(interp.rt, a(0)))),
    5: { poll: true, checkInstance: (interp, e) => objectsOf(interp, e, 0).some((o) => atBack(interp.rt, o)) },
    6: { poll: true, checkInstance: (interp, e) => objectsOf(interp, e, 0).some((o) => atFront(interp.rt, o)) },
    10: cond((inst, a, interp) => layerShown(layerAt(interp.rt, a(0)))),
    11: cond((inst, a, interp) => layerShown(layerByName(interp.rt, a(0)))),
  },
  actions: {
    11: act((inst, a, interp) => sortBy(interp.rt, (i) => i.y, true)),
    13: act((inst, a, interp) => sortBy(interp.rt, (i) => i.y, false)),
    17: onObjects((interp, e, o) => shift(interp.rt, o, 1)),
    18: onObjects((interp, e, o) => shift(interp.rt, o, -1)),
    19: onObjects((interp, e, o) => shift(interp.rt, o, 1e6)),
    20: onObjects((interp, e, o) => shift(interp.rt, o, -1e6)),
    21: onObjects((interp, e, o) => shift(interp.rt, o, -int(interp.expr(e, 1)))),
    22: onObjects((interp, e, o) => shift(interp.rt, o, int(interp.expr(e, 1)))),
    23: onObjects((interp, e, o) => moveBeside(interp.rt, o, objectsOf(interp, e, 1)[0], true)),
    24: onObjects((interp, e, o) => moveBeside(interp.rt, o, objectsOf(interp, e, 1)[0], false)),
    25: onObjects((interp, e, o) => setLevel(interp.rt, o, int(interp.expr(e, 1)))),
    26: { executeInstance(interp, e) { sortValues(interp, e, false); } },
    27: { executeInstance(interp, e) { sortValues(interp, e, true); } },
    31: act((inst, a, interp) => { const l = layerAt(interp.rt, a(0)); if (l) l.shown = true; }),
    32: act((inst, a, interp) => { const l = layerAt(interp.rt, a(0)); if (l) l.shown = false; }),
    36: act((inst, a, interp) => { const l = layerByName(interp.rt, a(0)); if (l) l.shown = true; }),
    37: act((inst, a, interp) => { const l = layerByName(interp.rt, a(0)); if (l) l.shown = false; }),
    46: act((inst, a, interp) => { const l = layerAt(interp.rt, a(0)); if (l) l.alpha = 255 - Math.max(0, Math.min(255, num(a(1)))); }),
    50: act((inst, a, interp) => { const l = layerByName(interp.rt, a(0)); if (l) l.alpha = 255 - Math.max(0, Math.min(255, num(a(1)))); }),
  },
  expressions: {
    6: expr(1, (inst, [id], ev) => { const o = byFixed(ev.interp.rt, id); return o ? sameLayer(ev.interp.rt.frameState.instances, o).indexOf(o) + 1 : 0; }),
    12: expr(0, (inst, a, ev) => ev.interp.rt.frameState.frame.layers?.length ?? 1),
    14: expr(1, (inst, [n], ev) => (ev.interp.rt.frameState.frame.layers || []).findIndex((l) => str(l.name).toLowerCase() === str(n).toLowerCase()) + 1),
  },
};
// parameters: alterable value (0 = A), value of objects without alterables
function sortValues(interp, e, decreasing) {
  const p = e.params[0];
  const index = p?.value && Array.isArray(p.value.items) ? int(interp.expr(e, 0)) : int(p?.value);
  sortBy(interp.rt, (i) => num(i.values?.[index] ?? interp.expr(e, 1)), decreasing);
}

// --------------------------------------------------------------- Platform
// "Platform Movement object": moves one active; obstacles and platforms are
// answered by the game's own events ("test for obstacle overlap" + any
// overlap condition -> "object does overlap with an obstacle"). EDITDATA:
// u32, i16, i16, then 16-byte decimal texts: max. X and Y speed, X
// acceleration, X deceleration, gravity, jump strength, jump hold height,
// step up, slope correction; u8 through from top, u8 jump through. Speeds
// are hundredths of a pixel per step.
const PLATFORM_FIELDS = ['maxX', 'maxY', 'accel', 'decel', 'gravity', 'jump', 'hold', 'stepUp', 'slope'];
const PlatformObject = {
  create(inst, r) {
    const s = { vx: 0, vy: 0, addX: 0, addY: 0, restX: 0, restY: 0, left: false, right: false, paused: false, ground: false, target: null, hit: false };
    for (const k of PLATFORM_FIELDS) s[k] = 0;
    try {
      r.skip(8);
      for (const k of PLATFORM_FIELDS) { const at0 = r.tell(); s[k] = parseInt(r.ascii(16), 10) || 0; r.seek(at0 + 16); }
      s.throughTop = r.byte() === 1;
      s.jumpThrough = r.byte() === 1;
    } catch { /* short */ }
    inst.ext = s;
  },
  update: platformStep,
  conditions: {
    0: eventCondition(), // test for obstacle overlap
    1: eventCondition(), // test for jump-through platform overlap
    2: cond((inst) => inst.ext.ground),
    3: cond((inst) => !inst.ext.ground && inst.ext.vy <= 0),
    4: cond((inst) => !inst.ext.ground && inst.ext.vy > 0),
    5: cond((inst) => inst.ext.paused),
    6: cond((inst) => Math.abs(inst.ext.vx) > 0),
  },
  actions: {
    0: act((inst) => { inst.ext.hit = true; }),
    1: act((inst) => { inst.ext.hit = true; }),
    2: { executeInstance(interp, e, inst) { inst.ext.target = objectsOf(interp, e, 0)[0] || null; } },
    3: act((inst) => { inst.ext.right = true; }),
    4: act((inst) => { inst.ext.left = true; }),
    5: act((inst) => { inst.ext.vy = -inst.ext.jump; }),
    6: act((inst, a) => { inst.ext.vx = int(a(0)); }),
    7: act((inst, a) => { inst.ext.vy = int(a(0)); }),
    8: act((inst, a) => { inst.ext.maxX = int(a(0)); }),
    9: act((inst, a) => { inst.ext.maxY = int(a(0)); }),
    10: act((inst, a) => { inst.ext.accel = int(a(0)); }),
    11: act((inst, a) => { inst.ext.decel = int(a(0)); }),
    12: act((inst, a) => { inst.ext.gravity = int(a(0)); }),
    13: act((inst, a) => { inst.ext.jump = int(a(0)); }),
    14: act((inst, a) => { inst.ext.hold = int(a(0)); }),
    15: act((inst, a) => { inst.ext.stepUp = int(a(0)); }),
    16: act((inst) => { inst.ext.vy -= inst.ext.hold; }),
    17: act((inst) => { inst.ext.paused = true; }),
    18: act((inst) => { inst.ext.paused = false; }),
    19: act((inst, a) => { inst.ext.slope = int(a(0)); }),
    20: act((inst, a) => { inst.ext.addX = int(a(0)); }),
    21: act((inst, a) => { inst.ext.addY = int(a(0)); }),
  },
  expressions: Object.fromEntries(['vx', 'vy', 'maxX', 'maxY', 'accel', 'decel', 'gravity', 'jump', 'hold', 'stepUp', 'slope', 'addX', 'addY']
    .map((k, i) => [i, expr(0, (inst) => inst.ext[k])])),
};

function platformStep(inst, rt) {
  const s = inst.ext;
  const { left, right } = s;
  s.left = s.right = false;
  const o = s.target;
  if (!o || s.paused || o.destroying) return;
  const test = (n) => { s.hit = false; fireExt(rt, inst, n); return s.hit; };
  const move = (dx, dy) => o.setPosition(o.x + dx, o.y + dy);
  if (right && !left) s.vx += s.accel;
  if (left && !right) s.vx -= s.accel;
  if (s.vx && left === right) s.vx = Math.abs(s.vx) <= s.decel ? 0 : s.vx - Math.sign(s.vx) * s.decel;
  s.vx = Math.min(Math.max(s.vx, -s.maxX), s.maxX);
  s.vy = Math.min(Math.max(s.vy + s.gravity, -s.maxY), s.maxY);
  const vx = s.vx + s.addX, vy = s.vy + s.addY;
  const sx = Math.sign(vx), sy = Math.sign(vy);
  s.restX += Math.abs(vx);
  s.restY += Math.abs(vy);
  for (; s.restX > 100; s.restX -= 100) {
    let hit = test(-81);
    if (!hit) { move(sx, 0); hit = test(-81); }
    if (!hit) continue;
    for (let i = 0; i < s.stepUp && hit; i++) { move(0, -1); hit = test(-81); }
    if (hit) { move(-sx, s.stepUp); s.vx = 0; s.restX = 0; break; }
  }
  for (; s.restY > 100; s.restY -= 100) {
    let hit = test(-81);
    if (!hit) { move(0, sy); s.ground = false; hit = test(-81); }
    if (hit) { move(0, -sy); if (vy > 0) s.ground = true; s.vy = 0; s.restY = 0; break; }
    if (vy > 0 && test(-82)) {
      let lands = true;
      if (s.throughTop) { move(0, -1); lands = !test(-82); move(0, 1); }
      if (lands) { move(0, -sy); s.vy = 0; s.restY = 0; s.ground = true; break; }
    }
  }
  if (s.slope > 0 && vy >= 0) {
    let i = 0;
    for (; i < s.slope; i++) {
      move(0, 1);
      if (test(-81)) { move(0, -1); s.ground = true; break; }
    }
    if (i === s.slope) move(0, -s.slope);
  }
}

// ------------------------------------------------------------------ small

// IIF (derived name and use: IIF(value, "=", other, then, else))
const OPS = { '=': (a, b) => a === b, '==': (a, b) => a === b, '<>': (a, b) => a !== b, '!=': (a, b) => a !== b, '<': (a, b) => a < b, '>': (a, b) => a > b, '<=': (a, b) => a <= b, '>=': (a, b) => a >= b };
const Iif = {
  create(inst) { inst.ext = {}; },
  conditions: {},
  actions: {},
  expressions: {
    0: expr(5, (inst, [a, op, b, yes, no]) => ((OPS[str(op).trim()] ?? OPS['='])(num(a), num(b)) ? num(yes) : num(no))),
    1: expr(5, (inst, [a, op, b, yes, no]) => ((OPS[str(op).trim()] ?? OPS['='])(str(a), str(b)) ? num(yes) : num(no))),
  },
};

// kcfocus: 0 "window has focus"
const Focus = {
  create(inst) { inst.ext = {}; },
  conditions: { 0: cond(() => globalThis.document?.hasFocus?.() ?? true) },
  actions: { 0: nothing },
  expressions: {},
};

// kcffunct (derived: Solar Rescue): call("name"; value) runs "on function
// name"; expression 6 = the value
const Functions = {
  create(inst) { inst.ext = { stack: [] }; },
  conditions: { 0: eventCondition((inst, p, a) => str(a(0)).toLowerCase() === p.name) },
  actions: {
    1: act((inst, a, interp) => {
      const s = inst.ext;
      if (s.stack.length >= 32) return;
      s.stack.push(num(a(1)));
      try { fireExt(interp.rt, inst, -81, { name: str(a(0)).toLowerCase() }); } finally { s.stack.pop(); }
    }),
  },
  expressions: { 6: expr(0, (inst) => inst.ext.stack.at(-1) ?? 0) },
};

// Function Eggtimer (derived: Final Vision): 1 start("name") runs "on timer
// name" after the time set by 6("name"; count) – count in ticks of 1/10 s
const EggTimer = {
  create(inst) { inst.ext = { times: new Map(), running: new Map() }; },
  update(inst, rt) {
    for (const [k, left] of [...inst.ext.running]) {
      if (left > 1) inst.ext.running.set(k, left - 1);
      else { inst.ext.running.delete(k); fireExt(rt, inst, -81, { name: k }); }
    }
  },
  conditions: { 0: eventCondition((inst, p, a) => str(a(0)).toLowerCase() === p.name) },
  actions: {
    1: act((inst, a, interp) => { const k = str(a(0)).toLowerCase(); inst.ext.running.set(k, Math.max(1, Math.round((inst.ext.times.get(k) ?? 1) * (interp.rt.frameRate || 50) / 10))); }),
    2: nothing,
    6: act((inst, a) => inst.ext.times.set(str(a(0)).toLowerCase(), num(a(1)))),
  },
  expressions: {},
};

// kcinput (derived: The Spirit Engine): 0 ask(title; default text), 8 most
// characters; conditions 0 "OK", 1 "cancelled"; expression 0 the text
const InputBox = {
  create(inst) { inst.ext = { text: '', max: 255, answer: 0 }; },
  update(inst) { const s = inst.ext; s.answer = s.next || 0; s.next = 0; },
  conditions: { 0: cond((inst) => inst.ext.answer === 1), 1: cond((inst) => inst.ext.answer === 2) },
  actions: {
    0: act((inst, a, interp) => {
      const s = inst.ext, title = str(a(0));
      s.text = str(a(1));
      interp.rt.askText?.(() => title, s.max, (text) => { s.text = str(text); s.next = 1; });
    }),
    8: act((inst, a) => { inst.ext.max = Math.max(1, int(a(0))); }),
  },
  expressions: { 0: expr(0, (inst) => inst.ext.text) },
};

// Blowfish (anaconda): texts and files are encrypted and decrypted by the
// game itself; here they stay readable (0 key, 7/8 file, expressions 2/5
// key and text)
const Cipher = {
  create(inst) { inst.ext = {}; },
  conditions: {},
  actions: { 0: nothing, 7: nothing, 8: nothing },
  expressions: { 2: expr(2, (inst, a) => str(a[1])), 5: expr(2, (inst, a) => str(a[1])) },
};

// "String object" (derived: Spiderhead types a text letter by letter, "The
// golden monkey", Otoczony): 0 text; expressions 3 the first n characters, 6
// length, 10 text with a part replaced, 13 the text
const StringObject = {
  create(inst) { inst.ext = { text: '', inert: true }; inst.visible = false; },
  conditions: {},
  actions: { 0: act((inst, a) => { inst.ext.text = str(a(0)); }) },
  expressions: {
    3: expr(1, (inst, [n]) => inst.ext.text.slice(0, Math.max(0, int(n)))),
    6: expr(0, (inst) => inst.ext.text.length),
    10: expr(2, (inst, [a, b]) => { if (str(a)) inst.ext.text = inst.ext.text.split(str(a)).join(str(b)); return inst.ext.text; }),
    13: expr(0, (inst) => inst.ext.text),
  },
};

// Open URL (kcplugin 0–4, 6; browser2 0): through a new tab, never in test runs
export function openPage(rt, url) {
  const target = str(url).trim();
  const web = /^(https?|mailto):/i.test(target) ? target : /^www\./i.test(target) ? `http://${target}` : null;
  if (!web || !rt.widgets || typeof window === 'undefined') return;
  if (/[?&]game=/.test(window.location?.search || '')) { rt.log?.(t('rt.netTestHook', { file: target })); return; }
  let win = null;
  try { win = window.open(web, '_blank', 'noopener'); } catch { /* blocked */ }
  if (!win) rt.log?.(t('rt.netBlocked', { file: target }));
}
const openUrl = act((inst, a, interp) => openPage(interp.rt, a(0)));
const NEVER = cond(() => false);
const Vitalize = {
  create(inst) { inst.ext = {}; },
  conditions: { 0: NEVER, 1: NEVER, 2: cond(() => true), 3: NEVER, 4: NEVER }, // downloads: always failed
  actions: { 0: openUrl, 1: openUrl, 2: openUrl, 3: openUrl, 4: openUrl, 5: nothing, 6: openUrl, 7: nothing, 8: nothing, 10: nothing, 11: nothing, 12: nothing, 13: nothing, 14: nothing },
  expressions: { 0: () => '', 1: () => 0, 2: () => 0, 3: () => 0, 4: () => '', 6: expr(1, () => 0), 7: expr(1, () => 0), 8: expr(1, () => 0), 9: () => 0, 10: () => 0, 11: () => '' },
};
const Browser = { create(inst) { inst.ext = {}; }, conditions: {}, actions: { 0: openUrl }, expressions: {} };

// Network and system extensions: no connection is made. MooSock (conditions
// 0 connected, 1 disconnected, 2 error, 4 text received): never connected.
// "Select Object": 1 = pick the object of a type by number, from 0 (Beyond
// the Black Hole: the one player)
const SelectObject = {
  create(inst) { inst.ext = {}; },
  conditions: {
    1: {
      poll: true,
      checkInstance(interp, e) {
        const o = objectsOf(interp, e, 0)[int(interp.expr(e, 1))];
        if (!o) return false;
        interp.selectFor(e, [o], e.params[0].value.objectInfo);
        return true;
      },
    },
  },
  actions: {},
  expressions: {},
};
const Offline = (conds, acts, exprs = {}) => ({
  create(inst) { inst.ext = {}; },
  conditions: Object.fromEntries(conds.map((i) => [i, NEVER])),
  actions: Object.fromEntries(acts.map((i) => [i, nothing])),
  expressions: exprs,
});
const range = (n) => Array.from({ length: n }, (_, i) => i);

// the game's own folder in the player's file system (Get: command line)
export const APP_PATH = `${APP_DRIVE}${APP_DIR}`;

// ------------------------------------------------------------ move
// Moves the attached object by a velocity with gravity. Meaning of the
// entries from their use (Within a Deep Forest, The Modarchive Story II,
// Solar Rescue); units and order measured on the original of The Modarchive
// Story II (every step of the falling ball): speed 100 = 1 pixel per tick,
// forces 10000 = 1 pixel per tick more; each tick the speed is limited, then
// gravity is added, then the object moves (gravity 2000, limit 800: +0.2
// pixels per tick, 8.2 at the end). Angles 0 = right, 90 = up.
const Mover = {
  create(inst) { inst.ext = { target: null, vx: 0, vy: 0, fx: 0, fy: 0, x: null, y: null, gravity: 0, angle: 270, max: 0, running: true }; },
  update(inst) {
    const s = inst.ext, o = s.target;
    if (!s.running || !o || o.destroying) return;
    const v = Math.hypot(s.vx, s.vy);
    if (s.max > 0 && v > s.max) { s.vx *= s.max / v; s.vy *= s.max / v; }
    push(s, s.gravity, s.angle);
    // the fraction is carried as long as nobody else moves the object
    if (o.x !== s.x || o.y !== s.y) { s.fx = 0; s.fy = 0; }
    const x = o.x + s.fx + s.vx / 100, y = o.y + s.fy + s.vy / 100;
    s.x = Math.floor(x); s.y = Math.floor(y);
    s.fx = x - s.x; s.fy = y - s.y;
    if (o.x !== s.x || o.y !== s.y) o.setPosition(s.x, s.y);
  },
  conditions: {},
  actions: {
    0: act((inst, a) => polar(inst.ext, Math.hypot(inst.ext.vx, inst.ext.vy), num(a(0)))),
    1: act((inst, a) => polar(inst.ext, num(a(0)), heading(inst.ext))),
    2: act((inst, a, interp, e) => { inst.ext.target = interp.getInstances(e, e.params[0]?.value?.objectInfo)[0] ?? null; }),
    3: act((inst, a) => { inst.ext.gravity = num(a(0)); }),
    4: act((inst, a) => { inst.ext.angle = num(a(0)); }),
    5: act((inst, a) => { const o = inst.ext.target; if (o) o.setPosition(int(a(0)), o.y); }),
    6: act((inst, a) => { const o = inst.ext.target; if (o) o.setPosition(o.x, int(a(0))); }),
    7: act((inst, a) => inst.ext.target?.setPosition(int(a(0)), int(a(1)))),
    9: act((inst, a) => { inst.ext.max = num(a(0)); }),
    10: act((inst, a) => { inst.ext.vx = num(a(0)); }),
    11: act((inst, a) => { inst.ext.vy = num(a(0)); }),
    13: act((inst, a, interp, e) => { // gravity points to an object (magnets of The Modarchive Story II)
      const s = inst.ext, o = s.target, to = objectsOf(interp, e, 0)[0];
      if (o && to) s.angle = angleBetween(o.x, o.y, to.x, to.y);
    }),
    20: act((inst) => { inst.ext.running = false; }),
    21: act((inst) => { inst.ext.running = true; }),
    22: act((inst, a) => { // thrown back by a surface lying at this angle (Solar Rescue: walls 270, roof 0)
      const s = inst.ext; polar(s, Math.hypot(s.vx, s.vy), 2 * num(a(0)) - heading(s));
    }),
    24: act((inst, a, interp, e) => { // pull towards an object (negative: push away)
      const s = inst.ext, o = s.target, to = interp.getInstances(e, e.params[1]?.value?.objectInfo)[0];
      if (o && to) push(s, num(a(0)), angleBetween(o.x, o.y, to.x, to.y));
    }),
    25: act((inst, a) => push(inst.ext, num(a(0)), num(a(1)))),
  },
  expressions: {
    0: expr(0, (inst) => Math.round(heading(inst.ext))),
    1: expr(0, (inst) => Math.trunc(Math.hypot(inst.ext.vx, inst.ext.vy))),
    3: expr(0, (inst) => inst.ext.gravity),
    4: expr(0, (inst) => Math.trunc(inst.ext.vx) + 0),
    5: expr(0, (inst) => Math.trunc(inst.ext.vy) + 0),
    // direction of the gravity, 270 = down before anything sets it: the compass
    // needle of The Modarchive Story II, original game, first gravity switch untouched
    7: expr(0, (inst) => inst.ext.angle),
    13: expr(4, (inst, [x1, y1, x2, y2]) => Math.trunc(Math.hypot(num(x2) - num(x1), num(y2) - num(y1)))),
    14: expr(4, (inst, a) => Math.trunc(angleBetween(...a))),
  },
};
const heading = (s) => (s.vx || s.vy ? ((Math.atan2(-s.vy, s.vx) * 180) / Math.PI + 360) % 360 : 0);
function polar(s, v, angle) { const r = (angle * Math.PI) / 180; s.vx = v * Math.cos(r); s.vy = -v * Math.sin(r); }
function push(s, force, angle) { const r = (angle * Math.PI) / 180; s.vx += (force / 100) * Math.cos(r); s.vy -= (force / 100) * Math.sin(r); }

// ------------------------------------------------------- platswing
// Swinging blades of Arvoesine, the only known use. Measured there on the
// original (406 pictures, six swings): expression 5 is the angle, it starts at
// the outer end with the angle of the settings (55) when the frame starts, is
// not damped and swings back after 136.6 ticks. How the period follows from
// the settings is unknown, there is only this one set of values.
// Actions 0, 1 and 8 name helper objects the game never shows.
const SWING_TICKS = 136.6;
const PlatformSwing = {
  create(inst, r) { r.seek(8); inst.ext = { start: num(r.ascii()), ticks: 0, running: false }; },
  update(inst) { if (inst.ext.running) inst.ext.ticks++; },
  conditions: {},
  actions: { 0: nothing, 1: nothing, 8: nothing, 9: act((inst) => { inst.ext.running = true; }) },
  expressions: { 5: expr(1, ({ ext: s }) => s.start * Math.cos((2 * Math.PI * s.ticks) / SWING_TICKS)) },
};

// ----------------------------------------------------------- a2pgv
// Numbers kept for the whole game: action n sets number n, expression n
// reads it (Within a Deep Forest).
const NumberedValues = {
  create(inst, r, rt) { inst.ext = storeOf(rt, inst); },
  conditions: {},
  actions: Object.fromEntries(range(20).map((i) => [i, act((inst, a) => inst.ext.values.set(i, num(a(0))))])),
  expressions: Object.fromEntries(range(20).map((i) => [i, expr(0, (inst) => inst.ext.values.get(i) ?? 0)])),
};

// --------------------------------------- Clickteam Movement Controller
// Changes the values of the movement modules (movements/extension.js) of one
// chosen object. Actions and expressions as measured on the original; the
// angles are degrees, counterclockwise. "Set minimum speed" (62) showed no
// effect there.
const vectorOf = (inst) => { const m = inst.ext.target?.movement; return m?.setAngle ? m : null; };
const withVector = (fn) => act((inst, a, interp, e) => { const m = vectorOf(inst); if (m) fn(m, a, inst.ext.target, interp, e); });
const firstOf = (interp, e, i) => objectsOf(interp, e, i)[0];
const angleTo = (o, x, y) => angleBetween(o.x, o.y, x, y);
const betweenFixed = (fn) => expr(2, (inst, [f, g], ev) => {
  const a = byFixed(ev.interp.rt, f), b = byFixed(ev.interp.rt, g);
  return a && b ? fn(a.x, a.y, b.x, b.y) : 0;
});
const wholeDistance = (x1, y1, x2, y2) => Math.trunc(Math.hypot(num(x2) - num(x1), num(y2) - num(y1)));
const wholeAngle = (...a) => Math.trunc(angleBetween(...a));
const MovementController = {
  create(inst) { inst.ext = { target: null }; },
  conditions: {},
  actions: {
    0: act((inst, a) => { const m = inst.ext.target?.movement; if (m && 'cx' in m) m.cx = int(a(0)); }),
    1: act((inst, a) => { const m = inst.ext.target?.movement; if (m && 'cy' in m) m.cy = int(a(0)); }),
    50: withVector((m, a) => m.setAngle(num(a(0)))),
    51: withVector((m, a, o) => m.setAngle(angleTo(o, num(a(0)), num(a(1))))),
    52: withVector((m, a, o, interp, e) => { const to = firstOf(interp, e, 0); if (to) m.setAngle(angleTo(o, to.x, to.y)); }),
    55: withVector((m, a, o, interp, e) => { // turn towards an object by at most n degrees (negative: away)
      const to = firstOf(interp, e, 0); if (!to) return;
      const step = num(a(1));
      const off = ((angleTo(o, to.x, to.y) - m.angle + 540) % 360) - 180;
      m.setAngle(m.angle + (step < 0 ? (off < 0 ? -step : step) : Math.max(-step, Math.min(step, off))));
    }),
    56: withVector((m, a) => m.setSpeed(num(a(0)))),
    62: nothing,
    63: withVector((m, a) => m.setLimit(num(a(0)))),
    64: withVector((m, a) => { m.gravity = num(a(0)); }),
    65: withVector((m, a) => { m.gravityAngle = num(a(0)); }),
    74: act((inst, a, interp, e) => { inst.ext.target = firstOf(interp, e, 0) ?? null; }),
  },
  expressions: {
    42: expr(1, (inst, [f], ev) => Math.trunc((byFixed(ev.interp.rt, f)?.movement?.angle ?? 0) + 1e-9)),
    55: betweenFixed(wholeDistance),
    56: expr(4, (inst, a) => wholeDistance(...a)),
    57: betweenFixed(wholeAngle),
    58: expr(4, (inst, a) => wholeAngle(...a)),
  },
};

// ------------------------------------------------------------ listview
// "List View" (Windows list with columns): kept as a table; the control
// itself is not drawn (the only known use, Arvoesine's high scores, keeps it
// left of the frame). Meaning and file format observed in the unmodified
// game under Wine with a score file of our own: lines and columns count from
// 0, sorting is numeric, ascending and stable, text counts as 0.
// File: "ListView", u16 columns, u16 lines, per column i32 width + name, then
// all texts line by line; a text is u16 length (with the 0) + bytes + 0.
const LIST_MAGIC = 'ListView';
function readListView(r, s) {
  const text = () => { const b = r.bytes(r.u16()); return bytesToText(b.subarray(0, Math.max(0, b.length - 1))); };
  if (r.ascii(8) !== LIST_MAGIC) return;
  const columns = [], rows = [];
  const n = r.u16(), lines = r.u16();
  for (let i = 0; i < n; i++) columns.push({ width: r.i32(), name: text() });
  for (let y = 0; y < lines; y++) rows.push(columns.map(text));
  s.columns = columns;
  s.rows = rows;
}
function writeListView(s) {
  const out = [];
  const u16 = (v) => out.push(v & 255, (v >> 8) & 255);
  const text = (v) => { const b = textToBytes(v); u16(b.length + 1); out.push(...b, 0); };
  out.push(...textToBytes(LIST_MAGIC));
  u16(s.columns.length);
  u16(s.rows.length);
  for (const c of s.columns) { u16(c.width); u16(c.width >> 16); text(c.name); }
  for (const row of s.rows) s.columns.forEach((c, x) => text(row[x] ?? ''));
  return new Uint8Array(out);
}
const ListView = {
  create(inst, r) {
    const s = inst.ext = { columns: [], rows: [] };
    try {
      inst.x2 = inst.x1 + r.i32();
      inst.y2 = inst.y1 + r.i32();
      r.seek(120);
      const n = r.i32(), lines = r.i32();
      r.skip(4 + 4 + 12); // 0, colour, three offsets
      const widths = Array.from({ length: n }, () => r.i16());
      r.skip(n);
      s.columns = widths.map((width) => ({ width, name: r.ascii() }));
      for (let y = 0; y < lines; y++) s.rows.push(widths.map(() => r.ascii()));
    } catch { /* short data: empty list */ }
  },
  conditions: {},
  actions: {
    0: act((inst, a) => { // insert line (line, text)
      const { rows } = inst.ext;
      rows.splice(Math.max(0, Math.min(rows.length, int(a(0)))), 0, [str(a(1))]);
    }),
    1: act((inst, a) => { // set text (line, column, text)
      const { rows, columns } = inst.ext;
      const row = rows[int(a(0))], x = int(a(1));
      if (row && x >= 0 && x < columns.length) row[x] = str(a(2));
    }),
    3: act((inst, a) => { const y = int(a(0)); if (y >= 0) inst.ext.rows.splice(y, 1); }), // delete line
    9: act((inst, a, interp) => { interp.rt.vfs?.write(str(a(0)), writeListView(inst.ext)); }), // save
    10: act((inst, a, interp) => { // load: replaces the lines
      const data = interp.rt.vfs?.read(str(a(0)));
      if (data) try { readListView(new ByteReader(data), inst.ext); } catch { /* damaged file: list stays */ }
    }),
    24: act((inst) => { inst.ext.rows = []; }), // delete all lines
    29: act((inst, a) => { // sort by the numbers of a column
      const x = int(a(0)), value = (row) => parseFloat(row[x]) || 0;
      inst.ext.rows.sort((p, q) => value(p) - value(q));
    }),
  },
  expressions: {
    4: expr(2, (inst, [y, x]) => inst.ext.rows[int(y)]?.[int(x)] ?? ''),
    10: expr(0, (inst) => inst.ext.rows.length),
  },
};

// -------------------------------------------------------------- darray
// "DArray" (Otoczony): list that grows by appending, entries are numbers or
// texts, counted from 0. File as shipped with the game: line "[3EEArray]",
// then one line per entry, numbers with "=" before them, and an empty line.
// Not seen in a file: texts (taken as lines without "=").
const LIST_HEAD = '[3EEArray]';
const DynamicList = {
  create(inst) { inst.ext = { list: [] }; },
  conditions: {},
  actions: {
    8: act((inst, a) => { inst.ext.list.push(str(a(0))); }), // append text
    9: act((inst, a) => { inst.ext.list.push(num(a(0))); }), // append number
    17: act((inst) => { inst.ext.list = []; }),
    58: act((inst, a, interp) => { // save
      const lines = inst.ext.list.map((v) => (typeof v === 'number' ? `=${v}` : v));
      interp.rt.vfs?.write(str(a(0)), textToBytes([LIST_HEAD, ...lines, '', ''].join('\r\n')));
    }),
    59: act((inst, a, interp) => { // load
      const data = interp.rt.vfs?.read(str(a(0)));
      const lines = data ? bytesToText(data).split(/\r?\n/) : [];
      if (lines.shift() !== LIST_HEAD) return;
      for (let i = 0; i < 2 && lines.at(-1) === ''; i++) lines.pop();
      inst.ext.list = lines.map((v) => (v.startsWith('=') ? num(v.slice(1)) : v));
    }),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.list.length),
    2: expr(1, (inst, [i]) => str(inst.ext.list[int(i)])),
    3: expr(1, (inst, [i]) => num(inst.ext.list[int(i)])),
  },
};

// -------------------------------------------------------------- garray
// "Global Array object": cells counted from 0, shared under the object's
// name. File written by the unmodified Funny Furries 2 Xmas: all 300 cells as
// text, a tab after each.
const GLOBAL_CELLS = 300;
const GlobalArray = {
  create(inst, r, rt) { inst.ext = sharedStore(rt, inst, 'garray', () => ({ cells: new Array(GLOBAL_CELLS).fill(0) })); },
  conditions: {},
  actions: {
    2: act((inst, a) => setGlobalCell(inst, a(1), num(a(0)))),
    3: act((inst, a) => setGlobalCell(inst, a(1), str(a(0)))), // (entrancegat: name of the player)
    4: act((inst, a, interp) => { interp.rt.vfs?.write(str(a(0)), textToBytes(inst.ext.cells.map((v) => `${v}\t`).join(''))); }),
    6: act((inst, a, interp) => {
      const data = interp.rt.vfs?.read(str(a(0)));
      if (data) bytesToText(data).split('\t').slice(0, GLOBAL_CELLS).forEach((v, i) => { if (v !== '') inst.ext.cells[i] = v; });
    }),
  },
  expressions: { 0: expr(1, (inst, [i]) => num(inst.ext.cells[int(i)])) },
};
function setGlobalCell(inst, index, v) {
  const i = int(index);
  if (i >= 0 && i < GLOBAL_CELLS) inst.ext.cells[i] = v;
}

// ------------------------------------------------------------ pathfind
// "Pathfinding object" (Bibly Revolution): grid of cells with obstacles, the
// path is walked node by node. The meaning follows from the events of the
// game; its original does not get as far as a level under Wine. Not observed
// and therefore chosen: steps only to the four neighbours (a path never cuts
// the corner of an obstacle), the start is the first node, clearing the
// obstacles keeps the path found (the game does so every 2 s while walking).
const MAX_CELLS = 1 << 20;
const PathFinder = {
  create(inst) { inst.ext = { w: 0, h: 0, blocked: new Set(), start: [0, 0], goal: [0, 0], path: [], node: 0 }; },
  conditions: { 1: cond((inst) => inst.ext.path.length > 0) },
  actions: {
    1: act((inst) => { const s = inst.ext; s.path = findPath(s); s.node = 0; }),
    2: act((inst, a) => { const s = inst.ext, x = int(a(0)), y = int(a(1)); if (inGrid(s, x, y)) s.blocked.add(y * s.w + x); }),
    4: act((inst, a) => { inst.ext.goal = [int(a(0)), int(a(1))]; }),
    5: act((inst, a) => { inst.ext.start = [int(a(0)), int(a(1))]; }),
    6: act((inst) => inst.ext.blocked.clear()),
    7: act((inst) => { const s = inst.ext; if (s.node < s.path.length - 1) s.node++; }),
    11: act((inst, a) => { // size of the grid
      const s = inst.ext, w = int(a(0)), h = int(a(1));
      if (w < 1 || h < 1 || w * h > MAX_CELLS) return;
      Object.assign(s, { w, h, path: [], node: 0 });
      s.blocked.clear();
    }),
  },
  expressions: {
    1: expr(0, (inst) => inst.ext.path[inst.ext.node]?.[0] ?? 0),
    2: expr(0, (inst) => inst.ext.path[inst.ext.node]?.[1] ?? 0),
  },
};
const inGrid = (s, x, y) => x >= 0 && y >= 0 && x < s.w && y < s.h;
// shortest path from start to goal, both included; [] without one. The start
// cell itself may be blocked (the walker stands on it).
function findPath(s) {
  const { w, blocked, start, goal } = s;
  if (!inGrid(s, ...start) || !inGrid(s, ...goal)) return [];
  const from = start[1] * w + start[0], to = goal[1] * w + goal[0];
  if (to !== from && blocked.has(to)) return [];
  const next = new Map([[to, to]]); // searched from the goal, so that the links lead there
  const queue = [to];
  for (let q = 0; q < queue.length && !next.has(from); q++) {
    const c = queue[q], x = c % w, y = (c - x) / w;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const n = c + dy * w + dx;
      if (!inGrid(s, x + dx, y + dy) || next.has(n) || (n !== from && blocked.has(n))) continue;
      next.set(n, c);
      queue.push(n);
    }
  }
  if (!next.has(from)) return [];
  const path = [];
  for (let c = from; ; c = next.get(c)) {
    path.push([c % w, Math.floor(c / w)]);
    if (c === to) return path;
  }
}

// --------------------------------------------------------------- RTS
// Aiming of gun turrets. Meaning from the values of the turret in
// DownCounter (value 1 = -1, 4 = 1, 17 = 300) and its original: the turret
// has no target until the player comes near, then turns by one direction
// every 12 ticks. Values of the units, by index: 0 target (fixed value, -1 =
// none), 1 angle to the target, 2 range in pixels; 4 the units, 5 the
// targets; 6 choose targets; 7 turn (value of the angle, of the wanted
// angle, of the degrees per tick), which also sets the direction. Assumed:
// the nearest target is taken, and the range is counted between hot spots.
const Aiming = {
  create(inst) { inst.ext = { target: 0, wanted: 0, range: 0, units: [], targets: [] }; },
  conditions: {},
  actions: {
    0: act((inst, a, interp, e) => { inst.ext.target = interp.val(e, 0); }),
    1: act((inst, a, interp, e) => { inst.ext.wanted = interp.val(e, 0); }),
    2: act((inst, a, interp, e) => { inst.ext.range = interp.val(e, 0); }),
    4: act((inst, a, interp, e) => { inst.ext.units = [...objectsOf(interp, e, 0)]; }),
    5: act((inst, a, interp, e) => { inst.ext.targets = [...objectsOf(interp, e, 0)]; }),
    6: act((inst) => {
      const s = inst.ext, targets = s.targets.filter((o) => !o.destroying);
      for (const u of s.units) {
        if (u.destroying) continue;
        let best = null, near = num(u.values[s.range]);
        for (const o of targets) { const d = distance(u.x, u.y, o.x, o.y); if (d <= near) { near = d; best = o; } }
        u.values[s.target] = best ? best.id : -1;
        if (best) u.values[s.wanted] = angleBetween(u.x, u.y, best.x, best.y);
      }
    }),
    7: act((inst, a, interp, e) => {
      const [at, to, step] = [0, 1, 2].map((i) => interp.val(e, i));
      for (const u of inst.ext.units) {
        if (u.destroying) continue;
        u.values[at] = turnToward(num(u.values[at]), num(u.values[to]), num(u.values[step]));
        u.setDirection(Math.round(u.values[at] / 11.25) % 32);
      }
    }),
  },
  expressions: {},
};

// ------------------------------------------------------- ParticleSpray
// Sparks: 14/15 place of a group, 6 its angles (from, to), 0 spray. For each
// new particle "on particle" (2) is triggered, where 13 gives it an object to
// carry. Read off the bursts in the original of DownCounter: 10 particles,
// constant speeds up to 6 pixels per tick. Only an approximation: the
// distribution of the speeds and the other fields of the object data are not
// known.
const SPARKS = 10, SPARK_SPEED = 6;
const ParticleSpray = {
  create(inst) { inst.ext = { groups: new Map(), list: [], fresh: null }; },
  update(inst) {
    const s = inst.ext;
    s.list = s.list.filter((p) => p.object && !p.object.destroying);
    for (const p of s.list) {
      p.x += p.vx; p.y += p.vy;
      p.object.setPosition(Math.floor(p.x), Math.floor(p.y));
    }
  },
  conditions: { 2: eventCondition((inst, p, a) => int(a(0)) === p.group) },
  actions: {
    0: act((inst, a, interp) => {
      const s = inst.ext, group = int(a(0)), g = groupOf(s, group);
      for (let i = 0; i < SPARKS; i++) {
        const v = SPARK_SPEED * interp.random(), w = (g.from + (g.to - g.from) * interp.random()) * RAD;
        const p = s.fresh = { x: g.x, y: g.y, vx: v * Math.cos(w), vy: -v * Math.sin(w), object: null };
        fireExt(interp.rt, inst, -83, { group });
        if (p.object) s.list.push(p);
      }
      s.fresh = null;
    }),
    6: act((inst, a) => { const g = groupOf(inst.ext, int(a(0))); g.from = num(a(1)); g.to = num(a(2)); }),
    13: act((inst, a, interp, e) => { // the newest object that no particle has
      const s = inst.ext, p = s.fresh;
      if (!p) return;
      const taken = new Set(s.list.map((q) => q.object));
      const o = [...(interp.rt.frameState.byHandle.get(e.params[1]?.value?.objectInfo) ?? [])].reverse().find((i) => !i.destroying && !taken.has(i));
      if (o) { p.object = o; o.setPosition(Math.floor(p.x), Math.floor(p.y)); }
    }),
    14: act((inst, a) => { groupOf(inst.ext, int(a(0))).x = num(a(1)); }),
    15: act((inst, a) => { groupOf(inst.ext, int(a(0))).y = num(a(1)); }),
  },
  expressions: {},
};
function groupOf(s, n) {
  if (!s.groups.has(n)) s.groups.set(n, { x: 0, y: 0, from: 0, to: 360 });
  return s.groups.get(n);
}

export const DATA_EXTENSIONS = {
  rts: Aiming,
  particlespray: ParticleSpray,
  darray: DynamicList,
  garray: GlobalArray,
  pathfind: PathFinder,
  listview: ListView,
  'clickteam-movement-controller': MovementController,
  move: Mover,
  platswing: PlatformSwing,
  a2pgv: NumberedValues,
  kcfloop: FastLoops,
  gffloop: FastLoops,
  kcarray: ArrayObject,
  kcstore: DataStore,
  gstorex: GlobalStore,
  gfstore: DataStore,
  kc1000gv: ThousandValues,
  gf1000gv: ThousandValues,
  assarray: AssArray,
  parser: StringParser,
  stringmanip: StringManip,
  timex: TimeX,
  power: Power,
  changeanim: AnimationSpeed,
  mousewheel: MouseWheel,
  ctrlx: CtrlX,
  joystick: Joystick,
  advdir: AdvDir,
  anglecalc: AngleCalc,
  anglec: AngleC,
  kcamath: AdvancedMath,
  gfamath: AdvancedMath,
  layer: LayerObject,
  platform: PlatformObject,
  iif: Iif,
  kcfocus: Focus,
  kcffunct: Functions,
  functioneggtimer: EggTimer,
  kcplugin: Vitalize,
  browser2: Browser,
  kcinput: InputBox,
  blowfish: Cipher,
  string: StringObject,
  kcmouse: Offline([], range(4)), // speed of the pointer
  moosock: Offline(range(8), range(20), { 3: expr(1, () => ''), 0: () => 0 }),
  download: Offline([0, 1, 2], range(8)),
  // screen resolution / full screen, taskbar and power: no counterpart, the
  // page scales the picture
  kcres: Offline([], range(12)),
  gfres: Offline([], range(12)),
  kcdxres: Offline(range(4), range(16)),
  gammaset: Offline([], range(4)),
  kctaskpr: Offline([], range(6)),
  systray: Offline(range(8), range(16)),
  dragwnd: Offline([], [0]), // drag the window by its picture
  kcclkblk: Offline([], range(4)), // click blocker: clicks beside a full-screen game
  // physics of which only the resting parts are used: 5 step, 6 gravity,
  // 7 wall (Beyond the Black Hole; no moving body is ever added)
  chipx: Offline([], [5, 6, 7]),
  // counts hits, never shown (Death from Above; not in its screenshot either)
  ibar: Offline([], [1]),
  select: SelectObject,
  defmenuops: { create(inst) { inst.ext = {}; }, conditions: {}, actions: { 7: act((inst, a, { rt }) => rt.audio?.setSamplesOn?.(true)) }, expressions: {} },
};
