// Music packages of ModFusion and ModFusionEX (.wgm): modules without their
// samples ("WSF1") and the sample packages they share ("WSP1"), each packed
// with LZO1X. The layout was read from the packages of three games.

// LZO1X, after the description of the stream format in the Linux
// documentation (lzo.txt)
export function unpackLzo(src, size) {
  const out = new Uint8Array(size);
  let ip = 0, op = 0, state = 0;
  const literals = (n) => { if (ip + n > src.length || op + n > size) throw new Error('LZO: literals'); out.set(src.subarray(ip, ip + n), op); ip += n; op += n; };
  const copy = (dist, n) => { if (dist > op || op + n > size) throw new Error('LZO: match'); for (; n > 0; n--, op++) out[op] = out[op - dist]; };
  // length going on over zero bytes
  const more = (base) => { let n = base; while (src[ip] === 0) { n += 255; ip++; } return n + src[ip++]; };
  if (src[0] > 17) { const n = src[ip++] - 17; literals(n); state = n < 4 ? n : 4; }
  while (ip < src.length) {
    const t = src[ip++];
    let tail;
    if (t < 16) {
      if (state === 0) { literals(3 + (t || more(15))); state = 4; continue; }
      const h = src[ip++];
      if (state === 4) copy((h << 2) + (t >> 2) + 2049, 3); else copy((h << 2) + (t >> 2) + 1, 2);
      tail = t & 3;
    } else if (t < 64) {
      const near = t >= 32, mask = near ? 31 : 7;
      const n = 2 + (t & mask || more(mask));
      const w = src[ip] | (src[ip + 1] << 8); ip += 2;
      const far = (w >> 2) + (near ? 1 : 16384 + ((t & 8) << 11));
      if (!near && far === 16384) break; // end mark
      copy(far, n);
      tail = w & 3;
    } else {
      const h = src[ip++];
      copy((h << 3) + ((t >> 2) & 7) + 1, (t >> 5) + 1);
      tail = t & 3;
    }
    literals(tail);
    state = tail;
  }
  if (op !== size) throw new Error('LZO: length');
  return out;
}

const view = (d) => new DataView(d.buffer, d.byteOffset, d.byteLength);
const FILE_HEAD = 106, ENTRY_HEAD = 13, MODULE = 1;
const KEPT = 4; // bytes the package leaves in the module of every sample

// "WSP1": the samples, one after the other. The versions of the maker's
// tool (seen: 1.27, 1.29, 2.3) wrote different records around the data.
function readSamples(d) {
  const dv = view(d);
  const version = d[4] * 100 + d[5];
  const [before, after] = version >= 200 ? [33, 0] : version >= 128 ? [35, 28] : [30, 2];
  const list = [];
  let at = 12;
  for (let n = dv.getUint32(8, true); n > 0; n--) {
    at += before;
    const packed = dv.getUint32(at, true);
    const end = at + 4 + packed;
    list.push({ packed: d.subarray(at + 4, end), length: dv.getUint32(end, true) });
    at = end + 4 + after;
  }
  return list;
}

// "WSF1": a module and the list of its samples. The list of version 1 names
// for each one the place of its data in the complete module; version 2 lists
// only those with data, whose places are in the headers of the IT module.
function readModule(d, samples) {
  const dv = view(d);
  const size = dv.getUint32(37, true), packed = dv.getUint32(41, true);
  const cut = unpackLzo(d.subarray(45, 45 + packed), size);
  let at = 45 + packed;
  const count = dv.getUint32(at, true);
  const second = d[4] >= 2;
  at += !second && d[5] >= 19 ? 12 : 8; // seen: 1.15, 1.19, 2.2
  const places = second ? itPlaces(cut) : null;
  const list = [];
  for (let i = 0; i < count; i++, at += second ? 17 : 18) {
    const s = samples[dv.getUint32(at, true)];
    const place = places ? places[i] : dv.getUint32(at + 8, true);
    if (!s || place === undefined) throw new Error('WGM: sample');
    if (s.length) list.push({ s, place });
  }
  list.sort((a, b) => a.place - b.place);
  const whole = new Uint8Array(list.reduce((n, x) => n + x.s.length - KEPT, cut.length));
  let from = 0, to = 0;
  for (const { s, place } of list) {
    whole.set(cut.subarray(from, from + place - to), to);
    from += place - to + KEPT;
    whole.set(unpackLzo(s.packed, s.length), place);
    to = place + s.length;
  }
  whole.set(cut.subarray(from), to);
  return whole;
}
function itPlaces(d) {
  if (String.fromCharCode(...d.subarray(0, 4)) !== 'IMPM') throw new Error('WGM: module type');
  const dv = view(d);
  const table = 192 + dv.getUint16(32, true) + 4 * dv.getUint16(34, true);
  const places = [];
  for (let i = 0; i < dv.getUint16(36, true); i++) {
    const at = dv.getUint32(table + 4 * i, true);
    if (dv.getUint32(at + 48, true)) places.push(dv.getUint32(at + 72, true));
  }
  return places;
}

export const isPackage = (d) => d?.length > FILE_HEAD + 4 && String.fromCharCode(...d.subarray(0, 4)) === 'WGM1';

// the entries of a package; module(n) puts together the n-th entry, counted
// from 0, and gives null for a sample package or a number outside the file
export function openPackage(d) {
  const dv = view(d);
  const entries = [];
  let at = FILE_HEAD + 4;
  for (let n = dv.getUint32(FILE_HEAD, true); n > 0 && at + ENTRY_HEAD <= d.length; n--) {
    const size = dv.getUint32(at + 9, true);
    entries.push({ type: d[at], data: d.subarray(at + ENTRY_HEAD, at + ENTRY_HEAD + size) });
    at += ENTRY_HEAD + size;
  }
  let samples = null;
  return {
    count: entries.length,
    module(n) {
      const e = entries[n];
      if (e?.type !== MODULE) return null;
      samples ??= entries.filter((x) => x.type !== MODULE).flatMap((x) => readSamples(x.data));
      return readModule(e.data, samples);
    },
  };
}
