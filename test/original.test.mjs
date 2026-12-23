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
import { coreFontCell, wrapLines, fontSpec, isSubstituteFont, gdiCharWidths, gdiTextWidth, systemCharWidths, bitmapFont, computeView } from '../src/runtime/render.js';
import { cssFont } from '../src/runtime/widgets.js';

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
  // keine Tabelle: unter 4 px, keine Kern- oder Bitmapschrift -> der Browser misst
  assert.equal(gdiCharWidths('Arial', 3), null);
  // „Courier“ ist unter Windows eine Bitmapschrift (8 px je Zeichen), nicht Courier New
  assert.deepEqual([...new Set(gdiCharWidths('Courier', 13))], [8]);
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
  // Am Original gemessen mit Kopien, in denen nur die Schrifthöhe in der Schriftbank geändert ist:
  // South Park Pro-Racing Frame 1, „Acellerate|Brake|Turn left|Turn right“ zentriert in 306 px –
  // Comic Sans MS 62 px: „Acellerate“ 304 px, „Brake“ in Zeile 2; 63 px: 310 px, beidseitig an
  // der Box beschnitten, Zeile 2 leer, „Brake“ in Zeile 3. South Park Shoot Frame 1, „SOUTH|PARK“
  // in 530 px – Times New Roman fett kursiv 156 px: 529 px, „PARK“ in Zeile 2; 157 px: 531 px,
  // „PARK“ aus dem Fenster geschoben.
  const cs = (px) => gdi('Comic Sans MS', px);
  const controls = 'Acellerate\r\nBrake\r\nTurn left\r\nTurn right';
  assert.deepEqual([cs(62)('Acellerate'), cs(63)('Acellerate')], [304, 310]);
  assert.deepEqual(wrapLines(cs(62), controls, 306), ['Acellerate', 'Brake', 'Turn left', 'Turn right']);
  assert.deepEqual(wrapLines(cs(63), controls, 306), ['Acellerate', '', 'Brake', 'Turn left', 'Turn right']);
  const tnr = (px) => { const t = gdiCharWidths('Times New Roman', px, true, true); return (s) => gdiTextWidth(t, s); };
  assert.deepEqual([tnr(156)('SOUTH'), tnr(157)('SOUTH')], [529, 531]);
  assert.deepEqual(wrapLines(tnr(156), 'SOUTH\r\nPARK', 530), ['SOUTH', 'PARK']);
  assert.deepEqual(wrapLines(tnr(157), 'SOUTH\r\nPARK', 530), ['SOUTH', '', 'PARK']);
  // nur vor einem festen Umbruch, nicht am Textende und nicht nach einem passenden Wort
  assert.deepEqual(wrapLines(w, 'Donaudampfschiff', 50), ['Donaudampfschiff']);
  assert.deepEqual(wrapLines(w, 'ab Donaudampfschiff\ncd', 50), ['ab', 'Donaudampfschiff', '', 'cd']);
  assert.deepEqual(wrapLines(w, 'ab cd\nef', 50), ['ab cd', 'ef']);
  console.log('ok   Umbruch nach Leerzeichen, "-" und "/", Wort samt Leerzeichen, Leerzeile nach zu breitem Wort (Megakid X, South Pong, Dodgeball, Deputy/Mega Cartman, faces, helico, Pro-Racing, South Park Shoot)');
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

// Windows-Bitmapschriften (MS Sans Serif, Small Fonts, Courier, Fixedsys):
// feste Größen, ganzzahlig vergrößert, fett je Zeichen 1 px breiter. Gemessen
// unter Wine mit dessen Nachbauten der Schriften (fonts-wine; +font-Protokoll:
// GetTextMetrics/GetTextExtent) – nicht an echtem Windows:
//   South Park Pro-Racing Frame 1: MS Sans Serif -16 und -20 -> Zelle 20 (Ascent 16),
//     „Press CTRL+Y to change Controls“ 243 px, „Press space to continue“ 170 px;
//     -32 -> dieselbe Größe verdoppelt (Zelle 40, Ascent 32), „Kenny … Cartman“ 434 px
//   SP Extreme Frame 1: MS Sans Serif -19 fett -> Zelle 20, „SOUTH PARK“ 113 px
//   South Park Gold Frame 1: Small Fonts -8 fett -> Zelle 11 (Ascent 9), tmOverhang 1
{
  const m = (face, h, bold, t) => { const b = bitmapFont(face, h, bold); return [b.cell, b.ascent, b.scale, gdiTextWidth(b.widths, t)]; };
  assert.deepEqual(m('MS Sans Serif', -16, false, 'Press CTRL+Y to change Controls'), [20, 16, 1, 243]);
  assert.deepEqual(m('MS Sans Serif', -20, false, 'Press space to continue'), [20, 16, 1, 170]);
  assert.deepEqual(m('MS Sans Serif', -32, false, 'Kenny                            Cartman'), [40, 32, 2, 434]);
  assert.deepEqual(m('MS Sans Serif', -19, true, 'SOUTH PARK'), [20, 16, 1, 113]);
  assert.deepEqual(m('Small Fonts', -8, true, '').slice(0, 3), [11, 9, 1]);
  // die größte Größe, die nicht höher ist als verlangt (Zeichenhöhe = Zelle - Internal Leading)
  assert.deepEqual([-8, -11, -12, -13, -15, -16].map((h) => bitmapFont('MS Sans Serif', h).cell), [13, 13, 13, 16, 16, 20]);
  assert.deepEqual([13, 15, 16, 19, 20].map((h) => bitmapFont('MS Sans Serif', h).cell), [13, 13, 16, 16, 20], 'positive Höhe = Zellenhöhe');
  // feste Breite: Courier 8 px (fett 9), Fixedsys 8 px
  assert.deepEqual(m('Courier', -13, false, 'abc'), [13, 11, 1, 24]);
  assert.deepEqual(m('Courier', -13, true, 'abc'), [13, 11, 1, 27]);
  assert.deepEqual(m('Fixedsys', -13, false, 'abc'), [15, 12, 1, 24]);
  assert.equal(bitmapFont('Arial', -13), null);
  assert.equal(bitmapFont('MS Serif', -13), null, 'ohne Nachbau in Wine: bleibt bei der Ersatzschrift');
  // fontSpec: Zeilenhöhe und Breiten aus der Tabelle, gezeichnet mit einer Ersatzschrift
  const g = { fontBank: new Map([[1, { height: -16, weight: 400, faceName: 'MS Sans Serif' }], [2, { height: -8, weight: 700, faceName: 'Small Fonts' }], [3, { height: -13, weight: 700, faceName: 'System' }]]) };
  const ss = fontSpec(g, 1);
  assert.ok(ss.bitmap && !ss.system && ss.lineHeight === 20 && /^16px Arial/.test(ss.css), JSON.stringify(ss.css));
  assert.equal(gdiTextWidth(gdiCharWidths(ss.face, ss.size, ss.bold, ss.italic), 'Press CTRL+Y to change Controls'), 243, 'gdiCharWidths kennt die Bitmapschrift');
  const sf = fontSpec(g, 2);
  assert.ok(sf.bitmap && sf.lineHeight === 11 && /^bold 9px Arial/.test(sf.css), sf.css);
  assert.equal(fontSpec(g, 3).system, true, '„System“ in seiner eigenen Größe bleibt die Systemschrift');
  assert.equal(fontSpec(g, 1, { face: 'Arial' }).bitmap, undefined, 'per Aktion gesetzte Schrift gilt');
  // Small Fonts: A–Z + a–z = 283 px, fett 52 px mehr (in South Park Gold stimmten drei
  // Textzeilen von 663, 369 und 291 px mit der Tabelle überein)
  const az = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  assert.equal(gdiTextWidth(bitmapFont('Small Fonts', -8).widths, az), 283);
  assert.equal(gdiTextWidth(sf.bitmap.widths, az), 283 + 52);
  assert.equal(gdiTextWidth(bitmapFont('MS Sans Serif', -11).widths, az), 323);
  console.log('ok   Bitmapschriften: Größenwahl, Vergrößerung, Breiten (Pro-Racing, SP Extreme, South Park Gold)');
}

// Schrift der Steuerelemente (Knöpfe, Listen, Eingabefelder): der Name endet am ersten
// Nullbyte (die Knöpfe lesen das ganze 32-Byte-Feld), Bitmapschriften in der Größe, die GDI
// wählt. Am Original gemessen: ucp Frame 2 – Knöpfe „Exit“/„Run“ und die Dateiliste mit
// LOGFONT „SYSTEM“, Höhe 8, Gewicht 0 zeigen die fette Systemschrift (Zelle 16: „Exit“ 25 px
// breit, mittig im 64×32-Knopf; Listenzeilen 16 px auseinander); QuickHtml Frame 1 – Eingabefeld
// mit „Fixedsys“ -8: Zeilen 15 px auseinander, Spalten 8 px (ein Tabulator = 64 px).
{
  const sys = cssFont({ height: 8, weight: 0, faceName: 'SYSTEM' });
  assert.match(sys, /^bold 13px\/16px Arial/);
  assert.equal(cssFont({ height: 8, weight: 0, faceName: `SYSTEM${'\0'.repeat(26)}` }), sys, 'Name endet am Nullbyte');
  assert.equal(cssFont({ height: -8, weight: 700, faceName: 'System' }), sys);
  assert.equal(cssFont({ height: -12, weight: 400, faceName: '' }), sys, 'ohne Namen: Systemschrift');
  assert.match(cssFont({ height: -11, weight: 700, faceName: 'Arial\0\0\0x"y' }), /^bold 11px\/14px "Arial", /, 'Reste hinter dem Namen zählen nicht');
  // feste Breite: Ersatzschrift so groß, dass ihre Spalten (0,6 em) 8 px breit sind
  assert.match(cssFont({ height: -8, weight: 400, faceName: 'Fixedsys' }), /^13\.33px\/15px "Courier New"/);
  assert.match(cssFont({ height: -13, weight: 400, faceName: 'MS Sans Serif' }), /^13px\/16px Arial/);
  assert.match(cssFont({ height: -9, weight: 400, faceName: 'Small Fonts' }), /^9px\/11px Arial/);
  assert.match(cssFont({ height: -12, weight: 400, italic: 1, faceName: 'Times New Roman' }), /^italic 12px\/15px "Times New Roman", /);
  console.log('ok   Steuerelemente: Systemschrift trotz Nullbytes im Namen, Bitmapschriften nach Tabelle (ucp, QuickHtml)');
}

// Frame kleiner als das Fenster: mittig, waagrecht wie senkrecht, abgerundet;
// darum die Randfarbe aus dem Dateikopf. Gemessen: twig (TGF, 640x400 in
// 640x480: 40 px oben und unten), Tank Attack (TGF, 320x200: 160/140),
// Park Wars (Fusion, 309x91: 165/194), South Park Derby (Fusion, maximiert:
// 500x500 mittig in 1016x722 = 258/111, Rand in der Randfarbe 15,0,191).
{
  const v = (fw, fh, W, H, flags = {}) => { const r = computeView({ header: {} }, { width: fw, height: fh, flags }, { width: W, height: H }); return [r.offX, r.offY]; };
  assert.deepEqual(v(640, 400, 640, 480), [0, 40]);
  assert.deepEqual(v(320, 200, 640, 480), [160, 140]);
  assert.deepEqual(v(309, 91, 640, 480), [165, 194]);
  assert.deepEqual(v(500, 500, 1016, 722), [258, 111]);
  assert.deepEqual(v(800, 600, 640, 480), [0, 0]);
  for (const [dir, win, fr, off] of [[join(T, 'twigsetup.exe'), [640, 480], [640, 400], [0, 40]], [join(T, 'tank'), [640, 480], [320, 200], [160, 140]], [join(SP, 'Park Wars (Demo)'), [640, 480], [309, 91], [165, 194]]]) {
    const { game } = await loadGameFile(dir);
    const f = game.frames[0];
    assert.deepEqual([game.header.windowWidth, game.header.windowHeight, f.width, f.height], [...win, ...fr], dir);
    const r = computeView(game, f, { width: win[0], height: win[1] });
    assert.deepEqual([r.offX, r.offY], off, dir);
  }
  const derby = await loadGameFile(join(SP, 'South Park Derby'));
  const b = derby.game.header.borderColor;
  assert.deepEqual([b.r, b.g, b.b], [15, 0, 191]);
  console.log('ok   Frame kleiner als das Fenster: mittig, Randfarbe (twig, Tank Attack, Park Wars, Derby)');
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
// "sichtbar beim Start" ist (AWESOME-O Frame 1); Kasten 94x95 wie im Original
// (Systemschrift: Knöpfe mindestens 64 - 1 breit, 16 px links und 15 rechts davon)
{
  const { rt } = await start(join(SP, 'AWESOME-O Saves the World - Ezezeta'), 0);
  run(rt, 3);
  const q = rt.question;
  assert.ok(q, 'Frage offen');
  assert.deepEqual([q.label.text, q.answers.map((a) => a.text), q.x, q.y, q.width, q.height],
    ['Menu', ['Start', 'Quit'], 259, 227, 94, 95]);
  assert.deepEqual(q.answers.map((a) => a.box), [[275, 261, 338, 284], [275, 291, 338, 314]]);
  rt.answerQuestion(0);
  run(rt, 5);
  assert.equal(rt.frameIndex, 1, '„Start“ -> Frame 2');
  console.log('ok   AWESOME-O: Frage „Menu“ beim Framestart, Kasten 94×95');
}

// ... und nicht, wenn es verborgen startet: Tic-Tac-Cartman Frame 2 zeigt
// nur die per Ereignis gestellte Frage, an deren Position, Höhe wie im Original
{
  const { rt } = await start(join(SP, 'Tic-Tac-Cartman'), 1);
  run(rt, 80);
  const q = rt.question;
  assert.ok(q && q.label.text.startsWith('What will the 1st player be?'), q?.label.text);
  assert.deepEqual([q.x, q.y, q.height, q.answers[0].box[1], q.answers[0].box[3], q.answers[1].box[1]], [37, 109, 173, 161, 208, 221]);
  assert.deepEqual([q.width, q.answers[0].box[0] - q.x, q.answers[0].box[2] - q.answers[0].box[0]], [304, 28, 249]);
  console.log('ok   Tic-Tac-Cartman: nur die Ereignis-Frage, Kasten 304×173, Knöpfe 249×47 im 60er-Raster');
}

// Maße des Fragekastens, am Original gemessen (Wine mit den echten Schriften): South Park Ultra
// in Systemschrift (Frame 2: Frage 189 px; Frame 58: Antwort 225 px; Frame 64) und
// Tic-Tac-Cartman mit Kopien, in denen nur die Schrifthöhen in der Schriftbank geändert sind
// (Frage Arial 21 px, Antworten Arial 27 px). Je Fall: Breite×Höhe, Knopf Breite×Höhe,
// Rand links, oberster Knopf ab Kastenoberkante.
{
  const box = async (path, frame, fonts = []) => {
    const { game, file } = await loadGameFile(path);
    await attachExternalFiles(game, file);
    for (const [from, to] of fonts) for (const f of game.fontBank.values()) if (f.height === from) f.height = to;
    telemetry.reset();
    const rt = new RuntimeCore(game, { input: new FakeInput(), audio: new FakeAudio(), log: () => {} });
    rt.startFrame(frame);
    for (let i = 0; i < 80 && !rt.question; i++) rt.safeTick();
    if (!rt.question) { // per Ereignis gestellt (Ultra): das Frage-Objekt des Frames direkt stellen
      const inst = rt.frameState.instances.find((i) => i.item?.objectType === 4);
      rt.askQuestion(inst, inst.x, inst.y);
    }
    const k = rt.question, a = k.answers[0].box;
    return [k.width, k.height, a[2] - a[0], a[3] - a[1], a[0] - k.x, a[1] - k.y];
  };
  const ultra = join(SP, 'South Park Ultra'), ttc = join(SP, 'Tic-Tac-Cartman');
  assert.deepEqual(await box(ultra, 1), [219, 125, 188, 23, 16, 34], 'Ultra Frame 2: Frage bestimmt die Breite');
  assert.deepEqual(await box(ultra, 57), [285, 185, 254, 23, 16, 34], 'Ultra Frame 58: breiteste Antwort bestimmt die Breite');
  assert.deepEqual(await box(ultra, 63), [185, 125, 154, 23, 16, 34], 'Ultra Frame 64');
  const cases = [
    [[[-27, -11]], [304, 98, 279, 20, 13, 45]], [[[-27, -13]], [304, 107, 279, 23, 13, 46]], [[[-27, -16]], [304, 113, 267, 26, 19, 46]],
    [[[-27, -20]], [304, 133, 261, 33, 22, 48]], [[[-27, -24]], [304, 151, 255, 39, 25, 50]], [[[-27, -36]], [304, 208, 231, 60, 37, 55]],
    [[[-27, -40]], [320, 223, 235, 66, 43, 56]], [[[-27, -48]], [377, 265, 280, 81, 49, 60]],
    // Frage kleiner: die Antworten bestimmen die Breite (Text + 4 Randeinheiten), Knopf mindestens 64 - 1
    [[[-21, -8]], [212, 152, 157, 47, 28, 31]], [[[-21, -8], [-27, -11]], [108, 77, 83, 20, 13, 24]], [[[-21, -4], [-27, -11]], [88, 69, 63, 20, 13, 16]],
    [[[-21, -4], [-27, -4]], [76, 32, 63, 6, 7, 13]], [[[-21, -4], [-27, -13]], [97, 78, 72, 23, 13, 17]],
  ];
  for (const [fonts, want] of cases) assert.deepEqual(await box(ttc, 1, fonts), want, `Tic-Tac-Cartman mit Schrifthöhen ${JSON.stringify(fonts)}`);
  console.log(`ok   Fragekasten: Maße aus Zeilenhöhen und Breite des „X“ (Ultra 3 Frames, Tic-Tac-Cartman ${cases.length} Schriftgrößen)`);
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
