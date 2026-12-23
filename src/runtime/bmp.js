// Windows bitmaps (uncompressed, 1/4/8/16/24/32 bit) <-> RGBA. Read here
// instead of by the browser because the games expect a loaded picture in
// the same event.

export function decodeBmp(data) {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 26 || data[0] !== 0x42 || data[1] !== 0x4d) return null;
  const start = dv.getUint32(10, true);
  const head = dv.getUint32(14, true);
  const core = head === 12;
  const width = core ? dv.getUint16(18, true) : dv.getInt32(18, true);
  const rows = core ? dv.getUint16(20, true) : dv.getInt32(22, true);
  const bpp = dv.getUint16(core ? 24 : 28, true);
  const compression = core ? 0 : dv.getUint32(30, true);
  const height = Math.abs(rows);
  if (compression !== 0 || width < 1 || height < 1 || width * height > 64 << 20) return null;
  const stride = ((width * bpp + 31) >> 5) * 4;
  if (![1, 4, 8, 16, 24, 32].includes(bpp) || start + stride * height > data.length + 3) return null;
  const palette = 14 + head, entry = core ? 3 : 4;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = start + stride * (rows > 0 ? height - 1 - y : y);
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      let p;
      if (bpp >= 24) p = row + x * (bpp >> 3);
      else if (bpp === 16) {
        const v = dv.getUint16(row + x * 2, true);
        rgba[o] = ((v >> 10) & 31) * 255 / 31; rgba[o + 1] = ((v >> 5) & 31) * 255 / 31; rgba[o + 2] = (v & 31) * 255 / 31; rgba[o + 3] = 255;
        continue;
      } else {
        const b = data[row + ((x * bpp) >> 3)];
        p = palette + entry * ((b >> (8 - bpp - ((x * bpp) & 7))) & ((1 << bpp) - 1));
      }
      rgba[o] = data[p + 2]; rgba[o + 1] = data[p + 1]; rgba[o + 2] = data[p]; rgba[o + 3] = 255;
    }
  }
  return { width, height, rgba };
}

export function encodeBmp(width, height, rgba) {
  const stride = (width * 3 + 3) & ~3;
  const out = new Uint8Array(54 + stride * height);
  const dv = new DataView(out.buffer);
  out[0] = 0x42; out[1] = 0x4d;
  dv.setUint32(2, out.length, true);
  dv.setUint32(10, 54, true);
  dv.setUint32(14, 40, true);
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true);
  dv.setUint16(26, 1, true);
  dv.setUint16(28, 24, true);
  dv.setUint32(34, stride * height, true);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, o = 54 + (height - 1 - y) * stride + x * 3;
      out[o] = rgba[i + 2]; out[o + 1] = rgba[i + 1]; out[o + 2] = rgba[i];
    }
  }
  return out;
}
