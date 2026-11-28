// Music bank (chunk 26217, "Music") loader for Fusion 2.0/2.5 builds.
// Layout per CTFAK MusicBank.cs and anaconda musicbank.py:
//   i32 numItems
//   per item:
//     i32 handle
//     i32 decompressedSize, i32 compressedSize, zlib block containing:
//       i32 checksum
//       i32 references
//       u32 size          (name bytes + data bytes)
//       u32 flags
//       i32 reserved
//       i32 nameLength    (characters; UTF-16 code units on PAMU builds)
//       name
//       data              (usually a standard MIDI file, "MThd")

import { ByteReader } from '../bytereader.js';
import { inflateZlib } from '../inflate.js';

export function parseMusicBank(reader, { unicode = true, compressed = true } = {}) {
  const numItems = reader.i32();
  const items = [];
  for (let i = 0; i < numItems; i++) {
    const handle = reader.i32();

    let br;
    if (compressed) {
      const decompSize = reader.i32();
      const compSize = reader.i32();
      br = new ByteReader(inflateZlib(reader.bytes(compSize), decompSize));
    } else {
      br = reader;
    }

    const checksum = br.i32();
    const references = br.i32();
    const size = br.u32();
    const flags = br.u32();
    const reserved = br.i32();
    const nameLength = br.i32();
    const name = br.string(unicode, nameLength).replace(/\0+$/, '');
    // `size` counts name bytes + data bytes; just take everything after the
    // name (the decompressed block ends with the data).
    const data = br.bytesCopy(br.remaining());

    items.push({ handle, checksum, references, size, flags, reserved, name, data });
  }
  return items;
}
