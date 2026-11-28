// PKWARE Data Compression Library "implode" decompressor, a port of Mark
// Adler's blast.c (zlib contrib/blast, 2003). Stream: u8 literal mode
// (0 = raw literals, 1 = Huffman-coded literals), u8 dictionary bits (4..6),
// then a little-endian bit stream of literals and length/distance pairs
// ending with length code 519.
//
//   explode(src[, { expectedSize, header }]) -> Uint8Array
// header: optional [lit, dict] when the stream omits the two header bytes.

import { tError } from '../i18n.js';

const MAXBITS = 13;

function construct(rep) {
  // rep: run-length encoded code lengths (blast.c format)
  const length = [];
  for (const r of rep) {
    let len = r & 15;
    for (let k = (r >> 4) + 1; k > 0; k--) length.push(len);
  }
  const n = length.length;
  const count = new Uint16Array(MAXBITS + 1);
  const symbol = new Uint16Array(n);
  for (let s = 0; s < n; s++) count[length[s]]++;
  const offs = new Uint16Array(MAXBITS + 1);
  for (let len = 1; len < MAXBITS; len++) offs[len + 1] = offs[len] + count[len];
  for (let s = 0; s < n; s++) if (length[s]) symbol[offs[length[s]]++] = s;
  return { count, symbol };
}

const LITLEN = [
  11, 124, 8, 7, 28, 7, 188, 13, 76, 4, 10, 8, 12, 10, 12, 10, 8, 23, 8,
  9, 7, 6, 7, 8, 7, 6, 55, 8, 23, 24, 12, 11, 7, 9, 11, 12, 6, 7, 22, 5,
  7, 24, 6, 11, 9, 6, 7, 22, 7, 11, 38, 7, 9, 8, 25, 11, 8, 11, 9, 12,
  8, 12, 5, 38, 5, 38, 5, 11, 7, 5, 6, 21, 6, 10, 53, 8, 7, 24, 10, 27,
  44, 253, 253, 253, 252, 252, 252, 13, 12, 45, 12, 45, 12, 61, 12, 45,
  44, 173];
const LENLEN = [2, 35, 36, 53, 38, 23];
const DISTLEN = [2, 20, 53, 230, 247, 151, 248];
const BASE = [3, 2, 4, 5, 6, 7, 8, 9, 10, 12, 16, 24, 40, 72, 136, 264];
const EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8];

let tables = null;
function getTables() {
  if (!tables) tables = { lit: construct(LITLEN), len: construct(LENLEN), dist: construct(DISTLEN) };
  return tables;
}

export function explode(src, { expectedSize = -1, header = null } = {}) {
  const t = getTables();
  let pos = 0;
  let bitbuf = 0;
  let bitcnt = 0;
  const bits = (need) => {
    let val = bitbuf;
    while (bitcnt < need) {
      if (pos >= src.length) throw tError('blast: ', 'fmt.tooShort');
      val |= src[pos++] << bitcnt;
      bitcnt += 8;
    }
    bitbuf = val >>> need;
    bitcnt -= need;
    return val & ((1 << need) - 1);
  };
  // Huffman codes are stored bit-reversed (MSB first within the code)
  const decode = (h) => {
    let code = 0; let first = 0; let index = 0;
    let buf = bitbuf; let left = bitcnt;
    let len = 1;
    for (;;) {
      while (left--) {
        code |= (buf & 1) ^ 1;
        buf >>>= 1;
        const count = h.count[len];
        if (code < first + count) {
          bitbuf = buf; bitcnt = (bitcnt - len) & 7;
          return h.symbol[index + (code - first)];
        }
        index += count;
        first += count;
        first <<= 1;
        code <<= 1;
        len++;
      }
      left = (MAXBITS + 1) - len;
      if (left === 0) break;
      if (pos >= src.length) throw tError('blast: ', 'fmt.tooShort');
      buf = src[pos++];
      if (left > 8) left = 8;
    }
    throw tError('blast: ', 'fmt.blastCode');
  };
  const lit = header ? header[0] : bits(8);
  const dict = header ? header[1] : bits(8);
  if (lit > 1) throw tError('blast: ', 'fmt.blastLiteral');
  if (dict < 4 || dict > 6) throw tError('blast: ', 'fmt.blastDict');
  let out = new Uint8Array(expectedSize > 0 ? expectedSize : Math.max(1024, src.length * 4));
  let n = 0;
  const grow = (need) => {
    if (n + need <= out.length) return;
    const o = new Uint8Array(Math.max(out.length * 2, n + need));
    o.set(out.subarray(0, n));
    out = o;
  };
  for (;;) {
    if (bits(1)) {
      const sym = decode(t.len);
      const len = BASE[sym] + bits(EXTRA[sym]);
      if (len === 519) break;
      const symd = len === 2 ? 2 : dict;
      let dist = decode(t.dist) << symd;
      dist += bits(symd);
      dist++;
      if (dist > n) throw tError('blast: ', 'fmt.blastDist');
      grow(len);
      for (let k = 0; k < len; k++, n++) out[n] = out[n - dist];
    } else {
      const v = lit ? decode(t.lit) : bits(8);
      grow(1);
      out[n++] = v;
    }
  }
  return n === out.length ? out : out.subarray(0, n);
}
