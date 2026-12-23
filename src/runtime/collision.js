// Pixel-accurate + bounding-box collision. Port of anaconda's
// mmfparser/player/collision.pyx (pmask semantics, without transforms —
// angle/scale are not used by the movement system).
//
// Bitmasks are built lazily from image RGBA data (alpha > 0 == solid) and
// cached per game in a module-level WeakMap keyed by image handle.

import { OBJ } from './instance.js';
import { OBSTACLE } from './framestate.js';

// game -> Map(imageHandle -> {width, height, data:Uint8Array} | null)
const maskCaches = new WeakMap();

// Box overlap test (anaconda `collides` in collision.pxd).
export function collides(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  return ax2 > bx1 && ax1 < bx2 && ay2 > by1 && ay1 < by2;
}

// Intersection of two boxes (anaconda `intersect`).
export function intersect(ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  return [
    Math.max(ax1, bx1), Math.max(ay1, by1),
    Math.min(ax2, bx2), Math.min(ay2, by2),
  ];
}

// Lazily build (and cache) the collision bitmask for an image handle.
export function imageMask(game, handle) {
  if (handle == null || !game) return null;
  // (per image set: 8-bit games can have one for each palette, mmf1.js)
  let cache = maskCaches.get(game.images);
  if (!cache) { cache = new Map(); maskCaches.set(game.images ?? game, cache); }
  let mask = cache.get(handle);
  if (mask !== undefined) return mask;
  const img = game.images?.get?.(handle);
  if (!img || !img.rgba) {
    cache.set(handle, null);
    return null;
  }
  const { width, height, rgba } = img;
  const size = width * height;
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = rgba[i * 4 + 3] > 0 ? 1 : 0;
  // the same mask packed 32 pixels per word (bit x & 31 of word x >> 5),
  // one spare zero word per row so a 32-bit window never leaves the row
  const stride = (width >> 5) + 2;
  const bits = new Uint32Array(stride * height);
  // tight box of the solid pixels (empty mask: minX > maxX)
  let minX = width; let maxX = -1; let minY = height; let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[y * width + x]) continue;
      bits[y * stride + (x >> 5)] |= 1 << (x & 31);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  mask = { width, height, data, stride, bits, minX, maxX, minY, maxY };
  cache.set(handle, mask);
  return mask;
}

function isPlatformBackdrop(inst) {
  return inst.objectType <= OBJ.BACKDROP
    && inst.item.properties?.obstacleType === OBSTACLE.PLATFORM;
}

// The collision mask of an instance, or null for pure box collision.
// - Backdrops: fine mask from their image unless collisionMode is Box(1).
//   Platform obstacles only collide in their top 6 pixel rows
//   (anaconda ObjectCollision.created()); handled via collisionRect below
//   plus mask height clipping.
// - Actives: fine mask from the current animation frame unless the item is
//   flagged CollisionBox (OCFLAGS2), then box.
export function instanceMask(inst) {
  const p = inst.item.properties || {};
  const t = inst.objectType;
  if (t === OBJ.QUICKBACKDROP) return null; // shape-filled, box only
  if (t === OBJ.BACKDROP) {
    if (p.collisionMode === 1) return null; // Box
    return imageMask(inst.rt.game, p.image);
  }
  if (inst.animations) {
    if (p.newFlags?.CollisionBox) return null;
    const h = inst.currentImageHandle;
    if (h == null) return null;
    // last mask per instance (the image rarely changes between tests)
    if (inst._maskHandle === h && inst._maskGame === inst.rt.game.images) return inst._mask;
    const m = imageMask(inst.rt.game, h);
    inst._maskHandle = h; inst._maskGame = inst.rt.game.images; inst._mask = m;
    return m;
  }
  return null;
}

// Effective collision rectangle: integer bbox; platform obstacles are
// clipped to their top 6 rows (mask replacement in anaconda).
export function collisionRect(inst) {
  const x1 = Math.floor(inst.x1);
  const y1 = Math.floor(inst.y1);
  const x2 = Math.floor(inst.x2);
  let y2 = Math.floor(inst.y2);
  if (isPlatformBackdrop(inst)) y2 = Math.min(y2, y1 + 6);
  return [x1, y1, x2, y2];
}

// 32 mask bits of row `row` starting at bit offset `o` (0 <= o < width)
function maskWord(mask, row, o) {
  const i = row + (o >> 5);
  const sh = o & 31;
  const lo = mask.bits[i] >>> sh;
  return sh ? (lo | (mask.bits[i + 1] << (32 - sh))) >>> 0 : lo;
}

// Fine/box collision between two instances (anaconda `collide`).
// Uses fine bitmasks where the item flags/collisionMode ask for them,
// otherwise plain box tests.
export function collidesInstances(a, b) {
  // collisionRect without allocations (hot path: every candidate pair)
  const ax1 = Math.floor(a.x1); const bx2 = Math.floor(b.x2);
  if (!(bx2 > ax1)) return false;
  const ax2 = Math.floor(a.x2); const bx1 = Math.floor(b.x1);
  if (!(ax2 > bx1)) return false;
  const ay1 = Math.floor(a.y1); const by1 = Math.floor(b.y1);
  let ay2 = Math.floor(a.y2); let by2 = Math.floor(b.y2);
  if (a.objectType <= OBJ.BACKDROP && isPlatformBackdrop(a)) ay2 = Math.min(ay2, ay1 + 6);
  if (b.objectType <= OBJ.BACKDROP && isPlatformBackdrop(b)) by2 = Math.min(by2, by1 + 6);
  if (!(ay2 > by1 && ay1 < by2)) return false;
  const ma = instanceMask(a);
  const mb = instanceMask(b);
  if (!ma && !mb) return true; // both bounding boxes
  // masks are immutable: when both boxes are exactly their masks the result
  // only depends on the offset - remembered (crowds of identical objects)
  let memo = null; let key = 0;
  if (ma && mb && ax2 - ax1 === ma.width && ay2 - ay1 === ma.height
      && bx2 - bx1 === mb.width && by2 - by1 === mb.height) {
    const dx = bx1 - ax1; const dy = by1 - ay1;
    if (dx > -4096 && dx < 4096 && dy > -4096 && dy < 4096) {
      const outer = ma.memo ??= new Map();
      memo = outer.get(mb);
      if (!memo) { memo = new Map(); outer.set(mb, memo); }
      key = (dx + 4096) * 8192 + (dy + 4096);
      const hit = memo.get(key);
      if (hit !== undefined) return hit;
      if (memo.size >= 4096) memo.clear();
    }
  }
  const r = maskOverlap(ma, mb, ax1, ay1, ax2, ay2, bx1, by1, bx2, by2);
  if (memo) memo.set(key, r);
  return r;
}

// pixel test of the box intersection (at least one mask)
function maskOverlap(ma, mb, ax1, ay1, ax2, ay2, bx1, by1, bx2, by2) {
  let x1 = Math.max(ax1, bx1); let y1 = Math.max(ay1, by1);
  let x2 = Math.min(ax2, bx2); let y2 = Math.min(ay2, by2);
  // only the solid part of a mask can collide (pixels outside it are empty)
  if (ma) {
    x1 = Math.max(x1, ax1 + ma.minX); x2 = Math.min(x2, ax1 + ma.maxX + 1);
    y1 = Math.max(y1, ay1 + ma.minY); y2 = Math.min(y2, ay1 + ma.maxY + 1);
  }
  if (mb) {
    x1 = Math.max(x1, bx1 + mb.minX); x2 = Math.min(x2, bx1 + mb.maxX + 1);
    y1 = Math.max(y1, by1 + mb.minY); y2 = Math.min(y2, by1 + mb.maxY + 1);
  }
  // 32 pixels per step on the packed masks (same result as testing every
  // pixel: anaconda pmask)
  for (let y = y1; y < y2; y++) {
    const rowA = ma ? (y - ay1) * ma.stride : 0;
    const rowB = mb ? (y - by1) * mb.stride : 0;
    for (let x = x1; x < x2; x += 32) {
      const n = x2 - x;
      let w = n >= 32 ? 0xFFFFFFFF : ((1 << n) - 1) >>> 0;
      if (ma) w &= maskWord(ma, rowA, x - ax1);
      if (w && mb) w &= maskWord(mb, rowB, x - bx1);
      if (w) return true;
    }
  }
  return false;
}

// --- playfield border helpers -----------------------------------------

// Which frame borders the bbox currently crosses (has partly left).
export function getBorders(inst, frameWidth, frameHeight) {
  const out = {
    left: inst.x1 < 0,
    top: inst.y1 < 0,
    right: inst.x2 > frameWidth,
    bottom: inst.y2 > frameHeight,
  };
  out.any = out.left || out.top || out.right || out.bottom;
  return out;
}

// True when the bbox is entirely outside the playfield.
export function isOutsidePlayfield(inst, frameWidth, frameHeight) {
  return inst.x2 < 0 || inst.y2 < 0
    || inst.x1 > frameWidth || inst.y1 > frameHeight;
}
