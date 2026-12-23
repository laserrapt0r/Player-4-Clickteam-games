// Menüleiste, Unteranwendungen, Programmstart, Video und die Erweiterungen
// der Anwendungsprogramme (ext-apps.js) headless an den Korpus-Programmen.
// node test/apps.test.mjs [/k]
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadGameFile, attachExternalFiles, FakeInput, FakeAudio } from './headless.mjs';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { parseMenu, menuCommands } from '../src/format/menu.js';
import { decodeAvi } from '../src/runtime/avi.js';

const root = process.argv[2] || '/k';
const T = join(root, 'tgf/tgfcnc');

async function start(dir, frame = 0) {
  const { game, file } = await loadGameFile(join(T, dir));
  await attachExternalFiles(game, file);
  telemetry.reset();
  const logs = [];
  const rt = new RuntimeCore(game, { input: new FakeInput(), audio: new FakeAudio(), log: (m) => logs.push(m) });
  rt.startFrame(frame);
  return { rt, game, logs };
}
const run = (rt, ticks) => { for (let i = 0; i < ticks && rt.running; i++) rt.safeTick(); };
const find = (rt, name) => rt.frameState.instances.find((i) => i.item?.name === name);

// Menü-Vorlage (TGF-Segment 09) mit Untermenüs, Häkchen, Kürzeln
{
  const { game } = await loadGameFile(join(T, 'sf2'));
  const m = parseMenu(game.menuData);
  assert.deepEqual(m.items.map((i) => i.text), ['&File', '&Game', '&Options', '&Help']);
  const ids = menuCommands(m).map((i) => i.id);
  for (const id of [1010, 2003, 2013, 2048, 1020, 2108, 2109, 2110, 1024]) assert.ok(ids.includes(id), `id ${id}`);
  assert.ok(m.accels.some((a) => a.key === 119 && a.id === 1022), 'F8 -> Menü verbergen');
  console.log(`ok   Menü sf2: ${ids.length} Befehle, ${m.accels.length} Kürzel`);
}

// Menüwahl -> MenuSelected -> KCMIXER / CheckMenu; F8 schaltet die Leiste um
{
  const { rt } = await start('sf2', 2);
  run(rt, 5);
  assert.ok(rt.menu.visible);
  rt.menu.select(2108); run(rt, 2);
  rt.menu.select(2110); run(rt, 2);
  const mixer = find(rt, 'Mixer');
  assert.equal(mixer.ext.wave, 0);
  assert.equal(mixer.ext.midi, 0);
  assert.ok(rt.menu.state(2108).checked && !rt.menu.state(1020).checked);
  rt.input.press(119); run(rt, 1); rt.input.release(119);
  assert.equal(rt.menu.visible, false);
  rt.input.press(119); run(rt, 1); rt.input.release(119);
  assert.equal(rt.menu.visible, true);
  console.log('ok   sf2: Menübefehle, Mixer, F8');
}

// Unteranwendung: ucp lädt zTEMPz.ccn (Welcome) in Frame 3
{
  const { rt } = await start('ucp', 2);
  run(rt, 60);
  const a = rt.frameState.instances.find((i) => i.ext?.subApp)?.ext.subApp;
  assert.ok(a && !a.finished, 'Unteranwendung läuft');
  assert.equal(a.game.name, 'Welcome');
  assert.ok(a.rt.tickCount >= 59);
  rt.input.press(27); run(rt, 3);
  assert.ok(telemetry.notes.some((n) => n.kind === 'subapp-end' && n.game === 'Welcome'));
  console.log('ok   ucp: Unteranwendung Welcome, Esc beendet sie');
}

// ExecuteFixedProgram: F4 (Menükürzel „Frame Editor“, verbraucht die Taste)
// -> Utilities\Frame Editor.exe -> .cca daneben
{
  const { rt } = await start('nepro', 1);
  const launched = [];
  rt.onExecuteProgram = (rel) => launched.push(rel);
  run(rt, 10);
  rt.input.press(115); run(rt, 2);
  assert.deepEqual(launched, ['Utilities/Frame Editor.cca']);
  assert.equal(rt.executeProgram('Notepad.exe', 'x.txt'), false, 'Notepad nur protokolliert');
  console.log('ok   nepro: Programmstart lädt Frame Editor.cca');
}

// KCVFW: Cinepak-AVI aus dem Installer
{
  const { rt, game } = await start('pdo', 0);
  const avi = [...game.externalFiles].find(([k]) => /e3d1\.avi$/i.test(k.replace(/\\/g, '/')));
  const v = decodeAvi(avi[1]);
  assert.equal(v.count, 26);
  const early = v.frame(3).slice(); v.frame(20);
  assert.deepEqual(v.frame(3), early); // zurück über den Anfang
  assert.equal(v.width, 140);
  run(rt, 100);
  const inst = rt.frameState.instances.find((i) => i.ext?.video);
  assert.ok(inst.ext.plays >= 1 && inst.y1 > -168, 'Video spielt und fährt ins Bild');
  console.log('ok   pdo: AVI dekodiert, Video spielt');
}

// kctitle, KCMCI-Status (E80/E81), CurrentText
{
  const { rt } = await start('wavedit', 0);
  run(rt, 30);
  assert.equal(rt.windowTitle, 'Cellosoft Wave Editor 1.0 [blank.wav]');
  assert.equal(find(rt, 'Samples-per-second').ext.sel, 3);
  assert.equal(find(rt, 'Music Mode...').textOverride, 'Stopped');
  console.log('ok   wavedit: Titel, MCI-Status, CurrentText');
}

// INIPLUS: Wert schreiben, nach Neustart lesen (Gruppe/Eintrag-Ausdruck)
{
  const { rt } = await start('scombat', 0);
  run(rt, 3);
  const ini = rt.vfs.ini(find(rt, 'Ini Plus').ext.file);
  ini.set('Options', 'Density', 9);
  rt.restartApplication(); run(rt, 3);
  const o = find(rt, 'Active object 1');
  assert.equal(o.x, (9 - 1) * 15 + o.values[0] - 58);
  console.log('ok   scombat: Ini Plus Gruppe/Eintrag');
}

console.log('apps: alle Prüfungen bestanden');
