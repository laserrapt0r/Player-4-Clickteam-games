// XOR, AND and OR in 256-colour games of The Games Factory and Click &
// Create work on palette numbers, not on colours. Ancient Sword is built on
// it: its palette holds the sky gradient four times, 16 numbers apart and
// each a little darker, so that AND brightens the sky under a sun flare, OR
// 15 turns the black 191 into black and AND fades white text to grey.
//
// The picture is drawn in colours, so equal colours of a palette are made
// distinguishable first (one step in one channel); then every pixel leads
// back to its number.

const key = (r, g, b) => (r << 16) | (g << 8) | b;

export function distinctPalette(palette) {
  const used = new Set();
  return palette.map((c) => {
    let { r, g, b } = c;
    for (let n = 1; used.has(key(r, g, b)); n++) {
      const step = (v, on) => (on ? (v + n <= 255 ? v + n : v - n) : v);
      const k = n % 3;
      r = step(c.r, k === 1); g = step(c.g, k === 2); b = step(c.b, k === 0);
    }
    used.add(key(r, g, b));
    return { ...c, r, g, b };
  });
}

const lookups = new WeakMap(); // palette -> Map colour -> number

function numberOf(palette, r, g, b) {
  let map = lookups.get(palette);
  if (!map) {
    lookups.set(palette, map = new Map());
    palette.forEach((c, i) => { if (!map.has(key(c.r, c.g, c.b))) map.set(key(c.r, c.g, c.b), i); });
  }
  const k = key(r, g, b);
  let best = map.get(k);
  if (best !== undefined) return best;
  let dist = Infinity;
  palette.forEach((c, i) => {
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2;
    if (d < dist) { dist = d; best = i; }
  });
  if (map.size > 65536) map.clear();
  map.set(k, best);
  return best;
}

export const isPaletteInk = (effect) => effect >= 3 && effect <= 5; // XOR, AND, OR

// combines the pixels `from` (RGBA, alpha 0 = nothing) into `to`
export function paletteInk(effect, palette, to, from) {
  for (let i = 0; i + 3 < to.length; i += 4) {
    if (from[i + 3] < 128) continue;
    const a = numberOf(palette, to[i], to[i + 1], to[i + 2]);
    const b = numberOf(palette, from[i], from[i + 1], from[i + 2]);
    const c = palette[effect === 3 ? a ^ b : effect === 4 ? a & b : a | b];
    if (!c) continue;
    to[i] = c.r; to[i + 1] = c.g; to[i + 2] = c.b; to[i + 3] = 255;
  }
}

// The same in games with more colours: the bits of the colour values.
// Measured on Solar Rescue (OR over textured blocks). `from` may be
// translucent, then the result is mixed in.
export function colourInk(effect, to, from) {
  for (let i = 0; i + 3 < to.length; i += 4) {
    const alpha = from[i + 3];
    if (!alpha) continue;
    for (let c = i; c < i + 3; c++) {
      const v = effect === 3 ? to[c] ^ from[c] : effect === 4 ? to[c] & from[c] : to[c] | from[c];
      to[c] = alpha === 255 ? v : to[c] + Math.round((v - to[c]) * alpha / 255);
    }
  }
}

// Values of 0 and 255 only: difference, multiply and screen of the canvas
// give the same result, without reading the picture back.
export function onlyFullValues(rgba) {
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    for (let c = i; c < i + 3; c++) if (rgba[c] !== 0 && rgba[c] !== 255) return false;
  }
  return true;
}
