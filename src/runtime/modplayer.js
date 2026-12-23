// Tracker modules (MOD, XM, S3M, IT) for the music extensions
// (ext-music.js): parser and software mixer, no dependencies.
//
//   const song = parseModule(bytes);            // null: not a module
//   const player = new ModulePlayer(song, rate);
//   player.render(left, right);                 // fills two Float32Arrays
//   player.ended / order / row / loopsPlayed
//
// Notes: 60 = middle C, the note a sample plays with `c5` Hz (IT C-5, XM
// C-4, MOD C-2). Periods are kept in one unit for all formats:
// linear 1/64 semitone (7680 - 64 * (n - 12)), Amiga style 1/4 ProTracker
// period (S3M scale, 1712 = middle C at 8363 Hz). Slides of the trackers are
// 4 units per parameter step in both.

const OFF = 254; // key off (XM/IT)
const CUT = 255; // note cut (S3M/IT)
const FADE = 253; // note fade (IT)

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const latin = (d, at, n) => { let s = ''; for (let i = at; i < at + n && d[i]; i++) s += String.fromCharCode(d[i]); return s; };
const emptyCell = () => ({ note: 0, ins: 0, vol: -1, volfx: 0, volparam: 0, fx: 0, param: 0 });

function pcm8(d, at, n, signed = true) {
  const out = new Float32Array(n);
  for (let i = 0; i < n && at + i < d.length; i++) out[i] = (signed ? (d[at + i] << 24) >> 24 : d[at + i] - 128) / 128;
  return out;
}
function pcm16(d, at, n, signed = true) {
  const out = new Float32Array(n);
  for (let i = 0; i < n && at + 2 * i + 1 < d.length; i++) {
    const v = d[at + 2 * i] | (d[at + 2 * i + 1] << 8);
    out[i] = (signed ? (v << 16) >> 16 : v - 32768) / 32768;
  }
  return out;
}

const newSample = () => ({ data: new Float32Array(0), volume: 64, gvol: 64, pan: -1, c5: 8363, loop: 0, loopStart: 0, loopEnd: 0, sus: 0, susStart: 0, susEnd: 0, vibSpeed: 0, vibDepth: 0, vibSweep: 0, vibType: 0 });

// a sample without instrument (MOD, S3M, IT sample mode)
const plainInstrument = (index) => ({ map: null, sample: index, fadeout: 0, nna: 0, dct: 0, dca: 0, gvol: 128, pan: -1, vol: null, panEnv: null, pitch: null, cutoff: -1, reso: -1 });

// ------------------------------------------------------------------- MOD
function parseMod(d) {
  if (d.length < 1084) return null;
  const tag = latin(d, 1080, 4);
  let channels = 0;
  if (/^(M\.K\.|M!K!|M&K!|N\.T\.|FLT4|4CHN)$/.test(tag)) channels = 4;
  else if (/^(\dCHN)$/.test(tag)) channels = +tag[0];
  else if (/^\d\dC[HN]$/.test(tag)) channels = +tag.slice(0, 2);
  else if (/^(CD81|OKTA|FLT8|OCTA)$/.test(tag)) channels = 8;
  else if (/^TDZ\d$/.test(tag)) channels = +tag[3];
  if (!channels) return null;
  const be = (at) => (d[at] << 8) | d[at + 1];
  const samples = [null];
  for (let i = 0; i < 31; i++) {
    const at = 20 + 30 * i;
    const s = newSample();
    s.length = be(at + 22) * 2;
    const ft = d[at + 24] & 15;
    s.c5 = 8363 * 2 ** ((ft > 7 ? ft - 16 : ft) / 96);
    s.volume = Math.min(64, d[at + 25]);
    const ls = be(at + 26) * 2;
    const ll = be(at + 28) * 2;
    if (ll > 2) { s.loop = 1; s.loopStart = ls; s.loopEnd = ls + ll; }
    samples.push(s);
  }
  const n = d[950];
  const orders = [...d.subarray(952, 952 + Math.min(128, n || 1))];
  const count = Math.max(...d.subarray(952, 1080)) + 1;
  const patterns = [];
  let at = 1084;
  for (let p = 0; p < count; p++) {
    const rows = [];
    for (let r = 0; r < 64; r++) {
      const row = [];
      for (let c = 0; c < channels; c++, at += 4) {
        const cell = emptyCell();
        const period = ((d[at] & 15) << 8) | d[at + 1];
        if (period) cell.note = Math.round(60 + 12 * Math.log2(428 / period));
        cell.ins = (d[at] & 0xf0) | (d[at + 2] >> 4);
        cell.fx = d[at + 2] & 15;
        cell.param = d[at + 3];
        row.push(cell);
      }
      rows.push(row);
    }
    patterns.push(rows);
  }
  for (const s of samples) {
    if (!s) continue;
    s.data = pcm8(d, at, Math.max(0, Math.min(s.length, d.length - at)));
    at += s.length;
  }
  return {
    type: 'mod', title: latin(d, 0, 20), channels, orders, restart: d[951] < orders.length && d[951] !== 127 ? d[951] : 0, patterns, samples,
    instruments: samples.map((s, i) => plainInstrument(i)), speed: 6, tempo: 125, gvol: 64, linear: false, clock: 14187580,
    pan: Array.from({ length: channels }, (_, i) => ((i & 3) === 0 || (i & 3) === 3 ? 64 : 192)), chvol: null, mix: 1,
  };
}

// -------------------------------------------------------------------- XM
function parseXm(d) {
  if (latin(d, 0, 15) !== 'Extended Module') return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const head = 60 + dv.getUint32(60, true);
  const len = dv.getUint16(64, true);
  const channels = dv.getUint16(68, true);
  const npat = dv.getUint16(70, true);
  const nins = dv.getUint16(72, true);
  const song = {
    type: 'xm', title: latin(d, 17, 20), channels, restart: dv.getUint16(66, true), linear: (dv.getUint16(74, true) & 1) !== 0,
    speed: dv.getUint16(76, true) || 6, tempo: dv.getUint16(78, true) || 125, orders: [...d.subarray(80, 80 + len)], patterns: [],
    samples: [null], instruments: [null], gvol: 64, clock: 14317056, pan: new Array(channels).fill(128), chvol: null, mix: 1,
  };
  let at = head;
  for (let p = 0; p < npat; p++) {
    const hl = dv.getUint32(at, true);
    const nr = dv.getUint16(at + 5, true);
    const size = dv.getUint16(at + 7, true);
    let q = at + hl;
    at = q + size;
    const rows = [];
    for (let r = 0; r < nr; r++) {
      const row = [];
      for (let c = 0; c < channels; c++) {
        const cell = emptyCell();
        if (size) {
          let flags = 31;
          if (d[q] & 128) flags = d[q++];
          if (flags & 1) cell.note = d[q++];
          if (flags & 2) cell.ins = d[q++];
          if (flags & 4) {
            const v = d[q++];
            if (v >= 0x10 && v <= 0x50) cell.vol = v - 16;
            else if (v >= 0x60) { cell.volfx = v >> 4; cell.volparam = v & 15; }
          }
          if (flags & 8) cell.fx = d[q++];
          if (flags & 16) cell.param = d[q++];
          if (cell.note) cell.note = cell.note === 97 ? OFF : cell.note + 11;
        }
        row.push(cell);
      }
      rows.push(row);
    }
    song.patterns.push(rows);
  }
  for (let i = 0; i < nins && at + 29 <= d.length; i++) {
    const size = dv.getUint32(at, true);
    const ns = dv.getUint16(at + 27, true);
    const ins = plainInstrument(0);
    song.instruments.push(ins);
    if (!ns) { at += size || 29; continue; }
    const sh = dv.getUint32(at + 29, true) || 40;
    const base = song.samples.length;
    ins.map = Array.from({ length: 128 }, (_, n) => [n, n >= 12 && n < 108 ? base + d[at + 33 + n - 12] : 0]);
    const env = (pts, num, sus, ls, le, type) => {
      if (!(type & 1) || !num) return null;
      const points = [];
      for (let k = 0; k < Math.min(12, num); k++) points.push([dv.getUint16(pts + 4 * k, true), dv.getUint16(pts + 4 * k + 2, true)]);
      return { points, sus: type & 2 ? [sus, sus] : null, loop: type & 4 && le >= ls ? [ls, le] : null };
    };
    ins.vol = env(at + 129, d[at + 225], d[at + 227], d[at + 228], d[at + 229], d[at + 233]);
    ins.panEnv = env(at + 177, d[at + 226], d[at + 230], d[at + 231], d[at + 232], d[at + 234]);
    const vib = [d[at + 235], d[at + 236], d[at + 237], d[at + 238]];
    ins.fadeout = dv.getUint16(at + 239, true) * 2; // of 65536 per tick
    at += size;
    const list = [];
    for (let k = 0; k < ns && at + 40 <= d.length; k++, at += sh) {
      const s = newSample();
      const type = d[at + 14];
      const bytes = type & 16 ? 2 : 1;
      s.bytes = dv.getUint32(at, true);
      s.length = s.bytes / bytes;
      s.loop = type & 3 ? (type & 3) === 1 ? 1 : 2 : 0;
      s.loopStart = dv.getUint32(at + 4, true) / bytes;
      s.loopEnd = s.loopStart + dv.getUint32(at + 8, true) / bytes;
      if (s.loopEnd <= s.loopStart) s.loop = 0;
      s.volume = Math.min(64, d[at + 12]);
      s.c5 = 8363 * 2 ** ((dv.getInt8(at + 16) + dv.getInt8(at + 13) / 128) / 12);
      s.pan = d[at + 15];
      s.wide = bytes === 2;
      [s.vibType, s.vibSweep, s.vibDepth, s.vibSpeed] = vib;
      list.push(s);
    }
    for (const s of list) {
      const n = Math.floor(Math.min(s.bytes, d.length - at) / (s.wide ? 2 : 1));
      const out = new Float32Array(Math.max(0, n));
      let acc = 0;
      for (let k = 0; k < n; k++) {
        if (s.wide) { acc = ((acc + dv.getInt16(at + 2 * k, true)) << 16) >> 16; out[k] = acc / 32768; } else { acc = ((acc + dv.getInt8(at + k)) << 24) >> 24; out[k] = acc / 128; }
      }
      s.data = out;
      at += s.bytes;
      song.samples.push(s);
    }
  }
  return song;
}

// ------------------------------------------------------------------- S3M
function parseS3m(d) {
  if (d.length < 96 || latin(d, 44, 4) !== 'SCRM') return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const [no, ni, np] = [dv.getUint16(32, true), dv.getUint16(34, true), dv.getUint16(36, true)];
  const cwtv = dv.getUint16(40, true);
  const signed = dv.getUint16(42, true) === 1;
  const used = [];
  for (let c = 0; c < 32; c++) if (d[64 + c] < 16) used.push(c);
  const channels = used.length ? Math.max(...used) + 1 : 1;
  const stereo = (d[51] & 128) !== 0;
  const pan = Array.from({ length: channels }, (_, c) => (!stereo || d[64 + c] >= 16 ? 128 : (d[64 + c] & 8 ? 12 : 3) * 17));
  const ptr = 96 + no;
  if (d[53] === 252) {
    for (let c = 0; c < channels; c++) { const v = d[ptr + 2 * (ni + np) + c]; if (v & 32) pan[c] = (v & 15) * 17; }
  }
  const samples = [null];
  for (let i = 0; i < ni; i++) {
    const at = dv.getUint16(ptr + 2 * i, true) * 16;
    const s = newSample();
    samples.push(s);
    if (!at || at + 80 > d.length || d[at] !== 1) continue;
    const pos = ((d[at + 13] << 16) | dv.getUint16(at + 14, true)) * 16;
    const n = dv.getUint32(at + 16, true);
    const flags = d[at + 31];
    s.data = (flags & 4 ? pcm16 : pcm8)(d, pos, Math.max(0, Math.min(n, d.length - pos)), signed);
    s.loopStart = dv.getUint32(at + 20, true);
    s.loopEnd = Math.min(n, dv.getUint32(at + 24, true));
    s.loop = flags & 1 && s.loopEnd > s.loopStart ? 1 : 0;
    s.volume = Math.min(64, d[at + 28]);
    s.c5 = dv.getUint32(at + 32, true) || 8363;
  }
  const patterns = [];
  for (let p = 0; p < np; p++) {
    let at = dv.getUint16(ptr + 2 * (ni + p), true) * 16;
    const rows = Array.from({ length: 64 }, () => Array.from({ length: channels }, emptyCell));
    patterns.push(rows);
    if (!at) continue;
    at += 2;
    for (let r = 0; r < 64 && at < d.length;) {
      const b = d[at++];
      if (!b) { r++; continue; }
      const cell = (b & 31) < channels ? rows[r][b & 31] : emptyCell();
      if (b & 32) {
        const n = d[at++];
        cell.ins = d[at++];
        if (n === 254) cell.note = CUT;
        else if (n < 254) cell.note = (n >> 4) * 12 + (n & 15) + 12;
      }
      if (b & 64) { const v = d[at++]; if (v <= 64) cell.vol = v; }
      if (b & 128) { cell.fx = d[at++]; cell.param = d[at++]; }
    }
  }
  return {
    type: 's3m', title: latin(d, 0, 28), channels, orders: [...d.subarray(96, 96 + no)], restart: 0, patterns, samples,
    instruments: samples.map((s, i) => plainInstrument(i)), speed: d[49] || 6, tempo: d[50] > 32 ? d[50] : 125, gvol: Math.min(64, d[48]) || 64,
    linear: false, clock: 14317056, pan, chvol: null, mix: clamp((d[51] & 127) / 48, 0.4, 2), fastSlides: cwtv === 0x1300 || (dv.getUint16(38, true) & 64) !== 0,
  };
}

// -------------------------------------------------------------------- IT
// IT 2.14/2.15 compressed samples: blocks of 32 KB unpacked, variable bit
// width with three ways to change it, delta (2.15: double delta) coded
function itUnpack(d, at, length, wide, it215) {
  const out = new Float32Array(length);
  const [maxw, blockLen, topBits] = wide ? [17, 0x4000, 4] : [9, 0x8000, 3];
  const scale = wide ? 32768 : 128;
  let done = 0;
  while (done < length && at + 2 <= d.length) {
    const size = d[at] | (d[at + 1] << 8);
    at += 2;
    const end = Math.min(d.length, at + size);
    let pos = at, bit = 0;
    const read = (n) => {
      let v = 0;
      for (let k = 0; k < n; k++) { if (pos < end && (d[pos] >> bit) & 1) v |= 1 << k; if (++bit === 8) { bit = 0; pos++; } }
      return v;
    };
    const n = Math.min(blockLen, length - done);
    let width = maxw, d1 = 0, d2 = 0;
    for (let k = 0; k < n && pos < end;) {
      let v = read(width);
      if (width < 7) {
        if (v === 1 << (width - 1)) { v = read(topBits) + 1; width = v < width ? v : v + 1; continue; }
      } else if (width < maxw) {
        const border = ((wide ? 0xffff : 0xff) >> (maxw - width)) - (wide ? 8 : 4);
        if (v > border && v <= border + (wide ? 16 : 8)) { v -= border; width = v < width ? v : v + 1; continue; }
      } else if (v & (1 << (maxw - 1))) { width = (v + 1) & 0xff; if (width > maxw || !width) break; continue; }
      const sh = 32 - Math.min(width, maxw - 1);
      v = (v << sh) >> sh;
      const wrap = wide ? 16 : 24;
      d1 = ((d1 + v) << wrap) >> wrap;
      d2 = ((d2 + d1) << wrap) >> wrap;
      out[done + k++] = (it215 ? d2 : d1) / scale;
    }
    done += n;
    at = end;
  }
  return out;
}

function parseIt(d) {
  if (d.length < 192 || latin(d, 0, 4) !== 'IMPM') return null;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const [no, ni, ns, np] = [32, 34, 36, 38].map((o) => dv.getUint16(o, true));
  const cmwt = dv.getUint16(42, true);
  const flags = dv.getUint16(44, true);
  const ptr = 192 + no;
  const samples = [null];
  for (let i = 0; i < ns; i++) {
    const at = dv.getUint32(ptr + 4 * (ni + i), true);
    const s = newSample();
    samples.push(s);
    if (!at || at + 80 > d.length) continue;
    const f = d[at + 18];
    s.gvol = Math.min(64, d[at + 17]);
    s.volume = Math.min(64, d[at + 19]);
    const cvt = d[at + 46];
    if (d[at + 47] & 128) s.pan = Math.min(255, (d[at + 47] & 127) * 4);
    const n = dv.getUint32(at + 48, true);
    s.loopStart = dv.getUint32(at + 52, true);
    s.loopEnd = Math.min(n, dv.getUint32(at + 56, true));
    s.loop = f & 16 && s.loopEnd > s.loopStart ? (f & 64 ? 2 : 1) : 0;
    s.c5 = dv.getUint32(at + 60, true) || 8363;
    s.susStart = dv.getUint32(at + 64, true);
    s.susEnd = Math.min(n, dv.getUint32(at + 68, true));
    s.sus = f & 32 && s.susEnd > s.susStart ? (f & 128 ? 2 : 1) : 0;
    s.vibSpeed = d[at + 76]; s.vibDepth = d[at + 77]; s.vibSweep = d[at + 78]; s.vibType = d[at + 79];
    const pos = dv.getUint32(at + 72, true);
    if (!(f & 1) || pos >= d.length) continue;
    const wide = (f & 2) !== 0;
    if (f & 8) s.data = itUnpack(d, pos, Math.min(n, 1 << 25), wide, (cvt & 4) !== 0);
    else s.data = (wide ? pcm16 : pcm8)(d, pos, Math.min(n, Math.floor((d.length - pos) / (wide ? 2 : 1))), (cvt & 1) !== 0);
  }
  const insMode = (flags & 4) !== 0;
  const instruments = [null];
  if (!insMode) for (let i = 1; i <= ns; i++) instruments.push(plainInstrument(i));
  else {
    for (let i = 0; i < ni; i++) {
      const at = dv.getUint32(ptr + 4 * i, true);
      const ins = plainInstrument(0);
      instruments.push(ins);
      if (!at || at + 554 > d.length) continue;
      ins.map = Array.from({ length: 120 }, (_, n) => [d[at + 64 + 2 * n], d[at + 65 + 2 * n]]);
      if (cmwt < 0x200) { // old instruments: ticks/values as pairs
        ins.fadeout = dv.getUint16(at + 24, true) * 128;
        ins.nna = d[at + 26] & 3;
        if (d[at + 17] & 1) {
          const points = [];
          for (let k = 0; k < 25 && d[at + 504 + 2 * k] !== 255; k++) points.push([d[at + 504 + 2 * k], d[at + 505 + 2 * k]]);
          if (points.length) ins.vol = { points, sus: d[at + 17] & 4 ? [d[at + 20], d[at + 21]] : null, loop: d[at + 17] & 2 ? [d[at + 18], d[at + 19]] : null };
        }
        continue;
      }
      ins.nna = d[at + 17]; ins.dct = d[at + 18]; ins.dca = d[at + 19];
      ins.fadeout = dv.getUint16(at + 20, true) * 64;
      ins.gvol = d[at + 24];
      if (!(d[at + 25] & 128)) ins.pan = Math.min(255, d[at + 25] * 4);
      if (d[at + 58] & 128) ins.cutoff = d[at + 58] & 127;
      if (d[at + 59] & 128) ins.reso = d[at + 59] & 127;
      const env = (e, off) => {
        if (!(d[e] & 1) || !d[e + 1]) return null;
        const points = [];
        for (let k = 0; k < Math.min(25, d[e + 1]); k++) points.push([dv.getUint16(e + 7 + 3 * k, true), dv.getInt8(e + 6 + 3 * k) + off]);
        return { points, loop: d[e] & 2 ? [d[e + 2], d[e + 3]] : null, sus: d[e] & 4 ? [d[e + 4], d[e + 5]] : null, filter: (d[e] & 128) !== 0 };
      };
      ins.vol = env(at + 304, 0);
      ins.panEnv = env(at + 386, 32);
      ins.pitch = env(at + 468, 32);
    }
  }
  const patterns = [];
  let channels = 1;
  for (let p = 0; p < np; p++) {
    let at = dv.getUint32(ptr + 4 * (ni + ns + p), true);
    if (!at) { patterns.push(Array.from({ length: 64 }, () => [])); continue; }
    const nr = dv.getUint16(at + 2, true);
    at += 8;
    const rows = Array.from({ length: nr }, () => []);
    const mask = new Uint8Array(64);
    const last = Array.from({ length: 64 }, () => [0, 0, 0, 0, 0]);
    for (let r = 0; r < nr && at < d.length;) {
      const b = d[at++];
      if (!b) { r++; continue; }
      const c = (b - 1) & 63;
      if (b & 128) mask[c] = d[at++];
      const m = mask[c], l = last[c];
      const cell = rows[r][c] = emptyCell();
      channels = Math.max(channels, c + 1);
      if (m & 1) l[0] = d[at++];
      if (m & 2) l[1] = d[at++];
      if (m & 4) l[2] = d[at++];
      if (m & 8) { l[3] = d[at++]; l[4] = d[at++]; }
      if (m & 17) { const n = l[0]; cell.note = n < 120 ? n || 0.001 : n === 255 ? OFF : n === 254 ? CUT : FADE; }
      if (m & 34) cell.ins = l[1];
      if (m & 68) {
        const v = l[2];
        if (v <= 64) cell.vol = v;
        else if (v <= 74) { cell.volfx = 20; cell.volparam = v - 65; } // fine volume up
        else if (v <= 84) { cell.volfx = 21; cell.volparam = v - 75; } // fine volume down
        else if (v <= 94) { cell.volfx = 22; cell.volparam = v - 85; } // volume slide up
        else if (v <= 104) { cell.volfx = 23; cell.volparam = v - 95; } // volume slide down
        else if (v <= 114) { cell.volfx = 24; cell.volparam = v - 105; } // pitch down
        else if (v <= 124) { cell.volfx = 25; cell.volparam = v - 115; } // pitch up
        else if (v >= 128 && v <= 192) { cell.volfx = 26; cell.volparam = v - 128; } // panning
        else if (v >= 193 && v <= 202) { cell.volfx = 27; cell.volparam = v - 193; } // tone portamento
        else if (v >= 203 && v <= 212) { cell.volfx = 28; cell.volparam = v - 203; } // vibrato
      }
      if (m & 136) { cell.fx = l[3]; cell.param = l[4]; }
    }
    for (const row of rows) for (let c = 0; c < channels; c++) row[c] ??= emptyCell();
    patterns.push(rows);
  }
  for (const rows of patterns) for (const row of rows) for (let c = 0; c < channels; c++) row[c] ??= emptyCell();
  return {
    type: 'it', title: latin(d, 4, 26), channels, orders: [...d.subarray(192, 192 + no)], restart: 0, patterns, samples, instruments, insMode,
    speed: d[50] || 6, tempo: d[51] || 125, gvol: Math.min(128, d[48]) / 2, linear: (flags & 8) !== 0, clock: 14317056, oldFx: (flags & 16) !== 0,
    linkG: (flags & 32) !== 0, mix: clamp(d[49] / 128, 0.1, 1),
    pan: Array.from({ length: channels }, (_, c) => (!(flags & 1) || (d[64 + c] & 127) > 64 ? 128 : Math.min(255, (d[64 + c] & 127) * 4))),
    chvol: Array.from({ length: channels }, (_, c) => Math.min(64, d[128 + c])), muted: Array.from({ length: channels }, (_, c) => (d[64 + c] & 128) !== 0),
  };
}

export function parseModule(bytes) {
  try { return parseXm(bytes) || parseIt(bytes) || parseS3m(bytes) || parseMod(bytes); } catch { return null; }
}

// ---------------------------------------------------------------- player

class Voice {
  constructor() {
    this.sample = null; this.ins = null; this.pos = 0; this.dir = 1; this.active = false; this.keyOff = false; this.fading = false;
    this.fade = 65536; this.volPos = 0; this.panPos = 0; this.pitchPos = 0; this.vol = 64; this.period = 0; this.pan = 128; this.chvol = 64;
    this.gl = 0; this.gr = 0; this.tl = 0; this.tr = 0; this.step = 0; this.avPos = 0; this.avAmp = 0; this.cutoff = 127; this.reso = 0;
    this.y1 = 0; this.y2 = 0; this.a0 = 1; this.b0 = 0; this.b1 = 0; this.filter = false; this.note = 0; this.insNo = 0; this.chan = -1;
  }
}

const wave = (type, pos, rnd) => { // pos 0..255 -> -1..1
  const p = pos & 255;
  switch (type & 3) {
    case 1: return 1 - p / 128; // ramp down
    case 2: return p < 128 ? 1 : -1;
    case 3: return rnd() * 2 - 1;
    default: return Math.sin((p / 128) * Math.PI);
  }
};

function envelope(env, pos) {
  const pts = env.points;
  if (pos >= pts[pts.length - 1][0]) return pts[pts.length - 1][1];
  for (let i = 1; i < pts.length; i++) {
    if (pos < pts[i][0]) {
      const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
      return x1 > x0 ? y0 + ((y1 - y0) * (pos - x0)) / (x1 - x0) : y1;
    }
  }
  return pts[pts.length - 1][1];
}
function envAdvance(env, pos, keyOff, xm) {
  const at = (i) => env.points[Math.min(i, env.points.length - 1)][0];
  if (env.sus && !keyOff) {
    if (xm) { if (pos === at(env.sus[0])) return pos; } else return pos >= at(env.sus[1]) ? at(env.sus[0]) : pos + 1;
  }
  if (env.loop && pos >= at(env.loop[1])) return at(env.loop[0]);
  return pos + 1;
}

export class ModulePlayer {
  constructor(song, rate = 44100, random = Math.random) {
    this.song = song;
    this.rate = rate;
    this.random = random;
    this.isXmLike = song.type === 'xm' || song.type === 'mod';
    this.restart(0);
  }

  restart(order = 0) {
    const s = this.song;
    this.speed = s.speed; this.tempo = s.tempo; this.gvol = s.gvol;
    this.order = order; this.row = 0; this.tick = 0; this.left = 0;
    this.jump = null; this.rowDelay = 0; this.ended = false; this.loopsPlayed = 0;
    this.visited = new Set();
    this.voices = []; // background voices (IT new note actions)
    this.ch = Array.from({ length: s.channels }, (_, i) => ({
      voice: new Voice(), note: 0, ins: 0, insNo: 0, vol: 64, chvol: s.chvol?.[i] ?? 64, pan: s.pan[i], period: 0, target: 0, porta: 0,
      vibPos: 0, vibSpeed: 0, vibDepth: 0, vibWave: 0, tremPos: 0, tremSpeed: 0, tremDepth: 0, tremWave: 0, panbPos: 0, panbSpeed: 0, panbDepth: 0, panbWave: 0,
      mem: {}, loopRow: 0, loopCount: 0, periodAdd: 0, volAdd: 0, panAdd: 0, arp: 0, tremor: 0, mute: false, cell: null, offset: 0, nna: null, gliss: false, retrig: 0,
    }));
    this.skipOrders();
  }

  setPosition(order, row = 0) {
    this.order = clamp(order | 0, 0, this.song.orders.length - 1);
    this.row = Math.max(0, row | 0);
    this.tick = 0; this.jump = null; this.ended = false; this.visited.clear();
    this.skipOrders();
  }

  // skip markers (254) and pattern numbers that do not exist; 255 = end
  skipOrders() {
    const s = this.song;
    for (let guard = 0; guard < 1000; guard++) {
      const o = this.order < s.orders.length ? s.orders[this.order] : 255;
      if (o === 255 && !this.isXmLike) { this.wrap(); continue; }
      if (this.order >= s.orders.length) { this.wrap(); continue; }
      if (s.patterns[o]) return;
      this.order++;
    }
    this.ended = true;
  }

  wrap() { this.order = this.song.restart < this.song.orders.length ? this.song.restart : 0; this.songEnd(); }

  songEnd() { this.loopsPlayed++; this.visited.clear(); }

  // --- pitch
  periodOf(note, c5) {
    return this.song.linear ? 7680 - 64 * (note - 12) - 768 * Math.log2(c5 / 8363) : (1712 * 2 ** ((60 - note) / 12) * 8363) / c5;
  }

  freqOf(period) {
    return this.song.linear ? 8363 * 2 ** ((4608 - period) / 768) : this.song.clock / Math.max(1, period);
  }

  bend(period, units) { // units: + = higher pitch
    return this.song.linear ? period - units : Math.max(1, period - units);
  }

  // --- rows
  startRow() {
    const s = this.song;
    const key = this.order * 4096 + this.row;
    if (this.visited.has(key) && !this.ch.some((c) => c.loopCount)) this.songEnd();
    this.visited.add(key);
    const row = s.patterns[s.orders[this.order]][this.row] || [];
    this.ch.forEach((c, i) => { c.cell = row[i] || emptyCell(); this.startCell(c, i); });
  }

  nextRow() {
    const s = this.song;
    if (this.jump) {
      const j = this.jump;
      this.jump = null;
      if (j.loopRow !== undefined) { this.row = j.loopRow; return; }
      this.order = j.order ?? this.order + 1;
      this.row = j.row ?? 0;
      for (const c of this.ch) { c.loopRow = 0; }
      this.skipOrders();
      if (this.row >= s.patterns[s.orders[this.order]]?.length) this.row = 0;
      return;
    }
    if (++this.row >= s.patterns[s.orders[this.order]].length) {
      this.row = 0; this.order++;
      for (const c of this.ch) c.loopRow = 0;
      this.skipOrders();
    }
  }

  // SDx / EDx: the whole cell starts on a later tick
  noteDelay(cell) {
    if (this.isXmLike) return cell.fx === 14 && cell.param >> 4 === 13 ? cell.param & 15 : 0;
    return cell.fx === 19 && cell.param >> 4 === 13 ? (cell.param & 15) || 1 : 0;
  }

  startCell(c, i) {
    c.periodAdd = 0; c.volAdd = 0; c.panAdd = 0; c.arp = 0;
    if (this.noteDelay(c.cell)) return;
    this.trigger(c, i);
    this.rowEffect(c, i);
  }

  trigger(c, i) {
    const s = this.song, cell = c.cell;
    const toneporta = this.isXmLike ? cell.fx === 3 || cell.fx === 5 || cell.volfx === 15 : cell.fx === 7 || cell.fx === 12 || cell.volfx === 27;
    if (cell.ins) c.insNo = cell.ins;
    const ins = s.instruments[c.insNo] || null;
    const n = cell.note;
    if (n >= FADE) {
      const v = c.voice;
      if (n === CUT) v.active = false;
      else if (n === FADE) v.fading = true;
      else this.keyOff(v);
      return;
    }
    const map = ins && n ? (ins.map ? ins.map[Math.round(n)] : [n, ins.sample]) : null;
    const smp = map ? s.samples[map[1]] : null;
    if (n && smp) {
      const note = map[0];
      const period = this.periodOf(note, smp.c5);
      if (toneporta && c.voice.active) c.target = period;
      else {
        this.newNote(c, i, ins, smp, note, period);
        c.period = period; c.target = period;
        if (!(c.vibWave & 4)) c.vibPos = 0;
        if (!(c.tremWave & 4)) c.tremPos = 0;
      }
      c.note = note;
    } else if (n && ins && !smp) c.voice.active = false;
    if (cell.ins) {
      const sample = smp || c.voice.sample;
      if (sample) c.vol = sample.volume;
      if (ins) {
        if (this.isXmLike && sample && sample.pan >= 0) c.pan = sample.pan;
        const v = c.voice;
        if (this.isXmLike || n) { v.keyOff = false; v.fading = false; v.fade = 65536; }
        if (s.type === 'xm') { v.volPos = 0; v.panPos = 0; }
      }
    }
    if (cell.vol >= 0) c.vol = cell.vol;
  }

  newNote(c, i, ins, smp, note, period) {
    const old = c.voice;
    if (this.song.insMode && old.active && old.ins) {
      // duplicate check, then the new note action of the old note
      const same = (v) => v.active && v.chan === i && ins.dct && v.insNo === c.insNo
        && (ins.dct === 1 ? v.note === note : ins.dct === 2 ? v.sample === smp : true);
      for (const v of [...this.voices, old]) if (same(v)) { if (ins.dca === 0) v.active = false; else if (ins.dca === 1) this.keyOff(v); else v.fading = true; }
      const nna = c.nna ?? old.ins.nna;
      if (old.active && nna) {
        if (nna === 2) this.keyOff(old); else if (nna === 3) old.fading = true;
        this.voices.push(old);
        if (this.voices.length > 64) this.voices.shift();
        c.voice = new Voice();
      }
    }
    c.nna = null;
    const v = c.voice;
    v.sample = smp; v.ins = ins; v.pos = 0; v.dir = 1; v.active = smp.data.length > 0; v.keyOff = false; v.fading = false; v.fade = 65536;
    v.volPos = 0; v.panPos = 0; v.pitchPos = 0; v.period = period; v.avPos = 0; v.avAmp = 0; v.note = note; v.insNo = c.insNo; v.chan = i;
    v.y1 = 0; v.y2 = 0; v.cutoff = ins.cutoff >= 0 ? ins.cutoff : 127; v.reso = ins.reso >= 0 ? ins.reso : 0;
    v.gl = 0; v.gr = 0;
    if (!this.isXmLike) { if (ins.pan >= 0) c.pan = ins.pan; if (smp.pan >= 0) c.pan = smp.pan; }
  }

  keyOff(v) {
    v.keyOff = true;
    if (!v.ins?.vol) { if (this.song.type === 'xm') v.active = false; else v.fading = true; } else if (this.isXmLike || v.ins.vol.loop || !v.ins.vol.sus) v.fading = true;
  }

  // --- effects at the start of a row
  rowEffect(c, i) {
    if (this.isXmLike) this.rowFt(c, i); else this.rowSt(c, i);
  }

  // parameter memory: 0 = the last one used
  mem(c, key, v) { if (v) c.mem[key] = v; return c.mem[key] || 0; }

  setSpeedTempo(v) { if (v >= 32) this.tempo = v; else if (v) this.speed = v; else if (this.song.type === 'xm') this.speed = 1; }

  patternLoop(c, x) {
    if (!x) { c.loopRow = this.row; return; }
    if (c.loopCount === 0) c.loopCount = x; else if (--c.loopCount === 0) { if (this.song.type !== 'mod') c.loopRow = this.row + 1; return; }
    this.jump = { loopRow: c.loopRow };
  }

  sampleOffset(c, at) {
    const v = c.voice;
    if (!v.sample || !(c.cell.note > 0 && c.cell.note < FADE)) return;
    if (at < v.sample.data.length) v.pos = at; else if (this.isXmLike) v.active = false; else if (v.sample.loop) v.pos = v.sample.loopStart;
  }

  rowFt(c, i) {
    const cell = c.cell, p = cell.param, x = p >> 4, y = p & 15;
    switch (cell.volfx) {
      case 8: c.vol = clamp(c.vol - cell.volparam, 0, 64); break;
      case 9: c.vol = clamp(c.vol + cell.volparam, 0, 64); break;
      case 10: if (cell.volparam) c.vibSpeed = cell.volparam * 4; break;
      case 11: if (cell.volparam) c.vibDepth = cell.volparam; break;
      case 12: c.pan = cell.volparam * 17; break;
      case 15: if (cell.volparam) c.porta = cell.volparam * 64; break;
      default:
    }
    switch (cell.fx) {
      case 1: this.mem(c, 'up', p); break;
      case 2: this.mem(c, 'down', p); break;
      case 3: if (p) c.porta = p * 4; break;
      case 4: if (x) c.vibSpeed = x * 4; if (y) c.vibDepth = y; break;
      case 5: case 6: case 10: this.mem(c, 'vs', p); break;
      case 7: if (x) c.tremSpeed = x * 4; if (y) c.tremDepth = y; break;
      case 8: c.pan = p; break;
      case 9: this.sampleOffset(c, this.mem(c, 'off', p) * 256); break;
      case 11: this.jump = { ...this.jump, order: p, row: this.jump?.row }; break;
      case 12: c.vol = Math.min(64, p); break;
      case 13: this.jump = { ...this.jump, loopRow: undefined, row: x * 10 + y }; break;
      case 14:
        switch (x) {
          case 1: c.period = this.bend(c.period, 4 * this.mem(c, 'fu', y)); break;
          case 2: c.period = this.bend(c.period, -4 * this.mem(c, 'fd', y)); break;
          case 4: c.vibWave = y; break;
          case 5: if (c.voice.sample && cell.note > 0 && cell.note < FADE) { c.period = this.periodOf(c.note, 8363 * 2 ** ((this.song.type === 'xm' ? y - 8 : y > 7 ? y - 16 : y) / 96)); c.target = c.period; } break;
          case 6: this.patternLoop(c, y); break;
          case 7: c.tremWave = y; break;
          case 8: c.pan = y * 17; break;
          case 10: c.vol = clamp(c.vol + this.mem(c, 'fvu', y), 0, 64); break;
          case 11: c.vol = clamp(c.vol - this.mem(c, 'fvd', y), 0, 64); break;
          case 14: this.rowDelay = Math.max(this.rowDelay, y); break;
          default:
        }
        break;
      case 15: this.setSpeedTempo(p); break;
      case 16: this.gvol = Math.min(64, p); break;
      case 17: this.mem(c, 'gs', p); break;
      case 21: c.voice.volPos = p; break;
      case 25: this.mem(c, 'ps', p); break;
      case 27: this.mem(c, 'rt', p); break;
      case 29: this.mem(c, 'trm', p); break;
      case 33: if (x === 1) c.period = this.bend(c.period, this.mem(c, 'xu', y)); else if (x === 2) c.period = this.bend(c.period, -this.mem(c, 'xd', y)); break;
      default:
    }
  }

  tickFt(c, i, t) {
    const cell = c.cell, p = cell.param, x = p >> 4, y = p & 15;
    if (t) {
      switch (cell.volfx) {
        case 6: c.vol = clamp(c.vol - cell.volparam, 0, 64); break;
        case 7: c.vol = clamp(c.vol + cell.volparam, 0, 64); break;
        case 11: this.vibrato(c, 8); break;
        case 13: c.pan = clamp(c.pan - cell.volparam, 0, 255); break;
        case 14: c.pan = clamp(c.pan + cell.volparam, 0, 255); break;
        case 15: this.slideTo(c); break;
        default:
      }
    }
    switch (cell.fx) {
      case 0: if (p) c.arp = [0, x, y][t % 3]; break;
      case 1: if (t) c.period = this.bend(c.period, 4 * (c.mem.up || 0)); break;
      case 2: if (t) c.period = this.bend(c.period, -4 * (c.mem.down || 0)); break;
      case 3: if (t) this.slideTo(c); break;
      case 4: if (t) this.vibrato(c, 8); break;
      case 5: if (t) { this.slideTo(c); this.volSlideFt(c); } break;
      case 6: if (t) { this.vibrato(c, 8); this.volSlideFt(c); } break;
      case 7: if (t) this.tremolo(c, 4); break;
      case 10: if (t) this.volSlideFt(c); break;
      case 14:
        if (x === 9 && y && t && t % y === 0) this.retrigger(c);
        if (x === 12 && t === y) c.vol = 0;
        break;
      case 17: if (t) { const m = c.mem.gs || 0; this.gvol = clamp(this.gvol + (m >> 4 || -(m & 15)), 0, 64); } break;
      case 20: if (t === p) this.keyOff(c.voice); break;
      case 25: if (t) { const m = c.mem.ps || 0; c.pan = clamp(c.pan + (m >> 4 || -(m & 15)), 0, 255); } break;
      case 27: this.multiRetrig(c, c.mem.rt || 0, t); break;
      case 29: this.tremorFx(c, c.mem.trm || 0); break;
      default:
    }
  }

  volSlideFt(c) { const m = c.mem.vs || 0; c.vol = clamp(c.vol + (m >> 4 || -(m & 15)), 0, 64); }

  // ScreamTracker / Impulse Tracker: effects A = 1 … Z = 26
  volSlideSt(c, m, first, get, set, max) {
    const x = m >> 4, y = m & 15;
    if (y === 15 && x) { if (first) set(Math.min(max, get() + x)); return; }
    if (x === 15 && y) { if (first) set(Math.max(0, get() - y)); return; }
    if (first && !(this.song.fastSlides)) return;
    if (y) set(Math.max(0, get() - y)); else set(Math.min(max, get() + x));
  }

  pitchSlide(c, m, dir, first) {
    if (m >= 0xf0) { if (first) c.period = this.bend(c.period, dir * 4 * (m & 15)); return; }
    if (m >= 0xe0) { if (first) c.period = this.bend(c.period, dir * (m & 15)); return; }
    if (!first) c.period = this.bend(c.period, dir * 4 * m);
  }

  rowSt(c, i) {
    const cell = c.cell, p = cell.param, x = p >> 4, y = p & 15, it = this.song.type === 'it';
    const G = this.song.linkG || !it ? 'ef' : 'g';
    switch (cell.volfx) {
      case 20: c.vol = clamp(c.vol + this.mem(c, 'vc', cell.volparam), 0, 64); break;
      case 21: c.vol = clamp(c.vol - this.mem(c, 'vc', cell.volparam), 0, 64); break;
      case 22: case 23: this.mem(c, 'vc', cell.volparam); break;
      case 24: case 25: this.mem(c, 'ef', cell.volparam * 4); break;
      case 26: c.pan = Math.min(255, cell.volparam * 4); break;
      case 27: { const v = [0, 1, 4, 8, 16, 32, 64, 96, 128, 255][cell.volparam]; c.porta = 4 * this.mem(c, G, v); break; }
      case 28: if (cell.volparam) c.vibDepth = cell.volparam; break;
      default:
    }
    const vs = (first = true) => this.volSlideSt(c, this.mem(c, 'd', p), first, () => c.vol, (v) => { c.vol = v; }, 64);
    switch (cell.fx) {
      case 1: if (p) this.speed = p; break;
      case 2: this.jump = { ...this.jump, loopRow: undefined, order: p }; break;
      case 3: this.jump = { ...this.jump, loopRow: undefined, row: it ? p : x * 10 + y }; break;
      case 4: vs(); break;
      case 5: this.pitchSlide(c, this.mem(c, 'ef', p), -1, true); break;
      case 6: this.pitchSlide(c, this.mem(c, 'ef', p), 1, true); break;
      case 7: c.porta = 4 * this.mem(c, G, p); break;
      case 8: case 21: if (x) c.vibSpeed = x * 4; if (y) c.vibDepth = cell.fx === 21 ? y / 4 : y; break;
      case 9: this.mem(c, 'i', p); break;
      case 10: this.mem(c, 'j', p); break;
      case 11: case 12: vs(); break;
      case 13: c.chvol = Math.min(64, p); break;
      case 14: this.volSlideSt(c, this.mem(c, 'n', p), true, () => c.chvol, (v) => { c.chvol = v; }, 64); break;
      case 15: this.sampleOffset(c, this.mem(c, 'o', p) * 256 + (c.offset || 0)); break;
      case 16: { const m = this.mem(c, 'p', p); if ((m & 15) === 15 && m >> 4) c.pan = clamp(c.pan - 4 * (m >> 4), 0, 255); else if (m >> 4 === 15 && m & 15) c.pan = clamp(c.pan + 4 * (m & 15), 0, 255); break; }
      case 17: this.mem(c, 'q', p); break;
      case 18: if (x) c.tremSpeed = x * 4; if (y) c.tremDepth = y; break;
      case 19: {
        const m = this.mem(c, 's', p), a = m & 15;
        switch (m >> 4) {
          case 1: c.gliss = a > 0; break;
          case 3: c.vibWave = a; break;
          case 4: c.tremWave = a; break;
          case 5: c.panbWave = a; break;
          case 7:
            if (a < 3) for (const v of this.voices) if (v.chan === i) { if (a === 0) v.active = false; else if (a === 1) this.keyOff(v); else v.fading = true; }
            if (a >= 3 && a <= 6) c.nna = a - 3;
            break;
          case 8: c.pan = a * 17; break;
          case 9: if (a === 1) c.pan = 128; break;
          case 10: c.offset = a << 16; break;
          case 11: this.patternLoop(c, a); break;
          case 14: this.rowDelay = Math.max(this.rowDelay, a); break;
          default:
        }
        break;
      }
      case 20: if (p >= 32) this.tempo = p; else this.mem(c, 't', p); break;
      case 22: this.gvol = Math.min(64, it ? p / 2 : p); break;
      case 23: { const m = this.mem(c, 'w', p); this.volSlideSt(c, m, true, () => this.gvol, (v) => { this.gvol = v; }, 64); break; }
      case 24: c.pan = it ? p : p <= 128 ? Math.min(255, p * 2) : c.pan; break;
      case 25: if (x) c.panbSpeed = x; if (y) c.panbDepth = y; break;
      case 26: if (p < 128) c.voice.cutoff = p; else if (p < 144) c.voice.reso = (p - 128) * 8; break;
      default:
    }
  }

  tickSt(c, i, t) {
    const cell = c.cell, p = cell.param, it = this.song.type === 'it', m = c.mem;
    if (t) {
      switch (cell.volfx) {
        case 22: c.vol = clamp(c.vol + (m.vc || 0), 0, 64); break;
        case 23: c.vol = clamp(c.vol - (m.vc || 0), 0, 64); break;
        case 24: c.period = this.bend(c.period, -4 * (m.ef || 0)); break;
        case 25: c.period = this.bend(c.period, 4 * (m.ef || 0)); break;
        case 27: this.slideTo(c); break;
        default:
      }
    }
    const deep = it && !this.song.oldFx ? 4 : 8;
    if (cell.volfx === 28) this.vibrato(c, deep);
    const vs = () => { if (t) this.volSlideSt(c, m.d || 0, false, () => c.vol, (v) => { c.vol = v; }, 64); };
    switch (cell.fx) {
      case 4: vs(); break;
      case 5: if (t) this.pitchSlide(c, m.ef || 0, -1, false); break;
      case 6: if (t) this.pitchSlide(c, m.ef || 0, 1, false); break;
      case 7: if (t) this.slideTo(c); break;
      case 8: case 21: if (t || it) this.vibrato(c, deep); break;
      case 9: this.tremorFx(c, m.i || 0); break;
      case 10: c.arp = [0, (m.j || 0) >> 4, (m.j || 0) & 15][t % 3]; break;
      case 11: if (t || it) this.vibrato(c, deep); vs(); break;
      case 12: if (t) this.slideTo(c); vs(); break;
      case 14: if (t) this.volSlideSt(c, m.n || 0, false, () => c.chvol, (v) => { c.chvol = v; }, 64); break;
      case 16: if (t) { const a = (m.p || 0) >> 4, b = (m.p || 0) & 15; if (!(a && b)) c.pan = clamp(c.pan + 4 * (b - a), 0, 255); } break;
      case 17: this.multiRetrig(c, m.q || 0, t); break;
      case 18: this.tremolo(c, 2); break;
      case 19: if (m.s >> 4 === 12 && t === ((m.s & 15) || 1)) c.voice.active = false; break;
      case 20: if (t && p < 32) { const v = m.t || 0; this.tempo = clamp(this.tempo + (v >= 16 ? v & 15 : -v), 32, 255); } break;
      case 23: if (t) this.volSlideSt(c, m.w || 0, false, () => this.gvol, (v) => { this.gvol = v; }, 64); break;
      case 25: c.panbPos = (c.panbPos + c.panbSpeed) & 255; c.panAdd = wave(c.panbWave, c.panbPos, this.random) * c.panbDepth * 4; break;
      default:
    }
  }

  slideTo(c) {
    if (!c.target || !c.porta) return;
    if (c.period < c.target) c.period = Math.min(c.target, c.period + c.porta); else c.period = Math.max(c.target, c.period - c.porta);
  }

  vibrato(c, scale) {
    c.periodAdd = -wave(c.vibWave, c.vibPos, this.random) * c.vibDepth * scale;
    c.vibPos = (c.vibPos + c.vibSpeed) & 255;
  }

  tremolo(c, scale) {
    c.volAdd = wave(c.tremWave, c.tremPos, this.random) * c.tremDepth * scale;
    c.tremPos = (c.tremPos + c.tremSpeed) & 255;
  }

  tremorFx(c, m) {
    const on = (m >> 4) + 1, off = (m & 15) + 1;
    c.tremor = (c.tremor + 1) % (on + off);
    if (c.tremor >= on) c.volAdd = -64;
  }

  retrigger(c) { const v = c.voice; if (v.sample) { v.pos = 0; v.dir = 1; v.active = v.sample.data.length > 0; } }

  multiRetrig(c, m, t) {
    const y = m & 15;
    if (!t && c.cell.note) c.retrig = 0;
    if (!y || ++c.retrig <= y || (c.retrig = 1) !== 1) return;
    this.retrigger(c);
    const f = [(v) => v, (v) => v - 1, (v) => v - 2, (v) => v - 4, (v) => v - 8, (v) => v - 16, (v) => (v * 2) / 3, (v) => v / 2,
      (v) => v, (v) => v + 1, (v) => v + 2, (v) => v + 4, (v) => v + 8, (v) => v + 16, (v) => v * 1.5, (v) => v * 2][m >> 4];
    c.vol = clamp(f(c.vol), 0, 64);
  }

  // --- one tick
  doTick() {
    if (this.tick === 0) this.startRow();
    const t = this.tick;
    this.ch.forEach((c, i) => {
      const delay = this.noteDelay(c.cell);
      if (delay) { if (t === delay) this.trigger(c, i); } else {
        c.periodAdd = 0; c.volAdd = 0; c.panAdd = 0; c.arp = 0;
        if (this.isXmLike) this.tickFt(c, i, t); else this.tickSt(c, i, t);
      }
      const v = c.voice;
      v.vol = clamp(c.vol + c.volAdd, 0, 64); v.chvol = c.chvol; v.pan = clamp(c.pan + c.panAdd, 0, 255);
      let p = c.period + c.periodAdd;
      if (c.arp) p = this.song.linear ? p - 64 * c.arp : p * 2 ** (-c.arp / 12);
      v.period = p;
      v.muted = !!this.song.muted?.[i];
      this.updateVoice(v);
    });
    for (const v of this.voices) this.updateVoice(v);
    this.voices = this.voices.filter((v) => v.active);
    if (++this.tick >= this.speed * (1 + this.rowDelay)) { this.tick = 0; this.rowDelay = 0; this.nextRow(); }
  }

  updateVoice(v) {
    if (!v.active) { v.tl = 0; v.tr = 0; return; }
    const ins = v.ins, s = v.sample, xm = this.song.type === 'xm';
    let vol = (v.vol / 64) * (v.chvol / 64) * (this.gvol / 64) * (s.gvol / 64) * ((ins?.gvol ?? 128) / 128);
    let pan = v.pan;
    let period = v.period;
    let cutoff = v.cutoff;
    if (ins?.vol) {
      const e = envelope(ins.vol, v.volPos);
      vol *= e / 64;
      const last = ins.vol.points[ins.vol.points.length - 1];
      if (!xm && v.volPos >= last[0] && !ins.vol.loop && (v.keyOff || !ins.vol.sus)) { if (last[1] === 0) v.active = false; else v.fading = true; }
      v.volPos = envAdvance(ins.vol, v.volPos, v.keyOff, xm);
    }
    if (ins?.panEnv) { const e = envelope(ins.panEnv, v.panPos) - 32; pan = clamp(pan + (e * (128 - Math.abs(pan - 128))) / 32, 0, 255); v.panPos = envAdvance(ins.panEnv, v.panPos, v.keyOff, xm); }
    if (ins?.pitch) {
      const e = envelope(ins.pitch, v.pitchPos) - 32;
      if (ins.pitch.filter) cutoff = clamp((cutoff * (e + 32)) / 64, 0, 127); else period = this.song.linear ? period - 32 * e : period * 2 ** (-e / 24);
      v.pitchPos = envAdvance(ins.pitch, v.pitchPos, v.keyOff, false);
    }
    if (v.fading) { v.fade -= ins?.fadeout || 0; if (v.fade <= 0) { v.fade = 0; v.active = false; } vol *= v.fade / 65536; }
    if (s.vibDepth) { // automatic vibrato of the sample
      if (xm) v.avAmp = s.vibSweep && !v.keyOff ? Math.min(s.vibDepth, v.avAmp + s.vibDepth / s.vibSweep) : s.vibDepth;
      else v.avAmp = Math.min(s.vibDepth, v.avAmp + s.vibSweep / 256);
      period -= wave(xm ? [0, 2, 1, 1][s.vibType & 3] : s.vibType, v.avPos, this.random) * v.avAmp * (xm ? 1 : 1) * (this.song.linear ? 1 : period / 1712);
      v.avPos = (v.avPos + s.vibSpeed) & 255;
    }
    v.step = this.freqOf(period) / this.rate;
    if (v.muted) vol = 0;
    v.tl = vol * Math.sqrt((256 - pan) / 256);
    v.tr = vol * Math.sqrt(pan / 256);
    v.filter = cutoff < 127 || v.reso > 0;
    if (v.filter) {
      const fc = Math.min(this.rate / 2.2, 110 * 2 ** (0.25 + (cutoff * 1) / 24 / 1));
      const r = this.rate / (2 * Math.PI * fc);
      const damp = 10 ** ((-v.reso * 24) / 128 / 20);
      const D = damp * r + damp - 1;
      const E = r * r;
      v.a0 = 1 / (1 + D + E); v.b0 = (D + 2 * E) * v.a0; v.b1 = -E * v.a0;
    }
  }

  // --- mixing
  mixVoice(v, L, R, at, n, ramp) {
    const s = v.sample, data = s.data;
    const useSus = s.sus && !v.keyOff;
    const mode = useSus ? s.sus : s.loop;
    const ls = useSus ? s.susStart : s.loopStart;
    const le = Math.min(data.length, useSus ? s.susEnd : s.loopEnd);
    const end = mode ? le : data.length;
    const len = le - ls;
    const dl = (v.tl - v.gl) / ramp, dr = (v.tr - v.gr) / ramp;
    let { pos, dir, gl, gr } = v;
    for (let k = 0; k < n; k++) {
      if (dir > 0 && pos >= end) {
        if (!mode || len <= 0) { v.active = false; break; }
        if (mode === 2) { const over = (pos - ls) % (2 * len); if (over >= len) { pos = le - (over - len) - 1e-6; dir = -1; } else pos = ls + over; } else pos = ls + ((pos - ls) % len);
      } else if (dir < 0 && pos < ls) { pos = Math.min(le - 1e-6, 2 * ls - pos); dir = 1; }
      const i = pos | 0;
      const a = data[i] || 0;
      const j = i + 1 < end ? i + 1 : mode === 1 ? ls : i;
      let x = a + ((data[j] || 0) - a) * (pos - i);
      if (v.filter) { x = x * v.a0 + v.y1 * v.b0 + v.y2 * v.b1; v.y2 = v.y1; v.y1 = clamp(x, -4, 4); }
      if (k < ramp) { gl += dl; gr += dr; }
      L[at + k] += x * gl; R[at + k] += x * gr;
      pos += v.step * dir;
    }
    v.pos = pos; v.dir = dir; v.gl = v.tl; v.gr = v.tr;
  }

  render(L, R) {
    L.fill(0); R.fill(0);
    let at = 0;
    while (at < L.length && !this.ended) {
      if (this.left <= 0) { this.doTick(); this.left += (this.rate * 2.5) / this.tempo; }
      const n = Math.min(L.length - at, Math.max(1, Math.ceil(this.left)));
      const ramp = Math.min(n, 64);
      for (const c of this.ch) if (c.voice.active) this.mixVoice(c.voice, L, R, at, n, ramp);
      for (const v of this.voices) if (v.active) this.mixVoice(v, L, R, at, n, ramp);
      at += n;
      this.left -= n;
    }
    const g = 0.32 * this.song.mix;
    for (let k = 0; k < L.length; k++) { L[k] = Math.tanh(L[k] * g); R[k] = Math.tanh(R[k] * g); }
  }
}
