// Audio test: (1) decodes every sound bank sample and parses every music of
// every game in the corpus, (2) checks that every sample/music reference in
// the event tables resolves to the right bank item (verified by the name the
// parameter carries), (3) lists the sound ACEs/expressions the corpus uses
// and checks they are implemented, (4) exercises the Clickteam playback
// semantics of src/runtime/audio.js with a fake clock and a fake
// AudioContext (channels, uninterruptible samples, loops, suspended context).
// Produces no sound.
// Usage: node test/audio.test.mjs [corpus-dir]   (default /k/sp/SPGames_knp)

import { KORPUS } from './korpus.mjs';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { LOADERS } from '../src/format/loaders/index.js';
import { ByteReader } from '../src/format/bytereader.js';
import { parseEvents } from '../src/format/loaders/events.js';
import { actionName, conditionName, expressionName } from '../src/format/loaders/eventnames.js';
import { decodeWav, isWav } from '../src/runtime/wav.js';
import { parseSMF, MidiPlayer } from '../src/runtime/midi.js';
import { Audio, resolveBankItem, loopCount } from '../src/runtime/audio.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { ACTIONS } from '../src/runtime/events/actions.js';
import { CONDITIONS } from '../src/runtime/events/conditions.js';
import { EXPRESSIONS } from '../src/runtime/events/expressions.js';

// ------------------------------------------------------------ unit tests

function fakeParam(handle) { return { handle, flags: 0, name: '' }; }

class FakeNode {
  constructor() { this.connected = []; }
  connect(n) { this.connected.push(n); return n; }
  disconnect() { this.connected = []; }
}
class FakeParamV { constructor(v) { this.value = v; } setValueAtTime() {} linearRampToValueAtTime() {} setTargetAtTime() {} cancelScheduledValues() {} exponentialRampToValueAtTime() {} }
class FakeCtx {
  constructor() { this.state = 'suspended'; this.currentTime = 0; this.destination = new FakeNode(); this.sources = []; this.listeners = []; }
  addEventListener(_t, fn) { this.listeners.push(fn); }
  // autoplay policy: resume() only works after a (simulated) user gesture
  resume() {
    if (!this.gesture) return Promise.reject(new Error('not allowed'));
    this.state = 'running'; this.listeners.forEach((f) => f()); return Promise.resolve();
  }
  createGain() { const n = new FakeNode(); n.gain = new FakeParamV(1); return n; }
  createStereoPanner() { const n = new FakeNode(); n.pan = new FakeParamV(0); return n; }
  createBuffer(ch, len, rate) {
    const data = Array.from({ length: ch }, () => new Float32Array(len));
    return { numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, copyToChannel: (d, i) => data[i].set(d), getChannelData: (i) => data[i] };
  }
  createOscillator() {
    const n = new FakeNode();
    n.frequency = new FakeParamV(440); n.detune = new FakeParamV(0);
    n.start = () => {}; n.stop = () => {};
    return n;
  }
  createBiquadFilter() { const n = new FakeNode(); n.frequency = new FakeParamV(350); n.Q = new FakeParamV(1); return n; }
  createDynamicsCompressor() {
    const n = new FakeNode();
    for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) n[k] = new FakeParamV(0);
    return n;
  }
  createBufferSource() {
    const n = new FakeNode();
    n.playbackRate = new FakeParamV(1);
    n.start = (when, offset) => { n.started = { when, offset }; };
    n.stop = (when) => { n.stopped = when ?? 0; };
    this.sources.push(n);
    return n;
  }
}

// 1 s, 8-bit mono, 8000 Hz
function wav8(seconds = 1, rate = 8000) {
  const n = Math.round(seconds * rate);
  const b = new Uint8Array(44 + n);
  const dv = new DataView(b.buffer);
  b.set([82, 73, 70, 70]); dv.setUint32(4, 36 + n, true); b.set([87, 65, 86, 69], 8);
  b.set([102, 109, 116, 32], 12); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
  dv.setUint32(28, rate, true); dv.setUint16(32, 1, true); dv.setUint16(34, 8, true);
  b.set([100, 97, 116, 97], 36); dv.setUint32(40, n, true);
  b.fill(128, 44);
  return b;
}

function unitTests() {
  // loop parameter semantics
  assert.equal(loopCount(0), Infinity);
  assert.equal(loopCount(-1431655766), Infinity);
  assert.equal(loopCount(3), 3);

  const sounds = [1, 2, 3].map((h) => ({ handle: h, name: `s${h}`, flags: 0, data: wav8(h), format: { formatTag: 1, channels: 1, sampleRate: 8000, bitsPerSample: 8 } }));
  assert.equal(resolveBankItem(sounds, { handle: 0, name: 's1' }).handle, 1, '0-based action handle -> bank handle 1');
  assert.equal(resolveBankItem(sounds, { handle: 5, name: 's2' }).handle, 2, 'name wins over a wrong handle');
  assert.equal(resolveBankItem(sounds, { handle: 7, name: '' }), null, 'deleted item');

  let now = 0;
  const clock = () => now;
  const mk = (multi, ctx = null) => new Audio(
    { sounds, music: [], header: { flags: { multiSamples: multi }, newFlags: {} } },
    { clock, createContext: () => ctx },
  );

  // Klik & Play mode (no multiple samples): one sample at a time, channel 0
  let a = mk(false);
  a.playSample({ handle: 0, flags: 0, name: 's1' });
  a.playSample({ handle: 1, flags: 0, name: 's2' });
  assert.equal(a.isSamplePlaying({ handle: 0, name: 's1' }), false, 'second sample replaces the first');
  assert.equal(a.isSamplePlaying({ handle: 1, name: 's2' }), true);
  a.playSample({ handle: 2, flags: 1, name: 's3' });           // uninterruptible, 3 s
  a.playSample({ handle: 0, flags: 0, name: 's1' });           // dropped
  assert.equal(a.isSamplePlaying({ handle: 2, name: 's3' }), true, 'uninterruptible sample keeps playing');
  assert.equal(a.isSamplePlaying({ handle: 0, name: 's1' }), false, 'new sample dropped');
  now = 3.01;
  assert.equal(a.samplesPlaying(), false, 'sample ended on the logical clock (no AudioContext at all)');

  // Klik & Play mit Kopf-Bit 0x400 (Blockmischer, am Original gemessen):
  // vier Stimmen, dasselbe Sample mehrfach, Zugänge im 0,2-s-Blockraster
  now = 0;
  telemetry.audio.protokoll = [];
  a = new Audio({ sounds, music: [], header: { flags: {}, newFlags: {}, blockMixer: true } }, { clock, createContext: () => null });
  const m1 = { handle: 0, flags: 0, name: 's1' }, m2 = { handle: 1, flags: 0, name: 's2' }, m3 = { handle: 2, flags: 0, name: 's3' };
  a.playSample(m1, { tick: 'f:1' });
  a.playSample(m1, { tick: 'f:1' });                             // selber Tick: wie bisher einmal
  assert.equal(a.channels.filter((c) => c.voice).length, 1, 'Mischer: ein Start je Tick');
  for (const [i, t] of [0.02, 0.04, 0.06].entries()) { now = t; a.playSample(m1, { tick: `f:${i + 2}` }); }
  assert.deepEqual(a.channels.slice(0, 4).map((c) => c.voice && +c.voice.base.toFixed(3)), [0, 0.6, 0.6, 0.6],
    'Mischer: Stimme 1 sofort, Stimmen 2-4 gemeinsam 0,6 s nach dem Start');
  now = 0.08; a.playSample(m2); a.playSample(m1, { tick: 'f:5' }); now = 0.1; a.playSample(m1, { tick: 'f:6' });
  assert.equal(a.isSamplePlaying(m2), false, 'Mischer: fünfte Stimme verfällt');
  assert.equal(a.channels.filter((c) => c.voice).length, 4);
  assert.deepEqual(telemetry.audio.protokoll.filter((e) => e.art === 'verworfen' && e.grund === 'mischer-voll').map((e) => [e.name, e.mal || 1]),
    [['s2', 1], ['s1', 2]], 'Mischer: verworfene Aufträge zusammengefasst');
  now = 1.01;                                                   // Stimme 1 (1 s) ist zu Ende, 2-4 laufen bis 1,6
  assert.equal(a.channels.filter((c) => c.voice && !c.voice.ended()).length, 3, 'Mischer: nichts neu gestartet oder ersetzt');
  a.playSample(m2);                                             // nächste Blockgrenze 1,2 + 0,4
  assert.equal(+a.channels[0].voice.base.toFixed(3), 1.6, 'Mischer: Zugang ab dem nächsten gefüllten Block');
  assert.equal(a.isSamplePlaying(m2), true, 'wartende Stimme gilt als laufend');
  now = 1.61;
  assert.equal(a.isSamplePlaying(m1), false);
  now = 3.61;
  assert.equal(a.samplesPlaying(), false, 'Mischer: alle Stimmen zu Ende');
  a.playSample(m3);
  assert.equal(+a.channels[0].voice.base.toFixed(3), 3.61, 'Mischer: nach Stille beginnt ein Sample sofort');
  a.stopAllSamples();
  // hörbar: die wartende Stimme wird für ihren Einsatz eingeplant
  {
    now = 0;
    const ctx = new FakeCtx(); ctx.state = 'running';
    const b = new Audio({ sounds, music: [], header: { flags: {}, newFlags: {}, blockMixer: true } }, { clock, createContext: () => ctx });
    b.playSample(m1); now = 0.02; ctx.currentTime = 0.02; b.playSample(m1);
    const st = ctx.sources.map((n) => n.started);
    assert.equal(st.length, 2, 'Mischer: zwei Quellen');
    assert.ok(st[0] && Math.abs((st[1]?.when ?? -1) - 0.6) < 1e-6, `Mischer: zweite Quelle bei 0,6 s eingeplant (${JSON.stringify(st)})`);
    b.dispose();
  }
  telemetry.audio.protokoll = [];

  // multiple samples: channels, restart, loops, pause
  now = 0;
  a = mk(true);
  a.playSample({ handle: 0, flags: 0, name: 's1' }, { loops: 3 });
  a.playSample({ handle: 1, flags: 0, name: 's2' }, { channel: 4 });
  assert.equal(a.isChannelPlaying(4), true);
  assert.equal(a.channels[0].voice.handle, 1);
  now = 2.5;
  assert.equal(a.isSamplePlaying({ handle: 0, name: 's1' }), true, '3 loops of 1 s still playing at 2.5 s');
  assert.equal(a.isChannelPlaying(4), false, '2 s sample on channel 5 ended');
  a.pauseChannel(0);
  now = 10;
  assert.equal(a.isChannelPaused(0), true);
  a.resumeChannel(0);
  now = 10.4;
  assert.equal(a.isSamplePlaying({ handle: 0, name: 's1' }), true);
  now = 10.6;
  assert.equal(a.isSamplePlaying({ handle: 0, name: 's1' }), false, 'paused time does not count');
  a.playSample({ handle: 0, flags: 0, name: 's1' }, { loops: 0 });
  now = 1000;
  assert.equal(a.isSamplePlaying({ handle: 0, name: 's1' }), true, 'loops 0 = forever');
  a.playSample({ handle: 0, flags: 0, name: 's1' }, { channel: 7 });
  assert.equal(a.voicesOf({ handle: 0, name: 's1' }).length, 1, 'a sample plays only once (restart)');
  a.frameChanged();
  assert.equal(a.samplesPlaying(), false, 'frame change stops samples');

  // suspended context: nothing is lost, playback starts at the right offset
  now = 0;
  const ctx = new FakeCtx();
  a = mk(true, ctx);
  a.playSample({ handle: 2, flags: 0, name: 's3' });   // 3 s
  assert.equal(ctx.sources.length, 0, 'no source while suspended');
  now = 1.25;
  ctx.gesture = true;
  ctx.resume();
  assert.equal(ctx.sources.length, 1, 'materialized on resume');
  assert.ok(Math.abs(ctx.sources[0].started.offset - 1.25) < 1e-9, 'started at the logical position');
  a.playSample({ handle: 0, flags: 0, name: 's1' }, { loops: 2 });
  const src = ctx.sources.at(-1);
  assert.equal(src.loop, true);
  assert.ok(Math.abs(src.stopped - 2) < 1e-9, 'counted loops stop after 2 passes');
  // player UI pause (pauseAll/resumeAll) vs. game pause, music position
  now = 0;
  const smf = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 19, 0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0x90, 60, 100,
    0x83, 0x00, 0x80, 60, 0, 0, 0xff, 0x2f, 0]);                       // one 2 s note
  const ctx2 = new FakeCtx();
  ctx2.gesture = true;
  a = new Audio({ sounds, music: [{ handle: 1, name: 'm1', data: smf }], header: { flags: { multiSamples: true }, newFlags: {} } },
    { clock, createContext: () => ctx2 });
  ctx2.resume();
  a.playMusic({ handle: 0, name: 'm1' }, 1);
  a.playSample({ handle: 2, flags: 0, name: 's3' });
  a.playSample({ handle: 1, flags: 0, name: 's2' });
  a.pauseSample({ handle: 1, name: 's2' });                             // paused by the game
  now = 0.5;
  a.pauseAll();
  assert.equal(a.musicPlaying(), false);
  now = 100;
  a.resumeAll();
  assert.equal(a.isSamplePaused({ handle: 1, name: 's2' }), true, 'game-paused sample stays paused');
  assert.ok(Math.abs(a.voicesOf({ handle: 2, name: 's3' })[0].position() - 0.5) < 1e-9, 'sample resumes where it was');
  assert.ok(Math.abs(a.musicPosition() - 0.5) < 1e-9, 'music resumes where it was');
  assert.ok(a.music.player, 'MIDI player re-created');
  now = 101.4;
  assert.equal(a.musicPlaying({ handle: 0, name: 'm1' }), true);
  now = 101.6;
  assert.equal(a.musicPlaying(), false, 'music ended after 2 s of play time');
  assert.equal(a.musicEndCount({ handle: 0, name: 'm1' }), 1, 'natural end counted');
  clearInterval(a.music?.player?.timer);
  a.stopAll();
  a.setMuted(true);
  assert.equal(a.sampleBus.gain.value, 0);
  a.setMuted(false);
  assert.equal(a.sampleBus.gain.value, 1);

  console.log('ok: audio semantics (channels, priority, loops, pause, frame change, suspended context)');
  protokollTest(sounds, smf);
}

// Ablaufprotokoll (Gegenseite zu tools/wine/ton): Start mit Kanal, Schleifen,
// Lautstärke, Abtastrate; Ersetzen, Neustart, Verwerfen, natürliches Ende,
// Stopp am Frame-Wechsel, Musik.
function protokollTest(sounds, smf) {
  let now = 0;
  telemetry.reset();
  const a = new Audio({ sounds, music: [{ handle: 1, name: 'm1', data: smf }], header: { flags: {}, newFlags: {} } },
    { clock: () => now, createContext: () => null });
  const P = () => telemetry.audio.protokoll;
  a.playSample({ handle: 0, flags: 0, name: 's1' }, { loops: 3 });
  assert.deepEqual(P().at(-1), { t: 0, art: 'start', name: 's1', kanal: 1, schleifen: 3, lautst: 100, pan: 0, hz: 8000, bits: 8, spuren: 1, dauer: 1000 });
  now = 0.25;
  a.playSample({ handle: 0, flags: 0, name: 's1' });
  assert.deepEqual(P().slice(-2).map((e) => [e.t, e.art, e.grund ?? e.schleifen]), [[250, 'stopp', 'neustart'], [250, 'start', 1]]);
  now = 0.5;
  a.playSample({ handle: 1, flags: 0, name: 's2' });
  assert.deepEqual(P().slice(-2).map((e) => [e.art, e.name, e.grund ?? '']), [['stopp', 's1', 'ersetzt'], ['start', 's2', '']]);
  assert.equal(P().at(-2).pos, 250, 'Stopp nennt die gespielte Zeit');
  now = 3;
  a.playSample({ handle: 2, flags: 1, name: 's3' });
  assert.deepEqual(P().slice(-2).map((e) => [e.art, e.name, e.bei ?? e.ununterbrechbar]), [['ende', 's2', 2500], ['start', 's3', true]]);
  a.playSample({ handle: 0, flags: 0, name: 's1' });
  assert.deepEqual([P().at(-1).art, P().at(-1).grund, P().at(-1).laeuft], ['verworfen', 'ununterbrechbar', 's3']);
  a.setSampleVolume({ handle: 2, name: 's3' }, 40);
  assert.deepEqual([P().at(-1).art, P().at(-1).kanal, P().at(-1).wert], ['lautst', 1, 40]);
  a.playMusic({ handle: 0, name: 'm1' }, 2);
  assert.deepEqual([P().at(-1).art, P().at(-1).name, P().at(-1).schleifen, P().at(-1).dauer], ['musik-start', 'm1', 2, 2000]);
  now = 4;
  a.frameChanged();
  assert.deepEqual(P().slice(-3).map((e) => [e.art, e.grund ?? '']), [['frame', ''], ['stopp', 'frame'], ['musik-stopp', 'frame']]);
  assert.equal(P().at(-1).pos, 1000);
  console.log('ok: Ablaufprotokoll (Start, Neustart, Ersetzen, Ende, Verwerfen, Frame-Wechsel, Musik)');
}

// ------------------------------------------------------------ corpus

async function corpusTests(root) {
  const games = (await readdir(root)).sort();
  let nSounds = 0, nMusic = 0, nRefs = 0, guessed = 0, maxSong = 0;
  const failures = [];
  const used = new Map();   // "kind name" -> count
  for (const g of games) {
    const dir = join(root, g);
    let exe;
    try { exe = (await readdir(dir)).find((f) => /\.exe$/i.test(f)); } catch { continue; }
    if (!exe) continue;
    const gd = new GameData();
    gd.read(openExe(new Uint8Array(await readFile(join(dir, exe)))).reader, { loaders: LOADERS });
    const audio = new Audio(gd, { createContext: () => null });
    const defaults = audio.bankDefaults();

    for (const s of gd.sounds) {
      nSounds++;
      try {
        if (!isWav(s.data)) throw new Error(`kein WAV (${String.fromCharCode(...s.data.slice(0, 4))})`);
        const w = decodeWav(s.data, defaults);
        if (!(w.length > 0 && w.sampleRate > 0)) throw new Error('leer');
        for (const ch of w.channels) for (let i = 0; i < ch.length; i += 97) if (!Number.isFinite(ch[i]) || Math.abs(ch[i]) > 1.0001) throw new Error('Wert außerhalb [-1,1]');
        if (w.guessed) guessed++;
      } catch (e) { failures.push(`${g}: Sound ${s.handle} "${s.name}": ${e.message}`); }
    }
    for (const m of gd.music) {
      nMusic++;
      try {
        const song = parseSMF(m.data);
        if (!(song.duration > 0)) throw new Error('Dauer 0');
        if (song.duration > 1800) throw new Error(`unplausible Dauer ${Math.round(song.duration)} s`);
        maxSong = Math.max(maxSong, song.duration);
        // drive the synth scheduler through two passes (fake context, silent)
        const ctx = new FakeCtx();
        ctx.state = 'running';
        const player = new MidiPlayer(ctx, ctx.destination);
        player.playSong(song, { loops: 2, offset: song.duration / 3 });
        clearInterval(player.timer);
        const end = Math.min(2 * song.duration, 900);
        let maxVoices = 0;
        for (ctx.currentTime = 0; ctx.currentTime < end; ctx.currentTime += 0.05) {
          player._tick();
          maxVoices = Math.max(maxVoices, player.voices.length);
        }
        if (player.loopsLeft !== 1) throw new Error(`Loop nicht erreicht (loopsLeft ${player.loopsLeft})`);
        if (maxVoices > 32) throw new Error(`zu viele Stimmen: ${maxVoices}`);
        clearInterval(player.timer);
        player.stop();
      } catch (e) { failures.push(`${g}: Musik ${m.handle} "${m.name}": ${e.message}`); }
    }

    for (const fr of gd.frames) {
      if (!fr.eventsData) continue;
      const ev = parseEvents(new ByteReader(fr.eventsData), { unicode: gd.unicode, build: gd.productBuild, twoFivePlus: gd.twoFivePlus });
      const scanExpr = (p) => {
        for (const t of p.value?.items || []) {
          if (t.objectType === -2) {
            const k = `expression ${expressionName(-2, t.num) || t.num}`;
            used.set(k, (used.get(k) || 0) + 1);
          }
        }
      };
      for (const grp of ev.groups) {
        for (const [kind, list] of [['action', grp.actions], ['condition', grp.conditions]]) {
          for (const a of list || []) {
            for (const p of a.parameters || []) scanExpr(p);
            if (a.objectType !== -2) continue;
            const name = kind === 'action' ? actionName(-2, a.num) : conditionName(-2, a.num);
            used.set(`${kind} ${name}`, (used.get(`${kind} ${name}`) || 0) + 1);
            for (const p of a.parameters || []) {
              if (![6, 7, 35, 36].includes(p.code)) continue;
              nRefs++;
              const bank = p.code === 7 || p.code === 36 ? gd.music : gd.sounds;
              const item = resolveBankItem(bank, p.value);
              if (!p.value.name) continue; // deleted item: the runtime ignores it
              if (!item || item.name !== p.value.name) {
                failures.push(`${g}: ${name} handle ${p.value.handle} "${p.value.name}" nicht aufgelöst`);
              }
            }
          }
        }
      }
    }
  }

  console.log(`corpus: ${games.length} games, ${nSounds} sounds decoded (${guessed} with broken header, guessed), ${nMusic} music parsed (longest ${Math.round(maxSong)} s), ${nRefs} sample/music references`);
  console.log('sound ACEs used:', [...used].map(([k, v]) => `${k}×${v}`).join(', '));
  for (const k of used.keys()) {
    const [kind, name] = k.split(' ');
    const table = kind === 'action' ? ACTIONS : kind === 'condition' ? CONDITIONS : EXPRESSIONS;
    if (!table[name]) failures.push(`nicht implementiert: ${k}`);
  }
  if (failures.length) {
    console.log(failures.slice(0, 40).join('\n'));
    assert.fail(`${failures.length} Fehler`);
  }
  console.log('ok: every sound/music decodes, every reference resolves, every used ACE exists');
}

unitTests();
const root = process.argv[2] || KORPUS;
if (root) await corpusTests(root);
else console.log('corpus not found — skipped');
