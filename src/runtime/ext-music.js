// Music and sound extensions that play files of the game's folder: the
// "Dynamic Music" family (dmc2, _dmc2, dmc2_101), ModFusion, ModFusionEX,
// ModFX, Dsound2, DirectShow players. None has a reference implementation:
// the meaning of the numbers was derived from the parameters and their
// context in 30 games (e.g. action 90 with "Main.xm", 91 right after it, 98
// next to a volume slider). Package files with a password (.wgm) are not
// read.
//
// Music started this way goes on over a change of frame until the game
// stops it (the games stop it themselves at the end of a frame).

import { act, cond, expr, nothing } from './ext-data.js';
import { t } from '../i18n.js';

const str = (v) => (v === undefined || v === null ? '' : String(v));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const int = (v) => Math.trunc(num(v));

// files read again keep their identity (parsed modules are cached by it)
function fileOf(rt, name) {
  const data = rt.vfs.read(name) ?? rt.vfs.find(name)?.data ?? null;
  if (!data) rt.log?.(t('rt.mciMissing', { file: name }));
  return data;
}

// one device per extension and application
function deviceOf(rt, key) {
  const all = (rt.musicDevices ??= new Map());
  if (!all.has(key)) all.set(key, { slots: new Map(), levels: new Map(), file: '' });
  return all.get(key);
}
const trackOf = (dev, slot) => dev.slots.get(slot) || null;
function load(rt, dev, slot, name, options) {
  const old = trackOf(dev, slot);
  const data = fileOf(rt, name);
  drop(dev, slot);
  if (!data) return null;
  const track = rt.audio.tracks?.open(name.split(/[\\/]/).pop(), data, options) ?? null;
  if (track) {
    track.setVolume(dev.levels.get(slot) ?? old?.volume ?? 100);
    dev.slots.set(slot, track);
  }
  return track;
}
function drop(dev, slot) { const x = trackOf(dev, slot); x?.stop(); x?.free?.(); dev.slots.delete(slot); }
function level(dev, slot, v) { dev.levels.set(slot, Math.max(0, Math.min(100, num(v)))); trackOf(dev, slot)?.setVolume(num(v)); }
const passes = (n) => (n <= 0 ? Infinity : n);

// "… has finished": once per ended piece
const finishedOnce = (slotOf) => ({
  poll: true,
  checkInstance(interp, e, inst) {
    const x = trackOf(inst.ext, slotOf((i) => interp.expr(e, i)));
    if (!x?.finished || e.state.told === x.base) return false;
    e.state.told = x.base;
    return true;
  },
});

// ------------------------------------------------ dmc2, _dmc2, dmc2_101
// one stream, one module, samples in numbered places (without a number: 0)
const STREAM = 'stream', MODULE = 'module';
const BYTES_PER_SECOND = 44100 * 4; // stream position in bytes of 16 bit stereo
const place = (a, i) => `s${int(a(i))}`;
const withSample = (i, fn) => act((inst, a) => { const x = trackOf(inst.ext, place(a, i)); if (x) fn(x, a, inst); });
const DynamicMusic = {
  create(inst, r, rt) { inst.ext = deviceOf(rt, 'dmc2'); },
  conditions: {
    0: finishedOnce((a) => place(a, 0)),
    1: finishedOnce(() => MODULE),
    2: finishedOnce(() => STREAM),
  },
  actions: {
    0: nothing,
    1: act((inst, a, interp) => load(interp.rt, inst.ext, STREAM, str(a(0)))),
    2: act((inst, a) => trackOf(inst.ext, STREAM)?.play(passes(int(a(0))))),
    3: act((inst) => trackOf(inst.ext, STREAM)?.stop()),
    4: act((inst) => drop(inst.ext, STREAM)),
    5: act((inst) => trackOf(inst.ext, STREAM)?.pause()),
    6: act((inst) => trackOf(inst.ext, STREAM)?.resume()),
    8: act((inst, a) => level(inst.ext, STREAM, a(0))),
    10: act((inst, a, interp) => load(interp.rt, inst.ext, MODULE, str(a(0)), { loops: int(a(1)) ? Infinity : 1 })),
    11: act((inst) => trackOf(inst.ext, MODULE)?.play()),
    12: act((inst) => trackOf(inst.ext, MODULE)?.stop()),
    13: act((inst) => drop(inst.ext, MODULE)),
    14: act((inst) => trackOf(inst.ext, MODULE)?.pause()),
    15: act((inst) => trackOf(inst.ext, MODULE)?.resume()),
    16: act((inst, a) => trackOf(inst.ext, MODULE)?.setPosition?.(int(a(0)), int(a(1)))),
    18: act((inst, a) => level(inst.ext, MODULE, a(0))),
    20: act((inst, a, interp) => interp.rt.audio.tracks?.setLevel(a(0))),
    22: act((inst, a, interp) => { load(interp.rt, inst.ext, 'direct', str(a(0)), { sample: true, loops: int(a(1)) ? Infinity : 1 })?.play(); }),
    23: act((inst, a, interp) => load(interp.rt, inst.ext, place(a, 1), str(a(0)), { sample: true })),
    24: act((inst, a) => trackOf(inst.ext, place(a, 1))?.play(int(a(0)) ? Infinity : 1)),
    25: withSample(0, (x) => x.stop()),
    26: act((inst, a) => drop(inst.ext, place(a, 0))),
    27: withSample(0, (x) => x.pause()),
    28: withSample(0, (x) => x.resume()),
    29: nothing,
    30: withSample(1, (x, a) => x.setRate?.(num(a(0)) / x.hz)),
    31: withSample(1, (x, a) => x.setPan(num(a(0)))),
    32: nothing,
    33: act((inst, a) => level(inst.ext, place(a, 1), a(0))),
    34: nothing, 35: nothing,
    37: nothing, // start of the sound system
    38: act((inst) => { for (const k of [...inst.ext.slots.keys()]) drop(inst.ext, k); }), // end of it
    39: nothing,
  },
  expressions: {
    0: expr(0, (inst) => Math.trunc((trackOf(inst.ext, STREAM)?.offset() ?? 0) * BYTES_PER_SECOND)),
    1: expr(0, (inst) => Math.trunc((trackOf(inst.ext, STREAM)?.duration ?? 0) * BYTES_PER_SECOND)),
    3: expr(0, (inst) => trackOf(inst.ext, STREAM)?.volume ?? inst.ext.levels.get(STREAM) ?? 100),
    5: expr(0, (inst) => (trackOf(inst.ext, STREAM)?.playing ? 1 : 0)),
    6: expr(0, () => 0), // output level left/right
    7: expr(0, () => 0),
    13: expr(0, (inst) => trackOf(inst.ext, MODULE)?.volume ?? inst.ext.levels.get(MODULE) ?? 100),
    15: expr(0, (inst) => (trackOf(inst.ext, MODULE)?.playing ? 1 : 0)),
    25: expr(0, (inst) => (trackOf(inst.ext, 's0')?.playing ? 1 : 0)),
  },
};

// ------------------------------------------- ModFX, ModFusion, ModFusionEX
// volumes up to 255
const loud = (v) => (num(v) * 100) / 255;
const ModFx = {
  create(inst, r, rt) { inst.ext = deviceOf(rt, 'modfx'); },
  conditions: { 0: cond((inst) => !!trackOf(inst.ext, MODULE)?.playing) },
  actions: {
    0: act((inst, a, interp) => load(interp.rt, inst.ext, MODULE, str(a(0)), { loops: Infinity })),
    1: act((inst) => trackOf(inst.ext, MODULE)?.play()),
    14: act((inst, a, interp) => { load(interp.rt, inst.ext, MODULE, str(a(0)), { loops: Infinity })?.play(); }),
    15: act((inst) => trackOf(inst.ext, MODULE)?.stop()),
    27: act((inst, a) => level(inst.ext, MODULE, loud(a(0)))),
  },
  expressions: {},
};

const ModFusion = {
  create(inst, r, rt) { inst.ext = deviceOf(rt, 'modfusion'); },
  conditions: {},
  actions: {
    2: nothing, 3: nothing,
    5: act((inst) => drop(inst.ext, MODULE)),
    6: act((inst, a) => level(inst.ext, MODULE, loud(a(0)))),
    9: act((inst, a) => { inst.ext.title = int(a(0)); }),
    10: act((inst) => trackOf(inst.ext, MODULE)?.play(Infinity)),
    11: act((inst) => trackOf(inst.ext, MODULE)?.stop()),
    12: nothing, 16: nothing, 18: nothing, 22: nothing, 27: nothing, 31: nothing,
    17: act((inst, a) => trackOf(inst.ext, MODULE)?.fadeOut(num(a(0)) / 1000)),
    26: act((inst, a, interp) => loadMusic(interp.rt, inst.ext, MODULE, str(a(0)), Infinity)),
  },
  expressions: {
    0: expr(0, (inst) => inst.ext.title ?? 0),
    2: expr(0, (inst) => Math.round((trackOf(inst.ext, MODULE)?.volume ?? inst.ext.levels.get(MODULE) ?? 100) * 2.55)),
  },
};
function loadMusic(rt, dev, slot, name, loops) {
  if (/\.wgm$/i.test(name)) { rt.log?.(t('rt.musicPackage', { file: name })); return null; }
  return load(rt, dev, slot, name, { loops });
}

const ModFusionEx = {
  create(inst, r, rt) { inst.ext = deviceOf(rt, 'modfusionex'); },
  conditions: {
    0: cond(() => false), // error
    1: cond((inst, a) => !!trackOf(inst.ext, int(a(0)))?.playing),
  },
  actions: {
    2: nothing, 7: nothing, 9: nothing, 21: nothing,
    4: act((inst, a, interp) => loadMusic(interp.rt, inst.ext, int(a(1)), str(a(0)), int(a(2)) ? 1 : Infinity)),
    5: act((inst, a, interp) => loadMusic(interp.rt, inst.ext, 0, str(a(0)), Infinity)),
    11: act((inst, a) => trackOf(inst.ext, int(a(0)))?.play()),
    12: act((inst, a) => trackOf(inst.ext, int(a(0)))?.stop()),
    13: act((inst, a) => trackOf(inst.ext, int(a(0)))?.fadeOut(num(a(1)) / 1000)),
    15: act((inst, a) => level(inst.ext, int(a(0)), a(1))),
  },
  expressions: {},
};

// Dsound2: 1 load(file; place), 3 load and play(file; volume), 5 play, 2/4
// stop, 14 free, 21 volume(place; value)
const DirectSound = {
  create(inst, r, rt) { inst.ext = deviceOf(rt, 'dsound2'); },
  conditions: {},
  actions: {
    1: act((inst, a, interp) => load(interp.rt, inst.ext, int(a(1)), str(a(0)), { sample: true })),
    2: act((inst, a) => trackOf(inst.ext, int(a(0)))?.stop()),
    3: act((inst, a, interp) => { level(inst.ext, 'direct', a(1)); load(interp.rt, inst.ext, 'direct', str(a(0)), { sample: true })?.play(); }),
    4: act((inst) => trackOf(inst.ext, 'direct')?.stop()),
    5: act((inst, a) => trackOf(inst.ext, int(a(0)))?.play()),
    14: act((inst, a) => drop(inst.ext, int(a(0)))),
    21: act((inst, a) => level(inst.ext, int(a(0)), a(1))),
  },
  expressions: {},
};

// ------------------------------------------------- DirectShow, ActiveMovie
// Sound files play as streams. Films of the time (WMV, MPEG, AVI) have no
// decoder in the browser: such a film counts as over at once, so that an
// intro waiting for its end goes on. Times in ms.
const FILM_OVER = 3600000;
const isSound = (name) => /\.(mp3|ogg|wav|wma|mid)$/i.test(name);
const DirectShow = {
  create(inst, r, rt) { inst.ext = { slots: new Map(), levels: new Map(), file: '', width: 0, height: 0 }; if (rt.widgets) inst.visible = false; },
  destroy(inst) { for (const k of [...inst.ext.slots.keys()]) drop(inst.ext, k); },
  conditions: {
    0: cond((inst) => !!trackOf(inst.ext, STREAM)?.playing),
    2: { // compare the time played
      poll: true,
      checkInstance: (interp, e, inst) => { const v = e.params[0]?.value; return interp.cmp(e, filmTime(inst), v && typeof v === 'object' && v.timer !== undefined ? v.timer : num(interp.expr(e, 0))); },
    },
  },
  actions: {
    0: act((inst, a, interp) => {
      inst.ext.file = str(a(0)) || inst.ext.file;
      if (isSound(inst.ext.file)) load(interp.rt, inst.ext, STREAM, inst.ext.file);
      else { drop(inst.ext, STREAM); interp.rt.log?.(t('rt.filmSkipped', { file: inst.ext.file.split(/[\\/]/).pop() })); }
    }),
    2: act((inst) => { inst.ext.shown = true; trackOf(inst.ext, STREAM)?.play(1); }),
    3: act((inst) => trackOf(inst.ext, STREAM)?.pause()),
    4: nothing, 5: nothing, 11: nothing, 20: nothing, 21: nothing, 22: nothing,
    23: act((inst) => trackOf(inst.ext, STREAM)?.stop()),
  },
  expressions: {
    2: expr(0, (inst) => Math.round((trackOf(inst.ext, STREAM)?.duration ?? 0) * 1000)),
    3: expr(0, (inst) => filmTime(inst)),
  },
};
function filmTime(inst) {
  const x = trackOf(inst.ext, STREAM);
  if (x) return Math.round(x.offset() * 1000);
  return inst.ext.shown ? FILM_OVER : 0;
}

export const MUSIC_EXTENSIONS = {
  dmc2: DynamicMusic,
  _dmc2: DynamicMusic,
  dmc2_101: DynamicMusic,
  modfx: ModFx,
  modfusion: ModFusion,
  modfusionex: ModFusionEx,
  dsound2: DirectSound,
  directshow: DirectShow,
  adshow: DirectShow,
};
