// Node harness: parse the image bank of a built Fusion exe and dump a few
// decoded images for visual inspection.
// Usage: node test/imagebank.test.mjs [exe] [dumpDir]   (default: South Pong)

import { PONG } from './korpus.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { ByteReader } from '../src/format/bytereader.js';
import { inflateZlib } from '../src/format/inflate.js';
import { parseImageBank, parseImageHandles } from '../src/format/loaders/imagebank.js';

// Extract the 256-color palette from a Frame chunk (13107): its payload is
// a nested chunk stream; FramePalette is sub-chunk 13111 (skip 4 bytes,
// then 256 x RGBA).
function framePalette(gd, frameData) {
  const r = new ByteReader(frameData);
  while (r.remaining() >= 8) {
    const id = r.i16();
    const flag = r.i16();
    const size = r.i32();
    let data = r.bytes(size);
    if (id !== 13111) continue;
    if (flag === 1) {
      const sr = new ByteReader(data);
      const decompSize = sr.i32();
      const compSize = sr.i32();
      data = inflateZlib(sr.bytes(compSize), decompSize);
    } else if (flag === 2) {
      data = gd.decryptor.transformChunk(data.slice());
    } else if (flag === 3) {
      data = gd.decryptor.decodeMode3(data, id, gd.productBuild);
    }
    const pr = new ByteReader(data);
    pr.skip(4);
    const pal = [];
    for (let i = 0; i < 256; i++) pal.push(pr.color());
    return pal;
  }
  return null;
}

const path = process.argv[2] ?? PONG;
const dumpDir = process.argv[3] ?? null;
if (!path) {
  console.error('usage: node test/imagebank.test.mjs [exe] [dumpDir]');
  process.exit(1);
}

function ppm(item) {
  // P6 on magenta background where alpha == 0 (or blended for partial alpha).
  const { width: w, height: h, rgba } = item;
  const header = Buffer.from(`P6\n${w} ${h}\n255\n`, 'ascii');
  const body = Buffer.alloc(w * h * 3);
  const bg = [255, 0, 255];
  for (let i = 0; i < w * h; i++) {
    const a = rgba[i * 4 + 3] / 255;
    for (let c = 0; c < 3; c++) {
      body[i * 3 + c] = Math.round(rgba[i * 4 + c] * a + bg[c] * (1 - a));
    }
  }
  return Buffer.concat([header, body]);
}

function pam(item) {
  // PAM RGB_ALPHA: raw RGBA, viewable with e.g. ImageMagick / pamtopng.
  const { width: w, height: h, rgba } = item;
  const header = Buffer.from(
    `P7\nWIDTH ${w}\nHEIGHT ${h}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`,
    'ascii');
  return Buffer.concat([header, Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)]);
}

const buf = new Uint8Array(await readFile(path));
const { reader } = openExe(buf);
const gd = new GameData();
const chunks = new Map();
let firstFrame = null;
gd.read(reader, {
  onChunk: (id, name, flag, data) => {
    if (id === 26214 || id === 21845) chunks.set(id, data);
    if (id === 13107 && !firstFrame) firstFrame = data;
  },
});

console.log(`${basename(path)}: build ${gd.productBuild}, unicode ${gd.unicode}, 2.5+ ${gd.twoFivePlus}`);

if (chunks.has(21845)) {
  const handles = parseImageHandles(new ByteReader(chunks.get(21845)));
  console.log(`image handles chunk: ${handles.length} entries, first 8: [${handles.slice(0, 8).join(', ')}]`);
} else {
  console.log('no Image Handles chunk (21845)');
}

if (!chunks.has(26214)) {
  console.log('no Images chunk (26214)');
  process.exit(0);
}

const palette = firstFrame ? framePalette(gd, firstFrame) : null;
console.log(`frame palette: ${palette ? '256 colors' : 'none'}`);

const settings = { unicode: gd.unicode, build: gd.productBuild, twoFivePlus: gd.twoFivePlus, palette };
const images = parseImageBank(new ByteReader(chunks.get(26214)), settings);
console.log(`images: ${images.size}`);

const modeHist = new Map();
for (const img of images.values()) {
  const key = `mode ${img.gfxMode}${img.flags.alpha ? '+alpha' : ''}${img.flags.rle || img.flags.rleW || img.flags.rleT ? '+rle' : ''}${img.flags.lzx ? '+lzx' : ''}`;
  modeHist.set(key, (modeHist.get(key) ?? 0) + 1);
}
for (const [k, v] of [...modeHist].sort()) console.log(`  ${k}: ${v}`);

let i = 0;
for (const img of images.values()) {
  if (i++ >= 12) { console.log(`  ... (${images.size - 12} more)`); break; }
  console.log(`  #${img.handle}: ${img.width}x${img.height} mode=${img.gfxMode} flags=0x${img.flags.value.toString(16)} hot=(${img.hotspotX},${img.hotspotY}) act=(${img.actionX},${img.actionY}) trans=(${img.transparent.r},${img.transparent.g},${img.transparent.b})`);
}

if (dumpDir) {
  await mkdir(dumpDir, { recursive: true });
  // Pick the 4 most "colorful" reasonably-sized images (distinct RGBA words
  // in a subsample) so the dumps are visually meaningful.
  const scored = [...images.values()]
    .filter((im) => im.width >= 16 && im.height >= 16)
    .map((im) => {
      const seen = new Set();
      const step = Math.max(1, Math.floor((im.width * im.height) / 4096));
      for (let p = 0; p < im.width * im.height; p += step) {
        seen.add(
          (im.rgba[p * 4] << 24) | (im.rgba[p * 4 + 1] << 16) |
          (im.rgba[p * 4 + 2] << 8) | im.rgba[p * 4 + 3]);
      }
      return [seen.size, im];
    })
    .sort((a, b) => b[0] - a[0]);
  const picks = scored.slice(0, 4).map(([, im]) => im);
  const tag = basename(path).replace(/\.[^.]*$/, '');
  for (const img of picks) {
    const name = `${tag}-${img.handle}-${img.width}x${img.height}-m${img.gfxMode}`;
    await writeFile(join(dumpDir, `${name}.ppm`), ppm(img));
  }
  if (picks.length) {
    const img = picks[0];
    await writeFile(join(dumpDir, `${tag}-${img.handle}.pam`), pam(img));
  }
  console.log(`dumped ${picks.length} ppm + 1 pam to ${dumpDir}`);
}
