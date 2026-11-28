// Installers unpacked in the browser beyond Klik & Play/INSA setup.bin:
// Setup Factory 4/5 (DCL implode), GkSetup (SZDD + SETUP.DAT), Clickteam's
// MMF 1.x install builder (Clickteam DEFLATE). Checks the member lists (CRC-32
// and sizes are verified while unpacking), then loads each game the way the
// browser does and runs it headless for a few seconds.
//
//   node test/installers.test.mjs [corpusRoot]      (default KNP_OLD_KORPUS or /k)

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { readSetupFactory, isSetupFactory } from '../src/format/setupfactory.js';
import { readClickInstall } from '../src/format/clickinstall.js';
import { unSzdd, readGkData } from '../src/format/gksetup.js';
import { identifyInstaller } from '../src/format/installers.js';
import { loadGameFile, runHeadless } from './headless.mjs';
import { setLang } from '../src/i18n.js';

setLang('de'); // feste Sprache: die Prüfungen erwarten die deutschen Meldungen

const root = process.argv[2] || process.env.KNP_OLD_KORPUS || '/k';
const T = join(root, 'tgf/tgfcnc');
const read = async (p) => new Uint8Array(await readFile(join(T, p)));
let fails = 0;
const check = (name, fn) => Promise.resolve().then(fn).then(
  () => console.log(`ok   ${name}`),
  (e) => { fails++; console.log(`FAIL ${name}: ${e.message}`); },
);

const list = (files) => files.map((f) => `${f.dest ?? f.section ?? ''}:${f.path ?? f.name}:${f.extract ? f.extract().length : f.size}`);

await check('Setup Factory: wipeem/Install.exe', async () => {
  const u8 = await read('wipeem/Install.exe');
  assert.ok(isSetupFactory(u8));
  assert.equal(identifyInstaller(u8, 'Install.exe').type, 'Indigo Rose Setup Factory');
  const sf = readSetupFactory(u8);
  assert.deepEqual(sf.setupFiles.map((f) => f.name), ['irsetup.exe', 'irsetup.uni', 'irsetup.dat', 'irsetup.lng', 'irsetup.avi', 'IRIMG1.BMP']);
  assert.deepEqual(list(sf.files), ['%SysDir%:cncs.dll:133088', '%SysDir%:cncs232.dll:280064', '%SysDir%:cncs32.dll:171520',
    '%AppDir%:wipe.cca:1923213', '%AppDir%:wipe.exe:489778', '%AppDir%:wipe.hlp:75467', '%AppDir%:wipe.ico:766', '%WinDir%:wipeem.ini:1815']);
});

await check('Setup Factory: ne-taxi/SETUP.EXE', async () => {
  const sf = readSetupFactory(await read('ne-taxi/SETUP.EXE'));
  assert.deepEqual(list(sf.files), ['%AppDir%:NE-TAXI.TXT:4474', '%AppDir%:TAXI.CCA:1264734', '%AppDir%:taxi.exe:141488',
    '%AppDir%:NELLEHT.HTM:893', '%AppDir%:NE.ICO:1078', '%SysDir%:CNCS.dll:133088', '%SysDir%:CNCS32.dll:171520']);
  // the unpacked text equals the copy shipped beside the installer
  assert.deepEqual(sf.files[0].extract(), await read('ne-taxi/NE-TAXI.TXT'));
});

await check('GkSetup: nepro/SETUP.DA_', async () => {
  const files = readGkData(unSzdd(await read('nepro/setup.da_')));
  assert.equal(unSzdd(await read('nepro/setup.op_')).length, 43108);
  const normal = files.filter((f) => f.section === 'NORMAL').map((f) => `${f.path}:${f.size}`);
  assert.deepEqual(normal, ['NOTEPAD.EXE:34304', 'Utilities/Frame Editor.cca:46750', 'Utilities/Frame Editor.exe:511794',
    'Utilities/HTML Converter.cca:6024', 'Utilities/HTML Converter.exe:414494', 'Net-Edit PRO.hlp:22297',
    'Net-Edit PRO.exe:546876', 'Internet Guide.txt:3353', 'Net-Edit PRO.cca:157316', 'CNCS32.dll:171520']);
  assert.deepEqual([...new Set(files.map((f) => f.section))], ['NORMAL', 'SYSTEM', 'OPT1']);
});

await check("Clickteam-Installer: Marcello's Life Preview.exe", async () => {
  const ci = readClickInstall(await read("MarcelloLife/Marcello's Life Preview.exe"));
  assert.equal(ci.title, 'Marcellos Life Preview');
  assert.equal(ci.run, 'Moco.exe');
  assert.deepEqual(ci.files.map((f) => `${f.name}:${f.extract().length}`), ['uninst32.exe:185856', 'CNCS232.DLL:280064', 'Moco.exe:701586']);
});

// load like the browser (folder) and play a few seconds
for (const [dir, file, frames] of [
  ['wipeem', 'wipe.cca', 10], ['ne-taxi', 'TAXI.CCA', 9], ['nepro', 'Net-Edit PRO.cca', 2],
  ['MarcelloLife', 'Moco.exe', 7], ['lines', 'Lines.scr', 1],
]) {
  await check(`laden + spielen: ${dir}`, async () => {
    const r = await loadGameFile(join(T, dir));
    assert.ok(r.game, `nicht ladbar: ${r.fails.join('; ')}`);
    assert.equal(r.file.split('/').pop(), file);
    assert.equal(r.game.frames.length, frames);
    const res = runHeadless(r.game, { seconds: 3 });
    assert.ok(res.frames.length >= 1);
  });
}

await check('CnC2-Projektdatei: klare Meldung', async () => {
  const r = await loadGameFile(join(T, 'lines/Lines.cca'));
  assert.equal(r.game, null);
  assert.match(r.fails.join(' '), /CnC2.*nicht gelesen/);
});

console.log(fails ? `FEHLER (${fails})` : 'OK');
process.exit(fails ? 1 : 0);
