// Sweep over the pre-Fusion-2 games of the test corpus: The Games Factory
// (.gam), Click & Create / MMF Express (.cca, protected and plain) and
// Multimedia Fusion 1.x (.exe / .ccn). Every candidate is classified,
// parsed (src/format/oldgame.js) and, unless --parse-only, every frame is
// started headless and run for a few seconds with random input; parse
// errors, runtime exceptions, hangs and unconverted ACEs are reported.
//
//   node test/oldformat.test.mjs [corpusRoot] [--parse-only] [--seconds S] [filter…]
//
// corpusRoot defaults to KNP_OLD_KORPUS or /k (container mount of
// ~/.cache/knp-testkorpus); the folders tgf/, relive/, silkys/, knp/ and
// kgames/ below it are scanned recursively.

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { oldFormatKind, loadOldGame } from '../src/format/oldgame.js';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { FakeInput, FakeAudio } from './headless.mjs';

const args = process.argv.slice(2);
const parseOnly = args.includes('--parse-only');
let seconds = 3;
const rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--parse-only') continue;
  if (args[i] === '--seconds') { seconds = +args[++i]; continue; }
  rest.push(args[i]);
}
const root = rest.length && rest[0].startsWith('/') ? rest.shift() : (process.env.KNP_OLD_KORPUS || '/k');
const filters = rest.map((f) => f.toLowerCase());
const DIRS = ['tgf', 'relive', 'silkys', 'knp', 'kgames'];

async function* walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(exe|ccn|gam|cca)$/i.test(e.name)) yield p;
  }
}

const results = { tgf: [], mmf1: [], knp: [], runtime: [], 'knp-runtime': [], cnc2: [], other: 0 };
const failures = [];
const missingAll = new Map();
let checked = 0;

function runGame(gd, name) {
  const problems = [];
  const log = () => {};
  for (let fi = 0; fi < gd.frames.length; fi++) {
    telemetry.reset?.();
    const input = new FakeInput();
    const rt = new RuntimeCore(gd, { input, audio: new FakeAudio(), log });
    rt.changeFrame = (i) => { rt.pendingJumpSeen = i; };
    let ok;
    try { ok = rt.startFrame(fi); } catch (e) { problems.push(`Frame ${fi + 1} start: ${e.message}`); continue; }
    if (!ok) continue;
    const ticks = Math.round(seconds * (rt.frameRate || 50));
    const t0 = Date.now();
    let seed = 1234 + fi;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const keys = [37, 38, 39, 40, 32, 13, 16, 17];
    for (let t = 0; t < ticks; t++) {
      if (t % 10 === 0) {
        for (const k of keys) input.release(k);
        input.press(keys[Math.floor(rnd() * keys.length)]);
        if (rnd() < 0.3) input.click(Math.floor(rnd() * (gd.header?.windowWidth || 320)), Math.floor(rnd() * (gd.header?.windowHeight || 200)));
      }
      try { rt.tick(); } catch (e) {
        problems.push(`Frame ${fi + 1} Tick ${t}: ${e.message} ${(e.stack || '').split('\n')[1]?.trim() || ''}`);
        break;
      }
      rt.pendingFrameJump = null;
      if (!rt.running) break;
      if (Date.now() - t0 > 5000) { problems.push(`Frame ${fi + 1}: zu langsam (${t} Ticks in 5 s)`); break; }
    }
    for (const [k, v] of Object.entries(telemetry.missing || {})) {
      missingAll.set(k, (missingAll.get(k) || 0) + (v.count || 1));
    }
    for (const [k, v] of Object.entries(telemetry.errors || {})) problems.push(`Frame ${fi + 1} ${k}: ${v.message || ''} x${v.count || 1}`);
  }
  return problems;
}

for (const d of DIRS) {
  for await (const file of walk(join(root, d))) {
    const rel = relative(root, file);
    if (filters.length && !filters.some((f) => rel.toLowerCase().includes(f))) continue;
    const st = await stat(file);
    if (st.size > 64 * 1024 * 1024) continue;
    const u8 = new Uint8Array(await readFile(file));
    const kind = oldFormatKind(u8);
    if (!kind) { results.other++; continue; }
    if (kind === 'knp' || kind === 'runtime' || kind === 'knp-runtime' || kind === 'cnc2') { results[kind].push(rel); continue; }
    checked++;
    let gd;
    const t0 = Date.now();
    try {
      gd = loadOldGame(u8, kind);
    } catch (e) {
      failures.push(`${rel}: Parsen fehlgeschlagen: ${e.message}`);
      continue;
    }
    const groups = gd.frames.reduce((a, f) => a + (f.parsedEvents?.groups.length || 0), 0);
    const unknown = [...new Set(gd.frames.flatMap((f) => f.parsedEvents?.unknownAces || []))];
    const emptyImages = [...gd.images.values()].filter((i) => !i.rgba).length;
    const line = `${rel}: "${gd.name}" [${gd.oldFormat.label || gd.oldFormat.family}] ${gd.frames.length} Frames, `
      + `${gd.frameItems.size} Objekte, ${gd.images.size} Bilder${emptyImages ? ` (${emptyImages} leer)` : ''}, `
      + `${gd.sounds.length} Sounds, ${gd.music.length} Musik, ${groups} Eventgruppen (${Date.now() - t0} ms)`;
    results[kind].push(line);
    if (unknown.length) failures.push(`${rel}: unbekannte ACEs ${unknown.join(' ')}`);
    for (const w of gd.warnings || []) failures.push(`${rel}: ${w}`);
    if (!parseOnly) {
      for (const p of runGame(gd, rel)) failures.push(`${rel}: ${p}`);
    }
  }
}

console.log(`== TGF / Click & Create / MMF Express (${results.tgf.length})`);
for (const l of results.tgf) console.log('  ' + l);
console.log(`== Multimedia Fusion 1.x (${results.mmf1.length})`);
for (const l of results.mmf1) console.log('  ' + l);
console.log(`== separat in test/knp.test.mjs: Klik & Play 0x0126 (${results.knp.length} .gam, ${results['knp-runtime'].length} KnP-Laufzeit-/Installer-EXEs); nicht unterstützt: TGF/CnC-Laufzeit-EXEs ohne Daten (${results.runtime.length}), MMF1-Projektdateien CnC2 (${results.cnc2.length}), sonstige EXEs ${results.other}`);
if (missingAll.size) {
  console.log('== nicht implementierte ACEs/Objekte (Treffer)');
  for (const [k, v] of [...missingAll].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log(`  ${v}\t${k}`);
}
if (failures.length) {
  console.log(`== Probleme (${failures.length})`);
  for (const f of failures) console.log('  ' + f);
}
console.log(`${checked} Dateien geprüft, ${failures.length} Probleme`);
process.exitCode = failures.some((f) => /Parsen fehlgeschlagen|Tick|start:/.test(f)) ? 1 : 0;
