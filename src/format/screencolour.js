// Colours as a 15 or 16 bit screen shows them.
//
// Programs of colour mode 6 that change the screen resolution (header flag
// 0x0800) run on a real high-colour screen; the display fills the missing
// low bits with the high ones: 248 -> 255, 192 -> 198. With 16 bits green has
// six, and the sixth of a 15-bit colour is 0: 248 -> 251, 192 -> 195. All 11
// titles compared with their originals show only such values; the five of the
// same mode without the flag keep 248 (24-bit desktop).
//
// The Games Factory and Click & Create always draw mode 6 with 15 bits.

export const fiveBit = (v) => (v & 0xf8) | ((v & 0xff) >> 5);
const fill6 = (v) => (v & 0xfc) | ((v & 0xff) >> 6);

export function screenColour(c, bits) {
  return { r: fiveBit(c.r), g: bits === 16 ? fill6(c.g) : fiveBit(c.g), b: fiveBit(c.b) };
}

// MMF 1.5 up to build 112 opens a 16-bit screen, from build 116 on 15 bits
// (Commando 116, Skyhammer 119); Fusion 2: 16 bits (Battleblade 2). MMF 1.2
// (up to build 98) opens 16 bits for 24-bit games as well (Puzz Power,
// Fireworks II); from build 105 on those keep 24 bits (The Speed Engine)
export function screenBits(mode, changesResolution, mmf1Build = 0) {
  if (!changesResolution) return 0;
  if (mode === 4) return mmf1Build > 0 && mmf1Build <= 98 ? 16 : 0;
  if (mode !== 6) return 0;
  return mmf1Build >= 116 ? 15 : 16;
}

// build number in the version resource of an exe (2.5.105 or 2.5.116.0)
export function exeBuild(u8) {
  for (let i = u8.indexOf(0xbd); i >= 0 && i + 16 <= u8.length; i = u8.indexOf(0xbd, i + 1)) {
    if (u8[i + 1] !== 0x04 || u8[i + 2] !== 0xef || u8[i + 3] !== 0xfe) continue;
    return (u8[i + 14] | (u8[i + 15] << 8)) || (u8[i + 12] | (u8[i + 13] << 8));
  }
  return 0;
}

export function imageToScreen(rgba, bits) {
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    rgba[i] = fiveBit(rgba[i]);
    rgba[i + 1] = bits === 16 ? fill6(rgba[i + 1]) : fiveBit(rgba[i + 1]);
    rgba[i + 2] = fiveBit(rgba[i + 2]);
  }
}

// all {r, g, b} of a value (texts, shapes, event parameters)
export function coloursToScreen(v, bits, depth = 0) {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v) || depth > 10) return;
  if (typeof v.r === 'number' && typeof v.g === 'number' && typeof v.b === 'number') {
    Object.assign(v, screenColour(v, bits));
    return;
  }
  for (const x of v instanceof Map ? v.values() : Object.values(v)) coloursToScreen(x, bits, depth + 1);
}

// the colours a loaded game draws with; images are converted by the caller
export function gameToScreen(gd, bits) {
  gd.screenBits = bits;
  for (const item of gd.frameItems.values()) coloursToScreen(item.properties, bits);
  for (const f of gd.frames) { coloursToScreen(f.background, bits); coloursToScreen(f.parsedEvents, bits); }
}
