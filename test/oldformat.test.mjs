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
import { FakeInput, FakeAudio, loadGameFile, attachExternalFiles } from './headless.mjs';
import { parseMenu } from '../src/format/menu.js';
import { menuDisplayed } from '../src/runtime/menubar.js';
import { TimedTransition } from '../src/runtime/transitions.js';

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
      const { game, file } = await loadGameFile(join(root, path));
      if (!game) throw new Error('nicht geladen');
      if (fn.length > 1) await attachExternalFiles(game, file); // Dateien neben dem Spiel
      const msg = fn(game, file);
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
  // Zweiter Beleg (Click & Create 32 Bit, Pong 2000 Frame 1, Maus über dem
  // Schläger "Bat 4"): Absatz 2 "Aquatic Pong" - gespeichert linksbündig in
  // 0,0,128, Schrift 0xFFFF - steht im Original weiß und zentriert wie
  // Absatz 1.
  await rule('CnC Folgeabsatz ohne eigene Schrift (Pong 2000)', 'tgf/tgfcnc/pong2000', (g) => {
    const t = itemsOf(g, 0).find((x) => x.objectType === 3 && x.properties.text.paragraphs[1]?.value === 'Aquatic Pong');
    const [a, b] = t?.properties.text.paragraphs || [];
    if (!b) return 'Absatz fehlt';
    if (b.inherited?.color.b !== 128 || b.inherited.color.r !== 0) return `gespeicherte Farbe: ${JSON.stringify(b.inherited)}`;
    return b.font === a.font && b.color.r === 255 && b.color.g === 255 && b.color.b === 255 && b.flags.HorizontalCenter ? '' : JSON.stringify(b);
  });
  // Twig Frame 2 hat einen Einblend-Übergang: zwei Zeilen mit Gruppen-Flag
  // 0x20 und 20 Blöcke 20x40, die von rechts nach links laufen. Die Zeilen
  // gehören nicht zu den Ereignissen des Frames (ihr „Next frame“ beendet
  // den Übergang, nicht den Frame: im Original steht nach 7 s noch das
  // Menü). Gemessen am Original (Click & Create 32 Bit, Blit-Protokoll):
  // der erste Schritt deckt nichts auf, der zweite 615..640 der obersten
  // Reihe und 635..640 der nächsten, der letzte sichtbare (Schritt 68) die
  // zwei linken Spalten der Reihe bei y = 360; danach beginnt der Frame von
  // vorn (sein Startereignis läuft ein zweites Mal).
  await rule('TGF/CnC Übergang: Einblenden (Twig)', 'tgf/tgfcnc/twigsetup.exe', (g) => {
    const f = g.frames[1];
    if (f.parsedEvents.groups.some((x) => x.flags & 0x60)) return 'Übergangszeile in den Frame-Ereignissen';
    if (f.transitionIn?.events.groups.length !== 2 || f.transitionOut) return `Übergangsprogramm: ${f.transitionIn?.events.groups.length}/${!!f.transitionOut}`;
    if (f.transitionIn.instances.length !== 20) return `Übergangsobjekte: ${f.transitionIn.instances.length}`;
    const curtain = f.instances.filter((i) => g.frameItems.get(i.objectInfo)?.name === 'Active object 9').length;
    if (curtain) return `${curtain} Vorhang-Objekte im Frame platziert`;
    telemetry.reset();
    const audio = new FakeAudio();
    let music = 0;
    audio.playMusic = () => { music++; };
    const rt = new RuntimeCore(g, { input: new FakeInput(), audio, log: () => {} });
    rt.startFrame(1);
    rt.tick(); // erste Schleife des Frames: sein Bild, die Musik
    if (rt.transition?.kind !== 'in' || !rt.transition.run) return 'kein Einblenden nach der ersten Schleife';
    if (music !== 1) return `Musikstarts vor dem Übergang: ${music}`;
    const steps = [];
    while (rt.transition && steps.length < 200) { rt.tick(); steps.push(rt.transition ? rt.transition.run.take() : null); }
    const str = (r) => JSON.stringify(r);
    if (str(steps[0]) !== '[]') return `Schritt 1 deckt auf: ${str(steps[0])}`;
    if (str(steps[1]) !== '[[615,0,25,40],[635,40,5,40]]') return `Schritt 2: ${str(steps[1])}`;
    if (str(steps[2]) !== '[[602,0,33,40],[622,40,18,40]]') return `Schritt 3: ${str(steps[2])}`;
    if (str(steps[67]) !== '[[0,360,2,40]]') return `Schritt 68: ${str(steps[67])}`;
    if (steps.slice(68).some((r) => r?.length)) return 'nach Schritt 68 wird noch aufgedeckt';
    // Ende, wenn der letzte Block links hinaus ist (x = 1020, 12,5 px je
    // Schritt: 84 Schritte; im Original endet der Übergang 3 Schritte früher)
    if (steps.length !== 84) return `Übergang endet nach ${steps.length} Schritten`;
    if (rt.frameIndex !== 1 || rt.tickCount !== 0) return `nach dem Übergang Frame ${rt.frameIndex + 1}, Tick ${rt.tickCount}`;
    rt.tick();
    if (music !== 2) return `Musikstarts nach dem Übergang: ${music}`;
    for (let i = 0; i < 300 && rt.running && !rt.ended; i++) rt.tick();
    return rt.frameIndex === 1 ? '' : `nach 6 s in Frame ${rt.frameIndex + 1}`;
  });
  // Maniac: das Bild "Objekt nr. 5 - CD" steht in Frames mit verschiedenen
  // Paletten. Ein 8-Bit-Bild zeigt die Farben der Palette seines Frames
  // (gemessen: Web Invaders, The Pyro Guy), also braucht jeder solche Frame
  // seine eigene Fassung des Bildes.
  await rule('TGF/CnC ein Bild in Frames mit verschiedenen Paletten', 'tgf/tgfcnc/maniac', (g) => {
    if (g.oldFormat.paletteCopies !== 2) return `Kopien: ${g.oldFormat.paletteCopies}`;
    const handles = new Set();
    g.frames.forEach((f, fi) => {
      for (const it of itemsOf(g, fi)) {
        if (it.name !== 'Objekt nr. 5 - CD') continue;
        const first = [...(it.properties.animations?.values?.() || [])].flatMap((an) => an.directions).find((d) => d?.frames?.length);
        if (first) handles.add(first.frames[0]);
      }
    });
    if (handles.size !== 2) return `Fassungen des Bildes: ${handles.size}`;
    const [a, b] = [...handles].map((h) => g.images.get(h));
    if (!a?.rgba || !b?.rgba || a.width !== b.width || a.rgba.length !== b.rgba.length) return 'Fassungen passen nicht zueinander';
    return a.rgba.some((v, i) => v !== b.rgba[i]) ? '' : 'beide Fassungen haben dieselben Farben';
  });
  // Multimedia Fusion 1.x: Übergänge stehen als Frame-Chunks 0x333B (ein)
  // und 0x333C (aus). Ultimate Computer Program Frame 1 blendet mit "FADE"
  // in 970 ms aus; im Original (Wine, Bildfolge) wird das Bild in dieser Zeit
  // gleichmäßig dunkler. Der Frame steht dabei, der Wechsel folgt danach.
  await rule('MMF 1.x Übergang: Ausblenden (Ultimate Computer Program)', 'tgf/tgfcnc/ucp', (g) => {
    const out = g.frames[0].fadeOut;
    if (out?.module !== 'STDT' || out.name !== 'FADE' || out.duration !== 970 || g.frames[0].fadeIn) return JSON.stringify(out);
    telemetry.reset();
    const rt = new RuntimeCore(g, { input: new FakeInput(), audio: new FakeAudio(), log: () => {} });
    rt.startFrame(0);
    let n = 0;
    while (!rt.transition && rt.frameIndex === 0 && n++ < 500) rt.tick();
    if (rt.transition?.kind !== 'out') return 'kein Ausblenden beim Verlassen von Frame 1';
    const want = Math.round(970 * rt.frameRate / 1000);
    let ticks = 0;
    while (rt.transition && ticks < 500) { rt.tick(); ticks++; }
    if (ticks !== want) return `Ausblenden dauert ${ticks} Ticks statt ${want}`;
    return rt.frameIndex !== 0 ? '' : 'nach dem Ausblenden noch in Frame 1';
  });
  // Marcello's Life Preview: Frame 1 blendet mit "ZOOM" in 2 s ein, läuft
  // dann 15 s (Timer) und blendet mit "FADE" in 4,18 s aus; Frame 2 blendet
  // sofort danach 3,61 s lang ein. Im Original (Wine, Bildfolge): Zoom bis
  // 1,82 s, Ausblenden ab 16,92 s, schwarz bei 21,1 s, Frame 2 voll bei
  // 24,7 s (Fensteruhr, das Einblenden begann 0,19 s vor ihr) - die Uhr des
  // Frames läuft also erst nach dem Einblenden.
  await rule('MMF 1.x Übergänge: Zeitablauf (Marcello\'s Life)', 'tgf/tgfcnc/MarcelloLife', (g) => {
    const a = g.frames[0].fadeIn;
    if (a?.name !== 'ZOOM' || a.duration !== 2000 || g.frames[0].fadeOut?.duration !== 4180 || g.frames[1].fadeIn?.duration !== 3610) return JSON.stringify(a);
    telemetry.reset();
    const rt = new RuntimeCore(g, { input: new FakeInput(), audio: new FakeAudio(), log: () => {} });
    rt.startFrame(0);
    const marks = []; let last = '';
    for (let n = 1; n <= 1300 && rt.running; n++) {
      rt.tick();
      const k = rt.transition ? rt.transition.kind : `F${rt.frameIndex + 1}`;
      if (k !== last) { marks.push(`${n}:${k}`); last = k; }
    }
    const got = marks.join(' ');
    return got === '1:in 100:F1 850:out 1059:in 1240:F2' ? '' : got;
  });
  await rule('MMF 1.x Übergänge gelesen (Laufzeit-Demo)', 'tgf/tgfcnc/rtdemo', (g) => {
    const a = g.frames[0].fadeOut; const b = g.frames[1].fadeIn;
    return a?.name === 'BAND' && a.duration === 500 && b?.name === 'MOSA' && b.duration === 2000 ? '' : JSON.stringify([a, b]);
  });
  // Formen der zeitgesteuerten Übergänge, am Original gemessen (Wine,
  // Bildfolgen; Einzelheiten in runtime/transitions.js). Geprüft wird, was
  // der Übergang nach n Ticks (50 je Sekunde) auf 640x480 aufdeckt.
  const shape = (spec, kind, ticks) => {
    const t = new TimedTransition({ frameRate: 50 }, spec, kind);
    const steps = [];
    for (let n = 0; n < ticks; n++) { t.tick(); steps.push(t.step(640, 480)); }
    return steps;
  };
  const same = (a, b) => (JSON.stringify(a) === JSON.stringify(b) ? '' : `${JSON.stringify(a).slice(0, 200)} statt ${JSON.stringify(b).slice(0, 200)}`);
  // BAND (10 Bänder, 500 ms): zehn 64 px breite Bänder füllen sich von links,
  // nach 0,33 s sind 44 px gemessen (hier nach 0,34 s: 43)
  await rule('MMF 1.x Übergang BAND: Bänder füllen sich von links (Laufzeit-Demo)', 'tgf/tgfcnc/rtdemo', (g) => {
    const st = shape(g.frames[0].fadeOut, 'out', 25);
    const r = st[16].rects;
    return same([r.length, r[0], r[9], st[24].rects], [10, [0, 0, 43, 480], [576, 0, 43, 480], [[0, 0, 640, 480]]]);
  });
  // MOSA (1 %, 2000 ms): 5-px-Kästchen in der Reihenfolge des rand() der
  // C-Laufzeit ab Startwert 1; im Original nach 380 Kästchen gezeigt u. a.
  // (78,77), nach 768 (121,48), und alle 12288 genau einmal
  await rule('MMF 1.x Übergang MOSA: Kästchenfolge des Originals (Laufzeit-Demo)', 'tgf/tgfcnc/rtdemo', (g) => {
    const st = shape(g.frames[1].fadeIn, 'in', 100);
    const all = st.flatMap((x) => x.rects || [['blend']]);
    const key = (r) => `${r[0] / 5},${r[1] / 5}`;
    const first = all.slice(0, 380).map(key);
    if (new Set(all.map(key)).size !== 128 * 96) return `${new Set(all.map(key)).size} verschiedene Kästchen`;
    if (!first.includes('78,77') || first.includes('121,48') || !all.slice(0, 768).map(key).includes('121,48')) return 'Reihenfolge weicht ab';
    return same([st[0].rects.length, all.slice(0, 3)], [122, [[0, 270, 5, 5], [120, 385, 5, 5], [370, 230, 5, 5]]]);
  });
  // ZIGZ (15 %, 2000 ms): 84-px-Kästchen zeilenweise im Zickzack, nach einem
  // Viertel der Zeit 12 von 48 - die zweite Zeile läuft von rechts zurück
  await rule('MMF 1.x Übergang ZIGZ: Kästchen im Zickzack (Marcello\'s Life)', 'tgf/tgfcnc/MarcelloLife', (g) => {
    const spec = g.frames[2].fadeIn;
    if (spec?.name !== 'ZIGZ' || g.frames[1].fadeOut?.name !== 'ZIGZ') return JSON.stringify(spec);
    const st = shape(spec, 'in', 100);
    const quarter = st.slice(0, 25).flatMap((x) => x.rects);
    return same([quarter.length, quarter[0], quarter.slice(-4), st.flatMap((x) => x.rects).length],
      [12, [0, 0, 84, 84], [[588, 84, 84, 84], [504, 84, 84, 84], [420, 84, 84, 84], [336, 84, 84, 84]], 48]);
  });
  // ZOOM aus (2000 ms): das alte Bild schrumpft gleichmäßig zur Mitte
  // (gemessen 48 % nach 1,05 s); DOOR (Richtung 0): Streifen um die
  // senkrechte Mittellinie, halbe Breite 320 * Zeitanteil (gemessen 33 px
  // nach 0,1 s, 305 nach 1,8 s von 2 s)
  await rule('MMF 1.x Übergänge ZOOM aus und DOOR (Marcello\'s Life)', 'tgf/tgfcnc/MarcelloLife', (g) => {
    const zoom = g.frames[2].fadeOut; const door = g.frames[5].fadeOut;
    if (zoom?.name !== 'ZOOM' || door?.name !== 'DOOR' || g.frames[5].fadeIn?.name !== 'DOOR') return JSON.stringify([zoom, door]);
    const z = shape(zoom, 'out', 100); const d = shape(door, 'out', 100);
    return same([z[49], z[99], d[4].rects, d[89].rects, d[99].rects],
      [{ zoom: 'from', w: 320, h: 240 }, { zoom: 'from', w: 0, h: 0 }, [[304, 0, 32, 480]], [[32, 0, 576, 480]], [[0, 0, 640, 480]]]);
  });
  // Kopf-Flag 0x100: Menüleiste (SuddenDeath, 0x8F11). Das Standardmenü ist
  // die MENU-Ressource 350 der Laufzeit-EXE. The Pyro Guy und Legends of the
  // Darkstone haben weder ein eigenes Menü noch diese Ressource und zeigen
  // im Original keine Leiste (belegt mit South Park Master Mind: ohne die
  // Ressource verschwindet die Leiste, siehe runtime/menubar.js).
  const menuOf = (g) => (g.menuData ? 'Menü' : 'kein Menü');
  await rule('TGF mit Menüleiste (SuddenDeath)', 'tgf/tgfcnc/sdeath', (g, file) => (menuOf(g) === 'Menü' && file && menuDisplayed(g) ? '' : 'kein Menü'));
  await rule('TGF Standardmenü aus der Laufzeit-EXE (Kent X2)', 'tgf/tgfcnc/kentx2', (g, file) => (file && g.menuFromRuntime && menuDisplayed(g) ? '' : 'keine Leiste'));
  for (const name of ['pyro', 'lotd']) {
    await rule(`TGF Laufzeit ohne Menü-Ressource: keine Leiste (${name})`, `tgf/tgfcnc/${name}`, (g, file) => {
      if (!file || !g.menuFromRuntime) return 'eigenes Menü erwartet nicht';
      if (![...g.externalFiles.keys()].some((n) => /\.exe$/i.test(n))) return 'Laufzeit-EXE nicht neben dem Spiel';
      return menuDisplayed(g) ? 'Leiste wird gezeigt' : '';
    });
  }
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
