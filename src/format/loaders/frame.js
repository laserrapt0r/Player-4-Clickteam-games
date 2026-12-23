// Frame chunk (id 13107) loader.
// The frame payload is itself a chunk list in the same id/flag/size format
// as the top-level game data; sub-chunks may be stored raw (flag 0) or
// zlib-compressed (flag 1). Frames in built games are never encrypted inside.
//
// Ported from CTFAK 2.0 (CCN/Chunks/Frame/Frame.cs, Transition.cs) with
// field meanings cross-checked against anaconda (mmfparser frame.py).
// Targets Fusion 2.5 builds (Settings.Old = false, F3 = false, not 2.5+).

import { ByteReader } from '../bytereader.js';
import { inflateZlib } from '../inflate.js';

export const FRAME_SUBCHUNK = {
  HEADER: 13108,
  NAME: 13109,
  PASSWORD: 13110,
  PALETTE: 13111,
  INSTANCES: 13112,
  FADE_IN_FRAME: 13113, // pre-CNC fade (old)
  FADE_OUT_FRAME: 13114,
  FADE_IN: 13115,
  FADE_OUT: 13116,
  EVENTS: 13117,
  LAYERS: 13121,
  VIRTUAL_RECT: 13122,
  RANDOM_SEED: 13124,
  LAYER_EFFECTS: 13125,
  OPTIONS: 13126,
  MOVEMENT_TIMER_BASE: 13127,
  EFFECTS: 13129,
  IPHONE_OPTIONS: 13130,
  LAST: 32639,
};

// Frame header flags. Bits 0-15 follow anaconda's FrameHeader BitDict
// (matching the original MMF2 SDK names); bits 18/19 come from CTFAK's
// extended list. Note: CTFAK places ResizeAtStart at bit 8 while anaconda
// places it at bit 7 (with DoNotCenter at 8) — anaconda's layout is used.
const FRAME_FLAG_NAMES = [
  'displayName',        // 0  (CTFAK: DisplayTitle)
  'grabDesktop',        // 1
  'keepDisplay',        // 2
  'fadeIn',             // 3
  'fadeOut',            // 4
  'totalCollisionMask', // 5  (CTFAK: HandleCollision)
  'password',           // 6
  'resizeAtStart',      // 7
  'doNotCenter',        // 8
  'forceLoadOnCall',    // 9
  'noSurface',          // 10
  'reserved1',          // 11
  'reserved2',          // 12
  'recordDemo',         // 13
  null,                 // 14
  'timedMovements',     // 15 (CTFAK: TimeMovements)
  null,                 // 16
  null,                 // 17
  'dontInclude',        // 18 (CTFAK)
  'dontEraseBG',        // 19 (CTFAK)
];

const LAYER_FLAG_NAMES = [
  'xCoefficient',        // 0
  'yCoefficient',        // 1
  'doNotSaveBackground', // 2
  null,                  // 3 wrap (obsolete)
  'visible',             // 4
  'wrapHorizontally',    // 5
  'wrapVertically',      // 6
  null, null, null, null,
  null, null, null, null, null,
  'redraw',              // 16
  'toHide',              // 17
  'toShow',              // 18
];

export const PARENT_TYPES = ['None', 'Frame', 'FrameItem', 'Qualifier'];

function bitDict(names, value) {
  const out = { value: value >>> 0 };
  for (let i = 0; i < names.length; i++) {
    if (names[i]) out[names[i]] = (value & (1 << i)) !== 0;
  }
  return out;
}

// Read one sub-chunk from the frame payload; returns {id, data} with data
// decoded to a plain Uint8Array, or null on the terminator/eof.
// Sub-chunks use the same flag scheme as top-level chunks: 0 = raw,
// 1 = compressed, 2 = encrypted, 3 = compressed+encrypted (the frame header
// and object instances of built 2.5 games use flag 3).
function readSubChunk(reader, settings) {
  if (reader.remaining() < 8) return null;
  const id = reader.i16();
  const flag = reader.i16();
  const size = reader.i32();
  const raw = reader.bytes(size);

  let data;
  switch (flag) {
    case 0: // not compressed
      data = raw;
      break;
    case 1: { // compressed: i32 decompressed size, i32 compressed size, zlib
      const r = new ByteReader(raw);
      const decompSize = r.i32();
      const compSize = r.i32();
      data = inflateZlib(r.bytes(compSize), decompSize);
      break;
    }
    case 2: // encrypted
      if (!settings.decryptor) throw new Error(`frame: sub-chunk ${id} is encrypted but no decryptor in settings`);
      data = settings.decryptor.transformChunk(raw.slice());
      break;
    case 3: // compressed + encrypted
      if (!settings.decryptor) throw new Error(`frame: sub-chunk ${id} is encrypted but no decryptor in settings`);
      data = settings.decryptor.decodeMode3(raw, id, settings.build ?? 0);
      break;
    default:
      throw new Error(`frame: unsupported sub-chunk flag ${flag} (chunk ${id})`);
  }
  return { id, flag, data };
}

// ObjectInstance record (Fusion 2.x layout, Settings.Old/F3 = false):
//   u16 handle, u16 objectInfo, i32 x, i32 y,
//   i16 parentType, i16 parentHandle, i16 layer, i16 instance  (20 bytes)
function readObjectInstance(r) {
  const handle = r.u16();
  const objectInfo = r.u16();
  const x = r.i32();
  const y = r.i32();
  const parentType = r.i16();
  const parentHandle = r.i16();
  const layer = r.i16();
  const instance = r.i16();
  return { handle, objectInfo, x, y, parentType, parentHandle, layer, instance };
}

function readLayer(r, settings) {
  const flags = bitDict(LAYER_FLAG_NAMES, r.u32());
  const xCoeff = r.f32();
  const yCoeff = r.f32();
  const numberOfBackgrounds = r.i32();
  const backgroundIndex = r.i32();
  const name = r.string(settings.unicode);
  return { name, flags, xCoeff, yCoeff, numberOfBackgrounds, backgroundIndex };
}

// Transition (fade in/out). Offsets are relative to the start of the
// transition data (== start of the sub-chunk payload).
export function readTransition(r, settings = {}) {
  const base = r.tell();
  const module = r.ascii(4);
  const name = r.ascii(4);
  const duration = r.i32();
  const flags = r.i32();
  const color = r.color();
  const nameOffset = r.i32();
  const parameterOffset = r.i32();
  const parameterSize = r.i32();
  r.seek(base + nameOffset);
  const moduleFile = r.string(settings.unicode);
  r.seek(base + parameterOffset);
  const parameterData = r.bytesCopy(parameterSize);
  return { module, name, duration, flags, color, moduleFile, parameterData };
}

function readPalette(r) {
  // 4 unknown bytes then 256 RGBA entries (CTFAK reads this as 257 colors).
  r.skip(4);
  const items = [];
  for (let i = 0; i < 256 && r.remaining() >= 4; i++) items.push(r.color());
  return items;
}

// Parse a decoded Frame chunk payload.
// reader: ByteReader over the frame payload;
// settings: {unicode, build, twoFivePlus, decryptor} — decryptor is the
// keyed GameData.decryptor, needed for flag-2/3 sub-chunks.
export function parseFrame(reader, settings = {}) {
  const frame = {
    name: '',
    password: null,
    width: 0,
    height: 0,
    background: { r: 0, g: 0, b: 0 },
    flags: bitDict(FRAME_FLAG_NAMES, 0),
    instances: [],
    layers: [],
    palette: null,
    virtualRect: null,
    fadeIn: null,
    fadeOut: null,
    eventsData: null,
    randomSeed: 0,
    movementTimerBase: 60,
    unknownChunks: [],
  };

  while (true) {
    const chunk = readSubChunk(reader, settings);
    if (chunk === null || chunk.id === FRAME_SUBCHUNK.LAST) break;
    const r = new ByteReader(chunk.data);

    switch (chunk.id) {
      case FRAME_SUBCHUNK.HEADER: {
        frame.width = r.i32();
        frame.height = r.i32();
        const c = r.color();
        frame.background = { r: c.r, g: c.g, b: c.b };
        frame.flags = bitDict(FRAME_FLAG_NAMES, r.u32());
        break;
      }
      case FRAME_SUBCHUNK.NAME:
        frame.name = r.string(settings.unicode);
        break;
      case FRAME_SUBCHUNK.PASSWORD:
        frame.password = r.string(settings.unicode);
        break;
      case FRAME_SUBCHUNK.PALETTE:
        frame.palette = readPalette(r);
        break;
      case FRAME_SUBCHUNK.INSTANCES: {
        const count = r.i32();
        for (let i = 0; i < count; i++) frame.instances.push(readObjectInstance(r));
        // 4 trailing bytes follow (header checksum per anaconda); ignored.
        break;
      }
      case FRAME_SUBCHUNK.FADE_IN_FRAME:
      case FRAME_SUBCHUNK.FADE_IN:
        frame.fadeIn = readTransition(r, settings);
        break;
      case FRAME_SUBCHUNK.FADE_OUT_FRAME:
      case FRAME_SUBCHUNK.FADE_OUT:
        frame.fadeOut = readTransition(r, settings);
        break;
      case FRAME_SUBCHUNK.EVENTS:
        // Deliberately not parsed here; handed off to the events parser.
        frame.eventsData = chunk.data instanceof Uint8Array && chunk.flag === 0
          ? chunk.data.slice()
          : chunk.data;
        break;
      case FRAME_SUBCHUNK.LAYERS: {
        const count = r.u32();
        for (let i = 0; i < count; i++) frame.layers.push(readLayer(r, settings));
        break;
      }
      case FRAME_SUBCHUNK.VIRTUAL_RECT:
        frame.virtualRect = {
          left: r.i32(),
          top: r.i32(),
          right: r.i32(),
          bottom: r.i32(),
        };
        break;
      case FRAME_SUBCHUNK.RANDOM_SEED:
        frame.randomSeed = r.i16();
        break;
      case FRAME_SUBCHUNK.MOVEMENT_TIMER_BASE:
        frame.movementTimerBase = r.i32();
        break;
      default:
        frame.unknownChunks.push({ id: chunk.id, data: chunk.data });
        break;
    }
  }

  return frame;
}
