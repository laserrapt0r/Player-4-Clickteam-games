// Synchronous DEFLATE/zlib decompressor (tiny-inflate style).
// Self-contained so the parser works identically in Node and the browser
// without async DecompressionStream plumbing.

const LENGTH_BITS = new Uint8Array([
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
]);
const LENGTH_BASE = new Uint16Array([
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
]);
const DIST_BITS = new Uint8Array([
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
]);
const DIST_BASE = new Uint16Array([
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
]);
const CLC_ORDER = new Uint8Array([16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]);

class Tree {
  constructor() {
    this.counts = new Uint16Array(16);
    this.symbols = new Uint16Array(288);
  }
  build(lengths, off, num) {
    this.counts.fill(0);
    for (let i = 0; i < num; i++) this.counts[lengths[off + i]]++;
    this.counts[0] = 0;
    const offs = new Uint16Array(16);
    let sum = 0;
    for (let i = 1; i < 16; i++) { offs[i] = sum; sum += this.counts[i]; }
    for (let i = 0; i < num; i++) {
      if (lengths[off + i]) this.symbols[offs[lengths[off + i]]++] = i;
    }
  }
}

const FIXED_LIT = new Tree();
const FIXED_DIST = new Tree();
{
  const l = new Uint8Array(288);
  for (let i = 0; i < 144; i++) l[i] = 8;
  for (let i = 144; i < 256; i++) l[i] = 9;
  for (let i = 256; i < 280; i++) l[i] = 7;
  for (let i = 280; i < 288; i++) l[i] = 8;
  FIXED_LIT.build(l, 0, 288);
  const d = new Uint8Array(30).fill(5);
  FIXED_DIST.build(d, 0, 30);
}

class Inflator {
  constructor(src, expectedSize) {
    this.src = src;
    this.pos = 0;
    this.tag = 0;
    this.bitcount = 0;
    this.out = new Uint8Array(expectedSize > 0 ? expectedSize : Math.max(1024, src.length * 4));
    this.outLen = 0;
    this.fixedOut = expectedSize > 0;
  }

  ensure(n) {
    if (this.outLen + n <= this.out.length) return;
    let cap = this.out.length * 2;
    while (cap < this.outLen + n) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.out.subarray(0, this.outLen));
    this.out = next;
  }

  getBit() {
    if (!this.bitcount--) {
      this.tag = this.src[this.pos++];
      this.bitcount = 7;
    }
    const bit = this.tag & 1;
    this.tag >>>= 1;
    return bit;
  }

  getBits(num) {
    let val = 0;
    for (let i = 0; i < num; i++) val |= this.getBit() << i;
    return val;
  }

  decodeSymbol(tree) {
    let sum = 0, cur = 0, len = 0;
    do {
      cur = 2 * cur + this.getBit();
      len++;
      sum += tree.counts[len];
      cur -= tree.counts[len];
    } while (cur >= 0);
    return tree.symbols[sum + cur];
  }

  decodeTrees(lt, dt) {
    const hlit = this.getBits(5) + 257;
    const hdist = this.getBits(5) + 1;
    const hclen = this.getBits(4) + 4;
    const clcLens = new Uint8Array(19);
    for (let i = 0; i < hclen; i++) clcLens[CLC_ORDER[i]] = this.getBits(3);
    const clcTree = new Tree();
    clcTree.build(clcLens, 0, 19);

    const lengths = new Uint8Array(hlit + hdist);
    let n = 0;
    while (n < hlit + hdist) {
      const sym = this.decodeSymbol(clcTree);
      if (sym === 16) {
        const prev = lengths[n - 1];
        let rep = this.getBits(2) + 3;
        while (rep--) lengths[n++] = prev;
      } else if (sym === 17) {
        let rep = this.getBits(3) + 3;
        while (rep--) lengths[n++] = 0;
      } else if (sym === 18) {
        let rep = this.getBits(7) + 11;
        while (rep--) lengths[n++] = 0;
      } else {
        lengths[n++] = sym;
      }
    }
    lt.build(lengths, 0, hlit);
    dt.build(lengths, hlit, hdist);
  }

  inflateBlock(lt, dt) {
    for (;;) {
      const sym = this.decodeSymbol(lt);
      if (sym === 256) return;
      if (sym < 256) {
        this.ensure(1);
        this.out[this.outLen++] = sym;
      } else {
        const s = sym - 257;
        const length = LENGTH_BASE[s] + this.getBits(LENGTH_BITS[s]);
        const dsym = this.decodeSymbol(dt);
        const dist = DIST_BASE[dsym] + this.getBits(DIST_BITS[dsym]);
        this.ensure(length);
        let from = this.outLen - dist;
        for (let i = 0; i < length; i++) this.out[this.outLen++] = this.out[from++];
      }
    }
  }

  inflateStored() {
    this.bitcount = 0;
    const len = this.src[this.pos] | (this.src[this.pos + 1] << 8);
    this.pos += 4; // len + nlen
    this.ensure(len);
    this.out.set(this.src.subarray(this.pos, this.pos + len), this.outLen);
    this.outLen += len;
    this.pos += len;
  }

  run() {
    const lt = new Tree(), dt = new Tree();
    let final;
    do {
      final = this.getBit();
      const type = this.getBits(2);
      if (type === 0) this.inflateStored();
      else if (type === 1) this.inflateBlock(FIXED_LIT, FIXED_DIST);
      else if (type === 2) { this.decodeTrees(lt, dt); this.inflateBlock(lt, dt); }
      else throw new Error('inflate: invalid block type');
    } while (!final);
    return this.outLen === this.out.length ? this.out : this.out.subarray(0, this.outLen);
  }
}

// Raw DEFLATE stream
export function inflateRaw(src, expectedSize = -1) {
  return new Inflator(src, expectedSize).run();
}

// zlib stream (2-byte header, adler32 trailer ignored)
export function inflateZlib(src, expectedSize = -1) {
  if (src.length < 2) throw new Error('inflate: truncated zlib data');
  const cmf = src[0], flg = src[1];
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0) {
    throw new Error('inflate: bad zlib header');
  }
  if (flg & 0x20) throw new Error('inflate: preset dictionary not supported');
  return new Inflator(src.subarray(2), expectedSize).run();
}

// ------------------------------------------------------------------------
// Clickteam's own DEFLATE variant (Multimedia Fusion 1.x, Click & Create /
// TGF banks; anaconda data/tinflate.c): the block header is a 3-bit type
// (5 = fixed Huffman, 6 = dynamic, 7 = stored) followed by the final bit,
// the code-length alphabet order is 18,17,16,0..15, and stored blocks carry
// only a u16 length (no complement).
const CLICK_CLC_ORDER = new Uint8Array([18, 17, 16, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

class ClickInflator extends Inflator {
  decodeTrees(lt, dt) {
    const hlit = this.getBits(5) + 257;
    const hdist = this.getBits(5) + 1;
    const hclen = this.getBits(4) + 4;
    const clcLens = new Uint8Array(19);
    for (let i = 0; i < hclen; i++) clcLens[CLICK_CLC_ORDER[i]] = this.getBits(3);
    const clcTree = new Tree();
    clcTree.build(clcLens, 0, 19);
    const lengths = new Uint8Array(hlit + hdist + 140);
    let n = 0;
    while (n < hlit + hdist) {
      const sym = this.decodeSymbol(clcTree);
      if (sym === 16) {
        const prev = lengths[n - 1];
        let rep = this.getBits(2) + 3;
        while (rep--) lengths[n++] = prev;
      } else if (sym === 17) {
        let rep = this.getBits(3) + 3;
        while (rep--) lengths[n++] = 0;
      } else if (sym === 18) {
        let rep = this.getBits(7) + 11;
        while (rep--) lengths[n++] = 0;
      } else {
        lengths[n++] = sym;
      }
    }
    lt.build(lengths, 0, hlit);
    dt.build(lengths, hlit, hdist);
  }

  inflateStored() {
    this.bitcount = 0;
    const len = this.src[this.pos] | (this.src[this.pos + 1] << 8);
    this.pos += 2;
    this.ensure(len);
    this.out.set(this.src.subarray(this.pos, this.pos + len), this.outLen);
    this.outLen += len;
    this.pos += len;
  }

  run() {
    const lt = new Tree(), dt = new Tree();
    let final;
    do {
      const type = this.getBits(3);
      final = this.getBit();
      if (type === 7) this.inflateStored();
      else if (type === 5) this.inflateBlock(FIXED_LIT, FIXED_DIST);
      else if (type === 6) { this.decodeTrees(lt, dt); this.inflateBlock(lt, dt); }
      else throw new Error(`inflate: invalid Clickteam block type ${type}`);
      if (this.pos > this.src.length + 1) throw new Error('inflate: Clickteam stream overrun');
    } while (!final);
    return this.outLen === this.out.length ? this.out : this.out.subarray(0, this.outLen);
  }
}

// One Clickteam-compressed stream; returns { data, consumed } (bytes of src
// used, so callers can step over concatenated streams).
export function inflateClick(src, expectedSize = -1) {
  const inf = new ClickInflator(src, expectedSize);
  const data = inf.run();
  return { data, consumed: inf.pos };
}

// LZ4 block (images of Fusion 2.5+)
export function lz4Block(src, size) {
  const out = new Uint8Array(size);
  let i = 0;
  let o = 0;
  const length = (n) => {
    if (n !== 15) return n;
    let b;
    do { b = src[i++]; n += b; } while (b === 255);
    return n;
  };
  while (i < src.length && o < size) {
    const token = src[i++];
    const literals = length(token >> 4);
    out.set(src.subarray(i, i + Math.min(literals, size - o)), o);
    i += literals;
    o += literals;
    if (i >= src.length || o >= size) break;
    const offset = src[i] | (src[i + 1] << 8);
    i += 2;
    if (offset === 0 || offset > o) throw new Error('lz4: bad offset');
    for (let n = length(token & 15) + 4; n > 0 && o < size; n--, o++) out[o] = out[o - offset];
  }
  return out;
}
