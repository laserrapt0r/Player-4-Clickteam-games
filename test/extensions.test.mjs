// Extension objects of the 16-bit games: virtual file system + INI
// semantics, EDITDATA conversion (src/format/oldext.js) and headless runs of
// real corpus games: kcpop message box suspending the event loop (South
// Park Mario), KCINI save/load across a "reload" (ihwec), KCLIST/kcfile/
// kcwctrl (miniview), KCCOMBO/KCEDIT (vam), GFINI/GFBUTTON (MQbeta1),
// kcdraw (Lines.scr).
//
//   node test/extensions.test.mjs [corpusRoot]     (default /k)

import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { VirtualFS, IniFile, profileInt, wildcard } from '../src/runtime/vfs.js';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { FakeInput, FakeAudio, loadGameFile, attachExternalFiles } from './headless.mjs';
import { setLang } from '../src/i18n.js';

setLang('de'); // feste Sprache: Standardknöpfe der Meldungsfenster auf Deutsch (Ja/Nein)

const root = process.argv[2] || '/k';
let failures = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}: ${e.stack || e.message}`); }
};

// localStorage stand-in (VirtualFS persistence)
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

await test('IniFile: Windows-Profilsemantik', () => {
  const ini = new IniFile('; c\r\n[Save]\r\nLives = 3\r\nName=Kenny\r\n\r\n[pos.mario]\npos=10,20\n', 'x.ini', null);
  assert.equal(ini.get('save', 'LIVES'), '3');
  assert.equal(ini.get('SAVE', 'name'), 'Kenny');
  assert.equal(ini.get('nope', 'x'), '');
  ini.set('Save', 'lives', 5);
  ini.set('', '', 'leer');
  assert.equal(ini.get('Save', 'Lives'), '5');
  assert.equal(ini.serialize(), '[Save]\r\nLives=5\r\nName=Kenny\r\n\r\n[pos.mario]\r\npos=10,20\r\n\r\n[]\r\n=leer\r\n');
  ini.deleteItem('save', 'name');
  ini.deleteGroup('POS.MARIO');
  assert.equal(ini.serialize(), '[Save]\r\nLives=5\r\n\r\n[]\r\n=leer\r\n');
  assert.equal(profileInt(' 42abc'), 42);
  assert.equal(profileInt('-7'), -7);
  assert.equal(profileInt('x'), 0);
  assert.ok(wildcard('*.MID').test('song.mid'));
  assert.ok(!wildcard('*.mid').test('song.midi'));
  assert.ok(wildcard('read.*').test('read'));
});

await test('VirtualFS: Pfade, Listen, Schreiben, Persistenz', async () => {
  const files = new Map([['Eyes.mnv', new Uint8Array([1, 2, 3])], ['sub/Data.TXT', new Uint8Array([65])]]);
  const fs = new VirtualFS(files, 'test-game');
  assert.equal(fs.read('C:\\GAME\\eyes.MNV').length, 3);
  assert.equal(fs.read('eyes.mnv').length, 3); // cwd = C:\GAME
  assert.equal(fs.readText('\\game\\SUB\\data.txt'), 'A');
  assert.deepEqual(fs.list('C:\\GAME\\*.mnv'), ['Eyes.mnv']);
  assert.deepEqual(fs.listDirs('c:\\*'), ['GAME', 'WINDOWS']);
  assert.ok(fs.copy('Eyes.mnv', 'cart.ccn'));
  assert.ok(fs.isFile('C:\\GAME\\CART.CCN'));
  assert.ok(fs.remove('Eyes.mnv'));
  assert.ok(!fs.exists('Eyes.mnv'));
  fs.ini('save.ini').set('', 'Hi-Score', 1234); // bare name -> C:\WINDOWS
  assert.equal(fs.winPath(fs.resolve('save.ini', { iniDefault: true }).key), 'C:\\WINDOWS\\save.ini');
  assert.equal(fs.read('C:\\GAME\\save.ini'), null);
  await flushMicrotasks();
  const again = new VirtualFS(files, 'test-game');
  assert.equal(again.ini('SAVE.INI').get('', 'hi-score'), '1234');
  assert.ok(again.isFile('cart.ccn'));
  assert.ok(!again.exists('Eyes.mnv'), 'Löschen bleibt erhalten');
  assert.equal(again.readText('C:\\WINDOWS\\save.ini'), '[]\r\n=\r\n'.replace('=', 'Hi-Score=1234'));
});

function runtimeFor(game) {
  telemetry.reset();
  return new RuntimeCore(game, { input: new FakeInput(), audio: new FakeAudio(), log: () => {} });
}
const ticks = (rt, n) => { for (let i = 0; i < n && rt.running; i++) rt.safeTick(); };
const byName = (rt, name) => rt.frameState.instances.find((i) => i.item?.name === name);
function clickOn(rt, inst) {
  rt.input.click((inst.x1 + inst.x2) / 2, (inst.y1 + inst.y2) / 2);
  ticks(rt, 2);
}

async function game(path) {
  const { game: g, file } = await loadGameFile(join(root, path));
  assert.ok(g, `${path} nicht geladen`);
  await attachExternalFiles(g, file);
  return g;
}

await test('oldext: Erweiterungsdaten (KCINI, KCLIST, KCCOMBO, KCEDIT, GFBUTTON)', async () => {
  const spm = await game('tgf/tgfcnc/spmario');
  let rt = runtimeFor(spm);
  rt.startFrame(4);
  assert.equal(byName(rt, 'Ini').ext.file, 'save.ini');
  const vam = await game('tgf/tgfcnc/vam');
  rt = runtimeFor(vam);
  rt.startFrame(0);
  const combo = byName(rt, 'Select instruction').ext;
  assert.equal(combo.lines.length, 19);
  assert.equal(combo.lines[16], 'Stop');
  const mq = await game('knp/knp/MQbeta1');
  rt = runtimeFor(mq);
  rt.startFrame(0);
  const nb = byName(rt, 'New').ext;
  assert.equal(nb.buttonType, 3);
  assert.equal(nb.images[0], 0x6c);
  assert.equal(byName(rt, 'Ini 2').ext.file, 'MQuest.INI');
  const mcad = await game('tgf/tgfcnc/mcad');
  rt = runtimeFor(mcad);
  rt.startFrame(2);
  assert.ok(byName(rt, 'Edit Object').ext.flags.Uppercase);
});

await test('kcpop: Esc -> Meldungsfenster hält die Events an, Ja beendet im selben Durchlauf (SP Mario)', async () => {
  const rt = runtimeFor(await game('tgf/tgfcnc/spmario'));
  rt.startFrame(4);
  ticks(rt, 10);
  rt.input.press(27);
  ticks(rt, 1);
  rt.input.release(27);
  assert.ok(rt.popup, 'kein Meldungsfenster');
  assert.equal(rt.popup.text, 'Do you want to quit?');
  assert.deepEqual(rt.popup.buttons, ['Ja', 'Nein']);
  assert.ok(rt.events.suspended);
  const t0 = rt.tickCount;
  ticks(rt, 20);
  assert.equal(rt.tickCount, t0, 'Spiel lief trotz offenem Fenster weiter');
  rt.answerPopup(1); // Nein
  assert.equal(byName(rt, 'Popup Window object').ext.result, 4);
  ticks(rt, 5);
  assert.ok(rt.running && rt.tickCount > t0);
  rt.input.press(27);
  ticks(rt, 1);
  rt.input.release(27);
  assert.ok(rt.popup);
  rt.answerPopup(0); // Ja: "Yes clicked?" is checked after the box in the same loop
  assert.equal(rt.running, false);
  assert.ok(rt.ended);
});

await test('KCINI: Speichern in Frame 8, nach Neustart lädt „Weiter“ das Level (ihwec)', async () => {
  store.clear();
  const g = await game('tgf/tgfcnc/ihwec_share');
  let rt = runtimeFor(g);
  rt.startFrame(7);
  ticks(rt, 5);
  clickOn(rt, byName(rt, 'Button'));
  assert.equal(rt.frameIndex, 8);
  rt.vfs.flush();
  assert.match(rt.vfs.readText('C:\\WINDOWS\\ihwec_level.ini'), /=8/);
  rt = runtimeFor(g); // "reload": new runtime, same localStorage
  rt.startFrame(4);
  ticks(rt, 5);
  clickOn(rt, byName(rt, 'Button 2'));
  assert.equal(rt.frameIndex, 7);
});

await test('KCLIST + kcfile + kcwctrl + KCINI (miniview)', async () => {
  store.clear();
  const rt = runtimeFor(await game('tgf/tgfcnc/miniview/miniview.exe'));
  rt.startFrame(0);
  ticks(rt, 3);
  assert.equal(rt.windowState.w, 75);
  assert.equal(rt.windowState.h, 125);
  rt.startFrame(1);
  ticks(rt, 3);
  const list = byName(rt, 'List');
  assert.deepEqual(list.ext.lines, ['example.mnv', 'Eyes.mnv']);
  list.ext.sel = 1;
  list.ext.queue = new Set([-83]); // double click
  ticks(rt, 3);
  assert.equal(rt.frameIndex, 2);
  assert.equal(rt.vfs.read('C:\\GAME\\cart.ccn').length, rt.vfs.read('Eyes.mnv').length);
});

await test('KCCOMBO + KCEDIT: Befehl wählen und eintragen (vam)', async () => {
  const rt = runtimeFor(await game('tgf/tgfcnc/vam'));
  rt.startFrame(0);
  ticks(rt, 260);
  const combo = byName(rt, 'Select instruction');
  assert.ok(combo.visible);
  combo.ext.sel = 16;
  combo.ext.queue = new Set([-84]);
  ticks(rt, 2);
  clickOn(rt, byName(rt, 'Add instruction'));
  assert.equal(byName(rt, 'Reg5').ext.text, 'STOP');
});

await test('GFBUTTON + GFINI: Neues Spiel schreibt, Laden liest (MQbeta1)', async () => {
  store.clear();
  const g = await game('knp/knp/MQbeta1');
  let rt = runtimeFor(g);
  rt.startFrame(0);
  ticks(rt, 2);
  clickOn(rt, byName(rt, 'New'));
  assert.ok(rt.question, 'keine Frage');
  rt.answerQuestion(0);
  ticks(rt, 2);
  rt.vfs.flush();
  assert.match(rt.vfs.readText('C:\\WINDOWS\\MQuest.INI'), /X=320/);
  rt = runtimeFor(g);
  rt.startFrame(0);
  ticks(rt, 2);
  clickOn(rt, byName(rt, 'Load'));
  assert.equal(rt.globalValues[9], 320);
  assert.equal(rt.globalValues[10], 56);
});

await test('kcdraw: Linien hinter dem springenden Objekt (Lines.scr)', async () => {
  const rt = runtimeFor(await game('tgf/tgfcnc/lines/Lines.scr'));
  rt.startFrame(0);
  ticks(rt, 150);
  const d = byName(rt, 'Draw object').ext;
  assert.ok(d.segments > 100, `nur ${d.segments} Linien`);
  assert.ok(d.pixels > d.segments, 'Linien ohne Punkte');
});

console.log(failures ? `${failures} Test(s) fehlgeschlagen` : 'alle Erweiterungstests bestanden');
process.exit(failures ? 1 : 0);
