import { telemetry } from './telemetry.js';
import { decodeWav, isWav } from './wav.js';
import { parseSMF, MidiPlayer } from './midi.js';
import { Tracks } from './tracks.js';
import { t } from '../i18n.js';

// Sound player with Clickteam runtime semantics (port of the CSoundPlayer
// logic of the Fusion HTML5/Android runtimes, adapted to WebAudio):
//
// - 32 sample channels. Without the app flag "multiple samples" (Klik & Play
//   default) every sample goes to channel 0, i.e. one sample at a time.
// - A sample plays at most once: playing it again restarts it (at most once
//   per game tick, see playSample `tick`).
// - "Uninterruptible" samples (sample parameter flag bit 0) cannot be cut off
//   by another sample on their channel; the new sample is dropped instead.
// - Loop counts: 0 (and negative values, which are huge as unsigned) loop
//   forever, n plays n times.
// - Klik & Play with header bit 0x400 (`header.blockMixer`) mixes instead:
//   see playMixed.
// - One music at a time; PlayMusic replaces the running one.
// - At frame change everything stops unless "play samples over frames".
//
// Playback state is logical and runs on a wall clock, independent of the
// AudioContext. A context the browser keeps suspended until a user gesture
// does not lose anything: conditions ("sample not playing", "music
// finished", ...) behave as if sound were audible, and once the context runs
// every still-active sample and the music start at their current position.
//
// Handles: actions/conditions store 0-based handles, the EXE sound/music
// banks number their items from 1. The parameter also carries the item name,
// which is used to verify (and, if needed, find) the item.
//
// Ablaufprotokoll (`__knp.audio.protokoll`, auch in `__knp.snapshot()`): je
// Start/Stopp/Pause/Änderung ein Eintrag { t (ms der Audio-Uhr), art, name,
// kanal (1-basiert wie in den Aktionen), ... } – die Gegenseite zu
// tools/wine/ton (Messung am Original).

export const NCHANNELS = 32;
// Klik-&-Play-Mischer (playMixed): Stimmen, Blocklänge [s], Blöcke Vorlauf
export const MIX_VOICES = 4;
export const MIX_BLOCK = 0.2;
const MIX_AHEAD = 2;
const INFINITE = Infinity;

const wallClock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;

// Fusion loop parameter -> number of plays.
export function loopCount(n) {
  n = Math.trunc(Number(n) || 0);
  return n <= 0 ? INFINITE : n;
}

const PROTOKOLL_MAX = 2000;

function refHandle(ref) { return typeof ref === 'object' && ref !== null ? ref.handle : ref; }
function refName(ref) { return typeof ref === 'object' && ref !== null ? (ref.name || '') : ''; }

// Find a bank item for an action/condition reference ({handle, name} or a
// bare 0-based handle).
export function resolveBankItem(bank, ref) {
  if (!bank || !bank.length) return null;
  const h = refHandle(ref);
  const name = refName(ref).toLowerCase();
  const byHandle = (x) => bank.find((it) => it.handle === x);
  const shifted = typeof h === 'number' ? byHandle(h + 1) : null;
  if (name) {
    if (shifted && shifted.name.toLowerCase() === name) return shifted;
    const exact = typeof h === 'number' ? byHandle(h) : null;
    if (exact && exact.name.toLowerCase() === name) return exact;
    const named = bank.filter((it) => it.name.toLowerCase() === name);
    if (named.length === 1) return named[0];
  }
  if (shifted) return shifted;
  return null;
}

class Voice {
  constructor(audio, handle, item, sound, loops, uninterruptible) {
    this.audio = audio;
    this.handle = handle;           // bank handle
    this.item = item;
    this.sound = sound;             // decoded entry
    this.loops = loops;
    this.uninterruptible = uninterruptible;
    this.channel = -1;
    this.rate = 1;                  // frequency multiplier
    this.pos = 0;                   // seconds of content played (all loops)
    this.base = audio.clock();
    this.paused = false;
    this.node = null;
    this.gain = null;
    this.panner = null;
  }
  get duration() { return this.sound?.duration ?? 0; }
  get total() { return this.loops === INFINITE ? INFINITE : this.duration * this.loops; }
  position(now = this.audio.clock()) {
    return this.paused ? this.pos : this.pos + (now - this.base) * this.rate;
  }
  rebase() { const now = this.audio.clock(); this.pos = this.position(now); this.base = now; }
  ended() {
    if (this.sound?.pending) return false;
    if (!this.duration) return true;
    return this.position() >= this.total;
  }
}

export class Audio {
  constructor(game, { log = () => {}, clock = wallClock, createContext = null } = {}) {
    this.game = game;
    this.log = log;
    this.clock = clock;
    this.ownsContext = !createContext; // a sub-application borrows the parent's
    this.createContext = createContext || (() => {
      const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
      return AC ? new AC() : null;
    });
    this.ctx = null;
    this.sampleBus = null;
    this.musicBus = null;
    this.gestureHooked = false;

    const flags = game?.header?.flags || {};
    const newFlags = game?.header?.newFlags || {};
    this.multipleSounds = !!flags.multiSamples;
    this.blockMixer = !!game?.header?.blockMixer;
    this.mixStart = 0;
    this.samplesOverFrames = !!newFlags.samplesOverFrames;

    this.channels = Array.from({ length: NCHANNELS }, () => ({ voice: null, locked: false, volume: 100, pan: 0 }));
    this.mainVolume = 100;
    this.mainPan = 0;
    this.decoded = new Map();      // bank handle -> decoded entry | null
    this.songs = new Map();        // music bank handle -> parsed SMF | null
    this.music = null;             // { handle, item, song, loops, pos, base, paused, player }
    this.musicVolume = 100;
    this.musicEnds = new Map();    // music bank handle -> natural end count
    this.reported = new Set();
    this.samplesOn = true;
    this.musicOn = true;
    this.muted = false;
    this.held = false;             // player UI pause
    this.tracks = new Tracks(this); // files played by extensions (ext-music.js)
  }

  // ------------------------------------------------------------- context

  ensureContext() {
    // after dispose() the runtime is gone: late timers/callbacks of the old
    // game must not touch (or recreate) a context
    if (this.disposed) return null;
    if (this.ctx && this.ctx.state === 'closed') this.ctx = null;
    if (!this.ctx) {
      try { this.ctx = this.createContext(); } catch (e) {
        this.reportOnce('ctx', () => this.log(t('rt.audioNoCtx', { detail: e.message })));
        this.ctx = null;
      }
      if (!this.ctx) return null;
      const ctx = this.ctx;
      this.sampleBus = ctx.createGain();
      this.sampleBus.connect(ctx.destination);
      this.musicBus = ctx.createGain();
      this.musicBus.connect(ctx.destination);
      this.applyBusGains();
      // (the listener goes with dispose(): the 'closed' event of a released
      // context arrives late and must not overwrite the successor's state)
      const onState = () => {
        if (this.disposed || this.ctx !== ctx) return;
        this.noteState();
        if (ctx.state === 'running') this.materializeAll();
      };
      if (ctx.addEventListener) ctx.addEventListener('statechange', onState);
      else ctx.onstatechange = onState;
      this.stateHandler = onState;
      this.hookGestures();
      this.noteState();
    }
    if (this.ctx.state === 'suspended') {
      try { this.ctx.resume()?.catch?.(() => {}); } catch { /* needs a gesture */ }
    }
    return this.ctx;
  }

  get running() { return !!this.ctx && this.ctx.state === 'running'; }

  noteState() {
    try { telemetry.audio.contextState = this.ctx ? this.ctx.state : 'none'; } catch { /* noop */ }
  }

  // Autoplay policy: resume on the first user gesture (and keep listening —
  // browsers may suspend again, e.g. on iOS after an interruption).
  hookGestures() {
    if (this.gestureHooked || typeof window === 'undefined' || !window.addEventListener) return;
    this.gestureHooked = true;
    const resume = () => {
      if (this.ctx && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
        try { this.ctx.resume()?.then?.(() => { this.noteState(); this.materializeAll(); }, () => {}); } catch { /* noop */ }
      }
    };
    this.gestureHandler = resume;
    for (const ev of ['pointerdown', 'mousedown', 'keydown', 'touchend']) {
      window.addEventListener(ev, resume, { capture: true, passive: true });
    }
  }

  dispose() {
    this.stopAll();
    this.tracks.dispose();
    if (this.gestureHandler && typeof window !== 'undefined') {
      for (const ev of ['pointerdown', 'mousedown', 'keydown', 'touchend']) {
        window.removeEventListener(ev, this.gestureHandler, { capture: true });
      }
    }
    this.gestureHooked = false;
    if (this.stateHandler && this.ctx) {
      try {
        if (this.ctx.removeEventListener) this.ctx.removeEventListener('statechange', this.stateHandler);
        else if (this.ctx.onstatechange === this.stateHandler) this.ctx.onstatechange = null;
      } catch { /* noop */ }
    }
    this.stateHandler = null;
    // the runtime is gone: release its own AudioContext (each Runtime makes
    // one; left open, every game switch would leave another one running)
    if (this.ownsContext && this.ctx && this.ctx.state !== 'closed') {
      try { this.ctx.close()?.catch?.(() => {}); } catch { /* noop */ }
    }
    this.disposed = true;
    if (this.ownsContext) this.ctx = null;
  }

  // Eintrag ins Ablaufprotokoll (siehe Dateikopf)
  note(art, data) {
    const list = (telemetry.audio.protokoll ||= []);
    if (list.length >= PROTOKOLL_MAX) list.shift();
    list.push({ t: Math.round(this.clock() * 1000), art, ...data });
  }

  noteVoice(art, v, data) {
    this.note(art, { name: v.item.name || String(v.handle), kanal: v.channel + 1, ...data });
  }

  reportOnce(key, fn) {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    fn();
  }

  // ------------------------------------------------------------- decoding

  // Most common sample rate / bit depth of the bank's well-formed WAVs —
  // used for files whose fmt header is garbage.
  bankDefaults() {
    if (this.defaults) return this.defaults;
    const rates = new Map(), bits = new Map();
    for (const s of this.game.sounds || []) {
      const f = s.format;
      if (!f || f.formatTag !== 1 || f.channels < 1 || f.channels > 2) continue;
      rates.set(f.sampleRate, (rates.get(f.sampleRate) || 0) + 1);
      bits.set(f.bitsPerSample, (bits.get(f.bitsPerSample) || 0) + 1);
    }
    const top = (m, d) => [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? d;
    this.defaults = { fallbackRate: top(rates, 11025), fallbackBits: top(bits, 8) };
    return this.defaults;
  }

  // Decoded entry: { duration, sampleRate, channels, buffer } or
  // { pending: true } while the browser decodes a non-WAV file; null if the
  // sample cannot be decoded.
  decode(item) {
    if (this.decoded.has(item.handle)) return this.decoded.get(item.handle);
    let entry = null;
    const data = item.data;
    if ((item.flags & 0x20) !== 0) {
      telemetry.audioError('sample', item.name || item.handle, new Error('PlayFromDisk-Sample (externe Datei) nicht verfügbar'));
    } else if (isWav(data)) {
      try {
        const w = decodeWav(data, this.bankDefaults());
        entry = { duration: w.length / w.sampleRate, sampleRate: w.sampleRate, channels: w.channels, buffer: null };
        if (w.guessed) this.log(t('rt.audioBadWav', { name: item.name || item.handle, bits: w.format.bits, rate: w.sampleRate }));
      } catch (e) {
        if (!e.unsupported) {
          telemetry.audioError('sample', item.name || item.handle, e);
          this.log(t('rt.audioUndecodable', { name: item.name || item.handle, detail: e.message }));
        } else entry = this.decodeAsync(item);
      }
    } else {
      entry = this.decodeAsync(item);
    }
    this.decoded.set(item.handle, entry);
    return entry;
  }

  // Non-WAV (OGG, MP3, ...): the browser decodes asynchronously.
  decodeAsync(item) {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    const entry = { pending: true, duration: 0, buffer: null };
    ctx.decodeAudioData(item.data.slice().buffer).then((buf) => {
      entry.pending = false;
      entry.buffer = buf;
      entry.duration = buf.duration;
      entry.sampleRate = buf.sampleRate;
      for (const ch of this.channels) {
        if (ch.voice && ch.voice.sound === entry) { ch.voice.base = this.clock(); this.materialize(ch.voice); }
      }
    }, (e) => {
      this.decoded.set(item.handle, null);
      telemetry.audioError('sample', item.name || item.handle, e);
      this.log(t('rt.audioUndecodable', { name: item.name || item.handle, detail: e?.message }));
      for (const ch of this.channels) if (ch.voice && ch.voice.sound === entry) this.stopVoice(ch.voice);
    });
    return entry;
  }

  bufferFor(sound) {
    if (sound.buffer || sound.pending) return sound.buffer;
    const ctx = this.ctx;
    const buf = ctx.createBuffer(sound.channels.length, sound.channels[0].length, sound.sampleRate);
    sound.channels.forEach((data, i) => {
      if (buf.copyToChannel) buf.copyToChannel(data, i);
      else buf.getChannelData(i).set(data);
    });
    sound.buffer = buf;
    return buf;
  }

  // `ref.external`: a file from the game folder (MCI extension), passed as
  // a ready bank-like item { handle, name, data }
  soundItem(ref) {
    if (ref?.external) return ref;
    const item = resolveBankItem(this.game.sounds, ref);
    if (!item) this.missing('sample', ref);
    return item;
  }

  musicItem(ref) {
    if (ref?.external) return ref;
    const item = resolveBankItem(this.game.music, ref);
    if (!item) this.missing('music', ref);
    return item;
  }

  missing(kind, ref) {
    const name = refName(ref);
    const key = `${kind}:${refHandle(ref)}:${name}`;
    // An empty name is a reference to an item deleted in the editor — the
    // original runtime silently does nothing as well.
    if (!name) {
      this.reportOnce(key, () => this.log(t('rt.audioDeleted', { kind, handle: refHandle(ref) })));
      return;
    }
    this.reportOnce(key, () => telemetry.audioError(kind, `${name} (handle ${refHandle(ref)})`,
      new Error(kind === 'music' ? 'Musik nicht in der Musikbank' : 'Sound nicht in der Soundbank')));
  }

  // ------------------------------------------------------------- samples

  reap() {
    for (const ch of this.channels) {
      if (ch.voice && ch.voice.ended()) {
        // `bei`: rechnerisches Ende (bemerkt wird es erst bei der nächsten Abfrage)
        this.noteVoice('ende', ch.voice, { bei: Math.round((ch.voice.base + (ch.voice.total - ch.voice.pos) / ch.voice.rate) * 1000) });
        this.dematerialize(ch.voice);
        ch.voice = null;
      }
    }
  }

  // ref: sample parameter value ({handle, flags, name}) or 0-based handle.
  // tick: optional id of the current game tick. Playing a running sample
  // again restarts it (Clickteam), but within one tick (e.g. 40 collisions
  // at once, each with PlaySample) it starts only once instead of 40 times.
  playSample(ref, { loops = 1, channel = -1, uninterruptible, tick } = {}) {
    if (!this.samplesOn) return;
    const item = this.soundItem(ref);
    if (!item) return;
    if (tick !== undefined) {
      if (this.tickKey !== tick) { this.tickKey = tick; this.tickStarted = new Set(); }
      if (this.tickStarted.has(item.handle)
          && this.channels.some((c) => c.voice && c.voice.handle === item.handle)) {
        this.note('verworfen', { name: item.name || String(item.handle), grund: 'tick' });
        return;
      }
      this.tickStarted.add(item.handle);
    }
    const sound = this.decode(item);
    if (!sound) return;
    const prio = uninterruptible ?? ((typeof ref === 'object' && ref) ? (ref.flags & 1) !== 0 : false);
    this.ensureContext();
    this.reap();
    if (this.blockMixer) { this.playMixed(item, sound, loops); return; }

    let ch = Math.trunc(channel);
    if (!this.multipleSounds) ch = 0;
    if (ch < 0) {
      ch = this.channels.findIndex((c) => !c.voice && !c.locked);
      if (ch < 0) ch = this.channels.findIndex((c) => !c.locked && c.voice && !c.voice.uninterruptible);
      if (ch < 0) { this.note('verworfen', { name: item.name || String(item.handle), grund: 'kein-kanal' }); return; }
      // an automatically chosen channel starts at full (main) volume / main pan
      this.channels[ch].volume = 100;
      this.channels[ch].pan = this.mainPan;
    }
    if (ch >= NCHANNELS) return;
    const slot = this.channels[ch];
    if (slot.voice) {
      if (slot.voice.uninterruptible) {
        this.note('verworfen', { name: item.name || String(item.handle), grund: 'ununterbrechbar', laeuft: slot.voice.item.name });
        return;
      }
      this.stopVoice(slot.voice, slot.voice.handle === item.handle ? 'neustart' : 'ersetzt');
    }
    // a sample plays only once: restart it if it runs elsewhere
    for (const c of this.channels) if (c.voice && c.voice.handle === item.handle) this.stopVoice(c.voice, 'neustart');

    const v = new Voice(this, item.handle, item, sound, loopCount(loops), prio);
    v.channel = ch;
    slot.voice = v;
    if (this.held) { v.paused = true; v.heldPause = true; }
    telemetry.audioEvent('sample', item.name || String(item.handle));
    this.noteVoice('start', v, {
      schleifen: v.loops === INFINITE ? 0 : v.loops, lautst: slot.volume, pan: slot.pan,
      hz: sound.sampleRate || 0, bits: item.format?.bitsPerSample || 0, spuren: item.format?.channels || 0,
      dauer: Math.round(v.duration * 1000), ...(prio ? { ununterbrechbar: true } : {}),
    });
    this.materialize(v);
  }

  // Klik & Play mit Kopf-Bit 0x400: die Laufzeit mischt bis zu vier Stimmen
  // in 0,2-s-Blöcke, von denen immer drei beim Tongerät liegen. Am Original
  // gemessen (tools/wine/ton, Mitschnitt gegen das Sample gelegt):
  // - Läuft nichts, beginnt das Sample sofort; nach dem Ende der letzten
  //   Stimme schließt das Gerät, das nächste Sample beginnt wieder sofort.
  // - Läuft etwas, kommt jeder weitere Auftrag als eigene Stimme dazu – auch
  //   dasselbe Sample noch einmal; nichts wird neu gestartet oder ersetzt.
  //   Zu hören ist die Stimme ab dem nächsten Block, den der Mischer füllt:
  //   nächste Blockgrenze seit Gerätestart + 0,4 s („Immer → Sample“: Stimme 1
  //   sofort, Stimmen 2–4 gemeinsam 0,6 s später, dreifacher Pegel).
  // - Sind vier Stimmen belegt, verfällt der Auftrag.
  playMixed(item, sound, loops) {
    const now = this.clock();
    const slots = this.channels.slice(0, MIX_VOICES);
    const name = item.name || String(item.handle);
    let delay = 0;
    if (!slots.some((c) => c.voice)) this.mixStart = now;
    else {
      const rel = now - this.mixStart;
      delay = (Math.ceil(rel / MIX_BLOCK - 1e-6) + MIX_AHEAD) * MIX_BLOCK - rel;
    }
    const ch = slots.findIndex((c) => !c.voice);
    if (ch < 0) {
      // „Immer → Sample“ verwirft 50-mal je Sekunde: im Protokoll zusammenfassen
      const last = telemetry.audio.protokoll?.at(-1);
      if (last && last.art === 'verworfen' && last.grund === 'mischer-voll' && last.name === name) last.mal = (last.mal || 1) + 1;
      else this.note('verworfen', { name, grund: 'mischer-voll' });
      return;
    }
    const v = new Voice(this, item.handle, item, sound, loopCount(loops), false);
    v.channel = ch;
    v.base = now + delay;
    slots[ch].voice = v;
    slots[ch].volume = 100;
    slots[ch].pan = this.mainPan;
    if (this.held) { v.rebase(); v.paused = true; v.heldPause = true; }
    telemetry.audioEvent('sample', name);
    this.noteVoice('start', v, {
      schleifen: v.loops === INFINITE ? 0 : v.loops, lautst: 100, pan: slots[ch].pan,
      hz: sound.sampleRate || 0, bits: item.format?.bitsPerSample || 0, spuren: item.format?.channels || 0,
      dauer: Math.round(v.duration * 1000), ...(delay ? { ab: Math.round((now + delay) * 1000) } : {}),
    });
    this.materialize(v);
  }

  materialize(v) {
    if (v.node || v.paused || !this.running || v.sound.pending) return;
    const pos = v.position();   // negativ: die Stimme setzt erst noch ein (playMixed)
    if (v.total !== INFINITE && pos >= v.total) return;
    const ctx = this.ctx;
    const buf = this.bufferFor(v.sound);
    if (!buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = v.rate;
    const multi = v.loops > 1 && v.duration > 0;
    if (multi) src.loop = true;
    const gain = ctx.createGain();
    const slot = this.channels[v.channel];
    gain.gain.value = (slot?.volume ?? 100) / 100;
    let out = gain;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, (slot?.pan ?? 0) / 100));
      gain.connect(p);
      out = p;
      v.panner = p;
    }
    src.connect(gain);
    out.connect(this.sampleBus);
    const offset = pos > 0 && v.duration > 0 ? pos % v.duration : 0;
    src.start(pos < 0 ? ctx.currentTime - pos / v.rate : 0, offset);
    if (multi && v.total !== INFINITE) src.stop(ctx.currentTime + (v.total - pos) / v.rate);
    src.onended = () => {
      if (v.node !== src) return;
      v.node = null;
      try { out.disconnect(); } catch { /* noop */ }
    };
    v.node = src;
    v.gain = gain;
    v.out = out;
  }

  materializeAll() {
    this.reap();
    for (const ch of this.channels) if (ch.voice) this.materialize(ch.voice);
    this.materializeMusic();
    this.tracks.materialize();
  }

  dematerialize(v) {
    const n = v.node;
    if (!n) return;
    v.node = null;
    try { n.onended = null; n.stop(); } catch { /* already stopped */ }
    try { v.out.disconnect(); } catch { /* noop */ }
  }

  stopVoice(v, grund = 'aktion') {
    this.dematerialize(v);
    const slot = this.channels[v.channel];
    if (slot && slot.voice === v) {
      slot.voice = null;
      this.noteVoice('stopp', v, { grund, pos: Math.round(v.position() * 1000) });
    }
  }

  voicesOf(ref) {
    const item = ref?.external ? ref : resolveBankItem(this.game.sounds, ref);
    if (!item) return [];
    this.reap();
    return this.channels.map((c) => c.voice).filter((v) => v && v.handle === item.handle);
  }

  stopAllSamples(grund = 'aktion') {
    this.reap();
    for (const ch of this.channels) if (ch.voice) this.stopVoice(ch.voice, grund);
  }

  stopSample(ref) { for (const v of this.voicesOf(ref)) this.stopVoice(v); }
  pauseSample(ref) { for (const v of this.voicesOf(ref)) this.pauseVoice(v); }
  resumeSample(ref) { for (const v of this.voicesOf(ref)) this.resumeVoice(v); }

  pauseVoice(v) {
    if (v.paused) { v.heldPause = false; return; } // game pause during UI pause wins
    v.rebase();
    v.paused = true;
    this.noteVoice('pause', v, { pos: Math.round(v.pos * 1000) });
    this.dematerialize(v);
  }

  resumeVoice(v) {
    if (!v.paused) return;
    if (this.held) { v.heldPause = true; return; }
    v.paused = false;
    v.base = this.clock();
    this.noteVoice('weiter', v);
    this.materialize(v);
  }

  channelVoice(n) {
    this.reap();
    const ch = this.channels[Math.trunc(n)];
    return ch ? ch.voice : null;
  }

  // Channel numbers here are 0-based (actions pass value - 1).
  stopChannel(n) { const v = this.channelVoice(n); if (v) this.stopVoice(v); }
  pauseChannel(n) { const v = this.channelVoice(n); if (v) this.pauseVoice(v); }
  resumeChannel(n) { const v = this.channelVoice(n); if (v) this.resumeVoice(v); }
  lockChannel(n) { const ch = this.channels[Math.trunc(n)]; if (ch) ch.locked = true; }
  unlockChannel(n) { const ch = this.channels[Math.trunc(n)]; if (ch) ch.locked = false; }

  setChannelVolume(n, vol) {
    const ch = this.channels[Math.trunc(n)];
    if (!ch) return;
    ch.volume = Math.max(0, Math.min(100, Number(vol) || 0));
    this.note('lautst', { kanal: Math.trunc(n) + 1, wert: ch.volume, ...(ch.voice ? { name: ch.voice.item.name } : {}) });
    if (ch.voice?.gain) ch.voice.gain.gain.value = ch.volume / 100;
  }

  setChannelPan(n, pan) {
    const ch = this.channels[Math.trunc(n)];
    if (!ch) return;
    ch.pan = Math.max(-100, Math.min(100, Number(pan) || 0));
    if (ch.voice?.panner) ch.voice.panner.pan.value = ch.pan / 100;
  }

  setChannelPosition(n, ms) { const v = this.channelVoice(n); if (v) this.seekVoice(v, ms); }

  seekVoice(v, ms) {
    const d = v.duration;
    if (!d) return;
    const t = Math.max(0, Math.min(d, (Number(ms) || 0) / 1000));
    v.rebase();
    v.pos = Math.floor(v.pos / d) * d + t;
    v.base = this.clock();
    this.dematerialize(v);
    this.materialize(v);
  }

  setVoiceFrequency(v, hz) {
    const rate = v.sound?.sampleRate ? Math.max(0.01, (Number(hz) || 0) / v.sound.sampleRate) : 1;
    v.rebase();
    v.rate = rate;
    this.noteVoice('frequenz', v, { hz: Math.round((v.sound?.sampleRate || 0) * rate) });
    if (v.node) v.node.playbackRate.value = rate;
    if (v.node && v.loops > 1 && v.total !== INFINITE) { this.dematerialize(v); this.materialize(v); }
  }

  setChannelFrequency(n, hz) { const v = this.channelVoice(n); if (v) this.setVoiceFrequency(v, hz); }

  setSampleVolume(ref, vol) { for (const v of this.voicesOf(ref)) this.setChannelVolume(v.channel, vol); }
  setSamplePan(ref, pan) { for (const v of this.voicesOf(ref)) this.setChannelPan(v.channel, pan); }
  setSamplePosition(ref, ms) { for (const v of this.voicesOf(ref)) this.seekVoice(v, ms); }
  setSampleFrequency(ref, hz) { for (const v of this.voicesOf(ref)) this.setVoiceFrequency(v, hz); }

  setMainVolume(vol) {
    this.mainVolume = Math.max(0, Math.min(100, Number(vol) || 0));
    this.note('hauptlautst', { wert: this.mainVolume });
    this.applyBusGains();
  }

  // Player UI mute (independent of the game's own volume settings).
  setMuted(muted) {
    this.muted = !!muted;
    this.tracks.applyLevel();
    this.applyBusGains();
  }

  // KCMIXER (ext-apps.js): Wave-/MIDI-Regler als Faktor 0–100 auf die Schienen
  setMixerVolume(kind, vol) {
    const v = Math.max(0, Math.min(100, Number(vol) || 0));
    if (kind === 'midi') this.mixerMidi = v; else this.mixerWave = v;
    this.applyBusGains();
  }

  applyBusGains() {
    const wave = (this.mixerWave ?? 100) / 100, midi = (this.mixerMidi ?? 100) / 100;
    if (this.sampleBus) this.sampleBus.gain.value = this.muted ? 0 : (this.mainVolume / 100) * wave;
    if (this.musicBus) this.musicBus.gain.value = this.muted ? 0 : (this.musicVolume / 100) * midi;
  }

  setMainPan(pan) {
    this.mainPan = Math.max(-100, Math.min(100, Number(pan) || 0));
    for (let i = 0; i < NCHANNELS; i++) this.setChannelPan(i, this.mainPan);
  }

  // --- queries (conditions/expressions)
  samplesPlaying() { this.reap(); return this.channels.some((c) => c.voice && !c.voice.paused); }
  isSamplePlaying(ref) { return this.voicesOf(ref).some((v) => !v.paused); }
  isSamplePaused(ref) { return this.voicesOf(ref).some((v) => v.paused); }
  isChannelPlaying(n) { const v = this.channelVoice(n); return !!v && !v.paused; }
  isChannelPaused(n) { const v = this.channelVoice(n); return !!v && v.paused; }
  getChannelVolume(n) { return this.channels[Math.trunc(n)]?.volume ?? 0; }
  getChannelPan(n) { return this.channels[Math.trunc(n)]?.pan ?? 0; }
  getChannelPosition(n) { const v = this.channelVoice(n); return v && v.duration ? Math.round((Math.max(0, v.position()) % v.duration) * 1000) : 0; }
  getChannelDuration(n) { const v = this.channelVoice(n); return v ? Math.round(v.duration * 1000) : 0; }
  getChannelFrequency(n) { const v = this.channelVoice(n); return v ? Math.round((v.sound.sampleRate || 0) * v.rate) : 0; }
  firstVoice(ref) { return this.voicesOf(ref)[0] || null; }
  getSampleVolume(ref) { const v = this.firstVoice(ref); return v ? this.getChannelVolume(v.channel) : 0; }
  getSamplePan(ref) { const v = this.firstVoice(ref); return v ? this.getChannelPan(v.channel) : 0; }
  getSamplePosition(ref) { const v = this.firstVoice(ref); return v ? this.getChannelPosition(v.channel) : 0; }
  getSampleDuration(ref) {
    const item = resolveBankItem(this.game.sounds, ref);
    const s = item && this.decode(item);
    return s ? Math.round(s.duration * 1000) : 0;
  }
  getSampleFrequency(ref) { const v = this.firstVoice(ref); return v ? this.getChannelFrequency(v.channel) : 0; }

  soundName(handle) {
    return (this.game.sounds || []).find((s) => s.handle === handle)?.name || String(handle);
  }

  // --------------------------------------------------------------- music

  song(item) {
    if (this.songs.has(item.handle)) return this.songs.get(item.handle);
    let song = null;
    try {
      song = parseSMF(item.data);
    } catch (e) {
      telemetry.audioError('music', item.name || item.handle, e);
      this.log(t('rt.musicUnreadable', { name: item.name || item.handle, detail: e.message }));
    }
    this.songs.set(item.handle, song);
    return song;
  }

  playMusic(ref, loops = 1) {
    if (!this.musicOn) return;
    const item = this.musicItem(ref);
    if (!item) return;
    const song = this.song(item);
    if (!song) return;
    this.stopMusic('ersetzt');
    this.ensureContext();
    this.music = {
      handle: item.handle, item, song, loops: loopCount(loops),
      duration: Math.max(0.05, song.duration), pos: 0, base: this.clock(), paused: false, player: null,
    };
    if (this.held) { this.music.paused = true; this.music.heldPause = true; }
    telemetry.audioEvent('music', item.name || String(item.handle));
    this.note('musik-start', {
      name: item.name || String(item.handle), schleifen: this.music.loops === INFINITE ? 0 : this.music.loops,
      dauer: Math.round(song.duration * 1000),
    });
    this.materializeMusic();
  }

  musicPosition(m = this.music) {
    return m.paused ? m.pos : m.pos + (this.clock() - m.base);
  }

  reapMusic() {
    const m = this.music;
    if (!m || m.loops === INFINITE || m.paused) return;
    if (this.musicPosition(m) >= m.duration * m.loops) {
      this.dematerializeMusic();
      this.music = null;
      this.note('musik-ende', { name: m.item.name || String(m.handle) });
      this.musicEnds.set(m.handle, (this.musicEnds.get(m.handle) || 0) + 1);
    }
  }

  materializeMusic() {
    this.reapMusic();
    const m = this.music;
    if (!m || m.player || m.paused || !this.running) return;
    const pos = this.musicPosition(m);
    const done = Math.floor(pos / m.duration);
    const remaining = m.loops === INFINITE ? INFINITE : m.loops - done;
    if (remaining <= 0) return;
    try {
      m.player = new MidiPlayer(this.ctx, this.musicBus);
      m.player.playSong(m.song, { loops: remaining, offset: pos - done * m.duration });
    } catch (e) {
      m.player = null;
      telemetry.audioError('music', m.item.name || m.handle, e);
      this.log(t('rt.midiUnavailable', { name: m.item.name || m.handle, detail: e.message }));
    }
  }

  dematerializeMusic() {
    const m = this.music;
    if (m && m.player) { try { m.player.stop(); } catch { /* noop */ } m.player = null; }
  }

  stopMusic(grund = 'aktion') {
    const m = this.music;
    if (m) this.note('musik-stopp', { name: m.item.name || String(m.handle), grund, pos: Math.round(this.musicPosition(m) * 1000) });
    this.dematerializeMusic();
    this.music = null;
  }

  pauseMusic() {
    const m = this.music;
    if (m && m.paused) { m.heldPause = false; return; }
    if (!m) return;
    m.pos = this.musicPosition(m);
    m.paused = true;
    this.note('musik-pause', { name: m.item.name || String(m.handle), pos: Math.round(m.pos * 1000) });
    this.dematerializeMusic();
  }

  resumeMusic() {
    const m = this.music;
    if (!m || !m.paused) return;
    if (this.held) { m.heldPause = true; return; }
    m.paused = false;
    m.base = this.clock();
    this.note('musik-weiter', { name: m.item.name || String(m.handle) });
    this.materializeMusic();
  }

  // handle-less: any music; with a reference: that music.
  musicPlaying(ref) {
    this.reapMusic();
    const m = this.music;
    if (!m || m.paused) return false;
    if (ref === undefined || ref === null) return true;
    const item = resolveBankItem(this.game.music, ref);
    return !!item && item.handle === m.handle;
  }

  musicPaused(ref) {
    this.reapMusic();
    const m = this.music;
    if (!m || !m.paused) return false;
    if (ref === undefined || ref === null) return true;
    const item = resolveBankItem(this.game.music, ref);
    return !!item && item.handle === m.handle;
  }

  // Natural end counter for "music finished" (edge-triggered per event).
  musicEndCount(ref) {
    this.reapMusic();
    if (ref === undefined || ref === null) {
      let n = 0;
      for (const c of this.musicEnds.values()) n += c;
      return n;
    }
    const item = resolveBankItem(this.game.music, ref);
    return item ? (this.musicEnds.get(item.handle) || 0) : 0;
  }

  // ----------------------------------------------------------------- all

  // Game actions "pause/resume all sounds".
  pauseAllSounds() {
    for (const ch of this.channels) if (ch.voice) this.pauseVoice(ch.voice);
    this.pauseMusic();
  }

  resumeAllSounds() {
    for (const ch of this.channels) if (ch.voice) this.resumeVoice(ch.voice);
    this.resumeMusic();
  }

  // Player UI pause (pause button, hidden tab): freezes every sample and the
  // music at their position and resumes exactly there. Independent of the
  // game's own pause state — a sample the game paused stays paused.
  pauseAll() {
    if (this.held) return;
    this.held = true;
    this.tracks.hold();
    for (const ch of this.channels) {
      const v = ch.voice;
      if (v && !v.paused) { this.pauseVoice(v); v.heldPause = true; }
    }
    const m = this.music;
    if (m && !m.paused) { this.pauseMusic(); m.heldPause = true; }
  }

  resumeAll() {
    if (!this.held) return;
    this.held = false;
    this.tracks.release();
    for (const ch of this.channels) {
      const v = ch.voice;
      if (v && v.heldPause) { v.heldPause = false; this.resumeVoice(v); }
    }
    const m = this.music;
    if (m && m.heldPause) { m.heldPause = false; this.resumeMusic(); }
  }

  setSamplesOn(on) { this.samplesOn = !!on; if (!on) this.stopAllSamples('aus'); }
  setMusicOn(on) { this.musicOn = !!on; if (!on) this.stopMusic('aus'); }

  // Called by the runtime when a new frame starts.
  frameChanged() {
    this.tickKey = undefined;
    this.note('frame', {});
    if (!this.samplesOverFrames) this.stopAll('frame');
  }

  stopAll(grund = 'aktion') {
    this.stopAllSamples(grund);
    this.stopMusic(grund);
  }
}
