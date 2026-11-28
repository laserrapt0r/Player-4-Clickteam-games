// Frame Events chunk (id 13117 inside a Frame chunk): the game-logic
// "bytecode". Port of CTFAK Events.cs + parameter loaders, cross-checked
// against anaconda mmfparser (chunkloaders/events.pyx,
// parameters/loaders.py, expressions/loader.pyx).
//
// Stream layout: a sequence of 4-byte tagged records
//   'ER>>' header  (max objects/objectInfo/players, 17 condition counters,
//                   qualifier list)
//   'ERes' event count (size only; ignored)
//   'ERev' event group data (size, then EventGroups back to back)
//   'ERop' option flags
//   '<<ER' end
//
// Every group / condition / action / parameter / expression token carries its
// own size field, so unknown payloads are skipped safely.

// ACE flag bit names (anaconda ACE_FLAGS / ACE_OTHERFLAGS, group GROUP_FLAGS)
export const ACE_FLAG_NAMES = [
  'repeat', 'done', 'default', 'doneBeforeFadeIn', 'notDoneInStart',
  'always', 'bad', 'badObject', null, 'notable',
];
export const ACE_OTHERFLAG_NAMES = [
  'not', 'notable', 'monitorable', 'toDelete', 'newSound',
];
export const GROUP_FLAG_NAMES = [
  'once', 'notAlways', 'repeat', 'noMore', 'shuffle', 'editorMark',
  'undoMark', 'complexGroup', 'breakpoint', 'alwaysClean', 'originGroup',
  'stopInGroup', 'orLogical', 'grouped', 'inActive', 'noGood',
];

const HEADER = 'ER>>';
const EVENT_COUNT = 'ERes';
const EVENTGROUP_DATA = 'ERev';
const EVENT_OPTIONS = 'ERop';
const END = '<<ER';

// ------------------------------------------------------------- expressions

// One expression token: {objectType, num, objectInfo?, objectInfoList?, value?}
// System object (-1) nums 0/3/23/24/50 carry immediate values; object tokens
// (objectType >= 2 or -7) carry objectInfo/objectInfoList, plus an alterable
// index for nums 16 (AlterableValue) / 19 (AlterableString).
function readExpression(reader, settings) {
  const start = reader.tell();
  const objectType = reader.i16();
  const num = reader.i16();
  if (objectType === 0 && num === 0) return null; // terminator (no size field)

  const size = reader.u16();
  const token = { objectType, num };

  if (objectType === -1 && (num === 0 || num === 3 || num === 23 || num === 24 || num === 50)) {
    switch (num) {
      case 0: // Long
        token.value = reader.i32();
        break;
      case 3: // String
        token.value = reader.string(settings.unicode);
        break;
      case 23: // Double (f64 followed by a redundant f32)
        token.value = reader.f64();
        break;
      case 24: // GlobalValue: oi/oiList that "servent a rien", then index
      case 50: // GlobalString
        reader.skip(4);
        token.value = reader.i16();
        break;
    }
  } else if (objectType >= 2 || objectType === -7) {
    token.objectInfo = reader.u16();
    token.objectInfoList = reader.i16();
    if (num === 16 || num === 19) token.value = reader.i16(); // alterable index
  }

  reader.seek(start + size);
  return token;
}

// Expression parameter: comparison operator + token list until (0,0).
function readExpressionParameter(reader, settings) {
  const comparison = reader.i16();
  const items = [];
  for (;;) {
    const token = readExpression(reader, settings);
    if (token === null) break;
    items.push(token);
  }
  return { comparison, items };
}

// -------------------------------------------------------------- parameters

function readPosition(reader) {
  return {
    objectInfoParent: reader.u16(),
    flags: reader.i16(),
    x: reader.i16(),
    y: reader.i16(),
    slope: reader.i16(),
    angle: reader.i16(),
    direction: reader.i32(),
    typeParent: reader.i16(),
    objectInfoList: reader.i16(),
    layer: reader.i16(),
  };
}

function readMultipleVariables(reader) {
  const flags = reader.i32();
  const flagMasks = reader.i32();
  const flagValues = reader.i32();
  let mask = 1;
  let nValues = 0;
  for (; nValues < 4; nValues++) {
    if ((flags & mask) === 0) break;
    mask <<= 4;
  }
  const values = [];
  let maskDouble = 4;
  for (let i = 0; i < nValues; i++) {
    const isDouble = (flags & maskDouble) !== 0;
    const index = reader.i32();
    const op = reader.i32();
    let value;
    if (isDouble) {
      value = reader.f64();
    } else {
      value = reader.i32();
      reader.skip(4);
    }
    values.push({ index, op, value, isDouble });
    maskDouble <<= 4;
  }
  return { flags, flagMasks, flagValues, values };
}

// Decode one parameter payload by code. The caller seeks past the payload
// with the parameter's size field afterwards, so partial decodes are safe.
function readParameterValue(code, reader, settings) {
  switch (code) {
    case 1: // OBJECT
      return {
        objectInfoList: reader.i16(),
        objectInfo: reader.u16(),
        objectType: reader.i16(),
      };
    case 2: // TIME
      return { timer: reader.i32(), loops: reader.i32() };
    case 42: // CMPTIME
      return { timer: reader.i32(), loops: reader.i32(), comparison: reader.i16() };
    case 3: case 4: case 10: case 11: case 12: case 17: case 26: case 31:
    case 43: case 49: case 50: case 57: case 58: case 60: case 61: // SHORT-ish
      return reader.i16();
    case 5: case 25: case 29: case 34: case 48: case 56: case 67: case 70: // INT
      return reader.i32();
    case 6: case 7: case 35: case 36: // SAMPLE / MUSIC
      return {
        handle: reader.i16(),
        flags: reader.u16(),
        name: reader.string(settings.unicode),
      };
    case 9: case 21: { // CREATE / SYSCREATE
      const position = readPosition(reader);
      return {
        position,
        objectInstance: reader.u16(),
        objectInfo: reader.u16(),
      };
    }
    case 13: // EVERY
      return { delay: reader.i32(), compteur: reader.i32() };
    case 14: case 44: // KEY / VMKEY
      return reader.u16();
    case 15: case 22: case 23: case 27: case 28: case 45: case 46:
    case 52: case 53: case 54: case 59: case 62: // EXPRESSION variants
      return readExpressionParameter(reader, settings);
    case 16: // POSITION
      return readPosition(reader);
    case 18: { // SHOOT
      const position = readPosition(reader);
      const objectInstance = reader.u16();
      const objectInfo = reader.u16();
      reader.skip(4); // free
      return { position, objectInstance, objectInfo, shootSpeed: reader.i16() };
    }
    case 19: // ZONE
      return { x1: reader.i16(), y1: reader.i16(), x2: reader.i16(), y2: reader.i16() };
    case 24: { // COLOUR
      const r = reader.byte(), g = reader.byte(), b = reader.byte();
      reader.byte();
      return { r, g, b };
    }
    case 32: // CLICK
      return { button: reader.byte(), double: reader.byte() !== 0 };
    case 33: { // PROGRAM
      const flags = reader.i16();
      const start = reader.tell();
      const filename = reader.ascii();
      reader.seek(start + 260);
      return { flags, filename, command: reader.ascii() };
    }
    case 37: // REMARK (LogFont + colors + id; not needed, skipped by size)
      return null;
    case 38: // GROUP
      return {
        flags: reader.u16(),
        id: reader.u16(),
        name: reader.string(settings.unicode),
      };
    case 39: // GROUPOINTER
      return { pointer: reader.i32(), id: reader.i16() };
    case 40: case 63: // FILENAME
    case 41: case 64: // STRING / FASTLOOPNAME
      return reader.string(settings.unicode);
    case 47: case 51: // INKEFFECT / FLAG: two shorts
      return { value1: reader.i16(), value2: reader.i16() };
    case 55: { // EXTENSION data blob
      const size = reader.i16();
      const type = reader.i16();
      const extCode = reader.i16();
      return { type, code: extCode, data: reader.bytesCopy(Math.max(0, size - 6)) };
    }
    case 68: // MULTIPLEVARIABLES (2.5 packed alterable comparisons)
      return readMultipleVariables(reader);
    case 69: { // CHILDEVENT
      const count = reader.i32();
      const ois = [];
      for (let i = 0; i < count * 2; i++) ois.push(reader.i16());
      reader.skip(4);
      return { ois };
    }
    default:
      return null; // unknown code; payload skipped via size field
  }
}

function readParameter(reader, settings) {
  const start = reader.tell();
  const size = reader.i16();
  const code = reader.i16();
  const value = readParameterValue(code, reader, settings);
  reader.seek(start + size);
  return { code, value };
}

// ------------------------------------------------------- conditions/actions

function readCondition(reader, settings) {
  const start = reader.tell();
  const size = reader.u16();
  const cond = {
    objectType: reader.i16(),
    num: reader.i16(),
    objectInfo: reader.u16(),
    objectInfoList: reader.i16(),
    flags: reader.i8(),
    otherFlags: reader.i8(),
  };
  const numberOfParameters = reader.byte();
  cond.defType = reader.byte();
  cond.identifier = reader.i16();
  cond.parameters = [];
  for (let i = 0; i < numberOfParameters; i++) {
    cond.parameters.push(readParameter(reader, settings));
  }
  reader.seek(start + size);
  return cond;
}

function readAction(reader, settings) {
  const start = reader.tell();
  const size = reader.u16();
  const act = {
    objectType: reader.i16(),
    num: reader.i16(),
    objectInfo: reader.u16(),
    objectInfoList: reader.i16(),
    flags: reader.i8(),
    otherFlags: reader.i8(),
  };
  const numberOfParameters = reader.byte();
  act.defType = reader.byte();
  act.parameters = [];
  for (let i = 0; i < numberOfParameters; i++) {
    act.parameters.push(readParameter(reader, settings));
  }
  reader.seek(start + size);
  return act;
}

// CTFAK Fixer: normalize 2.5 opcode variants back to their MMF2 numbers so
// name tables (and later the runtime) only see one opcode per operation.
function fixCondition(cond) {
  let num = cond.num;
  // Alterable value comparisons (-42/-43 on real objects) -> -27
  if ((num === -42 || num === -43) && cond.objectType !== -1) num = -27;
  // Global value comparisons (system -28..-33) -> -8 CompareGlobalValue
  if (cond.objectType === -1 && num >= -33 && num <= -28) num = -8;
  cond.num = num;
}

function fixAction(act) {
  if (act.objectType !== -1) return;
  const num = act.num;
  if (num === 27 || num === 28 || num === 29 || num === 30) act.num = 3; // SetGlobalValue
  else if (num === 35 || num === 32 || num === 33 || num === 34) act.num = 4; // SubtractGlobalValue
  else if (num === 31 || num === 36 || num === 37 || num === 38) act.num = 5; // AddGlobalValue
}

// Expand a 2.5 MultipleVariables condition (-25/-41) into the equivalent
// list of FlagOn/FlagOff/CompareAlterableValue conditions (port of the
// CTFAK Events.cs expansion). Returns the number of extra identifiers used.
function expandMultipleVariables(cond, multivar, out) {
  let extraIds = 0;

  // Alterable flags
  let cnt = 0;
  let mask = 1;
  for (;;) {
    if (mask === 0) break;
    if ((mask & multivar.flagMasks) !== 0) {
      out.push({
        objectType: cond.objectType,
        num: (mask & multivar.flagValues) === 0 ? -24 : -25, // FlagOff / FlagOn
        objectInfo: cond.objectInfo,
        objectInfoList: cond.objectInfoList,
        flags: cond.flags,
        otherFlags: cond.otherFlags,
        defType: cond.defType,
        identifier: cond.identifier + cnt,
        parameters: [{
          code: 22,
          value: { comparison: 0, items: [{ objectType: -1, num: 0, value: cnt }] },
        }],
      });
      extraIds++;
    }
    mask = (mask << 1) | 0;
    cnt++;
  }

  // Alterable values
  for (let j = 0; j < multivar.values.length; j++) {
    const val = multivar.values[j];
    out.push({
      objectType: cond.objectType,
      num: -27, // CompareAlterableValue
      objectInfo: cond.objectInfo,
      objectInfoList: cond.objectInfoList,
      flags: cond.flags,
      otherFlags: cond.otherFlags,
      defType: cond.defType,
      identifier: cond.identifier + j,
      parameters: [
        { code: 50, value: val.index },
        {
          code: 23,
          value: {
            comparison: val.op,
            items: [val.isDouble
              ? { objectType: -1, num: 23, value: val.value }
              : { objectType: -1, num: 0, value: val.value | 0 }],
          },
        },
      ],
    });
    extraIds++;
  }

  return extraIds;
}

// ------------------------------------------------------------ event groups

function readEventGroup(reader, settings, state) {
  const start = reader.tell();
  const size = reader.i16(); // negative: group length = -size
  const numberOfConditions = reader.byte();
  const numberOfActions = reader.byte();
  const flags = reader.u16();

  const group = {
    flags,
    isRestricted: 0,
    restrictCpt: 0,
    identifier: 0,
    undo: 0,
    conditions: [],
    actions: [],
  };

  if (!settings.old && settings.build >= 284) {
    reader.i16(); // "line"
    group.isRestricted = reader.i32();
    group.restrictCpt = reader.i32();
  } else {
    group.isRestricted = reader.i16();
    group.restrictCpt = reader.i16();
    group.identifier = reader.i16();
    group.undo = reader.i16();
  }

  for (let i = 0; i < numberOfConditions; i++) {
    const cond = readCondition(reader, settings);
    cond.identifier += state.identifierCounter;
    fixCondition(cond);

    if (cond.objectType === -1 && (cond.num === -27 || cond.num === -43)) {
      // 2.5 marker conditions with no MMF2 equivalent; dropped (CTFAK does
      // the same).
      continue;
    }
    if (cond.num === -25 || cond.num === -41) {
      const multiParam = cond.parameters.find((p) => p.code === 68 && p.value);
      if (multiParam) {
        state.identifierCounter +=
          expandMultipleVariables(cond, multiParam.value, group.conditions);
        continue;
      }
    }
    group.conditions.push(cond);
  }

  for (let i = 0; i < numberOfActions; i++) {
    const act = readAction(reader, settings);
    fixAction(act);
    if (act.objectType === -1 && act.num === 43) continue; // 2.5 marker; dropped
    if (act.num === 2 && act.parameters.length === 2) {
      // 2.5 combined "set X and Y" -> split into SetX + SetY
      group.actions.push({ ...act, num: 2, parameters: [act.parameters[0]] });
      group.actions.push({ ...act, num: 3, parameters: [act.parameters[1]] });
      continue;
    }
    group.actions.push(act);
  }

  reader.seek(start + Math.abs(size));
  return group;
}

// --------------------------------------------------------------- top level

// Parses a Frame Events payload (chunk 13117).
// settings: { unicode, build, old? } -- pass GameData's unicode/productBuild.
// Returns { maxObjects, maxObjectInfo, numberOfPlayers, numberOfConditions,
//           qualifiers, groups, optionFlags }.
export function parseEvents(reader, settings = {}) {
  const events = {
    maxObjects: 0,
    maxObjectInfo: 0,
    numberOfPlayers: 0,
    numberOfConditions: [],
    qualifiers: [],
    groups: [],
    optionFlags: 0,
  };
  const state = { identifierCounter: 0 };

  for (;;) {
    if (reader.remaining() < 4) break;
    const identifier = reader.ascii(4);
    if (identifier === HEADER) {
      events.maxObjects = reader.i16();
      events.maxObjectInfo = reader.i16();
      events.numberOfPlayers = reader.i16();
      for (let i = 0; i < 17; i++) events.numberOfConditions.push(reader.i16());
      const qualifierCount = reader.i16();
      for (let i = 0; i < qualifierCount; i++) {
        const objectInfo = reader.u16();
        const type = reader.i16();
        events.qualifiers.push({
          objectInfo,
          type,
          qualifier: objectInfo & 0x7ff,
        });
      }
    } else if (identifier === EVENT_COUNT) {
      reader.i32(); // size; groups are delimited in ERev anyway
    } else if (identifier === EVENTGROUP_DATA) {
      const size = reader.i32();
      const endPosition = reader.tell() + size;
      while (reader.tell() < endPosition) {
        events.groups.push(readEventGroup(reader, settings, state));
      }
    } else if (identifier === EVENT_OPTIONS) {
      events.optionFlags = reader.i32();
    } else if (identifier === END) {
      break;
    } else {
      throw new Error(`events: unknown record "${identifier}" at ${reader.tell() - 4}`);
    }
  }

  return events;
}
