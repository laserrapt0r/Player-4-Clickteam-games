// Extension objects (objectType >= 32) used by the corpus. Ports of the
// anaconda implementations in mmfparser/player/extensions/*.py.
//
// Each definition: { create(inst, reader, rt), conditions, actions,
// expressions } with the extension-local indices: condition num -81 -> 0,
// -82 -> 1 ...; action num 80 -> 0; expression num 80 -> 0. Entries use the
// same shapes as conditions.js / actions.js ({check} / {checkInstance} /
// {execute} / {executeInstance}); expressions are (ev, st, tok, inst) => v.
// Common object conditions/actions (num > -81 / < 80) go through the normal
// tables.

import { ByteReader } from '../format/bytereader.js';
import { FILE_EXTENSIONS } from './ext-files.js';
import { MISC_EXTENSIONS } from './ext-misc.js';
import { APP_EXTENSIONS } from './ext-apps.js';
import { DATA_EXTENSIONS } from './ext-data.js';
import { DRAW_EXTENSIONS } from './ext-draw.js';
import { MUSIC_EXTENSIONS } from './ext-music.js';
import { soundFile } from './vfs.js';
import { CONTROL_EXTENSIONS, buttonWidget, syncButton, buttonImageSize } from './ext-controls.js';
import { t } from '../i18n.js';
import { parseSMF } from './midi.js';
import { decodeFlic } from '../format/knppicture.js';

const bits = (value, names) => {
  const out = {};
  names.forEach((n, i) => { out[n] = (value & (1 << i)) !== 0; });
  return out;
};

// LOGFONT; old = 16-bit fields (anaconda LogFont(old=True))
function readLogFont(r, unicode, old = false) {
  const f = {};
  if (old) {
    f.height = r.i16(); f.width = r.i16(); r.i16(); r.i16(); f.weight = r.i16();
  } else {
    f.height = r.i32(); f.width = r.i32(); r.i32(); r.i32(); f.weight = r.i32();
  }
  f.italic = r.byte(); f.underline = r.byte(); r.byte(); r.byte();
  r.skip(4); // precision/quality/pitch
  f.faceName = unicode && !old ? r.wide(32) : r.ascii(32);
  return f;
}

const readCString = (r, unicode) => (r.remaining() > 0 ? r.string(unicode) : '');

// ------------------------------------------------------------ KcButton

// button types (anaconda KcButton.py; the 16-bit builds use the same)
const CHECKBOX_BUTTON = 1;
const RADIO_BUTTON = 2;

const KcButton = {
  create(inst, r, rt) {
    const unicode = !!rt.game.unicode;
    const s = { overBox: null };
    try {
      const width = r.i16();
      const height = r.i16();
      s.buttonType = r.i16();
      s.buttonCount = Math.max(1, r.i16());
      s.flags = bits(r.i32(), ['HideOnStart', 'DisableOnStart', 'TextOnLeft', 'Transparent', 'SystemColor']);
      s.font = readLogFont(r, unicode);
      s.fontColor = r.color();
      s.backColor = s.flags.SystemColor ? { r: 255, g: 255, b: 255 } : r.color();
      if (s.flags.SystemColor) r.color();
      s.images = [r.i16(), r.i16(), r.i16()]; // normal, pressed, disabled
      r.skip(2 + 4); // 4th word, ebtnSecu
      r.i16(); // align
      s.strings = [];
      if (s.buttonType === RADIO_BUTTON) {
        for (let i = 0; i < s.buttonCount; i++) s.strings.push(readCString(r, unicode));
      } else {
        s.strings.push(readCString(r, unicode));
        s.tooltip = readCString(r, unicode);
      }
      s.width = width;
      s.height = height;
    } catch {
      s.width ??= 80; s.height ??= 24; s.strings ??= ['']; s.flags ??= {};
      s.buttonCount ??= 1;
    }
    s.values = new Array(s.buttonCount).fill(false);
    s.enabled = new Array(s.buttonCount).fill(!s.flags.DisableOnStart);
    if (s.flags.HideOnStart) inst.visible = false;
    const size = buttonImageSize(rt.game, s);
    if (size) { s.width = size.w; s.height = size.h; }
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + s.height;
    buttonWidget(inst, rt);
  },
  syncWidget: syncButton,
  // mouse released over an enabled button (anaconda on_mouse_release)
  click(inst, mx, my) {
    const s = inst.ext;
    let box = 0;
    if (s.buttonType === RADIO_BUTTON) {
      box = Math.floor((my - inst.y1) / (s.height / s.buttonCount));
      if (box >= 0 && box < s.values.length) s.values = s.values.map((_, i) => i === box);
    } else if (s.buttonType === CHECKBOX_BUTTON) {
      s.values[0] = !s.values[0];
    }
    return !!s.enabled[box];
  },
  conditions: {
    0: { checkInstance: (interp, e, inst) => !!inst.ext?.values[0] },        // BoxChecked
    1: { clickTrigger: true, check: clickedCheck },                         // ButtonClicked
    3: { checkInstance: (interp, e, inst) => inst.visible },                 // IsVisible
    4: { checkInstance: (interp, e, inst) => !!inst.ext?.enabled[0] },       // IsEnabled
    5: { checkInstance: (interp, e, inst) => !!inst.ext?.enabled[interp.expr(e, 0) - 1] },
  },
  actions: {
    0: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.strings[0] = String(interp.expr(e, 0)); } },
    1: { executeInstance(interp, e, inst) { inst.visible = true; } },
    2: { executeInstance(interp, e, inst) { inst.visible = false; } },
    3: { executeInstance(interp, e, inst) { inst.ext?.enabled.fill(true); } },
    4: { executeInstance(interp, e, inst) { inst.ext?.enabled.fill(false); } },
    5: { executeInstance(interp, e, inst) { const p = interp.positions(e, e.params[0]?.value)[0]; if (p) moveExt(inst, p.x, p.y); } }, // (The Spirit Engine: menus sliding in)
    6: { executeInstance(interp, e, inst) { if (inst.ext) { inst.ext.width = interp.expr(e, 0); inst.x2 = inst.x1 + inst.ext.width; } } },
    7: { executeInstance(interp, e, inst) { if (inst.ext) { inst.ext.height = interp.expr(e, 0); inst.y2 = inst.y1 + inst.ext.height; } } },
    8: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.strings[interp.expr(e, 0)] = String(interp.expr(e, 1)); } },
    9: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.enabled[interp.expr(e, 0)] = true; } },
    10: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.enabled[interp.expr(e, 0)] = false; } },
    11: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.values = inst.ext.values.map((_, i) => i === interp.expr(e, 0)); } },
    14: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.values[0] = true; } },
    15: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.values[0] = false; } },
    16: { executeInstance() {} },
    17: { executeInstance(interp, e, inst) { if (inst.ext) inst.ext.tooltip = String(interp.expr(e, 0)); } },
  },
  expressions: {
    0: (ev, st, tok, inst) => inst?.ext?.width ?? 0,
    1: (ev, st, tok, inst) => inst?.ext?.height ?? 0,
    4: (ev, st, tok, inst) => Math.max(0, inst?.ext?.values.indexOf(true) ?? 0),
    5: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst?.ext?.strings[i] ?? ''; },
    6: (ev, st, tok, inst) => inst?.ext?.tooltip ?? '',
  },
};

// triggered click condition: the interpreter's poll phase fills
// e.state.pending with the clicked instance(s)
function clickedCheck(interp, e) {
  const pending = e.state.pending;
  e.state.pending = [];
  if (!pending || !pending.length) return false;
  const current = interp.getInstances(e);
  const alive = pending.filter((i) => current.includes(i));
  if (!alive.length) return false;
  interp.selectFor(e, alive);
  return true;
}

// ------------------------------------------------------------ kchisc (Hi-Score)

function hiscoreKey(rt, s) {
  return `knp-hiscore:${rt.game.name || ''}:${s.file || 'Game.ini'}`;
}

function loadScores(rt, s) {
  try {
    const raw = globalThis.localStorage?.getItem(hiscoreKey(rt, s));
    const list = raw ? JSON.parse(raw) : null;
    if (Array.isArray(list) && list.length) s.scores = list.slice(0, s.scoreCount);
  } catch { /* storage unavailable */ }
}

function saveScores(rt, s) {
  try { globalThis.localStorage?.setItem(hiscoreKey(rt, s), JSON.stringify(s.scores)); } catch { /* ignore */ }
}

function addScore(rt, s, name, score) {
  s.scores.push([String(name), score]);
  s.scores.sort((a, b) => b[1] - a[1]);
  s.scores = s.scores.slice(0, s.scoreCount);
  saveScores(rt, s);
}

const KcHisc = {
  create(inst, r, rt) {
    const s = { pending: [], savedScores: [0, 0, 0, 0] };
    try {
      s.scoreCount = Math.max(1, Math.min(20, r.u16()));
      s.nameLength = r.u16();
      s.flags = bits(r.u16(), ['HideOnStart', 'NameFirst', 'CheckOnStart', 'HideScores', 'FullPath']);
      s.font = readLogFont(r, false, true);
      s.color = r.color();
      r.skip(40);
      const names = [];
      for (let i = 0; i < 20; i++) { const at = r.tell(); names.push(r.ascii()); r.seek(at + 41); }
      const scores = [];
      for (let i = 0; i < 20; i++) scores.push(r.i32());
      s.scores = names.slice(0, s.scoreCount).map((n, i) => [n, scores[i]]);
      s.original = s.scores.map((x) => x.slice());
      s.width = r.u16();
      s.height = r.u16();
      const at = r.tell();
      s.file = r.ascii();
      r.seek(at + 260);
    } catch {
      s.scoreCount ??= 5; s.flags ??= {}; s.scores ??= [['', 0]]; s.width ??= 200; s.height ??= 100;
    }
    s.original ??= s.scores.map((x) => x.slice());
    s.hideScores = !!s.flags.HideScores;
    s.nameFirst = !!s.flags.NameFirst || s.hideScores;
    if (s.flags.HideOnStart) inst.visible = false;
    loadScores(rt, s);
    if (s.flags.CheckOnStart) {
      rt.players.forEach((p, i) => {
        if (p.score > s.scores[s.scores.length - 1][1]) s.pending.unshift([p.score, i + 1]);
      });
    }
    inst.ext = s;
    inst.x2 = inst.x1 + s.width;
    inst.y2 = inst.y1 + s.height;
  },
  // per tick (anaconda update): ask for a name for the next pending score
  update(inst, rt) {
    const s = inst.ext;
    if (!s.pending.length || rt.textPrompt) return;
    const [score, player] = s.pending.pop();
    if (score <= s.scores[s.scores.length - 1][1]) return;
    rt.askText?.(() => t('rt.enterName', { n: player }), s.nameLength || 15,
      (name) => addScore(rt, s, name, score));
  },
  conditions: {
    0: { // Has player a hiscore?
      checkInstance(interp, e, inst) {
        const s = inst.ext;
        const player = interp.val(e, 0);
        const score = interp.rt.players[player]?.score ?? 0;
        if (score > s.scores[s.scores.length - 1][1] && score > s.savedScores[player]) {
          s.savedScores[player] = score;
          return true;
        }
        return false;
      },
    },
    1: { checkInstance: (interp, e, inst) => inst.visible },
  },
  actions: {
    0: { // Ask for a player's name (SHORT player index)
      executeInstance(interp, e, inst) {
        const player = interp.val(e, 0);
        inst.ext.pending.push([interp.rt.players[player]?.score ?? 0, player + 1]);
      },
    },
    1: { executeInstance(interp, e, inst) { inst.visible = false; } },
    2: { executeInstance(interp, e, inst) { inst.visible = true; } },
    3: { executeInstance(interp, e, inst) { inst.ext.scores = inst.ext.original.map((x) => x.slice()); saveScores(interp.rt, inst.ext); } },
    4: { executeInstance(interp, e, inst) { const i = interp.expr(e, 0) - 1; if (inst.ext.scores[i]) inst.ext.scores[i][0] = String(interp.expr(e, 1)); saveScores(interp.rt, inst.ext); } },
    5: { executeInstance(interp, e, inst) { const i = interp.expr(e, 0) - 1; if (inst.ext.scores[i]) inst.ext.scores[i][1] = interp.expr(e, 1); saveScores(interp.rt, inst.ext); } },
    6: {
      executeInstance(interp, e, inst) {
        const pos = interp.positions(e, e.params[0]?.value)[0];
        if (pos) moveExt(inst, pos.x, pos.y);
      },
    },
    7: { executeInstance(interp, e, inst) { moveExt(inst, interp.expr(e, 0), inst.y); } },
    8: { executeInstance(interp, e, inst) { moveExt(inst, inst.x, interp.expr(e, 0)); } },
    9: { executeInstance(interp, e, inst) { addScore(interp.rt, inst.ext, interp.expr(e, 1), interp.expr(e, 0)); } },
    10: { executeInstance(interp, e, inst) { inst.ext.file = String(interp.expr(e, 0)); loadScores(interp.rt, inst.ext); } },
  },
  expressions: {
    0: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst?.ext?.scores[i - 1]?.[1] ?? 0; },
    1: (ev, st, tok, inst) => { const [i] = ev.args(st, 1); return inst?.ext?.scores[i - 1]?.[0] ?? ''; },
    2: (ev, st, tok, inst) => inst?.x ?? 0,
    3: (ev, st, tok, inst) => inst?.y ?? 0,
  },
};

function moveExt(inst, x, y) {
  const w = inst.x2 - inst.x1;
  const h = inst.y2 - inst.y1;
  inst.x = x; inst.y = y;
  inst.x1 = x; inst.y1 = y; inst.x2 = x + w; inst.y2 = y + h;
}

// ----------------------------------------------------- GFFLX, KCFLX
// Autodesk Animator films (FLI/FLC) beside the game. EDITDATA: options, then
// the path as in the editor (The Games Factory: 6 bytes in front). Options:
// 0x04 = the position is the centre (title of Tonk37), 0x20 = again and again
// (the speaking faces of Macabre). Colour number 0 is transparent: the faces
// of Macabre are drawn over the picture of the body. A film starts by itself
// and stays on its last picture. A film that is missing or not readable
// counts as 75 pictures at 15 per second, so that an intro goes on.
const FLC_FPS = 15;
const FLC_FRAMES = 75;
const flcCount = (f) => f.film?.frames.length ?? FLC_FRAMES;
const restart = (rt, f, frame = 0) => { f.start = (rt.tickCount ?? 0) - Math.ceil((frame * f.delay * (rt.frameRate || 50)) / 1000); f.frame = frame; f.done = false; };
const FLC = (fn) => ({ executeInstance(interp, e, inst) { if (inst.flc) fn(inst.flc, interp, e, inst); } });
const GfFlx = {
  create(inst, r, rt) {
    const f = inst.flc = { start: 0, frame: 0, done: false, stopped: false, delay: 1000 / FLC_FPS, options: 0, film: null, file: '' };
    restart(rt, f);
    try {
      if (rt.game.isOld !== 'mmf1' && r.remaining() < 300) r.skip(6);
      f.options = r.u16(); r.skip(2); f.file = r.ascii();
    } catch { /* short */ }
    const hit = f.file ? rt.vfs?.find(f.file) : null;
    if (hit) {
      try { f.film = decodeFlic(hit.data, { clear: true }); } catch { /* damaged */ }
      if (f.film) {
        f.delay = f.film.delayMs;
        inst.flcSize = [f.film.width, f.film.height];
        inst.updateBoundingBox = function box() {
          const centre = f.options & 4 ? 0.5 : 0, [w, h] = this.flcSize;
          this.x1 = this.x - Math.round(w * centre); this.y1 = this.y - Math.round(h * centre);
          this.x2 = this.x1 + w; this.y2 = this.y1 + h;
        };
        inst.updateBoundingBox();
      }
    }
    if (f.file && !f.film) rt.log?.(t('rt.videoSkipped', { reason: hit ? f.file : t('rt.fileNotInFolder', { file: f.file }) }));
  },
  update(inst, rt) {
    const f = inst.flc;
    if (!f || f.stopped || f.done) return;
    const n = flcCount(f), at = Math.floor(((rt.tickCount - f.start) * 1000) / ((rt.frameRate || 50) * f.delay));
    if (at >= n && f.options & 0x20 && f.film) { restart(rt, f); return; }
    f.frame = f.film ? Math.min(n - 1, at) : at;
    if (at >= n) {
      f.done = true;
      rt.events?.generateEvent?.(`ext:${inst.objectType}:-82`);
    }
  },
  draw(ctx, inst) {
    const f = inst.flc, picture = f?.film?.frames[f.frame];
    if (!picture) return;
    if (!f.canvas) {
      f.canvas = document.createElement('canvas');
      f.canvas.width = f.film.width; f.canvas.height = f.film.height;
    }
    if (f.shown !== f.frame) {
      f.shown = f.frame;
      f.canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(picture.rgba.buffer, picture.rgba.byteOffset, picture.rgba.length), f.film.width, f.film.height), 0, 0);
    }
    ctx.drawImage(f.canvas, inst.x1, inst.y1);
  },
  conditions: {
    0: { checkInstance: (interp, e, inst) => interp.cmp(e, inst.flc?.frame ?? 0, interp.expr(e, 0)) },
    1: { checkInstance: (interp, e, inst) => !!inst.flc?.done },
  },
  // 0 play, 1 stop (zeb, Ancient Sword); from the scenes of Macabre: 2 pause,
  // 3 go on, 4 milliseconds per picture, 7 go to a picture (from 1: number 1 of "wb"
  // covers the statue without a trace in the original, number 2 would not)
  actions: {
    0: FLC((f, interp) => { f.stopped = false; restart(interp.rt, f); }),
    1: FLC((f) => { f.stopped = true; }),
    2: FLC((f) => { f.stopped = true; }),
    3: FLC((f, interp) => { if (!f.stopped) return; f.stopped = false; if (!f.done) restart(interp.rt, f, f.frame); }),
    4: FLC((f, interp, e) => { f.delay = Math.max(1, Number(interp.expr(e, 0)) || 1); restart(interp.rt, f, f.frame); }),
    7: FLC((f, interp, e) => restart(interp.rt, f, Math.max(0, Math.min(flcCount(f), Math.trunc(Number(interp.expr(e, 0)) || 0)) - 1))),
  },
  expressions: {
    0: (ev, st, tok, inst) => inst?.flc?.frame ?? 0,
  },
};

// ------------------------------------------------------------- KCMCI
// MCI command strings ("play x.mid", "stop x.mid", "close all", ...). Only
// the audio commands are supported, for MIDI/WAV files lying in the game's
// folder (app.js loads them into game.externalFiles, rt.vfs); MIDI goes to the music
// engine, WAV to the sample channels. Other devices (cdaudio, avivideo) and
// commands are ignored. "status" answers for opened WAV devices (see
// mciStatus); expressions 0/1 return the last result as number/text.
const MCI_EXT = /\.(mid|midi|rmi|wav)$/i;

// WAV-Kopf (RIFF/fmt/data) für "status": Kanäle, Bits, Rate, Länge in ms
function wavInfo(data) {
  if (!data || data.length < 44 || String.fromCharCode(...data.subarray(0, 4)) !== 'RIFF') return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const info = { channels: 1, bits: 8, rate: 11025, bytes: 0 };
  for (let o = 12; o + 8 <= data.length;) {
    const id = String.fromCharCode(...data.subarray(o, o + 4));
    const size = dv.getUint32(o + 4, true);
    if (id === 'fmt ' && o + 24 <= data.length) {
      info.channels = dv.getUint16(o + 10, true) || 1;
      info.rate = dv.getUint32(o + 12, true) || 11025;
      info.bits = dv.getUint16(o + 22, true) || 8;
    } else if (id === 'data') info.bytes = Math.min(size, data.length - o - 8);
    o += 8 + size + (size & 1);
  }
  info.length = Math.round((info.bytes * 1000) / (info.rate * info.channels * Math.max(1, info.bits / 8)));
  return info;
}

// MIDI files: the sequencer counts in song pointers (sixteenth notes) unless
// "set <device> time format milliseconds" was sent. Ancient Sword runs its
// title by position with a second path by frames beside it: 126 there are
// 640 frames (12.8 s), at the 145 bpm of the file 13.0 s.
function midiInfo(data) {
  try {
    const smf = parseSMF(data);
    const tempo = smf.tempoChanges[0]?.tick === 0 ? smf.tempoChanges : [{ tick: 0, time: 0, usPerQuarter: 500000 }, ...smf.tempoChanges];
    return { length: Math.round(smf.duration * 1000), ppq: smf.division, tempo };
  } catch { return null; }
}

function songPointer(info, ms) {
  let t = info.tempo[0];
  for (const c of info.tempo) if (c.time * 1000 <= ms) t = c;
  return Math.floor(((t.tick + ((ms / 1000 - t.time) * 1e6 * info.ppq) / t.usPerQuarter) * 4) / info.ppq + 1e-6);
}

function songPointerToMs(info, pointer) {
  const tick = (pointer * info.ppq) / 4;
  let t = info.tempo[0];
  for (const c of info.tempo) if (c.tick <= tick) t = c;
  return (t.time + ((tick - t.tick) * t.usPerQuarter) / (info.ppq * 1e6)) * 1000;
}

const mciUnits = (d, ms) => (d.info?.tempo && !d.milliseconds ? songPointer(d.info, ms) : Math.round(ms));

// "status <gerät> <item>" (wavedit: length, channels, bitspersample,
// samplespersec, mode, position). Ergebnis als Text, Zeit in ms (Standard-
// Zeitformat von waveaudio; MIDI siehe midiInfo). Erschlossen: Ausdruck 0 = Ergebnis als Zahl,
// Ausdruck 1 = Ergebnis als Text (wavedit setzt Zähler bzw. "Music
// Mode..." damit).
function mciStatus(rt, s, dev, item) {
  const d = s.devices.get(dev);
  if (!d) return '';
  const pos = () => {
    if (d.mode !== 'playing') return d.pos ?? 0;
    const p = Math.round(((rt.tickCount - d.startTick) * 1000) / (rt.frameRate || 50)) + (d.pos ?? 0);
    if (d.loop && d.info?.length) return p % d.info.length;
    if (d.info && p >= d.info.length) { d.mode = 'stopped'; d.pos = d.info.length; return d.pos; }
    return p;
  };
  switch (item) {
    case 'length': return String(mciUnits(d, d.info?.length ?? 0));
    case 'channels': return String(d.info?.channels ?? 0);
    case 'bitspersample': return String(d.info?.bits ?? 0);
    case 'samplespersec': return String(d.info?.rate ?? 0);
    case 'position': return String(mciUnits(d, pos()));
    case 'position-ms': return String(pos()); // for stop/pause
    case 'mode': pos(); return d.mode;
    case 'ready': return 'true';
    default: return '';
  }
}

export function mciCommand(rt, inst, command) {
  const words = String(command).trim().match(/"[^"]*"|\S+/g) || [];
  const verb = (words[0] || '').toLowerCase();
  const s = inst.mci ??= { aliases: new Map(), devices: new Map(), result: '' };
  s.devices ??= new Map();
  s.result = '';
  let target = words[1] || '';
  // "open x.mid [type sequencer] alias name"
  if (verb === 'open') {
    const a = words.findIndex((w) => w.toLowerCase() === 'alias');
    const dev = (a > 0 && words[a + 1] ? words[a + 1] : target).toLowerCase();
    if (a > 0 && words[a + 1]) s.aliases.set(dev, target);
    const item = MCI_EXT.test(target) ? soundFile(rt, target) : null;
    s.devices.set(dev, { file: target, info: !item ? null : /\.wav$/i.test(item.name) ? wavInfo(item.data) : midiInfo(item.data), mode: item ? 'stopped' : 'not ready', pos: 0 });
    return;
  }
  if (verb === 'status') {
    s.result = mciStatus(rt, s, target.toLowerCase(), (words[2] || '').toLowerCase());
    return;
  }
  const dev = s.devices.get(target.toLowerCase());
  if (dev) {
    if (verb === 'play') { if (dev.mode !== 'playing') dev.startTick = rt.tickCount; if (dev.mode === 'stopped' && dev.info && dev.pos >= dev.info.length) dev.pos = 0; dev.mode = 'playing'; dev.loop = words.some((w) => w.toLowerCase() === 'repeat'); }
    else if (verb === 'stop' || verb === 'pause') { dev.pos = Number(mciStatus(rt, s, target.toLowerCase(), 'position-ms')); dev.mode = verb === 'stop' ? 'stopped' : 'paused'; }
    else if (verb === 'close') s.devices.delete(target.toLowerCase());
    else if (verb === 'set' && /time\s+format\s+(ms|milliseconds)/i.test(command)) dev.milliseconds = true;
    else if (verb === 'set' && /time\s+format\s+song\s+pointer/i.test(command)) dev.milliseconds = false;
    else if (verb === 'seek') { dev.pos = /to\s+start/i.test(command) ? 0 : Number(words[3]) || 0; if (dev.pos && dev.info?.tempo && !dev.milliseconds) dev.pos = songPointerToMs(dev.info, dev.pos); if (dev.mode === 'playing') dev.startTick = rt.tickCount; }
  }
  target = s.aliases.get(target.toLowerCase()) ?? target;
  const lower = target.toLowerCase();
  const audio = rt.audio;
  const isMidi = (n) => /\.(mid|midi|rmi)$/i.test(n);
  const current = audio.music?.item?.external ? audio.music.item.name : null;
  switch (verb) {
    case 'play': {
      if (!MCI_EXT.test(target)) return;
      const item = soundFile(rt, target);
      if (!item) { rt.log?.(t('rt.mciMissing', { file: target })); return; }
      const loops = words.some((w) => w.toLowerCase() === 'repeat') ? 0 : 1;
      if (isMidi(item.name)) audio.playMusic(item, loops);
      else audio.playSample(item, { loops });
      return;
    }
    case 'stop': case 'close': {
      const key = lower.replace(/^"|"$/g, '').split(/[\\/]/).pop();
      if (current && (key === 'all' || key === current)) audio.stopMusic();
      const item = key !== 'all' && !isMidi(key) ? soundFile(rt, target) : null;
      if (item) audio.stopSample(item);
      return;
    }
    case 'pause': if (current) audio.pauseMusic(); return;
    case 'resume': if (current) audio.resumeMusic(); return;
    default:
  }
}

const KcMci = {
  create(inst) { inst.mci = { aliases: new Map(), devices: new Map(), result: '' }; },
  conditions: {},
  actions: {
    0: { executeInstance: (interp, e, inst) => mciCommand(interp.rt, inst, interp.expr(e, 0)) },
  },
  expressions: {
    0: (ev, st, tok, inst) => { const n = parseInt(inst?.mci?.result ?? '', 10); return Number.isFinite(n) ? n : 0; },
    1: (ev, st, tok, inst) => inst?.mci?.result ?? '',
  },
};

// ------------------------------------------------------------- silent stubs
// Extensions without a browser counterpart whose absence does not change
// the game: every condition is false, every action does nothing, every
// expression is 0, and nothing is reported as missing.
const STUB_CONDITION = { check: () => false };
const STUB_ACTION = { execute() {} };
const STUB_EXPRESSION = () => 0;
const anyIndex = (value) => new Proxy({}, {
  get: (target, key) => (typeof key === 'string' && /^\d+$/.test(key) ? value : undefined),
});
const silentStub = () => ({
  create() {},
  conditions: anyIndex(STUB_CONDITION),
  actions: anyIndex(STUB_ACTION),
  expressions: anyIndex(STUB_EXPRESSION),
});

// KCCDA: CD-Audio (play/stop tracks of the game CD) - there is no CD here
const KcCda = silentStub();

export const EXTENSIONS = {
  ...FILE_EXTENSIONS,
  ...CONTROL_EXTENSIONS,
  ...MISC_EXTENSIONS,
  ...APP_EXTENSIONS,
  ...DATA_EXTENSIONS,
  ...DRAW_EXTENSIONS,
  ...MUSIC_EXTENSIONS,
  kccda: KcCda,
  kcbutton: KcButton,
  gfbutton: KcButton,
  kchisc: KcHisc,
  gfhisc: KcHisc, // The Games Factory's build
  gfflx: GfFlx,
  kcflx: GfFlx,
  kcmci: KcMci,
};

// definition for an extension objectType of the running game
export function extensionFor(game, objectType) {
  if (objectType < 32) return null;
  const ext = game?.extensions?.[objectType - 32];
  return ext ? EXTENSIONS[String(ext.name).toLowerCase()] ?? null : null;
}

// called by FrameState.createInstance for extension objects
export function initExtensionInstance(rt, inst) {
  const def = extensionFor(rt.game, inst.objectType);
  if (!def) return false;
  const data = inst.item.properties?.extension?.data;
  def.create(inst, new ByteReader(data && data.length ? data : new Uint8Array(4)), rt);
  inst.extDef = def;
  return true;
}
