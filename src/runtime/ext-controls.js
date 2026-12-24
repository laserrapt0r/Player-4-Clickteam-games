// Window-control extensions as HTML over the canvas (src/runtime/widgets.js):
// KCLIST (list box), KCCOMBO (combo box), KCEDIT (edit box), kcpop
// (message box), kcwctrl (application window), plus the HTML look of
// KcButton/GFBUTTON (logic in extensions.js).
//
// ACE numbers and EDITDATA: anaconda mmfparser/player/extensions/kclist.py,
// kccombo.py, kcedit.py, kcwctrl.py (old 16-bit data is rewritten into that
// layout by src/format/oldext.js). kcpop has no reference implementation;
// its table is derived from the corpus (tgf/WALKDEMO, spmario, vam,
// wavedit, sracing, miniview, ihwec): 20 actions "message box" (text,
// title) = 4 button sets x 5 icons, 4 conditions "OK / Cancel / Yes / No
// clicked" (polled, true until the next box opens).
//
// Without a WidgetHost (Node) the objects keep their state only.

import { cssColor, setFont, ScrollBars } from './widgets.js';
import { imageCanvas, systemText } from './render.js';
import { t } from '../i18n.js';
import { parseRtf } from '../format/rtf.js';
import { eventCondition, fireExt as fireEvent } from './ext-data.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const int = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const bits = (value, names) => {
  const out = {};
  names.forEach((n, i) => { if (n) out[n] = (value & (1 << i)) !== 0; });
  return out;
};

// LOGFONT with 16-bit fields (anaconda LogFont(old=True))
function readOldLogFont(r) {
  const f = {};
  f.height = r.i16(); f.width = r.i16(); r.i16(); r.i16(); f.weight = r.i16();
  f.italic = r.byte(); f.underline = r.byte(); r.byte(); r.byte();
  r.skip(4);
  f.faceName = r.ascii(32).replace(/\0[\s\S]*$/, '').trim();
  return f;
}

// fire a triggered extension condition ("ext:<type>:<num>", see
// interpreter.compileCondition); its checkInstance reads inst.ext.fired
function fireExt(rt, num) {
  return (inst) => {
    const ev = rt.events;
    for (const e of ev?.conditionsByName.get(`ext:${inst.objectType}:${num}`) || []) {
      if (e.triggered) ev.generateFor(e, true);
    }
  };
}

// UI events arrive between ticks: queued, then visible for one tick
// (triggered conditions are generated at the extension's update)
function queueEvent(inst, num) { (inst.ext.queue ??= new Set()).add(num); }
function updateEvents(inst, rt) {
  const s = inst.ext;
  s.fired = s.queue ?? new Set();
  s.queue = new Set();
  for (const num of s.fired) fireExt(rt, num)(inst);
}
const fired = (num) => ({ checkInstance: (interp, e, inst) => !!inst.ext?.fired?.has(num) });

const stopKeys = (el) => el.addEventListener('keydown', (e) => e.stopPropagation());

// ------------------------------------------------------------- lists
// Shared by KCLIST and KCCOMBO: lines, current line (-1 = none, like
// LB_GETCURSEL), sorted insert (LBS_SORT), file/directory/drive lists from
// the VFS (LB_DIR: "[dir]", "[..]", "[-c-]").

// Flag bits: the list box has (free), scrollbar, sort, border, hide on
// start, system colour, 3D look, scroll to new line; the combo box starts
// with its three types instead: simple (edit line + list always open),
// drop-down (editable), drop-down list, then scrollbar, sort, hide on start,
// system colour, scroll to new line. (ucp's file box, 0x19, is a visible
// sorted simple combo in the original; vam's instruction box, 0x2a, is
// hidden until its "show" action.)
const LIST_FLAGS = ['FreeFlag', 'VerticalScrollbar', 'Sort', 'Border', 'HideOnStart', 'SystemColor', '3DLook', 'ScrollToNewline'];
const COMBO_FLAGS = ['Simple', 'Dropdown', 'DropdownList', 'VerticalScrollbar', 'Sort', 'HideOnStart', 'SystemColor', 'ScrollToNewline'];

function readListData(r, inst, combo = false) {
  const s = { lines: [], sel: -1, version: 0, visible: true };
  try {
    s.width = r.i16();
    s.height = r.i16();
    s.font = readOldLogFont(r);
    s.fontColor = r.color();
    r.skip(40 + 64);
    s.backColor = r.color();
    s.flags = bits(r.i32(), combo ? COMBO_FLAGS : LIST_FLAGS);
    if (combo) s.flags.Border = true;
    const count = r.u16();
    s.indexOffset = r.i32() === 1 ? -1 : 0;
    r.skip(12);
    for (let i = 0; i < count && r.remaining() > 0; i++) s.lines.push(r.ascii());
  } catch {
    s.width ??= 100; s.height ??= 80; s.flags ??= {}; s.indexOffset ??= 0;
  }
  if (s.flags.HideOnStart) inst.visible = false;
  return s;
}

function addLine(s, text, combo) {
  const t = str(text);
  let at = s.lines.length;
  if (s.flags.Sort) {
    const lower = t.toLowerCase();
    at = s.lines.findIndex((l) => l.toLowerCase() > lower);
    if (at < 0) at = s.lines.length;
    if (s.sel >= at) s.sel++;
  }
  s.lines.splice(at, 0, t);
  s.lastInserted = at;
  s.version++;
}

function setLines(s, lines, combo) { for (const l of lines) addLine(s, l, combo); }

function dirList(vfs, pattern) {
  const r = vfs.resolve(pattern);
  const out = r && r.key.split('/').filter(Boolean).length > 1 ? ['[..]'] : [];
  return out.concat(vfs.listDirs(pattern).map((d) => `[${d}]`));
}

const lineAt = (s, i) => (i >= 0 && i < s.lines.length ? s.lines[i] : '');
const dirLine = (l) => (/^\[.*\]$/.test(l) ? l.slice(1, -1) : l);
const driveLine = (l) => { const m = /^\[-(.)-\]$/.exec(l); return m ? m[1] : l; };

function listActions(combo) {
  const L = (fn) => ({ executeInstance(interp, e, inst) { fn(inst.ext, interp, e, inst); inst.ext.version++; } });
  const vfs = (interp) => interp.rt.vfs;
  const base = (s) => -s.indexOffset; // user line number -> index offset
  return {
    0: L((s, i, e) => {
      const text = vfs(i).readText(i.expr(e, 0));
      if (text !== null) setLines(s, text.split(/\r\n|\r|\n/).filter((l, k, a) => l || k < a.length - 1), combo);
    }),
    1: L((s) => setLines(s, ['[-c-]'], combo)),
    2: L((s, i, e) => setLines(s, dirList(vfs(i), i.expr(e, 0)), combo)),
    3: L((s, i, e) => setLines(s, vfs(i).list(i.expr(e, 0)), combo)),
    4: L((s, i, e) => { vfs(i).write(i.expr(e, 0), s.lines.map((l) => `${l}\r\n`).join('')); }),
    5: L((s) => { s.lines = []; s.sel = -1; s.editText = ''; }),
    6: L((s, i, e) => addLine(s, i.expr(e, 0), combo)),
    7: L((s, i, e) => {
      const at = Math.max(0, Math.min(s.lines.length, int(i.expr(e, 0)) - base(s) + 1));
      s.lines.splice(at, 0, str(i.expr(e, 1)));
      s.lastInserted = at;
      if (s.sel >= at) s.sel++;
    }),
    8: L((s, i, e) => {
      const at = int(i.expr(e, 0)) - base(s);
      if (at < 0 || at >= s.lines.length) return;
      s.lines.splice(at, 1);
      if (s.sel === at) s.sel = -1; else if (s.sel > at) s.sel--;
    }),
    9: L((s, i, e) => {
      const at = int(i.expr(e, 0)) - base(s);
      s.sel = at >= 0 && at < s.lines.length ? at : -1;
      s.scrollTo = s.sel;
      if (combo) s.editText = lineAt(s, s.sel);
    }),
    10: { executeInstance(interp, e, inst) { inst.visible = true; } },
    11: { executeInstance(interp, e, inst) { inst.visible = false; } },
    12: { executeInstance(interp, e, inst) { inst.ext.wantFocus = true; } },
    13: { executeInstance() {} }, // highlight
    14: { executeInstance() {} }, // dehighlight
    15: { executeInstance(interp, e, inst) { const p = interp.positions(e, e.params[0]?.value)[0]; if (p) moveInstance(inst, p.x, p.y); } }, // (The Spirit Engine)
  };
}

function listExpressions(combo) {
  const S = (inst) => inst?.ext;
  const cur = (s) => (s ? lineAt(s, s.sel) : '');
  const ex = {
    0: (ev, st, tok, inst) => { const s = S(inst); return s ? s.sel - s.indexOffset : 0; }, // without a selection one less than the first line (Bibly Revolution steps on from there)
    1: (ev, st, tok, inst) => cur(S(inst)),
    2: (ev, st, tok, inst) => dirLine(cur(S(inst))),
    3: (ev, st, tok, inst) => driveLine(cur(S(inst))),
    4: (ev, st, tok, inst) => { const [n] = ev.args(st, 1); const s = S(inst); return s ? lineAt(s, int(n) + s.indexOffset) : ''; },
    5: (ev, st, tok, inst) => { const [n] = ev.args(st, 1); const s = S(inst); return s ? dirLine(lineAt(s, int(n) + s.indexOffset)) : ''; },
    6: (ev, st, tok, inst) => { const [n] = ev.args(st, 1); const s = S(inst); return s ? driveLine(lineAt(s, int(n) + s.indexOffset)) : ''; },
    7: (ev, st, tok, inst) => S(inst)?.lines.length ?? 0,
    10: (ev, st, tok, inst) => S(inst)?.width ?? 0,
    11: (ev, st, tok, inst) => S(inst)?.height ?? 0,
  };
  if (combo) ex[12] = (ev, st, tok, inst) => S(inst)?.editText ?? '';
  return ex;
}

function listConditions(combo) {
  const c = {
    0: { checkInstance: (interp, e, inst) => inst.visible },
    1: { checkInstance: () => true },
    2: fired(-83), // double clicked
    3: fired(-84), // selection changed (by the user)
    4: { checkInstance: (interp, e, inst) => !!inst.ext?.focus },
  };
  if (combo) c[5] = { checkInstance: (interp, e, inst) => !!inst.ext?.open };
  return c;
}

function userSelect(inst, index) {
  const s = inst.ext;
  if (index === s.sel || index < 0 || index >= s.lines.length) return;
  s.sel = index;
  s.editText = s.lines[index];
  s.version++;
  queueEvent(inst, -84);
}

function styleBox(el, s) {
  setFont(el, s.font);
  el.style.color = cssColor(s.fontColor, '#000');
  if (!s.flags.SystemColor && s.backColor) el.style.background = cssColor(s.backColor, '#fff');
  if (!s.flags.Border && !s.flags['3DLook']) el.classList.add('noborder');
}

// scrolls the list only (scrollIntoView also moved the layer that holds all
// controls when a list stands outside the picture)
function scrollToRow(list, i) {
  const row = list.children[i];
  if (!row) return;
  const box = list.getBoundingClientRect(), r = row.getBoundingClientRect();
  const k = list.offsetHeight ? box.height / list.offsetHeight : 1; // zoom of the picture
  const top = (r.top - box.top) / k - list.clientTop;
  const below = top + r.height / k - list.clientHeight;
  if (top < 0) list.scrollTop += top; else if (below > 0) list.scrollTop += Math.min(below, top);
}

function renderItems(container, s, rt, onPick) {
  container.textContent = '';
  s.lines.forEach((line, i) => {
    const it = document.createElement('div');
    it.className = `knp-item${i === s.sel ? ' sel' : ''}`;
    it.textContent = systemText(rt.game, line) || ' ';
    it.dataset.index = String(i);
    onPick?.(it, i);
    container.appendChild(it);
  });
}

// Simple combo (ucp's file box): text line on top, below it the list, both
// with the sunken edge of a Windows control; the list scrolls on its own.
function createSimpleCombo(inst, s, rt) {
  const el = document.createElement('div');
  el.className = 'knp-w';
  el.tabIndex = 0;
  Object.assign(el.style, { pointerEvents: 'auto', display: 'flex', flexDirection: 'column', background: 'transparent', outline: 'none', userSelect: 'none' });
  setFont(el, s.font);
  el.style.color = cssColor(s.fontColor, '#000');
  const back = !s.flags.SystemColor && s.backColor ? cssColor(s.backColor, '#fff') : '#fff';
  const txt = document.createElement('div');
  Object.assign(txt.style, { flex: 'none', height: `${s.boxHeight}px`, boxSizing: 'border-box', border: '2px solid', borderColor: '#808080 #fff #fff #808080', background: back, whiteSpace: 'pre', overflow: 'hidden', padding: '1px 2px' });
  const list = document.createElement('div');
  list.className = 'knp-list';
  Object.assign(list.style, { flex: '1 1 0', minHeight: '0', boxSizing: 'border-box', background: back, overflowY: s.flags.VerticalScrollbar ? 'scroll' : 'hidden' });
  el.append(txt, list);
  if (s.flags.VerticalScrollbar) new ScrollBars(list, { v: 'scroll' });
  el.addEventListener('mousedown', (e) => {
    e.stopPropagation();
    const it = e.target.closest?.('.knp-item');
    if (it) userSelect(inst, +it.dataset.index);
  });
  el.addEventListener('dblclick', (e) => {
    const it = e.target.closest?.('.knp-item');
    if (it) { userSelect(inst, +it.dataset.index); queueEvent(inst, -83); }
  });
  el.addEventListener('keydown', (e) => {
    e.stopPropagation();
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
    if (step) { e.preventDefault(); userSelect(inst, Math.max(0, Math.min(s.lines.length - 1, s.sel + step))); s.scrollTo = s.sel; }
  });
  el.addEventListener('focus', () => { s.focus = true; });
  el.addEventListener('blur', () => { s.focus = false; });
  el._simple = true;
  el._list = list;
  el._txt = txt;
  rt.widgets.attach(inst, el);
}

const KcList = {
  create(inst, r, rt) {
    const s = readListData(r, inst);
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + s.height;
    if (!rt.widgets) return;
    const el = document.createElement('div');
    el.className = 'knp-w knp-list';
    el.tabIndex = 0;
    // "Vertical scrollbar" (LBS_DISABLENOSCROLL): the bar is always there,
    // greyed while everything fits. Original (Click & Create 32 bit, Net-Edit
    // PRO Frame Editor): the empty 201x212 list shows a 16 px bar inside its
    // border; without the flag there is none.
    el.style.overflowY = s.flags.VerticalScrollbar ? 'scroll' : 'hidden';
    if (s.flags.VerticalScrollbar) new ScrollBars(el, { v: 'scroll' });
    styleBox(el, s);
    el.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const it = e.target.closest?.('.knp-item');
      if (it) userSelect(inst, +it.dataset.index);
    });
    el.addEventListener('dblclick', (e) => {
      const it = e.target.closest?.('.knp-item');
      if (it) { userSelect(inst, +it.dataset.index); queueEvent(inst, -83); }
    });
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 }[e.key];
      if (step) { e.preventDefault(); userSelect(inst, Math.max(0, Math.min(s.lines.length - 1, s.sel + step))); s.scrollTo = s.sel; }
      else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); userSelect(inst, e.key === 'Home' ? 0 : s.lines.length - 1); s.scrollTo = s.sel; }
    });
    el.addEventListener('focus', () => { s.focus = true; });
    el.addEventListener('blur', () => { s.focus = false; });
    rt.widgets.attach(inst, el);
  },
  update: updateEvents,
  syncWidget(inst, el, host) {
    const s = inst.ext;
    if (el._version !== s.version) {
      el._version = s.version;
      renderItems(el, s, host.rt);
    }
    if (s.scrollTo !== undefined && s.scrollTo >= 0) {
      scrollToRow(el, s.scrollTo);
      s.scrollTo = undefined;
    }
    if (s.wantFocus) { s.wantFocus = false; el.focus({ preventScroll: true }); }
  },
  conditions: listConditions(false),
  actions: {
    ...listActions(false),
    19: { executeInstance(interp, e, inst) { inst.ext.width = int(interp.expr(e, 0)); inst.x2 = inst.x1 + inst.ext.width; } },
    20: { executeInstance(interp, e, inst) { inst.ext.height = int(interp.expr(e, 0)); inst.y2 = inst.y1 + inst.ext.height; } },
    21: { executeInstance(interp, e, inst) { inst.ext.wantBlur = true; } },
    22: { executeInstance(interp, e, inst) { inst.ext.scrollTo = 0; } },
    23: { executeInstance(interp, e, inst) { inst.ext.scrollTo = int(interp.expr(e, 0)) + inst.ext.indexOffset; } },
    24: { executeInstance(interp, e, inst) { inst.ext.scrollTo = inst.ext.lines.length - 1; } },
    30: { // change a line (Alphabits Scramble)
      executeInstance(interp, e, inst) {
        const s = inst.ext, at = int(interp.expr(e, 0)) + s.indexOffset;
        if (at >= 0 && at < s.lines.length) { s.lines[at] = str(interp.expr(e, 1)); s.version++; }
      },
    },
  },
  expressions: listExpressions(false),
};

// combo box. Drop-down types: the closed box is one text line high, the
// editor height includes the opened list. Simple type (CBS_SIMPLE): the
// text line with the list always open below it, in the object's rectangle.
const KcCombo = {
  create(inst, r, rt) {
    const s = readListData(r, inst, true);
    s.editText = '';
    s.boxHeight = Math.max(16, Math.min(s.height, Math.round((Math.abs(s.font?.height || 13) || 13) * 1.3) + 8));
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + (s.flags.Simple ? s.height : s.boxHeight);
    if (!rt.widgets) return;
    if (s.flags.Simple) { createSimpleCombo(inst, s, rt); return; }
    const el = document.createElement('div');
    el.className = 'knp-w knp-combo';
    el.tabIndex = 0;
    styleBox(el, s);
    const txt = document.createElement('div');
    txt.className = 'txt';
    const arrow = document.createElement('div');
    arrow.className = 'arrow';
    arrow.textContent = '▼';
    el.append(txt, arrow);
    const list = document.createElement('div');
    list.className = 'knp-w knp-combo-list';
    styleBox(list, s);
    list.style.position = 'absolute';
    list.style.display = 'none';
    list.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const it = e.target.closest?.('.knp-item');
      if (!it) return;
      userSelect(inst, +it.dataset.index);
      s.open = false;
    });
    stopKeys(list);
    // the opened list scrolls when it is higher than its room (own bar,
    // widgets.js ScrollBars: next to the list, not inside it)
    const bars = new ScrollBars(list, { v: 'auto' });
    const outside = (e) => { if (!el.contains(e.target) && !list.contains(e.target) && !bars.box.contains(e.target)) s.open = false; };
    el.addEventListener('mousedown', (e) => { e.stopPropagation(); s.open = !s.open; });
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (e.altKey) { s.open = !s.open; return; }
        userSelect(inst, Math.max(0, Math.min(s.lines.length - 1, s.sel + (e.key === 'ArrowDown' ? 1 : -1))));
      } else if (e.key === 'Escape' || e.key === 'Enter') s.open = false;
    });
    el.addEventListener('focus', () => { s.focus = true; });
    el.addEventListener('blur', () => { s.focus = false; });
    el._list = list;
    el._txt = txt;
    el._outside = outside;
    el._destroy = () => { list.remove(); document.removeEventListener('mousedown', outside, true); };
    rt.widgets.root.appendChild(list);
    rt.widgets.attach(inst, el);
  },
  update: updateEvents,
  syncWidget(inst, el, host) {
    const s = inst.ext;
    const list = el._list;
    if (el._simple) {
      const shown = systemText(host.rt.game, s.editText);
    if (el._txt.textContent !== shown) el._txt.textContent = shown || ' ';
      if (el._version !== s.version) { el._version = s.version; renderItems(list, s, host.rt); }
      if (s.scrollTo !== undefined && s.scrollTo >= 0) { scrollToRow(list, s.scrollTo); s.scrollTo = undefined; }
      if (s.wantFocus) { s.wantFocus = false; el.focus({ preventScroll: true }); }
      return;
    }
    if (!list.isConnected) el.parentElement?.appendChild(list);
    const shown = systemText(host.rt.game, s.editText);
    if (el._txt.textContent !== shown) el._txt.textContent = shown || ' ';
    if (el._version !== s.version) {
      el._version = s.version;
      renderItems(list, s, host.rt);
    }
    const open = !!s.open && inst.visible;
    if (open !== el._open) {
      el._open = open;
      list.style.display = open ? '' : 'none';
      if (open) document.addEventListener('mousedown', el._outside, true);
      else document.removeEventListener('mousedown', el._outside, true);
    }
    if (open) {
      const lineH = list.firstChild?.offsetHeight || 16;
      list.style.left = el.style.left;
      list.style.top = `${parseFloat(el.style.top) + s.boxHeight}px`;
      list.style.width = el.style.width;
      list.style.height = `${Math.max(lineH + 4, Math.min(s.height - s.boxHeight, s.lines.length * lineH + 4))}px`;
    }
    if (s.wantFocus) { s.wantFocus = false; el.focus({ preventScroll: true }); }
  },
  conditions: listConditions(true),
  actions: {
    ...listActions(true),
    19: { executeInstance(interp, e, inst) { inst.ext.width = int(interp.expr(e, 0)); inst.x2 = inst.x1 + inst.ext.width; } },
    20: { executeInstance(interp, e, inst) { inst.ext.height = int(interp.expr(e, 0)); if (inst.ext.flags.Simple) inst.y2 = inst.y1 + inst.ext.height; } },
    21: { executeInstance(interp, e, inst) { inst.ext.wantBlur = true; } },
    22: { executeInstance(interp, e, inst) { inst.ext.editText = str(interp.expr(e, 0)); } },
  },
  expressions: listExpressions(true),
};

// ------------------------------------------------------------- KCEDIT
// Actions 24-26 (set position / X / Y) exist in the 16-bit build only
// (anaconda's table has a gap there; Net-Edit PRO uses them with POSITION /
// number / number). Font/colour selector dialogs do nothing in the browser.

const EDIT_FLAGS = ['HorizontalScrollbar', 'HorizontalAutoscroll', 'VerticalScrollbar', 'VerticalAutoscroll',
  'ReadOnly', 'Multiline', 'Password', 'Border', 'HideOnStart', 'Uppercase', 'Lowercase', 'Tabstop',
  'SystemColor', '3DLook', 'Transparent', null, 'AlignCenter', 'AlignRight'];

function setEditText(s, text) {
  s.undo = s.text;
  s.text = str(text);
  if (s.flags.Uppercase) s.text = s.text.toUpperCase();
  if (s.flags.Lowercase) s.text = s.text.toLowerCase();
  if (s.limit > 0) s.text = s.text.slice(0, s.limit);
  s.modified = false; // WM_SETTEXT clears the modify flag
  s.push = true;
  s.selStart = s.selEnd = s.text.length;
}

// selection editing (EM_REPLACESEL, cut/copy/paste/clear, one undo step
// like EM_UNDO); the clipboard is shared by the runtime's edit boxes and
// mirrored to the system clipboard when the browser allows it
function replaceSelection(s, text) {
  const a = Math.min(s.selStart ?? s.text.length, s.text.length);
  const b = Math.min(Math.max(a, s.selEnd ?? a), s.text.length);
  let ins = str(text);
  if (s.flags.Uppercase) ins = ins.toUpperCase();
  if (s.flags.Lowercase) ins = ins.toLowerCase();
  s.undo = s.text;
  s.text = s.text.slice(0, a) + ins + s.text.slice(b);
  if (s.limit > 0) s.text = s.text.slice(0, s.limit);
  s.selStart = s.selEnd = Math.min(a + ins.length, s.text.length);
  s.modified = true;
  s.push = true;
}
const selectedText = (s) => s.text.slice(Math.min(s.selStart ?? 0, s.selEnd ?? 0), Math.max(s.selStart ?? 0, s.selEnd ?? 0));
function toClipboard(rt, text) {
  rt.editClipboard = text;
  try { globalThis.navigator?.clipboard?.writeText?.(text)?.catch?.(() => {}); } catch { /* not allowed */ }
}

// "Load/Save text file via a file selector": the browser's file chooser /
// a download (needs the user's click shortly before, as a button event)
function loadViaSelector(rt, inst) {
  if (!rt.widgets || typeof document === 'undefined') return;
  const input = document.createElement('input');
  input.type = 'file';
  input.addEventListener('change', async () => {
    const f = input.files?.[0];
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    let t = '';
    for (let i = 0; i < bytes.length; i += 8192) t += String.fromCharCode(...bytes.subarray(i, i + 8192));
    setEditText(inst.ext, t);
  });
  input.click();
}
function saveViaSelector(rt, inst) {
  if (!rt.widgets || typeof document === 'undefined') return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([inst.ext.text], { type: 'text/plain' }));
  a.download = inst.ext.saveName || 'unbenannt.txt';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function moveInstance(inst, x, y) {
  const w = inst.x2 - inst.x1;
  const h = inst.y2 - inst.y1;
  inst.x = x; inst.y = y;
  inst.x1 = x; inst.y1 = y; inst.x2 = x + w; inst.y2 = y + h;
}

function makeEdit(inst, s, rt) {
  s.readOnly = !!s.flags.ReadOnly;
  if (s.flags.HideOnStart) inst.visible = false;
  inst.ext = s;
  inst.x2 = inst.x1 + s.width;
  inst.y2 = inst.y1 + s.height;
  if (!rt.widgets) return;
  const el = document.createElement(s.flags.Multiline ? 'textarea' : 'input');
  // "Border" without "3D look": a black line (health bar of Macabre)
  el.className = `knp-w knp-edit${s.flags.Border && !s.flags['3DLook'] ? ' flat' : ''}`;
  if (!s.flags.Multiline) el.type = s.flags.Password ? 'password' : 'text';
  el.spellcheck = false;
  el.autocomplete = 'off';
  setFont(el, s.font);
  el.style.color = cssColor(s.fontColor, '#000');
  el.style.background = s.flags.Transparent ? 'transparent' : (s.flags.SystemColor ? '#fff' : cssColor(s.backColor, '#fff'));
  el.style.textAlign = s.flags.AlignCenter ? 'center' : s.flags.AlignRight ? 'right' : 'left';
  if (!s.flags.Border && !s.flags['3DLook']) el.classList.add('noborder');
  // multi-line: the bars of the style flags (WS_VSCROLL/WS_HSCROLL) are
  // always shown, greyed while the text fits; with the horizontal bar
  // lines do not wrap. Original (Net-Edit PRO main area and HTML Converter,
  // both flags): empty field with both 16 px bars and the corner square.
  if (s.flags.Multiline) {
    el.style.overflowY = s.flags.VerticalScrollbar ? 'scroll' : 'hidden';
    el.style.overflowX = s.flags.HorizontalScrollbar ? 'scroll' : 'hidden';
    if (s.flags.HorizontalScrollbar) { el.wrap = 'off'; el.style.whiteSpace = 'pre'; }
    if (s.flags.VerticalScrollbar || s.flags.HorizontalScrollbar) new ScrollBars(el, { v: s.flags.VerticalScrollbar && 'scroll', h: s.flags.HorizontalScrollbar && 'scroll' });
  }
  el.addEventListener('input', () => {
    let v = el.value;
    if (s.flags.Uppercase) v = v.toUpperCase();
    if (s.flags.Lowercase) v = v.toLowerCase();
    if (v !== el.value) { const at = el.selectionStart; el.value = v; el.setSelectionRange(at, at); }
    if (v !== s.text) s.undo = s.text;
    s.text = v;
    s.modified = true;
    s.selStart = el.selectionStart; s.selEnd = el.selectionEnd;
  });
  const sel = () => { s.selStart = el.selectionStart; s.selEnd = el.selectionEnd; };
  for (const ev of ['select', 'keyup', 'mouseup', 'focus']) el.addEventListener(ev, sel);
  el.addEventListener('focus', () => { s.focus = true; });
  el.addEventListener('blur', () => { s.focus = false; });
  el.addEventListener('mousedown', (e) => e.stopPropagation());
  stopKeys(el);
  rt.widgets.attach(inst, el);
}

const KcEdit = {
  create(inst, r, rt) {
    const s = { text: '', modified: false, enabled: true, readOnly: false, limit: 0, push: false };
    try {
      s.width = r.i16();
      s.height = r.i16();
      s.font = readOldLogFont(r);
      r.skip(64);
      s.fontColor = r.color();
      s.backColor = r.color();
      r.skip(40);
      s.flags = bits(r.i32(), EDIT_FLAGS);
    } catch {
      s.width ??= 100; s.height ??= 20; s.flags ??= {};
    }
    makeEdit(inst, s, rt);
  },
  syncWidget(inst, el, host) {
    const s = inst.ext;
    if (s.push) {
      s.push = false;
      if (el.value !== s.text) el.value = s.text;
      try { el.setSelectionRange(s.selStart ?? s.text.length, s.selEnd ?? s.text.length); } catch { /* hidden */ }
    }
    if (s.newBack) { const { r, g, b } = s.newBack; el.style.backgroundColor = `rgb(${r},${g},${b})`; s.newBack = null; }
    if (el.readOnly !== s.readOnly) el.readOnly = s.readOnly;
    if (el.disabled === s.enabled) el.disabled = !s.enabled;
    const max = s.limit > 0 ? s.limit : -1;
    if (el.maxLength !== max && (max > 0 || el.maxLength > 0)) { if (max > 0) el.maxLength = max; else el.removeAttribute('maxlength'); }
    if (s.wantFocus) { s.wantFocus = false; if (inst.visible) el.focus({ preventScroll: true }); }
    if (s.wantBlur) { s.wantBlur = false; if (document.activeElement === el) host.canvas.focus({ preventScroll: true }); }
    if (s.scroll === 'top') el.scrollTop = 0; else if (s.scroll === 'end') el.scrollTop = el.scrollHeight;
    s.scroll = null;
  },
  conditions: {
    0: { checkInstance: (interp, e, inst) => inst.visible },
    1: { checkInstance: (interp, e, inst) => !!inst.ext?.enabled },
    2: { checkInstance: (interp, e, inst) => inst.ext?.undo !== undefined && inst.ext?.undo !== null },
    3: { checkInstance: (interp, e, inst) => !!inst.ext?.modified },
    4: { checkInstance: (interp, e, inst) => !!inst.ext?.focus },
    5: { checkInstance: (interp, e, inst) => /^\s*[+-]?(\d+\.?\d*|\.\d+)\s*$/.test(inst.ext?.text ?? '') },
    6: { checkInstance: (interp, e, inst) => !!inst.ext && selectedText(inst.ext).length > 0 },
  },
  actions: {
    0: { executeInstance(interp, e, inst) { const t = interp.rt.vfs.readText(interp.expr(e, 0)); if (t !== null) setEditText(inst.ext, t); } },
    2: { executeInstance(interp, e, inst) { interp.rt.vfs.write(interp.expr(e, 0), inst.ext.text); } },
    4: { executeInstance(interp, e, inst) { setEditText(inst.ext, interp.expr(e, 0)); } },
    1: { executeInstance(interp, e, inst) { loadViaSelector(interp.rt, inst); } },
    3: { executeInstance(interp, e, inst) { saveViaSelector(interp.rt, inst); } },
    5: { executeInstance(interp, e, inst) { replaceSelection(inst.ext, interp.expr(e, 0)); } },
    6: { executeInstance(interp, e, inst) { toClipboard(interp.rt, selectedText(inst.ext)); replaceSelection(inst.ext, ''); } },
    7: { executeInstance(interp, e, inst) { toClipboard(interp.rt, selectedText(inst.ext)); } },
    8: { executeInstance(interp, e, inst) { replaceSelection(inst.ext, interp.rt.editClipboard ?? ''); } },
    9: { executeInstance(interp, e, inst) { replaceSelection(inst.ext, ''); } },
    10: {
      executeInstance(interp, e, inst) {
        const s = inst.ext;
        if (s.undo === undefined || s.undo === null) return;
        const cur = s.text;
        s.text = s.undo;
        s.undo = cur;
        s.selStart = s.selEnd = s.text.length;
        s.modified = true;
        s.push = true;
      },
    },
    11: { executeInstance(interp, e, inst) { inst.ext.undo = null; } },
    14: { executeInstance() {} }, // font selector: no dialog in the browser
    15: { executeInstance() {} }, // background colour selector: no dialog
    24: { executeInstance(interp, e, inst) { const p = interp.positions(e, e.params[0]?.value)[0]; if (p) moveInstance(inst, p.x, p.y); } },
    25: { executeInstance(interp, e, inst) { moveInstance(inst, int(interp.expr(e, 0)), inst.y1); } },
    26: { executeInstance(interp, e, inst) { moveInstance(inst, inst.x1, int(interp.expr(e, 0))); } },
    12: { executeInstance(interp, e, inst) { inst.visible = true; } },
    13: { executeInstance(interp, e, inst) { inst.visible = false; } },
    16: { executeInstance(interp, e, inst) { inst.ext.wantFocus = true; } },
    17: { executeInstance(interp, e, inst) { inst.ext.enabled = true; } },
    18: { executeInstance(interp, e, inst) { inst.ext.enabled = false; } },
    19: { executeInstance(interp, e, inst) { inst.ext.readOnly = true; } },
    20: { executeInstance(interp, e, inst) { inst.ext.readOnly = false; } },
    21: { executeInstance(interp, e, inst) { inst.ext.modified = true; } },
    22: { executeInstance(interp, e, inst) { inst.ext.modified = false; } },
    23: { executeInstance(interp, e, inst) { inst.ext.limit = Math.max(0, int(interp.expr(e, 0))); } },
    28: { executeInstance(interp, e, inst) { inst.ext.width = int(interp.expr(e, 0)); inst.x2 = inst.x1 + inst.ext.width; } },
    29: { executeInstance(interp, e, inst) { inst.ext.height = int(interp.expr(e, 0)); inst.y2 = inst.y1 + inst.ext.height; } },
    30: { executeInstance(interp, e, inst) { inst.ext.wantBlur = true; } },
    31: { executeInstance(interp, e, inst) { inst.ext.scroll = 'top'; } },
    33: { executeInstance(interp, e, inst) { inst.ext.scroll = 'end'; } },
    35: { executeInstance(interp, e, inst) { inst.ext.newBack = interp.val(e, 0); } }, // background colour (Frikik: empty fields turn red)
  },
  expressions: {
    0: (ev, st, tok, inst) => inst?.ext?.text ?? '',
    1: (ev, st, tok, inst) => (inst?.ext ? selectedText(inst.ext) : ''),
    4: (ev, st, tok, inst) => inst?.ext?.width ?? 0,
    5: (ev, st, tok, inst) => inst?.ext?.height ?? 0,
    6: (ev, st, tok, inst) => { const n = parseFloat(inst?.ext?.text ?? ''); return Number.isFinite(n) ? Math.trunc(n) : 0; },
    7: () => 0,
    8: (ev, st, tok, inst) => (inst?.ext?.text ?? '').split(/\r\n|\r|\n/).length,
  },
};

// ------------------------------------------------------------- kcpop
// action i: buttons = set floor(i / 5), icon = i % 5 (0 none, 1 stop,
// 2 information, 3 exclamation, 4 question); result 1 OK, 2 Cancel, 3 Yes,
// 4 No (conditions 0-3).

const POP_SETS = [
  [['btn.ok', 1]],
  [['btn.ok', 1], ['btn.cancel', 2]],
  [['btn.yes', 3], ['btn.no', 4]],
  [['btn.yes', 3], ['btn.no', 4], ['btn.cancel', 2]],
];

function popAction(index) {
  return {
    execute(interp, e) {
      const inst = interp.getInstances(e)[0];
      if (!inst?.ext) return;
      const set = POP_SETS[Math.floor(index / 5)];
      const s = inst.ext;
      s.result = 0;
      const cancel = set.findIndex(([, code]) => code === 2);
      interp.rt.openPopup({
        title: str(interp.expr(e, 1)),
        text: str(interp.expr(e, 0)),
        buttons: set.map(([key]) => t(key)), // Windows-Standardknöpfe: UI-Sprache
        buttonKeys: set.map(([key]) => key),
        icon: index % 5,
        cancel: cancel >= 0 ? cancel : (set.length === 1 ? 0 : undefined),
        done: (i) => { s.result = set[i]?.[1] ?? 0; },
      });
    },
  };
}

const KcPop = {
  create(inst) { inst.ext = { result: 0, popup: true }; },
  conditions: Object.fromEntries([1, 2, 3, 4].map((code, i) => [i,
    { checkInstance: (interp, e, inst) => inst.ext?.result === code }])),
  actions: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i, popAction(i)])),
  expressions: {},
};

// ------------------------------------------------ kcdialog, gfdialogs
// Message box and asker. Conditions in alphabetical order: 0 abort, 1 cancel,
// 2 ignore, 3 no, 4 OK, 5 retry, 6 yes, 7 a text was entered (derived: KREW
// ends with 6 after "are you sure?" and notes 3 and 6 as the two answers to
// a question; DownCounter compares 7 with a password). Actions of KREW:
// 0 title, 1 text, 3/4 icon, 6 "yes" and "no", 12/13 first or second button
// chosen in advance, 16 show; DownCounter: 21 ask for a text. Buttons of
// other actions are not known (OK).
const DIALOG = (fn) => ({ executeInstance(interp, e, inst) { fn(inst.ext, interp, e, inst); } });
const KcDialog = {
  create(inst) { inst.ext = { title: '', text: '', buttons: [['btn.ok', 4]], icon: 0 }; },
  conditions: {
    ...Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((n) => [n, eventCondition()])),
    7: eventCondition((inst, p, a) => str(a(0)) === p.text),
  },
  actions: {
    0: DIALOG((s, i, e) => { s.title = str(i.expr(e, 0)); }),
    1: DIALOG((s, i, e) => { s.text = str(i.expr(e, 0)); }),
    3: DIALOG((s) => { s.icon = 4; }),
    4: DIALOG((s) => { s.icon = 4; }),
    6: DIALOG((s) => { s.buttons = [['btn.yes', 6], ['btn.no', 3]]; }),
    12: { executeInstance() {} },
    13: { executeInstance() {} },
    16: DIALOG((s, i, e, inst) => {
      const { buttons } = s;
      i.rt.openPopup({
        title: s.title, text: s.text, icon: s.icon,
        buttons: buttons.map(([key]) => t(key)), buttonKeys: buttons.map(([key]) => key),
        cancel: buttons.length === 1 ? 0 : undefined,
        done: (n) => { if (buttons[n]) fireEvent(i.rt, inst, -81 - buttons[n][1]); },
      });
    }),
    21: DIALOG((s, i, e, inst) => i.rt.askText?.(() => s.title || s.text, 40, (text) => fireEvent(i.rt, inst, -88, { text }))),
  },
  expressions: {},
};

// ------------------------------------------------------------- kcwctrl
// The application window. In the browser the canvas is its client area:
// "X/Y size" resizes the canvas (rt.setWindowSize), "Set title" sets the
// page title. Position, z-order, minimise/maximise, focus, flashing and
// desktop attachment have no browser counterpart: they only update the
// state the expressions/conditions report (documented in docs/ENTWICKLUNG.md).

function winState(rt) {
  if (rt.windowState) return rt.windowState;
  const h = rt.game.header || {};
  const w = h.windowWidth || 640;
  const hh = h.windowHeight || 480;
  const sw = globalThis.screen?.width || 1024;
  const sh = globalThis.screen?.height || 768;
  rt.windowState = {
    w, h: hh, x: Math.max(0, Math.round((sw - w) / 2)), y: Math.max(0, Math.round((sh - hh) / 2)),
    title: rt.game.name || '', visible: true, minimized: false, maximized: false, onTop: false, attached: false,
  };
  return rt.windowState;
}

function resize(rt, w, h) {
  const s = winState(rt);
  if (w !== undefined) s.w = Math.max(1, int(w));
  if (h !== undefined) s.h = Math.max(1, int(h));
  rt.setWindowSize?.(s.w, s.h);
}

const W = (fn) => ({ execute(interp, e) { fn(winState(interp.rt), interp, e); } });

const KcWctrl = {
  create(inst, r, rt) { winState(rt); inst.ext = { window: true }; },
  conditions: {
    0: { check: (interp) => winState(interp.rt).minimized },
    1: { check: (interp) => winState(interp.rt).maximized },
    2: { check: (interp) => winState(interp.rt).visible },
    3: { check: () => globalThis.document?.hasFocus?.() ?? true },
    4: { check: () => globalThis.document?.hasFocus?.() ?? true },
    5: { check: (interp) => winState(interp.rt).attached },
  },
  actions: {
    0: W((s, i, e) => { s.x = int(i.expr(e, 0)); }),
    1: W((s, i, e) => { s.y = int(i.expr(e, 0)); }),
    3: W((s, i, e) => resize(i.rt, i.expr(e, 0), undefined)),
    4: W((s, i, e) => resize(i.rt, undefined, i.expr(e, 0))),
    5: W(() => {}),
    6: W(() => {}),
    7: W((s) => { s.onTop = true; }),
    8: W((s) => { s.onTop = false; }),
    9: W((s) => { s.visible = true; }),
    10: W((s) => { s.visible = false; }),
    11: W((s) => { s.minimized = true; s.maximized = false; }),
    12: W((s) => { s.maximized = true; s.minimized = false; }),
    13: W((s) => { s.maximized = false; s.minimized = false; }),
    17: W((s, i, e) => { s.x = int(i.expr(e, 0)); s.y = int(i.expr(e, 1)); }),
    18: W((s, i, e) => {
      s.title = str(i.expr(e, 0));
      if (globalThis.document && i.rt.widgets) globalThis.document.title = s.title;
    }),
    19: W(() => {}), 20: W(() => {}), 21: W(() => {}), 22: W(() => {}), 23: W(() => {}),
    24: W((s) => { s.attached = true; }),
    25: W((s) => { s.attached = false; }),
  },
  expressions: {
    0: (ev) => winState(ev.interp.rt).x,
    1: (ev) => winState(ev.interp.rt).y,
    2: (ev) => winState(ev.interp.rt).w,
    3: (ev) => winState(ev.interp.rt).h,
    4: () => globalThis.screen?.width || 1024,
    5: () => globalThis.screen?.height || 768,
    6: () => 24,
    7: (ev) => winState(ev.interp.rt).w,
    8: (ev) => winState(ev.interp.rt).h,
    9: (ev) => winState(ev.interp.rt).title,
  },
};

// ------------------------------------------------- KcButton HTML look

const RADIO = 2;
const CHECK = 1;
const BITMAP = 3;
const TEXT_BITMAP = 4;

const validImage = (game, h) => h >= 0 && !!game.images?.get?.(h);

// bitmap buttons take the size of their images (anaconda KcButton)
export function buttonImageSize(game, s) {
  if (s.buttonType !== BITMAP) return null;
  const imgs = (s.images || []).filter((h) => validImage(game, h)).map((h) => game.images.get(h));
  if (!imgs.length) return null;
  return { w: Math.max(32, ...imgs.map((i) => i.width)), h: Math.max(32, ...imgs.map((i) => i.height)) };
}

function imageUrl(rt, handle) {
  const cache = (rt.widgetImages ??= new Map());
  if (!cache.has(handle)) cache.set(handle, validImage(rt.game, handle) ? imageCanvas(rt.game, handle)?.toDataURL() ?? null : null);
  return cache.get(handle);
}

export function buttonWidget(inst, rt) {
  if (!rt.widgets) return;
  const s = inst.ext;
  const el = document.createElement('div');
  el.className = `knp-w knp-btn${s.buttonType === RADIO ? ' radio' : s.buttonType === CHECK ? ' check' : ''}${s.buttonType === BITMAP ? ' bitmap' : ''}`;
  setFont(el, s.font);
  el.style.color = cssColor(s.fontColor, '#000');
  if (s.buttonType !== BITMAP && s.buttonType !== RADIO && s.buttonType !== CHECK && !s.flags?.SystemColor) {
    el.style.backgroundColor = cssColor(s.backColor, '#c0c0c0');
  }
  if (s.buttonType === RADIO) { el.style.flexDirection = 'column'; el.style.alignItems = 'stretch'; }
  if (s.tooltip) el.title = s.tooltip;
  rt.widgets.attach(inst, el);
}

export function syncButton(inst, el, host) {
  const s = inst.ext;
  const rt = host.rt;
  const down = !!rt.input.mouseDown?.[0] && !!rt.events?.mouseOver(inst) && !rt.popup;
  const key = `${s.strings.join('\u0001')}|${s.values.join()}|${s.enabled.join()}|${down}`;
  if (el._key === key) return;
  el._key = key;
  const enabled = s.enabled[0] !== false;
  el.classList.toggle('disabled', !enabled);
  if (s.buttonType === RADIO || s.buttonType === CHECK) {
    el.textContent = '';
    const rows = s.buttonType === RADIO ? s.strings : [s.strings[0]];
    rows.forEach((label, i) => {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;flex:1;min-height:0';
      if (s.flags?.TextOnLeft) row.style.flexDirection = 'row-reverse';
      const box = document.createElement('span');
      box.className = 'box';
      box.textContent = s.values[i] ? (s.buttonType === RADIO ? '●' : '✓') : '';
      const t = document.createElement('span');
      t.textContent = systemText(rt.game, label);
      if (s.enabled[i] === false) t.style.color = '#808080';
      row.append(box, t);
      el.appendChild(row);
    });
    return;
  }
  el.classList.toggle('pressed', down && enabled);
  if (s.buttonType === BITMAP || s.buttonType === TEXT_BITMAP) {
    const [normal, pressed, disabled] = s.images || [];
    const pick = !enabled && validImage(rt.game, disabled) ? disabled
      : down && validImage(rt.game, pressed) ? pressed : normal;
    const url = imageUrl(rt, pick);
    if (url) {
      if (s.buttonType === BITMAP) { el.style.backgroundImage = `url(${url})`; el.textContent = ''; return; }
      // picture and text side by side
      const img = document.createElement('img');
      img.src = url;
      img.draggable = false;
      img.style.marginRight = '4px';
      const label = document.createElement('span');
      label.textContent = systemText(rt.game, s.strings[0]);
      el.replaceChildren(img, label);
      return;
    }
  }
  el.textContent = systemText(rt.game, s.strings[0]);
}

// ------------------------------------------------------------- kcriched
// "Rich Edit Object": i16 width, i16 height, u32, … LOGFONT at 280. Action 0
// loads a text or RTF file (shown as plain text). Look and wrapping after the
// original (help of AGwaK Adventures: sunken frame, vertical bar).
const KcRichEdit = {
  create(inst, r, rt) {
    const s = { text: '', modified: false, enabled: true, limit: 0, push: false };
    s.flags = { Multiline: true, VerticalScrollbar: true, '3DLook': true, ReadOnly: true };
    try {
      s.width = r.i16(); s.height = r.i16();
      r.skip(276);
      s.font = { height: r.i32(), width: r.i32() };
      r.skip(8);
      s.font.weight = r.i32();
      s.font.italic = r.byte(); s.font.underline = r.byte();
      r.skip(6);
      s.font.faceName = r.ascii(32).split('\0')[0];
    } catch { s.width ??= 200; s.height ??= 100; }
    makeEdit(inst, s, rt);
  },
  syncWidget: (inst, el, host) => KcEdit.syncWidget(inst, el, host),
  conditions: {},
  actions: {
    0: { executeInstance(interp, e, inst) {
      const file = interp.expr(e, 0);
      let text = interp.rt.vfs.readText(file) ?? '';
      if (/^\{\\rtf/.test(text)) text = parseRtf(text).map((p) => p.runs.map((x) => x.text).join('')).join('\n');
      setEditText(inst.ext, systemText(interp.rt.game, text));
      inst.ext.scroll = 'top';
      inst.ext.selStart = inst.ext.selEnd = 0;
    } },
  },
  expressions: {},
};

// ------------------------------------------------------------- PopupMenu
// EDITDATA: u32, u32 count, per entry u8 depth, u8 separator, u32 id, text.
// Action 9 shows the menu at the mouse, condition 1 = entry (text) chosen
// (level editor of Bibly Revolution).
const PopupMenu = {
  create(inst, r) {
    const items = [];
    const path = [items];
    const labels = [];
    try {
      r.skip(4);
      for (let k = r.u32(); k > 0; k--) {
        const depth = Math.min(r.byte(), path.length - 1), separator = r.byte() === 1;
        r.skip(4);
        const it = { separator, text: r.string(false) };
        if (depth > 0) path[depth] ??= [];
        path.length = depth + 1;
        path[depth].push(it);
        it.children = path[depth + 1] = [];
      }
    } catch { /* short */ }
    const number = (list) => {
      for (const it of list) {
        if (!it.children?.length) delete it.children; else number(it.children);
        if (!it.children && !it.separator) it.n = labels.push(it.text) - 1;
      }
    };
    number(items);
    inst.ext = { items, labels };
  },
  conditions: { 1: eventCondition((inst, p, a) => str(a(0)) === p.text) },
  actions: {
    9: { executeInstance({ rt }, e, inst) {
      const { items, labels } = inst.ext;
      const v = rt.view;
      rt.openPopup({
        menu: items, title: '', text: '', buttons: labels, cancel: -1,
        x: (rt.input.mouseX ?? 0) - (v?.scrollX ?? 0) + (v?.offX ?? 0), y: (rt.input.mouseY ?? 0) - (v?.scrollY ?? 0) + (v?.offY ?? 0),
        done: (i) => { if (labels[i] !== undefined) fireEvent(rt, inst, -82, { text: labels[i] }); },
      });
    } },
  },
  expressions: {},
};

// ----------------------------------------------------------- TreeControl
// EDITDATA: u16 width, u16 height. 16 fills the tree with a folder, 10/11
// show/hide; expression 5 = chosen entry, 0(entry) = its path below the
// folder (level editor of Bibly Revolution: "Level/Homemade/" + path).
const TreeControl = {
  create(inst, r, rt) {
    const s = { lines: [], paths: [], sel: -1, version: 0 };
    try { s.width = r.u16(); s.height = r.u16(); } catch { s.width ??= 150; s.height ??= 150; }
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + s.height;
    if (!rt.widgets) return;
    const el = document.createElement('div');
    el.className = 'knp-w knp-list';
    el.style.whiteSpace = 'pre';
    el.addEventListener('mousedown', (e) => {
      e.stopPropagation();
      const it = e.target.closest?.('.knp-item');
      if (it) { s.sel = +it.dataset.index; s.version++; }
    });
    rt.widgets.attach(inst, el);
  },
  syncWidget(inst, el, host) {
    const s = inst.ext;
    if (el._version !== s.version) { el._version = s.version; renderItems(el, s, host.rt); }
  },
  conditions: {},
  actions: {
    10: { executeInstance(interp, e, inst) { inst.visible = true; } },
    11: { executeInstance(interp, e, inst) { inst.visible = false; } },
    16: { executeInstance(interp, e, inst) {
      const s = inst.ext;
      const { vfs } = interp.rt;
      const root = str(interp.expr(e, 0)).replace(/[\\/]+$/, '');
      s.lines = []; s.paths = []; s.sel = -1;
      const walk = (below, depth) => {
        const add = (name) => { s.lines.push('   '.repeat(depth) + name); s.paths.push(below + name); };
        for (const d of vfs.listDirs(`${root}/${below}*`)) { add(d); if (depth < 8) walk(`${below}${d}/`, depth + 1); }
        for (const f of vfs.list(`${root}/${below}*.*`)) add(f);
      };
      walk('', 0);
      s.version++;
    } },
  },
  expressions: {
    0: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst?.ext?.paths[int(i) - 1] ?? ''; },
    5: (ev, st, tok, inst) => (inst?.ext?.sel ?? -1) + 1,
  },
};

export const CONTROL_EXTENSIONS = {
  kcriched: KcRichEdit,
  popupmenu: PopupMenu,
  treecontrol: TreeControl,
  kclist: KcList,
  kccombo: KcCombo,
  kcedit: KcEdit,
  gfedit: KcEdit, // The Games Factory's builds
  gflist: KcList,
  gfcombo: KcCombo,
  // CragEdit (quikhtml "Main Text Box"): Editierfeld im KCEDIT-Layout
  // (oldext.js gleicht 2 Zusatzbytes aus) mit denselben ACEs wie KCEDIT
  // (Datei laden/speichern,
  // Auswahl ersetzen, Ausschneiden/Kopieren/Einfügen/Löschen/Rückgängig,
  // Ausdruck 1 = Auswahl); erschlossen aus den Menübefehlen von QuickHtml
  cragedit: KcEdit,
  kcpop: KcPop,
  kcwctrl: KcWctrl,
  // Window Object: width and height at once (Final Vision: the window half or whole size)
  kcwnd: { create: KcWctrl.create, conditions: {}, actions: { 12: W((s, i, e) => resize(i.rt, i.expr(e, 0), i.expr(e, 1))) }, expressions: {} },
  kcdialog: KcDialog,
  gfdialogs: KcDialog,
};
