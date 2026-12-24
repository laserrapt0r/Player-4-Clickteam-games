// Frame Items chunk (id 8745, "old" pre-2.5+ path): the object bank.
// Each item is an ObjectInfo assembled from sub-chunks:
//   0x4444 (17476) ObjectHeader   — handle, type, flags, ink effect
//   0x4445 (17477) ObjectName     — string
//   0x4446 (17478) ObjectProperties — QuickBackdrop / Backdrop / ObjectCommon
//   0x4448 (17480) ObjectEffects  — HWA shader reference
//   0x7F7F (32639) Last           — end of this object's chunk list
// Ported from CTFAK 2.0 (ObjectInfo.cs, ObjectCommon.cs, Animations.cs,
// Movements.cs, Counters.cs, Text.cs, Backdrop.cs, Alterables.cs,
// SubApplication.cs) and anaconda (objectinfo.pyx, objects.pyx, movement.py).
// Targets Fusion 2.5 build >= 284 "NORMAL" games (e.g. build 292 PAMU);
// the pre-284 MMF2 layout is also supported.

import { readRtfObject } from '../rtf.js';
import { ByteReader } from '../bytereader.js';
import { inflateZlib } from '../inflate.js';

// ---------------------------------------------------------------------------
// Constants

export const OBJECT_TYPE = {
  QUICK_BACKDROP: 0,
  BACKDROP: 1,
  ACTIVE: 2,
  TEXT: 3,
  QUESTION: 4,
  SCORE: 5,
  LIVES: 6,
  COUNTER: 7,
  RTF: 8,
  SUB_APPLICATION: 9,
  EXTENSION_BASE: 32,
};

const OBJECT_TYPE_NAMES = {
  [-7]: 'Player', [-6]: 'Keyboard', [-5]: 'Create', [-4]: 'Timer',
  [-3]: 'Game', [-2]: 'Speaker', [-1]: 'System',
  0: 'QuickBackdrop', 1: 'Backdrop', 2: 'Active', 3: 'Text',
  4: 'Question', 5: 'Score', 6: 'Lives', 7: 'Counter',
  8: 'RTF', 9: 'SubApplication',
};

export function objectTypeName(type) {
  if (type >= OBJECT_TYPE.EXTENSION_BASE) return 'Extension';
  return OBJECT_TYPE_NAMES[type] ?? `Unknown(${type})`;
}

export const MOVEMENT_TYPE = {
  STATIC: 0,
  MOUSE: 1,
  RACE: 2,
  EIGHT_DIRECTIONS: 3,
  BALL: 4,
  PATH: 5,
  PLATFORM: 9,
  EXTENSION: 14,
};

export const MOVEMENT_TYPE_NAMES = [
  'Static', 'Mouse', 'Race', 'EightDirections', 'Ball', 'Path',
  'Intelligent', 'Pinball', 'List', 'Platform', 'GoMovement',
  'Disappear', 'Appear', 'Bullet', 'Extension',
];

export function movementTypeName(type) {
  return MOVEMENT_TYPE_NAMES[type] ?? `Unknown(${type})`;
}

// Counter display types (Counters.displayType)
export const COUNTER_DISPLAY = {
  HIDDEN: 0,
  NUMBERS: 1,
  VERTICAL_BAR: 2,
  HORIZONTAL_BAR: 3,
  ANIMATION: 4,
  TEXT: 5,
};

// COUNTER_FRAMES[i] is the glyph drawn by image handle frames[i] of a
// Numbers-type counter: '0'..'9', '-', '+', '.', 'e'
export const COUNTER_FRAMES = [
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '-', '+', '.', 'e',
];

export const OBSTACLE_TYPES = ['None', 'Solid', 'Platform', 'Ladder', 'Transparent'];
export const COLLISION_MODES = ['Fine', 'Box'];
export const SHAPE_TYPES = { 1: 'Line', 2: 'Rectangle', 3: 'Ellipse' };
export const FILL_TYPES = ['None', 'Solid', 'Gradient', 'Motif'];
export const GRADIENT_TYPES = ['Horizontal', 'Vertical'];

export const ANIMATION_NAMES = [
  'Stopped', 'Walking', 'Running', 'Appearing', 'Disappearing', 'Bouncing',
  'Shooting', 'Jumping', 'Falling', 'Climbing', 'Crouch down', 'Stand up',
  'User defined 1', 'User defined 2', 'User defined 3', 'User defined 4',
];

// Animation indices whose direction speed is a single value (min forced to max)
const HAS_SINGLE_SPEED = [0, 3, 4, 6];

// ---------------------------------------------------------------------------
// BitDict helper: unpack an integer flag word into named booleans.

function bitDict(names, flagValue) {
  const out = { value: flagValue >>> 0 };
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    if (name) out[name] = (flagValue & (1 << i)) !== 0;
  }
  return out;
}

// ObjectInfo header flags (OBJECT_FLAGS in anaconda)
const HEADER_FLAG_NAMES = ['LoadOnCall', 'Discardable', 'Global', 'Reserved_1'];

// ObjectCommon flags (OEFLAG)
const COMMON_FLAG_NAMES = [
  'DisplayInFront', 'Background', 'Backsave', 'RunBeforeFadeIn', 'Movements',
  'Animations', 'TabStop', 'WindowProc', 'Values', 'Sprites',
  'InternalBacksave', 'ScrollingIndependant', 'QuickDisplay', 'NeverKill',
  'NeverSleep', 'ManualSleep', 'Text', 'DoNotCreateAtStart', 'FakeSprite',
  'FakeCollisions',
];

// ObjectCommon newFlags (OCFLAGS2)
const NEW_FLAG_NAMES = [
  'DoNotSaveBackground', 'SolidBackground', 'CollisionBox', 'VisibleAtStart',
  'ObstacleSolid', 'ObstaclePlatform', 'AutomaticRotation',
];

// ObjectCommon preferences (OEPREF)
const PREFERENCE_NAMES = [
  'Backsave', 'ScrollingIndependant', 'QuickDisplay', 'Sleep', 'LoadOnCall',
  'Global', 'BackEffects', 'Kill', 'InkEffects', 'Transitions',
  'FineCollisions', 'AppletProblems',
];

const PARAGRAPH_FLAG_NAMES = [
  'HorizontalCenter', 'RightAligned', 'VerticalCenter', 'BottomAligned',
  null, null, null, null, 'Correct', 'Relief',
];

const SHAPE_LINE_FLAG_NAMES = ['InverseX', 'InverseY'];

// ---------------------------------------------------------------------------
// Shape (QuickBackdrop fill / counter bar fill)

function readShape(r) {
  const shape = {
    borderSize: r.i16(),
    borderColor: r.color(),
    shapeType: r.i16(), // 1=Line 2=Rectangle 3=Ellipse
    fillType: r.i16(),  // 0=None 1=Solid 2=Gradient 3=Motif
    lineFlags: null,
    color1: null,
    color2: null,
    gradientFlags: 0,
    image: -1,          // image handle when fillType == 3 (Motif)
  };
  if (shape.shapeType === 1) {
    shape.lineFlags = bitDict(SHAPE_LINE_FLAG_NAMES, r.u16());
  } else if (shape.fillType === 1) {
    shape.color1 = r.color();
  } else if (shape.fillType === 2) {
    shape.color1 = r.color();
    shape.color2 = r.color();
    shape.gradientFlags = r.i16();
  } else if (shape.fillType === 3) {
    shape.image = r.i16();
  }
  return shape;
}

// ---------------------------------------------------------------------------
// Backdrop / QuickBackdrop properties

function readQuickBackdrop(r) {
  return {
    kind: 'quickBackdrop',
    size: r.i32(),
    obstacleType: r.i16(),   // OBSTACLE_TYPES index
    collisionMode: r.i16(),  // COLLISION_MODES index
    width: r.i32(),
    height: r.i32(),
    shape: readShape(r),
  };
}

function readBackdrop(r) {
  return {
    kind: 'backdrop',
    size: r.i32(),
    obstacleType: r.i16(),
    collisionMode: r.i16(),
    width: r.i32(),
    height: r.i32(),
    image: r.i16(), // image bank handle
  };
}

// ---------------------------------------------------------------------------
// Animations

function readAnimationDirection(r, animIndex, dirIndex) {
  const dir = {
    index: dirIndex,
    minSpeed: r.byte(),
    maxSpeed: r.byte(),
    hasSingle: false,
    repeat: r.i16(),   // 0 = loop forever
    backTo: r.i16(),
    frames: [],        // image bank handles
  };
  if (HAS_SINGLE_SPEED.includes(animIndex)) {
    dir.minSpeed = dir.maxSpeed;
    dir.hasSingle = true;
  }
  dir.speed = dir.maxSpeed;
  const frameCount = r.u16();
  for (let i = 0; i < frameCount; i++) dir.frames.push(r.i16());
  return dir;
}

export function readAnimation(r, animIndex) {
  const base = r.tell();
  const offsets = [];
  for (let i = 0; i < 32; i++) offsets.push(r.i16());
  // by number: the runtime looks for the nearest one if a direction is
  // missing (the tanks of Battleblade 2 have 0, 4, 8 ... 28)
  const directions = new Array(32).fill(null);
  for (let i = 0; i < 32; i++) {
    if (offsets[i] !== 0) {
      r.seek(base + offsets[i]);
      directions[i] = readAnimationDirection(r, animIndex, i);
    }
  }
  return { index: animIndex, directions };
}

function readAnimations(r) {
  const base = r.tell();
  r.i16(); // size
  const count = r.i16();
  const offsets = [];
  for (let i = 0; i < count; i++) offsets.push(r.i16());
  const animations = new Map();
  for (let i = 0; i < count; i++) {
    if (offsets[i] !== 0) {
      r.seek(base + offsets[i]);
      animations.set(i, readAnimation(r, i));
    }
  }
  return animations;
}

// ---------------------------------------------------------------------------
// Movements

function readMouseMovement(r) {
  return {
    x1: r.i16(), x2: r.i16(), y1: r.i16(), y2: r.i16(),
    flags: r.i16(), // unused
  };
}

function readRaceMovement(r) {
  return {
    speed: r.i16(),
    acceleration: r.i16(),
    deceleration: r.i16(),
    rotationSpeed: r.i16(),
    bounceFactor: r.i16(),
    angles: r.i16(),
    reverseEnabled: r.i16(),
  };
}

function readEightDirectionsMovement(r) {
  return {
    speed: r.i16(),
    acceleration: r.i16(),
    deceleration: r.i16(),
    bounceFactor: r.i16(),
    directions: r.i32(), // bitmask of allowed directions
  };
}

function readBallMovement(r) {
  return {
    speed: r.i16(),
    randomizer: r.i16(),
    angles: r.i16(),
    security: r.i16(),
    deceleration: r.i16(),
  };
}

// Path step names: stored zero-terminated in the step's trailing bytes.
function readPathMovement(r, unicode) {
  const count = r.i16();
  const path = {
    minimumSpeed: r.i16(),
    maximumSpeed: r.i16(),
    loop: r.byte(),
    repositionAtEnd: r.byte(),
    reverseAtEnd: r.byte(),
    steps: [],
  };
  r.skip(1); // free
  for (let i = 0; i < count; i++) {
    const stepBase = r.tell();
    const flags = r.byte();
    const size = r.byte(); // full step record size in bytes (header = 16)
    const step = {
      flags,
      speed: r.byte(),
      direction: r.byte(),
      destinationX: r.i16(), // relative to previous step
      destinationY: r.i16(),
      cosinus: r.i16() / 16384,
      sinus: r.i16() / 16384,
      length: r.i16(),
      pause: r.i16(),
      name: null,
    };
    if (size > 16) {
      const nameBytes = new ByteReader(r.bytes(size - 16));
      const name = nameBytes.string(unicode);
      if (name.length > 0) step.name = name;
    }
    r.seek(stepBase + size);
    path.steps.push(step);
  }
  return path;
}

const PLATFORM_CONTROLS = ['NoJump', 'WhileWalking', 'Button1', 'Button2'];

function readPlatformMovement(r) {
  const m = {
    speed: r.i16(),
    acceleration: r.i16(),
    deceleration: r.i16(),
    control: r.i16(), // PLATFORM_CONTROLS index (jump control)
    gravity: r.i16(),
    jumpStrength: r.i16(),
  };
  m.controlName = PLATFORM_CONTROLS[m.control] ?? null;
  return m;
}

// One movement record. Movements chunk layout (new/non-KNP format):
//   u32 count, then `count` 16-byte headers back to back:
//     i32 nameOffset (extension movements: module name, from chunk base)
//     i32 movementId
//     i32 newOffset  (payload position, from chunk base)
//     i32 dataSize
//   payload: u16 player, u16 type, u8 movingAtStart, skip 3, i32 directionAtStart,
//   then the per-type structure.
function readMovement(r, rootPos, unicode) {
  const nameOffset = r.i32();
  const movementId = r.i32();
  const newOffset = r.i32();
  let dataSize = r.i32();

  r.seek(rootPos + newOffset);
  const mov = {
    player: r.u16(),
    type: r.u16(),
    movingAtStart: r.byte(),
    directionAtStart: 0,
    data: null,
  };
  r.skip(3); // free
  mov.directionAtStart = r.i32();
  mov.typeName = movementTypeName(mov.type);

  switch (mov.type) {
    case MOVEMENT_TYPE.STATIC: break;
    case MOVEMENT_TYPE.MOUSE: mov.data = readMouseMovement(r); break;
    case MOVEMENT_TYPE.RACE: mov.data = readRaceMovement(r); break;
    case MOVEMENT_TYPE.EIGHT_DIRECTIONS: mov.data = readEightDirectionsMovement(r); break;
    case MOVEMENT_TYPE.BALL: mov.data = readBallMovement(r); break;
    case MOVEMENT_TYPE.PATH: mov.data = readPathMovement(r, unicode); break;
    case MOVEMENT_TYPE.PLATFORM: mov.data = readPlatformMovement(r); break;
    case MOVEMENT_TYPE.EXTENSION: {
      // anaconda: 14 bytes of extension header junk, then dataSize-12-14 bytes
      r.skip(14);
      dataSize -= 14;
      const n = Math.max(0, Math.min(dataSize - 12, r.remaining()));
      const data = { id: movementId, name: null, bytes: r.bytesCopy(n) };
      if (nameOffset > 0) {
        r.seek(rootPos + nameOffset);
        // trailing ".mvx"/module suffix kept; caller can strip
        data.name = r.string(unicode);
      }
      mov.data = data;
      break;
    }
    default:
      break; // unknown movement type; header info still useful
  }
  return mov;
}

function readMovements(r, unicode) {
  const rootPos = r.tell();
  const count = r.u32();
  const items = [];
  let headerPos = r.tell();
  for (let i = 0; i < count; i++) {
    r.seek(headerPos);
    items.push(readMovement(r, rootPos, unicode));
    headerPos += 16;
  }
  return items;
}

// ---------------------------------------------------------------------------
// Alterables

function readAlterableValues(r) {
  const count = r.i16();
  const items = [];
  for (let i = 0; i < count; i++) {
    if (r.remaining() < 4) break;
    items.push(r.i32());
  }
  let flags = 0;
  if (r.remaining() >= 4) flags = r.i32(); // 32 alterable flag booleans
  return { items, flags };
}

function readAlterableStrings(r, unicode) {
  const count = r.i16();
  const items = [];
  for (let i = 0; i < count; i++) {
    if (r.remaining() < (unicode ? 2 : 1)) break;
    items.push(r.string(unicode));
  }
  return items;
}

// ---------------------------------------------------------------------------
// Counter (value block) and Counters (display block)

function readCounter(r) {
  return {
    size: r.i16(),
    initial: r.i32(),
    minimum: r.i32(),
    maximum: r.i32(),
  };
}

function readCounters(r) {
  const c = {
    size: r.u32(),
    width: r.u32(),
    height: r.u32(),
    player: r.u16(),
    displayType: r.u16(), // COUNTER_DISPLAY
    flags: r.u16(),
    font: 0,
    frames: null, // image handles (Numbers: indexed by COUNTER_FRAMES; Animation: anim frames)
    shape: null,  // bar counters
  };
  c.integerDigits = c.flags & 0xf;
  c.formatFloat = (c.flags & 0x0200) !== 0;
  c.floatDigits = ((c.flags & 0xf0) >> 4) + 1;
  c.useDecimals = (c.flags & 0x0400) !== 0;
  c.decimals = (c.flags & 0xf000) >> 12;
  c.addNulls = (c.flags & 0x0800) !== 0;
  c.inverse = (c.flags & (1 << 8)) !== 0;
  c.font = r.u16();
  c.displayTypeName = ['Hidden', 'Numbers', 'VerticalBar', 'HorizontalBar', 'Animation', 'Text'][c.displayType] ?? String(c.displayType);

  const t = c.displayType;
  if (t === COUNTER_DISPLAY.NUMBERS || t === COUNTER_DISPLAY.ANIMATION || t === 50) {
    const count = r.u16();
    c.frames = [];
    for (let i = 0; i < count; i++) c.frames.push(r.u16());
  } else if (t === COUNTER_DISPLAY.VERTICAL_BAR || t === COUNTER_DISPLAY.HORIZONTAL_BAR
      || t === COUNTER_DISPLAY.TEXT) {
    c.shape = readShape(r);
  }
  return c;
}

// ---------------------------------------------------------------------------
// Text (string/question objects)

function readText(r, unicode) {
  const base = r.tell();
  r.i32(); // size
  const text = {
    width: r.i32(),
    height: r.i32(),
    paragraphs: [],
  };
  const count = r.i32();
  const offsets = [];
  for (let i = 0; i < count; i++) offsets.push(r.i32());
  for (const off of offsets) {
    r.seek(base + off);
    text.paragraphs.push({
      font: r.u16(),
      flags: bitDict(PARAGRAPH_FLAG_NAMES, r.u16()),
      color: r.color(),
      value: r.string(unicode),
    });
  }
  return text;
}

// ---------------------------------------------------------------------------
// Sub-application

function readSubApplication(r, unicode) {
  // size of the block, picture size, version, start frame, options, 8 bytes
  // unused, then the file of an external application
  r.skip(4);
  const sa = { width: r.i32(), height: r.i32(), version: r.i16(), startFrame: r.i16(), options: r.i32(), name: '' };
  try {
    r.skip(8);
    if (!(sa.options & 0x4000)) sa.name = r.string(unicode);
  } catch { /* no name */ }
  return sa;
}

// ---------------------------------------------------------------------------
// ObjectCommon

export function readObjectCommon(r, objectType, settings) {
  const base = r.tell();
  const unicode = !!settings.unicode;
  const build = settings.build ?? 0;

  const common = { kind: 'common' };

  let animationsOffset = 0;
  let movementsOffset = 0;
  let extensionOffset = 0;
  let counterOffset = 0;
  let systemObjectOffset = 0;
  let valuesOffset = 0;
  let stringsOffset = 0;
  let fadeInOffset = 0;
  let fadeOutOffset = 0;

  if (build >= 284) {
    // CF2.5 "NORMAL" layout (CTFAK ObjectCommon.cs, Build >= 284 branch).
    r.i32(); // size
    // Build 284 quirk: some 284 games keep the old (counter-first) order.
    // Detect via the int at +6 like CTFAK does.
    r.skip(2);
    const check = r.i32();
    r.seek(base + 4);
    if (build === 284 && check === 0) {
      counterOffset = r.i16();
      common.version = r.i32();
      movementsOffset = r.i16();
      extensionOffset = r.i16();
      animationsOffset = r.i16();
    } else {
      animationsOffset = r.i16();
      movementsOffset = r.i16();
      common.version = r.i32();
      extensionOffset = r.i16();
      counterOffset = r.i16();
    }
    common.flags = bitDict(COMMON_FLAG_NAMES, r.u16());
    common.createFlags = r.i16(); // upper half of the flags; bit 1 alone decides (measured: 2 and 6 yes, 0 and 4 no)
    if (common.createFlags & 2) common.flags.DoNotCreateAtStart = true;

    const qualEnd = r.tell() + 8 * 2;
    common.qualifiers = [];
    for (let i = 0; i < 8; i++) {
      const q = r.i16();
      if (q === -1) break;
      common.qualifiers.push(q);
    }
    r.seek(qualEnd);

    systemObjectOffset = r.i16();
    valuesOffset = r.i16();
    stringsOffset = r.i16();
    common.newFlags = bitDict(NEW_FLAG_NAMES, r.u16());
    common.preferences = bitDict(PREFERENCE_NAMES, r.u16());
    common.identifier = r.ascii(4);
    common.backColor = r.color();
    fadeInOffset = r.u32();
    fadeOutOffset = r.u32();
  } else {
    // MMF2 layout (anaconda objects.pyx ObjectCommon).
    r.i32(); // size
    movementsOffset = r.i16();
    animationsOffset = r.i16();
    common.version = r.i16();
    counterOffset = r.i16();
    systemObjectOffset = r.i16();
    r.skip(2); // free
    common.flags = bitDict(COMMON_FLAG_NAMES, r.u16());
    common.createFlags = r.i16(); // upper half of the flags; bit 1 alone decides (measured: 2 and 6 yes, 0 and 4 no)
    if (common.createFlags & 2) common.flags.DoNotCreateAtStart = true;

    const qualEnd = r.tell() + 8 * 2;
    common.qualifiers = [];
    for (let i = 0; i < 8; i++) {
      const q = r.i16();
      if (q === -1) break;
      common.qualifiers.push(q);
    }
    r.seek(qualEnd);

    extensionOffset = r.i16();
    valuesOffset = r.i16();
    stringsOffset = r.i16();
    common.newFlags = bitDict(NEW_FLAG_NAMES, r.u16());
    common.preferences = bitDict(PREFERENCE_NAMES, r.u16());
    common.identifier = r.ascii(4);
    common.backColor = r.color();
    fadeInOffset = r.u32();
    fadeOutOffset = r.u32();
  }

  common.animations = null;
  common.movements = [];
  common.values = null;
  common.strings = null;
  common.counter = null;   // internal value (counter/score/lives objects)
  common.counters = null;  // display definition (counter/score/lives objects)
  common.text = null;
  common.subApplication = null;
  common.extension = null;

  if (animationsOffset > 0) {
    r.seek(base + animationsOffset);
    common.animations = readAnimations(r);
  }
  if (valuesOffset > 0) {
    r.seek(base + valuesOffset);
    common.values = readAlterableValues(r);
  }
  if (stringsOffset > 0) {
    r.seek(base + stringsOffset);
    common.strings = readAlterableStrings(r, unicode);
  }
  if (movementsOffset > 0) {
    r.seek(base + movementsOffset);
    common.movements = readMovements(r, unicode);
  }
  if (systemObjectOffset > 0) {
    r.seek(base + systemObjectOffset);
    switch (objectType) {
      case OBJECT_TYPE.TEXT:
      case OBJECT_TYPE.QUESTION:
        common.text = readText(r, unicode);
        break;
      case OBJECT_TYPE.SCORE:
      case OBJECT_TYPE.LIVES:
      case OBJECT_TYPE.COUNTER:
        common.counters = readCounters(r);
        break;
      case OBJECT_TYPE.SUB_APPLICATION:
        common.subApplication = readSubApplication(r, unicode);
        break;
      case OBJECT_TYPE.RTF:
        common.rtf = readRtfObject(r);
        common.width = common.rtf.width; common.height = common.rtf.height;
        break;
      default:
        break;
    }
  }
  if (extensionOffset > 0) {
    r.seek(base + extensionOffset);
    const dataSize = r.i32() - 20;
    r.skip(4); // maxSize
    const ext = {
      version: r.i32(),
      id: r.i32(),
      private: r.i32(),
      data: null,
    };
    ext.data = dataSize > 0 ? r.bytesCopy(Math.min(dataSize, r.remaining())) : new Uint8Array(0);
    common.extension = ext;
  }
  if (counterOffset > 0) {
    r.seek(base + counterOffset);
    common.counter = readCounter(r);
  }
  common.fadeInOffset = fadeInOffset;
  common.fadeOutOffset = fadeOutOffset;
  return common;
}

// ---------------------------------------------------------------------------
// ObjectInfo (one frame item)

const SUBCHUNK_HEADER = 0x4444;   // 17476
const SUBCHUNK_NAME = 0x4445;     // 17477
const SUBCHUNK_PROPERTIES = 0x4446; // 17478
const SUBCHUNK_END = 0x4447;      // 17479 (rare alternate end marker)
const SUBCHUNK_EFFECTS = 0x4448;  // 17480
const SUBCHUNK_LAST = 32639;      // 0x7F7F "Last"

// Sub-chunks use the same envelope as top-level chunks:
// i16 id, i16 flag (0=raw, 1=zlib), i32 size, data.
function readSubChunk(r, settings) {
  const id = r.u16();
  const flag = r.u16();
  const size = r.i32();
  const raw = r.bytes(size);
  if (id === SUBCHUNK_LAST || id === SUBCHUNK_END) return { id, data: null };
  let data;
  switch (flag) {
    case 0:
      data = raw;
      break;
    case 1: {
      const cr = new ByteReader(raw);
      const decompSize = cr.i32();
      const compSize = cr.i32();
      data = inflateZlib(cr.bytes(compSize), decompSize);
      break;
    }
    case 2: {
      if (!settings.decryptor) throw new Error(`objects: encrypted sub-chunk ${id} but no decryptor supplied`);
      data = settings.decryptor.transformChunk(raw.slice());
      break;
    }
    case 3: {
      if (!settings.decryptor) throw new Error(`objects: encrypted sub-chunk ${id} but no decryptor supplied`);
      data = settings.decryptor.decodeMode3(raw, id, settings.build ?? 0);
      break;
    }
    default:
      throw new Error(`objects: unknown sub-chunk flag ${flag} (chunk ${id})`);
  }
  return { id, data };
}

const newItem = () => ({
  handle: -1,
  objectType: -1,
  typeName: '',
  name: null,
  flags: null,          // header BitDict: LoadOnCall/Discardable/Global
  inkEffect: 0,         // low 16 bits of the ink-effect word
  inkEffectValue: 0,    // full parameter dword
  transparent: false,   // ink-effect word bit 28
  antialias: false,     // ink-effect word bit 29
  rgbCoeff: { r: 255, g: 255, b: 255 },
  blend: 255,
  shader: null,
  properties: null,
});

function readHeader(item, cr) {
  item.handle = cr.i16();
  item.objectType = cr.i16();
  item.flags = bitDict(HEADER_FLAG_NAMES, cr.u16());
  cr.skip(2); // reserved
  const inkWord = cr.u32();
  const inkParam = cr.u32();
  item.inkEffect = inkWord & 0xffff;
  item.transparent = (inkWord & (1 << 28)) !== 0;
  item.antialias = (inkWord & (1 << 29)) !== 0;
  item.inkEffectValue = inkParam;
  if ((inkWord & 0xff) === 1) {
    // semi-transparent: low byte of the parameter is the coefficient
    item.inkEffectValue = inkParam & 0xff;
  } else {
    item.rgbCoeff = {
      r: inkParam & 0xff,
      g: (inkParam >>> 8) & 0xff,
      b: (inkParam >>> 16) & 0xff,
    };
    item.blend = (inkParam >>> 24) & 0xff;
  }
  item.typeName = objectTypeName(item.objectType);
}

function readProperties(item, data, settings) {
  const pr = new ByteReader(data);
  if (item.objectType === OBJECT_TYPE.QUICK_BACKDROP) item.properties = readQuickBackdrop(pr);
  else if (item.objectType === OBJECT_TYPE.BACKDROP) item.properties = readBackdrop(pr);
  else item.properties = readObjectCommon(pr, item.objectType, settings);
}

function readObjectInfo(r, settings) {
  const unicode = !!settings.unicode;
  const item = newItem();

  let propertiesData = null;

  for (;;) {
    if (r.remaining() < 8) throw new Error('objects: ran out of data reading ObjectInfo sub-chunks');
    const { id, data } = readSubChunk(r, settings);
    if (id === SUBCHUNK_LAST || id === SUBCHUNK_END) break;
    const cr = new ByteReader(data);
    switch (id) {
      case SUBCHUNK_HEADER: {
        readHeader(item, cr);
        break;
      }
      case SUBCHUNK_NAME:
        item.name = cr.string(unicode);
        break;
      case SUBCHUNK_PROPERTIES:
        // Defer: the header sub-chunk (with objectType) normally precedes it,
        // but hold the bytes in case files order them differently.
        propertiesData = data;
        break;
      case SUBCHUNK_EFFECTS: {
        const shaderHandle = cr.i32();
        const paramCount = cr.i32();
        const params = [];
        for (let i = 0; i < paramCount && cr.remaining() >= 4; i++) params.push(cr.i32());
        item.shader = { handle: shaderHandle, parameters: params };
        break;
      }
      default:
        break; // unknown ObjectInfo sub-chunk; ignore
    }
  }

  if (propertiesData) readProperties(item, propertiesData, settings);
  return item;
}

// ---------------------------------------------------------------------------
// Frame Items chunk (8745)

// settings: { unicode: bool, build: int, decryptor?: Decryptor }
// Returns Map<handle, item>.
export function parseFrameItems(reader, settings = {}) {
  const count = reader.i32();
  const items = new Map();
  for (let i = 0; i < count; i++) {
    const item = readObjectInfo(reader, settings);
    items.set(item.handle, item);
  }
  return items;
}

// Fusion 2.5+ keeps the object bank in separate chunks, all in the same
// order: 8787 headers (16 bytes each), 8788 names (zero-terminated), 8790
// properties (each u32 size, u32 compressed size, zlib data).
export function parsePlusHeaders(r) {
  const list = [];
  while (r.remaining() >= 16) {
    const item = newItem();
    readHeader(item, r);
    list.push(item);
  }
  return list;
}

export function parsePlusNames(r, list, unicode) {
  for (const item of list) {
    if (r.remaining() <= 0) break;
    item.name = r.string(unicode);
  }
}

export function parsePlusProperties(r, list, settings) {
  for (const item of list) {
    if (r.remaining() < 8) break;
    const size = r.i32();
    readProperties(item, inflateZlib(r.bytes(r.i32()), size), settings);
  }
}

// Convenience loader hook for GameData.read({ loaders }).
export function frameItemsLoader(gd, reader) {
  gd.frameItems = parseFrameItems(reader, {
    unicode: gd.unicode,
    build: gd.productBuild,
    decryptor: gd.decryptor,
  });
}
