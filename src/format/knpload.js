// File-collection helpers for Klik & Play (and the TGF/CnC installers):
// bank files beside a .gam, installers (setup.bin + .dat) and
// self-extracting archives (PKZIP / LHA stubs). Shared by app.js and the
// Node tests. A source is { path, size, read: async () => Uint8Array }.

import { installerKind, readInstaller, scanDat } from './knpinstall.js';
import { readZip } from '../zip.js';
import { findLha, readLha } from './lha.js';
import { isSetupFactory, readSetupFactory } from './setupfactory.js';
import { isClickInstall, readClickInstall } from './clickinstall.js';
import { isSzdd, unSzdd, isGkData, readGkData } from './gksetup.js';
import { t } from '../i18n.js';

export const BANK_EXTS = ['img', 'snd', 'mus', 'mtf'];

const baseName = (p) => p.split('/').filter(Boolean).pop() || p;
const dirName = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const stemOf = (p) => baseName(p).replace(/\.[^.]*$/, '').toLowerCase();

// Banks of a .gam: <stem>.img/.snd/.mus/.mtf in the same folder
// (case-insensitive). Returns { img, snd, mus, mtf } of Uint8Array|null.
export async function knpBanksFor(gamPath, sources) {
  const d = dirName(gamPath);
  const s = stemOf(gamPath);
  const banks = {};
  for (const ext of BANK_EXTS) {
    const src = sources.find((x) => dirName(x.path) === d && baseName(x.path).toLowerCase() === `${s}.${ext}`);
    banks[ext] = src ? await src.read() : null;
  }
  return banks;
}

// The .gam of a Klik & Play runtime EXE (same stem, else the only .gam).
export function knpGamFor(exePath, sources) {
  const d = dirName(exePath);
  const gams = sources.filter((x) => dirName(x.path) === d && /\.gam$/i.test(x.path));
  return gams.find((g) => stemOf(g.path) === stemOf(exePath)) || (gams.length === 1 ? gams[0] : null);
}

// Replace installers by their members: every folder holding setup.bin
// ("INF\0" / "INSA") gets the game files as virtual sources (unless a file
// of that name already exists there). Members decompress on first read.
export async function expandInstallers(sources, log = () => {}) {
  const out = [...sources];
  const bins = sources.filter((s) => /(^|\/)setup\.bin$/i.test(s.path) && s.size < 65536);
  for (const binSrc of bins) {
    let bin;
    try { bin = await binSrc.read(); } catch { continue; }
    if (!installerKind(bin)) continue;
    const d = dirName(binSrc.path);
    const here = sources.filter((s) => dirName(s.path) === d);
    const datNames = here.map((s) => baseName(s.path));
    const cache = new Map();
    // the .dat is read before extraction; readInstaller wants it synchronously
    let info;
    try {
      info = readInstaller(bin, () => null, datNames);
    } catch (e) { log(`Installer ${binSrc.path}: ${e.message}`); continue; }
    const datSrc = info.dat ? here.find((s) => baseName(s.path) === info.dat) : null;
    if (!datSrc) { log(t('fmt.dataFileMissing', { path: binSrc.path })); continue; }
    let full = null;
    const getInfo = async () => {
      if (!full) {
        const dat = await datSrc.read();
        full = readInstaller(bin, (n) => (n === info.dat ? dat : null), datNames);
      }
      return full;
    };
    let added = 0;
    for (const f of info.files) {
      const exists = here.some((s) => baseName(s.path).toLowerCase() === f.name.toLowerCase());
      if (exists) continue;
      out.push({
        path: `${d ? d + '/' : ''}${f.name}`,
        size: f.size,
        fromInstaller: binSrc.path,
        read: async () => {
          if (!cache.has(f.name)) {
            const inf = await getInfo();
            cache.set(f.name, inf.files.find((x) => x.name === f.name).extract());
          }
          return cache.get(f.name);
        },
      });
      added++;
    }
    if (added) log(t('fmt.installerFiles', { name: baseName(binSrc.path), title: info.title || info.mainExe, n: added }));
  }
  // GkSetup: SETUP.DA_ (SZDD) or an unpacked SETUP.DAT with the GK header.
  // Section NORMAL goes to the folder, SYSTEM to SYSTEM/, option sections
  // (OPT1 …) to their own subfolder unless NORMAL has the same file.
  for (const datSrc of sources.filter((s) => /(^|\/)setup\.da[t_]$/i.test(s.path) && s.size > 0x130 && s.size < 64 * 1024 * 1024)) {
    let members;
    try {
      let u8 = await datSrc.read();
      if (isSzdd(u8)) u8 = unSzdd(u8);
      if (!isGkData(u8)) continue;
      members = readGkData(u8);
    } catch (e) { log(`GkSetup ${datSrc.path}: ${e.message}`); continue; }
    const d = dirName(datSrc.path);
    const normal = new Set(members.filter((m) => m.section === 'NORMAL').map((m) => `${baseName(m.path).toLowerCase()}:${m.size}`));
    let added = 0;
    for (const m of members) {
      if (m.section !== 'NORMAL' && normal.has(`${baseName(m.path).toLowerCase()}:${m.size}`)) continue;
      const rel = m.section === 'NORMAL' ? m.path : `${m.section}/${m.path}`;
      const path = `${d ? d + '/' : ''}${rel}`;
      if (out.some((s) => s.path.toLowerCase() === path.toLowerCase())) continue;
      out.push({ path, size: m.size, fromInstaller: datSrc.path, read: async () => m.data });
      added++;
    }
    if (added) log(t('fmt.gkFiles', { name: baseName(datSrc.path), n: added }));
  }
  // a lone .dat (no setup.bin, no game file beside it): scan its members
  const dirs = new Set(sources.map((s) => dirName(s.path)));
  for (const d of dirs) {
    const here = out.filter((s) => dirName(s.path) === d);
    if (here.some((s) => /(^|\/)setup\.bin$/i.test(s.path) || /\.(gam|cca)$/i.test(s.path))) continue;
    for (const datSrc of here.filter((s) => /\.dat$/i.test(s.path) && s.size > 1024 && s.size < 64 * 1024 * 1024)) {
      let members;
      try { members = scanDat(await datSrc.read(), stemOf(datSrc.path)); } catch { continue; }
      if (!members.some((m) => /\.(gam|cca)$/.test(m.name))) continue;
      for (const m of members) {
        if (here.some((s) => baseName(s.path).toLowerCase() === m.name.toLowerCase())) continue;
        out.push({ path: `${d ? d + '/' : ''}${m.name}`, size: m.size, fromInstaller: datSrc.path, read: async () => m.extract() });
      }
      log(t('fmt.dataFiles', { name: baseName(datSrc.path), n: members.length }));
    }
  }
  return out;
}

// A self-extracting EXE (PKZIP or LHA stub, Setup Factory 4/5, Clickteam's
// MMF 1.x installer): its members as sources below `<path>/`, else null.
// Setup Factory files for %AppDir% land in `<path>/`, those for system
// folders in `<path>/SysDir/` etc.
export function sfxEntries(u8, path) {
  if (!u8 || u8.length < 64 || u8[0] !== 0x4d || u8[1] !== 0x5a) return null;
  if (isClickInstall(u8)) {
    return readClickInstall(u8).files.map((f) => ({ path: `${path}/${f.name}`, size: f.size, read: async () => f.extract() }));
  }
  if (isSetupFactory(u8)) {
    const sf = readSetupFactory(u8);
    return sf.files.map((f) => {
      const sub = f.dir ?? (f.dest.match(/^%(\w+)%/)?.[1] || 'Andere');
      return { path: `${path}/${sub ? sub + '/' : ''}${f.name}`, size: f.size, read: async () => f.extract() };
    });
  }
  let tail = false;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 1024); i--) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 5 && u8[i + 3] === 6) { tail = true; break; }
  }
  if (tail) {
    try {
      const zip = readZip(u8);
      return zip.entries.filter((e) => !/\/$/.test(e.name)).map((e) => ({
        path: `${path}/${e.name.replace(/\\/g, '/')}`, size: e.uncompressedSize, read: async () => zip.extract(e),
      }));
    } catch { /* not a zip after all */ }
  }
  const h = findLha(u8);
  if (h >= 0 && h < 0x20000) {
    try {
      const list = readLha(u8);
      if (list.length) {
        return list.map((e) => {
          let data = null;
          return { path: `${path}/${e.name}`, size: e.size, read: async () => (data ||= e.extract()) };
        });
      }
    } catch { /* ignore */ }
  }
  return null;
}
