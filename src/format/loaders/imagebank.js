// Images chunk (26214 / 0x6666) and Image Handles chunk (21845 / 0x5555).
//
// Ported from CTFAK 2.0 (NormalImage.cs / ImageTranslator.cs) with the
// anaconda/mmfparser imagebank.pyx used as a cross-check for RLE, row
// padding and transparency semantics. Targets standard Fusion 2.5
// (build >= 284, non-Android, non-2.5+) executables.
//
// Per-image record layout (each image is an independent zlib block):
//   i32 handle          (build >= 284: stored value is real handle + 1)
//   i32 decompressedSize
//   i32 compressedSize
//   u8[compressedSize] zlib data ->
//     i32 checksum
//     i32 references
//     i32 dataSize      (size of image data incl. alpha, excl. this header)
//     i16 width
//     i16 height
//     u8  graphicMode   (2/3 = 8-bit indexed, 4 = 24-bit BGR,
//                        6 = 15-bit RGB555, 7 = 16-bit RGB565)
//     u8  flags         (see IMAGE_FLAGS)
//     i16 (unused)
//     i16 hotspotX, i16 hotspotY
//     i16 actionX,  i16 actionY
//     u8 r, u8 g, u8 b, u8 pad   (transparent color)
//     if flags.LZX: i32 decompressedSize, then zlib data holding the
//       image data below; otherwise the image data follows directly.
//   image data:
//     pixels, either raw rows or RLE-compressed (flags RLE/RLEW/RLET all
//     use the same scheme). Raw rows are padded to 2-byte alignment
//     (pad expressed in whole pixels, see getPadding). The RLE stream
//     encodes padded rows too and terminates with a 0 command byte.
//     if flags.Alpha: one alpha byte per pixel, rows padded to 4 bytes,
//     directly after the pixel data.
//
// Transparency: if the image has an alpha channel the transparent color
// is ignored; otherwise any pixel exactly matching the transparent color
// (compared after 15/16-bit expansion) gets alpha 0, all others 255.

import { ByteReader } from '../bytereader.js';
import { inflateZlib, lz4Block } from '../inflate.js';

export const IMAGE_FLAGS = {
  RLE: 1,
  RLEW: 2,
  RLET: 4,
  LZX: 8,
  ALPHA: 16,
  ACE: 32,
  MAC: 64,
  RGBA: 128,
};

// Row padding in whole pixels: rows of (width * pointSize) bytes are
// aligned to `bytes` (2 for pixel rows, 4 for the alpha mask), and the
// pad is rounded up to whole pixels. Faithful port of
// CTFAK ImageTranslator.GetPadding / anaconda get_padding.
function getPadding(width, pointSize, bytes = 2) {
  const pad = bytes - ((width * pointSize) % bytes);
  if (pad === bytes) return 0;
  return Math.ceil(pad / pointSize);
}

// Per-mode pixel readers. Each returns [r, g, b] and has a .size in bytes.
// Mode 4 stores bytes in B,G,R order. Modes 6/7 store little-endian
// shorts with R in the high bits; channels are expanded by plain shifts
// (no low-bit replication), matching both references.
function makeMode(size, read) { read.size = size; return read; }

const readPoint24 = makeMode(3, (d, p) => [d[p + 2], d[p + 1], d[p]]);
const readPoint15 = makeMode(2, (d, p) => {
  const s = d[p] | (d[p + 1] << 8);
  return [((s & 0x7c00) >> 10) << 3, ((s & 0x03e0) >> 5) << 3, (s & 0x1f) << 3];
});
const readPoint16 = makeMode(2, (d, p) => {
  const s = d[p] | (d[p + 1] << 8);
  return [((s & 0xf800) >> 11) << 3, ((s & 0x07e0) >> 5) << 2, (s & 0x1f) << 3];
});

function pointReader(gfxMode, palette) {
  switch (gfxMode) {
    case 2:
    case 3: {
      // 8-bit indexed; palette is [{r,g,b}, ...] (from the frame) or null.
      const pal = palette;
      return makeMode(1, pal
        ? (d, p) => { const c = pal[d[p]] || pal[0]; return [c.r, c.g, c.b]; }
        : (d, p) => [d[p], d[p], d[p]]); // grayscale fallback
    }
    case 4: return readPoint24;
    case 6: return readPoint15;
    case 7: return readPoint16;
    default:
      throw new Error(`imagebank: unknown graphic mode ${gfxMode}`);
  }
}

// Raw (non-RLE) pixel rows -> RGBA (alpha left at 0 for now).
// Returns bytes consumed from `data`.
function readRGB(data, width, height, point, out) {
  const pad = getPadding(width, point.size);
  let n = 0;
  let o = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = point(data, n);
      out[o] = r; out[o + 1] = g; out[o + 2] = b;
      n += point.size;
      o += 4;
    }
    n += pad * point.size;
  }
  return n;
}

// RLE/RLEW/RLET stream -> RGBA. Command byte: 0 terminates, >128 is a
// literal run of (cmd - 128) points, <=128 repeats one point cmd times.
// Runs cover the row padding too; padding positions are skipped via the
// pos % (width + pad) test. Returns bytes consumed from `data`.
function readRLE(data, width, height, point, out) {
  const pad = getPadding(width, point.size);
  const rowSpan = width + pad;
  const total = width * height;
  let n = 0;      // position in data
  let i = 0;      // pixels written
  let pos = 0;    // position including padding
  for (;;) {
    let command = data[n];
    n += 1;
    if (command === 0) break;
    if (command > 128) {
      command -= 128;
      for (let k = 0; k < command; k++) {
        if (pos % rowSpan < width && i < total) {
          const [r, g, b] = point(data, n);
          const o = i * 4;
          out[o] = r; out[o + 1] = g; out[o + 2] = b;
          i += 1;
        }
        pos += 1;
        n += point.size;
      }
    } else {
      const [r, g, b] = point(data, n);
      for (let k = 0; k < command; k++) {
        if (pos % rowSpan < width && i < total) {
          const o = i * 4;
          out[o] = r; out[o + 1] = g; out[o + 2] = b;
          i += 1;
        }
        pos += 1;
      }
      n += point.size;
    }
  }
  return n;
}

// Alpha mask: one byte per pixel, rows padded to 4-byte alignment.
function readAlpha(data, width, height, position, out) {
  const pad = getPadding(width, 1, 4);
  let n = position;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      out[(y * width + x) * 4 + 3] = data[n];
      n += 1;
    }
    n += pad;
  }
}

export function decodeToRGBA(imageData, width, height, gfxMode, flags, transparent, palette) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const point = pointReader(gfxMode, palette);

  let bytesRead;
  if (flags.rle || flags.rleW || flags.rleT) {
    bytesRead = readRLE(imageData, width, height, point, rgba);
  } else {
    bytesRead = readRGB(imageData, width, height, point, rgba);
  }

  if (flags.alpha) {
    readAlpha(imageData, width, height, bytesRead, rgba);
  } else {
    const { r, g, b } = transparent;
    for (let o = 0; o < rgba.length; o += 4) {
      rgba[o + 3] =
        rgba[o] === r && rgba[o + 1] === g && rgba[o + 2] === b ? 0 : 255;
    }
  }
  return rgba;
}

export function decodeFlags(flagByte) {
  return {
    value: flagByte,
    rle: (flagByte & IMAGE_FLAGS.RLE) !== 0,
    rleW: (flagByte & IMAGE_FLAGS.RLEW) !== 0,
    rleT: (flagByte & IMAGE_FLAGS.RLET) !== 0,
    lzx: (flagByte & IMAGE_FLAGS.LZX) !== 0,
    alpha: (flagByte & IMAGE_FLAGS.ALPHA) !== 0,
    ace: (flagByte & IMAGE_FLAGS.ACE) !== 0,
    mac: (flagByte & IMAGE_FLAGS.MAC) !== 0,
    rgba: (flagByte & IMAGE_FLAGS.RGBA) !== 0,
  };
}

// Read a single image item ("NormalImage") at the reader's position.
function parsePlusImage(r, handle, settings) {
  const checksum = r.i32();
  const references = r.i32();
  r.skip(4);
  const dataSize = r.i32();
  const width = r.i16();
  const height = r.i16();
  const gfxMode = r.byte();
  const flags = decodeFlags(r.byte());
  r.skip(2);
  const hotspotX = r.i16();
  const hotspotY = r.i16();
  const actionX = r.i16();
  const actionY = r.i16();
  const c = r.color();
  const transparent = { r: c.r, g: c.g, b: c.b };
  const size = r.i32();
  const pixels = lz4Block(r.bytes(dataSize - 4), size);
  let rgba;
  if (gfxMode === 8) { // B, G, R, A
    rgba = new Uint8ClampedArray(width * height * 4);
    for (let o = 0; o < rgba.length; o += 4) {
      rgba[o] = pixels[o + 2];
      rgba[o + 1] = pixels[o + 1];
      rgba[o + 2] = pixels[o];
      // without the RGBA flag the 4th byte is unused (0): colour key
      rgba[o + 3] = flags.rgba ? pixels[o + 3]
        : pixels[o + 2] === c.r && pixels[o + 1] === c.g && pixels[o] === c.b ? 0 : 255;
    }
  } else {
    rgba = decodeToRGBA(pixels, width, height, gfxMode, flags, transparent, settings.palette);
  }
  return {
    handle, checksum, references, width, height, gfxMode, flags,
    hotspotX, hotspotY, actionX, actionY, transparent, rgba,
  };
}

export function parseImageItem(reader, settings = {}) {
  const build = settings.build ?? 292;
  let handle = reader.i32();
  if (build >= 284) handle -= 1;
  if (settings.twoFivePlus) return parsePlusImage(reader, handle, settings);

  const decompressedSize = reader.i32();
  const compSize = reader.i32();
  const r = new ByteReader(inflateZlib(reader.bytes(compSize), decompressedSize));

  const checksum = r.i32();
  const references = r.i32();
  const dataSize = r.i32();
  const width = r.i16();
  const height = r.i16();
  const gfxMode = r.byte();
  const flags = decodeFlags(r.byte());
  r.skip(2); // imgNotUsed
  const hotspotX = r.i16();
  const hotspotY = r.i16();
  const actionX = r.i16();
  const actionY = r.i16();
  const c = r.color();
  const transparent = { r: c.r, g: c.g, b: c.b };

  let imageData;
  if (flags.lzx) {
    const rawSize = r.i32();
    imageData = inflateZlib(r.bytes(r.remaining()), rawSize);
  } else {
    imageData = r.bytes(dataSize);
  }

  const rgba = decodeToRGBA(
    imageData, width, height, gfxMode, flags, transparent, settings.palette);

  return {
    handle, checksum, references,
    width, height, gfxMode, flags,
    hotspotX, hotspotY, actionX, actionY,
    transparent, rgba,
  };
}

// Images chunk (26214): i32 count, then `count` image items.
// Returns Map<handle, ImageItem>.
export function parseImageBank(reader, settings = {}) {
  const items = new Map();
  const count = reader.i32();
  for (let i = 0; i < count; i++) {
    const item = parseImageItem(reader, settings);
    items.set(item.handle, item);
    if (reader.tell() >= reader.size) break;
  }
  return items;
}

// Image Handles chunk (21845): a flat array of u32 values, one per image
// slot. In the original runtime these are file offsets to the zlib-
// compressed image records ("ImageOffsets" in mmfparser); CTFAK labels
// the chunk "Image Handles" but does not parse it.
export function parseImageHandles(reader) {
  const n = Math.floor(reader.remaining() / 4);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = reader.u32();
  return out;
}
