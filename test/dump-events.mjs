// Readable dump of a game's frames / objects / event tables.
// Usage: node test/dump-events.mjs <exe|gam|cca|installer folder> [frameNumber(1-based)|all] [--objects]
// (old formats: the converted parsedEvents; a folder is loaded like
// test/headless.mjs does (installers unpacked), K&P banks beside a .gam are loaded)

import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { oldFormatKind, loadOldGame } from '../src/format/oldgame.js';
import { knpBanksFor } from '../src/format/knpload.js';
import { loadGameFile } from './headless.mjs';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { LOADERS } from '../src/format/loaders/index.js';
import { parseEvents } from '../src/format/loaders/events.js';
import {
  conditionName, actionName, expressionName, objectTypeName,
} from '../src/format/loaders/eventnames.js';

const [path, which = 'all', ...rest] = process.argv.slice(2);
const showObjects = rest.includes('--objects');
let gd;
if ((await stat(path)).isDirectory()) {
  // any folder the player can load (installers, self-extractors …)
  const r = await loadGameFile(path);
  if (!r.game) throw new Error(`nicht ladbar: ${r.fails.join('; ')}`);
  gd = r.game;
} else {
  const dir = path.replace(/\/[^/]*$/, '');
  const srcs = [];
  for (const f of await readdir(dir)) srcs.push({ path: join(dir, f), size: 0, read: async () => new Uint8Array(await readFile(join(dir, f))) });
  const file = path;
  const src = srcs.find((s) => s.path === file);
  const u8 = src ? await src.read() : new Uint8Array(await readFile(file));
  const kind = oldFormatKind(u8);
  if (kind === 'knp' || kind === 'tgf' || kind === 'mmf1') {
    gd = loadOldGame(u8, kind, kind === 'knp' ? { banks: await knpBanksFor(file, srcs) } : {});
  } else {
    gd = new GameData();
    gd.read(openExe(u8).reader, { loaders: LOADERS });
  }
}

const objName = (h) => {
  if (h === 0xffff || h === undefined) return '-';
  if (h & 0x8000) return `Q${h & 2047}`;
  const it = gd.frameItems.get(h);
  return it ? `${it.name}#${h}` : `#${h}`;
};

function exprStr(items) {
  return items.map((t) => {
    if (t.objectType === 0) return ({ 2: '+', 4: '-', 6: '*', 8: '/', 10: ' mod ', 12: '^', 14: '&', 16: '|', 18: 'xor' })[t.num] ?? `op${t.num}`;
    if (t.objectType === -1) {
      if (t.num === 0 || t.num === 23) return String(t.value);
      if (t.num === 3) return JSON.stringify(t.value);
      if (t.num === -1) return '(';
      if (t.num === -2) return ')';
      if (t.num === -3) return ',';
      if (t.num === 24) return `gv${t.value}`;
      if (t.num === 50) return `gs${t.value}`;
    }
    const n = expressionName(t.objectType, t.num) ?? `E(${t.objectType},${t.num})`;
    if (t.objectType >= 2 || t.objectType === -7) return `${n}("${objName(t.objectInfo)}"${t.value !== undefined ? `,${t.value}` : ''})`;
    return n;
  }).join(' ');
}

function paramStr(p) {
  const v = p.value;
  if (v === null || v === undefined) return `c${p.code}`;
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v.items)) return `${v.comparison !== undefined ? ['=', '<>', '<=', '<', '>=', '>'][v.comparison] ?? '' : ''}[${exprStr(v.items)}]`;
  const o = { ...v };
  if (o.objectInfo !== undefined) o.objectInfo = objName(o.objectInfo);
  if (o.position?.objectInfoParent !== undefined) o.position = { ...o.position, objectInfoParent: objName(o.position.objectInfoParent) };
  if (o.objectInfoParent !== undefined) o.objectInfoParent = objName(o.objectInfoParent);
  delete o.data;
  return JSON.stringify(o);
}

console.log(`game: ${gd.name}  frames: ${gd.frames.length}  build ${gd.productBuild}  frameHandles: ${JSON.stringify(gd.frameHandles)}`);
console.log(`header: ${JSON.stringify({ ...gd.header, controls: undefined }).slice(0, 400)}`);
gd.frames.forEach((f, i) => {
  if (which !== 'all' && +which !== i + 1) return;
  console.log(`\n=== Frame ${i + 1} "${f.name}" ${f.width}x${f.height} instances=${f.instances?.length}`);
  if (showObjects) {
    for (const inst of f.instances || []) {
      const it = gd.frameItems.get(inst.objectInfo);
      const mv = (it?.properties?.movements || []).map((m) => m.type).join(',');
      console.log(`  inst ${objName(inst.objectInfo)} type=${it ? objectTypeName(it.objectType) : '?'} @${inst.x},${inst.y} mv=[${mv}]`);
    }
  }
  if (!f.eventsData && !f.parsedEvents) return;
  const ev = f.parsedEvents || parseEvents(new ByteReader(f.eventsData), { unicode: gd.unicode, build: gd.productBuild, twoFivePlus: gd.twoFivePlus });
  ev.groups.forEach((g, gi) => {
    const conds = g.conditions.map((c) => {
      const n = conditionName(c.objectType, c.num) ?? `C(${c.objectType},${c.num})`;
      const ps = c.parameters.map(paramStr).join('; ');
      return `${c.otherFlags & 1 ? 'NOT ' : ''}${n}${c.flags & 32 ? '*' : ''}(${c.objectType >= 2 ? objName(c.objectInfo) : c.objectType < 0 && c.objectType > -7 ? '' : c.objectInfo}${ps ? ': ' + ps : ''})`;
    });
    console.log(`#${gi + 1}${g.flags ? ` f${g.flags}` : ''} IF ${conds.join(' AND ')}`);
    for (const a of g.actions) {
      const n = actionName(a.objectType, a.num) ?? `A(${a.objectType},${a.num})`;
      const ps = a.parameters.map(paramStr).join('; ');
      const who = a.objectType >= 2 ? objName(a.objectInfo) : a.objectType === -7 ? `P${a.objectInfo + 1}` : '';
      console.log(`     ${n}(${who}${ps ? ': ' + ps : ''})`);
    }
  });
});
