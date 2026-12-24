// Klik & Play (.gam 0x0126) over the test corpus:
//  1. banks: the original .img/.snd/.mus of sp/SPGames_knp/* against the
//     Fusion 2.5 conversion beside them (images pixel by pixel incl.
//     hotspot/action point, sounds and MIDI byte for byte; Fusion drops
//     unused images)
//  2. format details found in play tests (frame handle table, "create
//     object" placements, expression 6, question flags, planar mode 5;
//     TGF where it shares the code)
//  3. every K&P game: bare .gam + banks, installers (setup.bin + .dat, also
//     inside PKZIP/LHA self-extractors; TGF/CnC "INSA" installers too) -
//     parse, then start every frame headless for a few seconds with random
//     input (like oldformat.test.mjs)
//
//   node test/knp.test.mjs [corpusRoot] [--parse-only] [--seconds S] [--no-banks] [filter…]

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { GameData } from '../src/format/gamedata.js';
import { LOADERS } from '../src/format/loaders/index.js';
import { readKnpImages, readKnpSounds, readKnpMusic, KNP_PALETTE } from '../src/format/knpbanks.js';
import { oldFormatKind, loadOldGame } from '../src/format/oldgame.js';
import { expandInstallers, sfxEntries, knpBanksFor } from '../src/format/knpload.js';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { MenuState } from '../src/runtime/menubar.js';
import { FakeInput, FakeAudio } from './headless.mjs';
import { setLang } from '../src/i18n.js';

setLang('de'); // feste Sprache: prüft deutsche Protokollzeilen („… Dateien“)

const args = process.argv.slice(2);
const flag = (f) => { const i = args.indexOf(f); if (i >= 0) args.splice(i, 1); return i >= 0; };
const parseOnly = flag('--parse-only');
const noBanks = flag('--no-banks');
let seconds = 3;
{ const i = args.indexOf('--seconds'); if (i >= 0) { seconds = +args[i + 1]; args.splice(i, 2); } }
const root = args.length && args[0].startsWith('/') ? args.shift() : (process.env.KNP_OLD_KORPUS || '/k');
const filters = args.map((f) => f.toLowerCase());
const failures = [];
const notes = []; // TGF/CnC members of installers, slow frames: reported, not counted

// ------------------------------------------------------------ 1. banks

async function bankCheck() {
  const sp = join(root, 'sp', 'SPGames_knp');
  let dirs;
  try { dirs = (await readdir(sp)).sort(); } catch { console.log('== Bänke: sp/SPGames_knp fehlt, übersprungen'); return; }
  const tot = { games: 0, img: 0, ok: 0, placeholder: 0, unused: 0, snd: 0, sndOk: 0, mus: 0, musOk: 0 };
  for (const d of dirs) {
    if (filters.length && !filters.some((f) => d.toLowerCase().includes(f))) continue;
    const files = await readdir(join(sp, d));
    const f = (re) => files.find((x) => re.test(x));
    if (!f(/\.img$/i) || !f(/\.exe$/i)) continue;
    const gd = new GameData();
    try {
      gd.read(openExe(new Uint8Array(await readFile(join(sp, d, f(/\.exe$/i))))).reader, { loaders: LOADERS });
    } catch (e) { failures.push(`Bänke ${d}: Fusion-EXE nicht lesbar: ${e.message}`); continue; }
    tot.games++;
    const imgs = readKnpImages(new Uint8Array(await readFile(join(sp, d, f(/\.img$/i)))), KNP_PALETTE);
    let bad = 0;
    for (const [h, k] of imgs) {
      tot.img++;
      const fu = gd.images.get(h);
      if (!fu || !fu.rgba) { tot.unused++; continue; }
      if (fu.width === 16 && fu.height === 16 && (k.width !== 16 || k.height !== 16)) { tot.placeholder++; continue; }
      let diff = k.width !== fu.width || k.height !== fu.height || k.hotspotX !== fu.hotspotX
        || k.hotspotY !== fu.hotspotY || k.actionX !== fu.actionX || k.actionY !== fu.actionY;
      for (let p = 0; !diff && p < k.width * k.height; p++) {
        const a = k.rgba[p * 4 + 3] > 0;
        if (a !== fu.rgba[p * 4 + 3] > 0) diff = true;
        else if (a) for (let c = 0; c < 3; c++) if (k.rgba[p * 4 + c] !== fu.rgba[p * 4 + c]) diff = true;
      }
      if (diff) { if (bad++ < 3) failures.push(`Bänke ${d}: Bild ${h} weicht ab (${k.width}x${k.height}, Modus ${k.gfxMode})`); } else tot.ok++;
    }
    const cmp = (list, fus, key) => {
      for (const s of list) {
        tot[key]++;
        const fu = fus.find((x) => x.handle === s.handle);
        if (fu?.data && Buffer.compare(Buffer.from(fu.data), Buffer.from(s.data)) === 0) tot[key + 'Ok']++;
        else if (fu) failures.push(`Bänke ${d}: ${key} ${s.handle} („${s.name}“) weicht ab`);
      }
    };
    if (f(/\.snd$/i)) cmp(readKnpSounds(new Uint8Array(await readFile(join(sp, d, f(/\.snd$/i))))), gd.sounds, 'snd');
    if (f(/\.mus$/i)) cmp(readKnpMusic(new Uint8Array(await readFile(join(sp, d, f(/\.mus$/i))))), gd.music, 'mus');
  }
  console.log(`== Bänke gegen Fusion-2.5-Konvertierungen (${tot.games} Spiele): Bilder ${tot.ok}/${tot.img} pixelgleich`
    + ` (${tot.unused} in Fusion entfernt, ${tot.placeholder} Platzhalter), Sounds ${tot.sndOk}/${tot.snd}, MIDI ${tot.musOk}/${tot.mus} bytegleich`);
}

// ------------------------------------------- 2. format details (playtest)

// one game file of the corpus with its banks (installer folders unpacked)
async function corpusGame(rel) {
  const full = join(root, rel);
  const isDir = (await stat(full)).isDirectory();
  const dir = isDir ? full : full.slice(0, full.lastIndexOf('/'));
  let sources = [];
  for (const f of await readdir(dir)) {
    const p = join(dir, f);
    sources.push({ path: p, size: (await stat(p)).size, read: async () => new Uint8Array(await readFile(p)) });
  }
  sources = await expandInstallers(sources);
  let src = isDir ? sources.find((s) => /\.(gam|cca)$/i.test(s.path)) : sources.find((s) => s.path === full);
  let u8 = await src.read();
  let kind = oldFormatKind(u8);
  if (!isDir && (!kind || kind === 'knp-runtime')) {
    // self-extractor: the game lies in the archive (peng.exe)
    const inner = sfxEntries(u8, src.path);
    if (inner) {
      sources = await expandInstallers(inner);
      src = sources.find((s) => /\.(gam|cca)$/i.test(s.path)) ?? src;
      u8 = await src.read();
      kind = oldFormatKind(u8);
    }
  }
  return loadOldGame(u8, kind, kind === 'knp' ? { banks: await knpBanksFor(src.path, sources), name: src.path } : {});
}

async function detailCheck() {
  const checks = [];
  const check = async (what, rel, fn) => {
    if (filters.length && !filters.some((f) => rel.toLowerCase().includes(f))) return;
    let gd;
    try { gd = await corpusGame(rel); } catch (e) { if (e.code !== 'ENOENT') failures.push(`Details ${rel}: ${e.message}`); return; }
    let ok = false;
    let why = '';
    try { ok = fn(gd); } catch (e) { why = ` (${e.message})`; }
    checks.push(what);
    if (!ok) failures.push(`Details ${rel}: ${what}${why}`);
  };
  const named = (gd, fi, name) => [...gd.frameItems.values()].find((i) => (i.handle >> 16) === fi + 1 && i.name === name);
  const instancesOf = (gd, fi, name) => gd.frames[fi].instances.filter((x) => gd.frameItems.get(x.objectInfo)?.name === name);
  const tokens = (gd, fi, gi) => gd.frames[fi].parsedEvents.groups[gi].conditions.flatMap((c) => c.parameters.flatMap((p) => p.value?.items || []));
  // frame handle table @0x566
  await check('Frame-Handles [0,3,4,2,1,5]', 'relive/Relive/3dbounce.gam',
    (gd) => JSON.stringify(gd.frameHandles) === '[0,3,4,2,1,5]');
  await check('Frame-Handles [1,0]', 'relive/Relive/K&PTRIS.gam', (gd) => JSON.stringify(gd.frameHandles) === '[1,0]');
  // placements of "create object" positions: not created at frame start
  await check('Erzeugungs-Platzierungen mit Eltern (K&P)', 'knp/knp/smouse/SMOUSE.GAM', (gd) => {
    const bad = instancesOf(gd, 0, 'Bad guy 2');
    return bad.filter((x) => !x.parentType).length === 1
      && bad.some((x) => x.parentType === 2 && x.parentHandle === named(gd, 0, 'Red')?.handle)
      && instancesOf(gd, 0, 'Bigboss').some((x) => x.parentType === 1) && instancesOf(gd, 0, 'Mouse')[0]?.parentType === 0;
  });
  await check('Erzeugungs-Platzierungen mit Eltern (TGF)', 'tgf/tgfcnc/zeb/ZEB.GAM',
    (gd) => {
      const bits = instancesOf(gd, 2, 'ZEB-BITS').filter((x) => x.parentType);
      return bits.length === 10 && bits.every((x) => x.parentType === 2 && x.parentHandle === named(gd, 2, 'ZEB')?.handle);
    });
  // Active expression 6 = number of objects
  await check('Ausdruck alt 6 = ObjectCount', 'relive/Relive/QBRTOLD.GAM',
    (gd) => tokens(gd, 3, 10).some((t) => t.objectType === 2 && t.num === 15));
  // Active action 33 = SwapPosition (always in "shuffle" groups)
  await check('Aktion alt 33 = SwapPosition (Gruppenflag Shuffle)', 'kgames/kirby', (gd) => {
    const g = gd.frames[1].parsedEvents.groups[5];
    return (g.flags & 16) && g.actions[0].oldNum === 33 && g.actions[0].num === 25 && g.actions[1].num === 25;
  });
  // score/lives display block: u16 player after the display type
  await check('Score/Leben: Spieler aus dem Anzeigeblock', 'knp/knp/pax', (gd) =>
    named(gd, 2, 'DIFFICULTY')?.properties.counters.player === 3
    && named(gd, 2, 'LIFE COUNT')?.properties.counters.player === 4
    && named(gd, 2, 'Score 1')?.properties.counters.player === 1);
  // question paragraphs: bit 8 = correct answer, bit 9 = relief
  await check('Frage: richtige Antwort (Bit 8)', 'knp/knp/tictacto', (gd) => {
    const p = named(gd, 0, 'Who Goes First?...')?.properties.text.paragraphs;
    return p && p[0].flags.Relief && p[1].flags.Correct && !p[2].flags.Correct;
  });
  // mode 5: 16 colours, planar, mask plane
  await check('Grafikmodus 5 (planar, 16 Farben)', 'knp/knp/smouse/SMOUSE.GAM', (gd) => {
    const im = gd.images.get(10); // white mouse pointer, 16x16
    const px = (x, y) => Array.from(im.rgba.subarray((y * im.width + x) * 4, (y * im.width + x) * 4 + 4)).join(',');
    return im.width === 16 && px(15, 0) === '0,0,0,0' && px(1, 1) === '255,255,255,255' && px(0, 1) === '0,0,0,255';
  });
  // --- measured on the originals under Wine (tools/wine/knp16, tools/wine) ---
  const rgbOf = (c) => `${c.r},${c.g},${c.b}`;
  const starting = (gd, fi, name) => [...gd.frameItems.values()].find((i) => (i.handle >> 16) === fi + 1 && i.name.startsWith(name));
  const pathOf = (gd, fi, name) => named(gd, fi, name).properties.movements[0].data.steps;
  // path pause: 1/10 s in the file, 1/50 s in the model (helico: five stops of 1.0 s)
  await check('Pfadpause 1/10 s -> 1/50 s (K&P)', 'relive/Relive/helico.gam',
    (gd) => pathOf(gd, 0, "Hélicoptère d'assaut").map((s) => s.pause).join() === '0,0,50,50,50,50,50');
  await check('Pfadpause 1/10 s -> 1/50 s (K&P, prowler 2 s)', 'relive/Relive/prowler.gam',
    (gd) => pathOf(gd, 0, 'Active object 3')[0].pause === 100);
  // "path finished": the line's actions run twice in the tick the path ends
  // (measured with "subtract lives" in place of the sound, movements/path.js)
  await check('„Pfad beendet“ führt die Aktionen zweimal aus (K&P, prowler)', 'relive/Relive/prowler.gam', (gd) => {
    const plays = [];
    const audio = new FakeAudio();
    const rt = new RuntimeCore(gd, { input: new FakeInput(), audio, log: () => {} });
    audio.playSample = (ref) => plays.push(`${rt.tickCount}:${ref?.name}`);
    rt.startFrame(0);
    for (let n = 0; n < 260 && rt.frameIndex === 0; n++) rt.tick();
    const hits = plays.filter((x) => x.endsWith(':hitthem'));
    return hits.length === 2 && hits[0] === hits[1] && plays.filter((x) => x.endsWith(':wirlout')).length === 1;
  });
  await check('Pfadpause 1/10 s -> 1/50 s (TGF)', 'tgf/tgfcnc/kentx2',
    (gd) => pathOf(gd, 1, 'Active object 2')[0].pause === 50);
  // picture/animation frames: display time in seconds @0x3C
  const firstCond = (gd, fi) => gd.frames[fi].parsedEvents.groups[0].conditions[0];
  await check('Animationsframe: Anzeigedauer 11 s', 'relive/Relive/begone.gam', (gd) => {
    const c = firstCond(gd, 0);
    return gd.frames[0].knpSeconds === 11 && c.objectType === -4 && c.num === -3 && c.parameters[0].value.timer === 11000
      && gd.frames[0].parsedEvents.groups.length === 2; // timer, mouse click - no key
  });
  await check('Bildframe: Anzeigedauer 10 s, Animation mit 0 = bis zum Ende', 'relive/Relive/begone2.gam', (gd) => {
    const pic = gd.frames.findIndex((f) => f.name === 'scenec');
    const anim = gd.frames.findIndex((f) => f.name === 'stagsc');
    return gd.frames[pic].knpKind === 2 && firstCond(gd, pic).parameters[0].value.timer === 10000
      && gd.frames[anim].knpSeconds === 0 && firstCond(gd, anim).objectType === 2 && firstCond(gd, anim).num === -2;
  });
  // header bit 0x400: the runtime mixes samples (audio.js playMixed)
  await check('Kopf-Bit 0x400 = Samples mischen (galac)', 'relive/Relive/galac.gam', (gd) => gd.header.blockMixer === true);
  await check('ohne Kopf-Bit 0x400: ein Sample ersetzt das andere (helico)', 'relive/Relive/helico.gam', (gd) => gd.header.blockMixer === false);
  await check('Bildframe mit 0: wartet auf Klick', 'relive/Relive/galac.gam', (gd) => {
    const f = gd.frames.find((x) => x.name === 'energene');
    return f.knpKind === 2 && f.parsedEvents.groups.length === 1 && f.parsedEvents.groups[0].conditions[0].objectType === -6;
  });
  // bars: colours and fill word from the display block
  const bar = (gd, fi, name) => named(gd, fi, name).properties.counters;
  await check('Balken: Farben aus dem Anzeigeblock (einfarbig)', 'relive/Relive/helico.gam', (gd) => {
    const s = (n) => bar(gd, 1, n).shape;
    return rgbOf(s('munitions').color1) === '0,243,227' && rgbOf(s('carburant').color1) === '255,255,0'
      && rgbOf(s('statut').color1) === '255,0,0' && s('munitions').fillType === 1 && !bar(gd, 1, 'munitions').inverse;
  });
  await check('Balken: Verlauf senkrecht (0x02)', 'relive/Relive/space.gam', (gd) => {
    const s = bar(gd, 1, 'Counter 1').shape;
    return s.fillType === 2 && s.gradientFlags === 1 && rgbOf(s.color1) === '220,0,0' && rgbOf(s.color2) === '255,255,0';
  });
  await check('Balken: Verlauf waagrecht (0x12)', 'relive/Relive/laser.gam', (gd) => {
    const s = bar(gd, 3, 'moon Counter 6').shape;
    return s.fillType === 2 && s.gradientFlags === 0 && rgbOf(s.color1) === '220,0,0';
  });
  await check('Balken: 0x20 = von oben (3dbounce Ladebalken)', 'relive/Relive/3dbounce.gam', (gd) => {
    const c = bar(gd, 1, 'Counter 2');
    return c.inverse === true && c.shape.fillType === 2 && c.shape.gradientFlags === 1 && rgbOf(c.shape.color1) === '0,255,255';
  });
  // quick backdrops: 0x02 top to bottom, 0x12 left to right
  const qb = (gd, fi, name) => gd.frames[fi].instances.map((x) => gd.frameItems.get(x.objectInfo))
    .filter((it) => it?.objectType === 0 && it.name === name).map((it) => it.properties.shape);
  await check('Quick Backdrop 0x02 = senkrecht (K&P)', 'relive/Relive/LEFTFLY1.GAM', (gd) => {
    const all = gd.frames[0].instances.map((x) => gd.frameItems.get(x.objectInfo)).filter((it) => it?.objectType === 0 && it.properties.shape.fillType === 2);
    return all.length >= 2 && all.every((it) => it.properties.shape.gradientFlags === 1);
  });
  await check('Quick Backdrop 0x22 sichtbar, senkrecht (K&P)', 'relive/Relive/3dbounce.gam', (gd) => {
    const s = qb(gd, 0, 'Quick Backdrop 1')[0];
    return s.fillType === 2 && s.gradientFlags === 1 && rgbOf(s.color1) === '16,0,192';
  });
  await check('Quick Backdrop 0x12 = waagrecht, 0x02 = senkrecht (CnC)', 'tgf/tgfcnc/sword', (gd) => {
    const h = qb(gd, 2, 'Quick Backdrop 1')[0];
    const v = qb(gd, 2, 'Quick Backdrop 2')[0];
    return h.fillType === 2 && h.gradientFlags === 0 && rgbOf(h.color1) === '206,206,206' && v.fillType === 2 && v.gradientFlags === 1;
  });
  // text: every paragraph in the font and colour of the first one
  await check('Text: Absätze erben Schrift/Farbe von Absatz 1', 'relive/Relive/space.gam', (gd) => {
    const ps = starting(gd, 0, 'Mission to sector 1').properties.text.paragraphs;
    return ps.length === 3 && ps.every((q) => q.font === 3 && rgbOf(q.color) === '255,0,0');
  });
  await check('Frage: Antworten erben von der ersten Antwort', 'relive/Relive/helico.gam', (gd) => {
    const ps = starting(gd, 1, 'Instructions').properties.text.paragraphs;
    return ps[0].font === 6 && ps.slice(1).every((q) => q.font === 7 && rgbOf(q.color) === '0,0,255');
  });
  // "display text": the paragraph is the last word of parameter 30 and
  // becomes the second parameter (helico frame 2 opens with paragraph 9
  // "You have 7 mn to rescue 10 hostages !" on the original)
  await check('Text anzeigen: Absatz aus Parameter 30', 'relive/Relive/helico.gam', (gd) => {
    const a = gd.frames[1].parsedEvents.groups[0].actions.find((x) => x.objectType === 3 && x.num === 81);
    const ps = starting(gd, 1, 'Too fast').properties.text.paragraphs;
    return a.parameters.length === 2 && a.parameters[1].value === 9 && /^You have 7 mn/.test(ps[9].value ?? ps[9].text);
  });
  await check('Text blinken: Position, Absatz, Zeit', 'knp/knp/sparky', (gd) => {
    const all = gd.frames.flatMap((f) => f.parsedEvents.groups.flatMap((g) => g.actions)).filter((x) => x.objectType === 3 && x.num === 82);
    return all.length > 0 && all.every((x) => x.parameters.length === 3 && x.parameters[0].code === 30
      && Number.isInteger(x.parameters[1].value) && x.parameters[2].value?.timer !== undefined);
  });
  // Runtime rules measured on the 16-bit original (tools/wine/knp16, one
  // drawing rectangle per tick; variants of the .gam with single actions
  // turned into no-ops)
  const play = (gd, ticks, onTick) => {
    telemetry.reset?.();
    const input = new FakeInput();
    const rt = new RuntimeCore(gd, { input, audio: new FakeAudio(), log: () => {} });
    rt.changeFrame = () => {};
    rt.startFrame(0);
    for (let t = 1; t <= ticks; t++) { rt.safeTick(); onTick?.(rt, t, input); }
    return rt;
  };
  const penguins = (rt) => rt.frameState.instances.filter((i) => /^Penguin/.test(i.item.name));
  // peng: ball movement rests during the appearing animation (63 ticks on
  // the original, then the penguins walk in although "Start of frame ->
  // Stop"); the text stays until "Timer > 3 s"
  await check('Ball ruht während Appearing, Stopp hält danach nicht (peng)', 'silkys/silkys/BEYOND/peng.exe', (gd) => {
    let still = true;
    const rt = play(gd, 100, (r, t) => {
      if (t === 55) still = penguins(r).every((i) => i.animIndex === 3) && penguins(r).some((i) => i.x === -70 && i.y === 158);
    });
    const inside = penguins(rt).filter((i) => i.x2 > 0 && i.x1 < 640 && i.y2 > 0 && i.y1 < 480).length;
    return still && inside >= 3 && rt.frameState.instances.find((i) => i.objectType === 3).visible;
  });
  // peng: rows starting with "Timer greater than" run before the other rows.
  // Row 4 "Exploding is playing -> Stop" stands before row 109 "Timer > 3 s
  // -> Start": the clicked penguin stands still while it explodes; with the
  // two actions exchanged it keeps walking on the original
  await check('Zeilen mit „Timer größer“ laufen zuerst (peng: Explosion steht)', 'silkys/silkys/BEYOND/peng.exe', (gd) => {
    let hit = null;
    let moved = 0;
    let frames = 0;
    play(gd, 260, (r, t, input) => {
      if (t >= 170 && !hit) {
        const p = penguins(r).find((i) => i.item.name === 'Penguin 2' && i.animIndex === 1 && i.x1 > 20 && i.x2 < 620 && i.y1 > 20 && i.y2 < 460);
        if (p && t % 5 === 0) { const c = r.events.clickPoint?.(p) ?? [(p.x1 + p.x2) / 2, (p.y1 + p.y2) / 2]; input.click(c[0], c[1]); hit = { p, x: null, y: null, t }; }
      } else if (hit && hit.p.animIndex === 12 && !hit.p.destroying) {
        if (hit.x !== null && (hit.p.x !== hit.x || hit.p.y !== hit.y)) moved++;
        if (hit.x !== null) frames++;
        hit.x = hit.p.x; hit.y = hit.p.y;
      } else if (hit && hit.x === null && t > hit.t + 3) hit = null; // missed: try again
    });
    return frames >= 5 && moved === 0;
  });
  // "flash text" at the start of the frame on a text that is not shown at
  // start (interval 1 s): on the original on 0-1 s, off 1-2 s, on 2-3 s
  await check('Text blinken ab Framestart beginnt sichtbar (QBRTOLD)', 'relive/Relive/QBRTOLD.GAM', (gd) => {
    const seen = [];
    play(gd, 130, (r, t) => {
      if (t !== 25 && t !== 75 && t !== 125) return;
      const x = r.frameState.instances.find((i) => /^Click Mouse/.test(i.item.name));
      const period = Math.round(x.flashInterval * 50);
      seen.push(x.visible && x.flashing && Math.floor((r.tickCount - x.flashStartTick) / period) % 2 === 0);
    });
    return seen.join() === 'true,false,true';
  });
  // text, counter and score objects lie behind every active (colorz: "GAME
  // OVER" under the bricks; hansolor: the Falcon, first in the list, in
  // front of the titles; tictacto: the score under an active moved onto it)
  const behind = (gd) => {
    const list = play(gd, 5).frameState.instances;
    const first = list.findIndex((i) => i.objectType === 2);
    return first > 0 && list.every((i, n) => (i.objectType === 2) === (n >= first));
  };
  await check('Text/Zähler hinter den Actives (colorz)', 'knp/knp/colorz', behind);
  await check('Text hinter den Actives (hansolor)', 'kgames/hansolor', behind);
  await check('Punkte/Frage hinter den Actives (tictacto)', 'knp/knp/tictacto', behind);
  // menu bar: flag word @0x100, default menu of the runtime
  const menuOf = (gd) => { const m = new MenuState(gd); return `${m.visible ? 'sichtbar' : m.present ? 'versteckt' : 'keins'}:${(m.menu?.items || []).map((i) => i.text.replace('&', '')).join('/')}`; };
  await check('Menü K&P: Game/Options/Help', 'relive/Relive/BAR.GAM', (gd) => menuOf(gd) === 'sichtbar:Game/Options/Help'
    && new MenuState(gd).accels.some((a) => a.key === 113 && a.id === 1010));
  await check('Menü K&P: keins', 'relive/Relive/Cdplay.gam', (gd) => menuOf(gd) === 'keins:');
  await check('Menü K&P: nicht anzeigen (0x80)', 'relive/Relive/prowler.gam', (gd) => menuOf(gd).startsWith('versteckt:'));
  await check('Menü K&P: nicht in Bild-/Animationsframes', 'relive/Relive/begone.gam', (gd) => {
    const m = new MenuState(gd);
    m.frameChanged(gd.frames[0]);
    const inAnim = m.visible || m.displayable;
    m.frameChanged(gd.frames[1]);
    return !inAnim && m.visible && m.displayable;
  });
  await check('Menü CnC: Standardmenü Application', 'tgf/tgfcnc/spmaster', (gd) => menuOf(gd) === 'sichtbar:Application/Options/Help');
  await check('Menü TGF: Standardmenü Game', 'tgf/tgfcnc/kentx2', (gd) => menuOf(gd) === 'sichtbar:Game/Options/Help');
  await check('Menü CnC: gespeichert, aber nicht angezeigt', 'tgf/tgfcnc/spmario', (gd) => menuOf(gd).startsWith('versteckt:Application'));
  await check('Menü CnC: gespeichert, aber nicht angezeigt (xmas)', 'tgf/tgfcnc/xmas', (gd) => menuOf(gd).startsWith('versteckt:Application'));
  console.log(`== Formatdetails: ${checks.length} Prüfungen`);
}

// ------------------------------------------------------------ 3. games

async function* walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

function runGame(gd) {
  const problems = [];
  for (let fi = 0; fi < gd.frames.length; fi++) {
    telemetry.reset?.();
    const input = new FakeInput();
    const rt = new RuntimeCore(gd, { input, audio: new FakeAudio(), log: () => {} });
    rt.changeFrame = () => {};
    let ok;
    try { ok = rt.startFrame(fi); } catch (e) { problems.push(`Frame ${fi + 1} start: ${e.message}`); continue; }
    if (!ok) continue;
    const ticks = Math.round(seconds * (rt.frameRate || 50));
    const t0 = Date.now();
    let seed = 99 + fi;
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
    for (const [k, v] of Object.entries(telemetry.errors || {})) problems.push(`Frame ${fi + 1} ${k}: ${v.message || ''} x${v.count || 1}`);
  }
  return problems;
}

// one folder at a time (installers and self-extractors are expanded per
// folder, so their buffers can be dropped afterwards)
const rows = { knp: [], tgf: [] };
const seen = new Set();
const stats = { sfx: 0, installers: 0, members: 0 };

async function folder(sources) {
  const instLog = [];
  const all = await expandInstallers(sources, (m) => instLog.push(m));
  const members = all.filter((s) => s.fromInstaller);
  stats.installers += new Set(members.map((s) => s.fromInstaller)).size;
  stats.members += members.length;
  for (const m of instLog.filter((l) => !/: \d+ Dateien$/.test(l))) failures.push(m);
  for (const src of all) {
    if (!/\.(gam|cca)$/i.test(src.path)) continue;
    if (/^tgf\//.test(src.path) && !src.fromInstaller) continue; // plain TGF: oldformat.test.mjs
    if (filters.length && !filters.some((f) => src.path.toLowerCase().includes(f))) continue;
    if (process.env.KNP_VERBOSE) console.error('>', src.path);
    let u8;
    try { u8 = await src.read(); } catch (e) { failures.push(`${src.path}: Entpacken fehlgeschlagen: ${e.message}`); continue; }
    const kind = oldFormatKind(u8);
    if (kind !== 'knp' && kind !== 'tgf') continue;
    let gd;
    const t0 = Date.now();
    try {
      gd = loadOldGame(u8, kind, kind === 'knp' ? { banks: await knpBanksFor(src.path, all), name: src.path } : {});
    } catch (e) { failures.push(`${src.path}: Parsen fehlgeschlagen: ${e.message}`); continue; }
    const key = `${gd.name}|${u8.length}`;
    const dup = seen.has(key);
    seen.add(key);
    const groups = gd.frames.reduce((a, f) => a + (f.parsedEvents?.groups.length || 0), 0);
    const unknown = [...new Set(gd.frames.flatMap((f) => f.parsedEvents?.unknownAces || []))];
    const via = src.fromInstaller ? ' [Installer]' : '';
    const line = `${src.path}${via}: "${gd.name}" ${gd.frames.length} Frames, ${gd.frameItems.size} Objekte, ${gd.images.size} Bilder, `
      + `${gd.sounds.length} Sounds, ${gd.music.length} Musik, ${groups} Eventgruppen (${Date.now() - t0} ms)${dup ? ' (Duplikat)' : ''}`;
    rows[kind].push(line);
    if (dup) continue;
    const sink = kind === 'knp' ? failures : notes;
    if (unknown.length) sink.push(`${src.path}: unbekannte ACEs ${unknown.join(' ')}`);
    for (const w of gd.warnings || []) sink.push(`${src.path}: ${w}`);
    // slowness depends on the machine (big frames with fine collisions):
    // reported, not counted
    if (!parseOnly) for (const p of runGame(gd)) (/zu langsam/.test(p) ? notes : sink).push(`${src.path}: ${p}`);
  }
}

async function games() {
  const dirs = new Map();
  for (const d of ['relive', 'knp', 'silkys', 'kgames', 'school', 'tgf']) {
    for await (const file of walk(join(root, d))) {
      const rel = relative(root, file);
      const dir = rel.slice(0, rel.lastIndexOf('/'));
      if (!dirs.has(dir)) dirs.set(dir, []);
      const st = await stat(file);
      dirs.get(dir).push({ path: rel, size: st.size, read: async () => new Uint8Array(await readFile(file)) });
    }
  }
  for (const [, sources] of dirs) {
    await folder(sources);
    // self-extractors (PKZIP/LHA stubs) become folders of their own
    for (const s of sources) {
      if (!/\.exe$/i.test(s.path) || s.size > 16 * 1024 * 1024) continue;
      if (/^tgf\//.test(s.path)) continue;
      const u8 = await s.read();
      const k = oldFormatKind(u8);
      if (k && k !== 'knp-runtime') continue;
      const inner = sfxEntries(u8, s.path);
      if (!inner) continue;
      stats.sfx++;
      await folder(inner);
    }
  }
  console.log(`== Quellen: ${dirs.size} Ordner, ${stats.sfx} Selbstentpacker, ${stats.installers} Installer mit ${stats.members} Spieldateien`);
  console.log(`== Klik & Play (${rows.knp.length})`);
  for (const l of rows.knp) console.log('  ' + l);
  console.log(`== TGF/CnC aus Installern (${rows.tgf.length})`);
  for (const l of rows.tgf) console.log('  ' + l);
}

if (!noBanks) await bankCheck();
await detailCheck();
await games();
if (notes.length) {
  console.log(`== Hinweise (${notes.length}, zählen nicht: TGF/CnC aus Installern, langsame Frames)`);
  for (const f of notes) console.log('  ' + f);
}
if (failures.length) {
  console.log(`== Probleme (${failures.length})`);
  for (const f of failures) console.log('  ' + f);
}
console.log(failures.length ? 'FEHLER' : 'OK');
process.exit(failures.length ? 1 : 0);
