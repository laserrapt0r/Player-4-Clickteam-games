// Klik & Play 1 game file (.gam, 'GAME' + u16 0x0126), reconstructed from
// the test corpus (no public documentation; see docs/knp-format.md). The
// .gam holds header, frames, objects, placements and events; images,
// sounds, music and fonts live in the bank files beside it (knpbanks.js).
//
// Header (absolute offsets): char name[80] @6, author[80] @0x56,
// company[80] @0xA6, u16 graphic mode @0xF6, u16 window w/h @0xF8/0xFA,
// RGB0 border @0xFC, u16 application flags @0x100 (0x100 menu bar, 0x80 menu
// hidden, 0x200 maximized, 0x01 heading when maximized), u16 control type[4] @0x108,
// u16 keys[4][6] @0x110 (up, down, left, right, fire 1, fire 2), i32 lives
// @0x140 (+min/max), i32 score @0x14C (+min/max), u32 palette DIB offset
// @0x158, u16 frame count @0x15C,
// u32 frame offsets[256] @0x162 (entry 0 = the icon at 0x766, frame k at
// entry k + 1), u16 frame handles[256] @0x566 (handle -> frame index).
// 0x766: 32x32 4-bit icon + mask, 0x9E6: 128x96 preview DIB.
//
// Frame (offsets relative to its start): u16 w/h @4/6, char name[32] @8,
// password[10] @0x28, u16 kind @0x32 (1 level, 2 picture, 3 FLI/FLC
// animation), u16 number @0x34, u32 data size @0x38 (a 64x48 preview DIB
// follows), u16 display time in seconds @0x3C (picture/animation frames),
// u16 placement count @0x70, u16 object count @0x76, objects from 0x7C.
// Object: 0x3E-byte head (name[22], u16 ?, RGB0 colour 1 @0x18, colour 2
// @0x1C, u16 fill @0x20 (2 = gradient top to bottom, 0x12 left to right),
// u16 w/h @0x22/0x24, u8 type @0x2A
// (0 quick backdrop, 1 backdrop, 2 active, 3 text, 4 question, 5 score,
// 6 lives, 7 counter, 0xFF deleted = head only), u8 obstacle/flags @0x2B,
// u16 event number @0x32, u16 image @0x36 (backdrop picture / motif)),
// then u16 size + an object-data block in The Games Factory's layout
// (checksum, movement, animations, version 0x113, counter, text/display;
// tgf.js readers) and the editor icon as an image record.
// Placements: u16 table count, u32 table[count], 32-byte records
// (u16 object, i16 x, i16 y, u8 type, ...; quick backdrops: RGB0 colours
// @0x10/0x14, u16 w/h @0x1A/0x1C; u16 parent @0x1E, see placementParent). Then the events: 'Fra\0', u16 0x113,
// u16 size, TGF groups with a 10-byte head (no identifier/undo).

import { readAnimations, readMovement, readText, readCounterParts, placementParent, oldFill } from './tgf.js';
import { convertOldEvents } from './oldevents.js';
import { KNP_PALETTE, readKnpImages, readKnpSounds, readKnpMusic, readKnpFonts, decodeKnpImage } from './knpbanks.js';
import { decodeKnpPicture, decodeFlic } from './knppicture.js';
import { defaultMenuData } from './menu.js';
import { t, tError } from '../i18n.js';

export const KNP_VERSION = 0x0126;

// 'GAME' or 'PAME' (protected: no icon/preview, frame names blanked; the
// frame table is the same) + u16 0x0126
export function isKnpData(u8, at = 0) {
  return !!u8 && u8.length >= at + 0x200 && (u8[at] === 0x47 || u8[at] === 0x50) && u8[at + 1] === 0x41
    && u8[at + 2] === 0x4d && u8[at + 3] === 0x45 && u8[at + 4] === 0x26 && u8[at + 5] === 0x01;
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

const HEAD = 0x3e;

// Object list of a level frame; returns [{index, name, type, head, data}],
// end offset.
function readObjects(u8, dv, fo, count, end, isProtected = false) {
  const out = [];
  let o = fo + 0x7c;
  for (let index = 0; index < count; index++) {
    if (o + HEAD > end) throw tError('knp: ', 'fmt.knpObjectList', { index, count });
    const head = u8.subarray(o, o + HEAD);
    const type = head[0x2a];
    const obj = { index, name: cstr(head, 0, 22), type, head, data: null, icon: null };
    o += HEAD;
    if (type !== 0xff) {
      const size = dv.getUint16(o, true);
      if (size < 2 || o + size > end) throw tError('knp: ', 'fmt.knpObjectSize', { index, name: obj.name, size });
      obj.data = u8.subarray(o + 2, o + size); // starts at the checksum, like TGF's block
      o += size;
      if (isProtected) { out.push(obj); continue; } // protected files drop the editor icons
      if (o + 24 > end) throw tError('knp: ', 'fmt.knpObjectIcon', { index });
      const iconSize = dv.getUint32(o + 6, true);
      obj.icon = u8.subarray(o, o + 24 + iconSize);
      o += 24 + iconSize;
    }
    out.push(obj);
  }
  return { objects: out, end: o };
}

// K&P object-data block (from the checksum): u16 checksum, movement,
// animations, version (0x113), counter value, text/display, two spare
// words; sub-blocks follow, each preceded by its u16 size.
function commonOf(data) {
  if (!data || data.length < 12) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = (o) => (o + 2 <= data.length ? dv.getUint16(o, true) : 0);
  return {
    dv, data, u16,
    movementOffset: u16(2),
    animationsOffset: u16(4),
    version: u16(6),
    counterOffset: u16(8),
    systemOffset: u16(10),
    flags: 0, qualifiers: [], extensionOffset: 0, valuesOffset: 0, newFlags: 0, preferences: 0, identifier: '',
  };
}

function rgb(u8, o) { return { r: u8[o], g: u8[o + 1], b: u8[o + 2] }; }

// A Klik & Play text object has one font and one colour: the original draws
// every paragraph like the first one ("space" frame 1: "Press Space to
// start" red and large; helico frame 2: all messages in the italic of
// paragraph 1). The records of the other paragraphs only hold fill values
// (font 0xFFFF in the second, 0 from the third on, colour 0,0,128). In a
// question object the first answer (paragraph 2) carries the font and colour
// of all answers.
function knpParagraphs(text, type) {
  const ps = text.paragraphs;
  const from = type === 4 ? 1 : 0;
  for (let i = from + 1; i < ps.length; i++) {
    ps[i].font = ps[from].font;
    ps[i].color = { ...ps[from].color };
  }
  return text;
}

function buildItem(key, obj) {
  const head = obj.head;
  const hdv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const width = hdv.getUint16(0x22, true);
  const height = hdv.getUint16(0x24, true);
  const t = obj.type;
  const item = {
    handle: key, objectType: t, name: obj.name, flags: {},
    inkEffect: 0, inkEffectValue: 0, transparent: true, antialias: false,
    properties: null, knpIndex: obj.index, knpHeadFlags: head[0x2b],
  };
  const c = commonOf(obj.data);
  const p = {
    kind: 'common', flags: {}, newFlags: { VisibleAtStart: true }, preferences: {},
    qualifiers: [], values: [0, 0, 0], strings: [],
    animations: null, movements: [], counter: null, counters: null, text: null, extension: null,
    width, height, identifier: '',
  };
  if (c) {
    if (c.animationsOffset) p.animations = readAnimations(c);
    if (t === 2) p.movements = readMovement(c);
    if (t === 3 || t === 4) p.text = knpParagraphs(readText(c, width, height), t);
    if (t === 5 || t === 6 || t === 7) Object.assign(p, readCounterParts(c, t, width, height));
  }
  // head flag 0x08 (text and question objects): not shown at frame start,
  // only through Display text / Ask question / Create object
  if (head[0x2b] & 0x08) p.newFlags.VisibleAtStart = false;
  item.properties = p;
  return item;
}

function readPlacements(u8, dv, o, count, end) {
  const tableCount = dv.getUint16(o, true);
  const base = o + 2 + 4 * tableCount;
  const recs = [];
  for (let i = 0; i < count && base + 32 * i + 32 <= end; i++) {
    const r = base + 32 * i;
    recs.push({
      object: dv.getUint16(r, true),
      x: dv.getInt16(r + 2, true),
      y: dv.getInt16(r + 4, true),
      type: u8[r + 6],
      flags: u8[r + 7],
      eventNumber: dv.getUint16(r + 12, true),
      color1: rgb(u8, r + 16),
      color2: rgb(u8, r + 20),
      fill: dv.getUint16(r + 24, true),
      width: dv.getUint16(r + 26, true),
      height: dv.getUint16(r + 28, true),
      parent: dv.getUint16(r + 30, true),
    });
  }
  return { recs, end: base + 32 * count };
}

// The game palette (8-bit images index it): the colour table of the
// preview DIB whose offset is stored at 0x158 (BITMAPINFOHEADER, then 256
// BGR0 entries). Most games keep the default table (KNP_PALETTE, the same
// apart from black spare slots); protected files store no offset.
function gamePalette(u8, dv) {
  const o = dv.getUint32(0x158, true);
  if (!o || o + 40 + 1024 > u8.length || dv.getUint32(o, true) !== 40 || dv.getUint16(o + 14, true) !== 8) return KNP_PALETTE;
  const pal = [];
  for (let i = 0; i < 256; i++) {
    const p = o + 40 + 4 * i;
    // unused slots are black; like the Fusion import keep them at 080000
    // (only index 0 stands for transparency)
    const black = i && !u8[p] && !u8[p + 1] && !u8[p + 2];
    pal.push({ r: black ? 8 : u8[p + 2], g: u8[p + 1], b: u8[p], a: 255 });
  }
  return pal;
}

// 16-colour games (mode 5) keep a 4-bit DIB with 16 entries.
function gamePalette16(u8, dv) {
  const o = dv.getUint32(0x158, true);
  if (!o || o + 40 + 64 > u8.length || dv.getUint32(o, true) !== 40 || dv.getUint16(o + 14, true) !== 4) return null;
  const pal = [];
  for (let i = 0; i < 16; i++) pal.push({ r: u8[o + 42 + 4 * i], g: u8[o + 41 + 4 * i], b: u8[o + 40 + 4 * i], a: 255 });
  return pal;
}

// Frame handles: u16[256] @0x566, handle -> frame index (0xFFFF = free).
// Frame jumps store the handle (e.g. 3dbounce [0,3,4,2,1,5], K&PTRIS [1,0]).
function readFrameHandles(dv) {
  const t = [];
  for (let i = 0; i < 256; i++) {
    const v = dv.getUint16(0x566 + 2 * i, true);
    t.push(v === 0xffff ? -1 : v);
  }
  while (t.length && t[t.length - 1] === -1) t.pop();
  return t.length ? t : null;
}

const frameKey = (frame, index) => ((frame + 1) << 16) | (index & 0x7fff);

// banks: { img, snd, mus, mtf } (Uint8Array or null)
export function parseKnp(u8, { banks = {}, name: fileName = '' } = {}) {
  if (!isKnpData(u8)) throw tError('knp: ', 'fmt.knpNotGame');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const frameCount = dv.getUint16(0x15c, true);
  const palette = gamePalette(u8, dv);
  const controls = [];
  for (let i = 0; i < 4; i++) {
    const k = (j) => dv.getUint16(0x110 + 12 * i + 2 * j, true);
    controls.push({
      controlType: dv.getUint16(0x108 + 2 * i, true),
      keys: { up: k(0), down: k(1), left: k(2), right: k(3), button1: k(4), button2: k(5), button3: 32, button4: 13 },
    });
  }
  const gd = {
    isOld: 'knp',
    oldFormat: { family: 'knp', magic: u8[0] === 0x50 ? 'PAME' : 'GAME', protected: u8[0] === 0x50, version: KNP_VERSION, label: u8[0] === 0x50 ? `Klik & Play, ${t('fmt.protected')}` : 'Klik & Play' },
    unicode: false, productBuild: 0, twoFivePlus: false,
    name: cstr(u8, 6, 80) || fileName,
    author: cstr(u8, 0x56, 80),
    copyright: cstr(u8, 0xa6, 80),
    header: {
      windowWidth: dv.getUint16(0xf8, true) || 640,
      windowHeight: dv.getUint16(0xfa, true) || 480,
      frameRate: 50,
      initialScore: dv.getInt32(0x14c, true) || 0,
      initialLives: dv.getInt32(0x140, true) || 3,
      numberOfFrames: frameCount,
      borderColor: rgb(u8, 0xfc),
      controls, flags: {}, newFlags: {},
      // application flags, the same word as in TGF and Fusion (menubar.js):
      // 0x100 menu bar, 0x80 menu hidden, 0x200 maximized, 0x01 heading
      // when maximized
      menuFlagsWord: dv.getUint16(0x100, true),
      // 0x400: die Laufzeit mischt Samples (bis zu vier Stimmen, auch
      // dasselbe Sample mehrfach) statt jedes neue das laufende ersetzen
      // zu lassen – audio.js playMixed, docs/knp-format.md „Samples“
      blockMixer: (dv.getUint16(0x100, true) & 0x400) !== 0,
      mode: dv.getUint16(0xf6, true),
    },
    globalValues: { items: [] }, globalStrings: { items: [] },
    frameItems: new Map(), frames: [], frameHandles: readFrameHandles(dv),
    images: readKnpImages(banks.img, palette, gamePalette16(u8, dv)),
    sounds: readKnpSounds(banks.snd),
    music: readKnpMusic(banks.mus),
    fontBank: readKnpFonts(banks.mtf),
    fonts: [], extensions: [], warnings: [],
    palette,
    // Klik & Play stores no menu: the runtime shows its own "Game / Options
    // / Help" when the header asks for a menu bar
    menuData: (dv.getUint16(0x100, true) & 0x100) ? defaultMenuData('knp') : null,
  };
  if (!banks.img) gd.warnings.push(t('fmt.knpNoImg'));

  for (let fi = 0; fi < frameCount; fi++) {
    const fo = dv.getUint32(0x166 + 4 * fi, true);
    const frame = {
      name: `Frame ${fi + 1}`, width: gd.header.windowWidth, height: gd.header.windowHeight,
      background: { r: 255, g: 255, b: 255 }, flags: {}, palette,
      layers: [], instances: [], eventsData: null, parsedEvents: null, knpFrame: fi,
    };
    gd.frames.push(frame);
    if (!fo || fo + 0x7c > u8.length) { gd.warnings.push(t('fmt.frameOffset', { n: fi + 1 })); continue; }
    frame.width = dv.getUint16(fo + 4, true) || frame.width;
    frame.height = dv.getUint16(fo + 6, true) || frame.height;
    frame.name = cstr(u8, fo + 8, 32) || frame.name;
    const kind = dv.getUint16(fo + 0x32, true);
    const dataSize = dv.getUint32(fo + 0x38, true);
    const end = Math.min(u8.length, fo + dataSize);
    frame.knpKind = kind;
    if (kind === 1 && dataSize < 0x7c) { frame.parsedEvents = convertOldEvents(null, { flavor: 'knp' }); continue; } // empty level
    try {
      if (kind === 1) readLevel(gd, frame, u8, dv, fo, fi, end);
      else readMediaFrame(gd, frame, u8, dv, fo, fi, end, kind);
    } catch (e) {
      gd.warnings.push(`Frame ${fi + 1}: ${e.message.replace(/^knp: /, '')}`);
    }
  }
  if (!gd.frames.length) throw tError('knp: ', 'fmt.noFrames');
  return gd;
}

function readLevel(gd, frame, u8, dv, fo, fi, end) {
  const count = dv.getUint16(fo + 0x76, true);
  const { objects, end: objEnd } = readObjects(u8, dv, fo, count, end, u8[0] === 0x50);
  objects.forEach((o) => {
    if (o.type === 0xff || o.type === 0 || o.type === 1) return;
    gd.frameItems.set(frameKey(fi, o.index), buildItem(frameKey(fi, o.index), o));
  });
  const { recs, end: recEnd } = readPlacements(u8, dv, objEnd, dv.getUint16(fo + 0x70, true), end);
  let synthetic = 20000;
  let instanceId = 1;
  for (const rec of recs) {
    const o = objects[rec.object];
    if (!o || o.type === 0xff) continue;
    let key = frameKey(fi, rec.object);
    if (o.type === 0 || o.type === 1) {
      key = frameKey(fi, synthetic++);
      const head = o.head;
      const pic = head[0x36] | (head[0x37] << 8);
      const img = pic !== 0xffff ? gd.images.get(pic) : null;
      const obstacle = head[0x2b] & 3;
      let props;
      if (o.type === 1) {
        props = { kind: 'backdrop', obstacleType: obstacle, collisionMode: 0, image: img ? pic : -1,
          width: img?.width || 0, height: img?.height || 0 };
      } else {
        // colours and fill live in the object head; the placement only
        // repeats them (often stale), its width/height are authoritative
        // (fill word: tgf.js oldFill; bit 0x20 does not hide the backdrop:
        // 3dbounce frame 1, 0x22, shows its gradient in the original)
        const fill = oldFill(head[0x20] | (head[0x21] << 8));
        props = { kind: 'quickBackdrop', obstacleType: obstacle, collisionMode: 0,
          width: rec.width || (head[0x22] | (head[0x23] << 8)), height: rec.height || (head[0x24] | (head[0x25] << 8)),
          shape: { borderSize: 0, borderColor: null, shapeType: 2, fillType: img ? 3 : fill.fillType,
            color1: rgb(head, 0x18), color2: rgb(head, 0x1c), gradientFlags: fill.gradientFlags, image: img ? pic : -1 } };
      }
      gd.frameItems.set(key, {
        handle: key, objectType: o.type, name: o.name, flags: {}, inkEffect: 0, inkEffectValue: 0,
        transparent: true, properties: props, knpIndex: rec.object,
      });
    }
    frame.instances.push({ handle: instanceId++, objectInfo: key, x: rec.x, y: rec.y, ...placementParent(rec.parent, (i) => frameKey(fi, i)), layer: 0, knpFlags: rec.flags });
  }
  // events
  let ev = recEnd;
  if (ev + 8 <= end && u8[ev] === 0x46 && u8[ev + 1] === 0x72 && u8[ev + 2] === 0x61 && u8[ev + 3] === 0) {
    const size = dv.getUint16(ev + 6, true);
    const block = u8.subarray(ev + 8, Math.min(end, ev + 6 + size));
    frame.knpEventsData = block; // raw groups (the runtime reads parsedEvents)
    frame.parsedEvents = convertOldEvents(block, {
      flavor: 'knp',
      raw: true,
      mapObject: (oi) => ((oi & 0x8000) ? oi : frameKey(fi, oi)),
      objectTypeOf: (oi) => objects[oi]?.type,
    });
    if (frame.parsedEvents.unknownAces.length) gd.warnings.push(t('fmt.frameAces', { n: fi + 1, list: frame.parsedEvents.unknownAces.join(', ') }));
  } else {
    gd.warnings.push(t('fmt.frameNoEvents', { n: fi + 1 }));
  }
}

// Picture (kind 2: GIF/PCX/BMP file) and animation (kind 3: FLI/FLC) frames:
// one full-frame object. u16 @0x3C is the display time in seconds: the
// frame ends after that time (an animation plays once and holds its last
// picture: begone frame 1, value 11, plays 4.1 s and stays until 11.0 s;
// the picture "scenec" of begone2, value 10, stays 10.0 s). 0 = an
// animation ends with its last picture (seawar frame 1), a picture waits.
// A mouse click ends both at once; keys do nothing (measured on the
// original: Space, Return, Esc, a letter - during the animation, while it
// holds, and on the picture).
function readMediaFrame(gd, frame, u8, dv, fo, fi, end, kind) {
  const body = u8.subarray(fo + 0x70, end);
  const key = frameKey(fi, 0);
  let images = [];
  let delay = 0;
  if (kind === 3) {
    const flic = decodeFlic(body);
    if (!flic) throw tError('', 'fmt.fliUnreadable');
    images = flic.frames;
    delay = flic.delayMs;
  } else {
    const pic = decodeKnpPicture(body);
    if (!pic) throw tError('', 'fmt.pictureUnreadable');
    images = [pic];
  }
  const base = 0x100000 + fi * 0x1000;
  const frames = images.map((im, i) => {
    const h = base + i;
    gd.images.set(h, { handle: h, width: im.width, height: im.height, gfxMode: 4, hotspotX: 0, hotspotY: 0,
      actionX: 0, actionY: 0, transparent: { r: -1, g: -1, b: -1 }, rgba: im.rgba });
    return h;
  });
  const speed = delay ? Math.max(1, Math.min(100, Math.round(1000 / delay / 50 * 100))) : 100;
  const dir = { index: 0, minSpeed: speed, maxSpeed: speed, repeat: 1, backTo: 0, frames, speed };
  const directions = new Array(32).fill(null);
  directions[0] = dir;
  gd.frameItems.set(key, {
    handle: key, objectType: 2, name: kind === 3 ? 'Animation' : 'Bild', flags: {}, inkEffect: 0, inkEffectValue: 0,
    transparent: false, knpIndex: 0,
    properties: {
      kind: 'common', flags: {}, newFlags: { VisibleAtStart: true }, preferences: {}, qualifiers: [],
      values: [0, 0, 0], strings: [], animations: new Map([[0, { index: 0, directions }]]),
      movements: [], counter: null, counters: null, text: null, extension: null,
      width: images[0]?.width || 0, height: images[0]?.height || 0, identifier: '',
    },
  });
  const w = images[0]?.width || frame.width;
  const h = images[0]?.height || frame.height;
  frame.width = Math.max(frame.width, w);
  frame.height = Math.max(frame.height, h);
  frame.background = { r: 0, g: 0, b: 0 };
  frame.instances.push({ handle: 1, objectInfo: key, x: 0, y: 0, parentType: 0, layer: 0 });
  frame.knpSeconds = dv.getUint16(fo + 0x3c, true);
  frame.parsedEvents = mediaFrameEvents(key, kind === 3, frame.knpSeconds);
}

// "after N seconds -> next frame" (N > 0), "animation finished -> next
// frame" (animation, N = 0), "mouse click -> next frame"
function mediaFrameEvents(key, isAnimation, seconds = 0) {
  const grp = (conditions) => ({
    flags: 0, isRestricted: 0, restrictCpt: 0, identifier: 0, undo: 0, conditions,
    actions: [{ objectType: -3, num: 0, objectInfo: 0, objectInfoList: -1, flags: 0, otherFlags: 0, defType: 0, parameters: [] }],
  });
  const cond = (objectType, num, objectInfo = 0, parameters = []) => ({
    objectType, num, objectInfo, objectInfoList: -1, flags: 0, otherFlags: 0, defType: 0, identifier: 0, parameters,
  });
  const groups = [];
  if (seconds > 0) groups.push(grp([cond(-4, -3, 0, [{ code: 2, value: { timer: seconds * 1000, loops: 0 } }])])); // timer equals
  else if (isAnimation) groups.push(grp([cond(2, -2, key, [{ code: 10, value: 0 }])]));
  groups.push(grp([cond(-6, -5, 0, [{ code: 32, value: { button: 0, double: false } }])])); // mouse click
  return {
    maxObjects: 300, maxObjectInfo: 0, numberOfPlayers: 1, numberOfConditions: [],
    qualifiers: [], groups, optionFlags: 0, unknownAces: [],
  };
}

export { decodeKnpImage };
