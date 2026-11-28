// Europress/Clickteam installers of Klik & Play ("INF\0") and The Games
// Factory / Click & Create ("INSA"): setup.exe + setup.bin + <game>.dat.
//
// setup.bin: char magic[4], char mainExe[...] @4, title @0x18 (INF) or
// @0x108 (INSA); u16 record count @0x68 (INF) / @0x158 (INSA), then
// records: u16 size, u16 type (0 = game file, 6/22 = system file for
// windows\system), u16 size in KiB, char name[] (0-terminated), ...,
// u16 disk @size-12, u32 offset @size-10, u32 packed size @size-6,
// u16 @size-2. The .dat starts with u16 1; every member is u32 unpacked
// size + an LZHUF stream (lzhuf.js).
//
// Self-extracting archives wrapping such an installer (PKZIP and LHA SFX
// stubs) are handled by the callers through zip.js / lha.js.

import { unLzhuf } from './lzhuf.js';
import { tError } from '../i18n.js';

export function installerKind(bin) {
  if (!bin || bin.length < 0x70) return null;
  const m = String.fromCharCode(bin[0], bin[1], bin[2], bin[3]);
  if (m === 'INF\0') return 'INF';
  if (m === 'INSA') return 'INSA';
  return null;
}

function cstr(u8, start, max = 260) {
  let s = '';
  for (let i = start; i < start + max && i < u8.length && u8[i]; i++) s += String.fromCharCode(u8[i]);
  return s;
}

const stem = (n) => n.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').toLowerCase();

// bin: setup.bin bytes; getFile(name) -> Uint8Array | null (case-insensitive
// lookup in the installer's folder); datNames: file names in that folder
// (to find the .dat when its name differs from the main exe).
// Returns { kind, title, mainExe, dat, files: [{ name, type, size, extract() }] }.
export function readInstaller(bin, getFile, datNames = []) {
  const kind = installerKind(bin);
  if (!kind) throw tError('setup.bin: ', 'fmt.notKnpInstaller');
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const mainExe = cstr(bin, 4, 20);
  const title = cstr(bin, kind === 'INF' ? 0x18 : 0x108, 80);
  let o = kind === 'INF' ? 0x68 : 0x158;
  const count = dv.getUint16(o, true);
  o += 2;
  const recs = [];
  for (let i = 0; i < count && o + 6 <= bin.length; i++) {
    const size = dv.getUint16(o, true);
    if (size < 20 || o + size > bin.length) break;
    recs.push({
      type: dv.getUint16(o + 2, true),
      kib: dv.getUint16(o + 4, true),
      name: cstr(bin, o + 6, size - 6),
      disk: dv.getUint16(o + size - 12, true),
      offset: dv.getUint32(o + size - 10, true),
      packed: dv.getUint32(o + size - 6, true),
    });
    o += size;
  }
  const dats = datNames.filter((n) => /\.dat$/i.test(n) && !/^finder\.dat$/i.test(n.replace(/^.*\//, '')));
  const datName = dats.find((n) => stem(n) === stem(mainExe)) || (dats.length === 1 ? dats[0] : dats.find((n) => /\.dat$/i.test(n)));
  const dat = datName ? getFile(datName) : null;
  const files = [];
  for (const r of recs) {
    if (r.type !== 0) continue;
    files.push({
      name: r.name, type: r.type, size: r.kib * 1024, disk: r.disk,
      extract: () => {
        if (!dat) throw tError('Installer: ', 'fmt.missing', { what: datName || stem(mainExe) + '.dat' });
        if (r.offset + 4 > dat.length || r.offset + r.packed > dat.length) throw tError('Installer: ', 'fmt.outsideDat', { name: r.name });
        const ddv = new DataView(dat.buffer, dat.byteOffset, dat.byteLength);
        const size = ddv.getUint32(r.offset, true);
        if (size > 64 * 1024 * 1024) throw tError('Installer: ', 'fmt.badSize', { name: r.name, size });
        return unLzhuf(dat.subarray(r.offset + 4, r.offset + r.packed), size);
      },
    });
  }
  return { kind, title, mainExe, dat: datName || null, files };
}

// A lone .dat (setup.bin lost): walk the LZHUF members (they follow each
// other from offset 2) and name the Klik & Play / TGF files by content.
// Returns [{ name, size, extract() }] for .gam/.cca and the banks.
export function scanDat(dat, stem = 'game') {
  if (!dat || dat.length < 16 || dat[0] !== 1 || dat[1] !== 0) return [];
  const dv = new DataView(dat.buffer, dat.byteOffset, dat.byteLength);
  const out = [];
  const used = new Set();
  let off = 2;
  for (let guard = 0; guard < 64 && off + 8 <= dat.length; guard++) {
    const size = dv.getUint32(off, true);
    if (!size || size > 64 * 1024 * 1024) break;
    let data;
    try { data = unLzhuf(dat.subarray(off + 4), size); } catch { break; }
    off += 4 + data.consumed;
    const ext = guessKind(data);
    if (!ext || used.has(ext)) continue;
    used.add(ext);
    out.push({ name: `${stem}.${ext}`, size, extract: () => data });
  }
  return out;
}

function guessKind(u8) {
  const m = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (m === 'GAME' || m === 'PAME' || m === 'GAPP' || m === 'PAPP') return m === 'GAME' && u8[4] === 0x26 ? 'gam' : (m === 'GAME' ? 'gam' : 'cca');
  if (u8.length < 16) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const count = dv.getUint32(0, true);
  if (!count || count > 0x10000 || 4 + 8 * count > u8.length) return null;
  for (let i = 0; i < count; i++) {
    const o = dv.getUint32(4 + 8 * i, true);
    const sz = dv.getUint32(8 + 8 * i, true);
    if (!o || o + sz > u8.length || sz < 24) continue;
    const rec = u8.subarray(o, o + sz);
    if (rec.length > 36 && rec[32] === 0x4d && rec[33] === 0x54 && rec[34] === 0x68 && rec[35] === 0x64) return 'mus';
    const rdv = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
    if (rec.length >= 48 && rdv.getUint16(32, true) === 1 && rdv.getUint16(34, true) >= 1 && rdv.getUint16(34, true) <= 2
      && rdv.getUint32(36, true) >= 4000 && rdv.getUint32(36, true) <= 48000) return 'snd';
    if (rec.length >= 50 && rec.length <= 80 && rec[32] >= 0x41 && rec[32] <= 0x7a) return 'mtf';
    const w = rdv.getUint16(10, true); const h = rdv.getUint16(12, true);
    if (w && h && w < 4096 && h < 4096 && rec[14] >= 2 && rec[14] <= 7) return 'img';
    return null;
  }
  return null;
}
