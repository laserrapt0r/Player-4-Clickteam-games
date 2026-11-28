// Fine collision (src/runtime/collision.js) against a plain per-pixel
// reference on random masks, positions and box/mask combinations.
// Usage: node test/collision.test.mjs

import { strict as assert } from 'node:assert';
import { collidesInstances, imageMask } from '../src/runtime/collision.js';

let seed = 12345;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };

const images = new Map();
const game = { images };
for (let h = 1; h <= 40; h++) {
  const width = 1 + rnd(h % 5 === 0 ? 140 : 70);
  const height = 1 + rnd(60);
  const rgba = new Uint8Array(width * height * 4);
  const density = rnd(100);
  for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = rnd(100) < density ? 255 : 0;
  images.set(h, { width, height, rgba });
}

const rt = { game };
function active(handle, x, y, box = false) {
  const img = images.get(handle);
  return {
    rt, objectType: 2, animations: true, currentImageHandle: handle,
    item: { properties: { newFlags: { CollisionBox: box } } },
    x1: x, y1: y, x2: x + img.width, y2: y + img.height,
  };
}

function reference(a, b) {
  const box = (o) => [Math.floor(o.x1), Math.floor(o.y1), Math.floor(o.x2), Math.floor(o.y2)];
  const [ax1, ay1, ax2, ay2] = box(a);
  const [bx1, by1, bx2, by2] = box(b);
  if (!(ax2 > bx1 && ax1 < bx2 && ay2 > by1 && ay1 < by2)) return false;
  const bit = (o, x, y) => {
    if (o.item.properties.newFlags.CollisionBox) return 1;
    const m = imageMask(game, o.currentImageHandle);
    if (x < 0 || y < 0 || x >= m.width || y >= m.height) return 0;
    return m.data[y * m.width + x];
  };
  for (let y = Math.max(ay1, by1); y < Math.min(ay2, by2); y++) {
    for (let x = Math.max(ax1, bx1); x < Math.min(ax2, bx2); x++) {
      if (bit(a, x - ax1, y - ay1) && bit(b, x - bx1, y - by1)) return true;
    }
  }
  return false;
}

let hits = 0;
const N = 20000;
const cases = [];
for (let i = 0; i < N; i++) {
  // every second case repeats an earlier geometry at another place (the
  // per-mask memo of collidesInstances)
  let a; let b;
  if (i % 2 && cases.length) {
    const [p, q] = cases[rnd(cases.length)];
    const sx = rnd(300) - 100; const sy = rnd(200) - 60;
    a = active(p.currentImageHandle, p.x1 + sx, p.y1 + sy, p.item.properties.newFlags.CollisionBox);
    b = active(q.currentImageHandle, q.x1 + sx, q.y1 + sy, q.item.properties.newFlags.CollisionBox);
  } else {
    a = active(1 + rnd(40), rnd(200) - 50, rnd(120) - 30, rnd(10) === 0);
    b = active(1 + rnd(40), rnd(200) - 50, rnd(120) - 30, rnd(10) === 0);
    cases.push([a, b]);
  }
  const want = reference(a, b);
  assert.equal(collidesInstances(a, b), want, `Fall ${i}`);
  assert.equal(collidesInstances(b, a), want, `Fall ${i} (vertauscht)`);
  if (want) hits++;
}
console.log(`collision.test: ${N} Paare gleich der Pixelreferenz (${hits} Treffer)`);
