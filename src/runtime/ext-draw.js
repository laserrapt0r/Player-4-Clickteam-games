// Extensions with a picture: system boxes (KcBoxA/KcBoxB), Text Blitter,
// Active Picture (kcpica) and picture boxes, Alpha Channel, line drawing,
// clock, bars, speech bubble; screen capture and image files; video players
// without a decoder.
//
// Sources: EDITDATA and numbers from Chowdren and anaconda (see
// ext-data.js); entries marked "derived" come from the object data and the
// way the games use them. `draw(ctx, inst, rt)` is called by
// render.js/drawInstance at the object's place in the drawing order, in
// playfield coordinates.

import { imageCanvas, drawTextBox } from './render.js';
import { act, cond, expr, nothing, clockExpressions } from './ext-data.js';
import { decodeBmp, encodeBmp } from './bmp.js';
import { t } from '../i18n.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = (v) => Math.trunc(num(v));
const css = (c) => `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`;
const rgbOf = (v) => ({ r: v & 255, g: (v >> 8) & 255, b: (v >> 16) & 255 });

function resize(inst, w, h) {
  if (w !== null) inst.ext.width = Math.max(0, int(w));
  if (h !== null) inst.ext.height = Math.max(0, int(h));
  inst.updateBoundingBox();
}
// LOGFONT with 16-bit fields (32 bytes face name)
function oldLogFont(r) {
  const f = { height: r.i16(), width: r.i16() };
  r.skip(4);
  f.weight = r.i16();
  f.italic = r.byte(); f.underline = r.byte();
  r.skip(6);
  const at = r.tell();
  f.faceName = r.ascii(32).replace(/\0[\s\S]*$/, '');
  r.seek(at + 32);
  return f;
}
// LOGFONT -> the override render.js/fontSpec takes
const fontOverride = (f) => ({ face: f.faceName || 'Arial', size: Math.abs(f.height) || 13, bold: f.weight >= 600, italic: !!f.italic, underline: !!f.underline });

// -------------------------------------------------------- KcBoxA / KcBoxB
// GetSysColor values of classic Windows (index 0–24)
const SYSTEM_COLOURS = [0xc8d0d4, 0x3a6ea5, 0x0a246a, 0x808080, 0xd4d0c8, 0xffffff, 0x000000, 0x000000, 0x000000, 0xffffff, 0xd4d0c8,
  0xd4d0c8, 0x808080, 0x0a246a, 0xffffff, 0xd4d0c8, 0x808080, 0x808080, 0x000000, 0xd4d0c8, 0xffffff, 0x404040, 0xd4d0c8, 0x000000, 0xffffe1]
  .map((v) => ({ r: v >> 16, g: (v >> 8) & 255, b: v & 255 }));
const NO_COLOUR = 0xffff;
function boxColour(v) {
  if (v >>> 0 === NO_COLOUR) return null;
  if (v & 0x80000000) return rgbOf(v & 0xffffff);
  return SYSTEM_COLOURS[v] ?? rgbOf(v & 0xffffff);
}
// action parameter "system colour index": the games pass RGB values too
const boxColourValue = (v) => (v >= 1 && v < SYSTEM_COLOURS.length ? SYSTEM_COLOURS[v] : v === NO_COLOUR ? null : rgbOf(v & 0xffffff));
const colourNumber = (c) => (c ? c.r | (c.g << 8) | (c.b << 16) : NO_COLOUR);

const F = { TOP: 1, VCENTER: 2, BOTTOM: 4, LEFT: 16, HCENTER: 32, RIGHT: 64, HYPERLINK: 1 << 14, IMG_TOPLEFT: 1 << 16, IMG_CENTER: 1 << 17, IMG_PATTERN: 1 << 18,
  BUTTON: 1 << 20, CHECKBOX: 1 << 21, BUTTON_BORDER: 1 << 22, HIDE_IMAGE: 1 << 24, DISABLED: 1 << 30 };

// system colours the numbered actions stand for (6–21 fill, 22–30 and
// 31–39 borders, 40–50 text)
const FILL_ACTIONS = [null, 21, 15, 20, 22, 16, 2, 12, 1, 13, 3, 24, 4, 0, 5, 6];
const BORDER_ACTIONS = [null, 21, 15, 20, 22, 16, 10, 11, 6];
const TEXT_ACTIONS = [null, 20, 16, 18, 9, 17, 14, 19, 23, 7, 8];
const colourActions = (from, list, key) => Object.fromEntries(list.map((c, i) => [from + i, act((inst) => { inst.ext[key] = c === null ? null : SYSTEM_COLOURS[c]; })]));

const SystemBox = {
  create(inst, r, rt) {
    const s = { width: 32, height: 32, flags: 0, fill: null, border1: null, border2: null, image: -1, textColour: null, margin: [0, 0, 0, 0], text: '', tooltip: '', font: null, checked: false, pressed: false };
    try {
      s.width = r.i16(); s.height = r.i16();
      s.flags = r.i32();
      s.fill = boxColour(r.i32()); s.border1 = boxColour(r.i32()); s.border2 = boxColour(r.i32());
      s.image = r.i16(); r.skip(2);
      s.textColour = boxColour(r.i32());
      s.margin = [r.i16(), r.i16(), r.i16(), r.i16()];
      s.font = fontOverride(oldLogFont(r));
      r.skip(40);
      r.seek(Math.ceil(r.tell() / 8) * 8);
      const offset = r.tell() + 4;
      r.i32();
      r.seek(offset);
      const text = r.string(!!rt.game.unicode).split('\\n');
      s.tooltip = text.length > 1 ? text.pop() : '';
      s.text = text.join('\n');
    } catch { /* short */ }
    s.showImage = !(s.flags & F.HIDE_IMAGE);
    s.enabled = !(s.flags & F.DISABLED);
    inst.ext = s;
    inst.updateBoundingBox();
  },
  draw(ctx, inst, rt) {
    const s = inst.ext;
    const [x, y, w, h] = [Math.round(inst.x1), Math.round(inst.y1), s.width, s.height];
    if (w <= 0 || h <= 0) return;
    if (s.fill) { ctx.fillStyle = css(s.fill); ctx.fillRect(x, y, w, h); }
    const picture = s.showImage && s.image >= 0 ? imageCanvas(rt.game, s.image) : null;
    if (picture) {
      ctx.save();
      ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      if (s.flags & F.IMG_PATTERN) tile(ctx, picture, x, y, w, h);
      else if (s.flags & F.IMG_CENTER) ctx.drawImage(picture, x + ((w - picture.width) >> 1), y + ((h - picture.height) >> 1));
      else ctx.drawImage(picture, x, y);
      ctx.restore();
    }
    const down = (s.flags & F.BUTTON) && s.enabled && ((rt.input?.mouseDown?.[0] && rt.events?.mouseOver(inst)) || s.checked);
    const [light, dark] = down ? [s.border2, s.border1] : [s.border1, s.border2];
    if (light) { ctx.fillStyle = css(light); ctx.fillRect(x, y, w, 1); ctx.fillRect(x, y, 1, h); }
    if (dark) { ctx.fillStyle = css(dark); ctx.fillRect(x, y + h - 1, w, 1); ctx.fillRect(x + w - 1, y, 1, h); }
    if (s.text && s.textColour) {
      const [l, tp, rt2, b] = s.margin;
      // text flags as in paragraphs: 1 centre, 2 right, 4 middle, 8 bottom
      const flags = { HorizontalCenter: !!(s.flags & F.HCENTER), RightAligned: !!(s.flags & F.RIGHT), VerticalCenter: !!(s.flags & F.VCENTER), BottomAligned: !!(s.flags & F.BOTTOM) };
      const d = down ? 1 : 0;
      drawTextBox(ctx, rt.game, { x: x + l + d, y: y + tp + d, w: Math.max(1, w - l - rt2), h: Math.max(1, h - tp - b), text: s.text, color: s.textColour, fontHandle: -1, fontOverride: s.font, flags, clip: true });
    }
  },
  click(inst) {
    const s = inst.ext;
    if (!s.enabled) return false;
    if (s.flags & F.CHECKBOX) s.checked = !s.checked;
    return true;
  },
  conditions: {
    0: { clickTrigger: true, check: (interp, e) => clicked(interp, e, F.BUTTON) }, // button clicked
    1: cond((inst) => inst.ext.enabled),
    2: cond((inst) => inst.ext.checked),
    3: { clickTrigger: true, check: (interp, e) => clicked(interp, e, 0) }, // left click on the object
    4: cond((inst, a, interp) => interp.rt.input.mouseClicked[1] && interp.mouseOver(inst)),
    5: cond((inst, a, interp) => interp.mouseOver(inst)),
    6: cond((inst) => inst.ext.showImage),
    7: cond(() => false),
  },
  actions: {
    0: act((inst, a) => resize(inst, a(0), a(1))),
    1: act((inst, a) => inst.setPosition(int(a(0)), int(a(1)))),
    2: act((inst) => { inst.ext.enabled = true; }),
    3: act((inst) => { inst.ext.enabled = false; }),
    4: act((inst) => { inst.ext.checked = true; }),
    5: act((inst) => { inst.ext.checked = false; }),
    ...colourActions(6, FILL_ACTIONS, 'fill'),
    ...colourActions(22, BORDER_ACTIONS, 'border1'),
    ...colourActions(31, BORDER_ACTIONS, 'border2'),
    ...colourActions(40, TEXT_ACTIONS, 'textColour'),
    51: act((inst, a) => { inst.ext.fill = boxColourValue(int(a(0))); }),
    52: act((inst, a) => { inst.ext.border1 = boxColourValue(int(a(0))); }),
    53: act((inst, a) => { inst.ext.border2 = boxColourValue(int(a(0))); }),
    54: act((inst, a) => { inst.ext.textColour = boxColourValue(int(a(0))); }),
    55: act((inst, a) => { inst.ext.text = str(a(0)); }),
    56: act((inst, a) => { inst.ext.tooltip = str(a(0)); }),
    57: nothing, 58: nothing, 59: nothing, 60: nothing, 61: nothing, // docking
    62: act((inst) => { inst.ext.showImage = true; }),
    63: act((inst) => { inst.ext.showImage = false; }),
    64: nothing,
  },
  expressions: {
    0: expr(0, (inst) => colourNumber(inst.ext.fill)),
    1: expr(0, (inst) => colourNumber(inst.ext.border1)),
    2: expr(0, (inst) => colourNumber(inst.ext.border2)),
    3: expr(0, (inst) => colourNumber(inst.ext.textColour)),
    29: expr(0, (inst) => inst.ext.text),
    30: expr(0, (inst) => inst.ext.tooltip),
    31: expr(0, (inst) => inst.ext.width),
    32: expr(0, (inst) => inst.ext.height),
    34: expr(0, (inst) => inst.x),
    35: expr(0, (inst) => inst.y),
    36: expr(1, (inst, [i]) => colourNumber(SYSTEM_COLOURS[int(i)] ?? SYSTEM_COLOURS[0])),
  },
};

function clicked(interp, e, need) {
  const pending = e.state.pending;
  e.state.pending = [];
  const list = interp.getInstances(e).filter((i) => pending?.includes(i) && (!need || i.ext.flags & need));
  if (!list.length) return false;
  interp.selectFor(e, list);
  return true;
}

function tile(ctx, picture, x, y, w, h, dx = 0, dy = 0) {
  // large surfaces: a pattern (kept on the canvas element)
  const p = (picture.knpPattern ??= ctx.createPattern(picture, 'repeat'));
  ctx.save();
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.translate(x + dx, y + dy);
  ctx.fillStyle = p;
  ctx.fillRect(-dx, -dy, w, h);
  ctx.restore();
}

// ----------------------------------------------------------- Text Blitter
// Text from a picture with equally large characters. (Animations: sine
// wave only; "on character" callbacks are not generated.)
const textUntilControl = (r, n) => {
  const at = r.tell();
  const raw = r.ascii(n);
  r.seek(at + n);
  let out = '';
  for (const c of raw) { if (c.charCodeAt(0) < 10) break; out += c; }
  return out;
};
const TextBlitter = {
  create(inst, r) {
    const s = { width: 100, height: 20, text: '', cw: 8, ch: 8, dx: 0, dy: 0, offset: 0, sheetW: 0, ox: 0, oy: 0, wrap: false, image: -1, map: '', ax: 0, ay: 0, sx: 0, sy: 0, anim: 0, speed: 1, param: [], frame: 0 };
    try {
      r.skip(4);
      s.width = r.i16(); s.height = r.i16();
      r.skip(132);
      s.text = textUntilControl(r, 1024);
      r.skip(256 + 4);
      s.cw = r.i32(); s.ch = r.i32(); s.dx = r.i32(); s.dy = r.i32();
      s.offset = r.i32() % 255;
      s.sheetW = r.i32(); r.i32();
      s.ox = r.i32(); s.oy = r.i32();
      const flags = r.i32();
      s.wrap = (flags & 32) !== 0;
      r.i32();
      s.image = r.i16();
      s.map = textUntilControl(r, 256);
      r.skip(256 + 4096 + 1024 + 2 + 16);
      s.ax = r.i32(); s.ay = r.i32();
      r.skip(4);
      s.anim = r.byte(); r.skip(3);
      s.speed = r.i32(); r.i32();
      s.param = Array.from({ length: 16 }, () => r.i32());
    } catch { /* short */ }
    inst.ext = s;
    inst.updateBoundingBox();
  },
  update(inst) { inst.ext.frame++; },
  draw(ctx, inst, rt) {
    const s = inst.ext;
    const sheet = imageCanvas(rt.game, s.image);
    if (!sheet || !s.text || s.cw <= 0 || s.ch <= 0) return;
    const perRow = Math.max(1, Math.floor((s.sheetW || sheet.width) / s.cw));
    const stepX = s.cw + s.dx, stepY = s.ch + s.dy;
    const lines = blitLines(s, stepX);
    const [x0, y0] = [Math.round(inst.x1), Math.round(inst.y1)];
    let y = y0 + s.sy;
    if (s.ay === 1) y += (s.height >> 1) - ((lines.length * s.ch) >> 1) - (lines.length - 1) * s.dy;
    for (const line of lines) {
      if (y > y0 - stepY && y < y0 + s.height) {
        let x = x0 + s.sx + (s.ax === 1 ? Math.trunc((s.width - line.length * stepX) / 2) : s.ax === 2 ? s.width - line.length * stepX : 0);
        for (let i = 0; i < line.length; i++, x += stepX) {
          const code = (line.charCodeAt(i) - s.offset) & 255;
          const k = s.map ? s.map.indexOf(String.fromCharCode(code)) : code;
          if (k < 0) continue;
          const wave = s.anim === 2 ? Math.trunc(Math.sin((s.frame / (s.speed || 1) + stepX * i) / (s.param[1] || 1)) * s.param[2]) : 0;
          ctx.drawImage(sheet, (k % perRow) * s.cw + s.ox, Math.floor(k / perRow) * s.ch + s.oy, s.cw, s.ch, x, y + wave, s.cw, s.ch);
        }
      }
      y += stepY;
    }
  },
  conditions: {},
  actions: {
    0: act((inst, a) => { inst.ext.text = str(a(0)); }),
    4: act((inst, a) => { inst.ext.cw = int(a(0)); }),
    5: act((inst, a) => { inst.ext.ch = int(a(0)); }),
    6: act((inst, a) => { inst.ext.offset = int(a(0)); }),
    7: act((inst, a) => { inst.ext.map = str(a(0)); }),
    17: act((inst, a) => { inst.ext.ox = int(a(0)); }),
    18: act((inst, a) => { inst.ext.oy = int(a(0)); }),
    19: nothing,
    36: act((inst, a) => { inst.ext.ax = int(a(0)); }),
    37: act((inst, a) => { inst.ext.ay = int(a(0)); }),
    42: act((inst, a) => { inst.ext.sx = int(a(0)); }),
    43: act((inst, a) => { inst.ext.sy = int(a(0)); }),
    44: act((inst, a) => { inst.ext.dx = int(a(0)); }),
    45: act((inst, a) => { inst.ext.dy = int(a(0)); }),
    49: act((inst, a) => { inst.ext.text += str(a(0)); }),
    50: act((inst, a) => { inst.ext.speed = int(a(0)); }),
    51: act((inst, a) => { inst.ext.anim = int(a(0)); }),
    52: act((inst, a) => { inst.ext.param[int(a(0))] = int(a(1)); }),
    58: act((inst, a) => resize(inst, a(0), null)),
    59: act((inst, a) => resize(inst, null, a(0))),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.text),
    1: expr(0, (inst) => inst.ext.cw),
    2: expr(0, (inst) => inst.ext.ch),
    4: expr(0, (inst) => inst.ext.map),
    9: expr(0, (inst) => inst.ext.ax),
    10: expr(0, (inst) => inst.ext.ay),
    16: expr(0, (inst) => inst.ext.sy),
    17: expr(0, (inst) => inst.ext.dx),
    18: expr(0, (inst) => inst.ext.dy),
    21: expr(0, (inst) => inst.ext.width),
    22: expr(0, (inst) => inst.ext.height),
    23: expr(1, (inst, [c]) => str(c).charCodeAt(0) || 0),
    32: expr(0, (inst) => blitLines(inst.ext, inst.ext.cw + inst.ext.dx).length),
    33: expr(1, (inst, [i]) => blitLines(inst.ext, inst.ext.cw + inst.ext.dx)[int(i)] ?? ''),
    34: expr(0, (inst) => inst.ext.ox),
    35: expr(0, (inst) => inst.ext.oy),
    42: expr(1, (inst, [i]) => { const m = inst.ext.map; return m ? m[Math.max(0, Math.min(m.length - 1, int(i)))] : String.fromCharCode(int(i) & 255); }),
  },
};
function blitLines(s, step) {
  const key = `${s.text}|${s.wrap ? `${s.width}/${step}` : ''}`;
  if (s.linesKey === key) return s.lines;
  const out = [];
  const max = s.wrap ? Math.max(1, Math.floor(s.width / Math.max(1, step))) : Infinity;
  for (let line of s.text.replace(/\r/g, '').split('\n')) {
    while (line.length > max) {
      const space = line.lastIndexOf(' ', max);
      const cut = space > 0 ? space : max;
      out.push(line.slice(0, cut));
      line = line.slice(space > 0 ? cut + 1 : cut);
    }
    out.push(line);
  }
  s.linesKey = key;
  s.lines = out;
  return out;
}

// ------------------------------------------------------ pictures from files
// A picture file as canvas: BMP at once, everything else as soon as the
// browser has decoded it. `done(canvas | null)` may be called later.
function pictureFile(rt, file, done) {
  const data = file ? rt.vfs.read(file) ?? rt.vfs.find(file)?.data : null;
  if (!data) { done(null); return; }
  let bmp = null;
  try { bmp = decodeBmp(data); } catch { /* another format */ }
  if (bmp) { done(rt.widgets ? toCanvas(bmp) : bmp); return; }
  if (!rt.widgets || typeof createImageBitmap !== 'function') { done(null); return; }
  createImageBitmap(new Blob([data])).then((b) => {
    const c = document.createElement('canvas');
    c.width = b.width; c.height = b.height;
    c.getContext('2d').drawImage(b, 0, 0);
    done(c);
  }, () => { rt.log?.(t('rt.pictUndecodable', { file })); done(null); });
}
function toCanvas({ width, height, rgba }) {
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height), 0, 0);
  return c;
}
// make one colour transparent (null: the colour of the first pixel)
function keyOut(canvas, colour) {
  if (!canvas?.getContext) return canvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const p = d.data;
  const c = colour ?? { r: p[0], g: p[1], b: p[2] };
  for (let i = 0; i < p.length; i += 4) if (p[i] === c.r && p[i + 1] === c.g && p[i + 2] === c.b) p[i + 3] = 0;
  ctx.putImageData(d, 0, 0);
  return canvas;
}

// ------------------------------------------------- kcpica (Active Picture)
// EDITDATA: i32 width, height, u32 flags, colour, char[260] file.
// Flags in MMF 1.x, read off the pictures of six games: 0x10 (always with 4)
// = the colour of the first pixel is transparent (compass, propeller, logo),
// 8 = not transparent (photos; the level map of DownCounter is opaque black
// in the original, too).
const P = { RESIZE: 1, HIDDEN: 2, FIRST_PIXEL: 8, FLIP_X: 16, FLIP_Y: 32, NO_WRAP: 128 };
const HOTSPOTS = { 6: [0, 0], 7: [0.5, 0], 8: [1, 0], 9: [0, 0.5], 10: [0.5, 0.5], 11: [1, 0.5], 12: [0, 1], 13: [0.5, 1], 14: [1, 1] };
const ActivePicture = {
  create(inst, r, rt) {
    const s = { width: 32, height: 32, flags: 0, key: null, file: '', picture: null, hx: 0, hy: 0, angle: 0, alpha: 0, ox: 0, oy: 0, flipX: false, flipY: false };
    try {
      s.width = r.i32(); s.height = r.i32(); s.flags = r.i32();
      s.key = r.color();
      s.file = r.string(!!rt.game.unicode);
    } catch { /* short */ }
    s.transparent = true;
    if (rt.game.isOld === 'mmf1') {
      s.transparent = !!(s.flags & 16);
      s.key = null;
    } else { s.flipX = !!(s.flags & P.FLIP_X); s.flipY = !!(s.flags & P.FLIP_Y); }
    inst.ext = s;
    if (s.flags & P.HIDDEN) inst.visible = false;
    placePicture(inst);
    loadActive(rt, inst, s.file);
  },
  syncBox: placePicture,
  draw(ctx, inst) {
    const s = inst.ext;
    if (!s.picture || !s.width || !s.height) return;
    ctx.save();
    ctx.translate(Math.round(inst.x), Math.round(inst.y));
    if (s.angle) ctx.rotate((-s.angle * Math.PI) / 180);
    if (s.alpha) ctx.globalAlpha *= 1 - Math.min(128, Math.max(0, s.alpha)) / 128;
    ctx.scale(s.flipX ? -1 : 1, s.flipY ? -1 : 1);
    const x = s.flipX ? s.hx - s.width : -s.hx, y = s.flipY ? s.hy - s.height : -s.hy;
    if (s.ox || s.oy) {
      ctx.translate(x, y);
      ctx.scale(s.width / s.picture.width, s.height / s.picture.height);
      const w = (v, n) => ((v % n) + n) % n;
      tile(ctx, s.picture, 0, 0, s.picture.width, s.picture.height, -w(s.ox, s.picture.width), -w(s.oy, s.picture.height));
    } else ctx.drawImage(s.picture, x, y, s.width, s.height);
    ctx.restore();
  },
  conditions: { 0: cond((inst) => !!inst.ext.picture) },
  actions: {
    0: act((inst, a, interp) => loadActive(interp.rt, inst, str(a(0)))),
    2: act((inst, a) => { inst.ext.hx = int(a(0)); inst.ext.hy = int(a(1)); placePicture(inst); }),
    3: act((inst, a) => { inst.ext.width = Math.max(0, int(a(0))); inst.ext.height = Math.max(0, int(a(1))); inst.ext.sized = true; placePicture(inst); }),
    4: act((inst, a) => { inst.ext.angle = num(a(0)); }),
    5: act((inst, a) => { inst.ext.alpha = num(a(0)); }),
    ...Object.fromEntries(Object.entries(HOTSPOTS).map(([k, [fx, fy]]) => [k, act((inst) => { inst.ext.hx = Math.trunc(inst.ext.width * fx); inst.ext.hy = Math.trunc(inst.ext.height * fy); placePicture(inst); })])),
    15: act((inst) => { inst.ext.flipX = !inst.ext.flipX; }),
    16: act((inst) => { inst.ext.flipY = !inst.ext.flipY; }),
    20: act((inst, a) => { inst.ext.ox = int(a(0)); }),
    21: act((inst, a) => { inst.ext.oy = int(a(0)); }),
    26: nothing, // paste into the background: the object itself stays visible
    29: act((inst, a) => { const p = inst.ext.picture; if (p) { inst.ext.width = Math.round((p.width * num(a(0))) / 100); inst.ext.height = Math.round((p.height * num(a(0))) / 100); placePicture(inst); } }),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.file),
    1: expr(0, (inst) => inst.ext.picture?.width ?? inst.ext.width),
    2: expr(0, (inst) => inst.ext.picture?.height ?? inst.ext.height),
    3: expr(0, (inst) => inst.ext.width),
    4: expr(0, (inst) => inst.ext.height),
    7: expr(0, (inst) => inst.ext.hx),
    8: expr(0, (inst) => inst.ext.hy),
    9: expr(0, (inst) => inst.ext.angle),
    10: expr(0, (inst) => inst.ext.alpha),
    11: expr(0, (inst) => inst.ext.ox),
    12: expr(0, (inst) => inst.ext.oy),
  },
};
function placePicture(inst) {
  const s = inst.ext;
  // (updateBoundingBox knows no hotspot)
  inst.updateBoundingBox = function box() {
    this.x1 = this.x - s.hx; this.y1 = this.y - s.hy;
    this.x2 = this.x1 + s.width; this.y2 = this.y1 + s.height;
  };
  inst.updateBoundingBox();
}
function loadActive(rt, inst, file) {
  const s = inst.ext;
  s.file = file;
  s.wanted = file;
  pictureFile(rt, file, (c) => {
    if (s.wanted !== file) return; // another one has been asked for since
    s.picture = c && c.getContext && s.transparent ? keyOut(c, s.flags & P.FIRST_PIXEL ? null : s.key) : c;
    if (c && !(s.flags & P.RESIZE) && !s.sized) { s.width = c.width; s.height = c.height; }
    placePicture(inst);
  });
}

// kcpict (derived): EDITDATA i16 width, i16 height, u16 options, file; in
// The Games Factory/Click & Create 6 bytes stand before that. Without option 1 the picture keeps its
// own size (original of Aquanoid 2: 640x480 picture, box 320x240); 0 load a file, 2 show, 3 hide (Aquanoid: preview under the
// mouse pointer)
const PictureBox = {
  create(inst, r, rt) {
    const s = { file: '', width: 0, height: 0, options: 0, picture: null };
    try { if (rt.game.isOld === 'tgf' || rt.game.isOld === 'cnc') r.skip(6); s.width = r.i16(); s.height = r.i16(); s.options = r.u16(); s.file = r.string(!!rt.game.unicode); } catch { /* short */ }
    inst.ext = s;
    inst.updateBoundingBox();
    pictureFile(rt, s.file, (c) => { s.picture = c; s.found = !!c; });
  },
  draw(ctx, inst) {
    const s = inst.ext;
    if (!s.picture) return;
    const fit = s.options & 1;
    ctx.drawImage(s.picture, inst.x1, inst.y1, (fit && s.width) || s.picture.width, (fit && s.height) || s.picture.height);
  },
  conditions: {},
  actions: {
    0: act((inst, a, interp) => { const s = inst.ext; const file = str(a(0)); if (file === s.file && s.picture) return; s.file = file; pictureFile(interp.rt, file, (c) => { if (s.file === file) s.picture = c; }); }),
    2: act((inst) => { inst.visible = true; }),
    3: act((inst) => { inst.visible = false; }),
  },
  expressions: {},
};

// --------------------------------------------------------- Alpha Channel
// Pairs of pictures (picture, transparency as brightness). EDITDATA: u32,
// i16 width, i16 height, image handles; their number at offset 4104.
const alphaCanvases = new WeakMap(); // game -> Map("picture/mask" -> canvas)
function alphaCanvas(game, picture, mask) {
  let all = alphaCanvases.get(game);
  if (!all) { all = new Map(); alphaCanvases.set(game, all); }
  const key = `${picture}/${mask}`;
  if (all.has(key)) return all.get(key);
  const a = game.images?.get?.(picture), m = game.images?.get?.(mask);
  let c = null;
  if (a?.rgba) {
    const rgba = new Uint8ClampedArray(a.width * a.height * 4);
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        const i = (y * a.width + x) * 4;
        rgba[i] = a.rgba[i]; rgba[i + 1] = a.rgba[i + 1]; rgba[i + 2] = a.rgba[i + 2];
        const j = m?.rgba && x < m.width && y < m.height ? (y * m.width + x) * 4 : -1;
        rgba[i + 3] = j < 0 ? (m ? 0 : a.rgba[i + 3]) : m.rgba[j + 3] === 0 ? 0 : m.rgba[j];
      }
    }
    c = toCanvas({ width: a.width, height: a.height, rgba });
  }
  all.set(key, c);
  return c;
}
const alphaImages = (rt, s) => { const p = s.pairs[Math.max(0, Math.min(s.pairs.length - 1, s.index))]; return p ? rt.game.images?.get?.(p[0]) : null; };
const AlphaChannel = {
  create(inst, r, rt) {
    const s = { pairs: [], index: 0, width: 32, height: 32, angle: 0, alpha: 0, hx: 0, hy: 0 };
    try {
      r.skip(4);
      s.width = r.i16(); s.height = r.i16();
      const at = r.tell();
      r.seek(4104);
      const n = Math.max(0, Math.min(2048, r.i16()));
      r.seek(at);
      const list = Array.from({ length: n }, () => r.i16());
      for (let i = 0; i + 1 < n; i += 2) s.pairs.push([list[i], list[i + 1]]);
    } catch { /* short */ }
    inst.ext = s;
    alphaSize(inst, rt);
  },
  draw(ctx, inst, rt) {
    const s = inst.ext;
    const p = s.pairs[Math.max(0, Math.min(s.pairs.length - 1, s.index))];
    const c = p ? alphaCanvas(rt.game, p[0], p[1]) : null;
    if (!c) return;
    ctx.save();
    ctx.translate(Math.round(inst.x), Math.round(inst.y));
    if (s.angle) {
      ctx.translate(s.width / 2 - s.hx, s.height / 2 - s.hy);
      ctx.rotate((-s.angle * Math.PI) / 180);
      ctx.translate(s.hx - s.width / 2, s.hy - s.height / 2);
    }
    if (s.alpha) ctx.globalAlpha *= 1 - Math.min(128, Math.max(0, s.alpha)) / 128;
    ctx.drawImage(c, -s.hx, -s.hy, s.width, s.height);
    ctx.restore();
  },
  conditions: {
    0: cond((inst, a) => inst.ext.index === int(a(0))), // derived (Skyhammer)
    4: { poll: true, checkInstance: (interp, e, inst) => interp.cmp(e, inst.ext.index, interp.expr(e, 0)) },
    5: { poll: true, checkInstance: (interp, e, inst) => interp.cmp(e, inst.ext.index, interp.expr(e, 0)) },
  },
  actions: {
    0: act((inst, a, interp) => { inst.ext.index = int(a(0)); alphaSize(inst, interp.rt); }),
    1: act((inst, a, interp) => { inst.ext.index = int(a(0)); alphaSize(inst, interp.rt); }), // derived (Plutonium)
    3: nothing, 5: nothing, 25: nothing, // derived: set once at the start, no visible difference
    14: act((inst, a) => { inst.ext.angle = num(a(0)); }),
    15: act((inst, a) => resize(inst, a(0), null)),
    16: act((inst, a) => resize(inst, null, a(0))),
    17: act((inst, a, interp) => { const m = alphaImages(interp.rt, inst.ext); if (m) resize(inst, (m.width * num(a(0))) / 100, null); }),
    18: act((inst, a, interp) => { const m = alphaImages(interp.rt, inst.ext); if (m) resize(inst, null, (m.height * num(a(0))) / 100); }),
    20: act((inst, a) => { inst.ext.hx = int(a(0)); inst.ext.hy = int(a(1)); }),
    32: act((inst, a) => { inst.ext.alpha = num(a(0)); }),
    33: nothing,
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.index),
    8: expr(0, (inst, a, ev) => alphaImages(ev.interp.rt, inst.ext)?.width ?? 0),
    9: expr(0, (inst, a, ev) => alphaImages(ev.interp.rt, inst.ext)?.height ?? 0),
    12: expr(0, (inst) => inst.ext.angle),
    13: expr(0, (inst) => inst.ext.width),
    14: expr(0, (inst) => inst.ext.height),
    15: expr(0, (inst) => inst.ext.alpha),
  },
};
function alphaSize(inst, rt) {
  const m = alphaImages(rt, inst.ext);
  if (m) { inst.ext.width = m.width; inst.ext.height = m.height; }
  inst.updateBoundingBox();
}

// --------------------------------------------------------------- DRAWLINE
// Lines between two positions, drawn into the picture of the running tick
// (derived: Ancient Sword, DownCounter, hotgun). 7 line, 8 line over a
// number of steps, 9/10/11 red/green/blue, 12 thickness, 13 transparency
// (0–128); condition 1 of 5 (hotgun: object 16 hit by the line) and
// expression 5 (length).
const DrawLine = {
  create(inst) { inst.ext = { lines: [], shown: [], r: 255, g: 255, b: 255, size: 1, alpha: 0, length: 0, hit: null }; },
  update(inst) { inst.ext.lines = []; inst.ext.hit = null; },
  draw(ctx, inst) {
    for (const l of inst.ext.lines) {
      ctx.save();
      ctx.globalAlpha *= 1 - Math.min(128, Math.max(0, l.alpha)) / 128;
      ctx.strokeStyle = css(l);
      ctx.lineWidth = l.size;
      ctx.beginPath();
      ctx.moveTo(l.x1 + 0.5, l.y1 + 0.5);
      ctx.lineTo(l.x2 + 0.5, l.y2 + 0.5);
      ctx.stroke();
      ctx.restore();
    }
  },
  conditions: { 0: cond((inst) => !!inst.ext.hit) },
  actions: {
    7: { executeInstance: (interp, e, inst) => addLine(interp, e, inst, 0, 1) },
    8: { // the first position comes from the last line's end
      executeInstance(interp, e, inst) {
        const q = interp.positions(e, e.params[1]?.value)[0];
        const p = inst.ext.last;
        if (p && q) pushLine(inst, p, q);
      },
    },
    9: act((inst, a) => { inst.ext.r = int(a(0)); }),
    10: act((inst, a) => { inst.ext.g = int(a(0)); }),
    11: act((inst, a) => { inst.ext.b = int(a(0)); }),
    12: act((inst, a) => { inst.ext.size = Math.max(1, int(a(0))); }),
    13: act((inst, a) => { inst.ext.alpha = num(a(0)); }),
    14: nothing,
    15: { executeInstance: (interp, e, inst) => addLine(interp, e, inst, 0, 1) },
    16: { // does the last line touch an object?
      executeInstance(interp, e, inst) {
        const l = inst.ext.lines.at(-1);
        const oi = e.params[0]?.value?.objectInfo;
        if (!l || oi === undefined) return;
        inst.ext.hit = interp.getInstances(e, oi).find((o) => crosses(l, o)) || null;
      },
    },
  },
  expressions: { 5: expr(0, (inst) => inst.ext.length) },
};
function addLine(interp, e, inst, i, k) {
  const p = interp.positions(e, e.params[i]?.value)[0], q = interp.positions(e, e.params[k]?.value)[0];
  if (p && q) pushLine(inst, p, q);
}
function pushLine(inst, p, q) {
  const s = inst.ext;
  if (s.lines.length >= 5000) return;
  s.lines.push({ x1: p.x, y1: p.y, x2: q.x, y2: q.y, r: s.r, g: s.g, b: s.b, size: s.size, alpha: s.alpha });
  s.length = Math.trunc(Math.hypot(q.x - p.x, q.y - p.y));
  s.last = q;
}
function crosses(l, o) {
  const n = Math.max(1, Math.ceil(Math.max(Math.abs(l.x2 - l.x1), Math.abs(l.y2 - l.y1))));
  for (let i = 0; i <= n; i++) {
    const x = l.x1 + ((l.x2 - l.x1) * i) / n, y = l.y1 + ((l.y2 - l.y1) * i) / n;
    if (x >= o.x1 && x < o.x2 && y >= o.y1 && y < o.y2) return true;
  }
  return false;
}

// ---------------------------------------------------------------- kcclock
// Digital display of time or date, stop watch, count down. EDITDATA from
// anaconda (analog clocks: a dial with hands).
const TWO = (v) => String(v).padStart(2, '0');
const Clock = {
  create(inst, r) {
    const s = { width: 100, height: 30, type: 1, mode: 0, colour: { r: 0, g: 0, b: 0 }, font: null, digital: 0, format: 0, offset: 0, watch: 0, watchOn: false, down: 0, downOn: false, border: false };
    try {
      s.width = r.u16(); s.height = r.u16();
      r.skip(64);
      s.type = r.u16(); s.mode = r.u16();
      s.border = r.i16() !== 0; r.i16();
      r.u16();
      s.font = fontOverride(oldLogFont(r));
      s.colour = r.color();
      r.skip(40);
      s.hands = [[r.u16() !== 0, r.color()], [r.u16() !== 0, r.color()], [r.u16() !== 0, r.color()]]; // seconds, minutes, hours
      s.digital = r.u16(); s.calendar = r.u16(); s.format = r.u16();
      r.skip(40);
      s.down = (r.u16() * 3600 + r.u16() * 60 + r.u16()) * 1000;
    } catch { /* short */ }
    inst.ext = s;
    inst.updateBoundingBox();
  },
  update(inst, rt) {
    const s = inst.ext, ms = 1000 / (rt.frameRate || 50);
    if (s.watchOn) s.watch += ms;
    if (s.downOn) s.down = Math.max(0, s.down - ms);
  },
  draw(ctx, inst, rt) {
    const s = inst.ext;
    const d = clockTime(s);
    const [x, y] = [Math.round(inst.x1), Math.round(inst.y1)];
    if (s.type === 0) { // analog
      const r = Math.min(s.width, s.height) / 2, cx = x + s.width / 2, cy = y + s.height / 2;
      const hand = (turn, len, c, w) => { ctx.strokeStyle = css(c); ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.sin(turn * 2 * Math.PI) * r * len, cy - Math.cos(turn * 2 * Math.PI) * r * len); ctx.stroke(); };
      ctx.fillStyle = css(s.colour);
      for (let i = 0; i < 12; i++) ctx.fillRect(cx + Math.sin((i * Math.PI) / 6) * r * 0.92 - 1, cy - Math.cos((i * Math.PI) / 6) * r * 0.92 - 1, 2, 2);
      const [sec, min, hr] = s.hands || [];
      if (hr?.[0]) hand((d.h % 12) / 12 + d.m / 720, 0.5, hr[1], 2);
      if (min?.[0]) hand(d.m / 60 + d.s / 3600, 0.75, min[1], 2);
      if (sec?.[0]) hand(d.s / 60, 0.8, sec[1], 1);
      return;
    }
    let text;
    if (s.type === 1) text = `${TWO(d.h)}:${TWO(d.m)}${s.digital === 0 || s.digital === 2 ? '' : `:${TWO(d.s)}`}`;
    else { const n = new Date(); text = `${TWO(n.getDate())}/${TWO(n.getMonth() + 1)}/${n.getFullYear()}`; }
    drawTextBox(ctx, rt.game, { x, y, w: s.width, h: s.height, text, color: s.colour, fontHandle: -1, fontOverride: s.font, flags: { HorizontalCenter: true, VerticalCenter: true }, clip: false });
  },
  conditions: {
    7: cond((inst) => inst.visible),
  },
  actions: {
    0: nothing, 1: nothing, 2: nothing, 3: nothing, 4: nothing, 5: nothing, 6: nothing, 7: nothing, // the computer's clock is not changed
    8: act((inst) => { inst.ext.watch = 0; }),
    9: act((inst) => { inst.ext.watchOn = true; }),
    10: act((inst) => { inst.ext.watchOn = false; }),
    11: act((inst) => { inst.visible = true; }),
    12: act((inst) => { inst.visible = false; }),
    15: act((inst) => { inst.ext.downOn = true; }),
    16: act((inst) => { inst.ext.downOn = false; }),
    17: act((inst, a) => inst.setPosition(int(a(0)), inst.y)),
    18: act((inst, a) => inst.setPosition(inst.x, int(a(0)))),
    19: act((inst, a) => resize(inst, a(0), null)),
    20: act((inst, a) => resize(inst, null, a(0))),
  },
  expressions: { ...clockExpressions, 8: expr(0, (inst) => Math.trunc(inst.ext.watch / 10)) },
};
// mode 0 = time of day, 1 = stop watch, 2 = count down
function clockTime(s) {
  if (s.mode === 0) { const d = new Date(); return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds() }; }
  const v = Math.trunc((s.mode === 1 ? s.watch : s.down) / 1000);
  return { h: Math.trunc(v / 3600), m: Math.trunc(v / 60) % 60, s: v % 60 };
}

// ------------------------------------------------------ bars and sliders
// ProgressBar, IBar (derived from the object data and use): horizontal bar
// filled to value/maximum. ProgressBar EDITDATA: u32, i16 width, height,
// i32 minimum, i32 maximum …; 24 range(min; max), 26 position.
const barDraw = (s, ctx, inst) => {
  const [x, y] = [Math.round(inst.x1), Math.round(inst.y1)];
  ctx.fillStyle = '#c0c0c0'; ctx.fillRect(x, y, s.width, s.height);
  const part = s.max > s.min ? Math.max(0, Math.min(1, (s.value - s.min) / (s.max - s.min))) : 0;
  ctx.fillStyle = '#0a246a'; ctx.fillRect(x + 1, y + 1, Math.round((s.width - 2) * part), s.height - 2);
};
const ProgressBar = {
  create(inst, r) {
    const s = { width: 100, height: 14, min: 0, max: 100, value: 0 };
    try { r.skip(4); s.width = r.i16(); s.height = r.i16(); s.min = r.i32(); s.max = r.i32(); s.value = r.i32(); } catch { /* short */ }
    inst.ext = s;
    inst.updateBoundingBox();
  },
  draw(ctx, inst) { barDraw(inst.ext, ctx, inst); },
  conditions: {},
  actions: {
    24: act((inst, a) => { inst.ext.min = int(a(0)); inst.ext.max = int(a(1)); }),
    26: act((inst, a) => { inst.ext.value = int(a(0)); }),
  },
  expressions: {},
};

// ScrollBar/SliderBar (derived): EDITDATA i16 width, height, u32 style, i32
// minimum, i32 maximum (at 8/12 as i16 pairs); condition 3 "moved by the
// user", 10 set position, expression 0 position. Drawn as a track with a
// thumb, moved with the mouse.
const Slider = {
  create(inst, r) {
    const s = { width: 100, height: 20, min: 0, max: 100, value: 0, moved: false };
    try {
      s.width = r.i16(); s.height = r.i16(); r.skip(4);
      const lo = r.i32(), hi = r.i32();
      if (hi > 0 && hi < 0x10000) { s.max = hi; s.min = lo > 0 && lo < hi ? lo : 0; }
      else { r.seek(20); s.min = r.i32(); s.max = Math.max(s.min + 1, r.i32()); s.value = r.i32(); }
    } catch { /* short */ }
    inst.ext = s;
    inst.updateBoundingBox();
  },
  update(inst, rt) {
    const s = inst.ext;
    s.moved = false;
    if (!inst.visible || !rt.input?.mouseDown?.[0]) { s.held = false; return; }
    const { mouseX: x, mouseY: y } = rt.input;
    if (!s.held && !(x >= inst.x1 && x < inst.x2 && y >= inst.y1 && y < inst.y2)) return;
    s.held = true;
    const across = s.width >= s.height;
    const part = across ? (x - inst.x1 - 5) / Math.max(1, s.width - 10) : (y - inst.y1 - 5) / Math.max(1, s.height - 10);
    const v = Math.round(s.min + Math.max(0, Math.min(1, part)) * (s.max - s.min));
    if (v !== s.value) { s.value = v; s.moved = true; }
  },
  draw(ctx, inst) {
    const s = inst.ext, [x, y] = [Math.round(inst.x1), Math.round(inst.y1)];
    const across = s.width >= s.height;
    const part = s.max > s.min ? Math.max(0, Math.min(1, (s.value - s.min) / (s.max - s.min))) : 0;
    ctx.fillStyle = '#808080';
    if (across) ctx.fillRect(x + 5, y + (s.height >> 1) - 1, s.width - 10, 3); else ctx.fillRect(x + (s.width >> 1) - 1, y + 5, 3, s.height - 10);
    const [tx, ty, tw, th] = across ? [x + Math.round(part * (s.width - 10)), y, 10, s.height] : [x, y + Math.round(part * (s.height - 10)), s.width, 10];
    ctx.fillStyle = '#c0c0c0'; ctx.fillRect(tx, ty, tw, th);
    ctx.fillStyle = '#fff'; ctx.fillRect(tx, ty, tw, 1); ctx.fillRect(tx, ty, 1, th);
    ctx.fillStyle = '#404040'; ctx.fillRect(tx, ty + th - 1, tw, 1); ctx.fillRect(tx + tw - 1, ty, 1, th);
  },
  conditions: { 3: cond((inst) => inst.ext.moved) },
  actions: { 10: act((inst, a) => { inst.ext.value = Math.max(inst.ext.min, Math.min(inst.ext.max, int(a(0)))); }) },
  expressions: { 0: expr(0, (inst) => inst.ext.value) },
};

// --------------------------------------------------------- speech bubble
// Derived (DeathFromAbove, DownCounter): 7 point at a position, 10 text, 14
// width; drawn as a rounded box with a pointer.
const SpeechBubble = {
  create(inst, r) {
    const s = { width: 120, height: 40, text: '', target: null, font: { face: 'Arial', size: 12, bold: false } };
    try {
      s.width = r.i16(); s.height = r.i16(); r.skip(4);
      const at = r.tell();
      s.font.size = Math.abs(r.i32()) || 12;
      r.skip(12);
      s.font.bold = r.i32() >= 600;
      r.seek(at);
    } catch { /* short */ }
    inst.ext = s;
    inst.updateBoundingBox();
  },
  draw(ctx, inst, rt) {
    const s = inst.ext;
    if (!s.text) return;
    const [x, y, w, h] = [Math.round(inst.x1), Math.round(inst.y1), s.width, s.height];
    ctx.save();
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x + 0.5, y + 0.5, Math.max(4, w - 1), Math.max(4, h - 1), 8);
    ctx.fill(); ctx.stroke();
    if (s.target) {
      const cx = x + w / 2, below = s.target.y > y + h / 2, ey = below ? y + h - 0.5 : y + 0.5;
      ctx.beginPath(); ctx.moveTo(cx - 6, ey); ctx.lineTo(s.target.x, s.target.y); ctx.lineTo(cx + 6, ey);
      ctx.fill(); ctx.stroke();
    }
    ctx.restore();
    drawTextBox(ctx, rt.game, { x: x + 6, y: y + 4, w: Math.max(1, w - 12), h: Math.max(1, h - 8), text: s.text, color: { r: 0, g: 0, b: 0 }, fontHandle: -1, fontOverride: s.font, flags: { HorizontalCenter: true, VerticalCenter: true }, clip: false });
  },
  conditions: {},
  actions: {
    7: { executeInstance(interp, e, inst) { inst.ext.target = interp.positions(e, e.params[0]?.value)[0] || null; } },
    10: act((inst, a) => { inst.ext.text = str(a(0)); }),
    14: act((inst, a) => resize(inst, a(0), null)),
  },
  expressions: {},
};

// ------------------------------------------------- capture, image files
// Capture: 0 file name (writes the last capture as BMP into the player's
// file system), 4 capture the window, 5 the frame, 6 origin, 7 size.
const Capture = {
  create(inst) { inst.ext = { x: 0, y: 0, w: 0, h: 0, file: '' }; },
  conditions: {},
  actions: {
    0: act((inst, a) => { inst.ext.file = str(a(0)); }),
    4: act((inst, a, interp) => captureNow(interp.rt, inst)),
    5: act((inst, a, interp) => captureNow(interp.rt, inst)),
    6: act((inst, a) => { inst.ext.x = int(a(0)); inst.ext.y = int(a(1)); }),
    7: act((inst, a) => { inst.ext.w = int(a(0)); inst.ext.h = int(a(1)); }),
    // to the clipboard; ImageConv 18 takes the picture from there (level
    // editor of Bibly Revolution: preview of a saved level)
    10: act((inst, a, { rt }) => {
      const part = capturedPart(rt, inst);
      if (part) rt.pictureClipboard = toCanvas({ width: part.w, height: part.h, rgba: part.data });
    }),
  },
  expressions: {},
};
function capturedPart(rt, inst) {
  const s = inst.ext;
  const from = rt.canvas;
  if (!from?.getContext || !rt.widgets) return null;
  const x = Math.max(0, s.x), y = Math.max(0, s.y);
  const w = Math.min(s.w || from.width, from.width - x), h = Math.min(s.h || from.height, from.height - y);
  return w > 0 && h > 0 ? { w, h, data: from.getContext('2d').getImageData(x, y, w, h).data } : null;
}
function captureNow(rt, inst) {
  const part = inst.ext.file && capturedPart(rt, inst);
  if (part) rt.vfs.write(inst.ext.file, encodeBmp(part.w, part.h, part.data));
}

// ImageConv: 4/6 save, 7 load, 23/28 blur (Solar Rescue, DeathFromAbove: the
// pause picture); the picture keeps its file, blurred
const ImageConv = {
  create(inst) { inst.ext = { picture: null }; },
  conditions: {},
  actions: {
    4: act((inst, a, interp) => saveConverted(interp.rt, inst, str(a(0)))),
    6: act((inst, a, interp) => saveConverted(interp.rt, inst, str(a(0)))),
    7: act((inst, a, interp) => pictureFile(interp.rt, str(a(0)), (c) => { inst.ext.picture = c; })),
    14: act((inst, a) => { // new size
      const p = inst.ext.picture, w = int(a(0)), h = int(a(1));
      if (!p?.getContext || w <= 0 || h <= 0) return;
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(p, 0, 0, w, h);
      inst.ext.picture = c;
    }),
    18: act((inst, a, { rt }) => { inst.ext.picture = rt.pictureClipboard ?? null; }),
    23: act((inst) => blur(inst)),
    28: act((inst) => blur(inst)),
    35: act((inst) => blur(inst)),
  },
  expressions: {},
};
function blur(inst) {
  const p = inst.ext.picture;
  if (!p?.getContext) return;
  const c = document.createElement('canvas');
  c.width = p.width; c.height = p.height;
  const ctx = c.getContext('2d');
  for (const [i, [dx, dy]] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].entries()) { ctx.globalAlpha = 1 / (i + 1); ctx.drawImage(p, dx, dy); }
  inst.ext.picture = c;
}
function saveConverted(rt, inst, file) {
  const p = inst.ext.picture;
  if (!p || !file) return;
  const rgba = p.getContext ? p.getContext('2d').getImageData(0, 0, p.width, p.height).data : p.rgba;
  rt.vfs.write(file, encodeBmp(p.width, p.height, rgba));
}

// -------------------------------------------------------------- KcCursor
// Mouse pointer: 0–23 system shapes, 13 picture by number, 14 by name.
// EDITDATA: u16, u16 number of pictures, u32, then per picture: i16 image,
// i16 hotspot x, y, name[40].
const CURSOR_SHAPES = { 0: 'progress', 1: 'default', 2: 'crosshair', 3: 'text', 4: 'not-allowed', 5: 'move', 6: 'nesw-resize', 7: 'ns-resize', 8: 'nwse-resize', 9: 'ew-resize', 10: 'default', 11: 'wait', 12: 'help', 15: 'pointer', 16: 'zoom-in', 17: 'crosshair', 18: 'crosshair', 19: 'row-resize', 20: 'col-resize', 21: 'copy', 22: 'grabbing', 23: 'alias' };
function setCursor(rt, inst, shape) {
  inst.ext.shape = shape;
  if (rt.widgets && rt.canvas?.style) rt.canvas.style.cursor = shape;
}
function pictureCursor(rt, inst, i) {
  const p = inst.ext.pictures[i];
  if (!p) return;
  inst.ext.current = i;
  const c = rt.widgets ? imageCanvas(rt.game, p.image) : null;
  // browsers refuse pointers of more than 128 pixels
  if (c && c.width <= 128 && c.height <= 128) setCursor(rt, inst, `url(${c.toDataURL()}) ${Math.max(0, p.x)} ${Math.max(0, p.y)}, default`);
}
const Cursor = {
  create(inst, r, rt) {
    const s = { pictures: [], current: 0, shape: 'default' };
    try {
      r.skip(2);
      const n = Math.min(64, r.u16());
      r.skip(4);
      const unicode = !!rt.game.unicode;
      for (let i = 0; i < n; i++) {
        const p = { image: r.i16(), x: r.i16(), y: r.i16() };
        const at = r.tell();
        p.name = r.string(unicode);
        r.seek(at + (unicode ? 80 : 40));
        s.pictures.push(p);
      }
    } catch { /* short */ }
    inst.ext = s;
  },
  conditions: {},
  actions: {
    ...Object.fromEntries(Object.entries(CURSOR_SHAPES).map(([k, shape]) => [k, act((inst, a, interp) => setCursor(interp.rt, inst, shape))])),
    13: act((inst, a, interp) => pictureCursor(interp.rt, inst, int(a(0)))),
    14: act((inst, a, interp) => { const n = str(a(0)).toLowerCase(); pictureCursor(interp.rt, inst, inst.ext.pictures.findIndex((p) => p.name.toLowerCase() === n)); }),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.pictures.length),
    1: expr(0, (inst) => inst.ext.current),
    2: expr(0, (inst) => inst.ext.pictures[inst.ext.current]?.name ?? ''),
  },
};

// ---------------------------------------------------------------- bullet
// Particles of The Games Factory: copies of an object's picture fly away
// from a point, slow down and fade. Measured on the unmodified games under
// Wine. Aquanoid 2, every tick of the bursts in its opening sequence (180
// particles, 2 degrees apart, life 20): speed 3000 = 3 pixels per tick at
// the start, 0.03 less with each tick; drawn at the truncated place, the
// newest below the others; opacity a quarter at first, falling with the
// third power of the time left; all at the place of the extension in the
// drawing order. Samhain, frame 5 (smoke, life 75, 300 pictures): the shot
// at -90 degrees first goes down, so positive angles turn anticlockwise;
// the opacity follows the ticks left, not their share of the life, and ends
// at about one half (dense foot of the smoke). EDITDATA: speed at 270,
// random spread at 276 (taken as tenths of a degree to both sides; +-7 to
// +-10 degrees seen for 70), most particles 284, life in ticks 294.
const BULLET_SLOWDOWN = 0.03;
const bulletOpacity = (left) => Math.min(0.5, 0.25 * (left / 20) ** 3);
const Bullets = {
  create(inst, r) {
    const s = inst.ext = { speed: 3, max: 200, life: 20, spread: 0, pull: 0, image: -1, list: [] };
    try {
      r.seek(270); s.speed = r.i16() / 1000;
      r.seek(276); s.spread = r.i16();
      r.seek(284); s.max = r.i16();
      r.seek(294); s.life = Math.max(1, r.i16());
    } catch { /* short */ }
  },
  draw(ctx, inst, rt) {
    const s = inst.ext;
    const canvas = s.list.length ? imageCanvas(rt.game, s.image) : null;
    if (!canvas) return;
    const { hotspotX = 0, hotspotY = 0 } = rt.game.images.get(s.image);
    const full = ctx.globalAlpha;
    for (let i = s.list.length - 1; i >= 0; i--) {
      const p = s.list[i];
      ctx.globalAlpha = full * bulletOpacity(s.life - p.age);
      ctx.drawImage(canvas, Math.floor(p.x) - hotspotX, Math.floor(p.y) - hotspotY);
    }
    ctx.globalAlpha = full;
  },
  conditions: {},
  actions: {
    0: act((inst) => { // move all particles by one tick
      const s = inst.ext;
      for (const p of s.list) {
        p.age++;
        const v = Math.max(0, s.speed - BULLET_SLOWDOWN * p.age);
        p.x += v * p.dx;
        p.fall += s.pull;
        p.y += v * p.dy + p.fall;
      }
      s.list = s.list.filter((p) => p.age < s.life);
    }),
    1: { // fire from a position (position, angle in tenths of a degree)
      executeInstance(interp, e, inst) {
        const s = inst.ext, aim = (num(interp.expr(e, 1)) * Math.PI) / 1800;
        for (const { x, y } of interp.positions(e, e.params[0]?.value)) {
          const angle = s.spread ? aim + ((interp.random() * 2 - 1) * s.spread * Math.PI) / 1800 : aim;
          if (s.list.length < s.max) s.list.push({ x, y, dx: Math.cos(angle), dy: -Math.sin(angle), fall: 0, age: 0 });
        }
      },
    },
    10: { // take the picture of an object
      executeInstance(interp, e, inst) {
        const from = interp.getInstances(e, e.params[0]?.value?.objectInfo)[0];
        if (from) inst.ext.image = from.currentImageHandle;
      },
    },
    // Vertical pull: so many pixels per tick more with each tick, negative =
    // upwards. In the smoke of Samhain -30 is 0.04 (+-0.01); that it grows in
    // proportion is assumed, no other value was measured.
    22: act((inst, a) => { inst.ext.pull = num(a(0)) / 750; }),
  },
  expressions: {},
};

// --------------------------------------------------------------- GetPix
// Colour of a point of the game window: 1 as a number (red in the lowest
// byte), 5 its red part. Derived from DownCounter, which builds its levels
// from two pictures it shows for a moment (compared with the original). The
// window is read as last painted, so it has to be painted after every tick.
const GetPixel = {
  create(inst, r, rt) { inst.ext = { at: -1, data: null }; rt.readsScreen = true; },
  conditions: {},
  actions: {},
  expressions: {
    1: expr(2, (inst, [x, y], ev) => screenPoint(ev.interp.rt, inst.ext, int(x), int(y))),
    5: expr(2, (inst, [x, y], ev) => screenPoint(ev.interp.rt, inst.ext, int(x), int(y)) & 255),
  },
};
function screenPoint(rt, s, x, y) {
  const c = rt.canvas;
  if (!c?.getContext || x < 0 || y < 0 || x >= c.width || y >= c.height) return 0;
  if (s.at !== rt.tickCount || s.width !== c.width) {
    s.data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    s.at = rt.tickCount; s.width = c.width;
  }
  const i = (y * c.width + x) * 4;
  return s.data[i] | (s.data[i + 1] << 8) | (s.data[i + 2] << 16);
}

// ----------------------------------------------------------------- Lens
// Round magnifying glass centred on its position; shows what lies below it
// in the drawing order. EDITDATA: u16 width and height at 4, 1 = round at 8,
// strength as text at 13. Action 3 sets the strength (0 = no effect).
// Measured on the original of DownCounter (all points inside the circle):
// strength 0.5 shows the point at 0.681 of the distance from the centre,
// cut off towards the centre. How the factor follows from other strengths is
// not measured (assumed: magnification grows evenly).
// Shape 0 (Solar Rescue, Europa, stage 3) refracts by a height picture (u32
// at 24), stretched to the size of the object (rows from below) and wrapped
// in x. A point shows what lies below the lens at the distance of the slope
// (height here - height at the next point, grey levels * strength); where
// that lies outside the picture on screen it stays as it is. Action 5 moves
// the height picture by (x, y). Measured on the original: 550,084 of 550,084
// points of 452 pictures, one point to the right per call of 5(1, 0). Not
// measured: strengths other than 1, the slope in x (the scene has nothing to
// show it; taken like y), y of action 5, action 13 (called once at the
// start, no effect known), the starting phase in x.
// The picture lies half the height of the object below its position
// (measured); in x it covers at least 58..267 from x = 0 (taken: from x).
const LENS_GROWTH = (1 / 0.681 - 1) / 0.5;
const Lens = {
  create(inst, r) {
    const s = inst.ext = { width: 0, height: 0, round: false, strength: 0, map: 0, mapX: 0, mapY: 0 };
    try {
      r.seek(4); s.width = r.u16(); s.height = r.u16(); s.round = r.u16() === 1;
      r.seek(13); s.strength = num(r.ascii(8).replace(/\0[\s\S]*$/, ''));
      if (!s.round) { r.seek(24); s.map = r.u32(); }
    } catch { /* short */ }
    inst.updateBoundingBox = function box() {
      this.x1 = this.x - (s.width >> 1); this.y1 = this.y - (s.height >> 1);
      this.x2 = this.x1 + s.width; this.y2 = this.y1 + s.height;
    };
    inst.updateBoundingBox();
  },
  draw(ctx, inst, rt) {
    const s = inst.ext, w = s.width, h = s.height;
    if (!s.round) { lensRefract(ctx, inst, rt); return; }
    const k = 1 / (1 + LENS_GROWTH * s.strength);
    if (!w || !h || !(k > 0) || k === 1) return;
    const m = ctx.getTransform();
    const cx = Math.round(inst.x + m.e), cy = Math.round(inst.y + m.f), rx = w >> 1, ry = h >> 1;
    if (!s.pads || s.pads[0].width !== w || s.pads[0].height !== h) {
      s.pads = [0, 1].map(() => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; });
    }
    // columns first, then rows: the source of a column depends on x only
    const [a, b] = s.pads.map((c) => { const g = c.getContext('2d'); g.globalCompositeOperation = 'source-over'; g.clearRect(0, 0, w, h); return g; });
    for (let x = 0; x < w; x++) a.drawImage(ctx.canvas, cx + Math.trunc((x - rx) * k), cy - ry, 1, h, x, 0, 1, h);
    for (let y = 0; y < h; y++) b.drawImage(s.pads[0], 0, ry + Math.trunc((y - ry) * k), w, 1, 0, y, w, 1);
    b.globalCompositeOperation = 'destination-in';
    b.beginPath(); b.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI); b.fill();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(s.pads[1], cx - rx, cy - ry);
    ctx.restore();
  },
  conditions: {},
  actions: {
    3: act((inst, a) => { inst.ext.strength = num(a(0)); }),
    5: act((inst, a) => { inst.ext.mapX += int(a(0)); inst.ext.mapY += int(a(1)); }),
  },
  expressions: {},
};
function lensHeights(s, rt) {
  const image = rt?.game?.images?.get(s.map);
  if (!image?.rgba || !s.width || !s.height) return null;
  const { width: iw, height: ih, rgba } = image, w = s.width, h = s.height;
  const z = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const iy = ih - 1 - Math.floor((h - 1 - y) * ih / h);
    for (let x = 0; x < w; x++) z[y * w + x] = rgba[(iy * iw + Math.min(iw - 1, Math.ceil(x * iw / w))) * 4];
  }
  return z;
}
function lensRefract(ctx, inst, rt) {
  const s = inst.ext, w = s.width, h = s.height;
  s.heights ??= lensHeights(s, rt);
  if (!s.heights || !s.strength) return;
  const m = ctx.getTransform(), W = ctx.canvas.width, H = ctx.canvas.height;
  const left = Math.round(inst.x + m.e), top = Math.round(inst.y + m.f) + (h >> 1);
  const x0 = Math.max(0, left), y0 = Math.max(0, top), x1 = Math.min(W, left + w), y1 = Math.min(H, top + h);
  if (x1 <= x0 || y1 <= y0) return;
  const from = new Uint32Array(ctx.getImageData(0, 0, W, H).data.buffer);
  const out = ctx.createImageData(x1 - x0, y1 - y0), to = new Uint32Array(out.data.buffer);
  const wrap = (v, n) => ((v % n) + n) % n;
  for (let y = y0, i = 0; y < y1; y++) {
    const my = wrap(y - top - s.mapY, h), row = my * w, below = Math.min(h - 1, my + 1) * w;
    for (let x = x0; x < x1; x++, i++) {
      const mx = wrap(x - left - s.mapX, w), z = s.heights[row + mx];
      const sx = x + Math.trunc((z - s.heights[row + (mx + 1) % w]) * s.strength);
      const sy = y + Math.trunc((z - s.heights[below + mx]) * s.strength);
      to[i] = from[sx < 0 || sy < 0 || sx >= W || sy >= H ? y * W + x : sy * W + sx];
    }
  }
  ctx.putImageData(out, x0, y0);
}

// -------------------------------------------------------------- Mode7ex
// A picture lying as a floor: row r (0 = top row of the object) shows the
// picture at x = half its width + (column - half the object) * v / (w * (r + 1)),
// y = MODE7_ROW - v / (r + 1), both rounded down and wrapped; v is the
// value of action and expression 11. Far rows take the picture from smaller
// versions of itself (halved up to a power of two, one point out of 2^level).
// Fog in the colour of the object: share (i32 at 56) / 256 / (r + 1).
// EDITDATA: u16 width, height, fog colour at 52, fog at 56, u16 picture at
// 76. Measured on the unmodified Solar Rescue (credits, stage 33): picture
// 200 x 200, 97 % of the points of an opaque picture are within 3 of 255; in
// six pictures not used for the fit (two floors, OR) 78-86 %, within 8 89-93 %.
// Derived: MODE7_ROW is 0 for the picture 200 high and 96 for the one 288
// high; 2400 is the smallest positive number that gives both. The sizes of
// the smaller versions of pictures that are not 200 x 200 are taken from it.
// v is 5000 before the first action 11 (the object data have no such number);
// 72, called once at the start, has no effect that could be seen. Not
// measured: all other actions and the flags at 16-23.
const MODE7_START = 5000, MODE7_ROW = 2400;
const MODE7_LEVELS = [1.36, 2.32, 4.64, 9.28, 18.56, 37.1, 74.2]; // best fit, for v / (r + 0.5)^2
export function mode7Pixels({ width: w, height: h, value, fog, colour }, image, out = new Uint8ClampedArray(w * h * 4)) {
  const { width: iw, height: ih, rgba } = image;
  const wrap = (v, n) => ((v % n) + n) % n;
  const tables = new Map(); // point of the picture -> point shown, per size and level
  const table = (n, level) => {
    const key = n * 32 + level;
    if (!tables.has(key)) {
      const full = 2 ** Math.ceil(Math.log2(n)), size = Math.max(1, full >> level);
      tables.set(key, Int32Array.from({ length: n }, (_, at) => (!level ? at
        : Math.min(n - 1, Math.floor(((Math.floor(at * size / n) + 1) * (full / size) - 0.6) * n / full)))));
    }
    return tables.get(key);
  };
  for (let r = 0, i = 0; r < h; r++) {
    const steep = Math.abs(value) / (r + 0.5) ** 2;
    const level = MODE7_LEVELS.filter((limit) => steep > limit).length, columns = table(iw, level);
    const row = table(ih, level)[wrap(Math.floor(MODE7_ROW - value / (r + 1)), ih)] * iw;
    const f = Math.min(1, Math.max(0, fog / 256 / (r + 1)));
    for (let x = 0; x < w; x++, i += 4) {
      const from = (row + columns[wrap(Math.floor((iw >> 1) + (x - (w >> 1)) * value / (w * (r + 1))), iw)]) * 4;
      out[i] = rgba[from] * (1 - f) + colour.r * f;
      out[i + 1] = rgba[from + 1] * (1 - f) + colour.g * f;
      out[i + 2] = rgba[from + 2] * (1 - f) + colour.b * f;
      out[i + 3] = 255;
    }
  }
  return out;
}
const Mode7 = {
  create(inst, r) {
    const s = inst.ext = { width: 0, height: 0, value: MODE7_START, fog: 0, colour: rgbOf(0), image: 0 };
    try {
      s.width = r.u16(); s.height = r.u16();
      r.seek(52); s.colour = { r: r.byte(), g: r.byte(), b: r.byte() };
      r.seek(56); s.fog = r.i32();
      r.seek(76); s.image = r.u16();
    } catch { /* short */ }
    inst.updateBoundingBox();
  },
  draw(ctx, inst, rt) {
    const s = inst.ext, image = rt?.game?.images?.get(s.image);
    if (!image?.rgba || !s.width || !s.height) return;
    if (!s.pad) { s.pad = document.createElement('canvas'); s.pad.width = s.width; s.pad.height = s.height; }
    if (s.drawn !== s.value) {
      const g = s.pad.getContext('2d'), out = g.createImageData(s.width, s.height);
      mode7Pixels(s, image, out.data);
      g.putImageData(out, 0, 0);
      s.drawn = s.value;
    }
    ctx.drawImage(s.pad, Math.floor(inst.x), Math.floor(inst.y));
  },
  conditions: {},
  actions: {
    11: act((inst, a) => { inst.ext.value = num(a(0)); }),
    72: nothing,
  },
  expressions: { 11: expr(0, (inst) => inst.ext.value) },
};

// ---------------------------------------------------------------- Flame
// Fire inside the rectangle of the object. Every tick each point becomes
// the mean of the four neighbours of the point it comes from (`speed`
// pixels against the direction: 0 = up, 90 = right, 180 = down), less the
// cooling picture there (mean of red, green and blue; the picture repeats
// over the playfield and does not move). Action 9 heats the points covered
// by an object. What is not cold is painted in the colours of a picture 64
// points high, whatever the ink effect of the object says: opaque, or with
// the opacity given by a third picture (its brightness / 256). Measured on
// the unmodified Solar Rescue, tick by tick: Mars, stage 2 (down, speed 1,
// opaque; 82 % of the points have exactly the colour of the original, the
// others are about 5 of 64 steps away) and Europa, stage 2 (right, speed 2,
// with opacity; correlation with the cooling picture 0.82 for exactly this
// shift). FLAME_HEAT is the best fit; the second parameter of action 9
// (always 0) has no effect that could be seen. EDITDATA: u16 width, height
// at 4, pictures at 8 (colours, cooling, opacity), i32 direction at 24,
// speed at 28, byte 56: use the opacity.
const FLAME_HEAT = 244;
export function flameStep(heat, w, h, dx, dy, coolAt) {
  const next = new Uint8Array(w * h);
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : heat[y * w + x]);
  for (let y = 0; y < h; y++) {
    const sy = y - dy;
    for (let x = 0; x < w; x++) {
      const sx = x - dx;
      const sum = at(sx, sy - 1) + at(sx, sy + 1) + at(sx - 1, sy) + at(sx + 1, sy);
      if (sum > 3) next[y * w + x] = Math.max(0, (sum >> 2) - coolAt(sx, sy));
    }
  }
  return next;
}
const brightness = ({ width, height, rgba }) => Uint8Array.from({ length: width * height }, (_, i) => (rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]) / 3);
const Flame = {
  ignoresInk: true,
  aboveFrameObjects: true, // see FrameState.populate
  create(inst, r, rt) {
    const s = inst.ext = { width: 0, height: 0, heat: null, hot: false, dx: 0, dy: 0, colours: null, cooling: null, opacity: null, canvas: null };
    try {
      r.seek(4); s.width = r.u16(); s.height = r.u16();
      s.colours = rt.game.images.get(r.u16()); s.cooling = rt.game.images.get(r.u16());
      const opacity = rt.game.images.get(r.u16());
      r.seek(24); const angle = (r.i32() * Math.PI) / 180, speed = r.i32();
      s.dx = Math.round(speed * Math.sin(angle)); s.dy = -Math.round(speed * Math.cos(angle));
      r.seek(56); if (r.byte() === 1 && opacity?.rgba) s.opacity = brightness(opacity);
    } catch { /* short */ }
    s.heat = new Uint8Array(s.width * s.height);
    const c = s.cooling;
    s.cool = c?.rgba && brightness(c);
    inst.updateBoundingBox = function box() {
      this.x1 = this.x; this.y1 = this.y; this.x2 = this.x + s.width; this.y2 = this.y + s.height;
    };
    inst.updateBoundingBox();
  },
  update(inst) {
    const s = inst.ext, c = s.cooling;
    if (!s.hot) return;
    const ox = Math.floor(inst.x), oy = Math.floor(inst.y), mod = (v, n) => ((v % n) + n) % n;
    s.heat = flameStep(s.heat, s.width, s.height, s.dx, s.dy, (x, y) => (s.cool ? s.cool[mod(oy + y, c.height) * c.width + mod(ox + x, c.width)] : 0));
    s.hot = s.heat.some((v) => v > 0);
  },
  draw(ctx, inst) {
    const s = inst.ext, rgba = s.colours?.rgba;
    if (!s.hot || !rgba) return;
    const n = rgba.length >> 2;
    if (!s.canvas) { s.canvas = document.createElement('canvas'); s.canvas.width = s.width; s.canvas.height = s.height; }
    const g = s.canvas.getContext('2d'), img = g.createImageData(s.width, s.height);
    for (let i = 0; i < s.heat.length; i++) {
      if (!s.heat[i]) continue;
      const k = ((s.heat[i] * n) >> 8) * 4;
      img.data[i * 4] = rgba[k]; img.data[i * 4 + 1] = rgba[k + 1]; img.data[i * 4 + 2] = rgba[k + 2]; img.data[i * 4 + 3] = s.opacity ? s.opacity[(s.heat[i] * s.opacity.length) >> 8] : 255;
    }
    g.putImageData(img, 0, 0);
    ctx.save();
    ctx.drawImage(s.canvas, Math.floor(inst.x), Math.floor(inst.y));
    ctx.restore();
  },
  conditions: {},
  actions: {
    9: { // heat the points below an object
      executeInstance(interp, e, inst) {
        const s = inst.ext, ox = Math.floor(inst.x), oy = Math.floor(inst.y);
        for (const o of interp.getInstances(e, e.params[0]?.value?.objectInfo)) {
          const x1 = Math.floor(o.x1), y1 = Math.floor(o.y1), m = interp.rt.game.images.get(o.currentImageHandle);
          const w = Math.floor(o.x2) - x1, h = Math.floor(o.y2) - y1;
          for (let y = Math.max(0, oy - y1); y < h && y1 + y - oy < s.height; y++) {
            for (let x = Math.max(0, ox - x1); x < w && x1 + x - ox < s.width; x++) {
              if (m?.rgba && !m.rgba[(y * m.width + x) * 4 + 3]) continue;
              s.heat[(y1 + y - oy) * s.width + x1 + x - ox] = FLAME_HEAT; s.hot = true;
            }
          }
        }
      },
    },
  },
  expressions: {},
};

export const DRAW_EXTENSIONS = {
  flame: Flame,
  getpix: GetPixel,
  lens: Lens,
  mode7ex: Mode7,
  bullet: Bullets,
  kcboxa: SystemBox,
  kcboxb: SystemBox,
  txtblt: TextBlitter,
  kcpica: ActivePicture,
  kcpict: PictureBox,
  gfpict: PictureBox,
  alphachannel: AlphaChannel,
  drawline: DrawLine,
  kcclock: Clock,
  progressbar: ProgressBar,
  scrollbar: Slider,
  sliderbar: Slider,
  speechbubble: SpeechBubble,
  capture: Capture,
  imageconv: ImageConv,
  kccursor: Cursor,
};
