// Music and sound files played by extensions (ext-music.js): tracker
// modules (modplayer.js), streams (MP3/OGG/WAV through a media element) and
// samples (decoded buffers). Independent of the 32 sample channels and the
// MIDI music of audio.js, but on the same AudioContext and under the same
// mute, pause and autoplay rules.
//
// Like in audio.js the state is logical and runs on the audio clock:
// "finished?" answers the same without an audible context.

import { parseModule, ModulePlayer } from './modplayer.js';
import { decodeWav, isWav } from './wav.js';
import { telemetry } from './telemetry.js';
import { t } from '../i18n.js';

const CHUNK = 0.25;       // seconds rendered at a time
const AHEAD = 1.25;       // seconds kept scheduled (hidden tabs: one timer call per second)
const MAX_LENGTH = 1800;  // longest module length that is measured [s]
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v) || 0));

export const isModule = (d) => {
  const at = (o, s) => [...s].every((c, i) => d[o + i] === c.charCodeAt(0));
  return at(0, 'Extended Module:') || at(0, 'IMPM') || at(44, 'SCRM')
    || (d.length > 1084 && /^(M\.K\.|M!K!|M&K!|FLT[48]|\d{1,2}CH[N]?|\d\dCH|CD81|OKTA|N\.T\.)/.test(String.fromCharCode(...d.subarray(1080, 1084))));
};

// length of one pass in seconds (ticks only, nothing is mixed)
export const moduleLength = (song) => moduleTimes(song).length;
// also when each place of the order list begins (first time it is played)
function moduleTimes(song) {
  if (song.times) return song.times;
  const p = new ModulePlayer(song, 1000);
  const starts = new Map();
  let time = 0;
  while (!p.ended && p.loopsPlayed === 0 && time < MAX_LENGTH) {
    if (!starts.has(p.order)) starts.set(p.order, time);
    p.doTick();
    time += 2.5 / p.tempo;
  }
  return (song.times = { length: time, starts });
}

class Track {
  constructor(tracks, name, loops) {
    this.tracks = tracks;
    this.audio = tracks.audio;
    this.name = name;
    this.loops = loops;       // Infinity: endless
    this.volume = 100;
    this.pan = 0;
    this.rate = 1;
    this.pos = 0;             // seconds played (all loops) at `base`
    this.base = null;         // clock at the last start; null: stands still
    this.started = false;
    this.paused = false;
    this.pending = false;     // still being decoded
    this.gain = null;
  }
  get duration() { return 0; }
  position() { return this.pos + (this.base === null ? 0 : (this.audio.clock() - this.base) * this.rate); }
  // place within the current pass
  offset() { const d = this.duration; return d ? this.position() % d : this.position(); }
  get finished() {
    if (!this.started || this.pending || this.loops === Infinity) return false;
    return this.position() >= this.duration * this.loops;
  }
  get playing() { return this.started && !this.paused && !this.finished; }

  play(loops = this.loops) {
    this.stop();
    this.loops = loops;
    this.started = true;
    this.paused = false;
    this.pos = 0;
    this.rewind?.();
    this.tracks.active.add(this);
    this.audio.ensureContext();
    telemetry.audioEvent('music', this.name);
    this.audio.note('datei-start', { name: this.name, schleifen: loops === Infinity ? 0 : loops, lautst: this.volume });
    this.run();
  }
  stop() {
    if (this.started && !this.finished) this.audio.note('datei-stopp', { name: this.name, pos: Math.round(this.position() * 1000) });
    this.silence();
    this.started = false;
    this.paused = false;
    this.base = null;
    this.pos = 0;
    this.tracks.active.delete(this);
  }
  pause() { if (this.started && !this.paused) { this.paused = true; this.halt(); } }
  resume() { if (this.started && this.paused) { this.paused = false; this.run(); } }
  run() {
    if (!this.started || this.paused || this.tracks.held || this.pending) return;
    if (this.base === null) this.base = this.audio.clock();
    if (this.audio.running) this.sound();
  }
  halt() { // keep the place
    this.pos = this.position();
    this.base = null;
    this.silence();
  }
  output() {
    const ctx = this.audio.ctx;
    if (!this.gain) {
      this.gain = ctx.createGain();
      this.panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      if (this.panner) { this.gain.connect(this.panner); this.panner.connect(this.tracks.bus()); } else this.gain.connect(this.tracks.bus());
    }
    this.applyLevel();
    return this.gain;
  }
  applyLevel() {
    if (this.gain) this.gain.gain.value = this.volume / 100;
    if (this.panner) this.panner.pan.value = this.pan / 100;
  }
  // from now on without end, or only to the end of this pass
  setEndless(on) {
    const d = this.duration;
    this.loops = on ? Infinity : d ? Math.floor(this.position() / d) + 1 : 1;
  }
  setVolume(v) { this.volume = clamp(v, 0, 100); this.applyLevel(); }
  setPan(v) { this.pan = clamp(v, -100, 100); this.applyLevel(); }
  disconnect() {
    try { this.gain?.disconnect(); this.panner?.disconnect(); } catch { /* noop */ }
    this.gain = this.panner = null;
  }
  // fade to silence, then stop
  fadeOut(seconds) {
    if (!this.started) return;
    const g = this.gain?.gain;
    if (g?.linearRampToValueAtTime) {
      const now = this.audio.ctx.currentTime;
      g.setValueAtTime(g.value, now);
      g.linearRampToValueAtTime(0, now + Math.max(0.01, seconds));
    }
    this.fadeEnd = this.audio.clock() + seconds;
  }
}

class ModuleTrack extends Track {
  constructor(tracks, name, song, loops) {
    super(tracks, name, loops);
    this.song = song;
    this.player = null;
    this.chunks = [];         // { buffer, at, node }: scheduled, not yet over
  }
  get duration() { return moduleLength(this.song); }
  rewind() { this.player = null; this.chunks = []; if (this.jump) this.moveTo(this.jump[0]); }
  // the place of the order list that is heard now
  order() {
    if (!this.started) return 0;
    const at = this.offset();
    let best = 0, from = -1;
    for (const [order, start] of moduleTimes(this.song).starts) if (start <= at && start > from) { best = order; from = start; }
    return best;
  }
  moveTo(order) {
    const start = moduleTimes(this.song).starts.get(order);
    if (start === undefined) return;
    this.pos = start;
    if (this.base !== null) this.base = this.audio.clock();
  }
  setPosition(order, row) {
    this.jump = [order, row];
    this.moveTo(order);
    if (this.player) { this.silence(); this.chunks = []; this.player.setPosition(order, row); this.next = 0; }
  }
  engine() {
    if (!this.player) {
      this.player = new ModulePlayer(this.song, this.audio.ctx.sampleRate);
      if (this.jump) this.player.setPosition(...this.jump);
      this.jump = null;
    }
    return this.player;
  }
  sound() { this.fill(); }
  // render and schedule until AHEAD
  fill() {
    const ctx = this.audio.ctx;
    const out = this.gain ?? this.output();
    const p = this.engine();
    const now = ctx.currentTime;
    this.chunks = this.chunks.filter((c) => c.at + c.buffer.duration > now);
    if (!(this.next > now)) this.next = now + 0.03;
    while (this.next < now + AHEAD) {
      if (p.ended) break;
      const n = Math.round(CHUNK * ctx.sampleRate);
      const buffer = ctx.createBuffer(2, n, ctx.sampleRate);
      p.render(buffer.getChannelData(0), buffer.getChannelData(1));
      this.schedule({ buffer, at: this.next }, out, 0);
      this.next += buffer.duration;
    }
  }
  schedule(chunk, out, skip) {
    const node = this.audio.ctx.createBufferSource();
    node.buffer = chunk.buffer;
    node.connect(out);
    node.start(chunk.at, skip);
    chunk.node = node;
    this.chunks.push(chunk);
  }
  silence() {
    for (const c of this.chunks) { try { c.node.stop(); c.node.disconnect(); } catch { /* over */ } }
    this.kept = this.audio.ctx ? this.chunks.filter((c) => c.at + c.buffer.duration > this.audio.ctx.currentTime) : [];
    this.keptAt = this.audio.ctx?.currentTime ?? 0;
    this.chunks = [];
    this.next = 0;
    this.disconnect();
  }
  resume() {
    if (!this.started || !this.paused) return;
    this.replayKept();
    super.resume();
  }
  // what was rendered but not yet heard when the pause began
  replayKept() {
    const ctx = this.audio.ctx;
    if (!this.kept?.length || !this.audio.running || this.tracks.held) return;
    const out = this.output();
    let at = ctx.currentTime + 0.03;
    for (const { buffer, at: old } of this.kept) {
      const skip = Math.max(0, this.keptAt - old);
      this.schedule({ buffer, at }, out, skip);
      at += buffer.duration - skip;
    }
    this.next = at;
    this.kept = [];
  }
}

// a file through <audio>: long pieces are not decoded into memory
class StreamTrack extends Track {
  constructor(tracks, name, data, loops) {
    super(tracks, name, loops);
    this.length = 0;
    this.pending = true;
    if (isWav(data)) { try { const w = decodeWav(data); this.length = w.length / w.sampleRate; this.pending = false; } catch { /* the browser may know it */ } }
    if (typeof window === 'undefined' || !window.Audio) { this.pending = false; return; }
    this.url = URL.createObjectURL(new Blob([data], { type: isWav(data) ? 'audio/wav' : data[0] === 0x4f && data[1] === 0x67 ? 'audio/ogg' : 'audio/mpeg' }));
    const el = this.el = new window.Audio();
    el.preload = 'auto';
    el.onloadedmetadata = () => {
      if (Number.isFinite(el.duration)) this.length = el.duration;
      if (this.pending) { this.pending = false; this.run(); }
    };
    el.onerror = () => {
      this.pending = false; // counts as finished
      if (this.url) this.audio.log(t('rt.audioUndecodable', { name, detail: el.error?.message || '' }));
    };
    el.src = this.url;
  }
  get duration() { return this.length; }
  sound() {
    const el = this.el;
    if (!el || this.playingNode) return;
    const left = this.loops === Infinity ? Infinity : this.loops - Math.floor(this.position() / (this.length || 1));
    if (left <= 0) return;
    const out = this.output();
    this.source ??= this.audio.ctx.createMediaElementSource(el);
    this.source.connect(out);
    this.playingNode = true;
    el.loop = left > 1;
    el.playbackRate = this.rate;
    try { el.currentTime = this.offset(); } catch { /* not seekable yet */ }
    el.play()?.catch?.(() => { this.playingNode = false; });
  }
  tick() { // the last pass of several must not repeat
    if (this.el?.loop && this.loops !== Infinity && Math.floor(this.position() / (this.length || 1)) >= this.loops - 1) this.el.loop = false;
  }
  silence() {
    this.playingNode = false;
    this.el?.pause();
    try { this.source?.disconnect(); } catch { /* noop */ }
    this.disconnect();
  }
  free() {
    this.stop();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.el?.removeAttribute('src');
  }
}

class SampleTrack extends Track {
  constructor(tracks, name, data, loops) {
    super(tracks, name, loops);
    this.entry = tracks.sample(name, data, () => { if (this.started) this.run(); });
  }
  get duration() { return this.entry.duration || 0; }
  get pending() { return !!this.entry?.pending; }
  set pending(v) { /* the entry knows */ }
  get hz() { return this.entry.sampleRate || 44100; }
  setRate(rate) {
    this.pos = this.position();
    if (this.base !== null) this.base = this.audio.clock();
    this.rate = clamp(rate, 0.01, 100);
    if (this.node) this.node.playbackRate.value = this.rate;
  }
  sound() {
    if (this.node || this.finished || !this.duration) return;
    const ctx = this.audio.ctx;
    const node = ctx.createBufferSource();
    node.buffer = this.audio.bufferFor(this.entry);
    if (!node.buffer) return;
    node.playbackRate.value = this.rate;
    node.loop = this.loops > 1;
    node.connect(this.output());
    node.start(0, this.offset());
    if (node.loop && this.loops !== Infinity) node.stop(ctx.currentTime + (this.duration * this.loops - this.position()) / this.rate);
    this.node = node;
  }
  silence() {
    try { this.node?.stop(); } catch { /* over */ }
    this.node = null;
    this.disconnect();
  }
}

const SAMPLE_CACHE = 64;

export class Tracks {
  constructor(audio) {
    this.audio = audio;
    this.active = new Set();
    this.samples = new Map();   // name -> decoded entry
    this.songs = new WeakMap(); // file bytes -> parsed module
    this.held = false;          // player pause / hidden tab
    this.level = 100;
    this.timer = null;
  }

  bus() {
    const ctx = this.audio.ctx;
    if (this.busOf !== ctx) {
      this.busOf = ctx;
      this.busNode = ctx.createGain();
      this.busNode.connect(ctx.destination);
      this.applyLevel();
    }
    if (!this.timer && typeof setInterval === 'function') {
      this.timer = setInterval(() => this.tick(), 100);
      this.timer.unref?.();
    }
    return this.busNode;
  }
  applyLevel() { if (this.busNode) this.busNode.gain.value = this.audio.muted ? 0 : this.level / 100; }
  setLevel(v) { this.level = clamp(v, 0, 100); this.applyLevel(); }

  // a track for the file, or null (not readable)
  open(name, data, { loops = 1, sample = false } = {}) {
    if (!data) return null;
    if (isModule(data)) {
      let song = this.songs.get(data);
      if (song === undefined) {
        try { song = parseModule(data); } catch (e) { song = null; this.audio.log(t('rt.musicUnreadable', { name, detail: e.message })); }
        this.songs.set(data, song);
      }
      return song ? new ModuleTrack(this, name, song, loops) : null;
    }
    return sample ? new SampleTrack(this, name, data, loops) : new StreamTrack(this, name, data, loops);
  }

  sample(name, data, ready) {
    let e = this.samples.get(name);
    if (e && e.data === data) { if (e.pending) e.waiting.push(ready); return e; }
    e = { data, duration: 0, buffer: null, pending: false, waiting: [] };
    if (this.samples.size >= SAMPLE_CACHE) this.samples.delete(this.samples.keys().next().value);
    this.samples.set(name, e);
    if (isWav(data)) {
      try { const w = decodeWav(data); Object.assign(e, { duration: w.length / w.sampleRate, sampleRate: w.sampleRate, channels: w.channels }); return e; } catch { /* the browser may know it */ }
    }
    const ctx = this.audio.ensureContext();
    if (!ctx) return e;
    e.pending = true;
    e.waiting.push(ready);
    const done = () => { e.pending = false; for (const f of e.waiting.splice(0)) f(); };
    ctx.decodeAudioData(data.slice().buffer).then((b) => { e.buffer = b; e.duration = b.duration; e.sampleRate = b.sampleRate; done(); }, () => {
      this.audio.log(t('rt.audioUndecodable', { name, detail: '' }));
      done();
    });
    return e;
  }

  tick() {
    const now = this.audio.clock();
    for (const x of [...this.active]) {
      if (x.fadeEnd !== undefined && now >= x.fadeEnd) { x.fadeEnd = undefined; x.stop(); continue; }
      if (x.paused || this.held) continue;
      if (x.finished) { x.silence(); this.active.delete(x); this.audio.note('datei-ende', { name: x.name }); continue; }
      if (x.fill && x.base !== null && this.audio.running) x.fill();
      x.tick?.();
    }
  }

  materialize() { if (!this.held) for (const x of this.active) x.run(); }
  hold() {
    if (this.held) return;
    this.held = true;
    for (const x of this.active) if (!x.paused) x.halt();
  }
  release() {
    if (!this.held) return;
    this.held = false;
    for (const x of this.active) if (!x.paused) { x.replayKept?.(); x.run(); }
  }
  stopAll() { for (const x of [...this.active]) { x.stop(); x.free?.(); } }
  dispose() {
    this.stopAll();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.samples.clear();
  }
}
