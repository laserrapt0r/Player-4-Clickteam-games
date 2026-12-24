// HTML controls of extension objects (KcButton/GFBUTTON, KCLIST, KCCOMBO,
// KCEDIT) and the kcpop message box, laid over the game canvas.
//
// One overlay <div> per runtime sits exactly on the canvas inside its
// parent (#stage-wrap, also the fullscreen element). It is sized in canvas
// pixels and CSS-scaled to the canvas' displayed size, so controls are
// positioned in playfield coordinates (minus scroll, plus centring offset,
// like render.js) and scale with every display mode. The overlay itself
// ignores the mouse; interactive controls take pointer events, buttons
// stay click-through (their clicks are evaluated on the canvas by the
// interpreter like before). Keys typed into a control never reach the
// game (input.js skips editable targets; lists/combos/dialog stop them).
//
// Browser only: RuntimeCore (Node tests) has no WidgetHost; extensions keep
// their state without DOM.

import { t, onLangChange } from '../i18n.js';
import { bitmapCssFont, bitmapFont, coreFontCell, systemText } from './render.js';

// 3D edges with explicit colours (Windows: shadow #808080, highlight #fff):
// the shades of the CSS keywords inset/outset are up to the browser (Chrome
// and Firefox draw them differently).
const CSS = `
.knp-widgets { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none;
  overflow: hidden; overflow: clip; font: 11px "MS Sans Serif", "Microsoft Sans Serif", Tahoma, Arial, sans-serif; z-index: 2; }
.knp-widgets > * { position: absolute; box-sizing: border-box; }
.knp-w { color: #000; background: #fff; }
.knp-btn { background: #c0c0c0; border: 1px solid; border-color: #fff #000 #000 #fff;
  box-shadow: inset -1px -1px #808080; display: flex; align-items: center; justify-content: center;
  text-align: center; overflow: hidden; white-space: pre; padding: 0 2px; }
.knp-btn.pressed { border-color: #000 #fff #fff #000; box-shadow: inset 1px 1px #808080; padding: 1px 1px 0 3px; }
.knp-btn.disabled { color: #808080; text-shadow: 1px 1px #fff; }
.knp-btn.bitmap { background: transparent no-repeat 0 0; border: 0; box-shadow: none; }
.knp-btn.check, .knp-btn.radio { background: transparent; border: 0; box-shadow: none; justify-content: flex-start; }
.knp-btn .box { width: 11px; height: 11px; flex: none; margin-right: 4px; background: #fff;
  border: 1px solid; border-color: #808080 #fff #fff #808080; font-size: 9px; line-height: 9px; text-align: center; }
.knp-btn.radio .box { border-radius: 50%; }
.knp-list, .knp-edit, .knp-combo-list { pointer-events: auto; border: 2px solid; border-color: #808080 #fff #fff #808080; background: #fff; }
.knp-list { overflow-y: auto; overflow-x: hidden; outline: none; user-select: none; }
.knp-list.noborder, .knp-edit.noborder { border: 0; }
.knp-edit.flat { border: 1px solid #000; }
.knp-sb { scrollbar-width: none; }
.knp-sb::-webkit-scrollbar { display: none; }
.knp-sbox { position: absolute; box-sizing: border-box; pointer-events: none; border: 0 solid transparent; overflow: hidden; }
.knp-sbar { position: absolute; display: flex; pointer-events: auto; user-select: none; touch-action: none; }
.knp-sbar.v { top: 0; right: 0; bottom: 0; width: 16px; flex-direction: column; }
.knp-sbar.h { left: 0; right: 0; bottom: 0; height: 16px; }
.knp-sbox.both .knp-sbar.v { bottom: 16px; }
.knp-sbox.both .knp-sbar.h { right: 16px; }
.knp-sbar .tr { flex: 1 1 0; min-width: 0; min-height: 0; position: relative; overflow: hidden;
  background: repeating-conic-gradient(#fff 0 25%, #c0c0c0 0 50%) 0 0 / 2px 2px; }
.knp-sbar .th, .knp-sbar .ar { box-sizing: border-box; background-color: #c0c0c0; border: 1px solid;
  border-color: #fff #000 #000 #fff; box-shadow: inset -1px -1px #808080; }
.knp-sbar .th { position: absolute; left: 0; top: 0; width: 16px; height: 16px; display: none; }
.knp-sbar .ar { flex: none; width: 16px; height: 16px; background-repeat: no-repeat; background-position: center; }
.knp-sbar .ar.up { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M3 9h8L7 5z'/%3E%3C/svg%3E"); }
.knp-sbar .ar.down { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M3 5h8L7 9z'/%3E%3C/svg%3E"); }
.knp-sbar .ar.left { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M9 3v8L5 7z'/%3E%3C/svg%3E"); }
.knp-sbar .ar.right { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M5 3v8L9 7z'/%3E%3C/svg%3E"); }
.knp-sbox .co { position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; background: #c0c0c0; }
.knp-item { white-space: pre; overflow: hidden; text-overflow: clip; padding: 0 2px; cursor: default; }
.knp-item.sel { background: #000080; color: #fff; }
.knp-edit { padding: 1px 2px; resize: none; outline: none; margin: 0; font: inherit; }
.knp-combo { pointer-events: auto; display: flex; border: 2px solid; border-color: #808080 #fff #fff #808080; background: #fff; outline: none; user-select: none; }
.knp-combo .txt { flex: 1; white-space: pre; overflow: hidden; padding: 1px 2px; }
.knp-combo .arrow { width: 16px; flex: none; background: #c0c0c0; border: 1px solid; border-color: #fff #000 #000 #fff;
  display: flex; align-items: center; justify-content: center; font-size: 8px; }
.knp-combo-list { overflow-y: auto; z-index: 3; user-select: none; }
.knp-msgbox { color: #000; pointer-events: auto; left: 50%; top: 50%; transform: translate(-50%, -50%); min-width: 180px;
  max-width: 92%; background: #c0c0c0; border: 2px solid; border-color: #fff #808080 #808080 #fff; box-shadow: 1px 1px 0 #000; z-index: 10; }
.knp-msgbox .title { background: #000080; color: #fff; font-weight: bold; padding: 2px 4px; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; line-height: 12px; }
.knp-msgbox .body { display: flex; gap: 12px; align-items: flex-start; padding: 12px 12px 8px; }
.knp-msgbox .icon { width: 32px; height: 32px; flex: none; border-radius: 50%; color: #fff; font: bold 22px/32px serif;
  text-align: center; }
.knp-msgbox .icon.i1 { background: #c00000; }
.knp-msgbox .icon.i2 { background: #0000c0; font-style: italic; }
.knp-msgbox .icon.i3 { background: #e0c000; color: #000; border-radius: 0; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
.knp-msgbox .icon.i4 { background: #0000c0; }
.knp-msgbox .text { white-space: pre-wrap; line-height: 15px; padding-top: 4px; }
.knp-msgbox .buttons { display: flex; justify-content: center; gap: 6px; padding: 4px 12px 10px; }
.knp-msgbox button { min-width: 72px; height: 23px; font: inherit; color: #000; background: #c0c0c0; border-radius: 0;
  border: 1px solid; border-color: #fff #000 #000 #fff; box-shadow: inset -1px -1px #808080; padding: 0 8px; cursor: default; }
.knp-msgbox button:focus { outline: 1px dotted #000; outline-offset: -4px; }
.knp-msgbox button:active { border-color: #000 #fff #fff #000; box-shadow: inset 1px 1px #808080; }
.knp-menubar { position: absolute; z-index: 4; display: flex; box-sizing: border-box; height: 20px;
  background: #c0c0c0; color: #000; border-bottom: 1px solid #808080; user-select: none;
  font: 12px "MS Sans Serif", "Microsoft Sans Serif", Tahoma, Arial, sans-serif; }
.knp-menubar .top { padding: 2px 7px; line-height: 15px; cursor: default; white-space: pre; }
.knp-menubar .top.open, .knp-menubar .top:hover { background: #000080; color: #fff; }
.knp-menu { position: absolute; z-index: 11; min-width: 120px; background: #c0c0c0; color: #000; border: 2px solid; border-color: #fff #808080 #808080 #fff;
  box-shadow: 1px 1px 0 #000; padding: 2px 0; font: 12px "MS Sans Serif", "Microsoft Sans Serif", Tahoma, Arial, sans-serif; }
.knp-menu .knp-mi { display: flex; gap: 18px; padding: 2px 16px 2px 20px; white-space: pre; cursor: default; position: relative; }
.knp-menu .knp-mi .acc { margin-left: auto; }
.knp-menu .knp-mi.sub::after { content: "▸"; position: absolute; right: 5px; }
.knp-menu .knp-mi.checked::before { content: "✓"; position: absolute; left: 6px; }
.knp-menu .knp-mi:hover:not(.disabled), .knp-menu .knp-mi.open { background: #000080; color: #fff; }
.knp-menu .knp-mi.disabled { color: #808080; text-shadow: 1px 1px #fff; }
.knp-menu .sep { border-top: 1px solid #808080; border-bottom: 1px solid #fff; margin: 3px 2px; }
`;

export const MENUBAR_HEIGHT = 20;

// "&Datei\tStrg+D" -> { label (ohne &), html mit Unterstrich, accel }
function menuLabel(text) {
  const [main, accel = ''] = String(text).split('\t');
  const label = main.replace(/&(.)/g, '$1');
  const span = document.createElement('span');
  const m = /&([^&])/.exec(main);
  if (m) {
    span.append(main.slice(0, m.index).replace(/&&/g, '&'));
    const u = document.createElement('u');
    u.textContent = m[1];
    span.append(u, main.slice(m.index + 2).replace(/&&/g, '&'));
  } else span.textContent = label;
  return { label, span, accel };
}

let styleAdded = false;
function addStyle() {
  if (styleAdded || typeof document === 'undefined') return;
  styleAdded = true;
  const st = document.createElement('style');
  st.textContent = CSS;
  document.head.appendChild(st);
}

export const cssColor = (c, fallback) => (c ? `rgb(${c.r | 0},${c.g | 0},${c.b | 0})` : fallback);

// CSS font of a LOGFONT read by the extensions (height < 0: character
// height in pixels, > 0: cell height). With the line height: "normal" is
// what the browser makes of the face's ascent and descent, and they round
// differently (8 px Arial in an edit box: 9 px per line in Chrome, 10 in
// Firefox). Windows takes the cell of the face; for a face nothing is known
// about the nominal cell as in render.js.
// The face name ends at its first NUL (the buttons keep the whole 32-byte
// field with whatever follows the name in the file). The Windows bitmap
// faces come in the size GDI picks (render.js bitmapFont), measured on the
// original under Wine: "SYSTEM" with height 8 on the buttons and in the
// file box of ucp is the bold System font, cell 16 px, centred on the
// button (its "Exit" 25 px wide, lines of the list 16 px apart); Fixedsys
// -8 in the edit box of QuickHtml has 15 px lines and 8 px columns (a tab
// = 64 px).
export function cssFont(f) {
  if (!f) return '';
  const size = Math.abs(f.height || 0) || 13;
  const face = String(f.faceName || '').replace(/\0[\s\S]*$/, '').replace(/["\\]/g, '').trim();
  const bold = f.weight >= 600;
  const bm = bitmapFont(face || 'System', f.height || -13, bold);
  if (bm) return bitmapCssFont(bm, !!f.italic);
  const cell = coreFontCell(face, size, bold, !!f.italic);
  const line = cell ? cell.ascent + cell.descent : Math.ceil(size * 1.15);
  return `${f.italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${size}px/${line}px `
    + `"${face}", "MS Sans Serif", Tahoma, Arial, sans-serif`;
}

// Font of a control: cssFont plus, for the fixed-pitch bitmap faces (Fixedsys,
// Courier), the letter spacing that makes a column as wide as in the
// original. cssFont picks the size of the stand-in for that width, but the
// browsers lay it out differently: Chrome with the advance of the fractional
// size (13.33 px Courier New: 7.998 px for the 8 px column of Fixedsys),
// Firefox with that of the whole pixel size (7.8 px - 80 columns end 16 px
// early). What is missing is measured in this browser.
const spacingCache = new Map();
export function setFont(el, f) {
  const css = cssFont(f);
  el.style.font = css;
  let spacing = spacingCache.get(css);
  if (spacing === undefined) {
    spacing = '';
    const face = String(f?.faceName || '').replace(/\0[\s\S]*$/, '').replace(/["\\]/g, '').trim();
    const bm = f ? bitmapFont(face || 'System', f.height || -13, f.weight >= 600) : null;
    if (bm && bm.widths.every((w) => w === bm.widths[0])) {
      try {
        const g = document.createElement('canvas').getContext('2d');
        g.font = css;
        const d = bm.widths[0] - g.measureText('0'.repeat(64)).width / 64;
        if (Math.abs(d) >= 0.01 && Math.abs(d) < bm.widths[0] / 2) spacing = `${d.toFixed(3)}px`;
      } catch { /* no canvas: the browser's own advance */ }
    }
    spacingCache.set(css, spacing);
  }
  el.style.letterSpacing = spacing;
}

// Scroll bars of lists and edit boxes in the Windows 9x look: 16 px wide,
// arrow buttons, a raster of white and grey on the track, the thumb as long
// as the visible share of the content (measured on the original: Net-Edit
// PRO, see ext-controls.js). Own elements instead of the browser's bars:
// ::-webkit-scrollbar can style them in Chrome only, Firefox shows the bars
// of the system (under Linux lying on the content, without the 16 px).
//
// The scrolling element keeps its own scrolling (wheel, keys, caret,
// scrollIntoView); its native bars are hidden. Room for a bar is a wider
// transparent border on that side, so the content box is what it was with a
// native bar (clientWidth without the 16 px) and nothing ever lies under
// the bar. A box right after the element in the DOM, on the same rectangle
// and transparent to the mouse, draws the element's border (a wide border
// would mitre the corners wrongly) and carries the bars.
// v/h: 'scroll' = the bar is always there (without a thumb while everything
// fits), 'auto' = only while there is something to scroll.
const SB = 16;        // width of a bar
const SB_THUMB = 8;   // shortest thumb (Windows: half a bar width)

export class ScrollBars {
  constructor(el, { v = null, h = null } = {}) {
    this.el = el;
    this.ready = false;
    this.placed = '';
    el.classList.add('knp-sb');
    el._sb = this;
    const box = this.box = document.createElement('div');
    box.className = 'knp-sbox';
    box.style.display = 'none';
    this.v = v ? this.makeBar(true, v) : null;
    this.h = h ? this.makeBar(false, h) : null;
    if (this.v && this.h) {
      this.corner = document.createElement('div');
      this.corner.className = 'co';
      box.append(this.corner);
    }
    this.onChange = () => this.update();
    el.addEventListener('scroll', this.onChange);
    el.addEventListener('input', this.onChange);
  }

  makeBar(vert, mode) {
    const mk = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };
    const bar = mk(`knp-sbar ${vert ? 'v' : 'h'}`);
    const dec = mk(`ar ${vert ? 'up' : 'left'}`), inc = mk(`ar ${vert ? 'down' : 'right'}`);
    const track = mk('tr'), thumb = mk('th');
    track.append(thumb);
    bar.append(dec, track, inc);
    this.box.append(bar);
    const o = { vert, mode, on: mode === 'scroll', bar, track, thumb, pos: 0, len: 0, key: '', drag: null, timer: 0, at: 0 };
    // pointer along the track in the element's own pixels (the overlay is
    // CSS-scaled with the canvas)
    const along = (e) => {
      const r = track.getBoundingClientRect();
      const size = vert ? track.offsetHeight : track.offsetWidth;
      const k = (vert ? r.height : r.width) / size || 1;
      return ((vert ? e.clientY - r.top : e.clientX - r.left)) / k;
    };
    const stop = () => { o.drag = null; clearTimeout(o.timer); o.timer = 0; };
    // an arrow or the track held down: again after 400 ms, then every 50 ms
    const repeat = (fn) => {
      const run = (wait) => { if (fn() === false) return; o.timer = setTimeout(() => run(50), wait); };
      clearTimeout(o.timer);
      run(400);
    };
    bar.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      try { bar.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
      stop();
      o.at = along(e);
      const part = e.target;
      if (part === thumb) o.drag = { grab: o.at - o.pos };
      else if (part === dec || part === inc) repeat(() => this.scrollBy(o, (part === dec ? -1 : 1) * this.lineStep(vert)));
      else if (part === track) {
        // one page towards the pointer, held: until the thumb is under it
        repeat(() => {
          const dir = o.at < o.pos ? -1 : o.at >= o.pos + o.len ? 1 : 0;
          if (!dir || !o.len) return false;
          this.scrollBy(o, dir * this.pageStep(vert));
          return true;
        });
      }
    });
    bar.addEventListener('pointermove', (e) => {
      o.at = along(e);
      if (!o.drag) return;
      const room = (vert ? track.offsetHeight : track.offsetWidth) - o.len;
      const m = this.metrics(vert);
      const pos = Math.max(0, Math.min(room, o.at - o.drag.grab));
      this.scrollTo(vert, room > 0 ? (pos / room) * (m.total - m.visible) : 0);
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) bar.addEventListener(ev, stop);
    // no focus change, no text selection, nothing for the game
    bar.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    bar.addEventListener('dblclick', (e) => e.stopPropagation());
    bar.addEventListener('contextmenu', (e) => e.preventDefault());
    bar.addEventListener('wheel', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const d = e.deltaY || e.deltaX;
      this.scrollBy(o, e.deltaMode === 1 ? d * this.lineStep(vert) : e.deltaMode === 2 ? d * this.pageStep(vert) : d);
    }, { passive: false });
    o.stop = stop;
    return o;
  }

  metrics(vert) {
    const el = this.el;
    return vert ? { pos: el.scrollTop, visible: el.clientHeight, total: el.scrollHeight }
      : { pos: el.scrollLeft, visible: el.clientWidth, total: el.scrollWidth };
  }

  scrollTo(vert, pos) {
    if (vert) this.el.scrollTop = pos; else this.el.scrollLeft = pos;
    this.update();
  }

  scrollBy(o, d) {
    const m = this.metrics(o.vert);
    this.scrollTo(o.vert, Math.max(0, Math.min(m.total - m.visible, m.pos + d)));
  }

  // one line: the line height (a list: its rows); sideways the width of a digit
  lineStep(vert) {
    const el = this.el;
    const cs = getComputedStyle(el);
    if (vert) {
      const row = el.tagName === 'TEXTAREA' ? 0 : el.firstElementChild?.offsetHeight;
      return row || parseFloat(cs.lineHeight) || Math.ceil((parseFloat(cs.fontSize) || 13) * 1.15);
    }
    if (!this.charWidth) {
      let w = 0;
      try {
        const g = document.createElement('canvas').getContext('2d');
        g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        w = g.measureText('0').width;
      } catch { /* no canvas */ }
      this.charWidth = Math.max(1, Math.round(w) || Math.round((parseFloat(cs.fontSize) || 13) / 2));
    }
    return this.charWidth;
  }

  // one page: what is visible less one line
  pageStep(vert) {
    const line = this.lineStep(vert);
    return Math.max(line, this.metrics(vert).visible - line);
  }

  // The element's border goes to the box (its colours, its width); the
  // element keeps the widths, transparent, and gets SB more where a bar is.
  setup() {
    const el = this.el;
    const cs = getComputedStyle(el);
    const side = (n) => (cs[`border${n}Style`] === 'none' ? 0 : parseFloat(cs[`border${n}Width`]) || 0);
    this.edge = { top: side('Top'), right: side('Right'), bottom: side('Bottom'), left: side('Left') };
    const bs = this.box.style;
    bs.borderWidth = `${this.edge.top}px ${this.edge.right}px ${this.edge.bottom}px ${this.edge.left}px`;
    bs.borderColor = `${cs.borderTopColor} ${cs.borderRightColor} ${cs.borderBottomColor} ${cs.borderLeftColor}`;
    if (cs.zIndex !== 'auto') bs.zIndex = cs.zIndex;
    el.style.borderStyle = 'solid';
    el.style.borderColor = 'transparent';
    el.style.borderWidth = bs.borderWidth;
    this.ready = true;
    this.room();
  }

  // room for the bars that are there
  room() {
    const el = this.el;
    const v = !!this.v?.on, h = !!this.h?.on;
    el.style.borderRightWidth = `${this.edge.right + (v ? SB : 0)}px`;
    el.style.borderBottomWidth = `${this.edge.bottom + (h ? SB : 0)}px`;
    if (this.v) this.v.bar.style.display = v ? '' : 'none';
    if (this.h) this.h.bar.style.display = h ? '' : 'none';
    if (this.corner) this.corner.style.display = v && h ? '' : 'none';
    this.box.classList.toggle('both', v && h);
  }

  // every layout pass: the box on the element, the thumbs at the scroll position
  sync() {
    const el = this.el;
    if (!el.isConnected) return;
    if (this.box.previousSibling !== el) el.after(this.box);
    if (!this.ready) this.setup();
    const key = `${el.offsetLeft},${el.offsetTop},${el.offsetWidth},${el.offsetHeight}`;
    if (key !== this.placed) {
      this.placed = key;
      const bs = this.box.style;
      const shown = el.offsetWidth > 0 && el.offsetHeight > 0;
      bs.display = shown ? '' : 'none';
      if (shown) {
        bs.left = `${el.offsetLeft}px`;
        bs.top = `${el.offsetTop}px`;
        bs.width = `${el.offsetWidth}px`;
        bs.height = `${el.offsetHeight}px`;
      } else { this.v?.stop(); this.h?.stop(); }
    }
    this.update();
  }

  // Thumb as Chrome lays out a scroll bar: length = visible share of the
  // track (rounded), position = scrolled share of the rest (cut off, but
  // off the start as soon as anything is scrolled); no thumb while
  // everything fits or the track is too short for it.
  update() {
    if (!this.ready || !this.el.isConnected) return;
    let changed = false;
    for (const o of [this.v, this.h]) {
      if (!o || o.mode !== 'auto') continue;
      const m = this.metrics(o.vert);
      const on = m.total > m.visible;
      if (on !== o.on) { o.on = on; changed = true; }
    }
    if (changed) this.room();
    for (const o of [this.v, this.h]) {
      if (!o || !o.on) continue;
      const m = this.metrics(o.vert);
      const track = o.vert ? o.track.offsetHeight : o.track.offsetWidth;
      let len = 0, pos = 0;
      if (m.total > m.visible && m.visible > 0) {
        len = Math.max(SB_THUMB, Math.round((m.visible / m.total) * track));
        if (len > track) len = 0;
      }
      if (len) {
        // (the end of the content can lie a fraction of a pixel before
        // total - visible: Firefox rounds scrollWidth up)
        const max = m.total - m.visible;
        const p = m.pos > max - 1 ? track - len : (Math.max(0, m.pos) * (track - len)) / max;
        pos = p > 0 && p < 1 ? 1 : Math.min(track - len, Math.trunc(p));
      }
      o.len = len;
      o.pos = pos;
      const key = `${len},${pos}`;
      if (key === o.key) continue;
      o.key = key;
      const ts = o.thumb.style;
      ts.display = len ? 'block' : 'none';
      if (o.vert) { ts.top = `${pos}px`; ts.height = `${len}px`; } else { ts.left = `${pos}px`; ts.width = `${len}px`; }
    }
  }

  destroy() {
    this.v?.stop();
    this.h?.stop();
    this.el.removeEventListener('scroll', this.onChange);
    this.el.removeEventListener('input', this.onChange);
    this.box.remove();
    this.el._sb = null;
  }
}

// bars of a control and of the list that belongs to it (combo boxes)
const eachBars = (el, fn) => { if (el._sb) fn(el._sb); if (el._list?._sb) fn(el._list._sb); };

export class WidgetHost {
  constructor(rt, canvas) {
    addStyle();
    this.rt = rt;
    this.canvas = canvas;
    this.root = document.createElement('div');
    this.root.className = 'knp-widgets';
    (canvas.parentElement || document.body).appendChild(this.root);
    this.items = new Map(); // instance -> element
    this.dialog = null;
    this.lastBox = '';
  }

  attach(inst, el) {
    inst.widget = el;
    el.dataset.object = inst.item?.name ?? '';
    this.root.appendChild(el);
    this.items.set(inst, el);
    this.place(inst, el);
  }

  // the controls of a sub-application: a layer of its own in this one, at
  // the object's place
  forSubApp(rt, inst) {
    const host = new WidgetHost(rt, this.canvas);
    host.frame = { host: this, inst };
    this.root.appendChild(host.root);
    return host;
  }

  // overlay over the canvas, then every control at its instance
  layout() {
    if (this.frame) {
      const { host, inst } = this.frame;
      const v = host.rt.view;
      const st = this.root.style;
      const box = [inst.x1 - (v?.scrollX ?? 0) + (v?.offX ?? 0), inst.y1 - (v?.scrollY ?? 0) + (v?.offY ?? 0), inst.x2 - inst.x1, inst.y2 - inst.y1].map(Math.round);
      const key = `${box},${inst.visible}`;
      if (key !== this.lastBox) {
        this.lastBox = key;
        ['left', 'top', 'width', 'height'].forEach((k, i) => { st[k] = `${box[i]}px`; });
        st.display = inst.visible ? '' : 'none';
      }
      this.syncItems();
      return;
    }
    const c = this.canvas;
    const box = `${c.offsetLeft},${c.offsetTop},${c.width},${c.height},${c.clientWidth},${c.clientHeight},${c.style.display}`;
    if (box !== this.lastBox) {
      this.lastBox = box;
      const st = this.root.style;
      st.display = c.style.display === 'none' ? 'none' : '';
      st.left = `${c.offsetLeft + c.clientLeft}px`;
      st.top = `${c.offsetTop + c.clientTop}px`;
      st.width = `${c.width}px`;
      st.height = `${c.height}px`;
      st.transform = `scale(${c.clientWidth / c.width || 1}, ${c.clientHeight / c.height || 1})`;
    }
    this.syncMenu();
    this.syncItems();
  }

  syncItems() {
    if (!this.items.size) return;
    const alive = new Set(this.rt.frameState?.instances || []);
    for (const [inst, el] of this.items) {
      if (!alive.has(inst) || inst.destroying) {
        eachBars(el, (b) => b.destroy());
        el._destroy?.();
        el.remove();
        this.items.delete(inst);
        inst.widget = null;
        continue;
      }
      this.place(inst, el);
    }
  }

  place(inst, el) {
    const v = this.rt.view;
    const x = Math.round(inst.x1 - (v?.scrollX ?? 0) + (v?.offX ?? 0));
    const y = Math.round(inst.y1 - (v?.scrollY ?? 0) + (v?.offY ?? 0));
    const w = Math.max(0, Math.round(inst.x2 - inst.x1));
    const h = Math.max(0, Math.round(inst.y2 - inst.y1));
    const key = `${x},${y},${w},${h},${inst.visible ? 1 : 0}`;
    if (el._place !== key) {
      el._place = key;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.width = `${w}px`;
      if (!el._autoHeight) el.style.height = `${h}px`;
      el.style.display = inst.visible ? '' : 'none';
      if (!inst.visible && el.contains(document.activeElement)) this.canvas.focus({ preventScroll: true });
    }
    inst.extDef?.syncWidget?.(inst, el, this);
    eachBars(el, (b) => b.sync());
  }

  clear() {
    for (const el of this.items.values()) { eachBars(el, (b) => b.destroy()); el._destroy?.(); el.remove(); }
    for (const inst of this.items.keys()) inst.widget = null;
    this.items.clear();
    this.closeDialog();
  }

  // kcpop message box: { title, text, buttons: [label…], icon 0-4 }
  // files: names to choose from, input: line for a name (file selectors);
  // menu: a popup menu instead of a box, answered with the entry's number
  showDialog(spec, onAnswer) {
    this.closeDialog();
    if (spec.menu) { this.showPopupMenu(spec, onAnswer); return; }
    const d = document.createElement('div');
    d.className = 'knp-msgbox';
    d.setAttribute('role', 'alertdialog');
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = (spec.titleKey ? t(spec.titleKey) : systemText(this.rt.game, spec.title)) || ' ';
    const body = document.createElement('div');
    body.className = 'body';
    if (spec.icon) {
      const ic = document.createElement('div');
      ic.className = `icon i${spec.icon}`;
      ic.textContent = { 1: '×', 2: 'i', 3: '!', 4: '?' }[spec.icon] || '';
      body.appendChild(ic);
    }
    const text = document.createElement('div');
    text.className = 'text';
    text.textContent = systemText(this.rt.game, spec.text);
    body.appendChild(text);
    let choice = null;
    if (spec.files) {
      body.style.flexDirection = 'column';
      const list = document.createElement('select');
      list.size = 8;
      list.style.minWidth = '220px';
      for (const name of spec.files) list.add(new Option(systemText(this.rt.game, name), name));
      if (spec.input === undefined && spec.files.length) list.selectedIndex = 0;
      const line = document.createElement('input');
      line.type = 'text';
      line.value = spec.input ?? '';
      line.hidden = spec.input === undefined;
      list.addEventListener('change', () => { line.value = list.value; });
      list.addEventListener('dblclick', () => onAnswer(0, choice()));
      line.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); onAnswer(0, choice()); } });
      choice = () => (line.hidden ? list.value : line.value);
      body.append(list, line);
    }
    const row = document.createElement('div');
    row.className = 'buttons';
    const buttons = spec.buttons.map((label, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = spec.buttonKeys?.[i] ? t(spec.buttonKeys[i]) : systemText(this.rt.game, label);
      b.addEventListener('click', (e) => { e.stopPropagation(); onAnswer(i, choice?.()); });
      row.appendChild(b);
      return b;
    });
    d.append(title, body, row);
    // keys stay in the dialog: Enter = focused button, arrows/Tab move
    d.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const at = buttons.indexOf(document.activeElement);
      if (at < 0 && e.key !== 'Escape') return; // list, name
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        buttons[(Math.max(0, at) + (e.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length].focus();
      } else if (e.key === 'Escape' && spec.cancel !== undefined) {
        e.preventDefault();
        onAnswer(spec.cancel);
      }
    });
    d.addEventListener('mousedown', (e) => e.stopPropagation());
    this.root.appendChild(d);
    this.dialog = d;
    // Centred on whole pixels, with the width the style sheet gives the box
    // (50 % + translate would put a box of odd size on half a pixel, which
    // Chrome and Firefox round differently). Line heights are fixed in the
    // style sheet for the same reason ("normal" and 1.35 em round per browser).
    const centre = () => {
      const st = d.style;
      st.width = st.left = st.top = st.transform = '';
      const w = Math.ceil(parseFloat(getComputedStyle(d).width));
      if (!(w > 0) || !d.offsetHeight) return;
      st.width = `${w}px`;
      st.transform = 'none';
      st.left = `${Math.round((this.canvas.width - w) / 2)}px`;
      st.top = `${Math.round((this.canvas.height - d.offsetHeight) / 2)}px`;
    };
    centre();
    // standard buttons / own titles follow a language change while open
    this.dialogLang = onLangChange(() => {
      if (spec.titleKey) title.textContent = t(spec.titleKey);
      buttons.forEach((b, i) => { if (spec.buttonKeys?.[i]) b.textContent = t(spec.buttonKeys[i]); });
      centre();
    });
    buttons[0]?.focus({ preventScroll: true });
  }

  // spec.menu: [{ text, n, separator, children }], at the mouse
  showPopupMenu(spec, onAnswer) {
    const root = document.createElement('div');
    root.className = 'knp-popupmenu';
    root.tabIndex = -1;
    root.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:auto;outline:none';
    root.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); if (e.target === root) onAnswer(-1); });
    root.addEventListener('contextmenu', (e) => e.preventDefault());
    root.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') onAnswer(-1); });
    const levels = [];
    const open = (items, x, y, depth) => {
      for (const b of levels.splice(depth)) b.remove();
      const box = document.createElement('div');
      box.className = 'knp-menu';
      for (const it of items) {
        const line = document.createElement('div');
        box.append(line);
        if (it.separator) { line.className = 'sep'; continue; }
        line.className = `knp-mi${it.children ? ' sub' : ''}`;
        const { label, span } = menuLabel(systemText(this.rt.game, it.text));
        line.dataset.label = label;
        line.append(span);
        line.addEventListener('mouseenter', () => {
          if (it.children) open(it.children, box.offsetLeft + box.offsetWidth - 2, box.offsetTop + line.offsetTop - 3, depth + 1);
          else for (const b of levels.splice(depth + 1)) b.remove();
        });
        line.addEventListener('click', (e) => { e.stopPropagation(); if (!it.children) onAnswer(it.n); });
      }
      root.append(box);
      levels[depth] = box;
      box.style.left = `${Math.max(0, Math.min(x, this.canvas.width - box.offsetWidth))}px`;
      box.style.top = `${Math.max(0, Math.min(y, this.canvas.height - box.offsetHeight))}px`;
    };
    this.root.appendChild(root);
    this.dialog = root;
    open(spec.menu, spec.x, spec.y, 0);
    root.focus({ preventScroll: true });
  }

  closeDialog() {
    this.dialogLang?.();
    this.dialogLang = null;
    if (!this.dialog) return;
    const had = this.dialog.contains(document.activeElement);
    this.dialog.remove();
    this.dialog = null;
    if (had) this.canvas.focus({ preventScroll: true });
  }

  // ---------------------------------------------------- Menüleiste
  // rt.menu (menubar.js); die Leiste sitzt über dem Canvas (app.js hält
  // dafür MENUBAR_HEIGHT frei), Klappmenüs öffnen per Klick, Hover wechselt
  get menuHeight() { return this.rt.menu?.visible ? MENUBAR_HEIGHT : 0; }

  syncMenu() {
    const m = this.rt.menu;
    const c = this.canvas;
    if (!m?.visible || c.style.display === 'none') {
      if (this.menuBar) { this.closeMenus(); this.menuBar.remove(); this.menuBar = null; }
      return;
    }
    // offene Klappmenüs nicht neu bauen (Zustand ändert sich ggf. jeden Tick)
    if (!this.menuBar || (this.menuVersion !== m.version && !this.menus?.length)) this.buildMenuBar(m);
    const st = this.menuBar.style;
    const box = `${c.offsetLeft},${c.offsetTop},${c.clientWidth}`;
    if (this.menuBox !== box) {
      this.menuBox = box;
      st.left = `${c.offsetLeft}px`;
      st.top = `${c.offsetTop - MENUBAR_HEIGHT}px`;
      st.width = `${c.clientWidth}px`;
    }
  }

  buildMenuBar(m) {
    this.closeMenus();
    this.menuBar?.remove();
    this.menuVersion = m.version;
    this.menuBox = '';
    const bar = document.createElement('div');
    bar.className = 'knp-menubar';
    bar.setAttribute('role', 'menubar');
    bar.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); });
    m.menu.items.forEach((it, i) => {
      const top = document.createElement('div');
      top.className = 'top knp-mi';
      const { label, span } = menuLabel(systemText(this.rt.game, it.text));
      top.dataset.label = label;
      top.append(span);
      const open = () => {
        this.closeMenus();
        if (!it.children) return;
        top.classList.add('open');
        this.openTop = i;
        this.openMenu(it.children, top.offsetLeft, MENUBAR_HEIGHT, 0);
      };
      top.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!it.children) { this.closeMenus(); this.chooseMenu(it.id); return; }
        if (this.openTop === i) this.closeMenus(); else open();
      });
      top.addEventListener('mouseenter', () => { if (this.openTop != null && this.openTop !== i) open(); });
      bar.append(top);
    });
    (this.canvas.parentElement || document.body).appendChild(bar);
    this.menuBar = bar;
    if (!this.menuOutside) {
      this.menuOutside = (e) => { if (this.menuBar && !this.menuBar.contains(e.target)) this.closeMenus(); };
      document.addEventListener('mousedown', this.menuOutside, true);
    }
  }

  openMenu(list, x, y, depth) {
    const m = this.rt.menu;
    const box = document.createElement('div');
    box.className = 'knp-menu';
    box.setAttribute('role', 'menu');
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    box.addEventListener('mousedown', (e) => { e.stopPropagation(); e.preventDefault(); });
    for (const it of list) {
      if (it.separator) { const sep = document.createElement('div'); sep.className = 'sep'; box.append(sep); continue; }
      const row = document.createElement('div');
      const st = it.children ? null : m.state(it.id);
      const { label, span, accel } = menuLabel(systemText(this.rt.game, it.text));
      row.className = `knp-mi${it.children ? ' sub' : ''}${st?.checked ? ' checked' : ''}${(st?.disabled ?? it.disabled) ? ' disabled' : ''}`;
      row.dataset.label = label;
      row.setAttribute('role', 'menuitem');
      row.append(span);
      if (accel) { const a = document.createElement('span'); a.className = 'acc'; a.textContent = accel; row.append(a); }
      row.addEventListener('mouseenter', () => {
        this.closeMenus(depth + 1);
        if (!it.children) return;
        row.classList.add('open');
        const r = row.getBoundingClientRect(), pr = this.menuBar.getBoundingClientRect();
        this.openMenu(it.children, r.right - pr.left - 2, r.top - pr.top - 3, depth + 1);
      });
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (it.children || row.classList.contains('disabled')) return;
        this.closeMenus();
        this.chooseMenu(it.id);
      });
      box.append(row);
    }
    this.menuBar.append(box);
    (this.menus ??= [])[depth] = box;
  }

  // Menüs ab Tiefe `depth` schließen (0 = alle, auch die Markierung oben)
  closeMenus(depth = 0) {
    for (const b of (this.menus || []).splice(depth)) b?.remove();
    for (const r of this.menus?.[depth - 1]?.querySelectorAll('.open') || []) r.classList.remove('open');
    if (depth === 0) {
      this.openTop = null;
      for (const t of this.menuBar?.querySelectorAll('.top.open') || []) t.classList.remove('open');
    }
  }

  chooseMenu(id) {
    this.rt.menu?.select(id);
    this.canvas.focus({ preventScroll: true });
  }

  destroy() {
    this.clear();
    this.root.remove();
    this.closeMenus();
    this.menuBar?.remove();
    this.menuBar = null;
    if (this.menuOutside) document.removeEventListener('mousedown', this.menuOutside, true);
  }
}
