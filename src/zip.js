// Minimal ZIP reader (stored + deflate entries) on top of our own inflate,
// so game archives load synchronously in browser and Node alike.

import { inflateRaw } from './format/inflate.js';

function findEocd(u8) {
  // EOCD is at least 22 bytes; comment can push it up to 64k from the end.
  const min = Math.max(0, u8.length - 22 - 65536);
  for (let i = u8.length - 22; i >= min; i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) {
      return i;
    }
  }
  throw new Error('zip: end-of-central-directory not found');
}

function decodeName(bytes, utf8) {
  if (utf8) return new TextDecoder('utf-8').decode(bytes);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b); // cp437-ish, fine for our use
  return s;
}

export function readZip(u8) {
  if (u8 instanceof ArrayBuffer) u8 = new Uint8Array(u8);
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const eocd = findEocd(u8);
  const count = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  // self-extractors whose offsets are relative to the archive, not the file
  const shift = eocd - view.getUint32(eocd + 12, true) - cdOffset;
  if (shift > 0 && (cdOffset + 4 > u8.length || view.getUint32(cdOffset, true) !== 0x02014b50)) cdOffset += shift;
  const base = cdOffset === view.getUint32(eocd + 16, true) ? 0 : shift;

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error('zip: bad central directory entry');
    const gpFlags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const uncompressedSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decodeName(u8.subarray(p + 46, p + 46 + nameLen), (gpFlags & 0x800) !== 0);
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset: localOffset + base, encrypted: (gpFlags & 1) !== 0 });
    p += 46 + nameLen + extraLen + commentLen;
  }

  function extract(entry) {
    if (entry.encrypted) throw new Error(`zip: encrypted entry ${entry.name}`);
    if (entry.localOffset === 0xffffffff || entry.compressedSize === 0xffffffff) {
      throw new Error(`zip: ZIP64 archives are not supported (${entry.name})`);
    }
    const lp = entry.localOffset;
    if (view.getUint32(lp, true) !== 0x04034b50) throw new Error(`zip: bad local header for ${entry.name}`);
    const nameLen = view.getUint16(lp + 26, true);
    const extraLen = view.getUint16(lp + 28, true);
    const dataStart = lp + 30 + nameLen + extraLen;
    const raw = u8.subarray(dataStart, dataStart + entry.compressedSize);
    if (entry.method === 0) return raw.slice();
    if (entry.method === 8) return inflateRaw(raw, entry.uncompressedSize);
    throw new Error(`zip: unsupported compression method ${entry.method} for ${entry.name}`);
  }

  return {
    entries,
    extract,
    file(name) {
      const e = entries.find((x) => x.name === name);
      return e ? extract(e) : null;
    },
  };
}
