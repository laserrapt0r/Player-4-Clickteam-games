// Event tables of the pre-Fusion-2 products, converted to the parseEvents()
// model (MMF2 object types/numbers and parameter shapes) so the runtime
// interpreter can run them unchanged.
//
// Record layout (shared by Click & Create/TGF .cca/.gam "Fra\0" blocks and
// the compiled MMF 1.x 'ER>>' event chunk, anaconda chunkloaders/
// onepointfive/all.py): groups `i16 -size, u8 nConditions, u8 nActions,
// u16 flags, i16 restrict, i16 restrictCpt, i16 identifier, i16 undo`;
// conditions/actions `u16 size, i8 objectType, i8 num, u16 objectInfo,
// i16 objectInfoList, u8 flags, u8 otherFlags, u8 nParams, u8 defType`
// (+ i16 identifier for conditions); parameters `u16 size, u16 code,
// payload` with the MMF2 payload layouts; expression tokens `i8 objectType,
// i8 num, u16 size [, u16 objectInfo, i16 objectInfoList], payload`.
//
// Numbering:
//  - MMF 1.x uses the MMF2 numbers except that object-specific ACEs start
//    at 48 / -49 instead of 80 / -81 (KlikBack MMF15_FORMAT_SPEC 6.3).
//  - Click & Create / TGF keep the Klik & Play numbering for objects: every
//    built-in object type has its own table starting at 0 / -1 (Active: a
//    full table incl. movement/animation/values; text, question, score,
//    lives and counter only have their type-specific ACEs). System objects
//    (type < 0) already use the MMF2 numbers. Extension ACEs start at 48 /
//    -49 like MMF 1.x; their common ACEs follow the Active table. The
//    tables below were derived from the parameter types and usage in the
//    corpus (see ACTIVE_* comments); entries marked "?" are best guesses.

import { ByteReader } from './bytereader.js';

// ------------------------------------------------------- KnP/TGF tables

const ALT = (index) => ({ alt: index });

// TGF Active action -> MMF2 num (or {num, alt}: alterable value A/B/C)
const ACTIVE_ACTIONS = {
  0: 27,        // Show (reappear)
  1: 26,        // Hide (make invisible)
  2: 23,        // SetDirection (29 or expression)
  3: 1,         // SetPosition (16)
  4: 2,         // SetX
  5: 3,         // SetY
  6: 4,         // Stop
  7: 5,         // Start
  8: 6,         // SetSpeed
  9: 7,         // SetMaximumSpeed
  10: 8,        // Wrap
  11: 9,        // Bounce
  12: 10,       // Reverse ?
  13: 11,       // NextMovement ?
  14: 12,       // PreviousMovement ?
  15: 13,       // SelectMovement ?
  16: 15,       // StopAnimation
  17: 16,       // StartAnimation
  18: 17,       // ForceAnimation (10)
  19: 18,       // ForceDirection (29)
  20: 19,       // ForceSpeed
  21: 20,       // RestoreAnimation
  22: 21,       // RestoreDirection
  23: 22,       // RestoreSpeed
  24: 24,       // Destroy
  25: 14,       // LookAt (16)
  26: 29,       // Shoot (18)
  27: { num: 31, ...ALT(0) }, 28: { num: 32, ...ALT(0) }, 29: { num: 33, ...ALT(0) }, // value A
  30: 35,       // EnableFlag (expression)
  31: 36,       // DisableFlag
  32: 37,       // ToggleFlag ?
  33: 25,       // SwapPosition: Klik & Play only, no parameter, always on two
                // objects in a group with the "shuffle" flag (0x10, which
                // Fusion sets for SwapPosition); Hamster/Kirby transform:
                // swap with the hidden other form, then destroy the old one
  34: { num: 34, ...ALT(0), spread: true }, // SpreadValue A (22, 25)
  35: { num: 34, ...ALT(1), spread: true }, // ? B
  36: { num: 34, ...ALT(2), spread: true }, // SpreadValue C
  37: { num: 31, ...ALT(1) }, 38: { num: 32, ...ALT(1) }, 39: { num: 33, ...ALT(1) }, // value B
  40: { num: 31, ...ALT(2) }, 41: { num: 32, ...ALT(2) }, 42: { num: 33, ...ALT(2) }, // value C
  43: 28,       // FlashDuring (2)
  44: 30,       // ShootToward (18, 16)
  45: 80,       // PasteActive (43)
  46: 81,       // BringToFront ?
  47: 82,       // BringToBack ?
};

// TGF Active condition -> MMF2 num ({num, alt} for alterable compares)
const ACTIVE_CONDITIONS = {
  [-1]: -31,    // no objects in zone (19): Pong 2000 scores when one half is empty
  [-2]: -32,    // compare number of objects (23): Blaster drops a bomb when <= 0 exist
  [-3]: -33,    // no objects left: Poof Wars shoots only when no ball exists
  [-4]: -4,     // IsOverlapping (1)
  [-5]: -5,     // Reversed ?
  [-6]: -6,     // Bouncing ?
  [-7]: -7,     // MovementStopped
  [-8]: -8,     // FacingInDirection (29/22)
  [-9]: -9,     // InsidePlayfield
  [-10]: -10,   // OutsidePlayfield ?
  [-11]: -11,   // EnteringPlayfield ?
  [-12]: -12,   // LeavingPlayfield (3)
  [-13]: -2,    // AnimationFinished (10)
  [-14]: -3,    // AnimationPlaying (10)
  [-15]: -34,   // PickRandom (no parameter, last condition of the line:
                // Grab Gold turns one random gold piece special, Mr. Hankey
                // twinkles a random star, Vamp shows a random face)
  [-16]: -21,   // PathFinished ?
  [-17]: -13,   // OnBackgroundCollision
  [-18]: -14,   // OnCollision (1)
  [-19]: { num: -27, ...ALT(0) }, // compare value A
  [-20]: -15,   // CompareSpeed
  [-21]: -16,   // CompareY
  [-22]: -17,   // CompareX
  [-23]: -24,   // FlagOff (22)
  [-24]: -25,   // FlagOn (22)
  [-25]: { num: -27, ...ALT(1) }, // compare value B
  [-26]: { num: -27, ...ALT(2) }, // compare value C
  [-27]: -30,   // ObjectsInZone (19, 23)
  [-28]: -29,   // ObjectVisible
  [-29]: -28,   // ObjectInvisible
  [-30]: -31,   // NoObjectsInZone ?
  [-31]: -31,   // ?
  [-32]: -1,    // AnimationFrame (23): the picture of the animation, from 0. In
                // the known games 2680 of 2705 values are below the number of
                // pictures; sparks of 7 pictures are destroyed at 6
  [-33]: -33,   // AllDestroyed ?
  [-34]: -20,   // NodeReached (path bomb explodes)
  [-35]: -21,   // PathFinished (path bomb removed)
  [-36]: -22,   // NearWindowBorder (22 = distance): Blaster 3 keeps the
                // ship on screen via sensors "Left"/"Right" at -4 and
                // destroys the bullet within 5 px of the border
  [-37]: -23,   // IsOverlappingBackground
};

// TGF Active expression -> MMF2 num ({num, alt})
const ACTIVE_EXPRESSIONS = {
  0: 11,        // X
  1: 1,         // Y
  2: 2,         // AnimationFrame ?
  3: 3,         // Speed
  4: 4,         // Acceleration ?
  5: 5,         // Deceleration ?
  6: 15,        // ObjectCount (corpus: "# of dots = count(dot)", Q*bert PAD COUNT)
  7: { num: 16, ...ALT(0) }, // value A
  8: 12,        // FixedValue
  9: 14,        // AnimationNumber ? (unused in the corpus)
  10: 6,        // Direction
  11: { num: 16, ...ALT(1) }, // value B
  12: { num: 16, ...ALT(2) }, // value C
  13: 7,        // Left
  14: 8,        // Right
  15: 9,        // Top
  16: 10,       // Bottom
  // erschlossen (gts4): "Gordon 2" übernimmt Animation (ForceAnimation),
  // Position und Richtung von "Gordon" -> Animationsnummer
  17: 14,
};

function norm(entry) {
  if (entry === undefined) return null;
  return typeof entry === 'number' ? { num: entry } : entry;
}

function mapAction(flavor, type, num) {
  if (type < 0 || type === 0 || type === 1) return { num };
  if (flavor === 'mmf1') return { num: num >= 48 ? num + 32 : num };
  if (type >= 32) {
    if (num >= 48) return { num: num + 32 };
    return norm(ACTIVE_ACTIONS[num]) ?? { num, unknown: true };
  }
  if (type === 2) return norm(ACTIVE_ACTIONS[num]) ?? { num, unknown: true };
  return { num: 80 + num };
}

function mapCondition(flavor, type, num) {
  if (type < 0 || type === 0 || type === 1) return { num };
  if (flavor === 'mmf1') return { num: num <= -49 ? num - 32 : num };
  if (type >= 32) {
    if (num <= -49) return { num: num - 32 };
    return norm(ACTIVE_CONDITIONS[num]) ?? { num, unknown: true };
  }
  if (type === 2) return norm(ACTIVE_CONDITIONS[num]) ?? { num, unknown: true };
  return { num: num - 80 };
}

function mapExpression(flavor, type, num) {
  if (type < 0) return { num };
  if (flavor === 'mmf1') return { num: num >= 48 ? num + 32 : num };
  if (type >= 32) {
    if (num >= 48) return { num: num + 32 };
    return norm(ACTIVE_EXPRESSIONS[num]) ?? { num };
  }
  if (type === 2) return norm(ACTIVE_EXPRESSIONS[num]) ?? { num };
  return { num: 80 + num };
}

// ---------------------------------------------------------- expressions

// Klik & Play tokens carry no size: operators (type 0) are 2 bytes, every
// other token has an 8-byte payload (objects: u16 objectInfo,
// i16 objectInfoList; numbers and Random(n): i32 @+4; players: u16 @0).
function readKnpToken(r, ctx, out) {
  if (r.remaining() < 2) return false;
  const objectType = r.i8();
  const num = r.i8();
  if (objectType === 0 && num === 0) return false;
  if (objectType === 0) { out.push({ objectType, num }); return true; }
  const start = r.tell();
  const token = { objectType, num };
  if (objectType === -1 && (num === 0 || num === 1)) {
    r.skip(4);
    const value = r.i32();
    if (num === 1) {
      // Random(n) -> Random n ')' (the function token opens the list)
      out.push(token, { objectType: -1, num: 0, value }, { objectType: -1, num: -2 });
      r.seek(start + 8);
      return true;
    }
    token.value = value;
  } else if (objectType === -7) {
    token.objectInfo = r.u16();
  } else if (objectType >= 2) {
    token.objectInfo = ctx.mapObject(r.u16());
    token.objectInfoList = r.i16();
    const m = mapExpression(ctx.flavor, objectType, num);
    token.num = m.num;
    if (m.alt !== undefined) token.value = m.alt;
  }
  r.seek(start + 8);
  out.push(token);
  return true;
}

function readToken(r, ctx) {
  const start = r.tell();
  if (r.remaining() < 2) return null;
  const objectType = r.i8();
  const num = r.i8();
  if (objectType === 0 && num === 0) return null;
  const size = r.u16();
  const token = { objectType, num };
  if (objectType === -1 && (num === 0 || num === 3)) {
    if (num === 0) token.value = r.i32();
    else token.value = r.ascii();
  } else if (objectType === -1 && num === 23) {
    token.value = r.f64(); // MMF 1.5: f64, then the same number as f32
  } else if (objectType === -1 && (num === 24 || num === 50)) {
    r.skip(4);
    token.value = r.i16();
  } else if (objectType >= 2 || objectType === -7) {
    const oi = r.u16();
    token.objectInfoList = r.i16();
    if (objectType === -7) {
      token.objectInfo = oi; // player number
    } else {
      token.objectInfo = ctx.mapObject(oi);
      const m = mapExpression(ctx.flavor, objectType, num);
      token.num = m.num;
      if (m.alt !== undefined) token.value = m.alt;
      else if (ctx.flavor === 'mmf1' && (m.num === 16 || m.num === 19) && size >= 10) token.value = r.i16();
    }
  }
  r.seek(start + size);
  return token;
}

function readExpressionParameter(r, ctx) {
  const comparison = r.i16();
  const items = [];
  if (ctx.flavor === 'knp') {
    for (let guard = 0; guard < 4096 && readKnpToken(r, ctx, items); guard++);
    return { comparison, items };
  }
  for (let guard = 0; guard < 4096; guard++) {
    const t = readToken(r, ctx);
    if (!t) break;
    items.push(t);
  }
  return { comparison, items };
}

function readPosition(r, ctx) {
  const pos = {
    objectInfoParent: r.u16(),
    flags: r.i16(),
    x: r.i16(),
    y: r.i16(),
    slope: r.i16(),
    angle: r.i16(),
    direction: r.i32(),
    typeParent: r.i16(),
    objectInfoList: r.i16(),
    layer: r.i16(),
  };
  if (pos.objectInfoParent !== 0xffff && pos.objectInfoParent !== 0xfffe) {
    pos.objectInfoParent = ctx.mapObject(pos.objectInfoParent);
  } else {
    pos.objectInfoParent = 0xffff;
  }
  return pos;
}

function readParameterValue(code, r, ctx) {
  // Klik & Play "display text at" / "flash text": position, a word, then the
  // paragraph to show (0-based; helico frame 2 opens with paragraph 9 "You
  // have 7 mn to rescue 10 hostages !" on the original; 1467 of the 1469
  // values in the corpus lie inside the object's paragraph list)
  if (code === 30 && ctx.flavor === 'knp') {
    const position = readPosition(r, ctx);
    return { position, objectInstance: r.u16(), paragraph: r.u16() };
  }
  switch (code) {
    case 1: {
      const objectInfoList = r.i16();
      const oi = r.u16();
      // Klik & Play: no object type word (taken from the object list)
      const objectType = ctx.flavor === 'knp' ? (ctx.objectTypeOf(oi) ?? 2) : r.i16();
      return { objectInfoList, objectInfo: ctx.mapObject(oi), objectType };
    }
    case 2: return { timer: r.i32(), loops: r.i32() };
    case 3: case 4: case 10: case 11: case 12: case 17: case 26: case 31:
    case 43: case 49: case 50: case 57: case 58: case 60: case 61:
      return r.i16();
    case 5: case 25: case 29: case 34: case 48: case 56: case 67: case 70:
      return r.i32();
    case 6: case 7: case 35: case 36: {
      const handle = r.i16();
      const flags = r.u16();
      // TGF/CnC: two spare bytes before the name
      if (ctx.flavor === 'tgf' || ctx.flavor === 'knp') r.skip(2);
      return { handle, flags, name: r.ascii() };
    }
    case 9: case 21: {
      const position = readPosition(r, ctx);
      const objectInstance = r.u16();
      return { position, objectInstance, objectInfo: ctx.mapObject(r.u16()) };
    }
    case 13: return { delay: r.i32(), compteur: r.i32() };
    case 14: case 44: return r.u16();
    case 15: case 22: case 23: case 27: case 28: case 45: case 46:
    case 52: case 53: case 54: case 59: case 62:
      return readExpressionParameter(r, ctx);
    case 16: return readPosition(r, ctx);
    case 18: {
      const position = readPosition(r, ctx);
      const objectInstance = r.u16();
      const objectInfo = ctx.mapObject(r.u16());
      r.skip(4);
      return { position, objectInstance, objectInfo, shootSpeed: r.i16() };
    }
    case 19: return { x1: r.i16(), y1: r.i16(), x2: r.i16(), y2: r.i16() };
    case 24: {
      const rr = r.byte(), g = r.byte(), b = r.byte();
      r.byte();
      return { r: rr, g, b };
    }
    case 32: return { button: r.byte(), double: r.byte() !== 0 };
    case 33: {
      const flags = r.i16();
      const start = r.tell();
      const filename = r.ascii();
      r.seek(start + 260);
      return { flags, filename, command: r.remaining() > 0 ? r.ascii() : '' };
    }
    case 38: return { flags: r.u16(), id: r.u16(), name: r.ascii() };
    case 39: return { pointer: r.i32(), id: r.i16() };
    case 40: case 41: case 63: case 64: return r.ascii();
    case 42: return { timer: r.i32(), loops: r.i32(), comparison: r.i16() };
    case 47: case 51: return { value1: r.i16(), value2: r.i16() };
    default: return null;
  }
}

function readParameter(r, ctx) {
  const start = r.tell();
  const size = r.u16();
  const code = r.u16();
  let value = null;
  try { value = readParameterValue(code, r, ctx); } catch { value = null; }
  r.seek(start + size);
  return { code, value };
}

function readAce(r, ctx, isCondition) {
  const start = r.tell();
  const size = r.u16();
  const ace = {
    objectType: r.i8(),
    num: r.i8(),
    objectInfo: r.u16(),
    objectInfoList: r.i16(),
    flags: r.i8(),
    otherFlags: r.i8(),
  };
  const n = r.byte();
  ace.defType = r.byte();
  if (isCondition) ace.identifier = r.i16();
  ace.parameters = [];
  for (let i = 0; i < n && r.tell() < start + size; i++) ace.parameters.push(readParameter(r, ctx));
  r.seek(start + size);
  ace.oldNum = ace.num;
  if (ace.objectType >= 0) ace.objectInfo = ctx.mapObject(ace.objectInfo);
  return ace;
}

const altParam = (index) => ({ code: 50, value: index });

function convertCondition(c, ctx) {
  const m = mapCondition(ctx.flavor, c.objectType, c.num);
  c.num = m.num;
  if (m.unknown) ctx.unknown.add(`C ${c.objectType}/${c.oldNum}`);
  if (m.alt !== undefined) c.parameters = [altParam(m.alt), ...c.parameters];
  return c;
}

function convertAction(a, ctx) {
  const m = mapAction(ctx.flavor, a.objectType, a.num);
  a.num = m.num;
  if (m.unknown) ctx.unknown.add(`A ${a.objectType}/${a.oldNum}`);
  if (m.alt !== undefined) {
    const expr = a.parameters.find((p) => p.value && Array.isArray(p.value.items)) || a.parameters[0];
    a.parameters = [altParam(m.alt), expr];
  }
  // Klik & Play DisplayText/FlashText: the paragraph is part of the position
  // parameter; hand it on as the second parameter like the later products
  // (position, paragraph [, flash time])
  if (ctx.flavor === 'knp' && a.objectType === 3 && a.parameters[0]?.code === 30 && a.parameters[0].value) {
    a.parameters.splice(1, 0, { code: 31, value: a.parameters[0].value.paragraph });
  }
  return a;
}

function readGroup(r, ctx) {
  const start = r.tell();
  const size = r.i16();
  if (size >= 0) return null;
  const nc = r.byte();
  const na = r.byte();
  const group = {
    flags: r.u16(),
    isRestricted: r.i16(),
    restrictCpt: r.i16(),
    // Klik & Play: 10-byte group head (no identifier/undo words)
    identifier: ctx.flavor === 'knp' ? 0 : r.i16(),
    undo: ctx.flavor === 'knp' ? 0 : r.i16(),
    conditions: [],
    actions: [],
  };
  for (let i = 0; i < nc; i++) group.conditions.push(convertCondition(readAce(r, ctx, true), ctx));
  for (let i = 0; i < na; i++) group.actions.push(convertAction(readAce(r, ctx, false), ctx));
  r.seek(start - size);
  return group;
}

// Comment rows (system condition -9 "Remark") are editor-only.
const isRemark = (g) => g.conditions.length && g.conditions[0].objectType === -1 && g.conditions[0].num === -9;

function readGroups(r, end, ctx, out) {
  while (r.tell() + 2 <= end) {
    const g = readGroup(r, ctx);
    if (!g) break;
    if (!isRemark(g)) out.push(g);
  }
}

// Collect the qualifiers the events use (objectInfo with bit 15 set) so
// the runtime can resolve them against the objects' qualifier lists.
function collectQualifiers(groups) {
  const seen = new Map();
  const visit = (oi, type) => {
    if (typeof oi === 'number' && (oi & 0x8000) && oi !== 0xffff && type >= 2) {
      const q = oi & 0x7ff;
      if (!seen.has(`${q}:${type}`)) seen.set(`${q}:${type}`, { objectInfo: oi, type, qualifier: q });
    }
  };
  for (const g of groups) {
    for (const a of [...g.conditions, ...g.actions]) {
      visit(a.objectInfo, a.objectType);
      for (const p of a.parameters) {
        if (p.code === 1 && p.value) visit(p.value.objectInfo, p.value.objectType);
        if (p.value?.items) for (const t of p.value.items) visit(t.objectInfo, t.objectType);
      }
    }
  }
  return [...seen.values()];
}

// data: TGF level events block (optional 'Fra\0' + u16 version, u32 size,
// groups, ...) or an MMF 1.x 'ER>>' chunk.
// opts: { flavor: 'tgf' | 'mmf1', mapObject(oi) -> frameItems key }
export function convertOldEvents(data, opts) {
  const ctx = {
    flavor: opts.flavor,
    mapObject: opts.mapObject || ((oi) => oi),
    objectTypeOf: opts.objectTypeOf || (() => undefined),
    unknown: new Set(),
  };
  const events = {
    maxObjects: 300, maxObjectInfo: 0, numberOfPlayers: 1, numberOfConditions: [],
    qualifiers: [], groups: [], optionFlags: 0, unknownAces: [],
  };
  if (!data || data.length < 4) return events;
  const r = new ByteReader(data);
  const head = String.fromCharCode(data[0], data[1], data[2], data[3]);
  if (head === 'ER>>') {
    while (r.remaining() >= 4) {
      const t = String.fromCharCode(...data.subarray(r.tell(), r.tell() + 4));
      r.skip(4);
      if (t === 'ER>>') {
        events.maxObjects = Math.max(300, r.i16());
        events.maxObjectInfo = r.i16();
        events.numberOfPlayers = r.i16();
        for (let i = 0; i < 17; i++) events.numberOfConditions.push(r.i16());
        const nq = r.i16();
        r.skip(4 * Math.max(0, nq));
      } else if (t === 'ERes') {
        r.i32();
      } else if (t === 'ERev') {
        const size = r.i32();
        const end = r.tell() + size;
        readGroups(r, end, ctx, events.groups);
        r.seek(end);
      } else {
        break; // '<<ER'
      }
    }
  } else if (opts.raw) {
    // Klik & Play: the caller passes the bare group stream
    readGroups(r, data.length, ctx, events.groups);
  } else {
    r.seek(head === 'Fra\0' ? 6 : 0);
    const size = r.u32();
    const end = Math.min(data.length, r.tell() + size);
    readGroups(r, end, ctx, events.groups);
  }
  // Backdrop-Objekte (Typ 0/1) haben in keinem Produkt Bedingungen: eine
  // solche Zeile ist Datenrest hinter der Ereignisliste (vam: Gruppe 214 mit
  // Hunderten "C(0,0)" und "A(0,0)") und wird verworfen
  const before = events.groups.length;
  events.groups = events.groups.filter((g) => !g.conditions.some((c) => c.objectType === 0 || c.objectType === 1));
  events.droppedGroups = before - events.groups.length;
  events.qualifiers = collectQualifiers(events.groups);
  events.unknownAces = [...ctx.unknown];
  return events;
}
