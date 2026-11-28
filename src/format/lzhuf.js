// LZHUF decompressor (Haruyasu Yoshizaki's LZHUF.C, 1988: LZSS with a
// 4 KiB window pre-filled with spaces and adaptive Huffman coding of
// literals/lengths, positions with a static upper-6-bit table). Used by the
// Klik & Play stand-alone installer (Europress, 1994) for its .dat members.
//
//   unLzhuf(src, size) -> Uint8Array   (src: bit stream after the u32 size;
//   .consumed = bytes of src read)

import { tError } from '../i18n.js';

const N = 4096;
const F = 60;
const THRESHOLD = 2;
const N_CHAR = 256 - THRESHOLD + F; // 314
const T = N_CHAR * 2 - 1; // 627
const R = T - 1;
const MAX_FREQ = 0x8000;

const D_CODE = new Uint8Array(256);
const D_LEN = new Uint8Array(256);
(() => {
  // runs of [count, codes, bit length]
  let i = 0;
  let code = 0;
  for (const [per, n, len] of [[32, 1, 3], [16, 3, 4], [8, 8, 5], [4, 12, 6], [2, 24, 7], [1, 16, 8]]) {
    for (let k = 0; k < n; k++, code++) for (let j = 0; j < per; j++, i++) { D_CODE[i] = code; D_LEN[i] = len; }
  }
})();

export function unLzhuf(src, size) {
  const freq = new Uint32Array(T + 1);
  const prnt = new Int32Array(T + N_CHAR);
  const son = new Int32Array(T);
  for (let i = 0; i < N_CHAR; i++) { freq[i] = 1; son[i] = i + T; prnt[i + T] = i; }
  for (let i = 0, j = N_CHAR; j <= R; i += 2, j++) {
    freq[j] = freq[i] + freq[i + 1];
    son[j] = i;
    prnt[i] = prnt[i + 1] = j;
  }
  freq[T] = 0xffff;
  prnt[R] = 0;

  const reconst = () => {
    let j = 0;
    for (let i = 0; i < T; i++) {
      if (son[i] >= T) { freq[j] = (freq[i] + 1) >> 1; son[j] = son[i]; j++; }
    }
    for (let i = 0, jj = N_CHAR; jj < T; i += 2, jj++) {
      const f = freq[i] + freq[i + 1];
      freq[jj] = f;
      let k = jj - 1;
      while (f < freq[k]) k--;
      k++;
      freq.copyWithin(k + 1, k, jj);
      freq[k] = f;
      son.copyWithin(k + 1, k, jj);
      son[k] = i;
    }
    for (let i = 0; i < T; i++) {
      const k = son[i];
      if (k >= T) prnt[k] = i; else prnt[k] = prnt[k + 1] = i;
    }
  };

  const update = (sym) => {
    if (freq[R] === MAX_FREQ) reconst();
    let c = prnt[sym + T];
    do {
      const k = ++freq[c];
      let l = c + 1;
      if (k > freq[l]) {
        while (k > freq[++l]);
        l--;
        freq[c] = freq[l];
        freq[l] = k;
        const i = son[c];
        prnt[i] = l;
        if (i < T) prnt[i + 1] = l;
        const j = son[l];
        son[l] = i;
        prnt[j] = c;
        if (j < T) prnt[j + 1] = c;
        son[c] = j;
        c = l;
      }
      c = prnt[c];
    } while (c !== 0);
  };

  let pos = 0;
  let buf = 0; // bit buffer, MSB first
  let len = 0;
  const bit = () => {
    if (len === 0) { buf = pos < src.length ? src[pos] : 0; pos++; len = 8; }
    len--;
    return (buf >> len) & 1;
  };
  const byte = () => {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | bit();
    return v;
  };

  const out = new Uint8Array(size);
  const text = new Uint8Array(N).fill(0x20);
  let r = N - F;
  let n = 0;
  const limit = src.length + 8;
  while (n < size) {
    if (pos > limit) throw tError('lzhuf: ', 'fmt.tooShort');
    let c = son[R];
    while (c < T) c = son[c + bit()];
    c -= T;
    update(c);
    if (c < 256) {
      out[n++] = c;
      text[r] = c;
      r = (r + 1) & (N - 1);
    } else {
      let i = byte();
      const hi = D_CODE[i] << 6;
      let j = D_LEN[i] - 2;
      while (j--) i = (i << 1) | bit();
      const p = (r - (hi | (i & 0x3f)) - 1) & (N - 1);
      const cnt = c - 255 + THRESHOLD;
      for (let k = 0; k < cnt && n < size; k++) {
        const v = text[(p + k) & (N - 1)];
        out[n++] = v;
        text[r] = v;
        r = (r + 1) & (N - 1);
      }
    }
  }
  out.consumed = pos;
  return out;
}
