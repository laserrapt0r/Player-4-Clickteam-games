// Canvas rendering: image cache, static frame preview and the live frame
// renderer used by the runtime (view/scroll, backdrops, actives, text,
// counters/score/lives, ink effects).
//
// Coordinates: the canvas is the application window (header.windowWidth x
// windowHeight). A frame smaller than the window is centered in it (unless
// the frame/app says "do not center"), the rest is filled with the border
// colour. A frame larger than the window is viewed through a scroll position
// (rt.scrollX/scrollY = playfield coordinate of the window's top-left corner,
// clamped to the frame). computeView() returns that mapping; input.js uses it
// to turn mouse positions into playfield coordinates.

import { colourInk, isPaletteInk, onlyFullValues, paletteInk } from '../format/paletteink.js';
import { screenColour } from '../format/screencolour.js';
import { drawRtf } from './rtf.js';
import { BITMAP_FONTS, CORE_FONT_DATA, CORE_FONT_WIDTHS, CORE_FONT_WIDTHS_FROM, SYSTEM_FONT_WIDTHS } from './fontmetrics.js';

const imageCache = new WeakMap(); // image set of the game -> Map<handle, HTMLCanvasElement>

export function imageCanvas(game, handle) {
  let cache = imageCache.get(game.images);
  if (!cache) { cache = new Map(); imageCache.set(game.images ?? game, cache); }
  if (cache.has(handle)) return cache.get(handle);

  const img = game.images?.get?.(handle);
  if (!img || !img.rgba || !img.width || !img.height) { cache.set(handle, null); return null; }
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  const data = new ImageData(new Uint8ClampedArray(img.rgba.buffer, img.rgba.byteOffset, img.width * img.height * 4),
    img.width, img.height);
  ctx.putImageData(data, 0, 0);
  cache.set(handle, canvas);
  return canvas;
}

// Repeating pattern of an image canvas, made once: createPattern copies the
// picture, and a mosaic drawn every frame left Firefox with 100 MB of
// garbage per second. Callers set the transform before each use.
const patterns = new WeakMap(); // image canvas -> CanvasPattern

function patternOf(ctx, canvas) {
  let p = patterns.get(canvas);
  if (!p) { p = ctx.createPattern(canvas, 'repeat'); patterns.set(canvas, p); }
  return p;
}

// First displayable image handle of an item (for previews): animation 0,
// first direction that has frames, first frame.
export function firstImageOf(item) {
  const p = item.properties;
  if (!p) return null;
  if (item.objectType === 1) return p.image ?? null; // Backdrop
  if (item.objectType === 0) return p.image ?? null; // QuickBackdrop (image fill)
  const anims = p.animations;
  if (!anims) return null;
  const animList = anims instanceof Map ? [...anims.values()] : Object.values(anims);
  for (const anim of animList) {
    if (!anim) continue;
    const dirs = anim.directions || [];
    for (const dir of dirs) {
      if (dir && dir.frames && dir.frames.length) return dir.frames[0];
    }
  }
  return null;
}

function rgb(c, fallback = '#000') {
  if (c == null) return fallback;
  if (typeof c === 'string') return c;
  if (typeof c === 'number') return `rgb(${c & 255},${(c >> 8) & 255},${(c >> 16) & 255})`; // COLORREF
  return `rgb(${c.r | 0},${c.g | 0},${c.b | 0})`;
}

// ------------------------------------------------------------------ view

export function computeView(game, frame, canvas, scrollX = 0, scrollY = 0) {
  const W = canvas.width, H = canvas.height;
  const fw = frame?.width || W, fh = frame?.height || H;
  const center = !frame?.flags?.doNotCenter && !game?.header?.newFlags?.doNotCenterFrame;
  const offX = fw < W && center ? Math.floor((W - fw) / 2) : 0;
  const offY = fh < H && center ? Math.floor((H - fh) / 2) : 0;
  const sx = Math.max(0, Math.min(Math.round(scrollX) || 0, fw - W));
  const sy = Math.max(0, Math.min(Math.round(scrollY) || 0, fh - H));
  return { width: W, height: H, frameWidth: fw, frameHeight: fh, offX, offY, scrollX: sx, scrollY: sy };
}

// Window size of the game (canvas size).
export function windowSize(game, frame) {
  const h = game?.header || {};
  return {
    width: h.windowWidth > 0 ? h.windowWidth : (frame?.width || 640),
    height: h.windowHeight > 0 ? h.windowHeight : (frame?.height || 480),
  };
}

function beginFrame(ctx, game, frame, view, colour = null) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = false;
  const fw = Math.min(view.frameWidth, view.width), fh = Math.min(view.frameHeight, view.height);
  if (view.offX > 0 || view.offY > 0 || fw < view.width || fh < view.height) {
    ctx.fillStyle = rgb(game?.header?.borderColor, '#000');
    ctx.fillRect(0, 0, view.width, view.height);
  }
  const bg = colour || frame.background || { r: 255, g: 255, b: 255 };
  ctx.fillStyle = rgb(bg);
  ctx.fillRect(view.offX, view.offY, fw, fh);
  ctx.save();
  ctx.beginPath();
  ctx.rect(view.offX, view.offY, fw, fh);
  ctx.clip();
  ctx.translate(view.offX - view.scrollX, view.offY - view.scrollY);
}

// ------------------------------------------------------------ fonts/text

// Windows face names -> CSS font stacks available on typical systems.
// Built from the faces in the corpus font banks (test: census of
// gd.fontBank): core faces map to metric-compatible stand-ins, decorative
// faces to the closest generic look (condensed, heavy, script, mono, serif).
const SANS = 'Arial, "Liberation Sans", Helvetica, sans-serif';
const NARROW = '"Arial Narrow", "Liberation Sans Narrow", "Nimbus Sans Narrow", "DejaVu Sans Condensed", "Roboto Condensed", sans-serif';
const HEAVY = '"Arial Black", "Arial Bold", "DejaVu Sans", "Liberation Sans", sans-serif';
const SERIF = '"Times New Roman", "Liberation Serif", Times, serif';
const MONO = '"Courier New", "Liberation Mono", Courier, monospace';
const SCRIPT = '"Comic Sans MS", "Comic Neue", "Chalkboard SE", cursive';
const FONT_MAP = [
  [/^(arial|helvetica|arial mt|amerigo bt)$/i, SANS],
  [/^(arial narrow|abadi mt condensed.*|arena ?cond.*|arenacondensed|futura .*cn.*|.*condensed.*|agency fb|bangle)$/i, NARROW],
  [/^(arial black|arial mt black|arenablack|compacta.*|impact|balloon.*|bauhaus 93|stencil|bedrock|chisel|cooper.*|americana.*|bellbottom.*|south park|kids|korny|locust|blackboards)$/i,
    HEAVY],
  [/^(times new roman|times|tms rmn|roman|ms serif|georgia|book antiqua|garamond|amerigarmnd.*|calisto mt|imprint mt.*|westminster|cezanne|camberic|copperplate gothic.*|bankgothic.*)$/i,
    SERIF],
  [/^(courier new|courier|lucida console|andale mono|amertype.*|ocr ?a.*|ocrb)$/i, MONO],
  [/^(fixedsys|terminal|modern)$/i, '"Fixedsys Excelsior", "Courier New", "Liberation Mono", monospace'],
  // (the Windows bitmap faces "MS Sans Serif"/"Small Fonts" are as narrow as Arial, not as wide as Verdana)
  [/^(ms sans serif|microsoft sans serif|ms shell dlg|ms shell dlg 2|small fonts|helv)$/i, `Tahoma, ${SANS}`],
  [/^(tahoma|verdana|segoe ui|@?ms p?gothic|mediascape.*)$/i,
    'Tahoma, Verdana, "DejaVu Sans", "Segoe UI", system-ui, sans-serif'],
  [/^(comic sans ms|lucida handwriting|lucida calligraphy|brush script.*|vladimir script|mistral|kidstuff|alexshand|dom casual.*|curlz mt|beesknees.*|matisse.*|soopafresh|poptics.*|adlib.*|cactus love|candy sniper|caligula.*|cafe noir.*|cain|donald|earth|swiss cheesed)$/i,
    SCRIPT],
  [/^(trebuchet ms|century gothic|lucida sans|lucida sans unicode|futura md bt|arial rounded mt bold|arcanewide)$/i,
    '"Trebuchet MS", "Century Gothic", "DejaVu Sans", sans-serif'],
];

function fontStack(face) {
  const f = String(face || '').trim();
  if (!f) return 'Arial, "Liberation Sans", sans-serif';
  // the face itself first (installed locally?), then the closest stand-in
  const own = `"${f.replace(/"/g, '')}", `;
  for (const [re, stack] of FONT_MAP) if (re.test(f)) return own + stack;
  // unknown (often decorative) face: try it, else a neutral sans
  return own + SANS;
}

const DEFAULT_LOGFONT = { height: -13, weight: 400, italic: 0, underline: 0, faceName: 'Arial' };

export function logFont(game, handle) {
  const bank = game?.fontBank;
  let f = null;
  if (bank instanceof Map) f = bank.get(handle);
  if (!f && Array.isArray(game?.fonts)) { // MFA adapter: [{handle, logFont}]
    const e = game.fonts.find((x) => x && x.handle === handle);
    f = e?.logFont || null;
  }
  return f || DEFAULT_LOGFONT;
}

// A font handle without an entry in the font bank (65535 in many converted
// Klik & Play games): the original draws the Windows stock font "System",
// the bold 16 px bitmap face (cell 13 + 3 px), whatever the object says.
// Its character widths are a table (SYSTEM_FONT_WIDTHS, from vgasys.fon;
// "Click on Kenny To Take Care Of" = 203 px); they decide line breaks and
// word positions. Drawn with Arial Bold at 13 px, the closest outline face
// (same cell, the same text 202 px wide); other stand-ins are stretched to
// the table width (textCell: `stretch`). Checked against the original
// under Wine with the System font loaded: line widths, breaks, the 16 px
// line step and the line starts of the texts on the first frames of South
// Park Gold, Shoot and Ultra agree to the pixel. (A Wine that does not find
// its bitmap fonts substitutes Arial Bold stretched to an average width of
// 7 px - that text is a fifth wider than on Windows and no reference.)
const SYSTEM_FONT = {
  css: 'bold 13px Arial, "Liberation Sans", Helvetica, "DejaVu Sans", sans-serif',
  size: 13, ascent: 13, descent: 3, probe: 'Click on Kenny To Take Care Of',
};
let systemWidths = null;
export function systemCharWidths() {
  if (!systemWidths) systemWidths = Int16Array.from(SYSTEM_FONT_WIDTHS, (c) => parseInt(c, 36));
  return systemWidths;
}
const isSystemFace = (face) => /^system$/i.test(String(face || '').trim());

// The Windows bitmap faces (MS Sans Serif, Small Fonts, Courier, Fixedsys,
// System) exist in a few fixed pixel sizes only. GDI takes the largest size
// that is not higher than asked for (lfHeight < 0: character height = cell
// minus internal leading; > 0: cell height), the smallest one if all are
// higher, and enlarges it by whole factors only. A bold request on a regular
// face makes every character 1 px wider (tmOverhang 1).
// Measured under Wine on programs that ask for these faces (GetTextMetrics
// and GetTextExtent in Wine's +font trace): MS Sans Serif -16 and -20 -> the
// 20 px size as it is ("Press CTRL+Y to change Controls" 243 px), -32 -> the
// same doubled (cell 40, ascent 32, "Kenny ... Cartman" 434 px), -19 bold ->
// 20 px, "SOUTH PARK" 113 px; Small Fonts -8 bold -> 11 px, overhang 1.
// Only those points are measured: where exactly the factor steps up (2x from
// a quarter cell minus 1 px below the double height, 3x and more from a
// quarter cell below) is Wine's GDI rule, and bold together with a factor
// (here: the widened character times the factor) was not measurable.
// The sizes and widths (BITMAP_FONTS) are those of WINE'S REPLICAS of the
// faces, not of the Windows files: real Windows has more sizes (MS Sans
// Serif above 20 px, Small Fonts below 11 px, Courier above 13 px) and may
// differ in single widths; MS Serif and Terminal have no replica and stay
// with their outline stand-ins.
// Returns { cell, ascent, descent, lead, scale, widths, heavy } or null.
const BITMAP_ALIAS = { helv: 'ms sans serif' }; // (Windows font substitute)
const bitmapCache = new Map();
export function bitmapFont(face, height, bold = false) {
  const f = String(face || '').trim().toLowerCase();
  const fam = BITMAP_ALIAS[f] || f;
  const sizes = BITMAP_FONTS[fam];
  if (!sizes) return null;
  const h = Math.round(height) || -13;
  const key = `${fam}|${h}|${bold ? 1 : 0}`;
  let r = bitmapCache.get(key);
  if (r) return r;
  let best = null, diff = 0;
  for (const s of sizes) {
    const d = h > 0 ? h - s[0] : -h - (s[0] - s[2]);
    if (!best || (diff > 0 && d >= 0 && d < diff) || (diff < 0 && d > diff)) { best = s; diff = d; }
  }
  const [cell, ascent, lead, weight, tab] = best;
  const want = diff + cell;
  let scale = Math.max(1, Math.ceil(want / cell));
  const over = scale * cell - want;
  if (scale > 2 ? over > (cell >> 2) : scale === 2 && over > (cell >> 2) - 1) scale--;
  const extra = bold && weight < 600 ? 1 : 0;
  const widths = new Int16Array(190);
  for (let i = 0; i < 190; i++) widths[i] = ((typeof tab === 'number' ? tab : parseInt(tab[i], 36)) + extra) * scale;
  r = { family: fam, cell: cell * scale, ascent: ascent * scale, descent: (cell - ascent) * scale, lead: lead * scale, scale, widths, heavy: bold || weight >= 600 };
  bitmapCache.set(key, r);
  return r;
}
// Outline stand-ins the glyphs are drawn with; every word is brought to its
// table width (drawTextBox), so only the look depends on the face.
const BITMAP_STANDIN = {
  'ms sans serif': SANS, 'small fonts': SANS, system: 'Arial, "Liberation Sans", Helvetica, "DejaVu Sans", sans-serif',
  courier: MONO, fixedsys: '"Fixedsys Excelsior", "Courier New", "Liberation Mono", monospace',
};
// CSS font of a bitmap face for an HTML control (widgets.js): the size GDI
// picks as line height, drawn with the stand-in. HTML cannot bring every
// word to its table width like drawTextBox does; a fixed-pitch face gets
// the stand-in size whose columns are as wide as the original's instead
// (Courier New and its metric twins advance 0.6 em).
export function bitmapCssFont(bm, italic = false) {
  const fixed = bm.widths.every((w) => w === bm.widths[0]);
  const px = fixed ? Math.round(bm.widths[0] / 0.6 * 100) / 100 : bm.cell - bm.lead;
  return `${italic ? 'italic ' : ''}${bm.heavy ? 'bold ' : ''}${px}px/${bm.cell}px ${fixed ? MONO : BITMAP_STANDIN[bm.family] || SANS}`;
}

// LOGFONT -> { css, size, lineHeight, underline, face, bold, italic, system }.
// A negative height is the character (em) height in pixels, a positive one
// the cell height including internal leading (~ 1.2 em for usual faces).
// Overrides from actions (inst.font = {face,size,bold,italic,underline})
// win. `lineHeight` is only the nominal cell of a face nothing is known
// about; textCell() gives the real one.
// Texts of non-Unicode games are bytes; the character set of the font says
// which letters they stand for (Polish titles: 238, code page 1250).
const CODE_PAGES = { 0: 1252, 1: 1252, 161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250 };
const decoders = new Map();
export function textInCharset(text, charSet) {
  const page = CODE_PAGES[charSet];
  if (!page || !/[\x80-\xff]/.test(text) || /[^\0-\xff]/.test(text)) return text;
  if (page === 1252 && !/[\x80-\x9f]/.test(text)) return text;
  let d = decoders.get(page);
  if (!d) { d = new TextDecoder(`windows-${page}`); decoders.set(page, d); }
  return d.decode(Uint8Array.from(text, (c) => c.charCodeAt(0)));
}

// Texts Windows draws without a font of the game (message boxes, menus,
// labels of controls) use the code page of the system. The game was made on
// a system that showed them properly, and its fonts tell which one that was:
// the most frequent character set other than the western one, if any.
const systemCharsets = new WeakMap();
export function systemText(game, text) {
  text = String(text ?? '');
  if (!game || game.unicode || !/[\x80-\xff]/.test(text)) return text;
  let set = systemCharsets.get(game);
  if (set === undefined) {
    const count = new Map();
    for (const f of game.fontBank?.values?.() ?? []) {
      const c = (f?.logFont ?? f)?.charSet;
      if (c > 1 && CODE_PAGES[c]) count.set(c, (count.get(c) ?? 0) + 1);
    }
    set = [...count].sort((x, y) => y[1] - x[1])[0]?.[0] ?? 0;
    systemCharsets.set(game, set);
  }
  return textInCharset(text, set);
}

export function fontSpec(game, handle, override = null) {
  const lf = logFont(game, handle);
  const noEntry = lf === DEFAULT_LOGFONT && game?.fontBank instanceof Map;
  let size = lf.height < 0 ? -lf.height : lf.height > 0 ? Math.round(lf.height / 1.2) : 13;
  let bold = (lf.weight || 400) >= 600;
  let italic = !!lf.italic;
  let underline = !!lf.underline;
  let face = lf.faceName;
  const charSet = game?.unicode || override?.face ? undefined : lf.charSet;
  if (override) {
    if (override.face) face = override.face;
    if (override.size > 0) size = override.size;
    if (override.bold != null) bold = !!override.bold;
    if (override.italic != null) italic = !!override.italic;
    if (override.underline != null) underline = !!override.underline;
  }
  // LOGFONT height as the bitmap faces need it (they tell cell height from
  // character height); a size set by an action is a character height
  const lfHeight = override?.size > 0 ? -override.size : lf.height || -13;
  const stock = !override?.face && noEntry;
  if (stock || (isSystemFace(face) && bitmapFont(face, lfHeight).scale === 1)) {
    return { css: SYSTEM_FONT.css, size: SYSTEM_FONT.size, lineHeight: SYSTEM_FONT.ascent + SYSTEM_FONT.descent, underline, face: 'System', bold: true, italic: false, system: true, charSet };
  }
  const bm = bitmapFont(face, lfHeight, bold);
  if (bm) {
    // `size`: the character height asked for (gdiCharWidths finds the same
    // table again from it); the stand-in is drawn at the table's own
    const px = bm.cell - bm.lead;
    const css = `${italic ? 'italic ' : ''}${bm.heavy ? 'bold ' : ''}${px}px ${BITMAP_STANDIN[bm.family] || SANS}`;
    return { css, size: lfHeight < 0 ? -lfHeight : px, lineHeight: bm.cell, underline, face: String(face).trim(), bold, italic, system: false, bitmap: bm, charSet };
  }
  size = Math.max(1, Math.round(size));
  face = String(face || '').trim() || 'Arial';
  const css = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px ${fontStack(face)}`;
  return { css, size, lineHeight: Math.ceil(size * 1.15), underline, face, bold, italic, system: false, charSet };
}

// ---------------------------------------------------- Windows line metrics

// tmAscent/tmDescent of a core face as Windows computes them: the VDMX
// table of the face and style at that pixel size, outside it (and for faces
// without one, e.g. Arial Black) the rounded usWinAscent/usWinDescent.
// Data: fontmetrics.js (generated from the fonts by tools/fontmetrics.py).
const CORE_ALIAS = { helvetica: 'arial', 'arial mt': 'arial', times: 'times new roman', courier: 'courier new' };
// (not a core font; Liberation Sans Narrow carries its vertical metrics)
const CORE_EXTRA = { 'arial narrow': { upm: 2048, wa: 1916, wd: 434, s: [null, null, null, null], v: [] } };
const VDMX_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const vdmxCache = new Map();
function vdmxTable(packed) {
  let t = vdmxCache.get(packed);
  if (t) return t;
  const [start, a0, d0, seq] = packed;
  const asc = [a0], desc = [d0];
  for (let i = 0; i < seq.length; i++) {
    const v = VDMX_DIGITS.indexOf(seq[i]);
    asc.push(asc[i] + (v >> 3) - 2);
    desc.push(desc[i] + (v & 7) - 2);
  }
  t = { start, asc, desc };
  vdmxCache.set(packed, t);
  return t;
}

export function coreFontCell(face, size, bold = false, italic = false) {
  const f = String(face || '').trim().toLowerCase();
  const key = CORE_ALIAS[f] || f;
  const d = CORE_FONT_DATA[key] || CORE_EXTRA[key];
  if (!d) return null;
  const px = Math.max(1, Math.round(size));
  const ti = d.s[(bold ? 1 : 0) + (italic ? 2 : 0)];
  if (ti != null) {
    const t = vdmxTable(d.v[ti]);
    const i = px - t.start;
    if (i >= 0 && i < t.asc.length) return { ascent: t.asc[i], descent: t.desc[i] };
  }
  return { ascent: Math.round(d.wa * px / d.upm), descent: Math.round(d.wd * px / d.upm) };
}

// Character widths as GDI gives them: whole pixels per character, hinted
// (the device widths of the font's hdmx table or what its instructions
// produce), synthetic bold one pixel wider, synthetic italic as wide as the
// upright face. Browsers measure unhinted, fractional advances; a line of
// Times New Roman at 13 px is several pixels off, enough to move a word to
// the next line. Data: fontmetrics.js, every style of the core faces at
// every pixel size from CORE_FONT_WIDTHS_FROM to 300 (checked against
// GetCharWidth32 under Wine with the classic TrueType interpreter, all
// sizes). Above the table the rounded linear advance is used; measured, GDI
// differs from it there by 1-2 px for single characters only.
// Returns an Int16Array indexed by gdiCharIndex(), or null (no table: the
// browser measures). "Courier" is a bitmap face on Windows, not Courier New;
// it and the other bitmap faces have their own tables (bitmapFont).
const gdiCache = new Map();
const gdiSizes = new WeakMap(); // table of a font file -> sequence per pixel size
export function gdiCharWidths(face, size, bold = false, italic = false) {
  const bm = bitmapFont(face, -Math.round(size), bold);
  if (bm) return bm.widths;
  const f = String(face || '').trim().toLowerCase();
  const fam = f === 'courier' ? f : (CORE_ALIAS[f] || f);
  const d = CORE_FONT_WIDTHS[fam];
  const px = Math.round(size);
  const ref = d ? d.s[(bold ? 1 : 0) + (italic ? 2 : 0)] : null;
  if (ref == null || !(px >= CORE_FONT_WIDTHS_FROM)) return null;
  const key = `${fam}|${ref}|${px}`;
  let w = gdiCache.get(key);
  if (w) return w;
  const tab = d.t[ref >> 1];
  let sizes = gdiSizes.get(tab);
  if (!sizes) gdiSizes.set(tab, sizes = tab[1].split(','));
  const seq = sizes[px - CORE_FONT_WIDTHS_FROM] || 'g'; // beyond the table: linear ('g' = offset 0)
  const adv = tab[0];
  const upm = CORE_FONT_DATA[fam]?.upm || 2048;
  const n = adv.length / 2;
  w = new Int16Array(n);
  const digit = (i) => VDMX_DIGITS.indexOf(seq[i]);
  const base = digit(0) - 32 + (ref & 1);
  for (let i = 0; i < n; i++) {
    const units = VDMX_DIGITS.indexOf(adv[2 * i]) * 64 + VDMX_DIGITS.indexOf(adv[2 * i + 1]);
    w[i] = Math.floor(units * px / upm + 0.5) + base;
  }
  for (let i = 1, c = 0; i < seq.length; i++) {
    const v = digit(i);
    if (v === 63) { w[c++] += digit(++i) - 32; continue; }
    c += Math.floor(v / 3);
    if (v % 3 !== 2) w[c++] += v % 3 ? 1 : -1;
  }
  if (gdiCache.size > 300) gdiCache.clear();
  gdiCache.set(key, w);
  return w;
}
// Core face without a file for the requested style (Impact and Arial Black
// have one file each): the browser makes up the bold or slanted glyphs, and
// browsers disagree on their widths (Firefox widens faked bold, Chrome does
// not). GDI's width is known, see drawTextBox.
export function syntheticStyle(face, bold = false, italic = false) {
  const f = String(face || '').trim().toLowerCase();
  const s = CORE_FONT_WIDTHS[f === 'courier' ? f : (CORE_ALIAS[f] || f)]?.s;
  if (!s) return false;
  const file = (i) => s[i] >> 1; // table of the font file (lowest bit: faked bold)
  const i = (bold ? 1 : 0) + (italic ? 2 : 0);
  return (bold && file(i) === file(i - 1)) || (italic && file(i) === file(i - 2));
}
// table index of a character (Windows-1252 32..126 and 161..255), else -1
const gdiCharIndex = (code) => (code >= 32 && code <= 126 ? code - 32 : code >= 161 && code <= 255 ? code - 66 : -1);
// Width of `s` in GDI pixels; characters outside the table go to
// `other(ch)` (the browser's width, rounded).
export function gdiTextWidth(widths, s, other = () => 0) {
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const k = gdiCharIndex(s.charCodeAt(i));
    w += k >= 0 ? widths[k] : other(s[i]);
  }
  return w;
}

// Is the face itself installed (or aliased by the system to a metric
// compatible one)? A missing family measures like the generic fallback
// behind it, so with two different fallbacks an installed face is the one
// that gives the same width both times.
const installedCache = new Map();
export function fontInstalled(ctx, face) {
  const key = String(face || '').trim().toLowerCase().replace(/["\\]/g, '');
  if (!key) return false;
  let v = installedCache.get(key);
  if (v !== undefined) return v;
  v = false;
  try {
    const prev = ctx.font;
    const probe = 'mmwwiill10 AaBbGgQq@#';
    const width = (css) => { ctx.font = css; return ctx.measureText(probe).width; };
    const m0 = width('64px monospace'), s0 = width('64px serif');
    const m1 = width(`64px "${key}", monospace`), s1 = width(`64px "${key}", serif`);
    v = m1 === s1 && (m1 !== m0 || s1 !== s0);
    ctx.font = prev;
  } catch { /* no canvas text (headless): treated as not installed */ }
  installedCache.set(key, v);
  return v;
}

// Faces whose usual stand-ins are metric compatible (Liberation/Croscore):
// same widths and line breaks as the original face even if it is missing.
const METRIC_SAFE = /^(arial|helvetica|arial mt|times new roman|times|courier new|courier|arial narrow)$/i;
export function isSubstituteFont(face) {
  return !METRIC_SAFE.test(String(face || 'Arial').trim());
}

// Line box of a text line like a Windows text cell: the cell top is the
// line top, the baseline lies tmAscent below it, lines step by tmHeight =
// tmAscent + tmDescent (no external leading; measured on the original).
// Result: { lineHeight, base, descent, exact, stretch }.
//  - bitmap faces (bitmapFont): cell and ascent of the size GDI picks;
//  - core faces: the Windows values from the table, the same in every
//    browser (their own font metrics differ: Chrome and Firefox round and
//    pick the tables differently, and neither knows VDMX);
//  - another installed face: the browser's ascent/descent of that face;
//  - a face that is not there (`exact` false, a substitute of different
//    width is drawn): the nominal cell, divided in the drawn face's
//    ascent/descent ratio, unless the table knows the real cell.
// `exact`: the drawn glyphs have the widths of the requested face, so the
// original's layout rules apply as they are. `stretch`: horizontal factor
// (System font stand-ins). Measured at the alphabetic baseline on purpose:
// what textBaseline 'top' means differs between browsers (Firefox takes an
// "em ascent" from the font tables, for Arial Black ~1.4 em, which pushed
// titles half out of their box). Leaves ctx.font = spec.css and
// ctx.textBaseline alphabetic.
const cellCache = new WeakMap(); // ctx -> Map<css, cell>
export function textCell(ctx, spec) {
  ctx.textBaseline = 'alphabetic';
  let cache = cellCache.get(ctx);
  if (!cache) cellCache.set(ctx, cache = new Map());
  // (a bitmap face: nothing to measure, and its stand-in css is not unique)
  let cell = spec.bitmap ? measureCell(ctx, spec) : cache.get(spec.css);
  if (!cell) {
    cell = measureCell(ctx, spec);
    if (cache.size > 400) cache.clear();
    cache.set(spec.css, cell);
  }
  ctx.font = spec.css;
  return cell;
}

function measureCell(ctx, spec) {
  if (spec.system) {
    ctx.font = spec.css;
    const w = ctx.measureText(SYSTEM_FONT.probe).width;
    let stretch = w > 0 ? gdiTextWidth(systemCharWidths(), SYSTEM_FONT.probe) / w : 1;
    if (Math.abs(stretch - 1) < 0.03) stretch = 1; // Arial Bold or a metric compatible face
    return { lineHeight: SYSTEM_FONT.ascent + SYSTEM_FONT.descent, base: SYSTEM_FONT.ascent, descent: SYSTEM_FONT.descent, exact: true, stretch };
  }
  if (spec.bitmap) {
    const b = spec.bitmap;
    return b.cellInfo || (b.cellInfo = { lineHeight: b.cell, base: b.ascent, descent: b.descent, exact: true, stretch: 1, bitmap: true });
  }
  const exact = !isSubstituteFont(spec.face) || fontInstalled(ctx, spec.face);
  const core = coreFontCell(spec.face, spec.size, spec.bold, spec.italic);
  if (core) return { lineHeight: core.ascent + core.descent, base: core.ascent, descent: core.descent, exact, stretch: 1, core: true };
  ctx.font = spec.css;
  const m = ctx.measureText('Hg');
  const a = m.fontBoundingBoxAscent, d = m.fontBoundingBoxDescent;
  if (!(a > 0) || !(d >= 0)) return { lineHeight: spec.lineHeight, base: Math.round(spec.lineHeight * 0.8), descent: Math.ceil(spec.size * 0.25), exact, stretch: 1 };
  if (exact) return { lineHeight: Math.max(1, Math.round(a) + Math.round(d)), base: Math.round(a), descent: Math.round(d), exact, stretch: 1 };
  return { lineHeight: spec.lineHeight, base: Math.round(spec.lineHeight * a / (a + d)), descent: Math.ceil(d), exact, stretch: 1 };
}

// Word wrap like the original (measured under Wine, Fusion runtime and
// Klik & Play alike): explicit line breaks, then breaks at spaces and also
// after "-" and "/". A word goes on the line only if it fits together with
// the space that follows it (Courier New 13 px wide: 41 characters = 533 px
// do not fit a 542 px box when a space follows); the last word of a
// paragraph counts without trailing spaces. A single word wider than the
// box is not split, it stays on its own line (and is cut off at the box
// edges). The box ends such a line by itself, so an explicit line break
// right after it starts one more line: an empty line follows. Measured on
// copies of two games with nothing but a font height changed: South Park
// Pro-Racing frame 1, "Acellerate|Brake|..." centred in 306 px - Comic Sans
// 62 px: "Acellerate" 304 px, "Brake" on line 2; 63 px: 310 px, cut off on
// both sides, line 2 empty, "Brake" on line 3; South Park Shoot frame 1,
// "SOUTH|PARK" in 530 px - Times New Roman bold italic 156 px (529 px) keeps
// "PARK" on line 2, 157 px (531 px) pushes it down. `width(s)`: text width
// in px.
export function wrapLines(width, text, maxWidth) {
  const out = [];
  const raws = String(text).split(/\r\n|\r|\n/);
  for (let r = 0; r < raws.length; r++) {
    const raw = raws[r];
    if (!(maxWidth > 0) || width(raw) <= maxWidth) { out.push(raw); continue; }
    let line = '';
    const words = raw.split(/(?<=[ \-/])/);
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const test = line + word;
      if (!line || width(i === words.length - 1 ? test.trimEnd() : test) <= maxWidth) line = test;
      else { out.push(line.trimEnd()); line = word; }
    }
    line = line.trimEnd();
    out.push(line);
    if (r < raws.length - 1 && width(line) > maxWidth) out.push('');
  }
  return out;
}

const layoutCache = new WeakMap(); // state object -> {key, lines, squeeze}

// Layout for a box: wrap at the box width. Only with a substitute font (the
// requested face is neither installed nor metric compatible): if that needs
// more lines than the box holds for the original face (or a word is wider
// than the box), wrap at a wider virtual width instead and squeeze
// horizontally. The author sized the box for the real face; this keeps the
// line breaks close to what that face produced.
function layoutText(width, text, w, h, lineHeight, substitute) {
  let lines = wrapLines(width, text, w > 0 ? w : 0);
  if (!substitute || !(w > 0)) return { lines, squeeze: 1 };
  // (a quarter line of tolerance: the nominal cell of an unknown face is a
  // guess, a 78 px box holds two 41 px lines of a face that really has 39)
  const maxLines = Math.max(1, Math.floor(((h > 0 ? h : Infinity) + lineHeight / 4) / lineHeight));
  const widest = (ls) => Math.max(0, ...ls.map((l) => width(l)));
  const fits = (ls, limit) => ls.length <= maxLines && widest(ls) <= limit + 0.5;
  if (fits(lines, w)) return { lines, squeeze: 1 };
  let lo = 1, hi = 3, best = null;
  const wideLines = wrapLines(width, text, w * hi);
  if (!fits(wideLines, w * hi)) {
    // even 3x does not fit: squeeze the widest line to the box
    const ls = wideLines.length <= maxLines ? wideLines : lines;
    return { lines: ls, squeeze: Math.max(1 / hi, Math.min(1, w / Math.max(1, widest(ls)))) };
  }
  best = wideLines;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const ls = wrapLines(width, text, w * mid);
    if (fits(ls, w * mid)) { hi = mid; best = ls; } else lo = mid;
  }
  lines = best;
  return { lines, squeeze: Math.min(1, w / Math.max(1, widest(lines))) };
}

// A line as GDI sets it: words (with the spaces after them) and their
// offsets from the line start, summed from the GDI character widths.
function gdiRow(width, line) {
  const segs = [];
  let dx = 0;
  for (const t of line.match(/\S+\s*|\s+/g) || []) {
    segs.push({ t, dx });
    dx += width(t);
  }
  return { segs, width: dx };
}

// Draw text into the box (x, y, w, h) with paragraph alignment flags, by
// the rules of the original (measured under Wine with the real core fonts):
// wrapped at the box width, placed at the top of the box unless a flag says
// otherwise, lines tmHeight apart. `clip` (text objects): cut off at the
// left and right box edges - also on both sides of centred text - but never
// vertically: lines that do not fit run on below the box.
export function drawTextBox(ctx, game, { x, y, w, h, text, color, fontHandle, fontOverride, flags, cacheKey, clip = false }) {
  const spec = fontSpec(game, fontHandle, fontOverride);
  text = textInCharset(String(text), spec.charSet);
  const cell = textCell(ctx, spec);
  ctx.fillStyle = rgb(color, '#000');
  const stretch = cell.stretch || 1;
  // GDI widths where the table has the face (and the face, or a metric
  // compatible one, is what gets drawn): they decide the line breaks and
  // where centred and right aligned lines start
  // (System font: its own table, whatever face stands in for the glyphs)
  const gdi = spec.system ? systemCharWidths()
    : spec.bitmap ? spec.bitmap.widths
      : cell.exact && stretch === 1 ? gdiCharWidths(spec.face, spec.size, spec.bold, spec.italic) : null;
  const other = (ch) => Math.round(ctx.measureText(ch).width);
  const width = gdi ? (s) => gdiTextWidth(gdi, s, other) : (s) => ctx.measureText(s).width * stretch;
  const substitute = clip && !cell.exact;
  const key = `${spec.css}|${cell.lineHeight}|${w}|${h}|${substitute}|${text}`;
  let layout;
  const cached = cacheKey ? layoutCache.get(cacheKey) : null;
  if (cached && cached.key === key) layout = cached;
  else {
    layout = { key, ...layoutText(width, text, w, h, cell.lineHeight, substitute) };
    // each word (with the spaces after it) at its GDI offset in the line:
    // the browser's own advances would drift away from the original's
    if (gdi) layout.rows = layout.lines.map((line) => gdiRow(width, line));
    // faked style: letters spaced so that every word has its GDI width
    if (gdi && !spec.system && !spec.bitmap && syntheticStyle(spec.face, spec.bold, spec.italic)) {
      const spacing = 'letterSpacing' in ctx;
      for (const row of layout.rows) {
        for (const seg of row.segs) {
          const word = seg.t.trimEnd();
          const drawn = word ? ctx.measureText(word).width : 0;
          if (!(drawn > 0)) continue;
          if (spacing) seg.ls = (width(word) - drawn) / word.length;
          else seg.k = width(word) / drawn;
        }
      }
    }
    // bitmap face: the stand-in's glyphs have other widths, every word is
    // stretched to the width the table gives it
    if (spec.bitmap) {
      for (const row of layout.rows) {
        for (const seg of row.segs) {
          const word = seg.t.trimEnd();
          const drawn = word ? ctx.measureText(word).width : 0;
          seg.k = drawn > 0 ? Math.max(0.5, Math.min(2, width(word) / drawn)) : 1;
        }
      }
    }
    if (cacheKey) layoutCache.set(cacheKey, layout);
  }
  const { lines } = layout;
  const squeeze = layout.squeeze * stretch;
  const f = flags || {};
  // A box sized for a face nothing is known about holds that face's
  // tmHeight per line; the nominal cell of the stand-in is shrunk to that
  // (not below the em height), so that the lines keep their places.
  let { lineHeight, base } = cell;
  if (!cell.exact && !cell.core && h > 0 && lines.length * lineHeight > h && lines.length * spec.size <= h) {
    const lh = Math.floor(h / lines.length);
    base = Math.round(base * lh / lineHeight);
    lineHeight = lh;
  }
  const total = lines.length * lineHeight;
  let ty = y;
  if (h > 0) {
    if (f.VerticalCenter) ty = y + Math.round((h - total) / 2);
    else if (f.BottomAligned) ty = y + h - total;
  }
  const clipped = clip && w > 0;
  if (clipped) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, ty - 4 * lineHeight, w, total + 8 * lineHeight);
    ctx.clip();
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ly = Math.round(ty + i * lineHeight + base);
    const row = layout.rows ? layout.rows[i] : null;
    if (row) { // GDI: whole pixels, line start from the GDI line width
      let lx = Math.round(x);
      if (w > 0 && f.HorizontalCenter) lx += Math.floor((w - row.width) / 2);
      else if (w > 0 && f.RightAligned) lx += w - row.width;
      ctx.textAlign = 'left';
      for (let pass = f.Relief ? 0 : 1; pass < 2; pass++) {
        const prev = ctx.fillStyle;
        if (!pass) ctx.fillStyle = 'rgba(0,0,0,0.6)';
        for (const seg of row.segs) {
          const sx = lx + seg.dx + 1 - pass;
          const k = seg.k || stretch;
          if (seg.ls) {
            ctx.letterSpacing = `${seg.ls}px`;
            ctx.fillText(seg.t, sx, ly + 1 - pass);
            ctx.letterSpacing = '0px';
            continue;
          }
          if (k === 1) { ctx.fillText(seg.t, sx, ly + 1 - pass); continue; }
          ctx.save(); // stand-in of another width: each word stretched into its place
          ctx.translate(sx, 0);
          ctx.scale(k, 1);
          ctx.fillText(seg.t, 0, ly + 1 - pass);
          ctx.restore();
        }
        ctx.fillStyle = prev;
      }
      if (spec.underline && line) ctx.fillRect(lx, ly + Math.max(1, Math.round(spec.size / 10)), row.width, Math.max(1, Math.round(spec.size / 14)));
      continue;
    }
    let tx = x;
    let align = 'left';
    if (w > 0 && f.HorizontalCenter) { tx = x + w / 2; align = 'center'; }
    else if (w > 0 && f.RightAligned) { tx = x + w; align = 'right'; }
    ctx.textAlign = align;
    // horizontal squeeze/stretch around the alignment anchor (relative to
    // the current transform: playfield scroll/scale stay intact)
    const ax = Math.round(tx);
    if (squeeze !== 1) {
      ctx.save();
      ctx.translate(ax, 0);
      ctx.scale(squeeze, 1);
    }
    const dx = squeeze !== 1 ? 0 : ax;
    if (f.Relief) {
      const prev = ctx.fillStyle;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillText(line, dx + 1, ly + 1);
      ctx.fillStyle = prev;
    }
    ctx.fillText(line, dx, ly);
    if (spec.underline && line) {
      const lw = ctx.measureText(line).width;
      const lx = align === 'center' ? dx - lw / 2 : align === 'right' ? dx - lw : dx;
      ctx.fillRect(Math.round(lx), ly + Math.max(1, Math.round(spec.size / 10)), Math.ceil(lw), Math.max(1, Math.round(spec.size / 14)));
    }
    if (squeeze !== 1) ctx.restore();
  }
  if (clipped) ctx.restore();
  ctx.textAlign = 'left';
}

// ------------------------------------------------------------ primitives

// gradient on a 15/16-bit screen: one band per colour (screencolour.js)
export function bandedStops(gradient, from, to, length, bits = 15) {
  let last = null;
  for (let i = 0; i < length; i++) {
    const at = (k) => Math.trunc(from[k] + ((to[k] - from[k]) * i) / length);
    const c = rgb(screenColour({ r: at('r'), g: at('g'), b: at('b') }, bits));
    if (c === last) continue;
    if (last) gradient.addColorStop(i / length, last);
    gradient.addColorStop(i / length, c);
    last = c;
  }
}

function drawShape(ctx, game, shape, x, y, w, h) {
  if (!shape) return;
  const t = shape.shapeType || 2;
  const fill = shape.fillType ?? 0;
  const bs = shape.borderSize || 0;
  if (t === 1) { // line
    ctx.strokeStyle = rgb(shape.borderColor);
    ctx.lineWidth = Math.max(1, bs);
    const lf = shape.lineFlags || {};
    const x0 = lf.InverseX ? x + w : x, x1 = lf.InverseX ? x : x + w;
    const y0 = lf.InverseY ? y + h : y, y1 = lf.InverseY ? y : y + h;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    return;
  }
  const path = () => {
    ctx.beginPath();
    if (t === 3) ctx.ellipse(x + w / 2, y + h / 2, Math.max(0, w / 2), Math.max(0, h / 2), 0, 0, Math.PI * 2);
    else ctx.rect(x, y, w, h);
  };
  let style = null;
  if (fill === 1) style = rgb(shape.color1);
  else if (fill === 2) {
    const vertical = (shape.gradientFlags & 1) !== 0;
    const g = vertical ? ctx.createLinearGradient(x, y, x, y + h) : ctx.createLinearGradient(x, y, x + w, y);
    if (game.screenBits) bandedStops(g, shape.color1, shape.color2 || shape.color1, Math.round(vertical ? h : w), game.screenBits);
    else {
      g.addColorStop(0, rgb(shape.color1));
      g.addColorStop(1, rgb(shape.color2 || shape.color1));
    }
    style = g;
  } else if (fill === 3 && shape.image >= 0) {
    const c = imageCanvas(game, shape.image);
    if (c) {
      style = patternOf(ctx, c);
      style.setTransform?.(new DOMMatrix([1, 0, 0, 1, x, y]));
    }
  }
  if (style) {
    ctx.fillStyle = style;
    if (t === 3) { path(); ctx.fill(); } else ctx.fillRect(x, y, w, h);
  }
  if (bs > 0 && shape.borderColor) {
    ctx.strokeStyle = rgb(shape.borderColor);
    ctx.lineWidth = bs;
    if (t === 3) {
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + h / 2, Math.max(0, w / 2 - bs / 2), Math.max(0, h / 2 - bs / 2), 0, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      ctx.strokeRect(x + bs / 2, y + bs / 2, w - bs, h - bs);
    }
  }
}

// Fusion ink effects (low byte of the ink word) -> canvas composite ops.
const INK_COMPOSITE = {
  2: 'difference', // invert (approximation)
  3: 'difference', // XOR
  4: 'multiply',   // AND  (3 to 5: only where drawBitInk leaves it to the canvas)
  5: 'screen',     // OR
  9: 'lighter',    // ADD
  11: 'lighter',   // SUB (between two inversions, see subtract)
};

// (`alpha` of the layer: set by the Layer extension)
function applyInk(ctx, item, inst) {
  const effect = (inst?.ink ? inst.ink.effect : item?.inkEffect ?? 0) & 0xff;
  let alpha = 1;
  if (effect === 1) alpha = 1 - Math.min(128, (inst?.ink ? inst.ink.value : item.inkEffectValue) || 0) / 128;
  if (!inst && item?.inkEffect & 0x1000) alpha *= item.blend / 255;
  if (inst && inst.alpha != null && inst.alpha < 255) alpha *= Math.max(0, inst.alpha) / 255;
  const layer = inst?.rt?.frameState?.frame?.layers?.[inst.layer || 0];
  if (layer?.alpha !== undefined) alpha *= layer.alpha / 255;
  ctx.globalAlpha = alpha;
  const op = INK_COMPOSITE[effect];
  if (op && !inst?.plainInk) ctx.globalCompositeOperation = op;
}

function resetInk(ctx) {
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

// Image with hotspot at (x, y); optional rotation (degrees, counter-
// clockwise like Fusion), scale and mirroring.
function drawImageAt(ctx, game, handle, x, y, xf = null) {
  const img = game.images?.get?.(handle);
  const c = imageCanvas(game, handle);
  if (!img || !c) return;
  const hx = img.hotspotX || 0, hy = img.hotspotY || 0;
  const angle = xf?.angle || 0;
  const sx = (xf?.scaleX ?? 1) * (xf?.mirrorX ? -1 : 1);
  const sy = (xf?.scaleY ?? 1) * (xf?.mirrorY ? -1 : 1);
  if (!angle && sx === 1 && sy === 1) {
    ctx.drawImage(c, Math.round(x - hx), Math.round(y - hy));
    return;
  }
  ctx.save();
  ctx.translate(Math.round(x), Math.round(y));
  if (angle) ctx.rotate(-angle * Math.PI / 180);
  ctx.scale(sx, sy);
  ctx.drawImage(c, -hx, -hy);
  ctx.restore();
}

// ------------------------------------------------------- object drawing

function counterText(value, c) {
  let v = Number(value) || 0;
  let s;
  if (!Number.isInteger(v) || c?.formatFloat) {
    if (c?.useDecimals) s = v.toFixed(c.decimals || 0);
    else if (c?.formatFloat) s = String(parseFloat(v.toPrecision(Math.max(1, Math.min(21, c.floatDigits || 6)))));
    else s = String(parseFloat(v.toFixed(6)));
  } else {
    s = String(Math.abs(v));
    if (c?.integerDigits > 0) s = s.padStart(c.integerDigits, '0');
    if (v < 0) s = `-${s}`;
  }
  return s;
}

const COUNTER_GLYPH = { '-': 10, '+': 11, '.': 12, e: 13, E: 13 };

// Counter / Score / Lives at (x, y). `value` is the displayed number,
// `min`/`max` the counter range (bars/animation).
function drawCounterObject(ctx, game, item, x, y, value, min, max, objectType, state) {
  const p = item.properties || {};
  const c = p.counters;
  if (!c) { // no display block: plain text fallback
    ctx.font = '16px Arial, sans-serif';
    ctx.fillStyle = '#fff';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'right';
    ctx.fillText(String(value), x, y);
    ctx.textAlign = 'left';
    return;
  }
  const t = c.displayType;
  if (t === 0) return; // hidden
  if (t === 1 && c.frames) { // numbers: hotspot bottom-right
    const text = counterText(value, c);
    const glyphs = [];
    let total = 0, height = 0;
    for (const ch of text) {
      const idx = ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : COUNTER_GLYPH[ch];
      const handle = idx != null ? c.frames[idx] : null;
      const img = handle != null ? game.images?.get?.(handle) : null;
      glyphs.push({ handle, img });
      total += img ? img.width : 0;
      height = Math.max(height, img ? img.height : 0);
    }
    let gx = Math.round(x - total);
    const gy = Math.round(y - height);
    for (const g of glyphs) {
      if (!g.img) continue;
      const cv = imageCanvas(game, g.handle);
      if (cv) ctx.drawImage(cv, gx, gy + (height - g.img.height));
      gx += g.img.width;
    }
    return;
  }
  if (t === 4 && c.frames && c.frames.length) { // animation
    if (objectType === 6) { // lives: one image per life, wrapped in the box
      const handle = c.frames[0];
      const img = game.images?.get?.(handle);
      const cv = imageCanvas(game, handle);
      if (!img || !cv) return;
      const n = Math.max(0, Math.min(1000, Math.floor(value)));
      const boxW = c.width > 0 ? c.width : img.width * n;
      const perRow = Math.max(1, Math.floor(boxW / img.width));
      for (let i = 0; i < n; i++) {
        const row = Math.floor(i / perRow), col = i % perRow;
        if (c.height > 0 && (row + 1) * img.height > c.height && row > 0) break;
        ctx.drawImage(cv, Math.round(x + col * img.width), Math.round(y + row * img.height));
      }
      return;
    }
    const n = c.frames.length;
    let idx;
    if (max > min) idx = Math.floor(((Math.min(max, Math.max(min, value)) - min) * (n - 1)) / (max - min));
    else idx = Math.max(0, Math.min(n - 1, Math.floor(value)));
    drawImageAt(ctx, game, c.frames[Math.max(0, Math.min(n - 1, idx))], x, y);
    return;
  }
  if ((t === 2 || t === 3) && c.shape) { // bars, hotspot top-left
    const w = c.width || 0, h = c.height || 0;
    const range = max > min ? max - min : 0;
    const frac = range ? Math.max(0, Math.min(1, (value - min) / range)) : (value > 0 ? 1 : 0);
    let bx = x, by = y, bw = w, bh = h;
    if (t === 3) { // horizontal
      bw = Math.round(w * frac);
      if (c.inverse) bx = x + w - bw;
    } else { // vertical: grows from the bottom unless inverted
      bh = Math.round(h * frac);
      if (!c.inverse) by = y + h - bh;
    }
    if (bw > 0 && bh > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(bx, by, bw, bh);
      ctx.clip();
      drawShape(ctx, game, { ...c.shape, ...state?.barColors, shapeType: 2, borderSize: 0 }, x, y, w, h);
      ctx.restore();
    }
    return;
  }
  if (t === 5) { // text
    drawTextBox(ctx, game, {
      x: x - (c.width || 0), y: y - (c.height || 0), w: c.width || 0, h: c.height || 0,
      text: counterText(value, c), color: c.shape?.color1 ?? { r: 0, g: 0, b: 0 },
      fontHandle: c.font, fontOverride: state?.font || null,
      flags: { RightAligned: true }, cacheKey: state || null,
    });
  }
}

function drawTextObject(ctx, game, item, x, y, state) {
  const text = item.properties?.text;
  const paragraphs = text?.paragraphs || [];
  const pi = state?.paragraphIndex ?? 0;
  const para = paragraphs[pi >= 0 ? pi : 0] || paragraphs[0];
  const value = state?.textOverride ?? (para ? (para.value ?? para.text) : null);
  if (value == null || value === '') return;
  drawTextBox(ctx, game, {
    x, y, w: text?.width || 0, h: text?.height || 0,
    text: value,
    color: state?.textColor || para?.color || { r: 0, g: 0, b: 0 },
    fontHandle: para?.font ?? 0,
    fontOverride: state?.font || null,
    flags: para?.flags,
    cacheKey: state || null,
    clip: true,
  });
}

// Static item at (x, y) (preview + backdrops). For counters/text the
// optional `state` carries runtime values.
export function drawItemAt(ctx, game, item, x, y, state = null) {
  const p = item.properties || {};
  switch (item.objectType) {
    case 0: // QuickBackdrop
      drawShape(ctx, game, p.shape, x, y, p.width || 0, p.height || 0);
      return;
    case 1: { // Backdrop (hotspot ignored: drawn from its top-left)
      const c = p.image != null ? imageCanvas(game, p.image) : null;
      if (c) ctx.drawImage(c, Math.round(x), Math.round(y));
      return;
    }
    case 3: // Text
      drawTextObject(ctx, game, item, x, y, state);
      return;
    case 8: // Formatted text
      drawRtf(ctx, game, item, x, y);
      return;
    case 5: case 6: case 7: { // Score, Lives, Counter
      const h = game.header || {};
      const value = state?.value ?? (item.objectType === 7 ? (p.counter?.initial ?? 0)
        : item.objectType === 5 ? (h.initialScore ?? 0) : (h.initialLives ?? 3));
      drawCounterObject(ctx, game, item, x, y, value,
        state?.min ?? p.counter?.minimum ?? 0, state?.max ?? p.counter?.maximum ?? 0, item.objectType, state);
      return;
    }
    default: { // Active and friends: first frame of the first animation
      const handle = firstImageOf(item);
      if (handle != null) drawImageAt(ctx, game, handle, x, y);
    }
  }
}

export function drawFrameStill(ctx, game, frame) {
  const live = game.images;
  if (game.imagesOf) game.images = game.imagesOf(frame);
  try { return drawStill(ctx, game, frame); } finally { game.images = live; }
}

function drawStill(ctx, game, frame) {
  const view = computeView(game, frame, ctx.canvas, 0, 0);
  beginFrame(ctx, game, frame, view);
  const backdrops = [];
  const actives = [];
  for (const inst of frame.instances || []) {
    const item = game.frameItems?.get?.(inst.objectInfo);
    if (!item) continue;
    if (item.properties?.newFlags && item.properties.newFlags.VisibleAtStart === false) continue;
    (item.objectType <= 1 ? backdrops : actives).push([inst, item]);
  }
  try {
    for (const [inst, item] of backdrops) {
      applyInk(ctx, item, null);
      drawItemAt(ctx, game, item, inst.x, inst.y);
      resetInk(ctx);
    }
    for (const [inst, item] of actives) drawItemAt(ctx, game, item, inst.x, inst.y);
  } finally {
    ctx.restore();
  }
  return view;
}

// --------------------------------------------------------- live frame

function playerOf(rt, item) {
  const n = item.properties?.counters?.player ?? 1;
  return rt.players?.[Math.max(0, Math.min(3, (n >= 1 ? n : 1) - 1))] || rt.players?.[0] || null;
}

function instanceVisible(rt, inst) {
  if (!inst.visible || inst.destroying === true) return false;
  if (inst.flashing && rt) { // FlashText/FlashDuring: toggle every interval
    const fps = rt.frameRate || 50;
    const period = Math.max(1, Math.round(inst.flashInterval > 0 ? inst.flashInterval * fps : fps / 8));
    const phase = Math.floor(((rt.tickCount || 0) - (inst.flashStartTick || 0)) / period) % 2;
    if (phase === (inst.flashStartVisible === false ? 0 : 1)) return false;
  }
  const layer = rt.frameState?.frame?.layers?.[inst.layer || 0];
  if (layer?.shown !== undefined) return layer.shown;
  if (layer && (layer.visible === false || (layer.visible == null && layer.flags?.visible === false))) return false;
  return true;
}

// inverts the picture under an object
function invertUnder(ctx, inst) {
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'difference';
  ctx.fillStyle = '#fff';
  const x = Math.floor(inst.x1) - 2, y = Math.floor(inst.y1) - 2;
  ctx.fillRect(x, y, Math.ceil(inst.x2) + 2 - x, Math.ceil(inst.y2) + 2 - y);
  ctx.restore();
}

// does an object's picture consist of full and empty colour values only?
const fullValues = new WeakMap(); // image -> boolean
function canvasInkExact(rt, inst) {
  const handle = inst.objectType === 2 ? inst.currentImageHandle : null;
  const img = handle != null ? rt.game.images?.get?.(handle) : null;
  if (!img?.rgba) return false;
  let full = fullValues.get(img);
  if (full === undefined) fullValues.set(img, full = onlyFullValues(img.rgba));
  return full;
}

// XOR/AND/OR (paletteink.js): the object is drawn alone on a second canvas
// and combined pixel by pixel, in 256-colour games by palette number.
// false: the canvas operation of INK_COMPOSITE will do
function drawBitInk(rt, inst, effect) {
  const ctx = rt.ctx;
  const palette = rt.game.paletteInk ? rt.frameState?.frame?.palette : null;
  if (!ctx.getImageData || typeof document === 'undefined') return false;
  if (!palette && canvasInkExact(rt, inst)) return false;
  const { width, height } = ctx.canvas;
  const m = ctx.getTransform();
  const x0 = Math.max(0, Math.floor(inst.x1 * m.a + m.e)), y0 = Math.max(0, Math.floor(inst.y1 * m.d + m.f));
  const w = Math.min(width, Math.ceil(inst.x2 * m.a + m.e)) - x0, h = Math.min(height, Math.ceil(inst.y2 * m.d + m.f)) - y0;
  if (!Number.isFinite(w + h)) return false; // an object without a size
  if (w <= 0 || h <= 0) return true; // outside the window
  const layer = rt.inkCanvas ??= document.createElement('canvas');
  if (layer.width !== width || layer.height !== height) { layer.width = width; layer.height = height; }
  const own = layer.getContext('2d', { willReadFrequently: true });
  own.setTransform(1, 0, 0, 1, 0, 0);
  own.clearRect(x0, y0, w, h);
  own.setTransform(m);
  own.imageSmoothingEnabled = false;
  rt.ctx = own;
  inst.plainInk = true;
  try { drawVisible(rt, inst); } finally { rt.ctx = ctx; inst.plainInk = false; }
  const under = ctx.getImageData(x0, y0, w, h);
  const over = own.getImageData(x0, y0, w, h).data;
  if (palette) paletteInk(effect, palette, under.data, over); else colourInk(effect, under.data, over);
  ctx.putImageData(under, x0, y0);
  return true;
}

export function drawInstance(rt, inst) {
  if (!instanceVisible(rt, inst)) return;
  if (inst.extDef?.ignoresInk) { drawVisible(rt, inst); return; }
  const effect = (inst.ink ? inst.ink.effect : inst.item?.inkEffect ?? 0) & 0xff;
  if (isPaletteInk(effect) && drawBitInk(rt, inst, effect)) return;
  if (effect !== 11) { drawVisible(rt, inst); return; }
  // SUB: background minus object, not below 0 (canvas has no such operation:
  // inverted background plus object, inverted again)
  invertUnder(rt.ctx, inst);
  try { drawVisible(rt, inst); } finally { invertUnder(rt.ctx, inst); }
}

function drawVisible(rt, inst) {
  const ctx = rt.ctx;
  const game = rt.game;
  const item = inst.item;
  if (inst.extDef?.draw) { // extension with a picture (ext-draw.js), in its place in the order
    if (!inst.extDef.ignoresInk) applyInk(ctx, item, inst);
    try { inst.extDef.draw(ctx, inst, rt); } finally { resetInk(ctx); }
    return;
  }
  switch (inst.objectType) {
    case 0: case 1:
      applyInk(ctx, item, inst);
      drawItemAt(ctx, game, item, inst.x, inst.y);
      resetInk(ctx);
      return;
    case 3:
      applyInk(ctx, item, inst);
      drawTextObject(ctx, game, item, inst.x, inst.y, inst);
      resetInk(ctx);
      return;
    case 8:
      applyInk(ctx, item, inst);
      drawRtf(ctx, game, item, inst.x, inst.y);
      resetInk(ctx);
      return;
    case 5: case 6: case 7: {
      let value, min, max;
      if (inst.objectType === 7) {
        value = inst.counterValue ?? 0; min = inst.counterMin ?? 0; max = inst.counterMax ?? 0;
      } else {
        const pl = playerOf(rt, item);
        value = inst.objectType === 5 ? (pl?.score ?? 0) : (pl?.lives ?? 0);
        min = 0; max = 0;
      }
      applyInk(ctx, item, inst);
      drawCounterObject(ctx, game, item, inst.x, inst.y, value, min, max, inst.objectType, inst);
      resetInk(ctx);
      return;
    }
    default: {
      const handle = inst.currentImageHandle;
      if (handle == null) return;
      applyInk(ctx, item, inst);
      drawImageAt(ctx, game, handle, inst.x, inst.y, inst);
      resetInk(ctx);
    }
  }
}

// Backdrop of a layer that wraps around: repeated every frame width/height
// wherever a copy reaches into the window.
function drawWrapped(rt, inst, view, wrapX, wrapY) {
  const { x, y, x1, y1, x2, y2 } = inst;
  const range = (on, lo, hi, from, size, len) => (on && len > 0
    ? [Math.floor((from - hi) / len) + 1, Math.ceil((from + size - lo) / len) - 1] : [0, 0]);
  const [i1, i2] = range(wrapX, x1, x2, view.scrollX, view.width, view.frameWidth);
  const [j1, j2] = range(wrapY, y1, y2, view.scrollY, view.height, view.frameHeight);
  for (let j = j1; j <= j2; j++) {
    for (let i = i1; i <= i2; i++) {
      inst.setPosition(x + i * view.frameWidth, y + j * view.frameHeight);
      drawInstance(rt, inst);
    }
  }
  inst.setPosition(x, y);
}

// Draw the whole live frame. Stores the view mapping on rt.view.
export function renderRuntime(rt) {
  const fs = rt.frameState;
  if (!fs) return null;
  const view = computeView(rt.game, fs.frame, rt.canvas, rt.scrollX || 0, rt.scrollY || 0);
  rt.view = view;
  rt.scrollX = view.scrollX;
  rt.scrollY = view.scrollY;
  fs.scrolledTo?.(view.scrollX, view.scrollY);
  const ctx = rt.ctx;
  beginFrame(ctx, rt.game, fs.frame, view, fs.backgroundColor);
  try {
    const layers = fs.frame.layers || [];
    if (layers.length > 1) {
      for (let li = 0; li < layers.length; li++) {
        const wrapX = !!layers[li].flags?.wrapHorizontally, wrapY = !!layers[li].flags?.wrapVertically;
        for (const inst of fs.background) {
          if ((inst.layer || 0) !== li) continue;
          if (wrapX || wrapY) drawWrapped(rt, inst, view, wrapX, wrapY); else drawInstance(rt, inst);
        }
        for (const inst of fs.instances) if (!inst.inBackground && (inst.layer || 0) === li) drawInstance(rt, inst);
      }
    } else {
      for (const inst of fs.background) drawInstance(rt, inst);
      for (const inst of fs.instances) if (!inst.inBackground) drawInstance(rt, inst);
    }
  } finally {
    ctx.restore();
    resetInk(ctx);
  }
  return view;
}
