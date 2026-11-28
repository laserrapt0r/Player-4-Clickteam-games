// kcdraw (drawing surface) and KCNETSCP (Netscape remote control). Neither
// has a reference implementation; the tables cover what the corpus uses
// and were derived from parameters and context:
//
// kcdraw (tgf/tgfcnc/lines, MMF 1.x "Draw object", EDITDATA i16 width,
// i16 height, background colour, u16 flags): action 12 (COLOUR) = pen
// colour, 17 (no parameter, every 5 minutes) = clear, 40 (x, y) = line from
// the last point to (x, y) (the first call only sets the start point);
// coordinates relative to the object. Drawn with 1-pixel lines like a GDI
// pen, as an offscreen canvas painted at the object (Runtime.drawExtensions).
//
// KCNETSCP (tgf nepro, quikhtml, tank): condition 0 "Netscape present?"
// (true: the browser), 1 "Netscape running?" (a page was opened); action 0
// open a URL (new window), 2 open in the running window, 4 bring it to the
// front. URLs that are files of the virtual file system (C:\GAME\x.htm)
// open as blob URLs. window.open needs the user's click shortly before
// (a button event); when the browser blocks it, it is only logged. Under the
// test hook (index.html?game=…, sweeps) nothing is opened.

import { t } from '../i18n.js';

const int = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };

// ------------------------------------------------------------- kcdraw

const KcDraw = {
  create(inst, r, rt) {
    const s = { pen: { r: 0, g: 0, b: 0 }, last: null, segments: 0, pixels: 0 };
    try {
      s.width = r.i16();
      s.height = r.i16();
      s.back = r.color();
      s.flags = r.remaining() >= 2 ? r.u16() : 0;
    } catch {
      s.width ??= 320; s.height ??= 200;
    }
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + s.height;
    if (rt.widgets && typeof document !== 'undefined') {
      s.surface = document.createElement('canvas');
      s.surface.width = Math.max(1, s.width);
      s.surface.height = Math.max(1, s.height);
      s.ctx = s.surface.getContext('2d');
    }
  },
  conditions: {},
  actions: {
    12: {
      executeInstance(interp, e, inst) {
        const c = e.params[0]?.value;
        if (c && typeof c === 'object') inst.ext.pen = { r: c.r | 0, g: c.g | 0, b: c.b | 0 };
        else if (c !== undefined) { const v = int(interp.expr(e, 0)); inst.ext.pen = { r: v & 255, g: (v >> 8) & 255, b: (v >> 16) & 255 }; }
      },
    },
    17: {
      executeInstance(interp, e, inst) {
        const s = inst.ext;
        s.ctx?.clearRect(0, 0, s.surface.width, s.surface.height);
        s.last = null;
        s.cleared = (s.cleared ?? 0) + 1;
      },
    },
    40: {
      executeInstance(interp, e, inst) {
        const s = inst.ext;
        const x = int(interp.expr(e, 0)) - Math.round(inst.x1);
        const y = int(interp.expr(e, 1)) - Math.round(inst.y1);
        if (s.last) line(s, s.last[0], s.last[1], x, y);
        s.last = [x, y];
      },
    },
  },
  expressions: {},
};

// Bresenham, end point excluded like GDI LineTo
function line(s, x0, y0, x1, y1) {
  s.segments++;
  const ctx = s.ctx;
  if (ctx) ctx.fillStyle = `rgb(${s.pen.r},${s.pen.g},${s.pen.b})`;
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0;
  let y = y0;
  for (let n = 0; n < 10000 && (x !== x1 || y !== y1); n++) {
    ctx?.fillRect(x, y, 1, 1);
    s.pixels++;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
}

// ------------------------------------------------------------- KCNETSCP

const MIME = { htm: 'text/html', html: 'text/html', txt: 'text/plain', gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

function openUrl(rt, inst, url, reuse) {
  const s = inst.ext;
  const target = String(url ?? '').trim();
  s.url = target;
  s.opened = true;
  if (!rt.widgets || typeof window === 'undefined') return;
  let href = target;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(target) && !/^mailto:/i.test(target)) {
    const data = rt.vfs.read(target);
    if (!data) { rt.log?.(t('rt.netMissing', { file: target })); return; }
    const ext = target.split('.').pop().toLowerCase();
    if (s.blobUrl) URL.revokeObjectURL(s.blobUrl);
    s.blobUrl = URL.createObjectURL(new Blob([data], { type: MIME[ext] || 'application/octet-stream' }));
    href = s.blobUrl;
  }
  // automated runs (test hook index.html?game=…) open no windows and make
  // no requests to the internet
  if (/[?&]game=/.test(window.location?.search || '')) { rt.log?.(t('rt.netTestHook', { file: target })); return; }
  let win = null;
  try { win = window.open(href, 'knp-netscape'); } catch { /* blocked */ }
  if (win) s.win = win;
  else rt.log?.(t('rt.netBlocked', { file: target }));
}

const KcNetscp = {
  create(inst) { inst.ext = { url: '', opened: false }; },
  conditions: {
    0: { checkInstance: () => true },
    1: { checkInstance: (interp, e, inst) => !!inst.ext?.opened && !(inst.ext.win && inst.ext.win.closed) },
  },
  actions: {
    0: { executeInstance(interp, e, inst) { openUrl(interp.rt, inst, interp.expr(e, 0), false); } },
    2: { executeInstance(interp, e, inst) { openUrl(interp.rt, inst, interp.expr(e, 0), true); } },
    4: { executeInstance(interp, e, inst) { try { inst.ext.win?.focus(); } catch { /* closed */ } } },
  },
  expressions: {},
};

export const MISC_EXTENSIONS = {
  kcdraw: KcDraw,
  kcnetscp: KcNetscp,
};
