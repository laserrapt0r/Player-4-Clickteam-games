// Tastenbelegung aus den Spieldaten (src/runtime/controls-info.js) an Spielen
// verschiedener Formate: Klik & Play (Sonic 3D, Installer), Fusion-Builds
// (South Pong, Kenny's Quest, Tic-Tac-Cartman), TGF/CnC (PacMan mit Menü),
// dazu tote Zeilen/Gruppen an einer künstlichen Event-Tabelle.
// node test/controls-info.test.mjs [/k]
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadGameFile } from './headless.mjs';
import { analyzeControls, formatControls, keyName } from '../src/runtime/controls-info.js';
import { setLang } from '../src/i18n.js';

const root = process.argv[2] || '/k';
const SP = join(root, 'sp/SPGames_knp');
let failures = 0;
async function test(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}\n     ${e.stack || e.message}`); }
}
const load = async (p) => (await loadGameFile(p)).game;
const row = (rows, input) => rows.find((r) => r.input === input);
const show = (rows) => rows.map((r) => `${r.input} => ${r.effect}`).join(' | ');

setLang('de');

await test('Tastennamen lokalisiert (VK -> Name)', () => {
  assert.equal(keyName(32), 'Leertaste');
  assert.equal(keyName(17), 'Strg');
  assert.equal(keyName(65), 'A');
  assert.equal(keyName(113), 'F2');
  assert.equal(keyName(100), 'Num 4');
  assert.equal(keyName(38), '↑');
  setLang('en');
  assert.equal(keyName(32), 'Space');
  assert.equal(keyName(17), 'Ctrl');
  setLang('de');
});

await test('Sonic 3D (Klik & Play, Installer): Frame 1 wartet auf Feuer 2 = S, Feuer 1 = A (SkipMonitor) entfällt', async () => {
  const game = await load(join(root, 'kgames/sonic3d'));
  const f = formatControls(game, 0);
  assert.equal(f.frame.length, 1, show(f.frame));
  assert.equal(f.frame[0].input, 'S (Feuer 2)');
  assert.equal(f.frame[0].effect, 'nächster Bildschirm');
  assert.equal(f.multiPlayer, false);
  const a = row(f.game, 'A (Feuer 1)');
  assert.ok(a && /springt zu Frame 1/.test(a.effect), show(f.game));
  assert.ok(f.game.some((r) => r.input === '↑ ↓ ← →' && /^bewegt /.test(r.effect)), '8-Richtungen-Bewegung');
  setLang('en');
  const e = formatControls(game, 0);
  assert.equal(e.frame[0].input, 'S (fire 2)');
  assert.equal(e.frame[0].effect, 'next screen');
  setLang('de');
});

await test('South Pong (Fusion): zwei Spieler, Objektklicks im Menü, Menükürzel', async () => {
  const game = await load(join(SP, 'South Pong/pong.exe'));
  const f = formatControls(game, 1);
  assert.equal(f.multiPlayer, true);
  const click = row(f.frame, 'Linksklick auf „Active object 6“');
  assert.ok(click && click.effect === 'nächster Bildschirm', show(f.frame));
  assert.ok(f.frame.some((r) => /^Linksklick auf/.test(r.input) && /^springt zu Frame \d/.test(r.effect)), show(f.frame));
  assert.ok(row(f.game, 'Spieler 1: ← →'), show(f.game));
  assert.ok(row(f.game, 'Spieler 2: A S'), show(f.game));
  const space = row(f.game, 'Leertaste');
  assert.ok(space && /\(je nach Spielsituation\)/.test(space.effect), 'Leertaste nur bei Spielende');
  const menu = row(f.game, 'Alt+F4');
  assert.ok(menu && menu.cat === 'menu' && /Menü „Quit“; Beenden/.test(menu.effect), show(f.game));
  assert.equal(formatControls(game, 0).frame.length, 0, 'Titelbild ohne Eingabe');
});

await test("Kenny's Quest (Fusion): Plattform-Sprung mit Strg (Feuer 2), Klickzonen", async () => {
  const game = await load(join(SP, "Kenny's Quest - Matthew Bayne/kenny.exe"));
  const { frames } = analyzeControls(game);
  const fi = frames.findIndex((rows) => rows.some((r) => r.effects.size && [...r.effects.values()].some((e) => e.mt === 'jump')));
  assert.ok(fi >= 0, 'ein Frame mit Plattformbewegung');
  const f = formatControls(game, fi);
  const jump = row(f.frame, 'Strg (Feuer 2)');
  assert.ok(jump && /springt: /.test(jump.effect), show(f.frame));
  assert.ok(row(f.frame, '← →'), 'laufen');
  const g = formatControls(game, 2);
  assert.ok(g.frame.some((r) => /^Linksklick in Bereich \d+,\d+–\d+,\d+$/.test(r.input) && r.effect === 'Beenden'), show(g.frame));
});

await test('Tic-Tac-Cartman (Fusion): Maus bewegt die Figur, Frage beantworten, Esc beendet', async () => {
  const game = await load(join(SP, 'Tic-Tac-Cartman/cartman.exe'));
  const f = formatControls(game, 1);
  assert.equal(f.multiPlayer, false, 'Mausbewegungen zählen nicht als eigene Spieler');
  assert.ok(row(f.frame, 'Maus bewegen')?.effect.includes('Playing Piece'), show(f.frame));
  const q = f.frame.find((r) => /^Frage „What would you like/.test(r.input));
  assert.ok(q && /Bildschirm neu starten/.test(q.effect) && /Beenden/.test(q.effect), show(f.frame));
  assert.equal(row(f.frame, 'Esc')?.effect, 'Beenden');
  assert.equal(row(f.frame, 'Umschalt (Feuer 1)')?.effect, 'wird abgefragt');
  assert.match(row(formatControls(game, 0).frame, 'Leertaste')?.effect || '', /nächster Bildschirm \(je nach/);
  assert.ok(!f.game.some((r) => r.cat === 'menu'), 'Menüleiste verborgen: keine Kürzel');
});

await test('PacMan (TGF/CnC): feste Tasten, beliebige Taste, Menükürzel', async () => {
  const game = await load(join(root, 'tgf/tgfcnc/pacman'));
  const f = formatControls(game, 0);
  assert.equal(row(f.frame, 'Esc')?.effect, 'Beenden', show(f.frame));
  assert.equal(row(f.frame, 'Leertaste')?.effect, 'nächster Bildschirm');
  assert.ok(row(f.game, 'beliebige Taste'), show(f.game));
  assert.match(row(f.game, 'F2')?.effect || '', /Menü „New“; Neustart/);
  assert.match(row(f.game, 'Esc')?.where || '', /^Frames 1–17$/);
  setLang('en');
  assert.match(row(formatControls(game, 0).game, 'F2')?.effect || '', /menu “New”; restart/);
  setLang('de');
});

await test('mcad (CnC-Installer): Steuerelemente der Erweiterungen (Knöpfe, Eingabefelder)', async () => {
  const game = await load(join(root, 'tgf/tgfcnc/mcad'));
  const f = formatControls(game, 2);
  assert.ok(row(f.frame, 'Eingabefeld „Edit Object“: Text eingeben'), show(f.frame));
  assert.match(row(f.frame, 'Knopf „resume“ anklicken')?.effect || '', /^springt zu/);
  assert.match(row(formatControls(game, 1).frame, 'Linksklick auf „load game“')?.effect || '', /springt zu Frame 4 „Load“/);
});

await test('tote Zeilen: SkipMonitor, Never, inaktive Gruppe (aktiviert / nie aktiviert), verneinte Taste', () => {
  const cond = (objectType, num, value, extra = {}) => ({ objectType, num, objectInfo: 0, flags: 0, otherFlags: 0, parameters: value === undefined ? [] : [{ code: 0, value }], ...extra });
  const act = (objectType, num, value) => ({ objectType, num, objectInfo: 0, parameters: value === undefined ? [] : [{ code: 0, value }] });
  const KEY = (vk, extra) => cond(-6, -1, vk, extra);
  const groups = [
    { conditions: [KEY(65)], actions: [act(-1, 1)] },                              // A: SkipMonitor
    { conditions: [KEY(66), cond(-1, -2)], actions: [act(-3, 4)] },                 // B: Never
    { conditions: [cond(-1, -10, { flags: 1, id: 7, name: 'tot' })], actions: [] }, // inaktive Gruppe 7
    { conditions: [KEY(67)], actions: [act(-3, 4)] },                               // C: in Gruppe 7
    { conditions: [cond(-1, -11)], actions: [] },
    { conditions: [cond(-1, -10, { flags: 1, id: 8, name: 'später' })], actions: [] },
    { conditions: [KEY(68)], actions: [act(-3, 5)] },                               // D: Gruppe 8, wird aktiviert
    { conditions: [cond(-1, -11)], actions: [] },
    { conditions: [KEY(69, { otherFlags: 1 })], actions: [act(-3, 4)] },            // NOT E
    { conditions: [KEY(70)], actions: [act(-1, 6, { id: 8 })] },                    // F aktiviert Gruppe 8
    { conditions: [KEY(70)], actions: [act(-1, 1)] },                               // F doppelt, ohne Wirkung
  ];
  const game = { name: 'synthetisch', header: {}, frameItems: new Map(), frames: [{ name: 'Frame 1', instances: [], parsedEvents: { groups } }] };
  const f = formatControls(game, 0);
  assert.deepEqual(f.frame.map((r) => `${r.input}=${r.effect}`), ['D=Neustart', 'F=wird abgefragt']);
});

process.exit(failures ? 1 : 0);
