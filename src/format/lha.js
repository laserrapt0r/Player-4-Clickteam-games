// Minimal LHA reader (level-0/1/2 headers, methods -lh0- and -lh5-/-lh6-/
// -lh7-), enough for the LHA self-extractors some Klik & Play games ship
// as (an EXE stub followed by the archive). The -lh5- family is LZSS with
// static canonical Huffman blocks (Okumura/Yoshizaki ar002):
//   u16 block size, code-length tables (pt, c, then position), symbols.
//
//   findLha(u8) -> offset of the first member header or -1
//   readLha(u8) -> [{ name, method, size, extract() }]

function isMethod(u8, i) {
  return u8[i] === 0x2d && u8[i + 1] === 0x6c && (u8[i + 2] === 0x68 || u8[i + 2] === 0x7a)
    && u8[i + 4] === 0x2d;
}

export function findLha(u8, from = 0) {
  for (let i = from + 2; i + 22 < u8.length && i < from + 0x40000; i++) {
    if (!isMethod(u8, i)) continue;
    const h = i - 2;
    const level = u8[h + 20];
    if (level > 2) continue;
    if (level < 2 && (u8[h] < 20 || u8[h + 21] === 0 || u8[h + 21] > u8[h] - 20)) continue;
    return h;
  }
  return -1;
}

function cstr(u8, start, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(u8[start + i]);
  return s;
}

export function readLha(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let h = findLha(u8);
  if (h < 0) throw new Error('lha: kein LHA-Archiv gefunden');
  while (h + 22 <= u8.length && u8[h] !== 0) {
    if (!isMethod(u8, h + 2)) break;
    const method = cstr(u8, h + 2, 5);
    let compSize = dv.getUint32(h + 7, true);
    const size = dv.getUint32(h + 11, true);
    const level = u8[h + 20];
    let name = '';
    let data;
    let crc = -1;
    if (level === 0 || level === 1) {
      const nameLen = u8[h + 21];
      name = cstr(u8, h + 22, nameLen);
      crc = dv.getUint16(h + 22 + nameLen, true);
      let p = h + 2 + u8[h];
      if (level === 1) {
        // extended headers count towards compSize
        let next = dv.getUint16(p - 2, true);
        while (next) {
          if (u8[p] === 1) name = cstr(u8, p + 1, next - 3);
          const n2 = dv.getUint16(p + next - 2, true);
          p += next;
          compSize -= next;
          next = n2;
        }
      }
      data = p;
    } else {
      const total = dv.getUint16(h, true);
      let p = h + 24;
      let next = dv.getUint16(p - 2, true);
      while (next && p + next <= u8.length) {
        if (u8[p] === 1) name = cstr(u8, p + 1, next - 3);
        const n2 = dv.getUint16(p + next - 2, true);
        p += next;
        next = n2;
      }
      data = h + total;
      crc = dv.getUint16(h + 21, true);
    }
    const raw = u8.subarray(data, data + compSize);
    name = name.replace(/\\|\xff/g, '/');
    out.push({
      name, method, size,
      extract: () => {
        let res;
        if (method === '-lh0-' || method === '-lz4-') res = raw.slice();
        else {
          const bits = { '-lh5-': 13, '-lh6-': 15, '-lh7-': 16 }[method];
          if (!bits) throw new Error(`lha: Methode ${method} nicht unterstützt (${name})`);
          res = unLh5(raw, size, bits);
        }
        if (crc >= 0 && crc16(res) !== crc) throw new Error(`lha: Prüfsumme falsch (${name})`);
        return res;
      },
    });
    h = data + compSize;
  }
  return out;
}

// CRC-16/ARC (polynomial 0xA001, reflected)
const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xa001 : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc16(u8) {
  let c = 0;
  for (let i = 0; i < u8.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ u8[i]) & 0xff];
  return c;
}

// --------------------------------------------------------------- -lh5-

const NC = 510; // 256 literals + lengths 3..256
const NT = 19;

// canonical Huffman decoder (codes assigned by length, then symbol)
function huff(lengths, n) {
  const count = new Uint16Array(17);
  for (let i = 0; i < n; i++) count[lengths[i]]++;
  count[0] = 0;
  const offs = new Uint16Array(17);
  for (let l = 1; l < 17; l++) offs[l] = offs[l - 1] + count[l - 1];
  const symbol = new Uint16Array(n);
  for (let i = 0; i < n; i++) if (lengths[i]) symbol[offs[lengths[i]]++] = i;
  return { count, symbol, single: -1 };
}

export function unLh5(src, size, dictBits = 13) {
  const out = new Uint8Array(size);
  let pos = 0;
  let bitPos = 0; // bit index into src
  const bit = () => {
    const b = (src[bitPos >> 3] >> (7 - (bitPos & 7))) & 1;
    bitPos++;
    return b;
  };
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | bit();
    return v;
  };
  const decode = (t) => {
    if (t.single >= 0) return t.single;
    let code = 0; let first = 0; let index = 0;
    for (let len = 1; len < 17; len++) {
      code |= bit();
      const c = t.count[len];
      if (code - c < first) return t.symbol[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('lha: ungültiger Huffman-Code');
  };
  const np = dictBits + 1;
  const pbit = dictBits >= 15 ? 5 : 4;
  const readPt = (nn, nbit, special) => {
    const n = bits(nbit);
    const len = new Uint8Array(nn);
    if (n === 0) { const t = huff(len, nn); t.single = bits(nbit); return t; }
    let i = 0;
    while (i < n && i < nn) {
      let c = bits(3);
      if (c === 7) while (bit()) c++;
      len[i++] = c;
      if (i === special) { let z = bits(2); while (z-- > 0 && i < nn) len[i++] = 0; }
    }
    return huff(len, nn);
  };
  const readC = (pt) => {
    const n = bits(9);
    const len = new Uint8Array(NC);
    if (n === 0) { const t = huff(len, NC); t.single = bits(9); return t; }
    let i = 0;
    while (i < n && i < NC) {
      let c = decode(pt);
      if (c <= 2) {
        if (c === 0) c = 1; else if (c === 1) c = bits(4) + 3; else c = bits(9) + 20;
        while (c-- > 0 && i < NC) len[i++] = 0;
      } else len[i++] = c - 2;
    }
    return huff(len, NC);
  };
  let block = 0;
  let ct = null; let pt = null;
  const total = src.length * 8;
  while (pos < size) {
    if (block === 0) {
      if (bitPos + 16 > total) break;
      block = bits(16);
      const t = readPt(NT, 5, 3);
      ct = readC(t);
      pt = readPt(np, pbit, -1);
    }
    block--;
    const c = decode(ct);
    if (c < 256) { out[pos++] = c; continue; }
    const length = c - 253;
    let d = decode(pt);
    if (d) d = (1 << (d - 1)) + bits(d - 1);
    let from = pos - d - 1;
    for (let k = 0; k < length && pos < size; k++, from++) out[pos++] = from >= 0 ? out[from] : 0x20;
  }
  return out;
}
