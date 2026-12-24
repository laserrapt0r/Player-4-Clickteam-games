// Frame Items (chunk 8745) test harness.
// Usage:
//   node test/objects.test.mjs <exe>      — dump every frame item of one exe
//   node test/objects.test.mjs --sweep <dir>  — parse all exes under dir/*/,
//     report per-objectType totals, movement-type histogram and failures.

import { KORPUS, PONG } from './korpus.mjs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { parseFrameItems } from '../src/format/loaders/objects.js';
import { ByteReader } from '../src/format/bytereader.js';

const FRAME_ITEMS = 8745;
const IMAGE_BANK = 26214;

function parse(buf) {
  const { reader } = openExe(buf);
  const gd = new GameData();
  let frameItemsData = null;
  let imageBankData = null;
  gd.read(reader, {
    onChunk: (id, name, flag, data) => {
      if (id === FRAME_ITEMS && !frameItemsData) frameItemsData = data;
      else if (id === IMAGE_BANK && !imageBankData) imageBankData = data;
    },
  });
  if (!frameItemsData) throw new Error('no Frame Items chunk (8745)');
  const items = parseFrameItems(new ByteReader(frameItemsData), {
    unicode: gd.unicode,
    build: gd.productBuild,
    decryptor: gd.decryptor,
  });
  return { gd, items, imageBankData };
}

// Collect the set of image handles present in the image bank (header walk only;
// enough to validate that animation frames resolve).
function imageBankHandles(data, build) {
  const handles = new Set();
  if (!data) return handles;
  try {
    const r = new ByteReader(data);
    const count = r.i32();
    for (let i = 0; i < count; i++) {
      // Image item: i16 handle? Old format: u32 handle, then chunk-like blob.
      // Items are stored as {u32 handle, then image data}; image data begins
      // with a compressed block (i32 decompSize, i32 compSize, zlib data).
      const handle = r.u32();
      handles.add(handle);
      const decompSize = r.i32();
      const compSize = r.i32();
      r.skip(compSize);
    }
  } catch {
    return handles; // partial set is fine for sanity checking
  }
  return handles;
}

function describeItem(item) {
  const p = item.properties;
  const bits = [`#${item.handle}`, item.typeName, JSON.stringify(item.name ?? '')];
  if (item.inkEffect) bits.push(`ink=${item.inkEffect}/${item.inkEffectValue}`);
  if (!p) { bits.push('(no properties)'); return bits.join(' '); }
  if (p.kind === 'backdrop') {
    bits.push(`img=${p.image} ${p.width}x${p.height} obstacle=${p.obstacleType} coll=${p.collisionMode}`);
  } else if (p.kind === 'quickBackdrop') {
    const s = p.shape;
    bits.push(`${p.width}x${p.height} obstacle=${p.obstacleType} shape=${s.shapeType} fill=${s.fillType}`
      + (s.image >= 0 ? ` motif=${s.image}` : ''));
  } else {
    const anims = p.animations ? p.animations.size : 0;
    let frameCount = 0;
    if (p.animations) {
      for (const a of p.animations.values()) {
        for (const d of a.directions.filter(Boolean)) frameCount += d.frames.length;
      }
    }
    bits.push(`anims=${anims}(${frameCount}f)`);
    if (p.movements.length) {
      bits.push(`mov=[${p.movements.map((m) => m.typeName).join(',')}]`);
    }
    if (p.values && p.values.items.length) bits.push(`vals=[${p.values.items.join(',')}]`);
    if (p.strings && p.strings.length) bits.push(`strs=${JSON.stringify(p.strings)}`);
    if (p.counter) bits.push(`counter{init=${p.counter.initial},min=${p.counter.minimum},max=${p.counter.maximum}}`);
    if (p.counters) {
      bits.push(`display{${p.counters.displayTypeName},${p.counters.width}x${p.counters.height}`
        + (p.counters.frames ? `,frames=${p.counters.frames.length}` : '')
        + (p.counters.shape ? `,shapeFill=${p.counters.shape.fillType}` : '') + '}');
    }
    if (p.text) {
      bits.push(`text{${p.text.width}x${p.text.height},pars=${p.text.paragraphs.length},`
        + `first=${JSON.stringify(p.text.paragraphs[0]?.value ?? '').slice(0, 60)}}`);
    }
    if (p.extension) bits.push(`ext{id=${p.extension.id},data=${p.extension.data.length}b}`);
    bits.push(`ident=${JSON.stringify(p.identifier)}`);
  }
  return bits.join(' ');
}

async function findExes(root) {
  const out = [];
  for (const entry of await readdir(root)) {
    const dir = join(root, entry);
    if (!(await stat(dir)).isDirectory()) continue;
    for (const f of await readdir(dir)) {
      if (f.toLowerCase().endsWith('.exe')) out.push(join(dir, f));
    }
  }
  return out.sort();
}

const args = process.argv.slice(2);

if (args[0] === '--sweep') {
  const root = args[1] ?? KORPUS;
  const exes = await findExes(root);
  const typeHist = new Map();
  const movHist = new Map();
  const failures = [];
  const skipped = [];
  let totalItems = 0;
  let totalFrameRefs = 0;
  let badFrameRefs = 0;

  for (const exe of exes) {
    let buf;
    try {
      buf = new Uint8Array(await readFile(exe));
    } catch (e) {
      failures.push({ exe, error: `read: ${e.message}` });
      continue;
    }
    try {
      const { gd, items, imageBankData } = parse(buf);
      const bank = imageBankHandles(imageBankData, gd.productBuild);
      totalItems += items.size;
      for (const item of items.values()) {
        const key = `${item.objectType} ${item.typeName}`;
        typeHist.set(key, (typeHist.get(key) ?? 0) + 1);
        const p = item.properties;
        if (p && p.kind === 'common') {
          for (const m of p.movements) {
            const mk = `${m.type} ${m.typeName}`;
            movHist.set(mk, (movHist.get(mk) ?? 0) + 1);
          }
          if (p.animations && bank.size) {
            for (const a of p.animations.values()) {
              for (const d of a.directions.filter(Boolean)) {
                for (const f of d.frames) {
                  totalFrameRefs++;
                  if (!bank.has(f)) badFrameRefs++;
                }
              }
            }
          }
        }
      }
      console.log(`ok   ${exe}  build=${gd.productBuild} unicode=${gd.unicode} items=${items.size}`);
    } catch (e) {
      if (/missing PE header|missing MZ header/.test(e.message)) {
        // 16-bit installer stubs etc. — not Fusion games at all.
        skipped.push({ exe, error: e.message });
        console.log(`skip ${exe}  (${e.message})`);
      } else {
        failures.push({ exe, error: e.message });
        console.log(`FAIL ${exe}  ${e.message}`);
      }
    }
  }

  console.log(`\n=== sweep: ${exes.length} exes, ${totalItems} frame items, `
    + `${failures.length} failures, ${skipped.length} skipped (non-PE) ===`);
  console.log('\nobjectType histogram:');
  for (const [k, v] of [...typeHist].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(v).padStart(6)}  ${k}`);
  }
  console.log('\nmovement-type histogram:');
  for (const [k, v] of [...movHist].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(v).padStart(6)}  ${k}`);
  }
  console.log(`\nanimation frame refs: ${totalFrameRefs}, unresolved in image bank: ${badFrameRefs}`);
  if (failures.length) {
    console.log('\nfailures:');
    for (const f of failures) console.log(`  ${f.exe}: ${f.error}`);
    process.exitCode = 1;
  }
} else {
  const path = args[0] ?? PONG;
  const buf = new Uint8Array(await readFile(path));
  const { gd, items, imageBankData } = parse(buf);
  console.log(`${path}: build=${gd.productBuild} unicode=${gd.unicode} items=${items.size}\n`);
  for (const item of items.values()) {
    console.log(describeItem(item));
  }
  const bank = imageBankHandles(imageBankData, gd.productBuild);
  if (bank.size) {
    let total = 0, bad = 0;
    for (const item of items.values()) {
      const p = item.properties;
      if (p?.kind === 'common' && p.animations) {
        for (const a of p.animations.values()) {
          for (const d of a.directions.filter(Boolean)) {
            for (const f of d.frames) { total++; if (!bank.has(f)) bad++; }
          }
        }
      }
    }
    console.log(`\nimage bank handles: ${bank.size}; anim frame refs ${total}, unresolved ${bad}`);
  }
}
