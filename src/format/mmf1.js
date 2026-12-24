// Reader for Multimedia Fusion 1.x games (MMF 1.0/1.2 = 'PAME' product 0,
// MMF 1.5 = product 1, major 3): a bare .ccn package or the overlay of a
// stand-alone .exe. The chunk ids are the Fusion 2 ones, but payloads are
// compressed with Clickteam's own DEFLATE variant (inflate.js
// inflateClick) and several layouts are older (anaconda chunkloaders/
// onepointfive/all.py, CTFAK Settings.Old branches, KlikBack
// docs/formats/MMF1_FORMAT_SPEC.md / MMF15_FORMAT_SPEC.md).
// Produces the same GameData-like model as the Fusion 2.5 exe path; the
// events are converted by oldevents.js.

import { readRtfObject } from './rtf.js';
import { ByteReader } from './bytereader.js';
import { inflateClick } from './inflate.js';
import { decodeToRGBA, decodeFlags } from './loaders/imagebank.js';
import { readTransition } from './loaders/frame.js';
import { convertOldEvents } from './oldevents.js';
import { readOldMovement } from './tgf.js';
import { convertOldExtensionData } from './oldext.js';
import { tError } from '../i18n.js';
import { defaultMenuData } from './menu.js';
import { exeBuild, gameToScreen, imageToScreen, screenBits } from './screencolour.js';

// Offset of the package header ('PAME', product <= 1, major 3, first chunk
// 0x2223 at +16), or -1.

// starting score/lives word: plain, or complemented (raw >= 2^31)
const oldStartValue = (raw) => (raw >= 0x80000000 ? (raw ^ 0xffffffff) | 0 : raw | 0);

export function findMmf1Package(u8) {
  const n = u8.length - 20;
  for (let i = 0; i < n; i++) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x41 && u8[i + 2] === 0x4d && u8[i + 3] === 0x45
        && u8[i + 5] === 3 && u8[i + 4] <= 1 && u8[i + 16] === 0x23 && u8[i + 17] === 0x22) {
      return i;
    }
  }
  return -1;
}

// Chunk payload: flag 0 raw, flag 1 = u32 decompressed size + one or more
// concatenated Clickteam streams.
function decodePayload(flag, raw) {
  if (flag !== 1) return raw;
  const size = raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24);
  return decompressStreams(raw.subarray(4), size >>> 0);
}

function decompressStreams(src, size) {
  const out = new Uint8Array(size);
  let pos = 0;
  let o = 0;
  while (o < size && pos < src.length) {
    const { data, consumed } = inflateClick(src.subarray(pos), size - o);
    out.set(data.subarray(0, Math.min(data.length, size - o)), o);
    o += data.length;
    pos += Math.max(1, consumed);
    if (!data.length) break;
  }
  return o === size ? out : out.subarray(0, o);
}

// Bank item: u32 handle, u32 decompressed size, Clickteam stream. Returns
// { handle, data } and advances the reader.
function readBankItem(r) {
  const handle = r.u32();
  const size = r.u32();
  // large items are split into several consecutive streams
  const out = new Uint8Array(size);
  let o = 0;
  while (o < size && r.remaining() > 0) {
    const { data, consumed } = inflateClick(r.u8.subarray(r.tell()), size - o);
    out.set(data.subarray(0, Math.min(data.length, size - o)), o);
    o += data.length;
    r.skip(Math.max(1, consumed));
    if (!data.length) break;
  }
  return { handle, data: o >= size ? out : out.subarray(0, o) };
}

function walkChunks(u8, start, end, stopAtEnd = true) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let o = start;
  while (o + 8 <= end) {
    const id = dv.getUint16(o, true);
    const flag = dv.getUint16(o + 2, true);
    const size = dv.getUint32(o + 4, true);
    const raw = u8.subarray(o + 8, Math.min(end, o + 8 + size));
    o += 8 + size;
    out.push({ id, flag, raw });
    if (id === 0x7f7f && stopAtEnd) break;
  }
  return out;
}

function chunkData(c) {
  try { return decodePayload(c.flag, c.raw); } catch { return null; }
}

const cstr = (r) => (r.remaining() > 0 ? r.ascii() : '');

function readPalette(d) {
  if (!d || d.length < 4 + 256 * 4) return null;
  const pal = [];
  for (let i = 0; i < 256; i++) pal.push({ r: d[4 + 4 * i], g: d[5 + 4 * i], b: d[6 + 4 * i], a: 255 });
  return pal;
}

function bits(names, v) {
  const o = { value: v };
  names.forEach((n, i) => { if (n) o[n] = (v & (1 << i)) !== 0; });
  return o;
}

const NEW_FLAG_NAMES = ['DoNotSaveBackground', 'SolidBackground', 'CollisionBox', 'VisibleAtStart', 'ObstacleSolid', 'ObstaclePlatform', 'AutomaticRotation'];
// the same bits as in MMF 2 (loaders/objects.js): KcBoxB carries 386 in both
const COMMON_FLAG_NAMES = ['DisplayInFront', 'Background', 'Backsave', 'RunBeforeFadeIn', 'Movements', 'Animations', 'TabStop', 'WindowProc', 'Values', 'Sprites', 'InternalBacksave', 'ScrollingIndependant', 'QuickDisplay', 'NeverKill', 'NeverSleep', 'ManualSleep'];

// --------------------------------------------------------------- objects

function readShape(r) {
  const shape = {
    borderSize: r.i16(), borderColor: r.color(), shapeType: r.i16(), fillType: r.i16(),
    lineFlags: null, color1: null, color2: null, gradientFlags: 0, image: -1,
  };
  if (shape.shapeType === 1) shape.lineFlags = { value: r.u16() };
  else if (shape.fillType === 1) shape.color1 = r.color();
  else if (shape.fillType === 2) { shape.color1 = r.color(); shape.color2 = r.color(); shape.gradientFlags = r.i16(); }
  else if (shape.fillType === 3) shape.image = r.i16();
  return shape;
}

function readAnimations(r, base) {
  r.seek(base);
  r.i16(); // size
  const count = r.i16();
  const offs = [];
  for (let i = 0; i < count; i++) offs.push(r.i16());
  const out = new Map();
  offs.forEach((ao, a) => {
    if (ao <= 0) return;
    const abase = base + ao;
    r.seek(abase);
    const doffs = [];
    for (let k = 0; k < 32; k++) doffs.push(r.i16());
    const directions = new Array(32).fill(null);
    doffs.forEach((dofs, k) => {
      if (dofs <= 0) return;
      r.seek(abase + dofs);
      const dir = { index: k, minSpeed: r.byte(), maxSpeed: r.byte(), repeat: r.i16(), backTo: r.i16(), frames: [] };
      const n = r.u16();
      for (let f = 0; f < n; f++) dir.frames.push(r.i16());
      dir.hasSingle = [0, 3, 4, 6].includes(a);
      if (dir.hasSingle) dir.minSpeed = dir.maxSpeed;
      dir.speed = dir.maxSpeed;
      directions[k] = dir;
    });
    out.set(a, { index: a, directions });
  });
  return out.size ? out : null;
}

// anaconda onepointfive ObjectCommon (offsets from the start, incl. size)
function readCommon(d, objectType) {
  const r = new ByteReader(d);
  r.u16(); // size
  r.u16(); // checksum
  const movOff = r.i16();
  const animOff = r.i16();
  const version = r.u16();
  const counterOff = r.i16();
  const sysOff = r.i16();
  r.u32(); // ocVariable
  const flags = r.u16();
  const qualEnd = r.tell() + 16;
  const qualifiers = [];
  for (let i = 0; i < 8; i++) {
    const q = r.i16();
    if (q === -1) break;
    qualifiers.push(q);
  }
  r.seek(qualEnd);
  const extOff = r.i16();
  const valuesOff = r.i16();
  const newFlags = r.u16();
  const prefs = r.u16();
  const identifier = r.ascii(4);
  const backColor = r.color();
  const p = {
    kind: 'common', version,
    flags: bits(COMMON_FLAG_NAMES, flags),
    newFlags: bits(NEW_FLAG_NAMES, newFlags),
    preferences: { value: prefs },
    qualifiers, identifier, backColor,
    values: [], strings: [], animations: null, movements: [],
    counter: null, counters: null, text: null, extension: null,
  };
  try {
    if (animOff > 0) p.animations = readAnimations(r, animOff);
  } catch { /* damaged */ }
  try {
    if (movOff > 0) {
      r.seek(movOff);
      p.movements = [readOldMovement(r)]; // path steps: 14 bytes like TGF
    }
  } catch { p.movements = []; }
  try {
    if (valuesOff > 0) {
      r.seek(valuesOff);
      const n = r.u16();
      for (let i = 0; i < n && i < 32 && r.remaining() >= 4; i++) p.values.push(r.i32());
    }
  } catch { /* */ }
  try {
    if (counterOff > 0) {
      r.seek(counterOff);
      r.i16();
      p.counter = { initial: r.i32(), minimum: r.i32(), maximum: r.i32() };
    }
  } catch { /* */ }
  try {
    if (sysOff > 0) {
      r.seek(sysOff);
      if (objectType === 3 || objectType === 4) {
        const base = r.tell();
        r.i32();
        const text = { width: r.i16(), height: r.i16(), paragraphs: [] };
        const n = r.i16();
        const offs = [];
        for (let i = 0; i < n; i++) offs.push(r.i16());
        for (const o of offs) {
          r.seek(base + o);
          r.u16();
          const font = r.u16();
          const color = r.color();
          const fl = r.u16();
          text.paragraphs.push({
            font, color,
            flags: bits(['HorizontalCenter', 'RightAligned', 'VerticalCenter', 'BottomAligned'], fl),
            value: r.ascii().replace(/\r\n/g, '\n'),
          });
        }
        p.text = text;
        p.width = text.width; p.height = text.height;
      } else if (objectType >= 5 && objectType <= 7) {
        r.u32();
        const c = {
          width: r.u16(), height: r.u16(), player: r.u16(), displayType: r.u16(), flags: r.u16(),
          font: 0, frames: null, shape: null,
        };
        c.inverse = (c.flags & 0x100) !== 0;
        if (c.displayType === 1 || c.displayType === 4) {
          const n = r.u16();
          c.frames = [];
          for (let i = 0; i < n; i++) c.frames.push(r.u16());
        } else if (c.displayType === 2 || c.displayType === 3) {
          c.shape = readShape(r);
        }
        c.displayTypeName = ['Hidden', 'Numbers', 'VerticalBar', 'HorizontalBar', 'Animation'][c.displayType] ?? String(c.displayType);
        p.counters = c;
        p.width = c.width; p.height = c.height;
      } else if (objectType === 8) {
        p.rtf = readRtfObject(r);
        p.width = p.rtf.width; p.height = p.rtf.height;
      } else if (objectType === 9) {
        r.u32();
        p.subApplication = { width: r.i16(), height: r.i16(), raw: r.bytesCopy(Math.min(r.remaining(), 400)) };
      }
    }
  } catch { /* */ }
  try {
    if (extOff > 0) {
      r.seek(extOff);
      const extSize = r.i16();
      r.i16();
      r.i16(); // old flags
      const extVersion = r.i16();
      const n = Math.max(0, Math.min(extSize - 8, r.remaining()));
      p.extension = { version: extVersion, id: 0, private: 0, data: r.bytesCopy(n) };
    }
  } catch { /* */ }
  return p;
}

function readObject(chunks) {
  const item = {
    handle: -1, objectType: -1, name: '', flags: {}, inkEffect: 0, inkEffectValue: 0,
    transparent: false, antialias: false, properties: null,
  };
  let props = null;
  for (const c of chunks) {
    const d = chunkData(c);
    if (!d) continue;
    const r = new ByteReader(d);
    if (c.id === 0x4444) {
      item.handle = r.i16();
      item.objectType = r.i16();
      item.flags = bits(['LoadOnCall', 'Discardable', 'Global'], r.u16());
      r.skip(2);
      const ink = r.u32();
      const param = r.remaining() >= 4 ? r.u32() : 0;
      item.inkEffect = ink & 0xffff;
      item.transparent = (ink & (1 << 28)) !== 0;
      item.antialias = (ink & (1 << 29)) !== 0;
      item.inkEffectValue = (ink & 0xff) === 1 ? param & 0xff : param;
    } else if (c.id === 0x4445) {
      item.name = cstr(r);
    } else if (c.id === 0x4446) {
      props = d;
    }
  }
  if (props) {
    const r = new ByteReader(props);
    try {
      if (item.objectType === 0) {
        r.i32();
        item.properties = { kind: 'quickBackdrop', obstacleType: r.i16(), collisionMode: r.i16(), width: r.u16(), height: r.u16(), shape: readShape(r) };
      } else if (item.objectType === 1) {
        r.i32();
        item.properties = { kind: 'backdrop', obstacleType: r.i16(), collisionMode: r.i16(), image: r.i16() };
      } else {
        item.properties = readCommon(props, item.objectType);
      }
    } catch (e) {
      item.properties = item.properties || { kind: 'broken', error: e.message };
    }
  }
  return item;
}

function readObjectBank(d) {
  const items = new Map();
  if (!d || d.length < 4) return items;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const count = dv.getUint32(0, true);
  let o = 4;
  for (let i = 0; i < count && o + 8 <= d.length; i++) {
    const chunks = [];
    while (o + 8 <= d.length) {
      const id = dv.getUint16(o, true);
      const flag = dv.getUint16(o + 2, true);
      const size = dv.getUint32(o + 4, true);
      chunks.push({ id, flag, raw: d.subarray(o + 8, o + 8 + size) });
      o += 8 + size;
      if (id === 0x7f7f) break;
    }
    const item = readObject(chunks);
    if (item.handle >= 0) items.set(item.handle, item);
  }
  // backdrop sizes come from their image (filled in later)
  return items;
}

// ----------------------------------------------------------------- banks

// 256-color images hold indices into the palette of the frame that shows
// them. Frames can have palettes of their own (Splinter Source: logo frame
// and game; JonnyRPG: four): the images of such a frame are a second set,
// decoded when used.
const palettePixels = new WeakMap(); // image -> index data
const samePalette = (a, b) => a === b || (!!a && !!b && a.length === b.length && a.every((c, i) => c.r === b[i].r && c.g === b[i].g && c.b === b[i].b));

function paletteImages(gd, first) {
  if (!first || gd.frames.every((f) => !f.palette || samePalette(f.palette, first))) return;
  const sets = [{ palette: first, images: gd.images }];
  gd.imagesOf = (frame) => {
    const palette = frame?.palette || first;
    let set = sets.find((s) => samePalette(s.palette, palette));
    if (!set) {
      const images = new Map();
      for (const [handle, img] of sets[0].images) {
        const pix = palettePixels.get(img);
        if (!pix) { images.set(handle, img); continue; }
        const { r, g, b } = palette[0];
        const own = { ...img, transparent: { r, g, b } };
        let rgba = null;
        Object.defineProperty(own, 'rgba', {
          enumerable: true, configurable: true,
          get: () => (rgba ??= decodeToRGBA(pix, img.width, img.height, img.gfxMode, img.flags, own.transparent, palette)),
        });
        images.set(handle, own);
      }
      sets.push(set = { palette, images });
    }
    return set.images;
  };
}

function readImages(d, palette) {
  const images = new Map();
  if (!d || d.length < 4) return images;
  const r = new ByteReader(d);
  const count = r.u32();
  for (let i = 0; i < count && r.remaining() > 8; i++) {
    let it;
    try { it = readBankItem(r); } catch { break; }
    try {
      const ir = new ByteReader(it.data);
      ir.u16(); // checksum
      ir.u32(); // references
      const size = ir.u32();
      const width = ir.i16();
      const height = ir.i16();
      const gfxMode = ir.byte();
      const flags = decodeFlags(ir.byte());
      const img = {
        handle: it.handle, width, height, gfxMode, flags,
        hotspotX: ir.i16(), hotspotY: ir.i16(), actionX: ir.i16(), actionY: ir.i16(),
        transparent: { r: 0, g: 0, b: 0 }, rgba: null,
      };
      const pix = ir.bytes(Math.min(size, ir.remaining()));
      if (gfxMode === 3 || gfxMode === 2) {
        const c0 = palette?.[0];
        if (c0) img.transparent = { r: c0.r, g: c0.g, b: c0.b };
      }
      img.rgba = decodeToRGBA(pix, width, height, gfxMode, flags, img.transparent, palette);
      if (gfxMode === 3) palettePixels.set(img, pix);
      images.set(it.handle, img);
    } catch { /* skip broken image */ }
  }
  return images;
}

function readFonts(d) {
  const fonts = new Map();
  if (!d || d.length < 4) return fonts;
  const r = new ByteReader(d);
  const count = r.u32();
  for (let i = 0; i < count && r.remaining() > 8; i++) {
    let it;
    try { it = readBankItem(r); } catch { break; }
    try {
      // Eintrag: u16 Prüfsumme, i32 Referenzen, 8 Bytes, dann die Schrift als
      // 16-Bit-LOGFONT (wie in TGF/Click & Create: i16 Höhe, Breite,
      // Escapement, Orientation, Gewicht; je ein Byte kursiv, unterstrichen,
      // durchgestrichen, Zeichensatz, 3 x Präzision/Qualität, Pitch; Name mit
      // 32 Zeichen ab Byte 32). Alle MMF-1.x-Dateien des Korpus sind so
      // gebaut; ein 32-Bit-LOGFONT (Gewicht als i32 ab Byte 30) wird am
      // gültigen Gewicht erkannt.
      const d = it.data;
      const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
      const B = 14;
      const w32 = d.length >= B + 60 ? dv.getInt32(B + 16, true) : -1;
      const wide = w32 >= 0 && w32 <= 1000 && w32 % 100 === 0;
      const f = wide
        ? { height: dv.getInt32(B, true), width: dv.getInt32(B + 4, true), weight: w32 || 400,
          italic: d[B + 20], underline: d[B + 21], strikeOut: d[B + 22], charSet: d[B + 23] }
        : { height: dv.getInt16(B, true), width: dv.getInt16(B + 2, true), weight: dv.getInt16(B + 8, true) || 400,
          italic: d[B + 10], underline: d[B + 11], strikeOut: d[B + 12], charSet: d[B + 13] };
      const fr = new ByteReader(d);
      fr.skip(B + (wide ? 28 : 18));
      f.faceName = fr.ascii(32).replace(/\0[\s\S]*$/, '').trim() || 'Arial';
      fonts.set(it.handle, f);
    } catch { /* */ }
  }
  return fonts;
}

function makeWav(fmt, pcm) {
  const out = new Uint8Array(44 + pcm.length);
  const dv = new DataView(out.buffer);
  const put = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  put(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length, true); put(8, 'WAVE');
  put(12, 'fmt '); dv.setUint32(16, 16, true);
  dv.setUint16(20, fmt.formatTag, true); dv.setUint16(22, fmt.channels, true);
  dv.setUint32(24, fmt.sampleRate, true); dv.setUint32(28, fmt.byteRate, true);
  dv.setUint16(32, fmt.blockAlign, true); dv.setUint16(34, fmt.bitsPerSample, true);
  put(36, 'data'); dv.setUint32(40, pcm.length, true); out.set(pcm, 44);
  return out;
}

// anaconda soundbank.py OldSound
function readSounds(d) {
  const out = [];
  if (!d || d.length < 4) return out;
  const r = new ByteReader(d);
  const count = r.u32();
  for (let i = 0; i < count && r.remaining() > 8; i++) {
    let it;
    try { it = readBankItem(r); } catch { break; }
    try {
      const sr = new ByteReader(it.data);
      sr.u16(); sr.u32(); sr.u32();
      const flags = sr.u32();
      sr.i32();
      const nameLen = sr.u32();
      const name = sr.ascii(nameLen).replace(/\0.*$/, '');
      const fmt = {
        formatTag: sr.u16(), channels: sr.u16(), sampleRate: sr.u32(), byteRate: sr.u32(),
        blockAlign: sr.u16(), bitsPerSample: sr.u16(),
      };
      sr.u16();
      const n = sr.u32();
      const pcm = sr.bytesCopy(Math.min(n, sr.remaining()));
      out.push({ handle: it.handle, name, flags, flagsDecoded: {}, data: makeWav(fmt, pcm), format: fmt });
    } catch { /* */ }
  }
  return out;
}

// MMF 1.x music items: u16 checksum, u32 refs, u32 size, u32 flags,
// i32 reserved, u32 nameLength, name, MIDI data.
function readMusic(d) {
  const out = [];
  if (!d || d.length < 4) return out;
  const r = new ByteReader(d);
  const count = r.u32();
  for (let i = 0; i < count && r.remaining() > 8; i++) {
    let it;
    try { it = readBankItem(r); } catch { break; }
    const u = it.data;
    let start = u.indexOf(0x4d);
    while (start >= 0 && !(u[start + 1] === 0x54 && u[start + 2] === 0x68 && u[start + 3] === 0x64)) start = u.indexOf(0x4d, start + 1);
    const mr = new ByteReader(u);
    let name = '';
    try {
      mr.u16(); mr.u32(); mr.u32(); mr.u32(); mr.i32();
      const nl = mr.u32();
      if (nl < 260) name = mr.ascii(nl).replace(/\0.*$/, '');
    } catch { /* */ }
    out.push({ handle: it.handle, name, flags: 0, data: start >= 0 ? u.slice(start) : u.slice(mr.tell()) });
  }
  return out;
}

// 1.0 module table 0x2228: u16 count, u16 slots, entries u16 size,
// u16 slot, u32 stamp, filename (type = 32 + slot).
// 1.5 list 0x2234: u16 count, u16 high-water, entries u16 size, u16 slot,
// u32 stamp, 8 bytes, filename, subtype.
export function readExtensions(d10, d15) {
  const list = [];
  if (d15 && d15.length >= 4) {
    const r = new ByteReader(d15);
    const count = r.u16();
    r.u16();
    for (let i = 0; i < count && r.remaining() > 16; i++) {
      const start = r.tell();
      const size = r.u16();
      const slot = r.u16();
      r.u32();
      r.skip(8);
      const file = cstr(r);
      const subType = cstr(r);
      list[slot] = { handle: slot, file, name: file.replace(/\.[^.]*$/, ''), subType };
      if (size < 16) break;
      r.seek(start + size);
    }
    return list;
  }
  if (d10 && d10.length >= 4) {
    const r = new ByteReader(d10);
    const count = r.u16();
    r.u16();
    for (let i = 0; i < count && r.remaining() > 8; i++) {
      const start = r.tell();
      const size = r.u16();
      const slot = r.u16();
      r.u32();
      const file = cstr(r);
      list[slot] = { handle: slot, file, name: file.replace(/\.[^.]*$/, ''), subType: '' };
      if (size < 8) break;
      r.seek(start + size);
    }
  }
  return list;
}

// ------------------------------------------------------------------ main

export function parseMmf1(u8) {
  const at = u8[0] === 0x50 && u8[1] === 0x41 ? 0 : findMmf1Package(u8);
  if (at < 0) throw tError('mmf1: ', 'fmt.mmf1NoPack');
  const product = u8[at + 4];
  const chunks = walkChunks(u8, at + 16, u8.length);
  const top = [];
  for (const c of chunks) { top.push(c); if (c.id === 0x7f7f) break; }
  const first = (id) => top.find((c) => c.id === id);
  const data = (id) => { const c = first(id); return c ? chunkData(c) : null; };
  const str = (id) => { const d = data(id); return d ? new ByteReader(d).ascii() : ''; };

  const gd = {
    isOld: 'mmf1',
    oldFormat: { family: 'mmf1', product, label: product === 1 ? 'Multimedia Fusion 1.5' : 'Multimedia Fusion 1.0/1.2' },
    unicode: false, productBuild: 0, twoFivePlus: false,
    name: str(0x2224), author: str(0x2225), copyright: '',
    header: null,
    globalValues: { items: [] }, globalStrings: { items: [] },
    frameItems: new Map(), frames: [], frameHandles: null,
    images: new Map(), sounds: [], music: [], fontBank: new Map(), fonts: [],
    extensions: [], warnings: [],
  };

  // App header (anaconda onepointfive AppHeader)
  const h = data(0x2223);
  if (!h) throw tError('mmf1: ', 'fmt.mmf1NoHeader');
  {
    const r = new ByteReader(h);
    const flags = r.u16();
    const newFlags = r.u16();
    const mode = r.u16();
    r.u16();
    const header = {
      flags: { value: flags }, newFlags: { value: newFlags }, mode,
      windowWidth: r.u16(), windowHeight: r.u16(),
      // MMF 1.0/1.2 store score/lives plainly (KlikBack MMF1 spec 2.1;
      // every 1.0/1.2 game of the corpus: 0 / 3), anaconda reads 1.5 as
      // complemented like Fusion 2: a "negative" raw value is complemented
      initialScore: oldStartValue(r.u32()),
      initialLives: oldStartValue(r.u32()),
      controls: [],
    };
    for (let i = 0; i < 4; i++) header.controls.push({ controlType: r.i16(), keys: null });
    for (const c of header.controls) {
      c.keys = { up: r.i16(), down: r.i16(), left: r.i16(), right: r.i16(), button1: r.i16(), button2: r.i16(), button3: 32, button4: 13 };
    }
    header.borderColor = r.color();
    header.numberOfFrames = r.u32();
    header.frameRate = 50;
    gd.header = header;
  }
  const gv = data(0x2232);
  if (gv && gv.length >= 2) {
    const r = new ByteReader(gv);
    const n = r.u16();
    for (let i = 0; i < n && r.remaining() >= 4; i++) gd.globalValues.items.push(r.i32());
  }
  gd.extensions = readExtensions(data(0x2228), data(0x2234));
  // Win32-Menüvorlage (menu.js). Ohne Menü-Chunk zeigt die Laufzeit ihr
  // Standardmenü, wenn der Kopf "Menüleiste" (0x100) setzt und nicht "Menü
  // verbergen" (0x80) - am Original: Lazer Lounge (Flags 0xA100, kein Chunk
  // 0x2226) startet mit "Application / Options / Help" wie Click & Create
  gd.menuData = data(0x2226) || ((gd.header.flags.value & 0x100) ? defaultMenuData('mmf1') : null);
  const fh = data(0x222b);
  if (fh) {
    const r = new ByteReader(fh);
    gd.frameHandles = [];
    while (r.remaining() >= 2) gd.frameHandles.push(r.u16());
  }

  const frameChunks = top.filter((c) => c.id === 0x3333);
  let firstPalette = null;
  const frames = frameChunks.map((fc, fi) => {
    const sub = walkChunks(fc.raw, 0, fc.raw.length, false);
    const sdata = (id) => { const c = sub.find((x) => x.id === id); return c ? chunkData(c) : null; };
    const frame = {
      name: '', width: 0, height: 0, background: { r: 0, g: 0, b: 0 }, flags: {},
      palette: null, layers: [], instances: [], eventsData: null, parsedEvents: null,
    };
    const fhd = sdata(0x3334);
    if (fhd) {
      const r = new ByteReader(fhd);
      frame.width = r.u16(); frame.height = r.u16();
      const c = r.color();
      frame.background = { r: c.r, g: c.g, b: c.b };
      frame.flags = { value: r.u16() };
    }
    const nm = sdata(0x3335);
    frame.name = nm ? new ByteReader(nm).ascii() : `Frame ${fi + 1}`;
    frame.palette = readPalette(sdata(0x3337));
    firstPalette ||= frame.palette;
    const inst = sdata(0x3338);
    if (inst) {
      const r = new ByteReader(inst);
      const n = r.u32();
      for (let i = 0; i < n && r.remaining() >= 12; i++) {
        const handle = r.u16(), objectInfo = r.u16(), x = r.i16(), y = r.i16(), parentType = r.i16(), parentHandle = r.i16();
        frame.instances.push({ handle, objectInfo, x, y, parentType, parentHandle, layer: 0 });
      }
    }
    // transitions (fade in 0x333B, fade out 0x333C; 0x3339/0x333A are the
    // same chunks of earlier builds): module, name, duration in ms, flags,
    // colour, module file - the layout of Fusion 2 (loaders/frame.js). In
    // the corpus: Ultimate Computer Program frame 1 (out), the MMF runtime
    // demo frames 1 (out) and 2 (in).
    for (const [key, ids] of [['fadeIn', [0x333b, 0x3339]], ['fadeOut', [0x333c, 0x333a]]]) {
      const td = sdata(ids[0]) || sdata(ids[1]);
      if (!td) continue;
      try { frame[key] = readTransition(new ByteReader(td), { unicode: false }); } catch (e) {
        gd.warnings.push(`Frame ${fi + 1} ${key}: ${e.message}`);
      }
    }
    const ev = sdata(0x333d);
    if (ev) {
      try {
        frame.parsedEvents = convertOldEvents(ev, { flavor: 'mmf1' });
      } catch (e) {
        gd.warnings.push(`Frame ${fi + 1} Events: ${e.message}`);
      }
    }
    return frame;
  });
  gd.frames = frames;
  gd.frameItems = readObjectBank(data(0x2229));
  gd.images = readImages(data(0x6666), firstPalette);
  paletteImages(gd, firstPalette);
  gd.fontBank = readFonts(data(0x6667));
  gd.sounds = readSounds(data(0x6668));
  gd.music = readMusic(data(0x6669));
  for (const item of gd.frameItems.values()) {
    const p = item.properties;
    if (item.objectType >= 32 && p?.extension) {
      p.extension.data = convertOldExtensionData(gd.extensions[item.objectType - 32]?.name, p.extension.data, 'mmf1');
    }
    if (item.objectType === 1 && p) {
      const img = gd.images.get(p.image);
      p.width = img?.width || 0; p.height = img?.height || 0;
    }
  }
  if (!gd.frames.length) throw tError('mmf1: ', 'fmt.noFrames');
  const bits = screenBits(gd.header.mode, !!(gd.header.flags.value & 0x0800), exeBuild(u8));
  if (bits) {
    gameToScreen(gd, bits);
    for (const img of gd.images.values()) if (img.rgba) imageToScreen(img.rgba, bits);
  }
  return gd;
}
