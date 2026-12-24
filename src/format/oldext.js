// Extension EDITDATA of the 16-bit Click & Create / MMF 1.x builds,
// rewritten into the Fusion 2 layout the runtime extensions parse
// (src/runtime/extensions.js), so the runtime needs no old-format branch.

// Data of the TGF / Click & Create builds carries 6 extra leading bytes
// (MMF 1.x does not).
const lead = (data, flavor) => (flavor === 'tgf' ? data.subarray(6) : data);

function cstr(src, at, max) {
  let s = '';
  for (let k = at; k < Math.min(src.length, at + max); k++) {
    if (!src[k]) break;
    s += String.fromCharCode(src[k]);
  }
  return s;
}

class Out {
  constructor() { this.bytes = []; }
  i16(v) { this.bytes.push(v & 255, (v >> 8) & 255); }
  i32(v) { this.i16(v & 0xffff); this.i16((v >>> 16) & 0xffff); }
  raw(src) { for (const b of src) this.bytes.push(b); }
  zero(n) { for (let k = 0; k < n; k++) this.bytes.push(0); }
  str(s) { for (const ch of s) this.bytes.push(ch.charCodeAt(0) & 255); this.bytes.push(0); }
  done() { return new Uint8Array(this.bytes); }
}

// KcButton (CnC / MMF 1.x) and GFBUTTON (TGF): i16 width, i16 height,
// i16 type (0 push, 1 check box, 2 radio, 3 bitmap - the Fusion numbers),
// i16 count, u16 flags, then 41-byte strings. GFBUTTON (1008 bytes) keeps
// 20 string slots followed by LOGFONT16, font colour, background colour,
// 16 custom colours, 40 bytes and the three button image handles.
function kcbutton(data, flavor) {
  const src = lead(data, flavor);
  if (src.length < 10) return data;
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const width = dv.getInt16(0, true);
  const height = dv.getInt16(2, true);
  const oldType = dv.getInt16(4, true);
  const count = Math.max(1, Math.min(16, dv.getInt16(6, true)));
  const type = oldType >= 0 && oldType <= 4 ? oldType : 0;
  const strings = type === 2 ? Array.from({ length: count }, (_, i) => cstr(src, 10 + 41 * i, 41)) : [cstr(src, 10, 41), ''];
  const full = src.length >= 998;
  const o = new Out();
  // Newer builds (MMF 1.5): LOGFONT16 directly behind the head, font and
  // background colour, 16 custom colours, 40 bytes, the three image handles,
  // 10 bytes, then zero-terminated strings
  if (flavor === 'mmf1' && !full && src.length > 188 && !dv.getInt16(12, true) && !dv.getInt16(14, true) && !dv.getInt16(16, true)
    && dv.getInt16(18, true) % 100 === 0 && src[28] > 32) {
    o.i16(width); o.i16(height); o.i16(type); o.i16(count); o.i32(dv.getUint16(8, true) & 0x1f);
    for (let k = 0; k < 5; k++) o.i32(dv.getInt16(10 + 2 * k, true));
    o.raw(src.subarray(20, 68));
    for (let k = 0; k < 3; k++) o.i16(dv.getInt16(172 + 2 * k, true));
    o.zero(6);
    o.i16(0); // align
    let at = 188;
    for (let n = type === 2 ? count : 2; n > 0; n--) {
      const line = cstr(src, at, src.length);
      o.str(line);
      at += line.length + 1;
    }
    return o.done();
  }
  o.i16(width); o.i16(height); o.i16(type); o.i16(count); o.i32(dv.getUint16(8, true) & 0x1f);
  // LOGFONT (32-bit fields, ANSI face)
  if (full) {
    const f = 830;
    for (let k = 0; k < 5; k++) o.i32(dv.getInt16(f + 2 * k, true));
    o.raw(src.subarray(f + 10, f + 18));
    o.raw(src.subarray(f + 18, f + 50));
    o.raw(src.subarray(880, 884)); // font colour
    o.raw(src.subarray(884, 888)); // background colour
    for (let k = 0; k < 3; k++) o.i16(dv.getInt16(992 + 2 * k, true));
    o.zero(6);
  } else {
    o.i32(-11); o.zero(16); o.zero(8);
    const face = 'MS Sans Serif';
    for (let k = 0; k < 32; k++) o.bytes.push(k < face.length ? face.charCodeAt(k) : 0);
    o.raw([0, 0, 0, 0]);           // font colour
    o.raw([192, 192, 192, 0]);     // background colour
    o.i16(-1); o.i16(-1); o.i16(-1); o.zero(6);
  }
  o.i16(0); // align
  for (const s of strings) o.str(s);
  return o.done();
}

// KCINI / GFINI: u16 flags, file name (260 bytes) -> C string file name
function kcini(data, flavor) {
  const src = lead(data, flavor);
  const o = new Out();
  o.str(cstr(src, 2, 260));
  return o.done();
}

// KCEDIT: same layout as Fusion 2 after the leading bytes
const kcedit = (data, flavor) => lead(data, flavor);

// CragEdit (quikhtml, MMF 1.x): KCEDIT-Layout mit 2 zusätzlichen Bytes
// hinter dem LOGFONT16 (Farben ab 56 statt 54, Flags 0xAF = mehrzeilig,
// Rollbalken, Rahmen bei 168 statt 166); dahinter ein Dateifilter.
// Erschlossen: ohne die Verschiebung wäre das Feld blau mit roter Schrift
// und einzeilig.
function cragedit(data, flavor) {
  const src = lead(data, flavor);
  if (src.length < 170) return src;
  const out = new Uint8Array(src.length - 2);
  out.set(src.subarray(0, 54));
  out.set(src.subarray(56), 54);
  return out;
}

// KCLIST / KCCOMBO: i16 width, i16 height, LOGFONT16, font colour, then
// list: 40 bytes, 16 custom colours, background colour, i32 flags,
//       u16 line count, 41-byte lines;
// combo: 40 bytes, i32 flags, u16 line count, 41-byte lines.
// Written in the Fusion KCLIST layout (anaconda kclist.py: ... flags,
// u16 count, i32 index base, 12 bytes, C-string lines), combos too.
function listLike(data, flavor, combo) {
  const src = lead(data, flavor);
  if (src.length < 104) return data;
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  const o = new Out();
  o.raw(src.subarray(0, 58));        // size, LOGFONT16, font colour
  o.zero(40);
  if (combo) {
    o.zero(64);
    o.raw([255, 255, 255, 0]);
  } else {
    o.raw(src.subarray(98, 166));     // custom colours + background
  }
  const at = combo ? 98 : 166;
  o.i32(dv.getInt32(at, true));
  let count = dv.getUint16(at + 4, true);
  // Newer builds (MMF 1.5): shorter than the line slots would need; 16 bytes
  // (list: number of the first line; combo: colour; 12 zero) behind the count, then zero-terminated lines
  const packed = flavor === 'mmf1' && src.length < 1000 && src.length >= at + 22 && src.length !== at + 6 + 41 * count;
  if (!packed) count = Math.max(0, Math.min(count, Math.floor((src.length - at - 6) / 41)));
  o.i16(count);
  o.i32(packed && !combo ? dv.getInt32(at + 6, true) : 0); // number of the first line
  o.zero(12);
  for (let i = 0, pos = at + 22; i < count; i++) {
    const line = packed ? cstr(src, pos, src.length) : cstr(src, at + 6 + 41 * i, 41);
    pos += line.length + 1;
    o.str(line);
  }
  return o.done();
}

const CONVERTERS = {
  kcbutton,
  gfbutton: kcbutton,
  kcini,
  gfini: kcini,
  kcedit,
  gfedit: kcedit,
  cragedit,
  gfhisc: lead,
  kclist: (d, f) => listLike(d, f, false),
  gflist: (d, f) => listLike(d, f, false),
  kccombo: (d, f) => listLike(d, f, true),
  gfcombo: (d, f) => listLike(d, f, true),
};

export function convertOldExtensionData(extName, data, flavor) {
  const fn = CONVERTERS[String(extName || '').toLowerCase()];
  if (!fn || !data) return data;
  try { return fn(data, flavor); } catch { return data; }
}
