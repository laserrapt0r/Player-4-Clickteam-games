// Reader for Clickteam Fusion 2.5 source files (.mfa, magic 'MFU2').
//
// Ported from CTFAK 2.0 (Core/CTFAK.Core/MFA/*, FileReaders/MFAFileReader.cs)
// with cross-checks against mmfparser's mfa.py conventions. Targets the
// CF2.5 build-292-era files produced by the KNP->CF2.5 conversion pipeline.
//
// Produces the same logical model as the exe (PAME/PAMU) path:
//   { name, author, description, path, windowWidth, windowHeight, borderColor,
//     displayFlags, graphicsMode, images: Map<handle,image>, sounds, music,
//     fonts, frames: [...], frameItems: Map<handle,item>, ... }
//
// Layout notes vs the exe format (relevant for a shared runtime):
// - Everything is stored uncompressed except per-image pixel data (zlib when
//   the LZX flag is set) and music items (zlib). No chunk stream, no cipher.
// - Strings are "16-bit len + 16-bit flags" prefixed; flag 0x8000 = UTF-16LE.
// - Image handles are NOT decremented (the exe path subtracts 1 for
//   build >= 284); MFA-internal references (icons, animation frames,
//   backdrop handles, counter images) use the MFA handles and are
//   self-consistent.
// - Sound handles: stored value minus 1 (CTFAK applies the same -1 on the
//   exe path, so the two models line up).
// - Frame items live inside each frame (the exe keeps one global Frame
//   Items chunk); we aggregate them into `frameItems` for parity.
// - Events use the same group/condition/action/parameter binary layout as
//   the exe 'Evts' data, but the group header keeps the pre-284 8-byte form
//   (isRestricted/restrictCpt/identifier/undo as int16) even on new builds
//   ("evtV2" difference). The surrounding container is tag-based
//   (Evts/Rems/EvOb/EvCs/EvEd/EvTs/EvLs/E2Ts/!DNE), not 'ER>>'.

import { ByteReader } from './bytereader.js';
import { inflateZlib } from './inflate.js';

// ---------------------------------------------------------------- helpers

// MFA length-prefixed string: u16 length (chars), u16 flags (0x8000 = wide).
function autoString(r) {
  const len = r.u16();
  const flags = r.u16();
  if (flags & 0x8000) return r.wide(len);
  return r.ascii(len);
}

function checkCount(n, what, max = 1000000) {
  if (n < 0 || n > max) throw new Error(`mfa: implausible ${what} count ${n}`);
  return n;
}

// ------------------------------------------------------------- value lists

function readValueList(r) {
  const count = checkCount(r.i32(), 'value-list');
  const items = [];
  for (let i = 0; i < count; i++) {
    const name = autoString(r);
    const type = r.i32();
    let value = null;
    if (type === 2) value = autoString(r); // string
    else if (type === 0) value = r.i32(); // int
    else if (type === 1) value = r.f32(); // float
    items.push({ name, type, value });
  }
  return items;
}

// ------------------------------------------------------------------ banks

// FontBank (id 'ATNF'), uncompressed in MFA.
function readFontBank(r) {
  const count = checkCount(r.i32(), 'font');
  const items = [];
  for (let i = 0; i < count; i++) {
    const handle = r.u32();
    const checksum = r.i32();
    const references = r.i32();
    r.i32(); // size (unused, LogFont is fixed layout)
    const logFont = {
      height: r.i32(),
      width: r.i32(),
      escapement: r.i32(),
      orientation: r.i32(),
      weight: r.i32(),
      italic: r.byte(),
      underline: r.byte(),
      strikeOut: r.byte(),
      charSet: r.byte(),
      outPrecision: r.byte(),
      clipPrecision: r.byte(),
      quality: r.byte(),
      pitchAndFamily: r.byte(),
      faceName: r.wide(32).replace(/\0.*$/, ''),
    };
    items.push({ handle, checksum, references, logFont });
  }
  return items;
}

// SoundBank (id 'APMS'), uncompressed in MFA.
function readSoundBank(r) {
  const count = checkCount(r.i32(), 'sound');
  const items = [];
  for (let i = 0; i < count; i++) {
    const handle = r.u32() - 1; // matches CTFAK/exe-path convention
    const checksum = r.i32();
    const references = r.u32();
    const size = r.i32();
    const flags = r.byte();
    r.skip(3);
    r.i32(); // reserved
    const nameLen = r.i32();
    const block = r.sub(size);
    const name = block.wide(nameLen).replace(/\0+$/, '');
    let data;
    if (flags === 33) {
      // "external/ondemand" style: name is part of the data
      block.seek(0);
      data = block.bytesCopy(block.remaining());
    } else {
      data = block.bytesCopy(block.remaining());
    }
    items.push({ handle, checksum, references, flags, name, data });
  }
  return items;
}

// MusicBank (id 'ASUM'). Uncompressed in MFA, same record layout as sounds
// (empirical, build 292; CTFAK's zlib-based MusicFile.Read is the exe-path
// layout and does not match real MFA files).
function readMusicBank(r) {
  const count = checkCount(r.i32(), 'music');
  const items = [];
  for (let i = 0; i < count; i++) {
    const handle = r.i32();
    const checksum = r.i32();
    const references = r.i32();
    const size = r.i32();
    const flags = r.u32();
    r.i32(); // reserved
    const nameLen = r.i32();
    const block = r.sub(size);
    const name = block.wide(nameLen).replace(/\0+$/, '');
    const data = block.bytesCopy(block.remaining());
    items.push({ handle, checksum, references, flags, name, data });
  }
  return items;
}

// AGMI image bank ('AGMI'): used for both the icon bank and the image bank.
function readImageBank(r) {
  const graphicMode = r.i32();
  const paletteVersion = r.i16();
  const paletteEntries = r.i16();
  const palette = [];
  for (let i = 0; i < paletteEntries; i++) palette.push(r.color());
  const count = checkCount(r.i32(), 'image');
  const items = new Map();
  for (let i = 0; i < count; i++) {
    const img = readImageItem(r);
    if (!items.has(img.handle)) items.set(img.handle, img);
  }
  return { graphicMode, paletteVersion, palette, items };
}

// One MFA image item (FusionImage with IsMFA=true, standard image format):
//   i32 handle, i32 checksum, i32 references, i32 dataSize,
//   then a (dataSize + 20)-byte record:
//     i16 width, i16 height, u8 graphicMode, u8 flags, i16 pad,
//     i16 hotspotX, i16 hotspotY, i16 actionX, i16 actionY, color transparent,
//     followed by pixel data (if flags.LZX: i32 decompSize + zlib stream).
function readImageItem(r) {
  const handle = r.i32(); // NOT decremented in MFA files
  const checksum = r.i32();
  const references = r.i32();
  const dataSize = r.i32();
  checkCount(dataSize, 'image data byte', 0x10000000);
  const d = r.sub(dataSize + 20); // bounded: bad pixel data can't desync the bank
  const width = d.i16();
  const height = d.i16();
  const graphicMode = d.byte();
  const flagByte = d.byte();
  const flags = {
    rle: !!(flagByte & 0x01),
    rlew: !!(flagByte & 0x02),
    rlet: !!(flagByte & 0x04),
    lzx: !!(flagByte & 0x08),
    alpha: !!(flagByte & 0x10),
    ace: !!(flagByte & 0x20),
    mac: !!(flagByte & 0x40),
    rgba: !!(flagByte & 0x80),
  };
  d.i16(); // padding
  const hotspotX = d.i16();
  const hotspotY = d.i16();
  const actionX = d.i16();
  const actionY = d.i16();
  const transparent = d.color();
  let data = null;
  let decodeError = null;
  try {
    if (flags.lzx) {
      const decompSize = d.i32();
      data = inflateZlib(d.bytes(d.remaining()), decompSize);
    } else {
      data = d.bytesCopy(Math.min(dataSize, d.remaining()));
    }
  } catch (e) {
    decodeError = String(e.message || e);
  }
  const img = {
    handle, checksum, references, width, height,
    graphicMode, flags, hotspotX, hotspotY, actionX, actionY,
    transparent, data,
  };
  if (decodeError) img.decodeError = decodeError;
  return img;
}

// Decode a parsed image item to tightly-packed RGBA8888 (width*height*4).
// Supports the standard Windows graphic modes: 3 (8-bit paletted, needs the
// bank/frame `palette` argument), 4 (24-bit BGR rows padded to even pixel
// count, optional trailing 8-bit alpha rows padded to 4 bytes), 6 (RGB555)
// and 7 (RGB565). Returns null when the mode is unsupported or the pixel
// data is missing/short.
export function decodeImageRGBA(img, palette = null) {
  const { width, height, data } = img;
  if (!data || width <= 0 || height <= 0) return null;
  const out = new Uint8Array(width * height * 4);
  const t = img.transparent || { r: 0, g: 0, b: 0 };
  const useMask = !img.flags.alpha;

  if (img.graphicMode === 3) { // 8bpp paletted
    if (!palette || palette.length === 0) return null;
    const pad = width % 2; // rows padded to an even byte count
    const rowBytes = width + pad;
    if (data.length < rowBytes * height) return null;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const c = palette[data[y * rowBytes + x]] || t;
        const o = (y * width + x) * 4;
        out[o] = c.r; out[o + 1] = c.g; out[o + 2] = c.b;
        out[o + 3] = useMask && c.r === t.r && c.g === t.g && c.b === t.b ? 0 : 255;
      }
    }
    if (img.flags.alpha) {
      const aPad = (4 - (width % 4)) % 4;
      let ap = rowBytes * height;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          out[(y * width + x) * 4 + 3] = data[ap++] ?? 255;
        }
        ap += aPad;
      }
    }
    return out;
  }

  if (img.graphicMode === 4) {
    const pad = width % 2 === 1 ? 1 : 0; // pixels
    const rowBytes = (width + pad) * 3;
    if (data.length < rowBytes * height) return null;
    let p = 0;
    for (let y = 0; y < height; y++) {
      p = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        const b = data[p], g = data[p + 1], rr = data[p + 2];
        out[o] = rr; out[o + 1] = g; out[o + 2] = b;
        out[o + 3] = useMask && rr === t.r && g === t.g && b === t.b ? 0 : 255;
        p += 3;
      }
    }
    if (img.flags.alpha) {
      const aPad = (4 - (width % 4)) % 4;
      let ap = rowBytes * height;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          out[(y * width + x) * 4 + 3] = data[ap++] ?? 255;
        }
        ap += aPad;
      }
    }
    return out;
  }

  if (img.graphicMode === 6 || img.graphicMode === 7) {
    const is15 = img.graphicMode === 6;
    if (data.length < width * height * 2) return null;
    let p = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = data[p] | (data[p + 1] << 8);
        p += 2;
        let rr, g, b;
        if (is15) {
          rr = ((v >> 10) & 0x1f) << 3;
          g = ((v >> 5) & 0x1f) << 3;
          b = (v & 0x1f) << 3;
        } else {
          rr = ((v >> 11) & 0x1f) << 3;
          g = ((v >> 5) & 0x3f) << 2;
          b = (v & 0x1f) << 3;
        }
        const o = (y * width + x) * 4;
        out[o] = rr; out[o + 1] = g; out[o + 2] = b;
        out[o + 3] = useMask && rr === t.r && g === t.g && b === t.b ? 0 : 255;
      }
    }
    return out;
  }

  return null; // unsupported mode (0-2, 5 android; 8 needs LZ4)
}

// ------------------------------------------------------------- MFA chunks

// Tiny tagged chunk list used at app level, frame level and object level:
// byte id (0 = end), i32 size, size bytes.
function readMfaChunks(r) {
  const chunks = [];
  for (;;) {
    const id = r.byte();
    if (id === 0) break;
    const size = r.i32();
    checkCount(size, 'mfa-chunk byte', 0x10000000);
    chunks.push({ id, data: r.bytesCopy(size) });
  }
  return chunks;
}

// ------------------------------------------------------------ transitions

function readTransition(r) {
  return {
    module: autoString(r),
    name: autoString(r),
    id: r.ascii(4),
    transitionId: r.ascii(4),
    duration: r.i32(),
    flags: r.i32(),
    color: r.color(),
    parameterData: r.bytesCopy(r.i32()),
  };
}

// -------------------------------------------------------------- movements

const MOVEMENT_TYPES = {
  0: 'static', 1: 'mouse', 2: 'race', 3: 'eightDirections',
  4: 'ball', 5: 'path', 9: 'platform', 14: 'extension',
};

function decodeMovementDetail(type, d) {
  switch (type) {
    case 1: return { x1: d.i16(), x2: d.i16(), y1: d.i16(), y2: d.i16() };
    case 2: return {
      speed: d.i16(), acceleration: d.i16(), deceleration: d.i16(),
      rotationSpeed: d.i16(), bounceFactor: d.i16(), angles: d.i16(),
      reverseEnabled: d.i16(),
    };
    case 3: return {
      speed: d.i16(), acceleration: d.i16(), deceleration: d.i16(),
      bounceFactor: d.i16(), directions: d.i32(),
    };
    case 4: return {
      speed: d.i16(), randomizer: d.i16(), angles: d.i16(),
      security: d.i16(), deceleration: d.i16(),
    };
    case 5: {
      const count = d.i16();
      const path = {
        minimumSpeed: d.i16(), maximumSpeed: d.i16(),
        loop: d.byte(), repositionAtEnd: d.byte(), reverseAtEnd: d.byte(),
        steps: [],
      };
      d.skip(1);
      for (let i = 0; i < count; i++) {
        const start = d.tell();
        const step = {
          flags: d.byte(), size: d.byte(), speed: d.byte(), direction: d.byte(),
          destinationX: d.i16(), destinationY: d.i16(),
          cosinus: d.i16(), sinus: d.i16(), length: d.i16(), pause: d.i16(),
        };
        // step.size is the full record size; extra bytes hold the step name
        d.seek(start + Math.max(16, step.size));
        path.steps.push(step);
      }
      return path;
    }
    case 9: return {
      speed: d.i16(), acceleration: d.i16(), deceleration: d.i16(),
      control: d.i16(), gravity: d.i16(), jumpStrength: d.i16(),
    };
    default: return null;
  }
}

function readMovements(r) {
  const count = checkCount(r.u32(), 'movement', 4096);
  const items = [];
  for (let i = 0; i < count; i++) {
    const name = autoString(r);
    const extension = autoString(r);
    const identifier = r.u32();
    const dataSize = r.i32();
    checkCount(dataSize, 'movement data byte', 0x1000000);
    const mv = { name, extension, identifier, type: 0, typeName: 'static' };
    if (extension.length > 0) {
      mv.type = 14;
      mv.typeName = 'extension';
      mv.data = r.bytesCopy(dataSize);
    } else {
      mv.player = r.u16();
      mv.type = r.u16();
      mv.typeName = MOVEMENT_TYPES[mv.type] || `unknown(${mv.type})`;
      mv.movingAtStart = r.byte();
      r.skip(3);
      mv.directionAtStart = r.i32();
      const raw = r.bytesCopy(dataSize - 12);
      mv.data = raw;
      try {
        mv.detail = decodeMovementDetail(mv.type, new ByteReader(raw));
      } catch {
        mv.detail = null;
      }
    }
    items.push(mv);
  }
  return items;
}

function readBehaviours(r) {
  const count = checkCount(r.i32(), 'behaviour', 4096);
  const items = [];
  for (let i = 0; i < count; i++) {
    const name = autoString(r);
    const data = r.bytesCopy(r.u32());
    items.push({ name, data });
  }
  return items;
}

// -------------------------------------------------------- object loaders

// Common part of every non-extension object ("ObjectLoader" in CTFAK).
function readCommonObject(r, obj) {
  obj.objectFlags = r.i32();
  obj.newObjectFlags = r.i32();
  obj.backgroundColor = r.color();
  const qualEnd = r.tell() + 2 * (8 + 1);
  obj.qualifiers = [];
  for (let i = 0; i < 8; i++) {
    const q = r.i16();
    if (q !== -1) obj.qualifiers.push(q);
  }
  r.seek(qualEnd);
  obj.values = readValueList(r);
  obj.strings = readValueList(r);
  obj.movements = readMovements(r);
  obj.behaviours = readBehaviours(r);
  // Fade in/out transitions. CTFAK blindly skips 2 bytes; we honor the
  // presence flags like the frame-level transitions.
  obj.fadeIn = r.byte() === 1 ? readTransition(r) : null;
  obj.fadeOut = r.byte() === 1 ? readTransition(r) : null;
}

// Optional animation block shared by actives and extensions.
function readAnimations(r) {
  if (r.byte() === 0) return null;
  const count = checkCount(r.u32(), 'animation', 65536);
  const animations = [];
  for (let i = 0; i < count; i++) {
    const name = autoString(r);
    const dirCount = checkCount(r.i32(), 'animation direction', 4096);
    const directions = [];
    for (let j = 0; j < dirCount; j++) {
      const dir = {
        index: r.i32(),
        minSpeed: r.i32(),
        maxSpeed: r.i32(),
        repeat: r.i32(),
        backTo: r.i32(),
        frames: [],
      };
      const frameCount = checkCount(r.i32(), 'animation frame', 65536);
      for (let k = 0; k < frameCount; k++) dir.frames.push(r.i32());
      directions.push(dir);
    }
    animations.push({ name, directions });
  }
  return animations;
}

function readImageListU32(r, what) {
  const count = checkCount(r.u32(), what, 65536);
  const images = [];
  for (let i = 0; i < count; i++) images.push(r.i32());
  return images;
}

// Score (5) and Lives (6) share the same layout (MFALives / mmfparser).
function readScoreLives(r, obj) {
  obj.player = r.u32();
  obj.images = readImageListU32(r, 'score/lives image');
  obj.displayType = r.i32();
  obj.countFlags = r.i32();
  obj.font = r.i32();
  obj.width = r.i32();
  obj.height = r.i32();
}

function readObjectLoader(r, obj) {
  const type = obj.objectType;

  if (type >= 32) {
    // Extension object
    readCommonObject(r, obj);
    obj.animations = readAnimations(r);
    obj.extensionType = r.i32();
    if (obj.extensionType === -1) {
      obj.extensionName = autoString(r);
      obj.filename = autoString(r);
      obj.magic = r.u32();
      obj.subType = autoString(r);
    }
    const blob = r.sub(r.u32());
    const dataSize = blob.i32() - 20;
    blob.skip(4);
    obj.extensionVersion = blob.i32();
    obj.extensionId = blob.i32();
    obj.extensionPrivate = blob.i32();
    obj.extensionData = dataSize > 0 ? blob.bytesCopy(dataSize) : new Uint8Array(0);
    return;
  }

  switch (type) {
    case 0: // Quick backdrop
      obj.obstacleType = r.u32();
      obj.collisionType = r.u32();
      obj.width = r.i32();
      obj.height = r.i32();
      obj.shape = r.i32();
      obj.borderSize = r.i32();
      obj.borderColor = r.color();
      obj.fillType = r.i32();
      obj.color1 = r.color();
      obj.color2 = r.color();
      obj.fillFlags = r.i32();
      obj.image = r.i32();
      return;
    case 1: // Backdrop
      obj.obstacleType = r.u32();
      obj.collisionType = r.u32();
      obj.image = r.i32();
      return;
    case 2: // Active
      readCommonObject(r, obj);
      obj.animations = readAnimations(r);
      return;
    case 3: { // Text
      readCommonObject(r, obj);
      obj.width = r.u32();
      obj.height = r.u32();
      obj.font = r.u32();
      obj.color = r.color();
      obj.textFlags = r.u32();
      r.u32(); // unknown
      const parCount = checkCount(r.u32(), 'paragraph', 65536);
      obj.paragraphs = [];
      for (let i = 0; i < parCount; i++) {
        obj.paragraphs.push({ value: autoString(r), flags: r.u32() });
      }
      return;
    }
    case 4: { // Question & Answer (KNP heritage; layout reversed empirically)
      readCommonObject(r, obj);
      obj.question = {
        width: r.u32(),
        height: r.u32(),
        font: r.u32(),
        color: r.color(),
        textFlags: r.u32(),
      };
      r.u32(); // unknown (1)
      const qCount = checkCount(r.u32(), 'question paragraph', 65536);
      obj.question.paragraphs = [];
      for (let i = 0; i < qCount; i++) {
        obj.question.paragraphs.push({ value: autoString(r), flags: r.u32() });
      }
      obj.answers = {
        font: r.u32(),
        color: r.color(),
        textFlags: r.u32(),
      };
      r.u32(); // unknown (1)
      const aCount = checkCount(r.u32(), 'answer paragraph', 65536);
      obj.answers.paragraphs = [];
      for (let i = 0; i < aCount; i++) {
        obj.answers.paragraphs.push({ value: autoString(r), flags: r.u32() });
      }
      return;
    }
    case 5: // Score
    case 6: // Lives
      readCommonObject(r, obj);
      readScoreLives(r, obj);
      return;
    case 7: // Counter
      readCommonObject(r, obj);
      obj.value = r.i32();
      obj.minimum = r.i32();
      obj.maximum = r.i32();
      obj.displayType = r.u32();
      obj.countFlags = r.u32();
      obj.color1 = r.color();
      obj.color2 = r.color();
      obj.verticalGradient = r.u32();
      obj.countType = r.i32();
      obj.width = r.i32();
      obj.height = r.i32();
      obj.images = readImageListU32(r, 'counter image');
      obj.font = r.u32();
      return;
    default:
      throw new Error(`mfa: unsupported frame-item object type ${type}`);
  }
}

// One frame item ("MFAObjectInfo").
function readFrameItem(r) {
  const obj = {
    objectType: r.i32(),
    handle: r.i32(),
    name: autoString(r),
    transparent: r.i32(),
    inkEffect: r.i32(),
    inkEffectParameter: r.u32(),
    antiAliasing: r.i32(),
    flags: r.i32(),
  };
  const iconType = r.i32();
  if (iconType !== 1) throw new Error(`mfa: unexpected icon type ${iconType} on "${obj.name}"`);
  obj.iconHandle = r.i32();
  obj.chunks = readMfaChunks(r);
  readObjectLoader(r, obj);
  return obj;
}

// ------------------------------------------------------------------ events

// Parameters keep their raw payload (bounded by their size field); simple
// int/short parameters also get a decoded `value`.
const SHORT_PARAM_CODES = new Set([3, 4, 10, 11, 12, 17, 26, 31, 43, 57, 58, 60, 61]);
const INT_PARAM_CODES = new Set([5, 25, 29, 34, 48, 56, 67, 70]);

function readEventParameter(r) {
  const start = r.tell();
  const size = r.i16();
  if (size < 4) throw new Error(`mfa: bad event parameter size ${size}`);
  const code = r.i16();
  const data = r.bytesCopy(size - 4);
  const param = { code, data };
  const d = new ByteReader(data);
  try {
    if (SHORT_PARAM_CODES.has(code) && data.length >= 2) param.value = d.i16();
    else if (INT_PARAM_CODES.has(code) && data.length >= 4) param.value = d.i32();
  } catch { /* leave raw */ }
  r.seek(start + size);
  return param;
}

function readEventCondition(r) {
  const start = r.tell();
  const size = r.u16();
  const item = {
    objectType: r.i16(),
    num: r.i16(),
    objectInfo: r.u16(),
    objectInfoList: r.i16(),
    flags: r.i8(),
    otherFlags: r.i8(),
  };
  const numParams = r.byte();
  item.defType = r.byte();
  item.identifier = r.i16();
  item.parameters = [];
  for (let i = 0; i < numParams; i++) item.parameters.push(readEventParameter(r));
  r.seek(start + size);
  return item;
}

function readEventAction(r) {
  const start = r.tell();
  const size = r.u16();
  const item = {
    objectType: r.i16(),
    num: r.i16(),
    objectInfo: r.u16(),
    objectInfoList: r.i16(),
    flags: r.i8(),
    otherFlags: r.i8(),
  };
  const numParams = r.byte();
  item.defType = r.byte();
  item.parameters = [];
  for (let i = 0; i < numParams; i++) item.parameters.push(readEventParameter(r));
  r.seek(start + size);
  return item;
}

// MFA event group: same as exe 'Evts' groups but always with the compact
// 8-byte header (i16 isRestricted/restrictCpt/identifier/undo).
function readEventGroup(r) {
  const start = r.tell();
  const rawSize = r.i16();
  const size = -rawSize;
  if (size <= 0) throw new Error(`mfa: bad event group size ${rawSize}`);
  const numConditions = r.byte();
  const numActions = r.byte();
  const group = {
    flags: r.u16(),
    isRestricted: r.i16(),
    restrictCpt: r.i16(),
    identifier: r.i16(),
    undo: r.i16(),
    conditions: [],
    actions: [],
  };
  for (let i = 0; i < numConditions; i++) group.conditions.push(readEventCondition(r));
  for (let i = 0; i < numActions; i++) group.actions.push(readEventAction(r));
  r.seek(start + size);
  return group;
}

// Tag-based event container ("MFAEvents"). Ends with '!DNE'.
function readEvents(r) {
  const events = {
    version: r.u16(),
    frameType: r.u16(),
    groups: [],
    objects: [],
    comments: [],
    objectTypes: [],
    objectHandles: [],
    objectFlags: [],
    folders: [],
    rawEvts: null,
  };
  for (;;) {
    const tag = r.ascii(4);
    if (tag === 'Evts') {
      const len = r.u32();
      const start = r.tell();
      events.rawEvts = r.u8.slice(start, start + len); // for later full decode
      const end = start + len;
      while (r.tell() < end) {
        events.groups.push(readEventGroup(r));
      }
      r.seek(end);
    } else if (tag === 'Rems') {
      // u32 comment count (CTFAK misreads this as a byte length), then
      // count x { u32 handle, string }.
      const count = checkCount(r.u32(), 'comment');
      for (let i = 0; i < count; i++) {
        events.comments.push({ handle: r.u32(), value: autoString(r) });
      }
    } else if (tag === 'EvOb') {
      const count = checkCount(r.u32(), 'event object');
      for (let i = 0; i < count; i++) {
        const o = {
          handle: r.u32(),
          objectType: r.u16(),
          itemType: r.u16(),
          name: autoString(r),
          typeName: autoString(r),
          flags: r.u16(),
        };
        if (o.objectType === 1) { // frame item
          o.itemHandle = r.u32();
          o.instanceHandle = r.u32();
        } else if (o.objectType === 2) { // shortcut
          o.code = r.ascii(4);
          if (o.code === 'OIC2') o.iconBuffer = autoString(r);
        } else if (o.objectType === 3) { // system
          o.systemQualifier = r.u16();
        }
        events.objects.push(o);
      }
    } else if (tag === 'EvCs') {
      r.i32();
      r.u16(); // conditionWidth
      r.u16(); // objectHeight
      r.skip(12);
    } else if (tag === 'EvEd') {
      let count = r.i16();
      let realCount = count;
      if (count === -1) realCount = r.i16();
      checkCount(realCount, 'event editor object');
      for (let i = 0; i < realCount; i++) events.objectTypes.push(r.u16());
      for (let i = 0; i < realCount; i++) events.objectHandles.push(r.u16());
      for (let i = 0; i < realCount; i++) events.objectFlags.push(r.u16());
      if (count === -1) {
        const folderCount = r.u16();
        for (let i = 0; i < folderCount; i++) events.folders.push(autoString(r));
      }
    } else if (tag === 'EvTs') {
      // Editor scroll/caret position (faithful to CTFAK's odd conditional)
      if (r.u16() !== 1) r.u32();
      r.u32(); r.u32(); r.u32(); r.u32();
    } else if (tag === 'EvLs') {
      if (r.u16() !== 1) r.u32();
      r.u32(); r.u32(); r.u32();
    } else if (tag === 'E2Ts') {
      r.skip(12);
    } else if (tag === '!DNE') {
      break;
    } else {
      throw new Error(`mfa: unknown event tag "${tag}" at ${r.tell() - 4}`);
    }
  }
  return events;
}

// ------------------------------------------------------------------ frames

const FRAME_FLAG_NAMES = [
  'grabDesktop', 'keepDisplay', 'backgroundCollisions', 'displayFrameTitle',
  'resizeToScreen', 'forceLoadOnCall', 'noDisplaySurface', 'screenSaverSetup',
  'timerBasedMovements', 'mochiAds', 'noGlobalEvents', 'unk1', 'dontInclude',
  'dontEraseBG', 'unk2', 'forceLoadOnCallIgnore',
];

function flagDict(value, names) {
  const out = { value };
  names.forEach((n, i) => { out[n] = !!(value & (1 << i)); });
  return out;
}

function readFrame(r) {
  const frame = {
    handle: r.i32(),
    name: autoString(r),
    width: r.i32(),
    height: r.i32(),
    background: r.color(),
  };
  frame.flags = flagDict(r.u32(), FRAME_FLAG_NAMES);
  frame.maxObjects = r.i32();
  // CTFAK reads "garbage i32 + length-prefixed password bytes" here, which
  // only works when the password is empty: the real layout is a password
  // autoString (empty = 4 bytes) followed by a sized editor blob
  // ('Ibs\0' + two ints, 12 bytes).
  frame.password = autoString(r);
  const editorBlobLen = r.i32();
  checkCount(editorBlobLen, 'frame editor blob byte', 0x100000);
  r.skip(editorBlobLen);
  frame.lastViewedX = r.i32();
  frame.lastViewedY = r.i32();
  frame.paletteSize = r.i32();
  frame.palette = [];
  for (let i = 0; i < 256; i++) frame.palette.push(r.color());
  frame.stampHandle = r.i32();
  frame.activeLayer = r.i32();
  const layerCount = checkCount(r.i32(), 'layer', 4096);
  frame.layers = [];
  for (let i = 0; i < layerCount; i++) {
    frame.layers.push({
      name: autoString(r),
      flags: r.i32(),
      xCoefficient: r.f32(),
      yCoefficient: r.f32(),
    });
  }
  frame.fadeIn = r.byte() === 1 ? readTransition(r) : null;
  frame.fadeOut = r.byte() === 1 ? readTransition(r) : null;

  // Frame items (objects)
  frame.items = [];
  frame.itemsError = null;
  const itemCount = checkCount(r.i32(), 'frame item');
  let itemsOk = true;
  for (let i = 0; i < itemCount; i++) {
    try {
      frame.items.push(readFrameItem(r));
    } catch (e) {
      frame.itemsError = `item ${i}/${itemCount}: ${e.message || e}`;
      itemsOk = false;
      break;
    }
  }
  frame.folders = [];
  frame.instances = [];
  frame.events = null;
  frame.chunks = null;
  if (!itemsOk) return frame; // stream position unknown; frame offsets recover the rest

  const folderCount = checkCount(r.i32(), 'item folder');
  for (let i = 0; i < folderCount; i++) {
    const header = r.u32();
    if (header === 0x70000004) {
      const folder = { name: autoString(r), items: [] };
      const n = checkCount(r.u32(), 'folder item');
      for (let j = 0; j < n; j++) folder.items.push(r.u32());
      frame.folders.push(folder);
    } else {
      // bare item "folder": single handle
      frame.folders.push({ name: null, items: [r.u32()] });
    }
  }

  const instanceCount = checkCount(r.i32(), 'instance');
  for (let i = 0; i < instanceCount; i++) {
    frame.instances.push({
      x: r.i32(),
      y: r.i32(),
      layer: r.u32(),
      handle: r.i32(),
      flags: r.i16(),
      instance: r.i16(),
      parentType: r.u32(),
      itemHandle: r.u32(),
      parentHandle: r.i32(),
    });
  }

  try {
    frame.events = readEvents(r);
  } catch (e) {
    frame.events = { error: String(e.message || e) };
    return frame; // can't trust position for the trailing chunk list
  }
  frame.chunks = readMfaChunks(r);
  return frame;
}

// --------------------------------------------------------------- top level

const DISPLAY_FLAG_NAMES = [
  'maximizedOnBoot', 'resizeDisplay', 'fullscreenAtStart', 'allowFullscreen',
  'heading', 'headingWhenMaximized', 'menuBar', 'menuOnBoot', 'noMinimize',
  'noMaximize', 'noThickFrame', 'noCenter', 'disableClose', 'hiddenAtStart',
  'mdi',
];

function expectBankId(r, id) {
  const got = r.ascii(4);
  if (got !== id) throw new Error(`mfa: expected bank id "${id}", got "${got}" at ${r.tell() - 4}`);
}

export function parseMfa(u8) {
  const r = new ByteReader(u8);
  const magic = r.ascii(4);
  if (magic !== 'MFU2') throw new Error(`mfa: unknown magic "${magic}" (expected MFU2)`);

  const mfa = { format: 'mfa' };
  mfa.mfaVersion = r.i16();
  mfa.mfaSubversion = r.i16();
  mfa.product = r.i32();
  mfa.buildVersion = r.i32();
  mfa.langId = r.i32();
  mfa.name = autoString(r);
  mfa.description = autoString(r);
  mfa.path = autoString(r);
  const stampLen = r.i32();
  checkCount(stampLen, 'stamp byte', 0x1000000);
  mfa.stamp = r.bytesCopy(stampLen);

  expectBankId(r, 'ATNF');
  mfa.fonts = readFontBank(r);
  expectBankId(r, 'APMS');
  mfa.sounds = readSoundBank(r);
  expectBankId(r, 'ASUM');
  mfa.music = readMusicBank(r);
  expectBankId(r, 'AGMI');
  const iconBank = readImageBank(r);
  expectBankId(r, 'AGMI');
  const imageBank = readImageBank(r);
  mfa.icons = iconBank.items;
  mfa.images = imageBank.items;
  mfa.imageBankInfo = { graphicMode: imageBank.graphicMode, palette: imageBank.palette };

  autoString(r); // name repeated
  mfa.author = autoString(r);
  autoString(r); // description repeated
  mfa.copyright = autoString(r);
  mfa.company = autoString(r);
  mfa.version = autoString(r);
  mfa.windowWidth = r.i32();
  mfa.windowHeight = r.i32();
  mfa.borderColor = r.color();
  mfa.displayFlags = flagDict(r.u32(), DISPLAY_FLAG_NAMES);
  mfa.graphicFlags = r.u32();
  mfa.helpFile = autoString(r);
  autoString(r); // unknown string (present since build 283)
  mfa.initialScore = r.i32();
  mfa.initialLives = r.i32();
  mfa.frameRate = r.i32();
  mfa.buildType = r.i32();
  mfa.buildPath = autoString(r);
  autoString(r); // unknown string 2
  mfa.commandLine = autoString(r);
  mfa.aboutBox = autoString(r);
  r.u32(); // zero

  // Binary files
  const binCount = checkCount(r.i32(), 'binary file');
  mfa.binaryFiles = [];
  for (let i = 0; i < binCount; i++) {
    const nameLen = r.i16();
    const name = r.wide(nameLen);
    const data = r.bytesCopy(r.i32());
    mfa.binaryFiles.push({ name, data });
  }

  // Player controls
  const controlCount = checkCount(r.i32(), 'control', 16);
  mfa.controls = [];
  for (let i = 0; i < controlCount; i++) {
    const controlType = r.i32();
    const keyCount = checkCount(r.i32(), 'control key', 64);
    const keys = [];
    for (let j = 0; j < keyCount; j++) keys.push(r.i32());
    mfa.controls.push({
      controlType,
      up: keys[0], down: keys[1], left: keys[2], right: keys[3],
      button1: keys[4], button2: keys[5], button3: keys[6], button4: keys[7],
      keys,
    });
  }

  // Menu (opaque, skipped by declared size)
  const menuSize = r.u32();
  checkCount(menuSize, 'menu byte', 0x1000000);
  mfa.menu = r.bytesCopy(menuSize);
  mfa.windowMenuIndex = r.i32();
  const miCount = checkCount(r.i32(), 'menu image');
  mfa.menuImages = new Map();
  for (let i = 0; i < miCount; i++) {
    const id = r.i32();
    mfa.menuImages.set(id, r.i32());
  }

  mfa.globalValues = readValueList(r);
  mfa.globalStrings = readValueList(r);
  const globalEventsLen = checkCount(r.i32(), 'global events byte', 0x1000000);
  mfa.globalEvents = r.bytesCopy(globalEventsLen);
  mfa.graphicsMode = r.i32();

  const icoCount = checkCount(r.i32(), 'icon image');
  mfa.iconImages = [];
  for (let i = 0; i < icoCount; i++) mfa.iconImages.push(r.i32());

  const qualCount = checkCount(r.i32(), 'custom qualifier');
  mfa.qualifiers = [];
  for (let i = 0; i < qualCount; i++) {
    const name = r.ascii(r.i32());
    const handle = r.i32();
    mfa.qualifiers.push({ name, handle });
  }

  const extCount = checkCount(r.i32(), 'extension');
  mfa.extensions = [];
  for (let i = 0; i < extCount; i++) {
    mfa.extensions.push({
      handle: r.i32(),
      name: autoString(r),
      filename: autoString(r),
      magic: r.i32(),
      subType: r.wide(r.i32()),
    });
  }

  // CF2.5 quirk (from CTFAK): two stray bytes before the frame offset table
  // whenever the next int is implausibly large as a frame count.
  if (r.peekI32() > 900) r.i16();

  const frameCount = checkCount(r.i32(), 'frame', 10000);
  const frameOffsets = [];
  for (let i = 0; i < frameCount; i++) frameOffsets.push(r.i32());
  const chunksOffset = r.i32();

  mfa.frames = [];
  for (const off of frameOffsets) {
    try {
      r.seek(off);
      mfa.frames.push(readFrame(r));
    } catch (e) {
      mfa.frames.push({ error: String(e.message || e), offset: off, items: [], instances: [] });
    }
  }

  try {
    r.seek(chunksOffset);
    mfa.chunks = readMfaChunks(r);
  } catch {
    mfa.chunks = [];
  }

  // Aggregate frame items into one map for exe-model parity
  // (handles are unique app-wide; shared objects repeat across frames).
  mfa.frameItems = new Map();
  for (const frame of mfa.frames) {
    for (const item of frame.items || []) {
      if (!mfa.frameItems.has(item.handle)) mfa.frameItems.set(item.handle, item);
    }
  }

  return mfa;
}
