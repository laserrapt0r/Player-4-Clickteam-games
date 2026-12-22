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
import { coreFontCell } from './render.js';

// 3D edges with explicit colours (Windows: shadow #808080, highlight #fff):
// the shades of the CSS keywords inset/outset are up to the browser (Chrome
// and Firefox draw them differently).
const CSS = `
.knp-widgets { position: absolute; left: 0; top: 0; transform-origin: 0 0; pointer-events: none;
  overflow: hidden; font: 11px "MS Sans Serif", "Microsoft Sans Serif", Tahoma, Arial, sans-serif; z-index: 2; }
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
.knp-sb::-webkit-scrollbar { width: 16px; height: 16px; }
.knp-sb::-webkit-scrollbar-track { background: repeating-conic-gradient(#fff 0 25%, #c0c0c0 0 50%) 0 0 / 2px 2px; }
.knp-sb::-webkit-scrollbar-thumb, .knp-sb::-webkit-scrollbar-button { background-color: #c0c0c0; border: 1px solid;
  border-color: #fff #000 #000 #fff; box-shadow: inset -1px -1px #808080; }
.knp-sb::-webkit-scrollbar-button { display: none; width: 16px; height: 16px; background-repeat: no-repeat; background-position: center; }
.knp-sb::-webkit-scrollbar-button:vertical:start:decrement { display: block; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M3 9h8L7 5z'/%3E%3C/svg%3E"); }
.knp-sb::-webkit-scrollbar-button:vertical:end:increment { display: block; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M3 5h8L7 9z'/%3E%3C/svg%3E"); }
.knp-sb::-webkit-scrollbar-button:horizontal:start:decrement { display: block; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M9 3v8L5 7z'/%3E%3C/svg%3E"); }
.knp-sb::-webkit-scrollbar-button:horizontal:end:increment { display: block; background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='14' height='14'%3E%3Cpath d='M5 3v8L9 7z'/%3E%3C/svg%3E"); }
.knp-sb::-webkit-scrollbar-corner { background: #c0c0c0; }
.knp-item { white-space: pre; overflow: hidden; text-overflow: clip; padding: 0 2px; cursor: default; }
.knp-item.sel { background: #000080; color: #fff; }
.knp-edit { padding: 1px 2px; resize: none; outline: none; margin: 0; font: inherit; }
.knp-combo { pointer-events: auto; display: flex; border: 2px solid; border-color: #808080 #fff #fff #808080; background: #fff; outline: none; user-select: none; }
.knp-combo .txt { flex: 1; white-space: pre; overflow: hidden; padding: 1px 2px; }
.knp-combo .arrow { width: 16px; flex: none; background: #c0c0c0; border: 1px solid; border-color: #fff #000 #000 #fff;
  display: flex; align-items: center; justify-content: center; font-size: 8px; }
.knp-combo-list { overflow-y: auto; z-index: 3; user-select: none; }
.knp-msgbox { pointer-events: auto; left: 50%; top: 50%; transform: translate(-50%, -50%); min-width: 180px;
  max-width: 92%; background: #c0c0c0; border: 2px solid; border-color: #fff #808080 #808080 #fff; box-shadow: 1px 1px 0 #000; z-index: 10; }
.knp-msgbox .title { background: #000080; color: #fff; font-weight: bold; padding: 2px 4px; white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; }
.knp-msgbox .body { display: flex; gap: 12px; align-items: flex-start; padding: 12px 12px 8px; }
.knp-msgbox .icon { width: 32px; height: 32px; flex: none; border-radius: 50%; color: #fff; font: bold 22px/32px serif;
  text-align: center; }
.knp-msgbox .icon.i1 { background: #c00000; }
.knp-msgbox .icon.i2 { background: #0000c0; font-style: italic; }
.knp-msgbox .icon.i3 { background: #e0c000; color: #000; border-radius: 0; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
.knp-msgbox .icon.i4 { background: #0000c0; }
.knp-msgbox .text { white-space: pre-wrap; line-height: 1.35; padding-top: 4px; }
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
// Firefox). Windows takes the cell of the face (System: 16 px); for a face
// nothing is known about the nominal cell as in render.js.
export function cssFont(f) {
  if (!f) return '';
  const size = Math.abs(f.height || 0) || 13;
  const face = String(f.faceName || '').replace(/["\\]/g, '');
  const sys = !face || /^system$/i.test(face);
  const bold = f.weight >= 600 || sys;
  const cell = sys ? null : coreFontCell(face, size, bold, !!f.italic);
  const line = sys ? 16 : cell ? cell.ascent + cell.descent : Math.ceil(size * 1.15);
  return `${f.italic ? 'italic ' : ''}${bold ? 'bold ' : ''}${sys ? 13 : size}px/${line}px `
    + `${face && !sys ? `"${face}", ` : ''}"MS Sans Serif", Tahoma, Arial, sans-serif`;
}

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

  // overlay over the canvas, then every control at its instance
  layout() {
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
    if (!this.items.size) return;
    const alive = new Set(this.rt.frameState?.instances || []);
    for (const [inst, el] of this.items) {
      if (!alive.has(inst) || inst.destroying) {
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
  }

  clear() {
    for (const el of this.items.values()) { el._destroy?.(); el.remove(); }
    for (const inst of this.items.keys()) inst.widget = null;
    this.items.clear();
    this.closeDialog();
  }

  // kcpop message box: { title, text, buttons: [label…], icon 0-4 }
  showDialog(spec, onAnswer) {
    this.closeDialog();
    const d = document.createElement('div');
    d.className = 'knp-msgbox';
    d.setAttribute('role', 'alertdialog');
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = (spec.titleKey ? t(spec.titleKey) : spec.title) || ' ';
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
    text.textContent = spec.text;
    body.appendChild(text);
    const row = document.createElement('div');
    row.className = 'buttons';
    const buttons = spec.buttons.map((label, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = spec.buttonKeys?.[i] ? t(spec.buttonKeys[i]) : label;
      b.addEventListener('click', (e) => { e.stopPropagation(); onAnswer(i); });
      row.appendChild(b);
      return b;
    });
    d.append(title, body, row);
    // keys stay in the dialog: Enter = focused button, arrows/Tab move
    d.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const at = buttons.indexOf(document.activeElement);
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
    // standard buttons / own titles follow a language change while open
    this.dialogLang = onLangChange(() => {
      if (spec.titleKey) title.textContent = t(spec.titleKey);
      buttons.forEach((b, i) => { if (spec.buttonKeys?.[i]) b.textContent = t(spec.buttonKeys[i]); });
    });
    buttons[0]?.focus({ preventScroll: true });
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
      const { label, span } = menuLabel(it.text);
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
      const { label, span, accel } = menuLabel(it.text);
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
