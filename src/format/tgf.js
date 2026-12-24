// Reader for the 1996-era Clickteam game file: The Games Factory .gam
// (signature GAPP / protected PAPP) and Click & Create / MMF Express .cca
// (GAME / protected PAME), format version 0x0207. Their stand-alone .exe
// files are only runtimes; the game data always sits beside them in such a
// file. (Klik & Play's version 0x0126 is an earlier, different layout.)
//
// Container (KlikBack core/tgf/format.py): fixed 0x166-byte header (name,
// author, window, player controls, level count), a table of level offsets,
// then a chain of segments `u16 id (0x8000 = last), u32 length, data`:
//   01 icon, 02 preview, 03 global events, 04 extension list, 05 palette,
//   06 global objects, 07 level numbers, 08 level (repeated), 09 menu,
//   0A images, 0B fonts, 0C music, 0D sounds.
// A level is a 0xB8-byte head (0x78 in protected files, which drop the
// transition names) followed by blocks in the same framing: 00 palette,
// 01 preview, 02 object definitions, 03 placements, 04 events, 05 music
// list, 06 path, 07 picani. Protection only deletes editor-side data
// (previews, icons, the events header and editor columns), so both forms
// play the same.
//
// Everything below the container was measured on the test corpus: object
// heads (0x44 bytes), the object-data block (an ObjectCommon close to MMF
// 1.x's, see readCommon), placements (32-byte records), and the banks
// (offset/size tables; images with Clickteam's line-pair transparency).
// Events are converted by oldevents.js.

import { ByteReader } from './bytereader.js';
import { decodeToRGBA, decodeFlags } from './loaders/imagebank.js';
import { convertOldEvents } from './oldevents.js';
import { convertOldExtensionData } from './oldext.js';
import { defaultMenuData } from './menu.js';
import { tError } from '../i18n.js';

export const TGF_VERSION = 0x0207;
const SIGNATURES = { GAME: 'cnc', PAME: 'cnc', GAPP: 'tgf', PAPP: 'tgf' };

function magicOf(u8) {
  return String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
}

// 'tgf' | 'cnc' | 'knp' (version 0x0126) | null
export function tgfFamily(u8) {
  if (!u8 || u8.length < 0x166) return null;
  const fam = SIGNATURES[magicOf(u8)];
  if (!fam) return null;
  const ver = u8[4] | (u8[5] << 8);
  if (ver === TGF_VERSION) return fam;
  if (ver === 0x0126) return 'knp';
  return null;
}

export function isTgfData(u8) {
  const f = tgfFamily(u8);
  return f === 'tgf' || f === 'cnc';
}

// The stand-alone runtimes of TGF/CnC/MMF Express carry this marker (KlikBack
// identify.py); such an .exe needs the .gam/.cca beside it.
const RUNTIME_MARKERS = [
  [0x77, 0x77, 0x78, 0x89, 0x45, 0x56], // 'wwx\x89EV' checksum marker
  ...['Click & Create', 'The Games Factory', 'Multimedia Fusion Express']
    .map((t) => [...t].map((c) => c.charCodeAt(0))),
];
export function isTgfRuntimeExe(u8) {
  if (!u8 || u8[0] !== 0x4d || u8[1] !== 0x5a) return false;
  const end = Math.min(u8.length, 0x100000);
  for (const m of RUNTIME_MARKERS) {
    outer: for (let i = 0; i + m.length <= end; i++) {
      if (u8[i] !== m[0]) continue;
      for (let k = 1; k < m.length; k++) if (u8[i + k] !== m[k]) continue outer;
      return true;
    }
  }
  return false;
}

function cstr(u8, start, max) {
  let s = '';
  for (let i = start; i < start + max && i < u8.length; i++) {
    const c = u8[i];
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
}

// u16 id (0x8000 = last), u32 length, payload
function walkChain(u8, start, end, maxId = 0x7fff) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let o = start;
  while (o + 6 <= end) {
    let id = dv.getUint16(o, true);
    const len = dv.getUint32(o + 2, true);
    const last = (id & 0x8000) !== 0;
    id &= 0x7fff;
    if (id > maxId) return null;
    const dataEnd = Math.min(o + 6 + len, end);
    out.push({ id, data: u8.subarray(o + 6, dataEnd), truncated: o + 6 + len > end });
    o = o + 6 + len;
    if (last) return o === end ? out : (o <= end ? out : out);
  }
  return out.length ? out : null;
}

function levelBlocks(level) {
  for (const start of [0xb8, 0x78]) {
    const dv = new DataView(level.buffer, level.byteOffset, level.byteLength);
    // validate: a complete walk over known block ids ending exactly at the end
    let o = start;
    let ok = false;
    const out = [];
    while (o + 6 <= level.length) {
      let id = dv.getUint16(o, true);
      const len = dv.getUint32(o + 2, true);
      const last = (id & 0x8000) !== 0;
      id &= 0x7fff;
      if (id > 7 || o + 6 + len > level.length) break;
      out.push({ id, data: level.subarray(o + 6, o + 6 + len) });
      o += 6 + len;
      if (last) { ok = o === level.length; break; }
    }
    if (ok) return { start, blocks: out };
  }
  throw tError('tgf: ', 'fmt.tgfLevelBlocks');
}

// ---------------------------------------------------------------- palette

export function readPalette(data) {
  if (!data || data.length < 4 + 256 * 4) return null;
  const pal = [];
  for (let i = 0; i < 256; i++) {
    const o = 4 + i * 4;
    pal.push({ r: data[o], g: data[o + 1], b: data[o + 2], a: 255 });
  }
  return pal;
}

// ------------------------------------------------------------------ banks

// u32 count, then count x (u32 offset, u32 size); offset 0 = empty slot.
// The slot index is the handle.
export function bankEntries(data) {
  if (!data || data.length < 4) return [];
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = dv.getUint32(0, true);
  const out = [];
  for (let i = 0; i < count && 4 + 8 * i + 8 <= data.length; i++) {
    const off = dv.getUint32(4 + 8 * i, true);
    const size = dv.getUint32(8 + 8 * i, true);
    if (!off || off >= data.length) continue;
    out.push({ handle: i, data: data.subarray(off, Math.min(data.length, off + size)) });
  }
  return out;
}

// Colour mode 6 of TGF/CnC: the runtime draws in 15 bits; a channel keeps
// its upper five bits, and on the screen they fill the lower three as well
// (248 -> 255, 192 -> 198). Every pixel of the originals Samhain, Shotgun,
// Naimistath, That Night Before and Wipe 'em! has such values; the red
// 248,8,16 of a Wipe 'em! image appears as 255,8,16, its grey -> white
// gradient in eight even bands. (MMF 1 and Fusion with mode 6 show 15 or 16
// bits, depending on the title - not covered here.)
export const fiveBit = (v) => (v & 0xf8) | ((v & 0xff) >> 5);

// all {r, g, b} of a value (texts, shapes, event parameters)
function coloursToFiveBit(v, depth = 0) {
  if (!v || typeof v !== 'object' || ArrayBuffer.isView(v) || depth > 10) return;
  if (typeof v.r === 'number' && typeof v.g === 'number' && typeof v.b === 'number') {
    v.r = fiveBit(v.r); v.g = fiveBit(v.g); v.b = fiveBit(v.b);
    return;
  }
  for (const x of v instanceof Map ? v.values() : Object.values(v)) coloursToFiveBit(x, depth + 1);
}

const BPP = { 2: 1, 3: 1, 4: 3, 5: 1, 6: 2, 7: 2 };

// KlikBack core/tgf/image.py rle_decode: count&0x80 -> literal run of
// count&0x7f pixels, else count repeats of one pixel; 0 ends.
function rleDecode(data, start, bpp, limit) {
  const out = new Uint8Array(limit);
  let n = 0;
  let pos = start;
  while (pos < data.length && n < limit) {
    const count = data[pos++];
    if (count === 0) break;
    const k = count & 0x7f;
    if (count & 0x80) {
      for (let i = 0; i < k * bpp && n < limit; i++) out[n++] = data[pos + i];
      pos += k * bpp;
    } else {
      for (let j = 0; j < k; j++) for (let i = 0; i < bpp && n < limit; i++) out[n++] = data[pos + i];
      pos += bpp;
    }
  }
  return out.subarray(0, n);
}

// One image record: u16 checksum, u32 refs, u32 dataLength, u16 w, u16 h,
// u8 mode, u8 flags, i16 hotspot x/y, i16 action x/y, payload. Flag 0x40 =
// line-pair transparency (per line: transparent/opaque run pairs + colour
// list), low nibble = colours RLE-compressed.
export function decodeTgfImage(rec, handle, palette) {
  const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
  const width = dv.getUint16(10, true);
  const height = dv.getUint16(12, true);
  const mode = rec[14];
  const flags = rec[15];
  const img = {
    handle, width, height, gfxMode: mode,
    hotspotX: dv.getInt16(16, true), hotspotY: dv.getInt16(18, true),
    actionX: dv.getInt16(20, true), actionY: dv.getInt16(22, true),
    rgba: null,
  };
  const bpp = BPP[mode];
  if (!bpp || !width || !height) return img;
  const payload = rec.subarray(24);
  const rgba = new Uint8ClampedArray(width * height * 4);
  const point = (src, p, o) => {
    if (bpp === 1) {
      const c = palette ? (palette[src[p]] || palette[0]) : { r: src[p], g: src[p], b: src[p] };
      rgba[o] = c.r; rgba[o + 1] = c.g; rgba[o + 2] = c.b;
    } else if (bpp === 3) {
      rgba[o] = src[p + 2]; rgba[o + 1] = src[p + 1]; rgba[o + 2] = src[p];
    } else {
      const s = src[p] | (src[p + 1] << 8);
      if (mode === 6) {
        rgba[o] = fiveBit((s >> 7) & 0xf8); rgba[o + 1] = fiveBit((s >> 2) & 0xf8); rgba[o + 2] = fiveBit((s & 31) << 3);
      } else {
        rgba[o] = ((s >> 11) & 31) << 3; rgba[o + 1] = ((s >> 5) & 63) << 2; rgba[o + 2] = (s & 31) << 3;
      }
    }
    rgba[o + 3] = 255;
  };
  try {
    if (flags & 0x40) {
      const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
      const bufSize = pv.getUint32(0, true);
      const h = height;
      const ptrs = [];
      for (let i = 0; i < h; i++) ptrs.push([pv.getUint32(4 + 8 * i, true), pv.getUint32(8 + 8 * i, true)]);
      const opqStart = 8 * h;
      const colourBase = ptrs[0][1];
      const opqTotal = colourBase - opqStart;
      const colourTotal = bufSize - 4 - 8 * h - opqTotal;
      const colourFileStart = 4 + opqStart + opqTotal;
      const colours = (flags & 0x0f)
        ? rleDecode(payload, colourFileStart, bpp, Math.max(0, colourTotal))
        : payload.subarray(colourFileStart);
      let cpos = 0;
      for (let y = 0; y < h; y++) {
        const s = ptrs[y][0];
        const e = y + 1 < h ? ptrs[y + 1][0] : opqStart + opqTotal;
        let x = 0;
        for (let j = s; j + 1 < e; j += 2) {
          x += payload[4 + j];
          const opaque = payload[4 + j + 1];
          for (let k = 0; k < opaque && x < width; k++, x++) {
            point(colours, cpos, (y * width + x) * 4);
            cpos += bpp;
          }
        }
      }
    } else {
      const total = width * height * bpp;
      const px = (flags & 0x0f) ? rleDecode(payload, 0, bpp, total) : payload;
      for (let i = 0, p = 0; i < width * height && p + bpp <= px.length; i++, p += bpp) point(px, p, i * 4);
    }
  } catch (e) {
    // damaged record: keep what was decoded
  }
  img.rgba = rgba;
  return img;
}

// Sound/music record: u16 checksum, u32 refs, u32 size, char name[22], data.
// Sounds: 16-byte WAVEFORMAT then PCM (klik.bms); music: a MIDI file.
function bankName(rec) { return cstr(rec, 10, 22); }

function makeWav(fmt, pcm) {
  const out = new Uint8Array(44 + pcm.length);
  const dv = new DataView(out.buffer);
  const put = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  put(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length, true); put(8, 'WAVE');
  put(12, 'fmt '); dv.setUint32(16, 16, true); out.set(fmt.subarray(0, 16), 20);
  put(36, 'data'); dv.setUint32(40, pcm.length, true); out.set(pcm, 44);
  return out;
}

export function readSounds(data) {
  const out = [];
  for (const { handle, data: rec } of bankEntries(data)) {
    if (rec.length < 48) continue;
    const name = bankName(rec);
    const fmt = rec.subarray(32, 48);
    const fdv = new DataView(fmt.buffer, fmt.byteOffset, 16);
    const wav = makeWav(fmt, rec.subarray(48));
    out.push({
      handle, name, data: wav, flags: 0, flagsDecoded: {},
      format: {
        formatTag: fdv.getUint16(0, true), channels: fdv.getUint16(2, true),
        sampleRate: fdv.getUint32(4, true), byteRate: fdv.getUint32(8, true),
        blockAlign: fdv.getUint16(12, true), bitsPerSample: fdv.getUint16(14, true),
      },
    });
  }
  return out;
}

export function readMusic(data) {
  const out = [];
  for (const { handle, data: rec } of bankEntries(data)) {
    if (rec.length < 36) continue;
    out.push({ handle, name: bankName(rec), data: rec.slice(32), flags: 0 });
  }
  return out;
}

// Font record: 14-byte head, then a 16-bit LOGFONT (i16 height, width,
// escapement, orientation, weight; u8 italic, underline, strikeout,
// charset, outPrecision, clipPrecision, quality, pitch; char face[32]).
export function readFonts(data) {
  const out = new Map();
  for (const { handle, data: rec } of bankEntries(data)) {
    if (rec.length < 64) continue;
    const dv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
    out.set(handle, {
      height: dv.getInt16(14, true),
      width: dv.getInt16(16, true),
      weight: dv.getInt16(22, true) || 400,
      italic: rec[24],
      underline: rec[25],
      strikeOut: rec[26],
      charSet: rec[27],
      faceName: cstr(rec, 32, 32) || 'Arial',
    });
  }
  return out;
}

// ---------------------------------------------------------------- objects

const OBJECT_HEAD = 0x44;

// Level/global object list: u16 count, u16 ?, then per object a 0x44-byte
// head (name[22] at 0, flags at 0x26 (0x80 = global), type at 0x2A,
// obstacle bits at 0x2B, width/height at 0x22/0x24 for text-like objects,
// QB shape at 0x16) and, unless the object is global (its data then lives
// in the global list) or deleted (type 0xFF), a block chain
// (00 = object data, 02 = icon).
function readObjectList(block, globalsHaveBlocks) {
  const out = [];
  if (!block || block.length < 4) return out;
  const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const count = dv.getUint16(0, true);
  let o = 4;
  for (let index = 0; index < count && o + OBJECT_HEAD <= block.length; index++) {
    const head = block.subarray(o, o + OBJECT_HEAD);
    const obj = {
      index,
      name: cstr(head, 0, 22),
      flags: head[0x26],
      type: head[0x2a],
      head,
      data: null,
    };
    o += OBJECT_HEAD;
    const hasChain = obj.type !== 0xff && (globalsHaveBlocks || !(obj.flags & 0x80));
    while (hasChain && o + 6 <= block.length) {
      let id = dv.getUint16(o, true);
      const len = dv.getUint32(o + 2, true);
      const last = (id & 0x8000) !== 0;
      id &= 0x7fff;
      if (id === 0) obj.data = block.subarray(o + 6, Math.min(block.length, o + 6 + len));
      o += 6 + len;
      if (last) break;
    }
    out.push(obj);
  }
  return out;
}

// Object data block (types 2..7 and extensions). Offsets are relative to
// the block start; each sub-block is preceded by its u16 size.
//   0 u16 checksum      2 movement   4 animations   6 version (0x217)
//   8 counter value    10 display/system (text, counter display)
//  12 u32 variable     16 u16 OEFLAGS   18 u16 qualifiers[8] (0x8000|q, 0-terminated)
//  34 extension data  36 alterable values  38 OCFLAGS2  40 preferences
//  42 char[4] identifier ('SPRI', 'TEXT', 'CNTR', 'LIVE', 'SCRE', ...)
export function readCommonBlock(data) {
  if (!data || data.length < 46) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (o) => (o + 2 <= data.length ? dv.getUint16(o, true) : 0);
  const quals = [];
  for (let i = 0; i < 8; i++) {
    const q = u16(18 + 2 * i);
    if (!q) break;
    quals.push(q & 0x7ff);
  }
  return {
    dv, data, u16,
    movementOffset: u16(2),
    animationsOffset: u16(4),
    counterOffset: u16(8),
    systemOffset: u16(10),
    flags: u16(16),
    qualifiers: quals,
    extensionOffset: u16(34),
    valuesOffset: u16(36),
    newFlags: u16(38),
    preferences: u16(40),
    identifier: String.fromCharCode(data[42], data[43], data[44], data[45]),
  };
}

export function subBlock(c, off) {
  if (!off || off < 2 || off > c.data.length) return null;
  const size = c.u16(off - 2);
  const end = Math.min(c.data.length, off - 2 + (size || (c.data.length - off + 2)));
  return c.data.subarray(off, Math.max(off, end));
}

// Animations: offsets are relative to the u16 size field before the
// block; slot 0 of the table is the table length, then 16 animation slots
// (negative = not defined). An animation is 32 direction slots (offsets
// relative to the animation; high bit = derived direction, absent), a
// direction is u8 minSpeed, u8 maxSpeed, i16 repeat, i16 backTo,
// u16 frameCount, u16 frames[].
const SINGLE_SPEED = [0, 3, 4, 6];
export function readAnimations(c) {
  const off = c.animationsOffset;
  if (!off) return null;
  const base = off - 2;
  const d = c.data;
  const dv = c.dv;
  if (base + 4 > d.length) return null;
  const tableLen = dv.getInt16(off, true);
  const slots = Math.max(0, Math.min(32, (tableLen - 4) >> 1)) || 16;
  const out = new Map();
  for (let a = 0; a < slots; a++) {
    const p = off + 2 + 2 * a;
    if (p + 2 > d.length) break;
    const ao = dv.getInt16(p, true);
    if (ao <= 0) continue;
    const abase = base + ao;
    if (abase + 64 > d.length) continue;
    const directions = new Array(32).fill(null);
    let any = false;
    for (let k = 0; k < 32; k++) {
      const v = dv.getUint16(abase + 2 * k, true);
      if (!v || (v & 0x8000)) continue;
      const q = abase + v;
      if (q + 8 > d.length) continue;
      const n = dv.getUint16(q + 6, true);
      if (q + 8 + 2 * n > d.length) continue;
      const frames = [];
      for (let f = 0; f < n; f++) frames.push(dv.getUint16(q + 8 + 2 * f, true));
      const dir = {
        index: k,
        minSpeed: d[q], maxSpeed: d[q + 1],
        repeat: dv.getInt16(q + 2, true), backTo: dv.getInt16(q + 4, true),
        frames, hasSingle: SINGLE_SPEED.includes(a),
      };
      if (dir.hasSingle) dir.minSpeed = dir.maxSpeed;
      dir.speed = dir.maxSpeed;
      directions[k] = dir;
      any = true;
    }
    if (any) out.set(a, { index: a, directions });
  }
  return out.size ? out : null;
}

const MOVEMENT_NAMES = { 0: 'Static', 1: 'Mouse', 2: 'Race', 3: 'EightDirections', 4: 'Ball', 5: 'Path', 9: 'Platform' };

// Movement: u16 player, u16 type, u8 movingAtStart, 3 pad, i32 direction
// mask at start, then the MMF2 type structures (path steps are 14 bytes:
// u8 speed, u8 direction, i16 dx, i16 dy, i16 cos, i16 sin, i16 length,
// i16 pause). The path pause counts 1/10 s in Klik & Play and TGF/CnC
// (measured on the originals: helico and prowler, K&P; Komando Kent X2
// frame 2, TGF 32 bit: pause 10 = 1.0 s); the model keeps Fusion's 1/50 s,
// so readMovement passes pauseScale 5. (MMF 1.x: not measured, unscaled.)
export function readOldMovement(r, { pathStep = 14, pauseScale = 1 } = {}) {
  const mov = {
    player: r.u16(),
    type: r.u16(),
    movingAtStart: r.byte(),
    directionAtStart: 0,
    data: null,
  };
  r.skip(3);
  mov.directionAtStart = r.i32();
  mov.typeName = MOVEMENT_NAMES[mov.type] ?? `Unknown(${mov.type})`;
  try {
    switch (mov.type) {
      case 1: mov.data = { x1: r.i16(), x2: r.i16(), y1: r.i16(), y2: r.i16(), flags: r.i16() }; break;
      case 2: mov.data = {
        speed: r.i16(), acceleration: r.i16(), deceleration: r.i16(), rotationSpeed: r.i16(),
        bounceFactor: r.i16(), angles: r.i16(), reverseEnabled: r.i16(),
      }; break;
      case 3: mov.data = {
        speed: r.i16(), acceleration: r.i16(), deceleration: r.i16(), bounceFactor: r.i16(), directions: r.i32(),
      }; break;
      case 4: mov.data = {
        speed: r.i16(), randomizer: r.i16(), angles: r.i16(), security: r.i16(), deceleration: r.i16(),
      }; break;
      case 9: {
        const m = {
          speed: r.i16(), acceleration: r.i16(), deceleration: r.i16(), control: r.i16(),
          gravity: r.i16(), jumpStrength: r.i16(),
        };
        m.controlName = ['NoJump', 'WhileWalking', 'Button1', 'Button2'][m.control] ?? null;
        mov.data = m;
        break;
      }
      case 5: {
        const count = r.i16();
        const path = {
          minimumSpeed: r.i16(), maximumSpeed: r.i16(),
          loop: r.byte(), repositionAtEnd: r.byte(), reverseAtEnd: r.byte(), steps: [],
        };
        r.skip(1);
        for (let i = 0; i < count && r.remaining() >= pathStep; i++) {
          const start = r.tell();
          if (pathStep === 16) r.skip(2); // MMF 1.x: flags + size bytes
          path.steps.push({
            flags: 0,
            speed: r.byte(), direction: r.byte(),
            destinationX: r.i16(), destinationY: r.i16(),
            cosinus: r.i16() / 16384, sinus: r.i16() / 16384,
            length: r.i16(), pause: r.i16() * pauseScale, name: null,
          });
          r.seek(start + pathStep);
        }
        mov.data = path;
        break;
      }
      default: break;
    }
  } catch { /* short block */ }
  return mov;
}

export function readMovement(c) {
  const blk = subBlock(c, c.movementOffset);
  if (!blk || blk.length < 12) return [];
  return [readOldMovement(new ByteReader(blk), { pauseScale: 5 })];
}

// Text block (offsets from its u16 size field): u16 size, u16 ?, u16 count,
// u16 offsets[count], then paragraphs: u16 size, u16 font, colour RGB0,
// u16 flags, string.
// paragraph flag bits as in MMF2 (anaconda Paragraph): 8 = correct answer
// of a question object, 9 = relief
const PARA_FLAGS = ['HorizontalCenter', 'RightAligned', 'VerticalCenter', 'BottomAligned',
  null, null, null, null, 'Correct', 'Relief'];
export function readText(c, width, height) {
  const off = c.systemOffset;
  if (!off || off < 2 || off + 4 > c.data.length) return { width, height, paragraphs: [] };
  const blk = c.data.subarray(off - 2, Math.min(c.data.length, off - 2 + (c.u16(off - 2) || c.data.length)));
  const dv = new DataView(blk.buffer, blk.byteOffset, blk.byteLength);
  const count = blk.length >= 6 ? dv.getUint16(4, true) : 0;
  const paragraphs = [];
  for (let i = 0; i < count && 6 + 2 * i + 2 <= blk.length; i++) {
    const p = dv.getUint16(6 + 2 * i, true);
    if (p + 10 > blk.length) continue;
    const fl = dv.getUint16(p + 8, true);
    const flags = { value: fl };
    PARA_FLAGS.forEach((n, b) => { if (n) flags[n] = (fl & (1 << b)) !== 0; });
    paragraphs.push({
      font: dv.getUint16(p + 2, true),
      color: { r: blk[p + 4], g: blk[p + 5], b: blk[p + 6] },
      flags,
      value: cstr(blk, p + 10, blk.length - p - 10).replace(/\r?\n/g, '\n'),
    });
  }
  return { width, height, paragraphs };
}

// Fill word of quick backdrops and bar displays (Klik & Play, TGF/CnC): low
// nibble 0/1 = solid colour 1, 2 = gradient colour 1 -> colour 2, running
// top to bottom, with bit 0x10 left to right (originals: K&P LEFTFLY1 and
// the bars of "space" 0x02 vertical, the bar of "laser" 0x12 horizontal).
// Returns the fields of a Fusion shape (render.js drawShape: gradientFlags
// bit 0 = vertical).
export function oldFill(fill) {
  const gradient = (fill & 0x0f) === 2;
  return { fillType: gradient ? 2 : 1, gradientFlags: gradient && !(fill & 0x10) ? 1 : 0 };
}

// Counter value block: i32 initial, minimum, maximum. Display block:
// u16 displayType, u16 player (score/lives, 1-4), then for numbers u16
// count, u16 frames[count] (0-9, '-'), for bars (displayType 2 vertical,
// 3 horizontal) RGB0 colour 1 @4, RGB0 colour 2 @8, u16 fill @12 (oldFill;
// horizontal bars always carry 0x10, bit 0x20 = inverse, 0x100 unknown).
// Originals: helico frame 2 (rockets 0,243,227, tanks yellow, damages red,
// all solid), space frame 2 (red -> yellow, top to bottom).
export function readCounterParts(c, objectType, width, height) {
  let counter = null;
  if (objectType === 7) {
    const v = subBlock(c, c.counterOffset);
    if (v && v.length >= 12) {
      const dv = new DataView(v.buffer, v.byteOffset, v.byteLength);
      counter = { initial: dv.getInt32(0, true), minimum: dv.getInt32(4, true), maximum: dv.getInt32(8, true) };
    }
  }
  const disp = subBlock(c, c.systemOffset) || subBlock(c, c.counterOffset);
  const counters = { width, height, player: 1, displayType: 1, flags: 0, font: 0, frames: [], shape: null };
  if (disp && disp.length >= 6) {
    const dv = new DataView(disp.buffer, disp.byteOffset, disp.byteLength);
    counters.displayType = dv.getUint16(0, true);
    // score/lives: the player (1-4) whose score/lives they show (PAX: the
    // difficulty is player 3's score, the bonus-life count player 4's;
    // Pong 2000/Poof Wars: "Score 2"/"Lives 2" = player 2)
    const player = dv.getUint16(2, true);
    if ((objectType === 5 || objectType === 6) && player >= 1 && player <= 4) counters.player = player;
    if (counters.displayType === 2 || counters.displayType === 3) {
      const rgbAt = (o) => ({ r: disp[o], g: disp[o + 1], b: disp[o + 2] });
      counters.shape = disp.length >= 14
        ? { shapeType: 2, borderSize: 0, color1: rgbAt(4), color2: rgbAt(8), ...oldFill(dv.getUint16(12, true)) }
        : { shapeType: 2, borderSize: 0, fillType: 1, color1: { r: 255, g: 0, b: 0 }, gradientFlags: 0 };
      // fill bit 0x20: the bar grows from the other end - a vertical one
      // from the top (3dbounce frame 2, loading bar 0x22), like Fusion's
      // "inverse"; render.js drawCounter reads counters.inverse
      counters.inverse = disp.length >= 14 && (dv.getUint16(12, true) & 0x20) !== 0;
    } else {
      const n = dv.getUint16(4, true);
      for (let i = 0; i < n && 6 + 2 * i + 2 <= disp.length; i++) counters.frames.push(dv.getUint16(6 + 2 * i, true));
    }
  }
  counters.displayTypeName = ['Hidden', 'Numbers', 'VerticalBar', 'HorizontalBar', 'Animation'][counters.displayType] ?? String(counters.displayType);
  counters.integerDigits = 0;
  return { counter, counters };
}

const NEW_FLAG_BITS = ['DoNotSaveBackground', 'SolidBackground', 'CollisionBox', 'VisibleAtStart', 'ObstacleSolid', 'ObstaclePlatform', 'AutomaticRotation'];

// Ink effect: bits 10-12 of the head word at 0x26, strength in percent at
// 0x3C (editor default 50, also stored without an effect). 2 = semi-
// transparent, 3 inverted, 4 XOR, 5 AND, 6 OR: Fusion's effects 1-5.
export function readInk(head) {
  const effect = Math.max(0, ((head[0x27] >> 2) & 7) - 1);
  const percent = head.length > 0x3d ? Math.min(100, head[0x3c] | (head[0x3d] << 8)) : 0;
  return { inkEffect: effect, inkEffectValue: effect === 1 ? Math.round(percent * 1.28) : 0 };
}

function buildItem(key, obj, def, settings = {}) {
  const head = def.head;
  const hdv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const width = hdv.getUint16(0x22, true);
  const height = hdv.getUint16(0x24, true);
  const t = obj.type;
  const item = {
    handle: key,
    objectType: t,
    name: obj.name || def.name,
    flags: {},
    ...readInk(head), transparent: true, antialias: false,
    properties: null,
    tgfIndex: obj.index, tgfHeadFlags: head[0x2b],
  };
  if (t === 0 || t === 1) return item; // per placement (see placements)
  const c = readCommonBlock(def.data);
  const p = {
    kind: 'common',
    // "Visible at start" is head byte 0x2B bit 3 (set = hidden), as in
    // Klik & Play - not Fusion's OCFLAGS2 word, which is 0 in every TGF/CnC
    // object of the corpus (readCommonBlock newFlags). Original (Click &
    // Create 32 bit, Wipe 'em! frame 2): the text "Press space to start"
    // (0x0C) stays invisible until the "flash" action 2 s after the frame
    // started. Only texts (0x08/0x0C) and question objects (always 0x08:
    // they wait for "ask question") carry the bit.
    flags: {}, newFlags: { VisibleAtStart: !(head[0x2b] & 0x08) }, preferences: {},
    qualifiers: c?.qualifiers || [],
    values: [0, 0, 0], strings: [],
    animations: null, movements: [],
    counter: null, counters: null, text: null, extension: null,
    width, height,
    identifier: c?.identifier || '',
  };
  if (c) {
    p.animations = readAnimations(c);
    if (t === 2 || t >= 32) p.movements = readMovement(c);
    if (t === 3 || t === 4) p.text = readText(c, width, height);
    // text objects: a later paragraph with font 0xFFFF has no format of its
    // own and is drawn like the first one (font, colour, alignment); its
    // stored colour/flags are editor defaults. Original (The Games Factory
    // 32 bit, Legends of the Darkstone frame 1): paragraph 2 "A Game by
    // Tarin" (file: 0,0,128, left) appears dark red and centred like
    // paragraph 1.
    if (t === 3 && p.text?.paragraphs.length > 1) {
      const first = p.text.paragraphs[0];
      for (const q of p.text.paragraphs.slice(1)) {
        if (q.font !== 0xffff || first.font === 0xffff) continue;
        q.inherited = { color: { ...q.color }, flags: q.flags.value }; // what the file stores
        q.font = first.font;
        q.color = { ...first.color };
        for (const n of ['HorizontalCenter', 'RightAligned', 'VerticalCenter', 'BottomAligned']) q.flags[n] = first.flags[n];
        q.flags.value = (q.flags.value & ~0x0f) | (first.flags.value & 0x0f);
      }
    }
    if (t === 5 || t === 6 || t === 7) Object.assign(p, readCounterParts(c, t, width, height));
    if (t === 9) p.subApplication = readSubApp(c, def.data, width, height);
    if (t >= 32 && c.extensionOffset) {
      const blk = subBlock(c, c.extensionOffset);
      const ext = settings.extensions?.[t - 32];
      const raw = blk ? blk.slice() : new Uint8Array(0);
      p.extension = { version: 0, id: 0, private: 0, data: convertOldExtensionData(ext?.name, raw, 'tgf') };
    }
  }
  item.properties = p;
  return item;
}

// Sub-application: RAW (wird unten ausgewertet)
function readSubApp(c, data, width, height) {
  return { width, height, raw: data ? data.slice() : null, sys: c.systemOffset };
}

// Placement block: u16 count, u32 order[count] (offsets into the records,
// 0xFFFFFFFF = unused), 32-byte records: u16 object, i16 x, i16 y, u8 type,
// u8 flags, then type data — u16 at +8 (meaning unknown, not the image);
// quick backdrop: colours
// at +0x10/+0x14, u16 fill at +0x18, u16 width/height at +0x1A/+0x1C;
// others: u16 instance id at +0x0C.
function readPlacements(block) {
  if (!block || block.length < 2) return [];
  const dv = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const count = dv.getUint16(0, true);
  const base = 2 + 4 * count;
  const order = [];
  for (let i = 0; i < count; i++) {
    const p = dv.getUint32(2 + 4 * i, true);
    if (p !== 0xffffffff) order.push(p);
  }
  // drawing order follows the record order; the pointer table is the
  // editor's selection order
  const recs = [];
  for (let o = base; o + 32 <= block.length; o += 32) {
    recs.push({
      object: dv.getUint16(o, true),
      x: dv.getInt16(o + 2, true),
      y: dv.getInt16(o + 4, true),
      type: block[o + 6],
      flags: block[o + 7],
      image: dv.getUint16(o + 8, true),
      instance: dv.getUint16(o + 12, true),
      color1: { r: block[o + 16], g: block[o + 17], b: block[o + 18] },
      color2: { r: block[o + 20], g: block[o + 21], b: block[o + 22] },
      fill: dv.getUint16(o + 24, true),
      width: dv.getUint16(o + 26, true),
      height: dv.getUint16(o + 28, true),
      parent: dv.getUint16(o + 30, true),
    });
  }
  return recs;
}

// Placement word @30 (TGF and Klik & Play): 0xFFFF a normal object,
// otherwise the position of a "Create object" action, not created at
// frame start: 0xFFFE absolute, else relative to the object with that list
// index. Fusion's import keeps them as instances with a parent
// (parentType 1 = frame, 2 = object), which the runtime skips.
export function placementParent(word, keyOf) {
  if (word === 0xffff || word === undefined) return { parentType: 0, parentHandle: 0 };
  if (word === 0xfffe) return { parentType: 1, parentHandle: 0 };
  return { parentType: 2, parentHandle: keyOf(word) };
}

// ------------------------------------------------------------------- main

const levelKey = (level, index) => ((level + 1) << 16) | (index & 0x7fff);

export function parseTgf(u8, { name: fileName = '' } = {}) {
  const family = tgfFamily(u8);
  if (family === 'knp') throw tError('tgf: ', 'fmt.tgfKnp1');
  if (!family) throw tError('tgf: ', 'fmt.tgfNotGame');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const magic = magicOf(u8);
  const levelCount = dv.getUint16(0x15c, true);
  const segStart = 0x166 + 4 * levelCount;
  const segs = walkChain(u8, segStart, u8.length);
  if (!segs) throw tError('tgf: ', 'fmt.tgfSegments');
  const seg = (id) => segs.find((s) => s.id === id)?.data || null;

  const mode = dv.getUint16(0xf6, true);
  const controls = [];
  for (let i = 0; i < 4; i++) {
    const k = (j) => dv.getUint16(0x110 + 12 * i + 2 * j, true);
    controls.push({
      controlType: dv.getUint16(0x108 + 2 * i, true),
      keys: { up: k(0), down: k(1), left: k(2), right: k(3), button1: k(4), button2: k(5), button3: 32, button4: 13 },
    });
  }
  const gamePalette = readPalette(seg(5));

  const gd = {
    isOld: family,
    oldFormat: { family, magic, protected: magic[0] === 'P', version: TGF_VERSION, colourMode: mode },
    unicode: false,
    productBuild: 0,
    twoFivePlus: false,
    name: cstr(u8, 6, 0x50) || fileName,
    author: cstr(u8, 0x56, 0x50),
    copyright: '',
    header: {
      windowWidth: dv.getUint16(0xf8, true),
      windowHeight: dv.getUint16(0xfa, true),
      frameRate: 50,
      initialScore: dv.getInt32(0x144, true) || 0,
      initialLives: dv.getUint16(0x140, true) || 3,
      numberOfFrames: levelCount,
      // colour around a frame smaller than the window: RGB0 at 0xFC
      // (originals, Click & Create 32 bit: Net-Edit PRO 192,192,192 around
      // its 322x96 start frame, Poof Wars 128,0,0 around the playfield in
      // the maximised window)
      borderColor: { r: u8[0xfc], g: u8[0xfd], b: u8[0xfe] },
      controls,
      flags: {}, newFlags: {},
      // application flags as in Fusion's header (menubar.js: 0x100 menu
      // bar, 0x80 menu hidden)
      menuFlagsWord: dv.getUint16(0x100, true),
      mode,
    },
    globalValues: { items: [] },
    globalStrings: { items: [] },
    frameItems: new Map(),
    frames: [],
    frameHandles: null,
    images: new Map(),
    sounds: readSounds(seg(13)),
    music: readMusic(seg(12)),
    fontBank: readFonts(seg(11)),
    fonts: [],
    extensions: readExtensionList(seg(4)),
    // Win32-Menüvorlage (menu.js); ohne gespeicherte Vorlage zeigt die
    // Laufzeit ihr Standardmenü, wenn der Kopf "Menüleiste" (0x100) setzt.
    // Das Standardmenü ist eine Ressource der Laufzeit-EXE: fehlt sie dort
    // (The Pyro Guy v2, Legends of the Darkstone), gibt es keine Leiste -
    // menuFromRuntime merkt das vor, runtime/menubar.js prüft die EXE.
    menuData: seg(9)?.length ? seg(9) : ((dv.getUint16(0x100, true) & 0x100) ? defaultMenuData(family) : null),
    menuFromRuntime: !seg(9)?.length,
    warnings: [],
  };

  // level numbers: u16 per level id -> level ordinal (frame jumps store the
  // id, like MMF 1.x frame handles); 0xFFFF = free id
  const ids = seg(7);
  if (ids && ids.length >= 2) {
    const idv = new DataView(ids.buffer, ids.byteOffset, ids.byteLength);
    gd.frameHandles = [];
    for (let i = 0; i + 2 <= ids.length; i += 2) {
      const v = idv.getUint16(i, true);
      gd.frameHandles.push(v === 0xffff ? -1 : v);
    }
  }

  // images: 8-bit ones first through the game palette; those a frame with
  // a palette of its own shows are decoded again below (framePalettes)
  const imageRecords = new Map();
  for (const { handle, data } of bankEntries(seg(10))) {
    if (data.length < 24) continue;
    imageRecords.set(handle, data);
    try { gd.images.set(handle, decodeTgfImage(data, handle, gamePalette)); } catch { /* skip */ }
  }
  const levelItems = []; // per level: keys of its frame items

  const globals = readObjectList(seg(6), true);
  const levelSegs = segs.filter((s) => s.id === 8);
  levelSegs.forEach((ls, li) => {
    const L = ls.data;
    let blocks;
    let headSize;
    try { ({ blocks, start: headSize } = levelBlocks(L)); } catch (e) { gd.warnings.push(`Level ${li + 1}: ${e.message}`); return; }
    const blk = (id) => blocks.find((b) => b.id === id)?.data || null;
    const ldv = new DataView(L.buffer, L.byteOffset, L.byteLength);
    const objs = readObjectList(blk(2), false);
    // global objects: definition from the global list (same name and type)
    const defs = objs.map((o) => {
      if (!(o.flags & 0x80)) return o;
      const g = globals.find((x) => x.name === o.name && x.type === o.type) || o;
      return { ...o, data: g.data, head: g.head || o.head };
    });
    const itemKeys = [];
    objs.forEach((o, i) => {
      if (o.type === 0xff) return;
      gd.frameItems.set(levelKey(li, i), buildItem(levelKey(li, i), o, defs[i], { extensions: gd.extensions }));
      itemKeys.push(levelKey(li, i));
    });
    // placements; backdrops get one item per placement (image/size live
    // in the placement record)
    const instances = [];
    let synthetic = 20000;
    for (const rec of readPlacements(blk(3))) {
      const o = objs[rec.object];
      if (!o || o.type === 0xff) continue;
      let key = levelKey(li, rec.object);
      if (o.type === 0 || o.type === 1) {
        key = levelKey(li, synthetic++);
        const head = defs[rec.object].head;
        const obstacle = head[0x2b] & 3;
        // the object's image (backdrop picture / quick-backdrop motif) is the
        // u16 at head+0x36 (0xFFFF = none); the placement word at +8 is not
        const pic = head[0x36] | (head[0x37] << 8);
        const img = pic !== 0xffff ? gd.images.get(pic) : null;
        // quick backdrop fill word (oldFill): 0/1 solid colour 1, 2 gradient
        // colour 1 -> 2 top to bottom, 0x12 left to right (original: Sword
        // of Darkness frame 3, CnC 32 bit); a motif image overrides the
        // colour. Bit 0x20 does not switch the fill off (as in Klik & Play):
        // on the original (Click & Create 32 bit, Wave Runner frame 1 with
        // the fill word of its quick backdrop patched) 0x20/0x21 draw solid
        // colour 1, 0x22 the same vertical gradient as 0x02, 0x32 the
        // horizontal one of 0x12
        const fill = oldFill(rec.fill);
        const fillType = img ? 3 : fill.fillType;
        const props = o.type === 1
          ? { kind: 'backdrop', obstacleType: obstacle, collisionMode: 0, image: img ? pic : -1,
            width: img?.width || 0, height: img?.height || 0 }
          : { kind: 'quickBackdrop', obstacleType: obstacle, collisionMode: 0, width: rec.width, height: rec.height,
            shape: { borderSize: 0, borderColor: null, shapeType: 2, fillType,
              color1: rec.color1, color2: rec.color2, gradientFlags: fill.gradientFlags, image: img ? pic : -1 } };
        gd.frameItems.set(key, {
          handle: key, objectType: o.type, name: o.name, flags: {}, inkEffect: 0, inkEffectValue: 0,
          transparent: true, properties: props, tgfIndex: rec.object,
        });
        itemKeys.push(key);
      }
      instances.push({ handle: rec.instance, objectInfo: key, x: rec.x, y: rec.y, ...placementParent(rec.parent, (i) => levelKey(li, i)), layer: 0 });
    }
    const palette = readPalette(blk(0)) || gamePalette;
    const frame = {
      name: cstr(L, 8, 0x3e) || `Level ${li + 1}`,
      width: ldv.getUint16(4, true),
      height: ldv.getUint16(6, true),
      background: { r: L[0x4a], g: L[0x4b], b: L[0x4c] },
      flags: {},
      palette,
      layers: [],
      instances,
      eventsData: null,
      parsedEvents: null,
      tgfLevel: li,
    };
    try {
      frame.parsedEvents = convertOldEvents(blk(4), {
        flavor: 'tgf',
        mapObject: (oi) => ((oi & 0x8000) ? oi : levelKey(li, oi)),
        objectTypeOf: (oi) => objs[oi]?.type,
      });
    } catch (e) {
      gd.warnings.push(`Level ${li + 1} Events: ${e.message}`);
    }
    splitTransition(frame, L.subarray(0, headSize));
    levelItems[gd.frames.length] = itemKeys;
    gd.frames.push(frame);
  });
  if (!gd.frames.length) throw tError('tgf: ', 'fmt.tgfNoLevels');
  applyFramePalettes(gd, levelItems, imageRecords, gamePalette);
  if (mode === 6) {
    gd.fiveBit = true;
    for (const item of gd.frameItems.values()) coloursToFiveBit(item.properties);
    for (const f of gd.frames) { coloursToFiveBit(f.background); coloursToFiveBit(f.parsedEvents); }
  }
  return gd;
}

// Frame transitions ("fade in/out") of TGF/CnC are small programs the
// editor stores inside the frame: event rows with group flag 0x20 (fade in)
// or 0x40 (fade out) - in the corpus always whole canned sets like "set
// position at start", "destroy when outside", "all destroyed -> next frame"
// - plus the active objects they move (bars, blocks; ball movement). The
// names of the chosen effects stand in the level head of unprotected files
// (char[32] at 0x78 fade in, at 0x98 fade out: "8 vertical bar - left to
// right", "cross rain from top of bottom", ...). The rows are not part of
// the frame's own events - their "next frame" ends the transition, not the
// frame - and their objects are not objects of the frame.
//
// Measured on the original (Click & Create 32 bit under Wine, Twig frame 2,
// blit log): the transition objects are never drawn. Fade in: the picture
// of the previous frame stays, and each tick the runtime copies the new
// frame's first picture into the rectangle every transition object covered
// before and after its move (20x40 blocks at speed 100: 32/33x40 px per
// tick, 12.5 px further each time); with the rows' flag patched from 0x1020
// to 0x1040 the same frame starts without any wipe - the flag alone says
// which of the two a row belongs to. The fade in is played by
// runtime/transitions.js; fade-out programs are kept (frame.transitionOut)
// but not played - how the original shows them is not measured.
const FADE_IN_ROWS = 0x20;
const FADE_OUT_ROWS = 0x40;
const TRANSITION_GROUP = FADE_IN_ROWS | FADE_OUT_ROWS;
function eventObjects(groups, out = new Set()) {
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 8) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v.objectInfo === 'number' && v.objectInfo >= 0) out.add(v.objectInfo);
    for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') walk(v[k], depth + 1);
  };
  for (const g of groups) { walk(g.conditions, 0); walk(g.actions, 0); }
  return out;
}

function splitTransition(frame, head) {
  const groups = frame.parsedEvents?.groups;
  if (!groups?.some((g) => g.flags & TRANSITION_GROUP)) return;
  const transition = groups.filter((g) => g.flags & TRANSITION_GROUP);
  const own = groups.filter((g) => !(g.flags & TRANSITION_GROUP));
  const used = eventObjects(own);
  const only = new Set([...eventObjects(transition)].filter((oi) => !(oi & 0x8000) && !used.has(oi)));
  const program = (bit, nameAt) => {
    const rows = groups.filter((g) => g.flags & bit);
    if (!rows.length) return null;
    const objects = eventObjects(rows);
    return {
      name: head && head.length >= nameAt + 32 ? cstr(head, nameAt, 32) : '',
      events: { ...frame.parsedEvents, groups: rows },
      instances: frame.instances.filter((i) => only.has(i.objectInfo) && objects.has(i.objectInfo)),
    };
  };
  frame.transitionIn = program(FADE_IN_ROWS, 0x78);
  frame.transitionOut = program(FADE_OUT_ROWS, 0x98);
  frame.parsedEvents.groups = own;
  frame.tgfTransitionEvents = transition;
  frame.instances = frame.instances.filter((i) => !only.has(i.objectInfo));
}

// 8-bit images are colour indices into the palette of the frame that shows
// them, not into the game palette (segment 05) - the two differ in 236
// entries in Web Invaders, The Pyro Guy, Smiley's Adventure II, ... Originals
// (Wine, 24-bit screen): Web Invaders frame 2 draws index 30 white and 111
// black (frame palette; game palette: 51,0,0 and 0,0,119), The Pyro Guy
// frame 1 the logo indices 38-44 orange (frame palette 255,127..203,0; game
// palette blue). The rule is applied to every picture a frame shows, also
// the three pictures of a bitmap button (KcButton/GFBUTTON extension data);
// for buttons it is not measured separately - in no program of the corpus
// do the two palettes give a button picture different colours.
// The image bank is shared, so an image is decoded with the palette of the
// first frame whose objects use it; a later frame whose palette gives the
// image other colours gets its own decoded copy under a new handle, and the
// objects of that frame point to the copy (frame items are per level).
// Images no frame uses keep the game palette.
function samePalette(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  for (let i = 0; i < 256; i++) if (a[i].r !== b[i].r || a[i].g !== b[i].g || a[i].b !== b[i].b) return false;
  return true;
}

// bitmap button: the three image handles (i16) in the converted extension
// data (oldext.js kcbutton: 12-byte head, LOGFONT 60, two colours)
const BUTTON_IMAGES_AT = 80;
const isButton = (item, gd) => /^(kcbutton|gfbutton)$/i.test(gd.extensions?.[item.objectType - 32]?.name || '');

// calls map(handle) for every image handle of a frame item and stores what
// it returns
function mapItemImages(item, gd, map) {
  const props = item?.properties;
  if (!props) return;
  const ok = (h) => Number.isInteger(h) && h >= 0 && h !== 0xffff;
  if (ok(props.image)) props.image = map(props.image);
  if (props.shape && ok(props.shape.image)) props.shape.image = map(props.shape.image);
  for (const a of props.animations?.values?.() || []) {
    for (const d of a.directions) if (d?.frames) d.frames = d.frames.map((f) => (ok(f) ? map(f) : f));
  }
  if (props.counters?.frames) props.counters.frames = props.counters.frames.map((f) => (ok(f) ? map(f) : f));
  const data = props.extension?.data;
  if (item.objectType >= 32 && data && data.length >= BUTTON_IMAGES_AT + 6 && isButton(item, gd)) {
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let k = 0; k < 3; k++) {
      const h = dv.getInt16(BUTTON_IMAGES_AT + 2 * k, true);
      if (ok(h)) dv.setInt16(BUTTON_IMAGES_AT + 2 * k, map(h), true);
    }
  }
}

const sameBytes = (a, b) => {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

function applyFramePalettes(gd, levelItems, imageRecords, gamePalette) {
  if (!gamePalette) return;
  const variants = new Map(); // bank handle -> [{ palette, handle }]
  let free = 0;
  for (const h of gd.images.keys()) free = Math.max(free, h + 1);
  let copies = 0;
  gd.frames.forEach((frame, fi) => {
    const pal = frame.palette || gamePalette;
    const map = (h) => {
      const rec = imageRecords.get(h);
      if (!rec || BPP[rec[14]] !== 1) return h;
      let list = variants.get(h);
      if (!list) {
        // first frame that shows the image
        variants.set(h, list = [{ palette: pal, handle: h }]);
        if (!samePalette(pal, gamePalette)) {
          try { gd.images.set(h, decodeTgfImage(rec, h, pal)); } catch { /* keep */ }
        }
        return h;
      }
      let v = list.find((x) => samePalette(x.palette, pal));
      if (!v) {
        let img = null;
        try { img = decodeTgfImage(rec, h, pal); } catch { /* keep */ }
        // same colours for the indices this image uses: no copy needed
        const same = img && list.find((x) => sameBytes(gd.images.get(x.handle)?.rgba, img.rgba));
        if (same || !img || free > 0x7ffe) {
          v = { palette: pal, handle: (same || list[0]).handle };
        } else {
          img.handle = free;
          gd.images.set(free, img);
          v = { palette: pal, handle: free++ };
          copies++;
        }
        list.push(v);
      }
      return v.handle;
    };
    for (const key of levelItems[fi] || []) mapItemImages(gd.frameItems.get(key), gd, map);
  });
  gd.oldFormat.paletteCopies = copies;
}

// Extension list segment: u16 count, then fixed 276-byte entries: u16 use
// count, u16 ?, u32 0x59082516, u32 ?, char filename[264] (e.g.
// "KCBUTTON.COX"). Extension objects have type 32 + entry position.
function readExtensionList(data) {
  const list = [];
  if (!data || data.length < 2) return list;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = dv.getUint16(0, true);
  for (let i = 0; i < count; i++) {
    const o = 2 + 276 * i;
    if (o + 12 > data.length) break;
    const file = cstr(data, o + 12, 264);
    list[i] = { handle: i, file, name: file.replace(/\.[^.]*$/, ''), subType: '', magic: dv.getUint32(o + 4, true) };
  }
  return list;
}
