// Regeln, die am Original (unter Wine, tools/wine) gemessen wurden:
// Zeilenmaße der Kernschriften, Umbruch, Systemschrift bei fehlendem
// Font-Eintrag, LOGFONT in MMF 1.x, Frage-Objekt (wann es sich selbst stellt,
// Maße des Kastens), pixelgenauer Klick auf Objekte, Combo-Box-Typen.
// node test/original.test.mjs [/k]
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadGameFile, attachExternalFiles, runHeadless, FakeInput, FakeAudio } from './headless.mjs';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { coreFontCell, wrapLines, fontSpec, isSubstituteFont } from '../src/runtime/render.js';

const root = process.argv[2] || '/k';
const SP = join(root, 'sp/SPGames_knp');
const T = join(root, 'tgf/tgfcnc');

async function start(path, frame = 0) {
  const { game, file } = await loadGameFile(path);
  assert.ok(game, `${path} lädt`);
  await attachExternalFiles(game, file);
  telemetry.reset();
  const rt = new RuntimeCore(game, { input: new FakeInput(), audio: new FakeAudio(), log: () => {} });
  rt.startFrame(frame);
  return { rt, game };
}
const run = (rt, ticks) => { for (let i = 0; i < ticks && rt.running; i++) rt.safeTick(); };
const find = (rt, name) => rt.frameState.instances.find((i) => i.item?.name === name);

// Zeilenhöhe = tmHeight (VDMX je Schnitt bzw. gerundetes usWinAscent/-Descent):
// die am Original gemessenen Paare Pixelgröße -> Zeilenhöhe
{
  const h = (face, px, bold = false, italic = false) => { const c = coreFontCell(face, px, bold, italic); return c.ascent + c.descent; };
  const pairs = [
    ['Arial', 13, false, 16], ['Arial', 16, true, 19], ['Arial', 24, true, 29], ['Arial', 32, true, 37],
    ['Arial', 16, false, 18], ['Arial', 21, false, 24], ['Arial', 27, false, 32],
    ['Times New Roman', 16, false, 19], ['Times New Roman', 27, false, 31], ['Times New Roman', 64, false, 73],
    ['Arial Black', 16, false, 23], ['Arial Black', 24, false, 33],
    ['Comic Sans MS', 19, false, 26], ['Comic Sans MS', 27, false, 38], ['Comic Sans MS', 29, false, 40],
    ['Verdana', 13, false, 16], ['Impact', 133, false, 161],
  ];
  for (const [face, px, bold, want] of pairs) assert.equal(h(face, px, bold), want, `${face} ${px}${bold ? ' fett' : ''}`);
  assert.deepEqual(coreFontCell('Arial', 13), { ascent: 13, descent: 3 });
  assert.deepEqual(coreFontCell('helvetica', 13), coreFontCell('Arial', 13), 'Alias');
  assert.equal(coreFontCell('Chisel', 33), null, 'keine Kernschrift');
  assert.equal(h('Arial', 400), Math.round(1854 * 400 / 2048) + Math.round(434 * 400 / 2048), 'außerhalb der VDMX-Tabelle: gerundete Maße');
  assert.equal(h('Impact', 20, true, true), h('Impact', 20), 'ein Schnitt für alle Stile');
  assert.equal(isSubstituteFont('Arial'), false);
  assert.equal(isSubstituteFont('Comic Sans MS'), true, 'ohne metrisch gleichen Ersatz');
  console.log(`ok   Zeilenhöhen der Kernschriften (${pairs.length} Paare)`);
}

// Umbruch: an Leerzeichen und zusätzlich NACH "-" und "/"; ein zu breites
// Wort wird nicht getrennt
{
  const w = (s) => s.length * 10;
  assert.deepEqual(wrapLines(w, 'http://members.tripod.com/kennedy-matt', 340), ['http://members.tripod.com/kennedy-', 'matt']);
  assert.deepEqual(wrapLines(w, 'eins zwei drei', 100), ['eins zwei', 'drei']);
  assert.deepEqual(wrapLines(w, 'a/b/c', 20), ['a/', 'b/', 'c']);
  assert.deepEqual(wrapLines(w, 'Donaudampfschiff ab', 50), ['Donaudampfschiff', 'ab']);
  assert.deepEqual(wrapLines(w, 'zeile 1\r\nzeile 2', 500), ['zeile 1', 'zeile 2']);
  assert.deepEqual(wrapLines(w, 'ohne Box', 0), ['ohne Box']);
  console.log('ok   Umbruch nach Leerzeichen, "-" und "/"');
}

// Font-Handle ohne Eintrag (65535): Systemschrift (Zelle 16 px), nicht Arial
{
  const { game } = await loadGameFile(join(SP, 'South Park Ultra'));
  const sys = fontSpec(game, 65535);
  assert.ok(sys.system && sys.lineHeight === 16 && /^bold 14px Verdana/.test(sys.css), JSON.stringify(sys));
  const some = [...game.fontBank.keys()][0];
  assert.equal(fontSpec(game, some).system, false);
  assert.equal(fontSpec(game, 65535, { face: 'Arial', size: 20 }).system, false, 'per Aktion gesetzte Schrift gilt');
  assert.equal(fontSpec({ fonts: [] }, 3).system, false, 'ohne Schriftbank (MFA) bleibt Arial');
  console.log('ok   Systemschrift bei Font-Handle ohne Eintrag');
}

// MMF 1.x: 16-Bit-LOGFONT in der Schriftbank (MarcelloLife: Höhe war 65472)
{
  const { game } = await loadGameFile(join(T, 'MarcelloLife'));
  const f0 = game.fontBank.get(0);
  assert.deepEqual([f0.faceName, f0.height, f0.weight, f0.italic], ['Abadi MT Condensed Extra Bold', -96, 700, 0]);
  for (const f of game.fontBank.values()) {
    assert.ok(f.height < 0 && f.height > -200 && f.weight >= 100 && f.weight <= 900 && !/[\0-\x1f]/.test(f.faceName), JSON.stringify(f));
  }
  const mv = (await loadGameFile(join(T, 'miniview'))).game.fontBank.get(0);
  assert.deepEqual([mv.faceName, mv.height, mv.weight], ['Arial', -13, 400]);
  console.log(`ok   MMF 1.x: Schriftbank MarcelloLife (${game.fontBank.size} Schriften), miniview`);
}

// Frage-Objekt im Frame: stellt sich beim Framestart selbst, wenn es
// "sichtbar beim Start" ist (AWESOME-O Frame 1); Kasten 108x95 wie im Original
{
  const { rt } = await start(join(SP, 'AWESOME-O Saves the World - Ezezeta'), 0);
  run(rt, 3);
  const q = rt.question;
  assert.ok(q, 'Frage offen');
  assert.deepEqual([q.label.text, q.answers.map((a) => a.text), q.x, q.y, q.width, q.height],
    ['Menu', ['Start', 'Quit'], 259, 227, 108, 95]);
  assert.deepEqual(q.answers.map((a) => a.box), [[278, 261, 349, 284], [278, 291, 349, 314]]);
  rt.answerQuestion(0);
  run(rt, 5);
  assert.equal(rt.frameIndex, 1, '„Start“ -> Frame 2');
  console.log('ok   AWESOME-O: Frage „Menu“ beim Framestart, Kasten 108×95');
}

// ... und nicht, wenn es verborgen startet: Tic-Tac-Cartman Frame 2 zeigt
// nur die per Ereignis gestellte Frage, an deren Position, Höhe wie im Original
{
  const { rt } = await start(join(SP, 'Tic-Tac-Cartman'), 1);
  run(rt, 80);
  const q = rt.question;
  assert.ok(q && q.label.text.startsWith('What will the 1st player be?'), q?.label.text);
  assert.deepEqual([q.x, q.y, q.height, q.answers[0].box[1], q.answers[0].box[3], q.answers[1].box[1]], [37, 109, 173, 161, 208, 221]);
  console.log('ok   Tic-Tac-Cartman: nur die Ereignis-Frage, Kasten 173 hoch, Knöpfe 47 im 60er-Raster');
}

// TGF/Click & Create: Memories of Bagman, die im Level liegende Frage
// "GAME OVER" stellt sich nicht von selbst (ihr Flag ist in der Datei
// gelöscht; der TGF-Parser liest es noch nicht, deshalb hier die Ausnahme)
{
  const { rt } = await start(join(root, 'silkys/silkys/MAZE/bag20'), 2);
  run(rt, 30);
  assert.equal(rt.question, null);
  assert.ok(rt.frameState.instances.some((i) => i.objectType === 4), 'Frage-Objekt liegt im Level');
  console.log('ok   Bagman Level 3: keine Frage beim Start');
}

// Klick auf Objekt ist pixelgenau: Cartman Goes Hunting Frame 1
{
  const { game } = await loadGameFile(join(SP, 'Cartman Goes Hunting'));
  const miss = runHeadless(game, { frame: 0, seconds: 2, steps: [{ t: 0.5, click: [141, 407] }] });
  assert.deepEqual([...new Set(miss.frames.map((f) => f.index))], [0], 'durchsichtige Stelle in der Box: nichts');
  const hit = runHeadless(game, { frame: 0, seconds: 2, steps: [{ t: 0.5, click: [110, 381] }] });
  assert.ok(hit.frames.some((f) => f.index === 1), 'deckender Pixel: Frame 2');
  // Klickpunkt für Tests/Treiber liegt auf einem deckenden Pixel
  const { rt } = await start(join(SP, 'Cartman Goes Hunting'), 0);
  run(rt, 2);
  const b = find(rt, 'Active object 2');
  const [cx, cy] = rt.events.clickPoint(b);
  rt.input.mouseX = cx; rt.input.mouseY = cy;
  assert.ok(rt.events.mouseOver(b), `Klickpunkt ${cx},${cy} trifft`);
  rt.input.mouseX = 141; rt.input.mouseY = 407;
  assert.equal(rt.events.mouseOver(b), false);
  // ein verborgenes Objekt bemerkt die Maus wie ein sichtbares (Mini-View
  // blendet seine Menüsymbole per „Maus über Objekt“ ein, Szenario miniview-subapp)
  b.visible = false;
  rt.input.mouseX = cx; rt.input.mouseY = cy;
  assert.ok(rt.events.mouseOver(b), 'verborgenes Objekt');
  console.log('ok   Cartman Goes Hunting: Klick pixelgenau, auch auf verborgene Objekte');
}

// Combo-Box: Typ-Bits (einfach/Dropdown/Dropdown-Liste) vor Rollbalken,
// Sortieren, "beim Start verborgen". ucp: einfache, sichtbare, sortierte
// Dateiliste; vam: verborgen bis zur Aktion "anzeigen"
{
  const { rt } = await start(join(T, 'ucp'), 1);
  run(rt, 5);
  const c = find(rt, 'Combo Box');
  assert.ok(c.visible && c.ext.flags.Simple && c.ext.flags.Sort && c.ext.flags.VerticalScrollbar && !c.ext.flags.HideOnStart);
  assert.deepEqual(c.ext.lines, ['Welcome.ccn', 'zTEMPz.ccn']);
  assert.deepEqual([c.x2 - c.x1, c.y2 - c.y1], [309, 180], 'einfache Combo: ganzes Rechteck');
  const v = await start(join(T, 'vam'), 0);
  const vc = find(v.rt, 'Select instruction');
  assert.ok(vc.ext.flags.Dropdown && vc.ext.flags.HideOnStart && !vc.visible, 'vam: verborgen beim Start');
  run(v.rt, 400);
  assert.ok(vc.visible && vc.ext.lines.length === 19, 'vam: nach dem Vorspann sichtbar');
  console.log('ok   Combo-Box: ucp einfach + sortiert mit 2 Dateien, vam beim Start verborgen');
}

console.log('alle Tests bestanden');
