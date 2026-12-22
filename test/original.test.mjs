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
import { coreFontCell, wrapLines, fontSpec, isSubstituteFont, gdiCharWidths, gdiTextWidth, systemCharWidths } from '../src/runtime/render.js';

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

// Zeichenbreiten wie GDI (gehintet, ganzzahlig): GetTextExtentPoint32 von
// „Click on Kenny To Take Care Of“ unter Wine mit dem klassischen
// TrueType-Interpreter (FREETYPE_PROPERTIES=truetype:interpreter-version=35;
// der Standard-Interpreter von FreeType hintet die Vorschübe nicht und setzt
// z. B. Times New Roman 16 px 214 statt 205 px breit)
{
  const probe = 'Click on Kenny To Take Care Of';
  const w = (face, px, bold, italic, s = probe) => gdiTextWidth(gdiCharWidths(face, px, bold, italic), s);
  const pairs = [
    ['Arial', 11, false, false, 153], ['Arial', 13, false, false, 186], ['Arial', 19, false, true, 281], ['Arial', 27, true, true, 407],
    ['Arial', 60, false, false, 865], ['Arial Black', 16, false, false, 280], ['Arial Black', 64, true, true, 1147],
    ['Comic Sans MS', 19, false, false, 279], ['Comic Sans MS', 29, false, false, 429], ['Courier New', 16, true, true, 300],
    ['Impact', 133, false, false, 1648], ['Times New Roman', 15, false, false, 198], ['Times New Roman', 16, false, false, 205],
    ['Times New Roman', 29, true, true, 396], ['Verdana', 13, true, false, 222],
  ];
  for (const [face, px, bold, italic, want] of pairs) assert.equal(w(face, px, bold, italic), want, `GDI-Breite ${face} ${px}${bold ? ' fett' : ''}${italic ? ' kursiv' : ''}`);
  // Americans vs Bosnians: die Adresse (Times New Roman 21 px) ist unter GDI
  // 338 px breit und passt in ihre 339 px breite Box – eine Zeile (ungehintet
  // gemessen wären es 349 px und „matt“ fiele in eine zweite Zeile)
  const url = 'http://members.tripod.com/kennedy-matt';
  const tnr21 = gdiCharWidths('Times New Roman', 21);
  assert.equal(gdiTextWidth(tnr21, url), 338);
  assert.deepEqual(wrapLines((s) => gdiTextWidth(tnr21, s), url, 339), [url]);
  // künstlich fett (Impact, Arial Black haben keinen fetten Schnitt): je Zeichen 1 px mehr
  assert.equal(w('Arial Black', 16, true, false, 'abc'), w('Arial Black', 16, false, false, 'abc') + 3);
  // synthetisch schräg: Breiten des aufrechten Schnitts; Alias wie die Zeilenmaße
  assert.equal(w('Comic Sans MS', 16, true, true), w('Comic Sans MS', 16, true, false));
  assert.equal(w('Times', 27, true, true), w('Times New Roman', 27, true, true));
  // Jede Pixelgröße 4–300 aller Schnitte liegt vor, auch ohne hdmx-Eintrag der Schrift
  // (GetCharWidth32 unter Wine: Summe der Zeichen 32..126 und einzelne Zeichen)
  const sum = (face, px, bold, italic) => gdiCharWidths(face, px, bold, italic).subarray(0, 95).reduce((a, b) => a + b, 0);
  const sums = [
    ['Arial', 14, false, false, 693], ['Arial', 14, true, false, 736], ['Arial', 10, false, true, 511], ['Arial', 22, true, true, 1137],
    ['Times New Roman', 14, false, false, 672], ['Times New Roman', 18, true, false, 903], ['Times New Roman', 25, false, true, 1195],
    ['Courier New', 14, false, false, 767], ['Courier New', 40, true, true, 2280], ['Comic Sans MS', 14, false, false, 742],
    ['Comic Sans MS', 26, true, false, 1442], ['Verdana', 14, true, false, 918], ['Verdana', 26, false, true, 1522],
    ['Georgia', 12, false, false, 674], ['Georgia', 31, true, true, 1851], ['Trebuchet MS', 14, false, false, 669],
    ['Trebuchet MS', 45, true, false, 2315], ['Impact', 14, false, false, 607], ['Impact', 31, true, true, 1433],
    ['Arial Black', 14, false, false, 816], ['Arial', 8, false, false, 386], ['Arial', 72, false, false, 3602], ['Times New Roman', 150, true, false, 7624],
    ['Georgia', 300, false, true, 15811],
  ];
  for (const [face, px, bold, italic, want] of sums) assert.equal(sum(face, px, bold, italic), want, `GDI-Breiten ${face} ${px}${bold ? ' fett' : ''}${italic ? ' kursiv' : ''}`);
  for (const face of ['Arial', 'Arial Black', 'Times New Roman', 'Courier New', 'Comic Sans MS', 'Verdana', 'Georgia', 'Trebuchet MS', 'Impact']) {
    for (let px = 4; px <= 300; px++) for (let st = 0; st < 4; st++) assert.ok(gdiCharWidths(face, px, !!(st & 1), !!(st & 2)), `${face} ${px} Schnitt ${st}`);
  }
  // über 300 px: linear aus den Font-Einheiten gerundet (GDI weicht dort nur bei einzelnen Zeichen ab)
  assert.equal(gdiCharWidths('Arial', 400)[33], Math.floor(1366 * 400 / 2048 + 0.5), 'A linear');
  // keine Tabelle: unter 4 px, Bitmap-Schrift „Courier“, keine Kernschrift -> der Browser misst
  assert.equal(gdiCharWidths('Arial', 3), null);
  assert.equal(gdiCharWidths('Courier', 13), null);
  assert.equal(gdiCharWidths('Chisel', 33), null);
  // Zeichen außerhalb der Tabelle (Windows-1252 32..126, 161..255) gehen an die Rückfrage
  assert.equal(gdiTextWidth(tnr21, 'a\u20acb', () => 7), gdiTextWidth(tnr21, 'ab') + 7);
  assert.equal(w('Arial', 16, false, false, 'Ärger'), w('Arial', 16, false, false, 'Arger'), 'Umlaut so breit wie der Grundbuchstabe');
  console.log(`ok   GDI-Zeichenbreiten (${pairs.length} Paare, Americans-Adresse einzeilig)`);
}

// Umbruch: an Leerzeichen und zusätzlich NACH "-" und "/"; ein zu breites
// Wort wird nicht getrennt
{
  const w = (s) => s.length * 10;
  assert.deepEqual(wrapLines(w, 'eins zwei drei', 100), ['eins zwei', 'drei']);
  assert.deepEqual(wrapLines(w, 'a/b/c', 20), ['a/', 'b/', 'c']);
  assert.deepEqual(wrapLines(w, 'Donaudampfschiff ab', 50), ['Donaudampfschiff', 'ab']);
  assert.deepEqual(wrapLines(w, 'zeile 1\r\nzeile 2', 500), ['zeile 1', 'zeile 2']);
  assert.deepEqual(wrapLines(w, 'ohne Box', 0), ['ohne Box']);
  // Am Original nachgemessen (Wine mit GDI-Breiten, FreeType-Interpreter 35):
  const gdi = (face, px, bold = false) => { const t = gdiCharWidths(face, px, bold); return (s) => gdiTextWidth(t, s); };
  // nach "/": Megakid X Frame 1 und South Pong Frame 2 (Arial 13 px, Box 256 px)
  assert.deepEqual(wrapLines(gdi('Arial', 13), 'www.geocities.com/poopkins_99/jk_games.html', 256),
    ['www.geocities.com/poopkins_99/', 'jk_games.html']);
  // nach "-": Dominating Dodgeball, Hilfeseite „Basic Skills“ (Arial 13 px fett, Box 256 px)
  assert.deepEqual(wrapLines(gdi('Arial', 13, true), 'To select who you want to throw the ball, Click on that character.  His image will appear on the box in the upper-right hand corner of the screen.', 256),
    ['To select who you want to throw the', 'ball, Click on that character.  His image', 'will appear on the box in the upper-', 'right hand corner of the screen.']);
  // mehr Zeilen als die Box hoch ist (sie laufen im Original unter der Box weiter):
  // Lost in Space Frame 1 (Arial 24 px, Box 256x54 = zwei Zeilen), South Park Boxing Frame 2 (Arial 32 px fett, Box 157x32)
  assert.deepEqual(wrapLines(gdi('Arial', 24), 'Press space to play game\r\n      press F1 for help', 256),
    ['Press space to play', 'game', '      press F1 for help']);
  assert.deepEqual(wrapLines(gdi('Arial', 32, true), 'The Basics', 157), ['The', 'Basics']);
  // Ein Wort passt nur samt dem Leerzeichen dahinter in die Zeile. Fusion-Laufzeit:
  // Deputy Cartman Frame 2 (Courier New 21 px fett, je Zeichen 13 px, Box 542 px:
  // „… South Park from“ = 533 px wird trotzdem umbrochen), Mega Cartman Frame 2
  // (Arial 24 px, Box 256 px; zugleich Umbruch nach „-“)
  assert.deepEqual(wrapLines(gdi('Courier New', 21, true), 'Your mission is to defend South Park from itself by upholding the law and using unnecessary or deadly force if required.', 542),
    ['Your mission is to defend South Park', 'from itself by upholding the law and', 'using unnecessary or deadly force if', 'required.']);
  assert.deepEqual(wrapLines(gdi('Arial', 24), 'HE is the perfect Ass Hole, uh... I mean specimen for the V-chip project.', 256),
    ['HE is the perfect Ass', 'Hole, uh... I mean', 'specimen for the V-', 'chip project.']);
  // Klik & Play (16 Bit) ebenso: faces Frame 1 (Times New Roman 21 px fett, Box 257 px;
  // „The following game has been“ = 256 px), helico Frame 1 (Arial 13 px fett, Box 88 px)
  assert.deepEqual(wrapLines(gdi('Times New Roman', 21, true), 'The following game has been rated HA - Highly Addictive! Extensive play may lead to a ruined social life! Do not press  "shift" to go on, quit while you still can!', 257),
    ['The following game has', 'been rated HA - Highly', 'Addictive! Extensive play', 'may lead to a ruined social', 'life! Do not press  "shift" to', 'go on, quit while you still', 'can!']);
  assert.deepEqual(wrapLines(gdi('Arial', 13, true), 'or "B" to drop bombs', 88), ['or "B" to', 'drop bombs']);
  // das letzte Wort eines Absatzes zählt ohne Leerzeichen dahinter
  assert.deepEqual(wrapLines((s) => s.length * 10, 'ab cd ', 50), ['ab cd']);
  assert.deepEqual(wrapLines((s) => s.length * 10, 'ab cd ef', 50), ['ab', 'cd ef']);
  // ein Wort breiter als die Box bleibt ganz und wird am Boxrand abgeschnitten:
  // 3D South Park Platformer Frame 2 („PLATFORMER“ 347 px in 344 px, Arial 50 px fett)
  assert.equal(gdi('Arial', 50, true)('PLATFORMER'), 347);
  assert.deepEqual(wrapLines(gdi('Arial', 50, true), 'PLATFORMER', 344), ['PLATFORMER']);
  // Ein Wort breiter als die Box direkt vor einem festen Umbruch: Leerzeile danach.
  // South Park Gold Frame 1 unter Wine (vier zentrierte Texte in 63 px breiten Boxen; Breiten der
  // dortigen Ersatz-Systemschrift): „Damien's“ 71 px und „Scuzzle-“ 68 px mit Leerzeile,
  // „Turkey“ 54 px und „Space“ 50 px ohne. Die zu breiten Wörter sind dort zugleich beidseitig
  // an der Box beschnitten (zweiter Beleg für den horizontalen Beschnitt).
  const gold = { "Damien's": 71, Wrath: 47, Turkey: 54, Terror: 48, 'Scuzzle-': 68, Kong: 41, Space: 50, Visitors: 56, '': 0 };
  const gw = (t) => gold[t];
  assert.deepEqual(wrapLines(gw, "Damien's\r\nWrath", 63), ["Damien's", '', 'Wrath']);
  assert.deepEqual(wrapLines(gw, 'Scuzzle-\r\nKong', 63), ['Scuzzle-', '', 'Kong']);
  assert.deepEqual(wrapLines(gw, 'Turkey\r\nTerror', 63), ['Turkey', 'Terror']);
  assert.deepEqual(wrapLines(gw, 'Space\r\nVisitors', 63), ['Space', 'Visitors']);
  // nur vor einem festen Umbruch, nicht am Textende und nicht nach einem passenden Wort
  assert.deepEqual(wrapLines(w, 'Donaudampfschiff', 50), ['Donaudampfschiff']);
  assert.deepEqual(wrapLines(w, 'ab Donaudampfschiff\ncd', 50), ['ab', 'Donaudampfschiff', '', 'cd']);
  assert.deepEqual(wrapLines(w, 'ab cd\nef', 50), ['ab cd', 'ef']);
  console.log('ok   Umbruch nach Leerzeichen, "-" und "/", Wort samt Leerzeichen, Leerzeile nach zu breitem Wort (Megakid X, South Pong, Dodgeball, Deputy/Mega Cartman, faces, helico, South Park Gold)');
}

// Font-Handle ohne Eintrag (65535): Systemschrift (Zelle 16 px), nicht Arial.
// Breiten aus der Tabelle der Windows-Schrift „System“ (vgasys.fon): Ziffern 8,
// Leerzeichen 4, „W“ 14; A–Z + a–z = 429 px (daraus die Dialogeinheit 8 von
// Windows). South Park Shoot Frame 1: „Click to Begin, or press Q to Quit“
// steht im Original in einer Zeile seiner 256 px breiten Box (mit Verdana fett
// 14 px waren es im Player zwei); South Park Gold: „Damien's“ = 62 px in der
// 63 px breiten Box.
{
  const { game } = await loadGameFile(join(SP, 'South Park Ultra'));
  const sys = fontSpec(game, 65535);
  assert.ok(sys.system && sys.lineHeight === 16 && /^bold 13px Arial/.test(sys.css), JSON.stringify(sys));
  const st = systemCharWidths();
  const sw = (t) => gdiTextWidth(st, t);
  assert.equal(st.length, 190);
  assert.deepEqual([sw(' '), sw('0'), sw('W'), sw('i'), sw('m')], [4, 8, 14, 4, 12]);
  assert.equal(sw('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'), 429);
  assert.equal(sw('Click on Kenny To Take Care Of'), 203);
  const begin = 'Click to Begin, or press Q to Quit';
  assert.equal(sw(begin), 211);
  assert.deepEqual(wrapLines(sw, begin, 256), [begin]);
  assert.equal(sw("Damien's"), 62);
  assert.deepEqual(wrapLines(sw, "Damien's\r\nWrath", 63), ["Damien's", 'Wrath']);
  {
    const shoot = await loadGameFile(join(SP, 'South Park Shoot'));
    const txt = [...shoot.game.frameItems.values()].find((it) => it.properties?.text?.paragraphs?.[0]?.value === begin);
    assert.ok(txt && txt.properties.text.width === 256 && fontSpec(shoot.game, txt.properties.text.paragraphs[0].font).system, 'South Park Shoot: Systemschrift, Box 256 px');
  }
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
// "sichtbar beim Start" ist (AWESOME-O Frame 1); Kasten 109x95 wie im Original
{
  const { rt } = await start(join(SP, 'AWESOME-O Saves the World - Ezezeta'), 0);
  run(rt, 3);
  const q = rt.question;
  assert.ok(q, 'Frage offen');
  assert.deepEqual([q.label.text, q.answers.map((a) => a.text), q.x, q.y, q.width, q.height],
    ['Menu', ['Start', 'Quit'], 259, 227, 109, 95]);
  assert.deepEqual(q.answers.map((a) => a.box), [[278, 261, 350, 284], [278, 291, 350, 314]]);
  rt.answerQuestion(0);
  run(rt, 5);
  assert.equal(rt.frameIndex, 1, '„Start“ -> Frame 2');
  console.log('ok   AWESOME-O: Frage „Menu“ beim Framestart, Kasten 109×95');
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
// "GAME OVER" stellt sich nicht von selbst (sie ist "verborgen beim
// Start", Objektkopf 0x2B Bit 3)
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
