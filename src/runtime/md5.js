// MD5 of a text (Latin-1 bytes), as hex: only for the "MD5 signature"
// expression of the String Parser extension (RFC 1321).
const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
const S = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];

export function md5(text) {
  const src = Uint8Array.from(String(text), (c) => c.charCodeAt(0) & 255);
  const n = ((src.length + 8) >> 6) + 1;
  const dv = new DataView(new ArrayBuffer(n * 64));
  src.forEach((b, i) => dv.setUint8(i, b));
  dv.setUint8(src.length, 0x80);
  dv.setUint32(n * 64 - 8, (src.length * 8) >>> 0, true);
  dv.setUint32(n * 64 - 4, Math.floor(src.length / 2 ** 29), true);
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  for (let o = 0; o < n * 64; o += 64) {
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      const r = i >> 4;
      const f = r === 0 ? (b & c) | (~b & d) : r === 1 ? (d & b) | (~d & c) : r === 2 ? b ^ c ^ d : c ^ (b | ~d);
      const g = [i, 5 * i + 1, 3 * i + 5, 7 * i][r] & 15;
      const x = (a + f + K[i] + dv.getInt32(o + g * 4, true)) | 0;
      const s = S[r][i & 3];
      [a, d, c, b] = [d, c, b, (b + ((x << s) | (x >>> (32 - s)))) | 0];
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((v, i) => out.setInt32(i * 4, v, true));
  return Array.from(new Uint8Array(out.buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}
