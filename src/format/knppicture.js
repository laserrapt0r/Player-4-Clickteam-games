// Media of Klik & Play's non-level frames: picture frames embed a GIF, PCX
// or BMP file at frame offset 0x78, animation frames an Autodesk FLI/FLC
// (u32 size, u16 0xAF11/0xAF12, ...). Decoded to RGBA.

function rgbaOf(w, h) { return new Uint8ClampedArray(w * h * 4); }

function fromIndexed(idx, w, h, pal) {
  const rgba = rgbaOf(w, h);
  for (let i = 0; i < w * h; i++) {
    const c = pal[idx[i]] || [0, 0, 0];
    rgba[i * 4] = c[0]; rgba[i * 4 + 1] = c[1]; rgba[i * 4 + 2] = c[2]; rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

// ------------------------------------------------------------------- GIF

function decodeGif(u8) {
  if (u8.length < 13) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 6;
  const sw = dv.getUint16(o, true); const sh = dv.getUint16(o + 2, true);
  const packed = u8[o + 4];
  o += 7;
  let gct = null;
  const readTable = (n) => {
    const t = [];
    for (let i = 0; i < n; i++) t.push([u8[o + 3 * i], u8[o + 3 * i + 1], u8[o + 3 * i + 2]]);
    o += 3 * n;
    return t;
  };
  if (packed & 0x80) gct = readTable(2 << (packed & 7));
  while (o < u8.length) {
    const b = u8[o++];
    if (b === 0x21) { // extension
      o++;
      while (o < u8.length && u8[o]) o += u8[o] + 1;
      o++;
    } else if (b === 0x2c) {
      const ix = dv.getUint16(o, true); const iy = dv.getUint16(o + 2, true);
      const iw = dv.getUint16(o + 4, true); const ih = dv.getUint16(o + 6, true);
      const ip = u8[o + 8];
      o += 9;
      const table = (ip & 0x80) ? readTable(2 << (ip & 7)) : gct || [];
      const minCode = u8[o++];
      const chunks = [];
      while (o < u8.length && u8[o]) { chunks.push(u8.subarray(o + 1, o + 1 + u8[o])); o += u8[o] + 1; }
      const data = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let p = 0;
      for (const c of chunks) { data.set(c, p); p += c.length; }
      const pix = lzwGif(data, minCode, iw * ih);
      let idx = pix;
      if (ip & 0x40) { // interlaced
        idx = new Uint8Array(iw * ih);
        let row = 0;
        for (const [start, step] of [[0, 8], [4, 8], [2, 4], [1, 2]]) {
          for (let y = start; y < ih; y += step, row++) idx.set(pix.subarray(row * iw, row * iw + iw), y * iw);
        }
      }
      const full = new Uint8Array(sw * sh);
      for (let y = 0; y < ih && y + iy < sh; y++) {
        for (let x = 0; x < iw && x + ix < sw; x++) full[(y + iy) * sw + x + ix] = idx[y * iw + x];
      }
      return { width: sw, height: sh, rgba: fromIndexed(full, sw, sh, table) };
    } else break;
  }
  return null;
}

function lzwGif(data, minCode, total) {
  const out = new Uint8Array(total);
  const clear = 1 << minCode;
  const eoi = clear + 1;
  const prefix = new Int16Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  for (let i = 0; i < clear; i++) { prefix[i] = -1; suffix[i] = i; first[i] = i; }
  let size = minCode + 1;
  let next = clear + 2;
  let prev = -1;
  let bits = 0; let acc = 0; let pos = 0; let n = 0;
  while (n < total) {
    while (bits < size && pos < data.length) { acc |= data[pos++] << bits; bits += 8; }
    if (bits < size) break;
    const code = acc & ((1 << size) - 1);
    acc >>>= size; bits -= size;
    if (code === clear) { size = minCode + 1; next = clear + 2; prev = -1; continue; }
    if (code === eoi) break;
    let sp = 0;
    let c = code;
    if (code >= next) {
      if (prev < 0 || code > next) break;
      stack[sp++] = first[prev];
      c = prev;
    }
    while (c >= 0 && sp < 4097) { stack[sp++] = suffix[c]; c = prefix[c]; }
    const fc = stack[sp - 1];
    while (sp && n < total) out[n++] = stack[--sp];
    if (prev >= 0 && next < 4096) {
      prefix[next] = prev; suffix[next] = fc; first[next] = first[prev];
      next++;
      if (next === (1 << size) && size < 12) size++;
    }
    prev = code;
  }
  return out;
}

// ------------------------------------------------------------------- PCX

function decodePcx(u8) {
  if (u8.length < 128 || u8[0] !== 0x0a) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const bpp = u8[3];
  const w = dv.getUint16(8, true) - dv.getUint16(4, true) + 1;
  const h = dv.getUint16(10, true) - dv.getUint16(6, true) + 1;
  const planes = u8[65];
  const bpl = dv.getUint16(66, true);
  if (bpp !== 8 || w <= 0 || h <= 0 || w > 4096 || h > 4096) return null;
  const line = bpl * planes;
  const raw = new Uint8Array(line * h);
  let o = 128; let n = 0;
  while (n < raw.length && o < u8.length) {
    const b = u8[o++];
    if ((b & 0xc0) === 0xc0) {
      const cnt = b & 0x3f; const v = u8[o++];
      for (let k = 0; k < cnt && n < raw.length; k++) raw[n++] = v;
    } else raw[n++] = b;
  }
  const rgba = rgbaOf(w, h);
  if (planes === 1) {
    let pal = [];
    const pp = u8.length - 769;
    if (pp > 128 && u8[pp] === 0x0c) for (let i = 0; i < 256; i++) pal.push([u8[pp + 1 + 3 * i], u8[pp + 2 + 3 * i], u8[pp + 3 + 3 * i]]);
    else pal = Array.from({ length: 256 }, (_, i) => [i, i, i]);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const c = pal[raw[y * line + x]]; const q = (y * w + x) * 4;
      rgba[q] = c[0]; rgba[q + 1] = c[1]; rgba[q + 2] = c[2]; rgba[q + 3] = 255;
    }
  } else if (planes >= 3) {
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const q = (y * w + x) * 4; const b0 = y * line + x;
      rgba[q] = raw[b0]; rgba[q + 1] = raw[b0 + bpl]; rgba[q + 2] = raw[b0 + 2 * bpl]; rgba[q + 3] = 255;
    }
  } else return null;
  return { width: w, height: h, rgba };
}

// ------------------------------------------------------------------- BMP

function decodeBmp(u8) {
  if (u8.length < 54 || u8[0] !== 0x42 || u8[1] !== 0x4d) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const off = dv.getUint32(10, true);
  const hs = dv.getUint32(14, true);
  const w = dv.getInt32(18, true); let h = dv.getInt32(22, true);
  const bits = dv.getUint16(28, true);
  const comp = dv.getUint32(30, true);
  if (comp !== 0 || w <= 0 || !h) return null;
  const top = h < 0; h = Math.abs(h);
  const pal = [];
  const nCol = dv.getUint32(46, true) || (bits <= 8 ? 1 << bits : 0);
  for (let i = 0; i < nCol; i++) { const p = 14 + hs + 4 * i; pal.push([u8[p + 2], u8[p + 1], u8[p]]); }
  const stride = ((w * bits + 31) >> 5) * 4;
  const rgba = rgbaOf(w, h);
  for (let y = 0; y < h; y++) {
    const row = off + (top ? y : h - 1 - y) * stride;
    for (let x = 0; x < w; x++) {
      let c;
      if (bits === 24) c = [u8[row + 3 * x + 2], u8[row + 3 * x + 1], u8[row + 3 * x]];
      else if (bits === 8) c = pal[u8[row + x]];
      else if (bits === 4) c = pal[(u8[row + (x >> 1)] >> ((x & 1) ? 0 : 4)) & 15];
      else return null;
      const q = (y * w + x) * 4;
      rgba[q] = c?.[0] || 0; rgba[q + 1] = c?.[1] || 0; rgba[q + 2] = c?.[2] || 0; rgba[q + 3] = 255;
    }
  }
  return { width: w, height: h, rgba };
}

// body: frame data from offset 0x70 (the media file sits at +8)
export function decodeKnpPicture(body) {
  for (const at of [8, 6, 10, 12]) {
    const u = body.subarray(at);
    let r = null;
    if (u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46) r = decodeGif(u);
    else if (u[0] === 0x0a && u[2] === 1) r = decodePcx(u);
    else if (u[0] === 0x42 && u[1] === 0x4d) r = decodeBmp(u);
    if (r) return r;
  }
  return null;
}

// ------------------------------------------------------------- FLI / FLC

// clear: colour number 0 is transparent (films shown as objects)
export function decodeFlic(body, { maxFrames = 400, maxPixels = 80e6, clear = false } = {}) {
  let at = -1;
  for (let i = 0; i + 16 < Math.min(body.length, 64); i++) {
    if (body[i + 5] === 0xaf && (body[i + 4] === 0x11 || body[i + 4] === 0x12)) { at = i; break; }
  }
  if (at < 0) return null;
  const u8 = body.subarray(at);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const isFlc = u8[4] === 0x12;
  const count = dv.getUint16(6, true);
  const w = dv.getUint16(8, true); const h = dv.getUint16(10, true);
  if (!w || !h || w > 2048 || h > 2048) return null;
  const speed = isFlc ? dv.getUint32(16, true) : dv.getUint16(16, true) * 1000 / 70;
  let o = isFlc && dv.getUint32(80, true) ? dv.getUint32(80, true) : 128;
  const screen = new Uint8Array(w * h);
  const pal = Array.from({ length: 256 }, () => [0, 0, 0]);
  const frames = [];
  const limit = Math.min(count, maxFrames, Math.floor(maxPixels / (w * h)));
  for (let f = 0; f < count && frames.length < limit && o + 16 <= u8.length; f++) {
    const size = dv.getUint32(o, true);
    const type = dv.getUint16(o + 4, true);
    if (size < 16) break;
    if (type === 0xf1fa) {
      const chunks = dv.getUint16(o + 6, true);
      let c = o + 16;
      for (let k = 0; k < chunks && c + 6 <= u8.length; k++) {
        const cs = dv.getUint32(c, true);
        const ct = dv.getUint16(c + 4, true);
        try { flicChunk(u8, dv, c + 6, ct, screen, pal, w, h); } catch { /* damaged chunk */ }
        if (cs < 6) break;
        c += cs;
      }
      const rgba = fromIndexed(screen, w, h, pal);
      if (clear) for (let i = 0; i < screen.length; i++) if (!screen[i]) rgba[i * 4 + 3] = 0;
      frames.push({ width: w, height: h, rgba });
    } else f--; // prefix chunk (0xF100) does not count as a frame
    o += size;
  }
  return frames.length ? { frames, delayMs: speed || 70, width: w, height: h } : null;
}

function flicChunk(u8, dv, p, type, s, pal, w, h) {
  switch (type) {
    case 4: case 11: { // COLOR_256 / COLOR_64
      const packets = dv.getUint16(p, true); p += 2;
      let i = 0;
      const sh = type === 11 ? 2 : 0;
      for (let k = 0; k < packets; k++) {
        i += u8[p++];
        let n = u8[p++] || 256;
        while (n-- > 0 && i < 256) { pal[i++] = [u8[p] << sh & 255, u8[p + 1] << sh & 255, u8[p + 2] << sh & 255]; p += 3; }
      }
      break;
    }
    case 13: s.fill(0); break; // BLACK
    case 16: s.set(u8.subarray(p, p + w * h)); break; // COPY
    case 15: { // BYTE_RUN
      for (let y = 0; y < h; y++) {
        p++; // packet count (unreliable)
        let x = 0;
        const row = y * w;
        while (x < w) {
          const cnt = (u8[p++] << 24) >> 24;
          if (cnt > 0) { const v = u8[p++]; for (let k = 0; k < cnt && x < w; k++) s[row + x++] = v; }
          else if (cnt < 0) { for (let k = 0; k < -cnt && x < w; k++) s[row + x++] = u8[p++]; }
          else break;
        }
      }
      break;
    }
    case 12: { // DELTA_FLI (LC)
      let y = dv.getUint16(p, true); const lines = dv.getUint16(p + 2, true); p += 4;
      for (let l = 0; l < lines && y < h; l++, y++) {
        const packets = u8[p++];
        let x = 0;
        for (let k = 0; k < packets; k++) {
          x += u8[p++];
          const cnt = (u8[p++] << 24) >> 24;
          if (cnt > 0) { for (let j = 0; j < cnt; j++) if (x < w) s[y * w + x++] = u8[p++]; else p++; }
          else { const v = u8[p++]; for (let j = 0; j < -cnt && x < w; j++) s[y * w + x++] = v; }
        }
      }
      break;
    }
    case 7: { // DELTA_FLC (SS2)
      let lines = dv.getUint16(p, true); p += 2;
      let y = 0;
      while (lines > 0 && y < h) {
        let word = dv.getUint16(p, true); p += 2;
        if ((word & 0xc000) === 0xc000) { y += 0x10000 - word; continue; }
        if ((word & 0xc000) === 0x8000) { s[y * w + w - 1] = word & 0xff; word = dv.getUint16(p, true); p += 2; }
        let x = 0;
        for (let k = 0; k < word; k++) {
          x += u8[p++];
          const cnt = (u8[p++] << 24) >> 24;
          if (cnt > 0) { for (let j = 0; j < 2 * cnt; j++) { if (x < w) s[y * w + x] = u8[p]; x++; p++; } }
          else { const a = u8[p]; const b = u8[p + 1]; p += 2; for (let j = 0; j < -cnt; j++) { if (x < w) s[y * w + x] = a; x++; if (x < w) s[y * w + x] = b; x++; } }
        }
        y++; lines--;
      }
      break;
    }
    default: break;
  }
}
