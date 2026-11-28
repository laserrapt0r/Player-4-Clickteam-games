// Static census over the corpus: every condition/action/expression,
// object type, movement type and extension that occurs in any frame of any
// game, checked against the interpreter's dispatch tables. Sorted by the
// number of affected games.
// Usage: node test/census.mjs [corpus-root] [--all]   (--all lists implemented too)
// Default root: $KNP_KORPUS or /k/sp/SPGames_knp (container mount).

import { KORPUS } from './korpus.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { LOADERS } from '../src/format/loaders/index.js';
import { parseEvents } from '../src/format/loaders/events.js';
import {
  conditionName, actionName, expressionName, objectTypeName,
} from '../src/format/loaders/eventnames.js';
import { MOVEMENT_TYPE_NAMES } from '../src/format/loaders/objects.js';
import { CONDITIONS } from '../src/runtime/events/conditions.js';
import { ACTIONS } from '../src/runtime/events/actions.js';
import { EXPRESSIONS } from '../src/runtime/events/expressions.js';
import { extensionFor } from '../src/runtime/extensions.js';

const args = process.argv.slice(2);
const listAll = args.includes('--all');
const root = args.find((a) => !a.startsWith('--')) ?? KORPUS;

const SUPPORTED_TYPES = new Set([0, 1, 2, 3, 4, 5, 6, 7, 9]);
const SUPPORTED_MOVEMENTS = new Set([0, 1, 2, 3, 4, 5, 9]);
// expression tokens handled inline by the evaluator
const INLINE_EXPR = new Set(['-1:0', '-1:3', '-1:23', '-1:24', '-1:50', '-1:-1', '-1:-2', '-1:-3']);

const table = new Map(); // key -> {games:Set, count, implemented}
function note(key, game, implemented) {
  let e = table.get(key);
  if (!e) { e = { games: new Set(), count: 0, implemented }; table.set(key, e); }
  e.games.add(game);
  e.count++;
}

function typeLabel(gd, t) {
  if (t >= 32) return `Extension[${gd.extensions?.[t - 32]?.name ?? t - 32}]`;
  return objectTypeName(t);
}

function walkExpr(gd, game, items) {
  for (const t of items) {
    if (t.objectType === 0) continue; // operators
    const k = `${t.objectType}:${t.num}`;
    if (t.objectType === -1 && INLINE_EXPR.has(k)) continue;
    const name = expressionName(t.objectType, t.num);
    note(`expression ${typeLabel(gd, t.objectType)}.${name ?? `(${t.objectType},${t.num})`}`,
      game, !!(name && EXPRESSIONS[name]));
  }
}

function walkParams(gd, game, params) {
  for (const p of params || []) {
    const v = p.value;
    if (v && Array.isArray(v.items)) walkExpr(gd, game, v.items);
  }
}

const exes = [];
for (const dir of await readdir(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  for (const f of await readdir(join(root, dir.name))) {
    if (/\.exe$/i.test(f) && !/setup/i.test(f)) exes.push({ game: dir.name, path: join(root, dir.name, f) });
  }
}

let games = 0;
const failures = [];
for (const { game, path } of exes.sort((a, b) => a.game.localeCompare(b.game))) {
  let gd;
  try {
    const { reader } = openExe(new Uint8Array(await readFile(path)));
    gd = new GameData();
    gd.read(reader, { loaders: LOADERS });
  } catch (err) {
    failures.push(`${game}: ${err.message}`);
    continue;
  }
  games++;
  const usedHandles = new Set();
  for (const frame of gd.frames) {
    for (const inst of frame.instances || []) usedHandles.add(inst.objectInfo);
    if (!frame.eventsData) continue;
    let parsed;
    try {
      parsed = parseEvents(new ByteReader(frame.eventsData), {
        unicode: gd.unicode, build: gd.productBuild, twoFivePlus: gd.twoFivePlus,
      });
    } catch (err) {
      failures.push(`${game} frame ${frame.name}: ${err.message}`);
      continue;
    }
    for (const g of parsed.groups) {
      for (const c of g.conditions) {
        const name = conditionName(c.objectType, c.num);
        note(`condition ${typeLabel(gd, c.objectType)}.${name ?? `(${c.objectType},${c.num})`}`,
          game, !!(name && CONDITIONS[name])
            || !!(c.num <= -81 && extensionFor(gd, c.objectType)?.conditions?.[-c.num - 81]));
        if (c.otherFlags & 1) note(`negated ${name ?? c.num}`, game, true);
        walkParams(gd, game, c.parameters);
      }
      for (const a of g.actions) {
        const name = actionName(a.objectType, a.num);
        note(`action ${typeLabel(gd, a.objectType)}.${name ?? `(${a.objectType},${a.num})`}`,
          game, !!(name && ACTIONS[name])
            || !!(a.num >= 80 && extensionFor(gd, a.objectType)?.actions?.[a.num - 80]));
        walkParams(gd, game, a.parameters);
        for (const p of a.parameters) {
          const oi = p.value?.objectInfo;
          if (oi !== undefined && (p.code === 9 || p.code === 18 || p.code === 21)) usedHandles.add(oi);
        }
      }
      if (g.flags) for (let b = 0; b < 16; b++) if (g.flags & (1 << b)) note(`groupflag bit${b}`, game, true);
    }
  }
  for (const h of usedHandles) {
    const item = gd.frameItems?.get(h);
    if (!item) continue;
    const t = item.objectType;
    note(`objectType ${typeLabel(gd, t)}`, game, SUPPORTED_TYPES.has(t) || !!extensionFor(gd, t));
    for (const m of item.properties?.movements || []) {
      const ext = m.type === 14 && m.data?.name ? `[${m.data.name}]` : '';
      note(`movement ${MOVEMENT_TYPE_NAMES[m.type] ?? m.type}${ext}`, game, SUPPORTED_MOVEMENTS.has(m.type));
    }
  }
}

console.log(`census: ${games} games, root ${root}`);
const rows = [...table.entries()]
  .filter(([, e]) => listAll || !e.implemented)
  .sort((a, b) => b[1].games.size - a[1].games.size || b[1].count - a[1].count);
for (const [key, e] of rows) {
  const names = [...e.games].slice(0, 4).join(', ');
  console.log(`${String(e.games.size).padStart(3)} ${String(e.count).padStart(6)} ${e.implemented ? 'ok  ' : 'MISS'} ${key}   (${names}${e.games.size > 4 ? ', …' : ''})`);
}
if (failures.length) {
  console.log('\nfailures:');
  for (const f of failures) console.log(`  ${f}`);
}
