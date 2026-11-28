// Node harness: parse a built Fusion exe and dump the chunk inventory.
// Usage: node test/parse.mjs <path-to-exe>

import { readFile } from 'node:fs/promises';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { chunkName } from '../src/format/chunknames.js';

const path = process.argv[2];
if (!path) {
  console.error('usage: node test/parse.mjs <exe>');
  process.exit(1);
}

const buf = new Uint8Array(await readFile(path));
const { reader, pack } = openExe(buf);
console.log(`overlay/gamedata offset: ${pack.gameDataOffset}, unicode: ${pack.unicode}`);
console.log(`pack items: ${pack.items.map((i) => i.filename).join(', ') || '(none)'}`);

const gd = new GameData();
const seen = [];
gd.read(reader, {
  onChunk: (id, name, flag, data) => {
    seen.push(`  ${id} (${name}) flag=${flag} size=${data.length}`);
  },
});

console.log(`\nruntime ${gd.runtimeVersion}.${gd.runtimeSubversion}, product ${gd.productVersion}, build ${gd.productBuild}`);
console.log(`title:  ${JSON.stringify(gd.name)}`);
console.log(`author: ${JSON.stringify(gd.author)}`);
console.log(`copyright: ${JSON.stringify(gd.copyright)}`);
console.log(`editor file: ${JSON.stringify(gd.editorFilename)}`);
console.log(`2.5+: ${gd.twoFivePlus}, unicode: ${gd.unicode}`);
console.log(`\nchunks (${seen.length}):`);
console.log(seen.join('\n'));
