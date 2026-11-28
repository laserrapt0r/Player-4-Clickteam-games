// Full-pipeline integration test: parse a game exe with ALL loaders wired
// (as the browser app does) and render frame stills to PPM via a small
// software renderer, so the result can be inspected without a browser.
// Usage: node test/integrate.test.mjs [exe] [--sweep dir] [--dump outdir]

import { KORPUS, PONG } from './korpus.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { LOADERS } from '../src/format/loaders/index.js';

function parseGame(buf) {
  const { reader } = openExe(buf);
  const gd = new GameData();
  gd.read(reader, { loaders: LOADERS });
  return gd;
}

// --- minimal software renderer mirroring src/runtime/render.js ---

function blit(fb, W, H, img, dx, dy) {
  if (!img || !img.rgba) return;
  const { width: w, height: h, rgba } = img;
  for (let y = 0; y < h; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= H) continue;
    for (let x = 0; x < w; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= W) continue;
      const si = (y * w + x) * 4;
      const a = rgba[si + 3];
      if (a === 0) continue;
      const di = (ty * W + tx) * 3;
      fb[di] = rgba[si];
      fb[di + 1] = rgba[si + 1];
      fb[di + 2] = rgba[si + 2];
    }
  }
}

function fillRect(fb, W, H, x0, y0, w, h, c) {
  for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
      const di = (y * W + x) * 3;
      fb[di] = c.r; fb[di + 1] = c.g; fb[di + 2] = c.b;
    }
  }
}

function firstImageOf(item) {
  const p = item.properties;
  if (!p) return null;
  if (item.objectType === 1) return p.image ?? null;
  const anims = p.animations;
  if (!anims) return null;
  const list = anims instanceof Map ? [...anims.values()] : Object.values(anims);
  for (const anim of list) {
    for (const dir of anim?.directions || []) {
      if (dir?.frames?.length) return dir.frames[0];
    }
  }
  return null;
}

function renderStill(gd, frame, W, H) {
  const fb = new Uint8Array(W * H * 3);
  const bg = frame.background || { r: 255, g: 255, b: 255 };
  fillRect(fb, W, H, 0, 0, W, H, bg);
  const draw = [];
  for (const inst of frame.instances || []) {
    const item = gd.frameItems.get(inst.objectInfo);
    if (!item) continue;
    draw.push([item.objectType <= 1 ? 0 : 1, inst, item]);
  }
  draw.sort((a, b) => a[0] - b[0]);
  for (const [, inst, item] of draw) {
    const p = item.properties || {};
    if (item.objectType === 0) { // quickbackdrop
      const shape = p.shape || {};
      const c = shape.color1 || shape.borderColor || { r: 128, g: 128, b: 128 };
      fillRect(fb, W, H, inst.x, inst.y, p.width || 32, p.height || 32, c);
      continue;
    }
    const handle = firstImageOf(item);
    if (handle == null) continue;
    const img = gd.images.get(handle);
    if (!img) continue;
    const hx = item.objectType === 1 ? 0 : img.hotspotX || 0;
    const hy = item.objectType === 1 ? 0 : img.hotspotY || 0;
    blit(fb, W, H, img, inst.x - hx, inst.y - hy);
  }
  return fb;
}

async function dumpPpm(path, fb, W, H) {
  const header = Buffer.from(`P6\n${W} ${H}\n255\n`);
  await writeFile(path, Buffer.concat([header, Buffer.from(fb)]));
}

// --- main ---

const args = process.argv.slice(2);
if (args[0] === '--sweep') {
  const root = args[1] || KORPUS;
  let ok = 0, fail = 0;
  for (const dir of readdirSync(root)) {
    const full = join(root, dir);
    if (!statSync(full).isDirectory()) continue;
    for (const f of readdirSync(full)) {
      if (!/\.exe$/i.test(f) || /setup/i.test(f)) continue;
      try {
        const gd = parseGame(new Uint8Array(await readFile(join(full, f))));
        const nFrames = gd.frames.length;
        const nEvents = gd.frames.filter((fr) => fr.eventsData).length;
        console.log(`OK   ${f}: ${gd.name} — frames=${nFrames} events=${nEvents} items=${gd.frameItems.size} imgs=${gd.images.size} snd=${gd.sounds.length} mus=${gd.music.length}`);
        ok++;
      } catch (e) {
        console.log(`FAIL ${f}: ${e.message}`);
        fail++;
      }
    }
  }
  console.log(`\n${ok} ok, ${fail} failed`);
} else {
  const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--dump');
  const path = positional[0] || PONG;
  const outdir = args.includes('--dump') ? args[args.indexOf('--dump') + 1] : null;
  const gd = parseGame(new Uint8Array(await readFile(path)));
  console.log(`"${gd.name}" — ${gd.header.windowWidth}x${gd.header.windowHeight} @${gd.header.frameRate}fps`);
  console.log(`frames=${gd.frames.length} items=${gd.frameItems.size} images=${gd.images.size} sounds=${gd.sounds.length} music=${gd.music.length}`);
  for (const [i, frame] of gd.frames.entries()) {
    console.log(`  frame ${i}: "${frame.name}" ${frame.width}x${frame.height} instances=${frame.instances?.length ?? 0} events=${frame.eventsData ? frame.eventsData.length + 'B' : 'none'}`);
    if (outdir) {
      await mkdir(outdir, { recursive: true });
      const W = frame.width, H = frame.height;
      const fb = renderStill(gd, frame, W, H);
      const out = join(outdir, `frame${i}.ppm`);
      await dumpPpm(out, fb, W, H);
      console.log(`    -> ${out}`);
    }
  }
}
