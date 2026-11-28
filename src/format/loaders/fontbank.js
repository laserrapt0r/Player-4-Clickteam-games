// Font bank (chunk 26215, "Fonts") for Fusion 2.0/2.5 builds.
// Layout per CTFAK FontBank.cs / anaconda fontbank.py:
//   i32 count
//   per item: u32 handle (build >= 284: stored value is real handle + 1),
//             i32 decompressedSize, i32 compressedSize, zlib block:
//               i32 checksum, i32 references, i32 size, LOGFONT
// LOGFONT: i32 height (negative = character height in pixels), i32 width,
// i32 escapement, i32 orientation, i32 weight, 8 bytes flags, faceName[32]
// (UTF-16 on unicode builds, ANSI otherwise).

import { ByteReader } from '../bytereader.js';
import { inflateZlib } from '../inflate.js';

export function readLogFont(r, unicode) {
  const f = {
    height: r.i32(),
    width: r.i32(),
    escapement: r.i32(),
    orientation: r.i32(),
    weight: r.i32(),
    italic: r.byte(),
    underline: r.byte(),
    strikeOut: r.byte(),
    charSet: r.byte(),
    outPrecision: r.byte(),
    clipPrecision: r.byte(),
    quality: r.byte(),
    pitchAndFamily: r.byte(),
  };
  f.faceName = r.string(unicode, 32).replace(/\0.*$/s, '');
  return f;
}

// Returns Map<handle, LOGFONT>.
export function parseFontBank(reader, { unicode = true, build = 292 } = {}) {
  const fonts = new Map();
  const count = reader.i32();
  for (let i = 0; i < count && reader.remaining() > 12; i++) {
    let handle = reader.u32();
    if (build >= 284) handle -= 1;
    const decompressedSize = reader.i32();
    const compressedSize = reader.i32();
    const r = new ByteReader(inflateZlib(reader.bytes(compressedSize), decompressedSize));
    r.i32(); r.i32(); r.i32(); // checksum, references, size
    fonts.set(handle, readLogFont(r, unicode));
  }
  return fonts;
}
