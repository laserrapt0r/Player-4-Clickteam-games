// Small self-contained MIDI player: SMF parser + WebAudio oscillator synth.
// No external dependencies, no network. The parser (parseSMF) is DOM-free and
// unit-testable in Node; MidiPlayer needs an AudioContext (browser only).
//
// Supported: SMF format 0/1 (RIFF RMID wrapping unwrapped), running status,
// loop counts and starting mid-song (playSong), an external output node,
// tempo map with mid-file changes, note on/off (velocity 0 = off), program
// change, coarse pitch bend, controllers 7 (volume) / 10 (pan) / 64 (sustain).
// Everything else is parsed past and ignored.

// ---------------------------------------------------------------------------
// SMF parser
// ---------------------------------------------------------------------------

function u32be(d, o) { return (d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3]) >>> 0; }
function u16be(d, o) { return d[o] << 8 | d[o + 1]; }

// Unwrap RIFF RMID (RIFF....RMIDdata....<MThd...>) to the bare SMF bytes.
function unwrapRmid(d) {
  if (d.length < 20 || d[0] !== 0x52 || d[1] !== 0x49 || d[2] !== 0x46 || d[3] !== 0x46) return d; // 'RIFF'
  if (d[8] !== 0x52 || d[9] !== 0x4d || d[10] !== 0x49 || d[11] !== 0x44) return d; // 'RMID'
  let o = 12;
  while (o + 8 <= d.length) {
    const id = String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);
    const size = (d[o + 4] | d[o + 5] << 8 | d[o + 6] << 16 | d[o + 7] << 24) >>> 0; // RIFF sizes are LE
    if (id === 'data') return d.subarray(o + 8, Math.min(o + 8 + size, d.length));
    o += 8 + size + (size & 1);
  }
  return d;
}

// Parse a Standard MIDI File into a merged, time-sorted event list with
// absolute times in seconds (tempo map applied).
// Returns { format, trackCount, division, events, tempoChanges, duration }.
// Event: { time, tick, channel, type, ... } where type is one of
// 'noteOn' (note, velocity), 'noteOff' (note), 'program' (program),
// 'control' (controller, value), 'pitchBend' (value: -1..1 semitone-normalized -8192..8191 raw / 8192).
export function parseSMF(bytes) {
  let d = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  d = unwrapRmid(d);
  if (d.length < 14 || d[0] !== 0x4d || d[1] !== 0x54 || d[2] !== 0x68 || d[3] !== 0x64) {
    throw new Error('not a Standard MIDI File (missing MThd)');
  }
  const headerLen = u32be(d, 4);
  const format = u16be(d, 8);
  const trackCount = u16be(d, 10);
  const division = u16be(d, 12);
  if (division & 0x8000) throw new Error('SMPTE time division not supported');
  const ppq = division || 96;

  const events = [];       // merged raw events with ticks
  const tempos = [];       // { tick, usPerQuarter }
  let o = 8 + headerLen;
  let tracksParsed = 0;

  while (o + 8 <= d.length && tracksParsed < trackCount) {
    const isTrk = d[o] === 0x4d && d[o + 1] === 0x54 && d[o + 2] === 0x72 && d[o + 3] === 0x6b; // 'MTrk'
    const len = u32be(d, o + 4);
    const end = Math.min(o + 8 + len, d.length);
    if (!isTrk) { o = end; continue; } // skip alien chunks
    let p = o + 8;
    let tick = 0;
    let status = 0;
    const track = tracksParsed++;

    // A variable-length quantity has at most 4 bytes; a 4th byte with the
    // continuation bit set means corrupt data (rvd.mid in Cartman Commando /
    // 007 Goldeneye: a 22-hour "delta" before a garbage copy of the track).
    // The track is cut there, like an End of Track.
    let corrupt = false;
    const vlq = () => {
      let v = 0;
      for (let i = 0; i < 4 && p < end; i++) {
        const b = d[p++];
        v = (v << 7) | (b & 0x7f);
        if (!(b & 0x80)) return v;
      }
      if (p < end) corrupt = true;
      return v;
    };

    while (p < end) {
      const delta = vlq();
      if (corrupt) break;
      tick += delta;
      if (p >= end) break;
      let b = d[p];
      if (b & 0x80) { status = b; p++; }
      else if (!(status & 0x80)) { p++; continue; } // garbage before first status

      if (status === 0xff) { // meta
        const type = d[p++];
        const len2 = vlq();
        const data = d.subarray(p, p + len2);
        p += len2;
        if (type === 0x51 && len2 >= 3) {
          tempos.push({ tick, usPerQuarter: data[0] << 16 | data[1] << 8 | data[2] });
        } else if (type === 0x2f) {
          events.push({ tick, track, channel: -1, type: 'endOfTrack' });
          break;
        }
        status = 0; // meta/sysex cancel running status
        continue;
      }
      if (status === 0xf0 || status === 0xf7) { // sysex
        const len2 = vlq();
        p += len2;
        status = 0;
        continue;
      }
      if (status >= 0xf1) { p++; continue; } // stray system common — skip a byte defensively

      const channel = status & 0x0f;
      const kind = status & 0xf0;
      const a = d[p++] & 0x7f;
      let ev = null;
      switch (kind) {
        case 0x80: { p++; ev = { type: 'noteOff', note: a }; break; }
        case 0x90: {
          const vel = d[p++] & 0x7f;
          ev = vel === 0 ? { type: 'noteOff', note: a } : { type: 'noteOn', note: a, velocity: vel };
          break;
        }
        case 0xa0: p++; break; // poly aftertouch — ignored
        case 0xb0: {
          const value = d[p++] & 0x7f;
          if (a === 7 || a === 10 || a === 64) ev = { type: 'control', controller: a, value };
          break;
        }
        case 0xc0: ev = { type: 'program', program: a }; break;
        case 0xd0: break; // channel aftertouch — ignored
        case 0xe0: {
          const msb = d[p++] & 0x7f;
          ev = { type: 'pitchBend', value: ((msb << 7 | a) - 8192) / 8192 }; // -1..~1
          break;
        }
      }
      if (ev) { ev.tick = tick; ev.track = track; ev.channel = channel; events.push(ev); }
    }
    o = end;
  }

  // Merge order: by tick, then original track order (stable sort).
  events.sort((x, y) => x.tick - y.tick || x.track - y.track);

  // Tempo map: ticks -> seconds. Default 120 bpm (500000 us/quarter).
  tempos.sort((x, y) => x.tick - y.tick);
  const tempoChanges = [];
  {
    let time = 0, lastTick = 0, us = 500000;
    for (const t of tempos) {
      time += (t.tick - lastTick) * (us / 1e6) / ppq;
      lastTick = t.tick;
      us = t.usPerQuarter;
      tempoChanges.push({ tick: t.tick, time, usPerQuarter: us, bpm: 6e7 / us });
    }
  }
  const tickToTime = (tick) => {
    let time = 0, lastTick = 0, us = 500000;
    for (const t of tempoChanges) {
      if (t.tick >= tick) break;
      time = t.time;
      lastTick = t.tick;
      us = t.usPerQuarter;
    }
    return time + (tick - lastTick) * (us / 1e6) / ppq;
  };

  let duration = 0;
  const out = [];
  for (const ev of events) {
    ev.time = tickToTime(ev.tick);
    if (ev.time > duration) duration = ev.time;
    if (ev.type !== 'endOfTrack') out.push(ev);
  }

  return { format, trackCount, division: ppq, events: out, tempoChanges, duration };
}

// ---------------------------------------------------------------------------
// Synth (browser only — needs an AudioContext)
// ---------------------------------------------------------------------------

// GM-ish program family -> voice recipe.
function recipeFor(program) {
  if (program < 8) return { wave: 'triangle', attack: 0.005, decay: 1.2, sustain: 0.0, release: 0.15 };          // piano
  if (program < 16) return { wave: 'triangle', attack: 0.002, decay: 0.9, sustain: 0.0, release: 0.2 };          // chromatic perc
  if (program < 24) return { wave: 'sine', attack: 0.02, decay: 0.1, sustain: 0.9, release: 0.1 };               // organ
  if (program < 32) return { wave: 'triangle', attack: 0.004, decay: 0.8, sustain: 0.0, release: 0.12 };         // guitar
  if (program < 40) return { wave: 'sawtooth', attack: 0.005, decay: 0.6, sustain: 0.4, release: 0.1, lowpass: 900 }; // bass
  if (program < 56) return { wave: 'sawtooth', attack: 0.08, decay: 0.3, sustain: 0.75, release: 0.3 };          // strings/ensemble
  if (program < 80) return { wave: 'square', attack: 0.02, decay: 0.15, sustain: 0.7, release: 0.12 };           // brass/reed/pipe
  return { wave: 'square', attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.15 };                              // synth & everything else
}

const chanGain = (ch) => (ch.volume / 127) ** 2 * (ch.expression / 127) ** 2;

const noteHz = (note) => 440 * Math.pow(2, (note - 69) / 12);

const MAX_VOICES = 32;
const LOOKAHEAD = 0.2;    // schedule this far ahead (s)
const TICK_MS = 50;       // scheduler interval
const BEND_RANGE = 2;     // semitones for full pitch bend

export class MidiPlayer {
  constructor(audioContext, destination = null) {
    this.ctx = audioContext;
    this.destination = destination || audioContext.destination;
    this.loopsLeft = 1;     // plays remaining incl. the current one (Infinity = forever)
    this.timer = null;
    this.voices = [];       // { endTime, kill(t), channel, note, offScheduled }
    this.master = null;
    this.channels = null;
    this.noiseBuf = null;
    this.song = null;
    this.loop = false;
    this.startTime = 0;
    this.index = 0;
  }

  // loop: true = forever, false = once, or a play count (Infinity = forever).
  play(u8bytes, loop = false) {
    const loops = loop === true ? Infinity : loop === false ? 1 : loop;
    this.playSong(parseSMF(u8bytes), { loops });
  }

  // Play an already parsed song. offset (s) starts mid-song: controller,
  // program and pitch-bend state up to that point is applied, notes skipped.
  playSong(song, { loops = 1, offset = 0 } = {}) {
    this.stop();
    this.song = song;
    this.loopsLeft = loops > 0 ? loops : Infinity;
    this.loop = this.loopsLeft > 1;

    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.4;
    // a soft limiter keeps dense passages from clipping
    if (ctx.createDynamicsCompressor) {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12;
      comp.knee.value = 12;
      comp.ratio.value = 6;
      comp.attack.value = 0.005;
      comp.release.value = 0.2;
      this.master.connect(comp);
      comp.connect(this.destination);
      this.limiter = comp;
    } else {
      this.master.connect(this.destination);
    }

    this.channels = [];
    for (let i = 0; i < 16; i++) {
      const gain = ctx.createGain();
      gain.gain.value = (100 / 127) ** 2; // GM default volume 100
      let pan = null;
      if (ctx.createStereoPanner) {
        pan = ctx.createStereoPanner();
        gain.connect(pan);
        pan.connect(this.master);
      } else {
        gain.connect(this.master);
      }
      this.channels.push({
        gain, pan,
        program: 0,
        bendCents: 0,
        bendRange: BEND_RANGE,
        volume: 100,
        expression: 127,
        rpn: [127, 127],
        sustain: false,
        sounding: new Map(),  // note -> voice[] awaiting note off
        sustained: [],        // voices held only by the pedal
      });
    }

    this.startTime = ctx.currentTime + 0.1;
    this.index = 0;
    if (offset > 0 && offset < song.duration) {
      this.startTime -= offset;
      const t0 = ctx.currentTime + 0.05;
      const events = song.events;
      while (this.index < events.length && events[this.index].time < offset) {
        const ev = events[this.index++];
        if (ev.type !== 'noteOn' && ev.type !== 'noteOff') this._schedule(ev, t0);
      }
    }
    this._tick();
    this.timer = setInterval(() => this._tick(), TICK_MS);
  }

  stop() {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (const v of this.voices) { try { v.kill(now + 0.03); } catch { /* already gone */ } }
    this.voices = [];
    if (this.master) {
      // quick fade to avoid a click, then disconnect
      try {
        this.master.gain.setValueAtTime(this.master.gain.value, now);
        this.master.gain.linearRampToValueAtTime(0, now + 0.05);
        const m = this.master, l = this.limiter;
        setTimeout(() => { try { m.disconnect(); l?.disconnect(); } catch { /* noop */ } }, 100);
      } catch { try { this.master.disconnect(); } catch { /* noop */ } }
      this.master = null;
      this.limiter = null;
    }
    this.channels = null;
    this.song = null;
  }

  // --- scheduler ---

  _tick() {
    const { ctx, song } = this;
    if (!song) return;
    const horizon = ctx.currentTime - this.startTime + LOOKAHEAD;
    const events = song.events;

    while (this.index < events.length && events[this.index].time <= horizon) {
      const ev = events[this.index++];
      this._schedule(ev, this.startTime + ev.time);
    }

    // reap finished voices
    const now = ctx.currentTime;
    if (this.voices.length) this.voices = this.voices.filter((v) => v.endTime > now);

    if (this.index >= events.length) {
      const endAt = this.startTime + Math.max(0.05, song.duration);
      if (this.loopsLeft > 1 && ctx.currentTime + LOOKAHEAD >= endAt) {
        // seamless loop: the next pass is scheduled ahead like any event
        this.loopsLeft--;
        this.startTime = Math.max(endAt, ctx.currentTime);
        this.index = 0;
        this._resetChannels();
        this._tick();
      } else if (ctx.currentTime >= endAt) {
        if (!this.voices.length) {
          clearInterval(this.timer);
          this.timer = null;
        }
      }
    }
  }

  _resetChannels() {
    for (const ch of this.channels) {
      ch.program = 0;
      ch.bendCents = 0;
      ch.sustain = false;
      ch.sounding.clear();
      ch.sustained = [];
      // leave volume/pan — the file re-sends them at the top if it cares
    }
  }

  _schedule(ev, t) {
    const ch = this.channels[ev.channel];
    if (!ch) return;
    switch (ev.type) {
      case 'noteOn':
        if (ev.channel === 9) this._percussion(ch, ev.note, ev.velocity, t);
        else this._noteOn(ch, ev.note, ev.velocity, t);
        break;
      case 'noteOff':
        this._noteOff(ch, ev.note, t);
        break;
      case 'program':
        ch.program = ev.program;
        break;
      case 'control':
        if (ev.controller === 7 || ev.controller === 11) {
          // GM: volume and expression are 40·log10(v/127) dB each
          if (ev.controller === 7) ch.volume = ev.value; else ch.expression = ev.value;
          ch.gain.gain.setValueAtTime(chanGain(ch), t);
        } else if (ev.controller === 101 || ev.controller === 100) {
          ch.rpn[ev.controller === 101 ? 0 : 1] = ev.value;
        } else if (ev.controller === 6 && ch.rpn[0] === 0 && ch.rpn[1] === 0) {
          ch.bendRange = ev.value || BEND_RANGE;            // RPN 0: pitch bend range
        } else if (ev.controller === 120 || ev.controller === 123) {
          for (const vs of ch.sounding.values()) for (const v of vs) v.release(t);
          ch.sounding.clear();
        } else if (ev.controller === 121) {
          ch.expression = 127; ch.bendCents = 0; ch.sustain = false;
          ch.gain.gain.setValueAtTime(chanGain(ch), t);
        } else if (ev.controller === 10 && ch.pan) {
          ch.pan.pan.setValueAtTime((ev.value - 64) / 64, t);
        } else if (ev.controller === 64) {
          const down = ev.value >= 64;
          ch.sustain = down;
          if (!down) {
            for (const v of ch.sustained) v.release(t);
            ch.sustained = [];
          }
        }
        break;
      case 'pitchBend': {
        ch.bendCents = ev.value * ch.bendRange * 100;
        for (const voices of ch.sounding.values()) {
          for (const v of voices) if (v.detune) v.detune.setValueAtTime(ch.bendCents, t);
        }
        break;
      }
    }
  }

  // --- voices ---

  _addVoice(v) {
    if (this.voices.length >= MAX_VOICES) {
      // steal the voice that ends soonest (oldest-ish)
      let idx = 0;
      for (let i = 1; i < this.voices.length; i++) {
        if (this.voices[i].endTime < this.voices[idx].endTime) idx = i;
      }
      const old = this.voices.splice(idx, 1)[0];
      try { old.kill(this.ctx.currentTime + 0.02); } catch { /* noop */ }
      // also unlink it from channel maps
      for (const ch of this.channels) {
        for (const [note, vs] of ch.sounding) {
          const j = vs.indexOf(old);
          if (j >= 0) { vs.splice(j, 1); if (!vs.length) ch.sounding.delete(note); }
        }
        const j = ch.sustained.indexOf(old);
        if (j >= 0) ch.sustained.splice(j, 1);
      }
    }
    this.voices.push(v);
  }

  _noteOn(ch, note, velocity, t) {
    const ctx = this.ctx;
    const r = recipeFor(ch.program);
    const osc = ctx.createOscillator();
    osc.type = r.wave;
    osc.frequency.value = noteHz(note);
    if (ch.bendCents) osc.detune.setValueAtTime(ch.bendCents, t);

    const env = ctx.createGain();
    const peak = 0.25 + 0.75 * (velocity / 127);
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(peak, t + r.attack);
    if (r.sustain > 0) {
      env.gain.setTargetAtTime(peak * r.sustain, t + r.attack, r.decay / 3);
    } else {
      env.gain.setTargetAtTime(0.0001, t + r.attack, r.decay / 3);
    }

    let head = env;
    if (r.lowpass) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = r.lowpass;
      osc.connect(lp);
      lp.connect(env);
      head = lp;
    } else {
      osc.connect(env);
    }
    env.connect(ch.gain);
    osc.start(t);

    // Decaying voices with no sustain die on their own; cap their life.
    const selfEnd = r.sustain > 0 ? t + 60 : t + r.decay * 2.5;
    osc.stop(selfEnd + r.release);

    const voice = {
      endTime: selfEnd + r.release,
      detune: osc.detune,
      released: false,
      release: (rt) => {
        if (voice.released) return;
        voice.released = true;
        env.gain.cancelScheduledValues(rt);
        env.gain.setTargetAtTime(0.0001, rt, r.release / 4);
        voice.endTime = rt + r.release;
        try { osc.stop(rt + r.release + 0.05); } catch { /* stop time already passed */ }
      },
      kill: (kt) => {
        env.gain.cancelScheduledValues(kt);
        env.gain.setTargetAtTime(0.0001, kt, 0.01);
        voice.endTime = kt + 0.05;
        try { osc.stop(kt + 0.06); } catch { /* noop */ }
      },
    };
    osc.onended = () => { try { env.disconnect(); head.disconnect(); } catch { /* noop */ } };

    let list = ch.sounding.get(note);
    if (!list) { list = []; ch.sounding.set(note, list); }
    list.push(voice);
    this._addVoice(voice);
  }

  _noteOff(ch, note, t) {
    const list = ch.sounding.get(note);
    if (!list || !list.length) return;
    const voice = list.shift();
    if (!list.length) ch.sounding.delete(note);
    if (ch.sustain) ch.sustained.push(voice);
    else voice.release(t);
  }

  _noiseBuffer() {
    if (!this.noiseBuf) {
      const len = Math.floor(this.ctx.sampleRate * 0.5);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      // own generator: the game's (seedable) Math.random must not advance by
      // an amount that depends on the audio sample rate
      let s = 0x2545f491;
      for (let i = 0; i < len; i++) {
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        data[i] = (s >>> 0) / 0x80000000 - 1;
      }
      this.noiseBuf = buf;
    }
    return this.noiseBuf;
  }

  _percussion(ch, note, velocity, t) {
    const ctx = this.ctx;
    const vel = 0.3 + 0.7 * (velocity / 127);
    const env = ctx.createGain();
    env.connect(ch.gain);

    let source, dur;
    if (note === 35 || note === 36) {
      // kick: sine thump 150 -> 45 Hz
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 300;
      osc.connect(lp);
      lp.connect(env);
      dur = 0.18;
      env.gain.setValueAtTime(vel * 1.2, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + dur);
      source = osc;
    } else if (note >= 41 && note <= 50 && note !== 42 && note !== 44 && note !== 46) {
      // toms (and 41..50 skins): pitched sine blip
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      const hz = 80 + (note - 41) * 18;
      osc.frequency.setValueAtTime(hz * 1.5, t);
      osc.frequency.exponentialRampToValueAtTime(hz * 0.7, t + 0.15);
      osc.connect(env);
      dur = 0.2;
      env.gain.setValueAtTime(vel, t);
      env.gain.exponentialRampToValueAtTime(0.001, t + dur);
      source = osc;
    } else {
      // noise-based: snare / hats / cymbals / everything else
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuffer();
      src.loop = true;
      const filt = ctx.createBiquadFilter();
      if (note === 42 || note === 44) {            // closed/pedal hihat
        filt.type = 'highpass'; filt.frequency.value = 7000; dur = 0.05;
      } else if (note === 46) {                    // open hihat
        filt.type = 'highpass'; filt.frequency.value = 7000; dur = 0.3;
      } else if (note >= 49 && note <= 57) {       // crash/ride
        filt.type = 'highpass'; filt.frequency.value = 5000; dur = 0.6;
      } else if (note === 38 || note === 40 || note === 37) { // snare/rimshot
        filt.type = 'bandpass'; filt.frequency.value = 1800; filt.Q.value = 0.7; dur = 0.15;
      } else {                                     // generic percussion
        filt.type = 'bandpass'; filt.frequency.value = 1200; filt.Q.value = 1; dur = 0.12;
      }
      src.connect(filt);
      filt.connect(env);
      env.gain.setValueAtTime(vel * (dur < 0.1 ? 0.6 : 0.9), t);
      env.gain.exponentialRampToValueAtTime(0.001, t + dur);
      source = src;
    }

    source.start(t);
    source.stop(t + dur + 0.05);
    const voice = {
      endTime: t + dur + 0.05,
      detune: null,
      release: () => { /* one-shot */ },
      kill: (kt) => {
        env.gain.cancelScheduledValues(kt);
        env.gain.setTargetAtTime(0.0001, kt, 0.005);
        try { source.stop(kt + 0.03); } catch { /* noop */ }
        voice.endTime = kt + 0.03;
      },
    };
    source.onended = () => { try { env.disconnect(); } catch { /* noop */ } };
    this._addVoice(voice);
  }
}
