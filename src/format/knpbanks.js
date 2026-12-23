// Klik & Play 1 banks: the files beside the .gam (or the stand-alone EXE)
//   .img images, .snd sounds, .mus music (MIDI), .mtf fonts
// Every bank is `u32 count, count x (u32 offset, u32 size)` with file
// offsets (offset 0 = empty slot, the slot index is the handle), the same
// tables The Games Factory keeps inside its .gam (tgf.js bankEntries).
//
// Image record (24-byte head like TGF): u16 checksum, u32 refs, u32 size,
// u16 width, u16 height, u8 mode (3 = 8-bit palette, 6 = 15-bit, 4 = 24-bit),
// 5 = 16 colours planar, see decodePlanar16), u8 flags (low nibble: RLE), i16 hotspot x/y, i16 action point x/y, pixels.
// Unlike TGF, every row is padded to an even number of bytes (verified
// pixel by pixel against the Fusion 2.5 imports of the SP corpus, which keep
// the original 8-bit data). RLE: 0 ends, bit 7 set = literal run of
// count&0x7f points, else count repeats of one point; runs cross rows and
// cover the padding. Colour 0 / black is transparent.

import { bankEntries, readSounds, readMusic } from './tgf.js';

export { bankEntries };

// Klik & Play draws everything through one fixed 256-colour palette (the
// game files store none; the previews in the .gam use the same table and
// every Fusion 2.5 import of the SP corpus carries it as frame palette).
const KNP_PALETTE_HEX =
  '000000800000008000808000000080800080008080c0c0c0c0dcc0a6caf0ffa700d78700b36b078b4f07673707432307' +
  '27002f3b003f4f004f63005773005783005b970057a7004fb70047cb003bcf002fd3001fdb0013df0007e30000e71300' +
  'ef2300f33300f74300ff5700ff6300ff6f00ff7f00ff8b00ff9700ffa300ffaf00ffbf00ffcb00ffd700ffe300ffef00' +
  'ffff00efff00dfff00cfff00bfff00afff009fff008fff007fff006fff005fff004fff003fff002fff001fff000fff00' +
  '00ff0000f30000e70000df0000d30000c70000bf0000b30000a700009b00008f00008300007b00006f00006300005b00' +
  '005300005b0700670b007313007b1f008727009337009b4300a75300b36300bb7300c78700d39f00dfb300e7cb00f3e3' +
  '00ffff00e7fb00d3f700bbf300a7ef0093e7007fe3006fdf005bdb004bd70037d30027cf0017cb0007c70000c30f00bf' +
  '1b00bb3300b34b00ab5f00a36f009b7f00938b008783006b7b00538b00639b0073ab0087bb009bcb00b3db00cbeb00e3' +
  'ff00ffff00f3ff00e7ff00dbff00cfff00c7ff00bbff00afff00a3ff009bff008fff0083ff0077ff006bff0063ff0057' +
  'ff004bff003fff0037ff002bff001fff0013ff0007ff0000ffffffefefefdfdfdfcfcfcfbfbfbfafafaf9f9f9f8f8f8f' +
  '7f7f7f6f6f6f5f5f5f4f4f4f3f3f3f2f2f2f1f1f1f0f0f0f080000fff3e7f7e3d3efd7bfe7c7abdfbb9bd7af8bcfa37b' +
  'c7976bbf8b5fb77f4faf7743a76b379f632f9757238f4f1b874713080000fb0000ef0007e3000fd70017cf001bc30023' +
  'b70027ab002ba3002f97002f8b00338300337700336b00335f002f57002f0000bf00009700007300005b00003f080000' +
  'ff003bff1f63ff438fff639fff87bfffa7cfffcbff874713733b0f63330b532b0b432307331b071f0f000f0700080000' +
  '87c3d367abbf4b9baf2f879b1b738b0b6377005367003f4f002f3bff00ff080000080000080000080000080000080000' +
  '080000080000080000080000080000080000fffbf0a0a0a4808080ff000000ff00ffff000000ffff00ff00ffffffffff';

export const KNP_PALETTE = (() => {
  const out = [];
  for (let i = 0; i < 256; i++) {
    const v = (k) => parseInt(KNP_PALETTE_HEX.substr(i * 6 + k * 2, 2), 16);
    out.push({ r: v(0), g: v(1), b: v(2), a: 255 });
  }
  return out;
})();

// the Windows 16-colour palette (16-colour games, mode 5; their .gam
// preview DIB is 4-bit with this table)
export const VGA16_PALETTE = [
  '000000', '800000', '008000', '808000', '000080', '800080', '008080', 'c0c0c0',
  '808080', 'ff0000', '00ff00', 'ffff00', '0000ff', 'ff00ff', '00ffff', 'ffffff',
].map((h) => ({ r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4), 16), a: 255 }));

const BPP = { 2: 1, 3: 1, 4: 3, 5: 1, 6: 2, 7: 2 };

// Mode 5 (16 colours, only Space Mouse): planar. Rows of four bit planes
// (plane 0 = bit 0 of the colour index), each 2 * ceil(w / 16) bytes,
// most significant bit = leftmost point; after the h colour rows h rows
// of a mask plane (1 = transparent, so black outlines stay opaque). RLE
// (flags) works on bytes over the whole block.
function decodePlanar16(img, payload, flags, palette16) {
  const { width, height } = img;
  const rw = 2 * Math.ceil(width / 16);
  const total = height * 5 * rw;
  const px = (flags & 0x0f) ? rleExpand(payload, 0, 1, total) : payload;
  const pal = palette16 || VGA16_PALETTE;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const bit = (row, x) => {
    const b = row * rw + (x >> 3);
    return b < px.length ? (px[b] >> (7 - (x & 7))) & 1 : 0;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let c = 0;
      for (let p = 0; p < 4; p++) c |= bit(y * 4 + p, x) << p;
      const col = pal[c] || pal[0];
      const o = (y * width + x) * 4;
      rgba[o] = col.r; rgba[o + 1] = col.g; rgba[o + 2] = col.b;
      rgba[o + 3] = bit(height * 4 + y, x) ? 0 : 255;
    }
  }
  img.rgba = rgba;
  return img;
}

function rleExpand(src, start, bpp, limit) {
  const out = new Uint8Array(limit);
  let n = 0;
  let pos = start;
  while (pos < src.length && n < limit) {
    const count = src[pos++];
    if (count === 0) break;
    const k = count & 0x7f;
    if (count & 0x80) {
      const len = Math.min(k * bpp, limit - n, src.length - pos);
      out.set(src.subarray(pos, pos + len), n);
      n += len;
      pos += k * bpp;
    } else {
      for (let j = 0; j < k && n < limit; j++) for (let i = 0; i < bpp && n < limit; i++) out[n++] = src[pos + i];
      pos += bpp;
    }
  }
  return out;
}

// palette: [{r,g,b}] (frame/game palette) for 8-bit images; returns the
// shared image model (rgba with alpha 0 on the transparent colour) plus the
// raw index plane (`indices`) of 8-bit images so a frame can re-colour
// with its own palette.
export function decodeKnpImage(rec, handle, palette, palette16 = null) {
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const width = dv.getUint16(10, true);
  const height = dv.getUint16(12, true);
  const mode = rec[14];
  const flags = rec[15];
  const img = {
    handle, width, height, gfxMode: mode, knpFlags: flags,
    hotspotX: dv.getInt16(16, true), hotspotY: dv.getInt16(18, true),
    actionX: dv.getInt16(20, true), actionY: dv.getInt16(22, true),
    transparent: { r: 0, g: 0, b: 0 },
    rgba: null, indices: null,
  };
  const bpp = BPP[mode];
  if (!bpp || !width || !height) {
    img.rgba = new Uint8ClampedArray(Math.max(1, width * height) * 4);
    return img;
  }
  if (mode === 5) return decodePlanar16(img, rec.subarray(24), flags, palette16);
  const rowBytes = (width * bpp + 1) & ~1;
  const payload = rec.subarray(24);
  const px = (flags & 0x0f) ? rleExpand(payload, 0, bpp, rowBytes * height) : payload;
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (bpp === 1) {
    const idx = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) idx.set(px.subarray(y * rowBytes, y * rowBytes + width), y * width);
    img.indices = idx;
    colourIndexed(img, palette);
    return img;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * rowBytes + x * bpp;
      const o = (y * width + x) * 4;
      if (p + bpp > px.length) break;
      let r, g, b;
      if (bpp === 3) { r = px[p + 2]; g = px[p + 1]; b = px[p]; } else {
        const s = px[p] | (px[p + 1] << 8);
        if (mode === 6) { r = ((s >> 10) & 31) << 3; g = ((s >> 5) & 31) << 3; b = (s & 31) << 3; } else {
          r = ((s >> 11) & 31) << 3; g = ((s >> 5) & 63) << 2; b = (s & 31) << 3;
        }
      }
      rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b;
      rgba[o + 3] = r | g | b ? 255 : 0;
    }
  }
  img.rgba = rgba;
  return img;
}

// (re)colour an 8-bit image through a palette; index 0 is transparent
export function colourIndexed(img, palette) {
  const idx = img.indices;
  if (!idx) return img;
  const rgba = img.rgba && img.rgba.length === idx.length * 4 ? img.rgba : new Uint8ClampedArray(idx.length * 4);
  for (let i = 0; i < idx.length; i++) {
    const v = idx[i];
    const c = palette ? (palette[v] || palette[0]) : { r: v, g: v, b: v };
    const o = i * 4;
    rgba[o] = c.r; rgba[o + 1] = c.g; rgba[o + 2] = c.b;
    rgba[o + 3] = v ? 255 : 0;
  }
  img.rgba = rgba;
  img.palette = palette;
  return img;
}

export function readKnpImages(u8, palette, palette16 = null) {
  const out = new Map();
  if (!u8) return out;
  for (const { handle, data } of bankEntries(u8)) {
    if (data.length < 24) continue;
    try { out.set(handle, decodeKnpImage(data, handle, palette, palette16)); } catch { /* damaged */ }
  }
  return out;
}

// Sounds and music: the runtime numbers bank items from 1 like the EXE
// banks (events keep 0-based handles + the name, audio.js resolveBankItem),
// so the slot index is shifted by one - exactly what the Fusion 2.5 import
// does (byte-identical items at handle + 1).
const shift = (list) => list.map((it) => ({ ...it, handle: it.handle + 1 }));
export const readKnpSounds = (u8) => (u8 ? shift(readSounds(u8)) : []);
export const readKnpMusic = (u8) => (u8 ? shift(readMusic(u8)) : []);

function cstr(u8, start, max) {
  let s = '';
  for (let i = start; i < start + max && i < u8.length; i++) {
    if (!u8[i]) break;
    s += String.fromCharCode(u8[i]);
  }
  return s;
}

// .mtf font record: 14-byte bank head (u16 checksum, u32 refs, u32 size,
// u32 ?), then a 16-bit LOGFONT (i16 height, width, escapement,
// orientation, weight; u8 italic, underline, strikeout, charset, out/clip
// precision, quality, pitch; char face[32]).
export function readKnpFonts(u8) {
  const out = new Map();
  if (!u8) return out;
  for (const { handle, data: rec } of bankEntries(u8)) {
    if (rec.length < 50) continue;
    const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
    out.set(handle, {
      height: dv.getInt16(14, true),
      width: dv.getInt16(16, true),
      weight: dv.getInt16(22, true) || 400,
      italic: rec[24], underline: rec[25], strikeOut: rec[26], charSet: rec[27],
      faceName: cstr(rec, 32, 32) || 'Arial',
    });
  }
  return out;
}
