// Unteranwendung (Sub-Application-Objekt, Typ 9): ein zweites Spiel, das
// im Rechteck des Objekts läuft (anaconda objects/subapplication.py,
// actions/conditions/expressions subapplication.py).
//
// Im Korpus (pc-arcade, ucp, miniview; Click & Create/MMF 1.x) verweist das
// Objekt auf eine .ccn-Datei: Objektdaten u32 0, u32 Optionen, Dateiname
// (Pfad vom Rechner des Autors, z. B. "C:\IMSI\…\pc arcade\data.ccn",
// "Z:\cart.ccn"). Die Programme kopieren das gewählte Spiel per kcfile
// unter diesen Namen und wechseln dann in den Frame mit der Unteranwendung.
// Gesucht wird der Pfad im virtuellen Dateisystem, sonst der Dateiname im
// Spielordner (VirtualFS.find). Interne Frames derselben Anwendung (Option
// 0x4000, MMF 1.x und Fusion 2) laufen ebenso.
//
// Die Unteranwendung ist ein eigener RuntimeCore mit eigenem Canvas in
// Objektgröße; sie tickt im Update-Schritt des Elternspiels, teilt dessen
// Tastatur, bekommt die Maus relativ zum Objekt (Klicks nur innerhalb) und
// nutzt dasselbe virtuelle Dateisystem. Telemetrie (Frames, Ende) bleibt
// beim Elternspiel.

import { ByteReader } from '../format/bytereader.js';
import { openExe } from '../format/exe.js';
import { GameData } from '../format/gamedata.js';
import { LOADERS } from '../format/loaders/index.js';
import { loadOldGame, oldFormatKind } from '../format/oldgame.js';
import { telemetry } from './telemetry.js';
import { t as tr } from '../i18n.js';

// Spieldaten aus Dateibytes (.exe, .ccn, .gam, .cca); wirft bei Fremddaten
export function parseGameBytes(u8) {
  const old = oldFormatKind(u8);
  if (old === 'tgf' || old === 'mmf1') return loadOldGame(u8, old);
  if (old) throw new Error(tr('rt.subFormat', { format: old }));
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  const reader = magic === 'PAME' || magic === 'PAMU' ? new ByteReader(u8) : openExe(u8).reader;
  const gd = new GameData();
  gd.read(reader, { loaders: LOADERS });
  if (!gd.frames.length) throw new Error(tr('err.noFrames'));
  return gd;
}

// Dateiname aus den Objektdaten: nach u32 0 und u32 Optionen
export function subAppFileName(sa) {
  const d = sa?.raw;
  if (!d || d.length < 9) return sa?.name ?? '';
  let s = '';
  for (let i = 8; i < d.length && d[i]; i++) s += String.fromCharCode(d[i]);
  return s;
}

// Eingabe der Unteranwendung: Tastatur des Elternspiels, Maus relativ zum
// Objekt; das Tick-Ende (Loslassen der Flanken) macht das Elternspiel
function childInput(parent, inst, sub) {
  const inside = () => {
    const x = parent.mouseX - inst.x1, y = parent.mouseY - inst.y1;
    return x >= 0 && y >= 0 && x < inst.x2 - inst.x1 && y < inst.y2 - inst.y1;
  };
  const toSub = (x, y) => {
    const v = sub.rt?.view;
    return [x - inst.x1 - (v?.offX ?? 0) + (v?.scrollX ?? 0), y - inst.y1 - (v?.offY ?? 0) + (v?.scrollY ?? 0)];
  };
  return new Proxy(parent, {
    get(target, key) {
      if (key === 'mouseX') return toSub(target.mouseX, target.mouseY)[0];
      if (key === 'mouseY') return toSub(target.mouseX, target.mouseY)[1];
      if (key === 'mouseClicked' || key === 'mouseDown' || key === 'mouseReleased') {
        const v = target[key];
        return inside() ? v : (Array.isArray(v) ? v.map(() => false) : v && typeof v === 'object' ? {} : false);
      }
      if (key === 'endTick' || key === 'detach') return () => {};
      const v = target[key];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

const INTERNAL = 0x4000;

// start frame and options: read by the Fusion loader, in MMF 1.x at the
// start of the raw data (u16 version, u16 start frame, u32 options, name)
function subAppHead(sa) {
  const raw = sa.raw;
  if (sa.startFrame !== undefined || !raw || raw.length < 8) return { startFrame: sa.startFrame | 0, options: sa.options | 0 };
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  return { startFrame: v.getUint16(2, true), options: v.getUint32(4, true) };
}

class SubApp {
  constructor(rt, inst, sa) {
    this.parent = rt;
    this.inst = inst;
    this.width = Math.max(1, sa.width | 0);
    this.height = Math.max(1, sa.height | 0);
    this.file = subAppFileName(sa);
    const head = subAppHead(sa);
    this.startFrame = Math.max(0, head.startFrame);
    this.options = head.options;
    this.rt = null;
    this.finished = false;
    this.paused = false;
    this.lastFrame = -1;
    this.load();
  }

  load() {
    const rt = this.parent;
    let hit = this.file ? rt.vfs?.find(this.file) : null;
    // frame of the same application (option "internal"); the frame the object
    // stands on cannot contain itself
    const internal = !this.file && (this.options & INTERNAL) !== 0 && this.startFrame < rt.game.frames.length
      && this.startFrame !== rt.frameIndex && !rt.isSub;
    if (internal) hit = { name: rt.game.name || tr('rt.subNoFile') };
    if (!hit) {
      rt.log?.(tr('rt.subNotFound', { file: this.file || tr('rt.subNoFile') }));
      telemetry.note('subapp', { file: this.file, loaded: false });
      this.finished = true;
      return;
    }
    let game;
    // (its own object: the images can depend on the frame shown)
    try { game = internal ? Object.assign(Object.create(Object.getPrototypeOf(rt.game)), rt.game) : parseGameBytes(hit.data); } catch (e) {
      rt.log?.(tr('rt.subError', { name: hit.name, detail: e.message }));
      this.finished = true;
      return;
    }
    game.externalFiles = rt.game.externalFiles;
    const Core = rt.constructor.Core; // RuntimeCore (runtime.js; kein Import wegen Zyklus)
    const sub = new Core(game, {
      input: childInput(rt.input, this.inst, this),
      audio: rt.createChildAudio?.(game) ?? rt.audio,
      log: (m) => rt.log?.(`[${hit.name.split('/').pop()}] ${m}`),
    });
    sub.isSub = true;
    sub.menu = new rt.menu.constructor(null); // Unteranwendungen haben keine Menüleiste
    sub.vfs = rt.vfs;
    sub.parentApp = this;
    sub.measureText = (t, spec) => rt.measureText(t, spec);
    if (typeof document !== 'undefined' && rt.canvas) {
      sub.canvas = document.createElement('canvas');
      sub.canvas.width = this.width;
      sub.canvas.height = this.height;
      sub.ctx = sub.canvas.getContext('2d');
    } else {
      sub.canvas = { width: this.width, height: this.height };
    }
    this.rt = sub;
    this.game = game;
    this.name = hit.name;
    rt.log?.(tr('rt.subStarted', { name: hit.name, game: game.name, n: game.frames.length }));
    telemetry.note('subapp', { file: hit.name, game: game.name, loaded: true });
    this.restart();
  }

  restart() {
    if (!this.rt) return;
    this.finished = false;
    // nach stop() (EndSubApplication) ist der eigene Ton freigegeben
    if (this.rt.audio?.disposed && this.rt.audio !== this.parent.audio) {
      this.rt.audio = this.parent.createChildAudio?.(this.game) ?? this.parent.audio;
    }
    // buttons, lists, edits: a layer of their own (gone after stop())
    const host = this.parent.widgets;
    if (host?.forSubApp && !this.rt.widgets?.root.isConnected) this.rt.widgets = host.forSubApp(this.rt, this.inst);
    this.rt.ended = false;
    this.rt.endOfAppDone = false;
    this.rt.resetPlayers?.();
    this.rt.resetGlobals?.();
    this.share();
    this.rt.startFrame(Math.min(this.startFrame, this.game.frames.length - 1));
  }

  // options "share global values", "share lives", "share scores"
  share() {
    const from = this.parent, to = this.rt;
    if (this.options & 1) { to.globalValues = from.globalValues; to.globalStrings = from.globalStrings; }
    for (const [bit, key] of [[2, 'lives'], [4, 'score']]) {
      if (!(this.options & bit)) continue;
      to.players.forEach((p, i) => Object.defineProperty(p, key, {
        configurable: true, enumerable: true, get: () => from.players[i][key], set: (v) => { from.players[i][key] = v; },
      }));
    }
  }

  setFrame(index) {
    if (!this.rt || this.finished) return;
    this.rt.jumpToFrame(index);
  }

  update() {
    const sub = this.rt;
    if (!sub || this.finished || this.paused) return;
    if (sub.audio !== this.parent.audio && sub.audio.muted !== this.parent.audio.muted) sub.audio.setMuted?.(this.parent.audio.muted);
    if (sub.running) sub.safeTick();
    if (sub.ended || !sub.running) { this.finished = true; sub.widgets?.clear(); return; }
    sub.widgets?.layout();
  }

  // Anzahl verschiedener Farben im Bild der Unteranwendung (Test-Nachweis,
  // dass sie zeichnet); ohne Canvas -1
  colors() {
    const ctx = this.rt?.ctx;
    if (!ctx) return -1;
    try {
      this.render();
      const d = ctx.getImageData(0, 0, this.width, this.height).data;
      const set = new Set();
      for (let i = 0; i < d.length; i += 4 * 7) set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      return set.size;
    } catch { return -1; }
  }

  render() {
    const sub = this.rt;
    if (!sub?.ctx || !sub.frameState) return null;
    sub.render?.() ?? this.parent.renderChild?.(sub);
    return sub.canvas;
  }

  stop() {
    if (!this.rt) return;
    if (!this.finished) telemetry.note('subapp-end', { file: this.name, game: this.game?.name, ticks: this.rt.tickCount, frame: this.rt.frameIndex, colors: this.colors() });
    // eigener Ton (createChildAudio): ganz freigeben, sonst bleiben seine
    // window-Listener (Gesten) und der statechange-Listener am geteilten
    // AudioContext nach jedem Framewechsel stehen
    const audio = this.rt.audio;
    try {
      if (audio && audio !== this.parent.audio && audio.dispose) audio.dispose();
      else audio?.stopAll?.();
    } catch { /* noop */ }
    this.rt.widgets?.destroy();
    this.rt.running = false;
    this.rt.ended = true;
    this.finished = true;
  }
}

// Definition wie bei Erweiterungen (update/destroy), angehängt von
// FrameState.createInstance für Objekttyp 9
export const SUBAPP_DEF = {
  update(inst) { inst.ext?.subApp?.update(); },
  destroy(inst) { inst.ext?.subApp?.stop(); },
};

export function initSubApplication(rt, inst) {
  const sa = inst.item.properties?.subApplication || {};
  inst.ext = { width: sa.width | 0, height: sa.height | 0 };
  inst.x2 = inst.x1 + (sa.width | 0);
  inst.y2 = inst.y1 + (sa.height | 0);
  inst.extDef = SUBAPP_DEF;
  inst.ext.subApp = new SubApp(rt, inst, sa);
}

const app = (inst) => inst?.ext?.subApp ?? null;

// Aktionen/Bedingungen/Ausdrücke (Namen aus eventnames.js, Objekttyp 9)
export const SUBAPP_ACTIONS = {
  RestartSubApplication: { executeInstance: (interp, e, inst) => app(inst)?.restart() },
  RestartSubApplicationFrame: { executeInstance: (interp, e, inst) => { const a = app(inst); if (a?.rt) a.setFrame(a.rt.frameIndex); } },
  NextSubApplicationFrame: { executeInstance: (interp, e, inst) => { const a = app(inst); if (a?.rt) a.setFrame(a.rt.frameIndex + 1); } },
  PreviousSubApplicationFrame: { executeInstance: (interp, e, inst) => { const a = app(inst); if (a?.rt) a.setFrame(Math.max(0, a.rt.frameIndex - 1)); } },
  JumpSubApplicationFrame: { executeInstance: (interp, e, inst) => app(inst)?.setFrame(Math.max(0, interp.expr(e, 0) - 1)) },
  LoadApplication: {
    executeInstance(interp, e, inst) {
      const a = app(inst);
      if (!a) return;
      a.stop();
      a.file = String(interp.expr(e, 0));
      a.startFrame = 0;
      a.rt = null;
      a.finished = false;
      a.load();
    },
  },
  EndSubApplication: { executeInstance: (interp, e, inst) => app(inst)?.stop() },
  PauseSubApplication: { executeInstance: (interp, e, inst) => { const a = app(inst); if (a) a.paused = true; } },
  ResumeSubApplication: { executeInstance: (interp, e, inst) => { const a = app(inst); if (a) a.paused = false; } },
  ShowSubApplication: { executeInstance: (interp, e, inst) => { inst.visible = true; } },
  HideSubApplication: { executeInstance: (interp, e, inst) => { inst.visible = false; } },
  SetSubApplicationGlobalValue: {
    executeInstance(interp, e, inst) { const r = app(inst)?.rt; if (r) r.globalValues[interp.expr(e, 0) - 1] = interp.expr(e, 1); },
  },
  SetSubApplicationGlobalString: {
    executeInstance(interp, e, inst) { const r = app(inst)?.rt; if (r) r.globalStrings[interp.expr(e, 0) - 1] = String(interp.expr(e, 1)); },
  },
};

export const SUBAPP_CONDITIONS = {
  SubApplicationFinished: { checkInstance: (interp, e, inst) => !!app(inst)?.finished },
  SubApplicationPaused: { checkInstance: (interp, e, inst) => !!app(inst)?.paused },
  SubApplicationVisible: { checkInstance: (interp, e, inst) => inst.visible },
  SubApplicationFrameChanged: {
    checkInstance(interp, e, inst) {
      const a = app(inst);
      if (!a?.rt) return false;
      const was = (e.state.frames ??= new Map()).get(inst);
      e.state.frames.set(inst, a.rt.frameIndex);
      return was !== a.rt.frameIndex;
    },
  },
};

export const SUBAPP_EXPRESSIONS = {
  SubApplicationFrameNumber: (ev, st, tok) => (app(ev.inst(tok))?.rt?.frameIndex ?? -1) + 1,
  SubApplicationGlobalValue: (ev, st, tok) => { const [i] = ev.args(st, 1); return app(ev.inst(tok))?.rt?.globalValues[i - 1] ?? 0; },
  SubApplicationGlobalString: (ev, st, tok) => { const [i] = ev.args(st, 1); return app(ev.inst(tok))?.rt?.globalStrings[i - 1] ?? ''; },
};
