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

const imageCache = new WeakMap(); // game -> Map<handle, HTMLCanvasElement>

export function imageCanvas(game, handle) {
  let cache = imageCache.get(game);
  if (!cache) { cache = new Map(); imageCache.set(game, cache); }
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

function beginFrame(ctx, game, frame, view) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = false;
  const fw = Math.min(view.frameWidth, view.width), fh = Math.min(view.frameHeight, view.height);
  if (view.offX > 0 || view.offY > 0 || fw < view.width || fh < view.height) {
    ctx.fillStyle = rgb(game?.header?.borderColor, '#000');
    ctx.fillRect(0, 0, view.width, view.height);
  }
  const bg = frame.background || { r: 255, g: 255, b: 255 };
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
  [/^(fixedsys|terminal|system|modern)$/i, '"Fixedsys Excelsior", "Courier New", "Liberation Mono", monospace'],
  [/^(ms sans serif|microsoft sans serif|ms shell dlg|ms shell dlg 2|small fonts|tahoma|verdana|segoe ui|@?ms p?gothic|mediascape.*)$/i,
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

// LOGFONT -> { css, size, lineHeight, underline }. A negative height is the
// character (em) height in pixels, a positive one the cell height including
// internal leading (~ 1.2 em for usual faces). Overrides from actions
// (inst.font = {face,size,bold,italic,underline}) win.
export function fontSpec(game, handle, override = null) {
  const lf = logFont(game, handle);
  let size = lf.height < 0 ? -lf.height : lf.height > 0 ? Math.round(lf.height / 1.2) : 13;
  let bold = (lf.weight || 400) >= 600;
  let italic = !!lf.italic;
  let underline = !!lf.underline;
  let face = lf.faceName;
  if (override) {
    if (override.face) face = override.face;
    if (override.size > 0) size = override.size;
    if (override.bold != null) bold = !!override.bold;
    if (override.italic != null) italic = !!override.italic;
    if (override.underline != null) underline = !!override.underline;
  }
  size = Math.max(1, size);
  const css = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px ${fontStack(face)}`;
  return { css, size, lineHeight: Math.ceil(size * 1.15), underline };
}

// Line box of a text line like a Windows text cell: DrawText puts the cell
// top at the line top, the baseline tmAscent below it, and steps lines by
// tmHeight = tmAscent + tmDescent. With a metric-compatible stand-in
// (Liberation for Arial/Times/Courier) the drawn face's own ascent/descent
// are those values; with any other substitute the cell keeps the nominal
// height (`spec.lineHeight`) and the baseline divides it in the drawn face's
// ascent/descent ratio. Measured at the alphabetic baseline on purpose: what
// textBaseline 'top' means differs between browsers (Firefox takes an "em
// ascent" from the font tables, for Arial Black ~1.4 em, which pushed titles
// half out of their clipped box). Leaves ctx.textBaseline alphabetic.
export function textCell(ctx, spec, metricSafe = false) {
  ctx.textBaseline = 'alphabetic';
  const m = ctx.measureText('Hg');
  const a = m.fontBoundingBoxAscent, d = m.fontBoundingBoxDescent;
  if (!(a > 0) || !(d >= 0)) return { lineHeight: spec.lineHeight, base: Math.round(spec.lineHeight * 0.8), descent: Math.ceil(spec.size * 0.25) };
  const descent = Math.ceil(d);
  if (metricSafe) return { lineHeight: Math.max(1, Math.round(a) + Math.round(d)), base: Math.round(a), descent };
  return { lineHeight: spec.lineHeight, base: Math.round(spec.lineHeight * a / (a + d)), descent };
}

// Word-wrap like DrawText(DT_WORDBREAK): explicit line breaks, then breaks
// at spaces; a single word wider than the box stays on its own line.
function wrapLines(ctx, text, maxWidth) {
  const out = [];
  for (const raw of String(text).split(/\r\n|\r|\n/)) {
    if (!(maxWidth > 0) || ctx.measureText(raw).width <= maxWidth) { out.push(raw); continue; }
    let line = '';
    for (const word of raw.split(/(?<= )/)) {
      const test = line + word;
      if (!line || ctx.measureText(test.trimEnd()).width <= maxWidth) line = test;
      else { out.push(line.trimEnd()); line = word; }
    }
    out.push(line.trimEnd());
  }
  return out;
}

const layoutCache = new WeakMap(); // state object -> {key, lines, squeeze}

// Faces whose usual stand-ins are metric compatible (Liberation/Croscore);
// any other face is drawn with a substitute of different width.
const METRIC_SAFE = /^(arial|helvetica|times new roman|times|courier new|courier|arial narrow)$/i;
export function isSubstituteFont(face) {
  return !METRIC_SAFE.test(String(face || 'Arial').trim());
}

// Layout for a box: wrap at the box width; with a substitute font that
// would need more lines than the box holds (or a word wider than the box),
// wrap at a wider virtual width instead and squeeze horizontally, which
// keeps the original line breaks close to what the real font produced.
function layoutText(ctx, text, w, h, lineHeight, substitute) {
  let lines = wrapLines(ctx, text, w > 0 ? w : 0);
  if (!substitute || !(w > 0)) return { lines, squeeze: 1 };
  const maxLines = Math.max(1, Math.floor((h > 0 ? h : Infinity) / lineHeight));
  const widest = (ls) => Math.max(0, ...ls.map((l) => ctx.measureText(l).width));
  const fits = (ls, width) => ls.length <= maxLines && widest(ls) <= width + 0.5;
  if (fits(lines, w)) return { lines, squeeze: 1 };
  let lo = 1, hi = 3, best = null;
  const wideLines = wrapLines(ctx, text, w * hi);
  if (!fits(wideLines, w * hi)) {
    // even 3x does not fit: squeeze the widest line to the box, clip the rest
    const ls = wideLines.length <= maxLines ? wideLines : lines;
    return { lines: ls, squeeze: Math.max(1 / hi, Math.min(1, w / Math.max(1, widest(ls)))) };
  }
  best = wideLines;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const ls = wrapLines(ctx, text, w * mid);
    if (fits(ls, w * mid)) { hi = mid; best = ls; } else lo = mid;
  }
  lines = best;
  return { lines, squeeze: Math.min(1, w / Math.max(1, widest(lines))) };
}

// Draw text into the box (x, y, w, h) with paragraph alignment flags.
// `clip`: text objects are drawn like DrawText into their rectangle,
// i.e. cut off at the box edges.
export function drawTextBox(ctx, game, { x, y, w, h, text, color, fontHandle, fontOverride, flags, cacheKey, clip = false }) {
  const spec = fontSpec(game, fontHandle, fontOverride);
  ctx.font = spec.css;
  ctx.fillStyle = rgb(color, '#000');
  const otherFace = isSubstituteFont(fontOverride?.face || logFont(game, fontHandle).faceName);
  const cell = textCell(ctx, spec, !otherFace);
  const substitute = clip && otherFace;
  const key = `${spec.css}|${cell.lineHeight}|${w}|${h}|${substitute}|${text}`;
  let layout;
  const cached = cacheKey ? layoutCache.get(cacheKey) : null;
  if (cached && cached.key === key) layout = cached;
  else {
    layout = { key, ...layoutText(ctx, text, w, h, cell.lineHeight, substitute) };
    if (cacheKey) layoutCache.set(cacheKey, layout);
  }
  const { lines, squeeze } = layout;
  const f = flags || {};
  // A box sized for the real face holds tmHeight per line; a taller
  // stand-in cell is shrunk to that (not below the em height), so the
  // glyphs stay inside the box instead of losing their descenders.
  let { lineHeight, base } = cell;
  if (otherFace && h > 0 && lines.length * lineHeight > h && lines.length * spec.size <= h) {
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
  const clipped = clip && w > 0 && h > 0;
  if (clipped || squeeze !== 1) {
    ctx.save();
    if (clipped) {
      // Cut at the box, but whole lines: a line with its middle inside the
      // box (at least the first one) stays complete with its descenders.
      // The box was sized for the author's face; a stand-in's different
      // cell must not chop glyphs in half, while further lines (more text
      // than the box holds) stay hidden as before.
      const mid = (i) => ty + i * lineHeight + lineHeight / 2;
      let first = 0;
      while (first < lines.length - 1 && mid(first) < y) first++;
      let last = first;
      while (last + 1 < lines.length && mid(last + 1) <= y + h) last++;
      // (nothing of this text lies above its first line: room for accents)
      const top = first === 0 ? Math.min(y, ty) - Math.ceil(lineHeight / 2) : ty + first * lineHeight;
      const bottom = Math.max(y + h, ty + (last + 1) * lineHeight + Math.max(0, cell.descent - (lineHeight - base)));
      ctx.beginPath();
      ctx.rect(x, top, w, bottom - top);
      ctx.clip();
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let tx = x;
    let align = 'left';
    if (w > 0 && f.HorizontalCenter) { tx = x + w / 2; align = 'center'; }
    else if (w > 0 && f.RightAligned) { tx = x + w; align = 'right'; }
    ctx.textAlign = align;
    const ly = Math.round(ty + i * lineHeight + base);
    // horizontal squeeze around the alignment anchor (relative to the
    // current transform: playfield scroll/scale stay intact)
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
  if (clipped || squeeze !== 1) ctx.restore();
  ctx.textAlign = 'left';
}

// ------------------------------------------------------------ primitives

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
    g.addColorStop(0, rgb(shape.color1));
    g.addColorStop(1, rgb(shape.color2 || shape.color1));
    style = g;
  } else if (fill === 3 && shape.image >= 0) {
    const c = imageCanvas(game, shape.image);
    if (c) {
      style = ctx.createPattern(c, 'repeat');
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
  4: 'multiply',   // AND
  5: 'screen',     // OR
  9: 'lighter',    // ADD
  11: 'difference', // SUB (approximation)
};

function applyInk(ctx, item, inst) {
  const effect = (item?.inkEffect ?? 0) & 0xff;
  let alpha = 1;
  if (effect === 1) alpha = 1 - Math.min(128, item.inkEffectValue || 0) / 128;
  if (inst && inst.transparency > 0) alpha *= 1 - Math.min(128, inst.transparency) / 128;
  if (inst && inst.alpha != null && inst.alpha < 255) alpha *= Math.max(0, inst.alpha) / 255;
  ctx.globalAlpha = alpha;
  const op = INK_COMPOSITE[effect];
  if (op) ctx.globalCompositeOperation = op;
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
      drawShape(ctx, game, { ...c.shape, shapeType: 2, borderSize: 0 }, x, y, w, h);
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
    for (const [inst, item] of backdrops) drawItemAt(ctx, game, item, inst.x, inst.y);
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
  if (layer && (layer.visible === false || (layer.visible == null && layer.flags?.visible === false))) return false;
  return true;
}

export function drawInstance(rt, inst) {
  if (!instanceVisible(rt, inst)) return;
  const ctx = rt.ctx;
  const game = rt.game;
  const item = inst.item;
  switch (inst.objectType) {
    case 0: case 1:
      drawItemAt(ctx, game, item, inst.x, inst.y);
      return;
    case 3:
      applyInk(ctx, item, inst);
      drawTextObject(ctx, game, item, inst.x, inst.y, inst);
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

// Draw the whole live frame. Stores the view mapping on rt.view.
export function renderRuntime(rt) {
  const fs = rt.frameState;
  if (!fs) return null;
  const view = computeView(rt.game, fs.frame, rt.canvas, rt.scrollX || 0, rt.scrollY || 0);
  rt.view = view;
  rt.scrollX = view.scrollX;
  rt.scrollY = view.scrollY;
  const ctx = rt.ctx;
  beginFrame(ctx, rt.game, fs.frame, view);
  try {
    const layers = fs.frame.layers || [];
    if (layers.length > 1) {
      for (let li = 0; li < layers.length; li++) {
        for (const inst of fs.backdrops) if ((inst.layer || 0) === li) drawInstance(rt, inst);
        for (const inst of fs.instances) if ((inst.layer || 0) === li) drawInstance(rt, inst);
      }
    } else {
      for (const inst of fs.backdrops) drawInstance(rt, inst);
      for (const inst of fs.instances) drawInstance(rt, inst);
    }
  } finally {
    ctx.restore();
    resetInk(ctx);
  }
  return view;
}
