// Module music (src/runtime/modplayer.js) with a module built here: pitch,
// timing, volume, portamento, jumps, damaged files.
//
//   node test/modplayer.test.mjs

import { strict as assert } from 'node:assert';
import { ModulePlayer, parseModule } from '../src/runtime/modplayer.js';
import { isModule, moduleLength } from '../src/runtime/tracks.js';

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}: ${e.stack || e.message}`); }
};
const RATE = 44100;

// MOD, 4 channels, sample 1 = looped square wave of 32 values.
// patterns: list of { 'row,channel': [period, sample, effect, parameter] }
function mod(patterns, orders = patterns.map((_, i) => i), volume = 64) {
  const out = new Uint8Array(1084 + patterns.length * 1024 + 32);
  out.set([...'test'].map((c) => c.charCodeAt(0)));
  out.set([0, 16, 0, volume, 0, 0, 0, 16], 20 + 22); // words, finetune, volume, loop start, loop length
  for (let i = 1; i < 31; i++) out[20 + i * 30 + 29] = 1;
  out[950] = orders.length; out[951] = 127;
  out.set(orders, 952);
  out.set([...'M.K.'].map((c) => c.charCodeAt(0)), 1080);
  patterns.forEach((p, n) => {
    for (const [key, [period, smp, fx, par]] of Object.entries(p)) {
      const [row, ch] = key.split(',').map(Number);
      out.set([(smp & 0xf0) | (period >> 8), period & 255, ((smp & 15) << 4) | fx, par], 1084 + n * 1024 + row * 16 + ch * 4);
    }
  });
  for (let i = 0; i < 32; i++) out[out.length - 32 + i] = i < 16 ? 64 : 192; // +64 / -64
  return out;
}
function play(bytes, seconds) {
  const p = new ModulePlayer(parseModule(bytes), RATE, () => 0.5);
  const l = new Float32Array(RATE * seconds), r = new Float32Array(RATE * seconds);
  p.render(l, r, l.length);
  return { p, mix: l.map((v, i) => v + r[i]) };
}
const crossings = (a, from, to) => { let n = 0; for (let i = Math.round(from * RATE) + 1; i < to * RATE; i++) if (a[i - 1] < 0 && a[i] >= 0) n++; return n / (to - from); };
const peak = (a, from, to) => a.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test('Tonhöhe: Periode 428 = 8287 Hz Abspielrate', () => {
  const { mix } = play(mod([{ '0,0': [428, 1, 0, 0] }]), 1);
  const f = crossings(mix, 0.1, 0.9);
  assert.ok(Math.abs(f - 8287 / 32) < 2.6, `${f} Hz`);
  const octave = crossings(play(mod([{ '0,0': [214, 1, 0, 0] }]), 1).mix, 0.1, 0.9);
  assert.ok(Math.abs(octave / f - 2) < 0.02);
});

test('Takt: 64 Zeilen, Tempo 6/125 = 7,68 s; Fxx ändert ihn', () => {
  assert.ok(Math.abs(moduleLength(parseModule(mod([{}]))) - 7.68) < 0.03);
  assert.ok(Math.abs(moduleLength(parseModule(mod([{ '0,0': [0, 0, 15, 3] }]))) - 3.84) < 0.03);
  assert.ok(Math.abs(moduleLength(parseModule(mod([{ '0,0': [0, 0, 15, 250] }]))) - 3.84) < 0.03);
  assert.ok(Math.abs(moduleLength(parseModule(mod([{ '3,0': [0, 0, 13, 0] }, {}], [0, 1]))) - (7.68 + 0.48)) < 0.03);
});

test('Lautstärke: Cxx und Ausklingen Axx', () => {
  const { mix } = play(mod([{ '0,0': [428, 1, 0, 0], '8,0': [0, 0, 12, 32], '16,0': [0, 0, 12, 0] }]), 3);
  const full = peak(mix, 0.2, 0.9), half = peak(mix, 1.1, 1.8);
  assert.ok(full > 0.01);
  assert.ok(Math.abs(half / full - 0.5) < 0.05, `${half / full}`);
  assert.ok(peak(mix, 2.1, 2.9) < full * 0.01);
});

test('Portamento zum Zielton 3xx bleibt am Ziel stehen', () => {
  const p = { '0,0': [428, 1, 0, 0], '1,0': [214, 0, 3, 40] };
  for (let i = 2; i < 12; i++) p[`${i},0`] = [0, 0, 3, 0];
  const f = crossings(play(mod([p]), 3).mix, 1.6, 2.6);
  assert.ok(Math.abs(f - 8287 / 16) < 4, `${f} Hz`);
});

test('Ende, Sprung und Schleifenzähler', () => {
  const p = new ModulePlayer(parseModule(mod([{ '0,0': [0, 0, 15, 1] }, { '0,0': [0, 0, 11, 1] }], [0, 1])), RATE);
  for (let i = 0; i < 64 + 5; i++) p.doTick();
  assert.equal(p.order, 1);
  assert.ok(p.loopsPlayed >= 1, 'Sprung auf sich selbst zählt als Durchlauf');
});

test('beschädigte und fremde Dateien', () => {
  const good = mod([{ '0,0': [428, 1, 0, 0] }]);
  assert.ok(isModule(good));
  assert.ok(!isModule(new Uint8Array(2000)));
  assert.equal(parseModule(new Uint8Array(100)), null);
  for (const len of [1084, 1100, 1500, good.length - 20]) {
    const song = parseModule(good.subarray(0, len));
    if (song) new ModulePlayer(song, RATE).render(new Float32Array(9000), new Float32Array(9000), 9000);
  }
  // random damage must neither crash nor hang
  let seed = 1;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let k = 0; k < 40; k++) {
    const bad = good.slice();
    for (let i = 0; i < 60; i++) bad[Math.floor(rnd() * bad.length)] = Math.floor(rnd() * 256);
    const song = parseModule(bad);
    if (!song) continue;
    const l = new Float32Array(22050), r = new Float32Array(22050);
    new ModulePlayer(song, RATE, rnd).render(l, r, l.length);
    assert.ok(l.every(Number.isFinite) && r.every(Number.isFinite), `Lauf ${k}`);
  }
});

process.exit(failures ? 1 : 0);
