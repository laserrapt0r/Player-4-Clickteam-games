// Music packages of ModFusion (src/format/wgm.js, ext-music.js) with packages
// built here: unpacking, putting the samples back, actions of the extensions.
//
//   node test/wgm.test.mjs

import { strict as assert } from 'node:assert';
import { unpackLzo, isPackage, openPackage } from '../src/format/wgm.js';
import { Tracks, isModule } from '../src/runtime/tracks.js';
import { parseModule } from '../src/runtime/modplayer.js';
import { MUSIC_EXTENSIONS } from '../src/runtime/ext-music.js';

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}: ${e.stack || e.message}`); }
};
const u16 = (v) => [v & 255, v >> 8];
const u32 = (v) => [...u16(v & 0xffff), ...u16(v >>> 16)];
const chars = (s, n = s.length) => Array.from({ length: n }, (_, i) => (i < s.length ? s.charCodeAt(i) : 0));
const END = [17, 0, 0];

// literals only
function pack(data) {
  const out = [];
  const n = data.length;
  if (n <= 238) out.push(17 + n);
  else { out.push(0); let rest = n - 18; while (rest > 255) { out.push(0); rest -= 255; } out.push(rest); }
  return [...out, ...data, ...END];
}

test('LZO: Literale und alle Arten von Verweisen', () => {
  const run = (bytes, size) => String.fromCharCode(...unpackLzo(Uint8Array.from(bytes), size));
  assert.equal(run([17 + 4, ...chars('abcd'), ...END], 4), 'abcd');
  // 64..255: length 3..8, distance up to 2048, 1 literal after it
  assert.equal(run([17 + 4, ...chars('abcd'), (3 << 5) | (3 << 2) | 1, 0, ...chars('x'), ...END], 9), 'abcdabcdx');
  // 32..63: length 2 + low bits, overlapping
  assert.equal(run([17 + 4, ...chars('abcd'), 32 | 6, 0, 0, ...END], 12), 'abcddddddddd');
  // the same with a length going on
  assert.equal(run([17 + 4, ...chars('abcd'), 32, 1, 0, 0, ...END], 38), 'abc' + 'd'.repeat(35));
  // 0..15 after 1..3 literals: 2 bytes
  assert.equal(run([17 + 4, ...chars('abcd'), (2 << 5) | 1, 0, ...chars('x'), 1 << 2, 0, ...END], 10), 'abcddddxdx');
  const long = Array.from({ length: 1000 }, (_, i) => (i * 7) & 255);
  assert.deepEqual([...unpackLzo(Uint8Array.from(pack(long)), 1000)], long);
  assert.throws(() => run([17 + 4, ...chars('abcd'), 32 | 6, 255, 0, ...END], 12));
  assert.throws(() => run([17 + 4, ...chars('abcd'), ...END], 5));
});

// MOD with one pattern and two samples of 32 and 40 bytes
const SIZES = [32, 40];
function mod(title, orders = [0, 0]) {
  const out = new Uint8Array(1084 + 1024 + 72);
  out.set(chars(title, 20));
  SIZES.forEach((n, i) => out.set([0, n / 2, 0, 64, 0, 0, 0, 1], 20 + i * 30 + 22));
  out[950] = orders.length; out[951] = 127;
  out.set(orders, 952);
  out.set(chars('M.K.'), 1080);
  out.set([1, 0xac, 0x10, 0], 1084);
  for (let i = 0; i < 72; i++) out[2108 + i] = (i * 5 + 1) & 255;
  return out;
}
// IT with three samples, the second one empty
function it() {
  const table = 192 + 2, heads = table + 16, data = heads + 240 + 8;
  const out = new Uint8Array(data + 72);
  const set = (at, b) => out.set(b, at);
  set(0, chars('IMPM')); set(4, chars('Stueck'));
  set(32, [...u16(2), ...u16(0), ...u16(3), ...u16(1), ...u16(0x214), ...u16(0x200), ...u16(9)]);
  out.set([128, 48, 6, 125], 48);
  set(192, [0, 255]);
  for (let i = 0, at = data; i < 3; i++) {
    const h = heads + 80 * i, n = [32, 0, 40][i];
    set(table + 4 * i, u32(h));
    set(h, chars('IMPS')); set(h + 17, [64, 1, 64]); set(h + 46, [1]);
    set(h + 48, u32(n)); set(h + 60, u32(8363)); set(h + 72, u32(at));
    at += n;
  }
  set(table + 12, u32(heads + 240));
  set(heads + 240, [...u16(0), ...u16(64)]);
  for (let i = 0; i < 72; i++) out[data + i] = (i * 5 + 1) & 255;
  return out;
}

// version: 'old' 1.27/1.15, 'mid' 1.29/1.19, 'new' 2.3/2.2
const NUMBERS = { old: [[1, 27], [1, 15]], mid: [[1, 29], [1, 19]], new: [[2, 3], [2, 2]] };
function buildPackage(version, modules, start) {
  const [wsp, wsf] = NUMBERS[version];
  const parts = SIZES.map((n, i) => modules[0].subarray(start + (i ? SIZES[0] : 0), start + (i ? 72 : 32)));
  const packed = parts.map((p) => pack([...p]));
  let samples = [...chars('WSP1'), ...wsp, 0, 1, ...u32(2)];
  parts.forEach((p, i) => {
    const z = [...u32(packed[i].length), ...packed[i], ...u32(p.length)];
    if (version === 'new') samples.push(1, 8, 1, ...u32(44100), ...chars('Klang', 26), ...z);
    else if (version === 'mid') samples.push(0, ...u32(p.length), ...chars('', 30), ...z, 0, 0, ...chars('Klang', 26));
    else samples.push(...chars('', 30), ...z, 8, 1);
  });
  const entry = (type, name, data) => [type, ...chars(name, 8), ...u32(data.length), ...data];
  const songs = modules.map((m) => {
    // 4 bytes of every sample stay in the module
    const cut = [...m.subarray(0, start + 4), ...m.subarray(start + 32, start + 36), ...m.subarray(start + 72)];
    const z = pack(cut);
    const list = version === 'new'
      ? parts.flatMap((_, i) => [...u32(i), ...chars('', 11), 0xc8, 0x42])
      : parts.flatMap((p, i) => [...u32(i), ...u32(p.length), ...u32(start + (i ? 32 : 0)), 0, 0, 0, 0, 0, 100]);
    return entry(1, 'lied', [...chars('WSF1'), ...wsf, ...chars('test.wsp', 27), ...chars('.MOD'), ...u32(cut.length), ...u32(z.length), ...z,
      ...u32(2), ...(version === 'mid' ? u32(0) : []), ...u32(0), ...list]);
  });
  return Uint8Array.from([...chars('WGM1'), 1, 0, ...chars('', 100), ...u32(songs.length + 1), ...songs.flat(), ...entry(2, 'paket', samples)]);
}

test('Pakete der drei Fassungen: Modul wieder vollständig', () => {
  const songs = [mod('eins'), mod('zwei')];
  for (const v of ['old', 'mid']) {
    const d = buildPackage(v, songs, 2108);
    assert.ok(isPackage(d));
    const p = openPackage(d);
    assert.equal(p.count, 3);
    assert.deepEqual(p.module(0), songs[0], v);
    assert.deepEqual(p.module(1), songs[1], v);
    assert.equal(p.module(2), null); // samples
    assert.equal(p.module(3), null);
  }
  const m = it();
  const got = openPackage(buildPackage('new', [m], m.length - 72)).module(0);
  assert.deepEqual(got, m);
  assert.deepEqual(parseModule(got).samples.map((s) => s?.data.length ?? 0), [0, 32, 0, 40]);
});

test('beschädigte Pakete: Fehler statt Endlosschleife', () => {
  const d = buildPackage('old', [mod('eins')], 2108);
  for (let k = 0; k < 300; k++) {
    const x = d.slice();
    for (let i = 0; i < 5; i++) x[110 + ((k * 7919 + i * 104729) % (x.length - 110))] ^= 1 + ((k + i) % 255);
    try { const m = openPackage(x).module(0); if (m) parseModule(m); } catch { /* reported by the player */ }
  }
});

// ------------------------------------------------------------ extensions
function setup(key, files) {
  let now = 0;
  const log = [];
  const audio = { ctx: null, running: false, muted: false, clock: () => now, ensureContext: () => null, note() {}, log: (m) => log.push(m) };
  const rt = { audio, vfs: { read: (n) => files[n] ?? null, find: () => null }, log: (m) => log.push(m) };
  audio.tracks = new Tracks(audio);
  const inst = {};
  const X = MUSIC_EXTENSIONS[key];
  X.create(inst, {}, rt);
  const interp = { rt, expr: (e, i) => e[i] };
  const run = (n, ...args) => X.actions[n].executeInstance(interp, args, inst);
  return { inst, rt, run, log, slot: (n) => inst.ext.slots.get(n), pass: (s) => { now += s; audio.tracks.tick(); } };
}

test('Stelle im Stück: setzen und lesen', () => {
  const s = setup('modfusion', {});
  const x = s.rt.audio.tracks.open('a.mod', mod('eins', [0, 0, 0]), { loops: Infinity });
  assert.ok(isModule(mod('eins')));
  x.play();
  assert.equal(x.order(), 0);
  s.pass(8);
  assert.equal(x.order(), 1);
  x.setPosition(2, 0);
  assert.equal(x.order(), 2);
  x.stop();
  x.setPosition(1, 0);
  x.play();
  assert.equal(x.order(), 1);
  x.setEndless(false); // to the end of this pass
  s.pass(15);
  assert.ok(x.playing);
  s.pass(1);
  assert.ok(!x.playing);
});

test('ModFusion: Paket, Platz wählen, einmal oder endlos', () => {
  const s = setup('modfusion', { 'm.wgm': buildPackage('mid', [mod('eins'), mod('zwei', [0])], 2108) });
  s.run(26, 'm.wgm');
  s.run(27, 0, 0); // entry 0 to place 0
  s.run(27, 1, 2);
  assert.equal(s.slot(0).song.title, 'eins');
  assert.equal(s.slot(2).song.title, 'zwei');
  s.run(2, 2); s.run(10); s.run(3);
  assert.ok(s.slot(2).playing && !s.slot(0).playing);
  s.pass(9);
  assert.ok(!s.slot(2).playing, 'einmal');
  s.run(5); s.run(2, 0); s.run(11); s.run(3);
  s.pass(60);
  assert.ok(s.slot(0).playing, 'endlos');
  s.run(6, 51);
  assert.equal(Math.round(s.slot(0).volume), 20);
  assert.equal(Math.round(s.slot(2).volume), 20);
  s.run(5);
  assert.ok(!s.slot(0).playing);
  s.run(27, 9, 0); // not in the package
  assert.equal(s.slot(0), undefined);
  assert.deepEqual(s.log, []);
});

test('ModFusionEX: Platz ist der dritte Parameter; Pakete', () => {
  const s = setup('modfusionex', { 'a.mod': mod('a'), 'b.mod': mod('b'), 'm.wgm': buildPackage('mid', [mod('eins')], 2108) });
  s.run(4, 'a.mod', 0, 0);
  s.run(4, 'b.mod', 0, 1);
  s.run(11, 1);
  assert.equal(s.slot(0).song.title, 'a');
  assert.ok(s.slot(1).playing && !s.slot(0).playing);
  s.run(5, 'm.wgm'); s.run(7, 0, 3); s.run(11, 3);
  assert.equal(s.slot(3).song.title, 'eins');
  assert.ok(s.slot(3).playing);
  assert.ok(s.slot(1).playing);
});

process.exitCode = failures ? 1 : 0;
