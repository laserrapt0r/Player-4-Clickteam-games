// Legt Klik-&-Play-Spiele aus Installern/Selbstentpackern als lose Dateien in
// einen Ordner, damit tools/wine/knp16/knp16.sh sie starten kann
// (KNP16_DIR=<ziel>). Läuft im Node-Container (Projekt unter /app):
//
//   node tools/wine/knp16/auspacken.mjs <ziel> <name>=<spielordner|.gam|.exe>[@N] …
//
// Schreibt <ziel>/<name>.gam und die Bänke <name>.img/.snd/.mus/.mtf. Mit @N
// (1-basiert) steht Frame N an erster Stelle (Tausch in der Offsettabelle
// @0x162 – so startet das Original direkt in diesem Frame; Sprünge in andere
// Frames stimmen dann nicht mehr, der Player kennt dafür `"frame": N`).
// KNPG.DLL, knps.dll und eine Laufzeit-EXE (begone.exe) gehören zusätzlich
// in den Zielordner; das Programm kopiert sie nicht.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { folderSources, loadGameFile } from '../../../test/headless.mjs';
import { BANK_EXTS, expandInstallers, sfxEntries } from '../../../src/format/knpload.js';

const [dest, ...specs] = process.argv.slice(2);
if (!dest || !specs.length) {
  console.error('Aufruf: auspacken.mjs <ziel> <name>=<pfad>[@N] …');
  process.exit(2);
}
await mkdir(dest, { recursive: true });

// alle Quellen eines Pfads wie im Player: Ordner (Installer entpackt), dazu
// der Inhalt von Selbstentpackern
async function allSources(path) {
  const isDir = (await stat(path)).isDirectory();
  const out = await expandInstallers(await folderSources(isDir ? path : dirname(path), isDir ? 2 : 0));
  for (const s of [...out]) {
    if (!/\.exe$/i.test(s.path) || s.size > 64 << 20) continue;
    let inner = null;
    try { inner = sfxEntries(s.size ? await s.read() : new Uint8Array(await readFile(s.path)), s.path); } catch { /* kein Archiv */ }
    if (inner) out.push(...await expandInstallers(inner));
  }
  return out;
}

const lower = (p) => p.toLowerCase();
for (const spec of specs) {
  const m = spec.match(/^([^=]+)=(.*?)(?:@(\d+))?$/);
  if (!m) { console.error(`unverständlich: ${spec}`); process.exitCode = 1; continue; }
  const [, name, path, first] = m;
  const r = await loadGameFile(path);
  if (!r.game || r.game.isOld !== 'knp') { console.error(`${name}: kein Klik-&-Play-Spiel (${r.fails.join('; ') || r.game?.isOld || 'Fusion'})`); process.exitCode = 1; continue; }
  const sources = await allSources(path);
  const gam = sources.find((s) => s.path === r.file);
  if (!gam) { console.error(`${name}: ${r.file} nicht in den Quellen`); process.exitCode = 1; continue; }
  const u8 = new Uint8Array(await gam.read());
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const n = +first || 1;
  if (n > 1) {
    if (n > dv.getUint16(0x15c, true)) { console.error(`${name}: Frame ${n} gibt es nicht`); process.exitCode = 1; continue; }
    const a = 0x166, b = 0x166 + 4 * (n - 1);
    const t = dv.getUint32(a, true);
    dv.setUint32(a, dv.getUint32(b, true), true);
    dv.setUint32(b, t, true);
  }
  await writeFile(join(dest, `${name}.gam`), u8);
  const stem = lower(r.file).replace(/\.[^./]*$/, '');
  const written = ['gam'];
  for (const ext of BANK_EXTS) {
    const src = sources.find((s) => lower(s.path) === `${stem}.${ext}`);
    if (!src) continue;
    await writeFile(join(dest, `${name}.${ext}`), await src.read());
    written.push(ext);
  }
  console.log(`${name}: ${r.game.name || '?'} (${r.game.frames.length} Frames${n > 1 ? `, Start in Frame ${n}` : ''}) – ${written.join(' ')}`);
}
