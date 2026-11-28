// Events loader test:
//  1) Parse every frame's events of pong.exe and pretty-print frames 1+2 as
//     pseudo-code ("IF ... THEN ...") — human-recognizable Pong logic is the
//     acceptance test.
//  2) Sweep every exe under the corpus ($KNP_KORPUS) parsing all
//     frames' events; report totals, opcode/parameter histograms, failures.
// Usage: node test/events.test.mjs [sweep-root]

import { KORPUS, PONG } from './korpus.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { inflateZlib } from '../src/format/inflate.js';
import { parseFrame } from '../src/format/loaders/frame.js';
import { parseEvents } from '../src/format/loaders/events.js';
import {
  conditionName, actionName, expressionName, parameterName,
  objectTypeName, comparisonOperators,
} from '../src/format/loaders/eventnames.js';

const FRAME_CHUNK = 13107;
const FRAMEITEMS_CHUNK = 8745;
const OBJINFO_HEADER = 17476;
const OBJINFO_NAME = 17477;
const OBJINFO_LAST = 32639;

// --- game loading -------------------------------------------------------

function readSubChunk(reader, settings) {
  if (reader.remaining() < 8) return null;
  const id = reader.i16();
  const flag = reader.i16();
  const size = reader.i32();
  const raw = reader.bytes(size);
  let data = raw;
  if (flag === 1) {
    const r = new ByteReader(raw);
    const decompSize = r.i32();
    const compSize = r.i32();
    data = inflateZlib(r.bytes(compSize), decompSize);
  } else if (flag === 2) {
    data = settings.decryptor.transformChunk(raw.slice());
  } else if (flag === 3) {
    data = settings.decryptor.decodeMode3(raw, id, settings.build);
  }
  return { id, flag, data };
}

// Minimal frame-items parse: handle -> {name, objectType}.
function parseObjectNames(payload, settings) {
  const reader = new ByteReader(payload);
  const count = reader.u32();
  const items = new Map();
  for (let i = 0; i < count; i++) {
    const item = { handle: null, objectType: null, name: null };
    for (;;) {
      const chunk = readSubChunk(reader, settings);
      if (chunk === null || chunk.id === OBJINFO_LAST) break;
      const r = new ByteReader(chunk.data);
      if (chunk.id === OBJINFO_HEADER) {
        item.handle = r.i16();
        item.objectType = r.i16();
      } else if (chunk.id === OBJINFO_NAME) {
        item.name = r.string(settings.unicode);
      }
    }
    if (item.handle !== null) items.set(item.handle, item);
  }
  return items;
}

function loadGame(exeBytes) {
  const { reader } = openExe(exeBytes);
  const gd = new GameData();
  const framePayloads = [];
  let frameItemsPayload = null;
  gd.read(reader, {
    onChunk: (id, _name, _flag, data) => {
      if (id === FRAME_CHUNK) framePayloads.push(data);
      if (id === FRAMEITEMS_CHUNK) frameItemsPayload = data;
    },
  });
  const settings = {
    unicode: gd.unicode,
    build: gd.productBuild,
    twoFivePlus: gd.twoFivePlus,
    decryptor: gd.decryptor,
  };
  const frames = framePayloads.map((p) => parseFrame(new ByteReader(p), settings));
  const objects = frameItemsPayload
    ? parseObjectNames(frameItemsPayload, settings)
    : new Map();
  const events = frames.map((f) => (f.eventsData
    ? parseEvents(new ByteReader(f.eventsData), settings)
    : null));
  return { gd, settings, frames, objects, events };
}

// --- pseudo-code printer --------------------------------------------------

function objName(objects, objectInfo, objectType) {
  const item = objects.get(objectInfo);
  if (item && item.name) return `[${item.name.replace(/\s+/g, ' ').slice(0, 24)}]`;
  if (objectType !== undefined && objectType < 2) return `[${objectTypeName(objectType)}]`;
  return `[obj#${objectInfo}]`;
}

const OPERATOR_TOKENS = {
  2: '+', 4: '-', 6: '*', 8: '/', 10: 'mod', 12: 'pow', 14: 'and', 16: 'or', 18: 'xor',
};

function renderToken(tok, objects) {
  if (tok.objectType === 0) return OPERATOR_TOKENS[tok.num] ?? `op${tok.num}`;
  if (tok.objectType === -1) {
    switch (tok.num) {
      case -1: return '(';
      case -2: return ')';
      case -3: return ',';
      case 0: return String(tok.value);
      case 3: return JSON.stringify(tok.value);
      case 23: return String(tok.value);
      case 24: return `global(${tok.value})`;
      case 50: return `globalstr(${tok.value})`;
      default: {
        const name = expressionName(-1, tok.num);
        return name ?? `sys:${tok.num}`;
      }
    }
  }
  const name = expressionName(tok.objectType, tok.num) ?? `expr${tok.num}`;
  if (tok.objectInfo !== undefined) {
    const base = `${objName(objects, tok.objectInfo, tok.objectType)}.${name}`;
    return tok.value !== undefined ? `${base}(${tok.value})` : base;
  }
  return name;
}

function renderExpression(exprValue, objects, withComparison) {
  const body = exprValue.items.map((t) => renderToken(t, objects)).join(' ');
  if (withComparison) {
    return `${comparisonOperators[exprValue.comparison] ?? '?'} ${body}`;
  }
  return body;
}

const DIRECTION_NAMES = ['right', 'up-right', 'up', 'up-left', 'left',
  'down-left', 'down', 'down-right'];

function renderDirection(mask) {
  const dirs = [];
  for (let i = 0; i < 32; i++) {
    if (mask & (1 << i)) dirs.push(i % 4 === 0 ? DIRECTION_NAMES[i / 4] : `dir${i}`);
  }
  return dirs.length ? dirs.join('|') : `dirmask(${mask})`;
}

// Codes where the expression compares against something (has an operator).
const COMPARISON_CODES = new Set([23, 27, 28, 42, 46]);

function renderParam(param, objects) {
  const { code, value } = param;
  if (value === null || value === undefined) return parameterName(code) ?? `p${code}`;
  switch (code) {
    case 1: // OBJECT
      return objName(objects, value.objectInfo, value.objectType);
    case 2: case 13:
      return `every ${value.timer ?? value.delay}ms`;
    case 42:
      return `${comparisonOperators[value.comparison] ?? '?'} ${value.timer}ms`;
    case 6: case 7: case 35: case 36:
      return `sample "${value.name ?? value.handle}"`;
    case 9: case 21:
      return `${objName(objects, value.objectInfo)} at (${value.position.x},${value.position.y})` +
        (value.position.objectInfoParent !== 0xffff
          ? ` from ${objName(objects, value.position.objectInfoParent)}` : '');
    case 14: case 44:
      return `key(${value})`;
    case 15: case 22: case 45: case 52: case 53: case 54: case 59: case 62:
      return renderExpression(value, objects, false);
    case 23: case 27: case 28: case 46:
      return renderExpression(value, objects, true);
    case 16:
      return `(${value.x},${value.y})` +
        (value.objectInfoParent !== 0xffff && value.typeParent !== 0
          ? ` rel ${objName(objects, value.objectInfoParent)}` : '');
    case 18:
      return `${objName(objects, value.objectInfo)} speed ${value.shootSpeed}` +
        ` at (${value.position.x},${value.position.y})`;
    case 19:
      return `zone(${value.x1},${value.y1})-(${value.x2},${value.y2})`;
    case 24:
      return `rgb(${value.r},${value.g},${value.b})`;
    case 32:
      return `${['left', 'middle', 'right'][value.button] ?? value.button} click` +
        (value.double ? ' (double)' : '');
    case 33:
      return `program "${value.filename}" ${value.command ?? ''}`.trim();
    case 38:
      return `group "${value.name}"`;
    case 39:
      return `group #${value.id}`;
    case 40: case 41: case 63: case 64:
      return JSON.stringify(value);
    case 47: case 51:
      return `${value.value1},${value.value2}`;
    case 49:
      return `global(${value})`;
    case 50:
      return `alterable(${value})`;
    case 56:
      return renderDirection(value);
    case 55:
      return `ext(type=${value.type},code=${value.code},${value.data.length}b)`;
    case 68:
      return `multivar[${value.values.map((v) => `alt(${v.index})${comparisonOperators[v.op] ?? '?'}${v.value}`).join(', ')}]`;
    case 69:
      return `childevent(${value.ois.length / 2})`;
    default:
      if (typeof value === 'number' || typeof value === 'string') return String(value);
      return JSON.stringify(value);
  }
}

function renderAce(ace, kind, objects) {
  const name = kind === 'cond'
    ? conditionName(ace.objectType, ace.num)
    : actionName(ace.objectType, ace.num);
  let subject = '';
  if (ace.objectType >= 2) subject = `${objName(objects, ace.objectInfo, ace.objectType)} `;
  else if (ace.objectType < -1) subject = `${objectTypeName(ace.objectType)}: `;
  const opcode = name ?? `(${ace.objectType},${ace.num})`;
  const params = ace.parameters.map((p) => renderParam(p, objects)).join(', ');
  const negated = kind === 'cond' && (ace.otherFlags & 1) ? 'NOT ' : '';
  return `${negated}${subject}${opcode}${params ? ' ' + params : ''}`;
}

function printFrameEvents(frameIndex, frame, events, objects) {
  console.log(`\n--- Frame ${frameIndex}: ${JSON.stringify(frame.name)} ---`);
  if (!events) { console.log('  (no events)'); return; }
  console.log(`  maxObjects=${events.maxObjects} players=${events.numberOfPlayers} ` +
    `qualifiers=${events.qualifiers.length} groups=${events.groups.length}`);
  for (const [gi, g] of events.groups.entries()) {
    const conds = g.conditions.map((c) => renderAce(c, 'cond', objects));
    const acts = g.actions.map((a) => renderAce(a, 'act', objects));
    console.log(`  [${String(gi + 1).padStart(2)}] IF ${conds.join(' AND ') || '(none)'}`);
    for (const a of acts) console.log(`       THEN ${a}`);
  }
}

// --- Part 1: pong.exe ----------------------------------------------------

const pongPath = PONG;
console.log(`=== ${pongPath} ===`);
const pong = loadGame(new Uint8Array(await readFile(pongPath)));
console.log(`build=${pong.settings.build} unicode=${pong.settings.unicode} ` +
  `frames=${pong.frames.length} objects=${pong.objects.size}`);
for (let idx = 0; idx < pong.frames.length; idx++) {
  printFrameEvents(idx + 1, pong.frames[idx], pong.events[idx], pong.objects);
}

// --- Part 2: sweep --------------------------------------------------------

const root = process.argv[2] ?? KORPUS;
console.log(`\n=== sweep: ${root} ===`);

const exes = [];
for (const dir of await readdir(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  for (const f of await readdir(join(root, dir.name))) {
    if (f.toLowerCase().endsWith('.exe')) exes.push(join(root, dir.name, f));
  }
}

let gamesOk = 0;
let totalGroups = 0;
let totalConditions = 0;
let totalActions = 0;
let totalParameters = 0;
const condHist = new Map();
const actHist = new Map();
const paramHist = new Map();
const failures = [];

const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

for (const exe of exes.sort()) {
  try {
    const { events } = loadGame(new Uint8Array(await readFile(exe)));
    let nGroups = 0, nConds = 0, nActs = 0;
    for (const ev of events) {
      if (!ev) continue;
      nGroups += ev.groups.length;
      for (const g of ev.groups) {
        for (const c of g.conditions) {
          nConds++;
          bump(condHist, `${c.objectType},${c.num}`);
          for (const p of c.parameters) { totalParameters++; bump(paramHist, p.code); }
        }
        for (const a of g.actions) {
          nActs++;
          bump(actHist, `${a.objectType},${a.num}`);
          for (const p of a.parameters) { totalParameters++; bump(paramHist, p.code); }
        }
      }
    }
    totalGroups += nGroups;
    totalConditions += nConds;
    totalActions += nActs;
    gamesOk++;
    console.log(`ok    ${exe}  groups=${nGroups} conditions=${nConds} actions=${nActs}`);
  } catch (err) {
    if (err.message.startsWith('exe:')) {
      // Not a Fusion game (e.g. a 16-bit installer stub); skip.
      console.log(`skip  ${exe}  ${err.message}`);
      continue;
    }
    failures.push({ exe, err });
    console.log(`FAIL  ${exe}  ${err.message}`);
  }
}

console.log(`\ntotals: ${exes.length} exes, ${gamesOk} ok, ${failures.length} failed`);
console.log(`groups=${totalGroups} conditions=${totalConditions} actions=${totalActions} parameters=${totalParameters}`);

function printHist(title, hist, nameFn, top = 30) {
  console.log(`\n${title}:`);
  const rows = [...hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);
  for (const [key, count] of rows) {
    console.log(`  ${String(count).padStart(7)}  ${key}  ${nameFn(key) ?? '?'}`);
  }
}

printHist('top 30 condition opcodes', condHist, (key) => {
  const [t, n] = key.split(',').map(Number);
  return `${objectTypeName(t)}.${conditionName(t, n) ?? '?'}`;
});
printHist('top 30 action opcodes', actHist, (key) => {
  const [t, n] = key.split(',').map(Number);
  return `${objectTypeName(t)}.${actionName(t, n) ?? '?'}`;
});
printHist('parameter codes', paramHist, (key) => parameterName(Number(key)), 100);

if (failures.length) {
  console.log('\nfailures:');
  for (const { exe, err } of failures) {
    console.log(`  ${exe}\n    ${err.stack.split('\n')[1] ?? ''} ${err.message}`);
  }
  process.exit(1);
}
