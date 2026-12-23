// Core pieces found missing with games outside the corpus (no game files):
// fast loops, ink effects set by actions, alterable values of Fusion 2.x,
// LZ4 images and the extension list of MMF 1.5.
import { strict as assert } from 'node:assert';
import { EventInterpreter } from '../src/runtime/events/interpreter.js';
import { Instance } from '../src/runtime/instance.js';
import { lz4Block } from '../src/format/inflate.js';
import { convertOldExtensionData } from '../src/format/oldext.js';
import { readExtensions } from '../src/format/mmf1.js';

const num = (value) => ({ objectType: -1, num: 0, value });
const str = (value) => ({ objectType: -1, num: 3, value });
const END = { objectType: -1, num: -2 };
const ex = (...items) => ({ value: { items: [...items, { objectType: 0, num: 0 }] } });
const cond = (objectType, n, parameters = [], flags = 0) => ({ objectType, num: n, objectInfo: 0, flags, otherFlags: 0, parameters });
const act = (objectType, n, parameters = [], objectInfo = 0) => ({ objectType, num: n, objectInfo, flags: 0, otherFlags: 0, parameters });
const add = (index, ...items) => act(-1, 5, [{ value: index }, ex(...items)]);
const loopIndex = (name) => [{ objectType: -1, num: 46 }, str(name), END];

function interp(groups) {
  const rt = { game: { extensions: [] }, globalValues: [], frameState: { instances: [], width: 100, height: 100 }, input: {} };
  const ev = new EventInterpreter(rt, { groups });
  const values = [0, 0, 0, 0];
  ev.getGlobalValue = (i) => values[i] ?? 0;
  ev.setGlobalValue = (i, v) => { values[i] = v; };
  return { ev, values };
}

// StartLoop "A" 5 -> on loop "a" (case-insensitive): V0 += 1, V1 += index,
// nested loop of 2 rounds; index 3 stops nothing else
{
  const { ev, values } = interp([
    { conditions: [cond(-1, -16, [ex(str('a'))])], actions: [add(0, num(1)), add(1, ...loopIndex('A')), act(-1, 14, [ex(str('in')), ex(num(2))])] },
    { conditions: [cond(-1, -16, [ex(str('IN'))])], actions: [add(2, num(1))] },
  ]);
  assert.equal(ev.missing.size, 0, [...ev.missing].join());
  ev.startFastLoop('A', 5);
  assert.deepEqual(values.slice(0, 3), [5, 0 + 1 + 2 + 3 + 4, 10]);
  ev.startFastLoop('a', 0);
  assert.equal(values[0], 5, 'zero rounds');
}
// endless loop ended by "stop loop"; the lines behind it are skipped
{
  const { ev, values } = interp([
    { conditions: [cond(-1, -16, [ex(str('x'))]), cond(-1, -3, [{ value: { ...ex(...loopIndex('x')).value, comparison: 0 } }, { value: { ...ex(num(7)).value, comparison: 0 } }], 32)], actions: [act(-1, 15, [ex(str('x'))])] },
    { conditions: [cond(-1, -16, [ex(str('x'))])], actions: [add(0, num(1))] },
  ]);
  ev.startFastLoop('x', -1);
  assert.equal(values[0], 7);
}
// a loop that starts itself comes back
{
  const { ev } = interp([{ conditions: [cond(-1, -16, [ex(str('r'))])], actions: [act(-1, 14, [ex(str('r')), ex(num(1))])] }]);
  ev.startFastLoop('r', 1);
}
// loops starting each other several times end (rounds counted together)
{
  const twice = act(-1, 14, [ex(str('r')), ex(num(2))]);
  const { ev } = interp([{ conditions: [cond(-1, -16, [ex(str('r'))])], actions: [twice, twice] }]);
  ev.startFastLoop('r', 2);
  assert.ok(ev.fastLoopRounds <= 1001000);
}
console.log('PASS fast loops');

// for each: every object once and alone; pick by alterable value; set timer
{
  const objs = [5, 6, 6].map((v, i) => ({ id: i, handle: 1, objectType: 2, values: [v, 0], flags: [] }));
  const { ev } = interp([
    { conditions: [cond(2, -41, [ex(str('e'))])], actions: [act(2, 32, [{ value: 1 }, ex(num(1))]), add(0, num(1))] },
    { conditions: [cond(-5, -20, [{ value: 0 }, { value: { ...ex(num(6)).value, comparison: 0 } }])], actions: [] },
    { conditions: [cond(-4, -7, [{ value: { timer: 2000, loops: 0 } }])], actions: [add(1, num(1))] },
  ]);
  const fs = ev.rt.frameState;
  fs.getInstances = (h) => (h === 1 ? objs : []);
  fs.allActive = () => objs;
  for (const g of ev.groups) for (const c of g.conditionGroups.flat()) if (c.name === 'OnEachObject') c.objectInfo = 1;
  ev.rt.qualifiers = new Map();
  ev.forEachObject('E', objs);
  assert.equal(ev.getGlobalValue(0), 3);
  assert.equal(ev.missing.size, 0, [...ev.missing].join());
  ev.selected = new Map();
  const pick = ev.groups.flatMap((g) => g.conditionGroups.flat()).find((c) => c.name === 'PickAlterableValue');
  assert.ok(ev.checkCondition(pick));
  assert.deepEqual(ev.selected.get(1).map((i) => i.id), [1, 2]);
  ev.rt.time = 5; ev.rt.timeOffset = 0;
  ev.setTimer(1);
  assert.deepEqual([ev.rt.time, ev.rt.timeOffset], [1, -4]);
  ev.pollTimers();
  assert.equal(ev.getGlobalValue(1), 0);
  ev.rt.time = 2; ev.pollTimers(); ev.pollTimers();
  assert.equal(ev.getGlobalValue(1), 1);
}
console.log('PASS for each, pick by value, set timer');

{
  const rt = { game: { images: new Map() }, frameState: {} };
  const inst = new Instance(rt, { handle: 1, objectType: 2, properties: { values: { items: [7, -3], flags: 5 }, strings: { items: ['a'] } } }, 0, 0);
  assert.deepEqual(inst.values.slice(0, 3), [7, -3, 0]);
  assert.deepEqual(inst.flags.slice(0, 4), [true, false, true, false]);
}
console.log('PASS alterable values of Fusion 2.x');

// 1 literal, match of 4+15+2 at offset 1, then 2 literals
assert.deepEqual([...lz4Block(Uint8Array.from([0x1f, 9, 1, 0, 2, 0x20, 1, 2]), 24)], [...Array(22).fill(9), 1, 2]);
assert.throws(() => lz4Block(Uint8Array.from([0x10, 9, 5, 0]), 9));
console.log('PASS lz4');

{
  const entry = (slot, name) => {
    const text = [...`${name}\0\0`].map((c) => c.charCodeAt(0));
    return [16 + text.length, 0, slot, 0, 0x16, 0x25, 8, 0x59, 0, 0, 0, 0, 0, 0, 0, 0, ...text];
  };
  const list = readExtensions(null, Uint8Array.from([2, 0, 2, 0, ...entry(1, 'kcini.cox'), ...entry(0, 'DefMenuOps.cox')]));
  assert.deepEqual(list.map((x) => x.name), ['DefMenuOps', 'kcini']);
}
console.log('PASS extension list of MMF 1.5');

// KcButton / KCLIST of MMF 1.5: LOGFONT16 and packed strings
{
  const latin = (d) => String.fromCharCode(...d);
  const text = (t) => [...t].map((c) => c.charCodeAt(0));
  const font = [0xf5, 0xff, 0, 0, 0, 0, 0, 0, 0x90, 1, 0, 0, 0, 1, 0, 0, 0, 2, ...text('Arial'), ...Array(27).fill(0)];
  const button = Uint8Array.from([80, 0, 20, 0, 0, 0, 1, 0, 0, 0, ...font, ...Array(4).fill(0), 192, 192, 192, 0, ...Array(104).fill(0), 255, 255, 255, 255, 255, 255, ...Array(10).fill(0), ...text('Close\0Tip\0')]);
  assert.ok(latin(convertOldExtensionData('kcbutton', button, 'mmf1')).endsWith('\0Close\0Tip\0'));
  const list = Uint8Array.from([80, 0, 20, 0, ...font, ...Array(112).fill(0), 10, 0, 0, 0, 2, 0, 1, 0, 0, 0, ...Array(12).fill(0), ...text('Health\0Mana\0')]);
  assert.ok(latin(convertOldExtensionData('kclist', list, 'mmf1')).endsWith('\0Health\0Mana\0'));
}
console.log('PASS button and list of MMF 1.5');
