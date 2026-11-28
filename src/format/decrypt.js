// Chunk decryption for MMF2 / CF2.5 built executables.
// Port of CTFAK's Decryption.cs (itself derived from LAK/Anaconda research).
// The key is derived from the app title, copyright and project path strings;
// chunks with flag 2 are transformed in place, flag 3 additionally holds a
// zlib block after the transform.

import { inflateZlib } from './inflate.js';

export class Decryptor {
  constructor(magicChar = 54) {
    this.magicChar = magicChar & 0xff;
    this.table = null;
  }

  // C# strings are UTF-16 code units; emit low byte then high byte, skipping zeros.
  static keyString(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code & 0xff) out.push(code & 0xff);
      if ((code >> 8) & 0xff) out.push((code >> 8) & 0xff);
    }
    return out;
  }

  makeKey(s1, s2, s3) {
    const bytes = [
      ...Decryptor.keyString(s1 || ''),
      ...Decryptor.keyString(s2 || ''),
      ...Decryptor.keyString(s3 || ''),
    ];
    const dataLen = bytes.length;
    const data = new Uint8Array(256);
    data.set(bytes.slice(0, 256));

    let lastKeyByte = this.magicChar;
    let v34 = this.magicChar;
    for (let i = 0; i <= dataLen && i < 256; i++) {
      v34 = ((v34 << 7) + (v34 >>> 1)) & 0xff;
      data[i] ^= v34;
      lastKeyByte = (lastKeyByte + data[i] * ((v34 & 1) + 2)) & 0xff;
    }
    if (dataLen + 1 < 256) data[dataLen + 1] = lastKeyByte;

    this.initTable(data, this.magicChar);
  }

  initTable(magicKey, magicChar) {
    const buf = new Uint8Array(256);
    for (let i = 0; i < 256; i++) buf[i] = i;

    const rotate = (v) => ((v << 7) | (v >>> 1)) & 0xff;

    let accum = magicChar & 0xff;
    let hash = magicChar & 0xff;
    let neverResetKey = true;
    let i2 = 0;
    let key = 0;

    for (let i = 0; i < 256; i++) {
      hash = rotate(hash);
      if (neverResetKey) {
        accum = (accum + (((hash & 1) === 0) ? 2 : 3)) & 0xff;
        accum = (accum * magicKey[key]) & 0xff;
      }
      if (hash === magicKey[key]) {
        hash = rotate(magicChar & 0xff);
        key = 0;
        neverResetKey = false;
      }
      i2 = (i2 + (((hash ^ magicKey[key]) + buf[i]) & 0xff)) & 0xff;
      const t = buf[i2]; buf[i2] = buf[i]; buf[i] = t;
      key = (key + 1) & 0xff;
    }
    this.table = buf;
  }

  // In-place RC4-like transform (flag 2, and inner step of flag 3)
  transformChunk(data) {
    if (!this.table) throw new Error('decrypt: key not initialized');
    const t = this.table.slice();
    let i = 0, i2 = 0;
    for (let j = 0; j < data.length; j++) {
      i = (i + 1) & 0xff;
      i2 = (i2 + t[i]) & 0xff;
      const tmp = t[i2]; t[i2] = t[i]; t[i] = tmp;
      data[j] ^= t[(t[i] + t[i2]) & 0xff];
    }
    return data;
  }

  // Flag 3: u32 decompressed size, then encrypted (u32 compressed size + zlib data)
  decodeMode3(chunkData, chunkId, build) {
    const view = new DataView(chunkData.buffer, chunkData.byteOffset, chunkData.byteLength);
    const decompressedSize = view.getUint32(0, true);
    const raw = chunkData.slice(4);
    if ((chunkId & 1) === 1 && build > 284) {
      raw[0] ^= ((chunkId & 0xff) ^ ((chunkId >> 8) & 0xff)) & 0xff;
    }
    this.transformChunk(raw);
    const rawView = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const compressedSize = rawView.getUint32(0, true);
    return inflateZlib(raw.subarray(4, 4 + compressedSize), decompressedSize);
  }
}
