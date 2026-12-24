// Erweiterungen der Anwendungsprogramme im Korpus (TGF/Click & Create,
// MMF 1.x): kctitle, kcshare, kcprint, KCMIXER, KCVFW,
// kcdirect, INIPLUS ("Ini Plus"). Nur kcdirect hat eine Referenz (anaconda
// extensions/kcdirect.py); alles andere ist aus Objektdaten und Verwendung
// erschlossen (Belege je Erweiterung). ACE-Indizes erweiterungslokal wie in
// extensions.js (Aktion 80 -> 0, Bedingung -81 -> 0, Ausdruck 80 -> 0).

import { profileInt } from './vfs.js';
import { decodeAvi } from './avi.js';
import { telemetry } from './telemetry.js';
import { t } from '../i18n.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const int = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const testHook = () => typeof window !== 'undefined' && /[?&]game=/.test(window.location?.search || '');

// ------------------------------------------------------------- kctitle
// "Titlebar object" (wavedit): Aktion 0 (Text) = Fenstertitel, z. B.
// "Cellosoft Wave Editor 1.0 [blank.wav]" nach dem Öffnen einer Datei ->
// Seitentitel (wie kcwctrl). EDITDATA (10 Bytes) ohne Inhalt.
const KcTitle = {
  create(inst) { inst.ext = { title: '' }; },
  conditions: {},
  actions: {
    0: {
      executeInstance(interp, e, inst) {
        inst.ext.title = str(interp.expr(e, 0));
        interp.rt.windowTitle = inst.ext.title;
        if (globalThis.document && interp.rt.widgets) globalThis.document.title = inst.ext.title;
      },
    },
  },
  expressions: {},
};

// ------------------------------------------------- kcshare
// "Shared Data" (miniview, kcshare) wird im Korpus angelegt, aber von keinem
// Ereignis benutzt: unsichtbares Objekt ohne Wirkung. ACEs sind unbekannt
// und werden als fehlend gemeldet, falls ein Spiel sie doch benutzt. ("String
// object" und KCPICT: ext-data.js, ext-draw.js.)
const Inert = { create(inst) { inst.ext = { inert: true }; inst.visible = false; }, conditions: {}, actions: {}, expressions: {} };

// ------------------------------------------------------------- kcprint
// Drucken (quikhtml): Aktion 4 (ohne Parameter) aus "Printer Setup...",
// Aktion 11 (Dateiname) aus "Print" nach dem Speichern der Seite nach
// …\temp\quick.htm. Im Browser: die Datei (HTML/Text) in einem
// unsichtbaren Rahmen öffnen und window.print() aufrufen; unter dem
// Test-Hook nur protokollieren. Druckeinrichtung hat kein Gegenstück.
const KcPrint = {
  create(inst) { inst.ext = { printed: [] }; },
  conditions: {},
  actions: {
    4: { executeInstance(interp) { interp.rt.log?.(t('rt.printSetup')); } },
    11: { executeInstance(interp, e, inst) { printFile(interp.rt, inst, str(interp.expr(e, 0))); } },
  },
  expressions: {},
};

function printFile(rt, inst, file) {
  const data = rt.vfs.read(file) ?? rt.vfs.find(file)?.data ?? null;
  inst.ext.printed.push({ file, found: !!data });
  telemetry.note('print', { file, found: !!data });
  if (!data) { rt.log?.(t('rt.printMissing', { file })); return; }
  if (!rt.widgets || typeof document === 'undefined' || testHook()) { rt.log?.(t('rt.printTest', { file, n: data.length }) + (testHook() ? t('rt.printTestHook') : '')); return; }
  const html = /\.html?$/i.test(file);
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  frame.src = URL.createObjectURL(new Blob([data], { type: html ? 'text/html' : 'text/plain' }));
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) { rt.log?.(t('rt.printError', { detail: e.message })); }
    setTimeout(() => { URL.revokeObjectURL(frame.src); frame.remove(); }, 60000);
  };
  document.body.appendChild(frame);
}

// ------------------------------------------------------------- KCMIXER
// Lautstärkeregler (sf2, Gruppe "Mixer Stuff"): Menü "Play Sounds"/"Stop
// Sounds" setzen Aktion 0 auf 75/0, die Musik-Einträge Aktion 3 auf 75/0
// (erschlossen: 0 = Wave-, 3 = MIDI-Lautstärke, 0–100). Wirkt als Faktor
// auf die Sample- bzw. Musikschiene der Audio-Engine.
const KcMixer = {
  create(inst) { inst.ext = { wave: 100, midi: 100, more: [100, 100] }; },
  conditions: {},
  actions: {
    0: { executeInstance(interp, e, inst) { inst.ext.wave = clampVol(interp.expr(e, 0)); interp.rt.audio.setMixerVolume?.('wave', inst.ext.wave); } },
    3: { executeInstance(interp, e, inst) { inst.ext.midi = clampVol(interp.expr(e, 0)); interp.rt.audio.setMixerVolume?.('midi', inst.ext.midi); } },
    // two more volumes, read back and lowered together (Spiderhead); which
    // devices they belong to is not known: kept, not applied
    1: { executeInstance(interp, e, inst) { inst.ext.more[0] = clampVol(interp.expr(e, 0)); } },
    2: { executeInstance(interp, e, inst) { inst.ext.more[1] = clampVol(interp.expr(e, 0)); } },
  },
  expressions: { 1: (ev, st, tok, inst) => inst?.ext?.more[0] ?? 0, 2: (ev, st, tok, inst) => inst?.ext?.more[1] ?? 0 },
};
const clampVol = (v) => Math.max(0, Math.min(100, int(v)));

// ------------------------------------------------------------- KCVFW
// Video für Windows (pdo): Aktion 0 = abspielen, 1 = beenden, Bedingung 1
// (polled) = "Video beendet/läuft nicht" (erschlossen: Frame 1 spielt beim
// Start ab und beendet nach 8 s, wenn die Bedingung gilt; Frame 2 startet
// die vier Eckvideos neu, sobald sie gilt). EDITDATA: u32 0, u32 1,
// u16 0, i16 Breite, i16 Höhe, Laufwerk und Pfad (":" + "\e3dmov\E3D1.avi";
// die Datei liegt im Installer unter e3dmov\); MMF 1.x: u32 0, Breite, Höhe,
// u16 Optionen, Pfad in einem Stück.
// AVI mit Cinepak (avi.js) wird im Player selbst dekodiert und auf die
// Objektgröße gezeichnet; andere Codecs/fehlende Dateien werden übersprungen
// (Protokoll), das Video gilt dann sofort als beendet.
const KcVfw = {
  create(inst, r, rt) {
    const s = { file: '', width: 0, height: 0, playing: false, frame: 0, video: null, tried: false, skipped: false, plays: 0 };
    try {
      const early = rt.game.isOld === 'tgf' || rt.game.isOld === 'cnc';
      r.skip(early ? 10 : 4); s.width = r.i16(); s.height = r.i16();
      if (!early) r.u16(); // Optionen
      // Laufwerk und Pfad als getrennte C-Strings (":", "\e3dmov\E3D1.avi")
      s.file = r.ascii();
      if (/^[a-z]?:$/i.test(s.file) && r.remaining() > 0) s.file += r.ascii();
    } catch { /* kurz */ }
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + s.height;
    // MMF 1.x: starts by itself (entrancegat, Macabre and JonnyRPG have no
    // action for it and only wait for the end)
    if (rt.game.isOld === 'mmf1') playVideo(rt, inst);
  },
  update(inst, rt) {
    const s = inst.ext;
    if (!s.playing || !s.video) return;
    const f = Math.floor(((rt.tickCount - s.start) * s.video.fps) / (rt.frameRate || 50));
    if (f >= s.video.count) { s.playing = false; s.frame = s.video.count - 1; return; }
    if (f !== s.frame) { s.frame = f; s.dirty = true; }
  },
  conditions: {
    1: { checkInstance: (interp, e, inst) => !inst.ext?.playing },
  },
  actions: {
    0: { executeInstance(interp, e, inst) { playVideo(interp.rt, inst); } },
    1: { executeInstance(interp, e, inst) { inst.ext.playing = false; } },
  },
  expressions: {},
};

function playVideo(rt, inst) {
  const s = inst.ext;
  if (!s.tried) {
    s.tried = true;
    const hit = s.file ? rt.vfs.find(s.file) : null;
    if (!hit) s.skipped = t('rt.fileNotInFolder', { file: s.file });
    else {
      try { s.video = decodeAvi(hit.data); } catch (e) { s.skipped = `${s.file}: ${e.message}`; }
    }
    if (s.skipped) rt.log?.(t('rt.videoSkipped', { reason: s.skipped }));
    else rt.log?.(t('rt.video', { file: s.file, w: s.video.width, h: s.video.height, n: s.video.count, fps: +s.video.fps.toFixed(2) }));
    telemetry.note('video', { file: s.file, decoded: !s.skipped, frames: s.video?.count ?? 0 });
  }
  if (s.playing) return; // läuft schon (MCI: "play" setzt nicht zurück)
  s.plays++;
  if (!s.video) { s.playing = false; return; }
  s.playing = true;
  s.start = rt.tickCount;
  s.frame = 0;
  s.dirty = true;
}

// Bild des Videos als Canvas (Runtime.drawExtensions)
export function videoCanvas(inst) {
  const s = inst.ext;
  if (!s?.video || typeof document === 'undefined') return null;
  if (!s.canvas) {
    s.canvas = document.createElement('canvas');
    s.canvas.width = s.video.width;
    s.canvas.height = s.video.height;
    s.ctx2 = s.canvas.getContext('2d');
    s.dirty = true;
  }
  if (s.dirty) {
    s.dirty = false;
    const px = s.video.frame(Math.max(0, s.frame));
    if (px) s.ctx2.putImageData(new ImageData(px, s.video.width, s.video.height), 0, 0);
  }
  return s.canvas;
}

// ------------------------------------------------------------- kcdirect
// "Direction Calculator" (anaconda kcdirect.py; wipeem: Aktion 1 dreht
// "Willy", Aktion 2 dreht ein Objekt zu einem Punkt relativ zu sich).
// Abweichung von anaconda: der Punkt wird relativ zum jeweiligen Objekt
// gerechnet (anaconda setzt versehentlich dy = y des Objekts). Aktion 3
// addiert zur Bewegung des Objekts eine Geschwindigkeit in der mit Aktion 4
// gesetzten Richtung.
const turnToward = (direction, goal, maxStep) => {
  goal = ((goal % 32) + 32) % 32;
  let cc = goal - direction; if (cc < 0) cc += 32;
  let cl = direction - goal; if (cl < 0) cl += 32;
  let angle = Math.min(cc < cl ? cc : cl, maxStep);
  if (cl < cc) angle = -angle;
  let d = direction + angle;
  if (d >= 32) d -= 32;
  if (d <= -1) d += 32;
  return d;
};
const dirOf = (dx, dy) => {
  let a = Math.atan2(-dy, dx);
  if (a < 0) a += 2 * Math.PI;
  return Math.floor((a * 32) / (2 * Math.PI) + 0.5) % 32;
};
const round = (v) => Math.trunc(v + (v < 0 ? -0.5 : 0.5));
function setDir(inst, d) {
  d = ((Math.round(d) % 32) + 32) % 32;
  if (inst.movement?.setDirection) inst.movement.setDirection(d); else inst.setDirection(d, false);
}

const KcDirect = {
  create(inst) { inst.ext = { angleToTurn: 1, dirToAdd: 16 }; },
  conditions: {},
  actions: {
    0: { executeInstance(interp, e, inst) { inst.ext.angleToTurn = int(interp.expr(e, 0)); } },
    1: {
      executeInstance(interp, e, inst) {
        const goal = int(interp.expr(e, 0));
        for (const o of interp.getInstances(e, e.params[1]?.value?.objectInfo)) setDir(o, turnToward(o.direction, goal, inst.ext.angleToTurn));
      },
    },
    2: {
      executeInstance(interp, e, inst) {
        const oi = e.params[0]?.value?.objectInfo;
        const all = interp.getInstances(e, oi);
        for (const o of all) {
          interp.selectFor(e, [o], oi);
          const p = interp.positions(e, e.params[1]?.value)[0];
          if (!p) continue;
          setDir(o, turnToward(o.direction, dirOf(p.x - o.x, p.y - o.y), inst.ext.angleToTurn));
        }
        interp.selectFor(e, all, oi);
      },
    },
    3: {
      executeInstance(interp, e, inst) {
        const add = int(interp.expr(e, 0)), turn = Math.PI / 16;
        for (const o of interp.getInstances(e, e.params[1]?.value?.objectInfo)) {
          const speed = o.movement?.speed ?? 0;
          const x = speed * Math.cos(o.direction * turn) + add * Math.cos(inst.ext.dirToAdd * turn);
          const y = -speed * Math.sin(o.direction * turn) - add * Math.sin(inst.ext.dirToAdd * turn);
          const v = round(Math.hypot(x, y));
          if (v) setDir(o, dirOf(x, y));
          o.movement?.setSpeed?.(v);
        }
      },
    },
    4: { executeInstance(interp, e, inst) { inst.ext.dirToAdd = ((int(interp.expr(e, 0)) % 32) + 32) % 32; } },
  },
  expressions: {
    0: (ev, st) => { const [x, y] = ev.args(st, 2).map(int); return dirOf(x, y); },
    1: (ev, st) => { const [x, y] = ev.args(st, 2).map(int); return round(Math.sqrt(x * x + y * y)); },
    2: (ev, st) => { const [d, s] = ev.args(st, 2).map(int); return round(s * Math.cos((((d % 32) + 32) % 32) * 2 * Math.PI / 32)); },
    3: (ev, st) => { const [d, s] = ev.args(st, 2).map(int); return round(s * Math.sin((((d % 32) + 32) % 32) * 2 * Math.PI / 32)); },
    4: (ev, st, tok, inst) => { const [d, g] = ev.args(st, 2).map(int); return turnToward(d, g, inst?.ext?.angleToTurn ?? 1); },
  },
};

// ------------------------------------------------------------- INIPLUS
// "Ini Plus" (wipeem, scombat; CnC-Erweiterung, nicht das spätere INI++).
// Erschlossen: Aktionen 0 Gruppe, 1 Eintrag, 2 Wert (Zahl), 5 Text (wie
// KCINI); Ausdrücke 0 Wert, 1 Text des aktuellen Eintrags, 2 Wert aus
// (Gruppe, Eintrag) (scombat: "Options"/"Smoke", "Resolution", "Density"), 3 Text aus
// (Gruppe, Eintrag), 4 Wert und 6 Zahl eines Eintrags der Gruppe; Aktion 6
// Datei (Crew vs Wolf, Dark Wars, Saintwar 2).
// EDITDATA: u32 0, u16 1, u16 0, Dateiname (C-String; ohne Pfad wie
// KCINI in C:\WINDOWS).
const iniOf = (rt, inst) => rt.vfs.ini(inst.ext.file || 'noname.ini');
const IniPlus = {
  create(inst, r) {
    let file = '';
    try { r.skip(8); file = r.remaining() > 0 ? r.ascii() : ''; } catch { /* leer */ }
    inst.ext = { file, group: '', item: '', ini: true };
  },
  conditions: {},
  actions: {
    0: { executeInstance(interp, e, inst) { inst.ext.group = str(interp.expr(e, 0)); } },
    1: { executeInstance(interp, e, inst) { inst.ext.item = str(interp.expr(e, 0)); } },
    2: { executeInstance(interp, e, inst) { const s = inst.ext; iniOf(interp.rt, inst).set(s.group, s.item, int(interp.expr(e, 0))); } },
    5: { executeInstance(interp, e, inst) { const s = inst.ext; iniOf(interp.rt, inst).set(s.group, s.item, str(interp.expr(e, 0))); } },
    6: { executeInstance(interp, e, inst) { inst.ext.file = str(interp.expr(e, 0)); } },
  },
  expressions: {
    0: (ev, st, tok, inst) => (inst ? profileInt(iniOf(ev.interp.rt, inst).get(inst.ext.group, inst.ext.item)) : 0),
    1: (ev, st, tok, inst) => (inst ? iniOf(ev.interp.rt, inst).get(inst.ext.group, inst.ext.item) : ''),
    2: (ev, st, tok, inst) => { const [g, i] = ev.args(st, 2); return inst ? profileInt(iniOf(ev.interp.rt, inst).get(str(g), str(i))) : 0; },
    3: (ev, st, tok, inst) => { const [g, i] = ev.args(st, 2); return inst ? iniOf(ev.interp.rt, inst).get(str(g), str(i)) : ''; },
    4: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst ? profileInt(iniOf(ev.interp.rt, inst).get(inst.ext.group, str(i))) : 0; },
    6: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst ? profileInt(iniOf(ev.interp.rt, inst).get(inst.ext.group, str(i))) : 0; },
  },
};

// --------------------------------------------------------------- INI++
// "Ini++ v1.5" (Lobotector): Datei wählen, Wert setzen (Gruppe, Eintrag, 0,
// Wert), Wert lesen mit Vorgabe (Gruppe, Eintrag, Vorgabe). Am unveränderten
// Original gesehen: ohne Datei gelten die Vorgaben, die Gruppe "" steht als
// "[]" in der Datei. EDITDATA: u8 1, Dateiname (C-String).
const number = (v) => Number(v) || 0;
const IniPlusPlus = {
  create(inst, r) {
    let file = '';
    try { r.skip(1); file = r.ascii(); } catch { /* leer */ }
    inst.ext = { file, ini: true };
  },
  conditions: {},
  actions: {
    14: { executeInstance(interp, e, inst) { iniOf(interp.rt, inst)?.set(str(interp.expr(e, 0)), str(interp.expr(e, 1)), number(interp.expr(e, 3))); } },
    43: { executeInstance(interp, e, inst) { inst.ext.file = str(interp.expr(e, 0)); } },
  },
  expressions: {
    8: (ev, st, tok, inst) => {
      const [g, i, preset] = ev.args(st, 3);
      const v = inst ? iniOf(ev.interp.rt, inst)?.get(str(g), str(i)) : '';
      return v ? Number.parseFloat(v) || 0 : number(preset);
    },
  },
};

export const APP_EXTENSIONS = {
  'ini++': IniPlusPlus,
  kctitle: KcTitle,
  kcshare: Inert,
  kcprint: KcPrint,
  kcmixer: KcMixer,
  kcvfw: KcVfw,
  kcdirect: KcDirect,
  gfdirect: KcDirect,
  iniplus: IniPlus,
};
