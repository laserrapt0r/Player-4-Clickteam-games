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
import { FakeInput, FakeAudio, loadGameFile } from './headless.mjs';
import { parseMenu } from '../src/format/menu.js';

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

// Am Original (Wine) gemessene Formatregeln; nur im vollen Lauf ohne Filter
if (!filters.length) {
  const rule = async (name, path, fn) => {
    try {
      const { game } = await loadGameFile(join(root, path));
      if (!game) throw new Error('nicht geladen');
      const msg = fn(game);
      if (msg) failures.push(`Regel start: ${name}: ${msg}`);
    } catch (e) {
      if (e.code === 'ENOENT') return; // Korpus ohne dieses Programm
      failures.push(`Regel start: ${name}: ${e.message}`);
    }
  };
  const itemsOf = (g, fi) => g.frames[fi].instances.map((i) => g.frameItems.get(i.objectInfo)).filter(Boolean);
  // Wipe 'em! Frame 2: Text "nicht sichtbar beim Start" (Objektkopf 0x2B Bit 3)
  await rule('TGF/CnC Text verborgen beim Start', 'tgf/tgfcnc/wipeem', (g) => {
    const t = itemsOf(g, 1).find((it) => it.objectType === 3);
    return t && t.properties.newFlags.VisibleAtStart === false ? '' : 'Text gilt als sichtbar';
  });
  // Wave Runner Frame 1: Füllwort 0x22 = Verlauf von oben nach unten
  await rule('TGF/CnC Quick Backdrop Füllbit 0x20', 'tgf/tgfcnc/Waver', (g) => {
    const q = itemsOf(g, 0).find((it) => it.objectType === 0);
    const sh = q?.properties.shape;
    return sh && sh.fillType === 2 && sh.gradientFlags === 1 ? '' : `fillType ${sh?.fillType}`;
  });
  // Net-Edit PRO: Randfarbe 192,192,192 aus dem Dateikopf (0xFC)
  await rule('TGF/CnC Randfarbe', 'tgf/tgfcnc/nepro', (g) => {
    const b = g.header.borderColor;
    return b.r === 192 && b.g === 192 && b.b === 192 ? '' : JSON.stringify(b);
  });
  // Web Invaders: 8-Bit-Bilder über die Frame-Palette (Original Frame 2:
  // "SCORE<1>" weiß auf schwarz; über die Spielpalette 51,0,0 auf 0,0,119)
  await rule('TGF/CnC Bilder über die Frame-Palette', 'tgf/tgfcnc/invaders', (g) => {
    const it = itemsOf(g, 1).find((x) => x.name === 'Text: SCORE<1>');
    const img = g.images.get(it?.properties.image);
    if (!img?.rgba) return 'Bild fehlt';
    const seen = new Set();
    for (let i = 0; i < img.rgba.length; i += 4) seen.add(`${img.rgba[i]},${img.rgba[i + 1]},${img.rgba[i + 2]}`);
    return seen.has('255,255,255') && seen.has('0,0,0') && !seen.has('0,0,119') ? '' : [...seen].slice(0, 6).join(' ');
  });
  // Legends of the Darkstone Frame 1: Absatz 2 mit Schrift 0xFFFF wird wie
  // Absatz 1 gesetzt (Original: "A Game by Tarin" dunkelrot und zentriert)
  await rule('TGF Folgeabsatz ohne eigene Schrift', 'tgf/tgfcnc/lotd', (g) => {
    const t = itemsOf(g, 0).find((x) => x.objectType === 3 && x.properties.text.paragraphs[1]?.value === 'A Game by Tarin');
    const [a, b] = t?.properties.text.paragraphs || [];
    if (!b) return 'Absatz fehlt';
    return b.font === a.font && b.color.r === 128 && b.color.b === 0 && b.flags.HorizontalCenter ? '' : JSON.stringify(b);
  });
  // Twig Frame 2: die Zeilen des Übergangs (Gruppen-Flag 0x20) gehören nicht
  // zu den Ereignissen des Frames; der Titel bleibt stehen (Original: nach
  // 7 s noch das Menü, der Player sprang nach 1,7 s weiter)
  await rule('TGF/CnC Übergangszeilen', 'tgf/tgfcnc/twigsetup.exe', (g) => {
    const f = g.frames[1];
    if (f.parsedEvents.groups.some((x) => x.flags & 0x60)) return 'Übergangszeile in den Frame-Ereignissen';
    if (f.tgfTransitionEvents?.length !== 2) return `Übergangszeilen: ${f.tgfTransitionEvents?.length}`;
    const curtain = f.instances.filter((i) => g.frameItems.get(i.objectInfo)?.name === 'Active object 9').length;
    if (curtain) return `${curtain} Vorhang-Objekte platziert`;
    telemetry.reset();
    const rt = new RuntimeCore(g, { input: new FakeInput(), audio: new FakeAudio(), log: () => {} });
    rt.startFrame(1);
    for (let i = 0; i < 300 && rt.running && !rt.ended; i++) rt.tick();
    return rt.frameIndex === 1 ? '' : `nach 6 s in Frame ${rt.frameIndex + 1}`;
  });
  // The Pyro Guy (0x870D) und Legends of the Darkstone (0x8F0E): im Original
  // keine Menüleiste, F8 blendet auch keine ein; SuddenDeath (0x8F11) mit
  const menuOf = (g) => (g.menuData ? 'Menü' : 'kein Menü');
  await rule('TGF ohne Menüleiste (Pyro Guy)', 'tgf/tgfcnc/pyro', (g) => (g.menuData ? 'Menü vorhanden' : ''));
  await rule('TGF ohne Menüleiste (Darkstone)', 'tgf/tgfcnc/lotd', (g) => (g.menuData ? 'Menü vorhanden' : ''));
  await rule('TGF mit Menüleiste (SuddenDeath)', 'tgf/tgfcnc/sdeath', (g) => (menuOf(g) === 'Menü' ? '' : 'kein Menü'));
  // Lazer Lounge (MMF 1.x, Flags 0xA100, kein Menü-Chunk): Standardmenü
  await rule('MMF 1.x Standardmenü', 'tgf/tgfcnc/ll.exe', (g) => {
    const top = g.menuData ? parseMenu(g.menuData).items.map((i) => i.text.replace('&', '')).join('|') : 'kein Menü';
    return top === 'Application|Options|Help' ? '' : top;
  });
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
