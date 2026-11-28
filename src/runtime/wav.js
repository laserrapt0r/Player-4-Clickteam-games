// DOM-free WAV decoder for sound bank samples. Decoding ourselves (instead of
// AudioContext.decodeAudioData) makes playback synchronous — the sample's
// length is known the moment an action plays it, even while the browser
// keeps the AudioContext suspended — and handles the odd files Klik & Play
// games carry: 8-bit unsigned PCM, MS-ADPCM, IMA-ADPCM, A-law/µ-law,
// unusual sample rates, truncated data chunks, broken fmt headers.
//
// decodeWav(u8, { fallbackRate, fallbackBits }) ->
//   { sampleRate, channels: Float32Array[], length, format, guessed }
// Throws on input that is not RIFF/WAVE at all.

import { tError } from '../i18n.js';

const TAG_PCM = 1, TAG_MSADPCM = 2, TAG_FLOAT = 3, TAG_ALAW = 6, TAG_MULAW = 7,
  TAG_IMAADPCM = 17, TAG_EXTENSIBLE = 0xfffe;

function ascii(d, o) { return String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]); }

export function isWav(d) {
  return d && d.length >= 12 && ascii(d, 0) === 'RIFF' && ascii(d, 8) === 'WAVE';
}

// Walk the RIFF chunks; tolerant of bogus sizes (clamped to the file).
function readChunks(d) {
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  let fmt = null, data = null;
  let o = 12;
  while (o + 8 <= d.length) {
    const id = ascii(d, o);
    let size = dv.getUint32(o + 4, true);
    const body = o + 8;
    if (body + size > d.length) size = d.length - body;
    if (id === 'fmt ' && !fmt && size >= 14) fmt = { off: body, size };
    else if (id === 'data' && !data) data = { off: body, size };
    o = body + size + (size & 1);
  }
  // No data chunk header found but a fmt chunk: assume data follows it.
  if (!data && fmt) {
    const off = fmt.off + fmt.size;
    data = { off, size: Math.max(0, d.length - off) };
  }
  return { dv, fmt, data };
}

function parseFmt(dv, fmt) {
  const o = fmt.off;
  const f = {
    tag: dv.getUint16(o, true),
    channels: dv.getUint16(o + 2, true),
    sampleRate: dv.getUint32(o + 4, true),
    byteRate: dv.getUint32(o + 8, true),
    blockAlign: dv.getUint16(o + 12, true),
    bits: fmt.size >= 16 ? dv.getUint16(o + 14, true) : 8,
    extra: null,
  };
  if (fmt.size >= 18) {
    const cb = dv.getUint16(o + 16, true);
    if (cb > 0 && 18 + cb <= fmt.size) f.extra = { off: o + 18, size: cb };
  }
  if (f.tag === TAG_EXTENSIBLE && f.extra && f.extra.size >= 22) {
    f.tag = dv.getUint16(f.extra.off + 6, true); // SubFormat GUID's first 2 bytes
  }
  return f;
}

function plausible(f) {
  if (f.channels < 1 || f.channels > 8) return false;
  if (f.sampleRate < 1000 || f.sampleRate > 192000) return false;
  switch (f.tag) {
    case TAG_PCM: return [8, 16, 24, 32].includes(f.bits);
    case TAG_FLOAT: return f.bits === 32 || f.bits === 64;
    case TAG_ALAW: case TAG_MULAW: return f.bits === 8;
    case TAG_MSADPCM: case TAG_IMAADPCM: return f.blockAlign > 0 && f.bits === 4;
    default: return false;
  }
}

// Broken header (seen in South Park RPG: fmt overwritten with sample bytes):
// guess 8-bit unsigned vs 16-bit signed from the byte statistics — 16-bit
// LE audio has its high bytes clustered near 0x00/0xFF.
function guessFormat(d, data, fallbackRate, fallbackBits) {
  const n = Math.min(data.size, 4096) & ~1;
  let hiNearZero = 0, loNearZero = 0;
  for (let i = 0; i < n; i += 2) {
    const lo = d[data.off + i], hi = d[data.off + i + 1];
    if (hi < 0x08 || hi > 0xf7) hiNearZero++;
    if (lo < 0x08 || lo > 0xf7) loNearZero++;
  }
  let bits = fallbackBits || 8;
  if (n >= 64) bits = hiNearZero > 0.7 * (n / 2) && loNearZero < 0.5 * (n / 2) ? 16 : 8;
  return { tag: TAG_PCM, channels: 1, sampleRate: fallbackRate || 11025, bits, blockAlign: bits / 8 };
}

function decodePcm(dv, off, size, f) {
  const bps = f.bits / 8;
  const frame = bps * f.channels;
  const len = Math.floor(size / frame);
  const out = Array.from({ length: f.channels }, () => new Float32Array(len));
  let p = off;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < f.channels; c++) {
      let v;
      if (f.tag === TAG_FLOAT) v = f.bits === 32 ? dv.getFloat32(p, true) : dv.getFloat64(p, true);
      else if (f.bits === 8) v = (dv.getUint8(p) - 128) / 128;
      else if (f.bits === 16) v = dv.getInt16(p, true) / 32768;
      else if (f.bits === 24) v = ((dv.getUint8(p + 2) << 24 | dv.getUint8(p + 1) << 16 | dv.getUint8(p) << 8) >> 8) / 8388608;
      else v = dv.getInt32(p, true) / 2147483648;
      out[c][i] = v;
      p += bps;
    }
  }
  return out;
}

function alaw(b) {
  b ^= 0x55;
  const sign = b & 0x80, exp = (b >> 4) & 7, mant = b & 0x0f;
  let s = exp === 0 ? (mant << 4) + 8 : ((mant << 4) + 0x108) << (exp - 1);
  return (sign ? s : -s) / 32768;
}
function mulaw(b) {
  b = ~b & 0xff;
  const sign = b & 0x80, exp = (b >> 4) & 7, mant = b & 0x0f;
  const s = (((mant << 3) + 0x84) << exp) - 0x84;
  return (sign ? -s : s) / 32768;
}

function decodeLaw(d, off, size, f) {
  const len = Math.floor(size / f.channels);
  const out = Array.from({ length: f.channels }, () => new Float32Array(len));
  const fn = f.tag === TAG_ALAW ? alaw : mulaw;
  let p = off;
  for (let i = 0; i < len; i++) for (let c = 0; c < f.channels; c++) out[c][i] = fn(d[p++]);
  return out;
}

const IMA_STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307,
  337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552,
  1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
  7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385,
  24623, 27086, 29794, 32767];
const IMA_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

function decodeIma(dv, off, size, f) {
  const ch = f.channels, block = f.blockAlign;
  const perBlock = ((block - 4 * ch) * 8) / (4 * ch) + 1;
  const blocks = Math.ceil(size / block);
  const out = Array.from({ length: ch }, () => new Float32Array(blocks * perBlock));
  let n = 0;
  for (let b = 0; b < blocks; b++) {
    const bo = off + b * block;
    const bend = Math.min(off + size, bo + block);
    if (bend - bo < 4 * ch) break;
    const pred = [], idx = [];
    for (let c = 0; c < ch; c++) {
      pred[c] = dv.getInt16(bo + 4 * c, true);
      idx[c] = Math.min(88, Math.max(0, dv.getUint8(bo + 4 * c + 2)));
      out[c][n] = pred[c] / 32768;
    }
    let written = 1;
    // data: per channel interleaved 4-byte words (8 nibbles each)
    let p = bo + 4 * ch;
    while (p + 4 * ch <= bend) {
      for (let c = 0; c < ch; c++) {
        for (let k = 0; k < 8; k++) {
          const byte = dv.getUint8(p + c * 4 + (k >> 1));
          const nib = k & 1 ? byte >> 4 : byte & 0x0f;
          const step = IMA_STEP[idx[c]];
          let diff = step >> 3;
          if (nib & 1) diff += step >> 2;
          if (nib & 2) diff += step >> 1;
          if (nib & 4) diff += step;
          pred[c] += nib & 8 ? -diff : diff;
          if (pred[c] > 32767) pred[c] = 32767; else if (pred[c] < -32768) pred[c] = -32768;
          idx[c] = Math.min(88, Math.max(0, idx[c] + IMA_INDEX[nib]));
          out[c][n + written + k] = pred[c] / 32768;
        }
      }
      written += 8;
      p += 4 * ch;
    }
    n += written;
  }
  return out.map((a) => a.subarray(0, n));
}

const MS_ADAPT = [230, 230, 230, 230, 307, 409, 512, 614, 768, 614, 512, 409, 307, 230, 230, 230];
const MS_COEF = [[256, 0], [512, -256], [0, 0], [192, 64], [240, 0], [460, -208], [392, -232]];

function decodeMsAdpcm(dv, off, size, f) {
  const ch = f.channels, block = f.blockAlign;
  let coefs = MS_COEF;
  if (f.extra && f.extra.size >= 4) {
    const num = dv.getUint16(f.extra.off + 2, true);
    if (num > 0 && 4 + num * 4 <= f.extra.size) {
      coefs = [];
      for (let i = 0; i < num; i++) {
        coefs.push([dv.getInt16(f.extra.off + 4 + i * 4, true), dv.getInt16(f.extra.off + 6 + i * 4, true)]);
      }
    }
  }
  const perBlock = ((block - 7 * ch) * 8) / (4 * ch) + 2;
  const blocks = Math.ceil(size / block);
  const out = Array.from({ length: ch }, () => new Float32Array(blocks * perBlock));
  let n = 0;
  for (let b = 0; b < blocks; b++) {
    const bo = off + b * block;
    const bend = Math.min(off + size, bo + block);
    if (bend - bo < 7 * ch) break;
    let p = bo;
    const pred = [], delta = [], s1 = [], s2 = [];
    for (let c = 0; c < ch; c++) pred[c] = Math.min(coefs.length - 1, dv.getUint8(p++));
    for (let c = 0; c < ch; c++) { delta[c] = dv.getInt16(p, true); p += 2; }
    for (let c = 0; c < ch; c++) { s1[c] = dv.getInt16(p, true); p += 2; }
    for (let c = 0; c < ch; c++) { s2[c] = dv.getInt16(p, true); p += 2; }
    for (let c = 0; c < ch; c++) { out[c][n] = s2[c] / 32768; out[c][n + 1] = s1[c] / 32768; }
    let i = n + 2;
    let c = 0;
    const nibble = (nib) => {
      const signed = nib & 8 ? nib - 16 : nib;
      const [c1, c2] = coefs[pred[c]];
      let s = ((s1[c] * c1 + s2[c] * c2) >> 8) + signed * delta[c];
      if (s > 32767) s = 32767; else if (s < -32768) s = -32768;
      s2[c] = s1[c]; s1[c] = s;
      delta[c] = (MS_ADAPT[nib] * delta[c]) >> 8;
      if (delta[c] < 16) delta[c] = 16;
      out[c][i] = s / 32768;
      if (++c >= ch) { c = 0; i++; }
    };
    while (p < bend) {
      const byte = dv.getUint8(p++);
      nibble(byte >> 4);
      nibble(byte & 0x0f);
    }
    n = i;
  }
  return out.map((a) => a.subarray(0, n));
}

export function decodeWav(d, { fallbackRate = 11025, fallbackBits = 8 } = {}) {
  if (!isWav(d)) throw tError('', 'fmt.notWav');
  const { dv, fmt, data } = readChunks(d);
  if (!data) throw tError('', 'fmt.wavNoData');
  let f = fmt ? parseFmt(dv, fmt) : null;
  let guessed = false;
  if (!f || !plausible(f)) {
    // A sane header with a codec we do not decode (MP3-in-WAV, GSM, ...):
    // let the caller hand the file to the browser's decoder instead.
    const sane = f && f.channels >= 1 && f.channels <= 8 && f.sampleRate >= 1000
      && f.sampleRate <= 192000 && f.byteRate > 0 && f.blockAlign > 0;
    if (sane && ![TAG_PCM, TAG_FLOAT, TAG_ALAW, TAG_MULAW, TAG_IMAADPCM, TAG_MSADPCM].includes(f.tag)) {
      const e = tError('', 'fmt.wavFormat', { tag: f.tag });
      e.unsupported = true;
      throw e;
    }
    f = guessFormat(d, data, fallbackRate, fallbackBits);
    guessed = true;
  }
  let channels;
  switch (f.tag) {
    case TAG_PCM: case TAG_FLOAT: channels = decodePcm(dv, data.off, data.size, f); break;
    case TAG_ALAW: case TAG_MULAW: channels = decodeLaw(d, data.off, data.size, f); break;
    case TAG_IMAADPCM: channels = decodeIma(dv, data.off, data.size, f); break;
    case TAG_MSADPCM: channels = decodeMsAdpcm(dv, data.off, data.size, f); break;
    default: throw tError('', 'fmt.wavFormat', { tag: f.tag });
  }
  // WebAudio wants at least one frame; keep silent 1-frame buffers for empties.
  if (!channels[0].length) channels = channels.map(() => new Float32Array(1));
  return { sampleRate: f.sampleRate, channels, length: channels[0].length, format: f, guessed };
}
