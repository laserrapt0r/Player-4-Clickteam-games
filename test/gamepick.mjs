// Playable files of a game folder on disk, most reliable first (shared by
// tools/browser-sweep.mjs and test/headless.mjs; the browser groups dropped
// files itself in src/app.js findGames):
//  1. .gam/.cca (TGF/CnC/Klik & Play; MMF 1.x editor files 'CnC2' skipped)
//     with the Klik & Play banks and the MIDI/WAV files beside it
//  2. Klik & Play installer setup.bin + .dat (unpacked by the player)
//  3. game .exe/.ccn/.scr by size (not setup/install/uninstall/...), then an
//     installer .dat without setup.bin
//  4. the same in subfolders (an installer on top, the game in win32/)
//  5. MFA, then installers/helpers as a last resort (the player names their
//     type when it cannot use them)
// `file` is relative to the folder, `with` relative to the file's folder;
// `pick: 'main'`: the files hold several programs, the browser takes the
// top-level one (index.html?pick=main).

import { readdir, stat, open } from 'node:fs/promises';
import { join } from 'node:path';

// files beside a game that extensions open by name (src/runtime/vfs.js)
// everything beside a game except programs, libraries, games and archives
// (a dropped folder brings all of it: save games and data files of any name,
// e.g. "intro.dat" of Eternal Daughter)
const OTHER_FILES = /\.(exe|com|dll|cox|cnx|mfx|ift|sft|ocx|ccn|gam|cca|mfa|scr|zip|rar|7z|cab|lnk|url|pdf|db)$/i;
const DATA_FILES = { test: (name) => !OTHER_FILES.test(name) };
// Unteranwendungen (.ccn neben einem Programm): mitladen, dann das größte
// Spiel oben starten (pick=main)
const SUBAPP_FILES = /\.ccn$/i;

export const SKIP_EXE = /^(setup|install|instal|unins|uninst|uninstall|config|readme|dxsetup|vcredist|directx|autorun|update|patch)/i;

async function head(path, n) {
  const buf = new Uint8Array(n);
  const fh = await open(path, 'r');
  try { await fh.read(buf, 0, n, 0); } finally { await fh.close(); }
  return buf;
}

// data files in subfolders ("data/world1.gif"); the list goes into the page
// address, so it is limited
async function dataBelow(full, entries, prefix = '', out = [], depth = 0) {
  for (const d of entries.filter((e) => e.isDir)) {
    for (const e of await readdir(join(full, d.name), { withFileTypes: true })) {
      if (e.isFile() && DATA_FILES.test(e.name) && out.join('|').length < 6000) out.push(`${prefix}${d.name}/${e.name}`);
      else if (e.isDirectory() && depth < 2) await dataBelow(join(full, d.name), [{ name: e.name, isDir: true }], `${prefix}${d.name}/`, out, depth + 1);
    }
  }
  return out;
}

export async function gameCandidates(full, prefix = '', depth = 0) {
  const out = [];
  // symlinks count as what they point to (sweep folders of links)
  const entries = [];
  for (const e of await readdir(full, { withFileTypes: true })) {
    let isFile = e.isFile();
    let isDir = e.isDirectory();
    if (e.isSymbolicLink()) {
      const st = await stat(join(full, e.name)).catch(() => null);
      isFile = !!st?.isFile();
      isDir = !!st?.isDirectory();
    }
    entries.push({ name: e.name, isFile, isDir });
  }
  const files = entries.filter((e) => e.isFile).map((e) => e.name).sort();
  const sizeOf = async (f) => (await stat(join(full, f))).size;
  const datas = [];
  for (const f of files) {
    if (!/\.(gam|cca)$/i.test(f)) continue;
    const h = await head(join(full, f), 6);
    if (String.fromCharCode(...h.slice(0, 4)) === 'CnC2') continue;
    datas.push({ f, h, size: await sizeOf(f) });
  }
  datas.sort((a, b) => b.size - a.size);
  const below = datas.length || files.some((f) => /\.(exe|ccn|scr)$/i.test(f)) ? await dataBelow(full, entries) : [];
  for (const { f, h } of datas) {
    let withFiles = [];
    if (h[4] === 0x26 && h[5] === 1) {
      const stem = f.replace(/\.[^.]*$/, '').toLowerCase();
      withFiles = files.filter((x) => /\.(img|snd|mus|mtf)$/i.test(x) && x.replace(/\.[^.]*$/, '').toLowerCase() === stem);
    }
    withFiles = [...new Set([...withFiles, ...files.filter((x) => DATA_FILES.test(x)), ...below])];
    const subs = files.filter((x) => SUBAPP_FILES.test(x));
    out.push(subs.length ? { file: prefix + f, with: [...withFiles, ...subs], pick: 'main' } : { file: prefix + f, with: withFiles });
  }
  const bin = files.find((f) => /^setup\.bin$/i.test(f));
  if (bin) out.push({ file: prefix + bin, with: files.filter((f) => /\.dat$/i.test(f) && !/^finder\.dat$/i.test(f)) });
  // GkSetup: SETUP.DA_ (+ SETUP.OP_, setup.exe), unpacked by the player
  const gk = !bin && files.find((f) => /^setup\.da[t_]$/i.test(f));
  if (gk) out.push({ file: prefix + gk, with: files.filter((f) => /^setup\.(op_|opt|exe)$/i.test(f)), pick: 'main' });
  const exes = [];
  for (const f of files) {
    if (/\.(exe|ccn|scr)$/i.test(f) && !SKIP_EXE.test(f) && !/setup/i.test(f)) exes.push({ f, size: await sizeOf(f) });
  }
  exes.sort((a, b) => b.size - a.size);
  // data files beside a program for its extensions (KCMCI, KCINI, kcfile,
  // KCLIST, KCEDIT: the virtual C:\GAME folder)
  const data = [...files.filter((x) => DATA_FILES.test(x)), ...below];
  for (const { f } of exes) {
    const subs = /\.ccn$/i.test(f) ? [] : files.filter((x) => SUBAPP_FILES.test(x));
    if (subs.length) out.push({ file: prefix + f, with: [...data, ...subs], pick: 'main' });
    else out.push(data.length ? { file: prefix + f, with: data } : { file: prefix + f });
  }
  if (!bin) {
    // installer data without setup.bin (doritos: SETUP1.BIN + DORITOS.DAT):
    // the player scans the lone .dat; `with` makes the browser open it as a
    // folder
    const bins = files.filter((f) => /\.bin$/i.test(f));
    for (const f of files.filter((x) => /\.dat$/i.test(x) && !/^finder\.dat$/i.test(x))) {
      if (bins.length && (await sizeOf(f)) > 1024) out.push({ file: prefix + f, with: bins });
    }
  }
  if (depth < 2) {
    for (const e of entries.filter((x) => x.isDir).sort((a, b) => a.name.localeCompare(b.name))) {
      out.push(...await gameCandidates(join(full, e.name), `${prefix}${e.name}/`, depth + 1));
    }
  }
  if (depth === 0) {
    const mfa = files.find((f) => /\.mfa$/i.test(f));
    if (mfa) out.push({ file: prefix + mfa });
    for (const f of files) {
      if (/\.exe$/i.test(f) && (SKIP_EXE.test(f) || /setup/i.test(f)) && !/^unins/i.test(f)) out.push({ file: prefix + f });
    }
  }
  return out;
}
