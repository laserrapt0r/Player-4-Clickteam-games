// Frame loader test:
//  1) Parse every frame of pong.exe and print details.
//  2) Sweep every exe under the corpus ($KNP_KORPUS) and parse
//     every frame of every game; report totals and failures.
// Usage: node test/frame.test.mjs [sweep-root]

import { KORPUS, PONG } from './korpus.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { parseFrame } from '../src/format/loaders/frame.js';

const FRAME_CHUNK = 13107;

function parseAllFrames(exeBytes) {
  const { reader } = openExe(exeBytes);
  const gd = new GameData();
  const framePayloads = [];
  gd.read(reader, {
    onChunk: (id, _name, _flag, data) => {
      if (id === FRAME_CHUNK) framePayloads.push(data);
    },
  });
  const settings = {
    unicode: gd.unicode,
    build: gd.productBuild,
    twoFivePlus: gd.twoFivePlus,
    decryptor: gd.decryptor,
  };
  return framePayloads.map((p) => parseFrame(new ByteReader(p), settings));
}

// --- Part 1: pong.exe in detail ---------------------------------------

const pongPath = PONG;
console.log(`=== ${pongPath} ===`);
const pongFrames = parseAllFrames(new Uint8Array(await readFile(pongPath)));
for (const [i, f] of pongFrames.entries()) {
  console.log(`\nFrame ${i}: ${JSON.stringify(f.name)}`);
  console.log(`  size: ${f.width}x${f.height}  bg: rgb(${f.background.r},${f.background.g},${f.background.b})`);
  console.log(`  instances: ${f.instances.length}  layers: ${f.layers.length}` +
    `  events: ${f.eventsData ? f.eventsData.length + ' bytes' : 'none'}` +
    `  unknown sub-chunks: [${f.unknownChunks.map((c) => c.id).join(', ')}]`);
  if (f.virtualRect) {
    const v = f.virtualRect;
    console.log(`  virtualRect: (${v.left},${v.top})-(${v.right},${v.bottom})`);
  }
  for (const l of f.layers) {
    console.log(`  layer: ${JSON.stringify(l.name)} visible=${l.flags.visible} coeff=(${l.xCoeff},${l.yCoeff})`);
  }
  for (const inst of f.instances.slice(0, 5)) {
    console.log(`  inst handle=${inst.handle} obj=${inst.objectInfo} x=${inst.x} y=${inst.y}` +
      ` parentType=${inst.parentType} layer=${inst.layer}`);
  }
}

// --- Part 2: sweep all exes --------------------------------------------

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
let gamesFailed = 0;
let skipped = 0;
let totalFrames = 0;
let totalInstances = 0;
const failures = [];

for (const exe of exes.sort()) {
  let bytes;
  let frames;
  try {
    bytes = new Uint8Array(await readFile(exe));
    frames = parseAllFrames(bytes);
  } catch (err) {
    // Not every .exe in the collection is a Fusion game (installer stubs
    // etc.) — only count it as a failure if the container opened fine.
    if (/missing PE header|not a fusion|no game data|overlay/i.test(err.message)) {
      skipped++;
      console.log(`skip  ${exe}  (not a Fusion game: ${err.message})`);
      continue;
    }
    gamesFailed++;
    failures.push({ exe, err });
    console.log(`FAIL  ${exe}  ${err.message}`);
    continue;
  }
  {
    const nInst = frames.reduce((n, f) => n + f.instances.length, 0);
    const nLayers = frames.reduce((n, f) => n + f.layers.length, 0);
    const unnamed = frames.filter((f) => !f.name).length;
    const noHeader = frames.filter((f) => f.width === 0 && f.height === 0).length;
    totalFrames += frames.length;
    totalInstances += nInst;
    gamesOk++;
    let note = '';
    if (unnamed) note += `  [${unnamed} unnamed]`;
    if (noHeader) note += `  [${noHeader} missing header]`;
    console.log(`ok    ${exe}  frames=${frames.length} instances=${nInst} layers=${nLayers}${note}`);
  }
}

console.log(`\ntotals: ${exes.length} exes, ${gamesOk} ok, ${gamesFailed} failed, ${skipped} skipped (non-Fusion), ` +
  `${totalFrames} frames, ${totalInstances} instances`);
if (failures.length) {
  console.log('\nfailures:');
  for (const { exe, err } of failures) console.log(`  ${exe}\n    ${err.stack.split('\n')[1] ?? ''} ${err.message}`);
  process.exit(1);
}
