// Oberflächensprache (src/i18n.js): Wörterbücher vollständig, Platzhalter
// gleich, Spracherkennung, Fehlertexte folgen einem Wechsel, Meldungsfenster-
// Standardknöpfe in der UI-Sprache. Ohne Korpus.
//   node test/i18n.test.mjs

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DICT, t, setLang, getLang, browserLang, tError, errText, onLangChange } from '../src/i18n.js';
import { installerMessage } from '../src/format/installers.js';

let failures = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`ok   ${name}`); } catch (e) { failures++; console.log(`FAIL ${name}: ${e.stack || e.message}`); }
};
const params = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

await test('de/en: gleiche Schlüssel, gleiche Platzhalter, nichts leer', () => {
  const de = Object.keys(DICT.de).sort(), en = Object.keys(DICT.en).sort();
  assert.deepEqual(de.filter((k) => !DICT.en[k]), [], 'fehlt in EN');
  assert.deepEqual(en.filter((k) => !DICT.de[k]), [], 'fehlt in DE');
  for (const k of de) assert.equal(params(DICT.de[k]), params(DICT.en[k]), `Platzhalter ${k}`);
});

await test('englische Texte ohne deutsche Reste', () => {
  const bad = Object.entries(DICT.en).filter(([, v]) => /[äöüßÄÖÜ„]|\b(und|nicht|bitte|Spiel|Datei|Ordner|keine?)\b/.test(v));
  assert.deepEqual(bad, []);
});

await test('alle t()-Schlüssel im Code existieren', async () => {
  const files = [];
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (e.isDirectory()) await walk(join(d, e.name)); else if (e.name.endsWith('.js')) files.push(join(d, e.name));
    }
  };
  await walk(new URL('../src', import.meta.url).pathname);
  const used = new Set();
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    for (const m of src.matchAll(/\b(?:t|tr)\(\s*'([\w.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/tError\(\s*'[^']*',\s*'([\w.]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/'((?:btn|inst|rt|ui)\.[\w.]+)'/g)) used.add(m[1]);
  }
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  for (const m of html.matchAll(/data-i18n(?:-title|-html)?="([\w.]+)"/g)) used.add(m[1]);
  assert.deepEqual([...used].filter((k) => !(k in DICT.de)), []);
});

await test('Spracherkennung: eine Browsersprache mit "de" -> Deutsch, sonst Englisch', () => {
  assert.equal(browserLang({ languages: ['en-US', 'de-DE'] }), 'de');
  assert.equal(browserLang({ languages: ['de'] }), 'de');
  assert.equal(browserLang({ languages: [], language: 'de-AT' }), 'de');
  assert.equal(browserLang({ languages: ['en-GB', 'fr'] }), 'en');
  assert.equal(browserLang({ language: 'dev' }), 'en');
  assert.equal(browserLang(undefined), 'en');
});

await test('t(): Platzhalter, Wechsel, Fehlertext folgt der Sprache', () => {
  setLang('de');
  assert.equal(t('msg.pickGame', { n: 3 }), '3 Spiele gefunden – bitte links eines auswählen.');
  const e = tError('tgf: ', 'fmt.tgfRuntimeOnly');
  let seen = null;
  const off = onLangChange((l) => { seen = l; });
  setLang('en');
  off();
  assert.equal(seen, 'en');
  assert.equal(getLang(), 'en');
  assert.match(errText(e), /^tgf: This is only the TGF/);
  assert.equal(t('btn.cancel'), 'Cancel');
  assert.match(installerMessage({ type: 'Inno Setup' }, 'setup.exe'), /^“setup\.exe” is an installer \(Inno Setup\)\. This installer type is not supported/);
  setLang('de');
  assert.match(errText(e), /^tgf: Das ist nur die TGF/);
  assert.match(installerMessage({ type: 'Inno Setup' }, 'setup.exe'), /wird nicht unterstützt – bitte das Spiel vorher unter Windows\/Wine installieren/);
  setLang('xx');
  assert.equal(getLang(), 'de', 'unbekannte Sprache ignoriert');
});

console.log(failures ? `${failures} Fehler` : 'alles OK');
process.exit(failures ? 1 : 0);
