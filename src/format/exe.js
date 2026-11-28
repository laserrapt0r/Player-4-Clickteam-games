// Locates the Fusion game data ("PAME"/"PAMU" block) inside a built
// Windows executable: PE section table -> overlay -> PackData header ->
// game data offset.

import { ByteReader } from './bytereader.js';
import { inflateZlib } from './inflate.js';

// Byte offset where the exe overlay (PackData) starts.
export function findOverlayStart(reader) {
  reader.seek(0);
  if (reader.ascii(2) !== 'MZ') throw new Error('exe: not an executable (missing MZ)');
  reader.seek(0x3c);
  const peOffset = reader.u32();
  reader.seek(peOffset);
  if (reader.ascii(2) !== 'PE') throw new Error('exe: missing PE header');
  reader.skip(4); // \0\0 + machine
  const numSections = reader.u16();
  reader.skip(16); // rest of COFF header
  reader.skip(28 + 68 + 16 * 8); // PE32 optional header + data directories

  for (let i = 0; i < numSections; i++) {
    const entry = reader.tell();
    const name = reader.ascii(8).replace(/\0+$/, '');
    if (name === '.extra') {
      reader.seek(entry + 20);
      return reader.u32(); // pointer to raw data
    }
    if (i >= numSections - 1) {
      reader.seek(entry + 16);
      const size = reader.u32();
      const address = reader.u32();
      return address + size;
    }
    reader.seek(entry + 40);
  }
  throw new Error('exe: no sections found');
}

// Parses the PackData block; returns { unicode, items, gameDataOffset }.
export function readPackData(reader, overlayStart) {
  reader.seek(overlayStart);
  const firstShort = reader.peekU16();
  if (firstShort !== 0x7777) {
    // Not a modern PackData; fall back to scanning for the magic.
    return scanForGameData(reader, overlayStart);
  }
  reader.skip(8); // 'wwww' style header
  const headerSize = reader.u32();
  if (headerSize !== 32) throw new Error(`exe: unexpected PackData header size ${headerSize}`);
  const dataSize = reader.u32();

  const gameDataOffset = overlayStart + dataSize - 32;
  reader.seek(gameDataOffset);
  const magic = reader.ascii(4);
  if (magic !== 'PAME' && magic !== 'PAMU') {
    return scanForGameData(reader, overlayStart);
  }
  const unicode = magic === 'PAMU';

  reader.seek(overlayStart + 16);
  const formatVersion = reader.u32();
  reader.skip(8); // two check dwords
  const count = reader.u32();

  const items = [];
  try {
    for (let i = 0; i < count; i++) {
      const len = reader.u16();
      const filename = reader.string(unicode, len);
      reader.skip(4); // "bingo"
      const size = reader.i32();
      let data;
      if (reader.peekU16() === 0xda78) {
        data = inflateZlib(reader.bytes(size));
      } else {
        data = reader.bytesCopy(size);
      }
      items.push({ filename, data });
    }
  } catch (e) {
    // Pack items are only needed for bundled DLLs; the game data offset is
    // already known, so parse failures here are non-fatal.
  }

  return { unicode, formatVersion, items, gameDataOffset };
}

function scanForGameData(reader, from) {
  const u8 = reader.u8;
  for (let i = from; i < u8.length - 4; i++) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x41 && u8[i + 2] === 0x4d /* 'PAM' */ &&
        (u8[i + 3] === 0x45 || u8[i + 3] === 0x55) /* 'E' | 'U' */) {
      return {
        unicode: u8[i + 3] === 0x55,
        formatVersion: 0,
        items: [],
        gameDataOffset: i,
      };
    }
  }
  throw new Error('exe: PAME/PAMU game data not found');
}

// Returns a ByteReader positioned at the PAME/PAMU magic plus pack info.
export function openExe(u8) {
  const reader = new ByteReader(u8);
  const overlayStart = findOverlayStart(reader);
  const pack = readPackData(reader, overlayStart);
  reader.seek(pack.gameDataOffset);
  return { reader, pack };
}
