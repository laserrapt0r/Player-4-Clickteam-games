// Indigo Rose Setup Factory 4/5 self-extractor (setup.exe / install.exe).
//
// PE overlay: "e0 e1 e2 e3 e4 e5 e6", u8 count, then `count` setup files
// (char name[16], u32 packed size, u32 CRC-32, PKWARE-DCL implode stream):
// irsetup.exe, irsetup.uni, irsetup.dat (the install script), irsetup.lng,
// irsetup.avi, IRIMGn.BMP. The installed files follow as bare implode streams
// in the order of the script's CFileInfo list (MFC CArchive: u16 count,
// class header ffff/schema/name, later objects tagged 0x80nn). Each record
// starts with u32 packed size, u32 CRC-32, pstr source path, an 8-byte and
// four 4-byte dates, u32 unpacked size, u8 attributes, pstr destination
// folder (%AppDir%, %SysDir%, %WinDir% …); the rest differs between
// versions, so the next record is found by its tag and a plausible header.
// Later Setup Factory versions (6: e7 signature + u32 count, 7/8: XOR-ed
// irsetup.exe, 260-byte names) are not in the corpus.

import { explode } from './blast.js';
import { peOverlayStart } from './installers.js';
import { tError } from '../i18n.js';

const SIG = [0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6];

let crcTable = null;
function crc32(u8) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[i] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function isSetupFactory(u8) {
  const o = peOverlayStart(u8);
  if (o <= 0 || o + 8 > u8.length) return false;
  for (let i = 0; i < SIG.length; i++) if (u8[o + i] !== SIG[i]) return false;
  return u8[o + 7] > 0 && u8[o + 7] < 64; // version 5/6 'e7' + u32 count is not handled
}

const latin1 = (u8, p, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(u8[p + i]); return s; };

function unpack(data, size, crc, name) {
  let out;
  if (data.length >= 2 && data[0] <= 1 && data[1] >= 4 && data[1] <= 6) {
    out = explode(data, { expectedSize: size });
  } else if (size === data.length) {
    out = data;
  } else {
    throw tError('Setup Factory: ', 'fmt.sfPacking', { name });
  }
  if (size >= 0 && out.length !== size) throw tError('Setup Factory: ', 'fmt.sizeMismatch', { name, n: out.length, size });
  if (crc && crc32(out) !== crc) throw tError('Setup Factory: ', 'fmt.sfChecksum', { name });
  return out;
}

// record header at p: { comp, crc, src, size, attr, dest, end } or null
function readRecord(u8, dv, p) {
  if (p + 9 > u8.length) return null;
  const comp = dv.getUint32(p, true);
  const crc = dv.getUint32(p + 4, true);
  const sl = u8[p + 8];
  if (sl < 3 || p + 9 + sl + 28 > u8.length) return null;
  const src = latin1(u8, p + 9, sl);
  if (!/^[\x20-\x7e\xa0-\xff]+$/.test(src) || !/[\\:]/.test(src)) return null;
  let q = p + 9 + sl;
  const year = dv.getUint16(q, true);
  if (year < 1980 || year > 2100) return null;
  q += 8 + 16;
  const size = dv.getUint32(q, true);
  const attr = u8[q + 4];
  const dl = u8[q + 5];
  if (q + 6 + dl > u8.length) return null;
  const dest = latin1(u8, q + 6, dl);
  return { comp, crc, src, size, attr, dest, end: q + 6 + dl };
}

// The script's file list: [{ name, dir, comp, crc, size }]
function scriptFiles(script) {
  const dv = new DataView(script.buffer, script.byteOffset, script.byteLength);
  const cls = 'CFileInfo';
  let at = -1;
  outer: for (let i = 6; i + cls.length <= script.length; i++) {
    for (let k = 0; k < cls.length; k++) if (script[i + k] !== cls.charCodeAt(k)) continue outer;
    if (dv.getUint16(i - 2, true) === cls.length && dv.getUint16(i - 6, true) === 0xffff) { at = i; break; }
  }
  if (at < 0) throw tError('Setup Factory: ', 'fmt.sfNoList');
  const count = dv.getUint16(at - 8, true);
  const files = [];
  let p = at + cls.length;
  for (let n = 0; n < count; n++) {
    const r = readRecord(script, dv, p);
    if (!r) throw tError('Setup Factory: ', 'fmt.sfEntryUnreadable', { n: n + 1 });
    const base = r.src.split(/[\\/]/).pop();
    const app = /^%AppDir%(\\|$)/i.test(r.dest);
    const dir = app ? r.dest.replace(/^%AppDir%\\?/i, '').replace(/\\/g, '/') : null;
    files.push({ name: base, dir, dest: r.dest, comp: r.comp, crc: r.crc, size: r.size });
    if (n + 1 === count) break;
    // next object: a 0x80nn class tag followed by a plausible record
    let next = -1;
    for (let q = r.end; q + 2 < script.length; q++) {
      if (script[q + 1] === 0x80 && readRecord(script, dv, q + 2)) { next = q + 2; break; }
    }
    if (next < 0) throw tError('Setup Factory: ', 'fmt.sfEntry', { n: n + 2 });
    p = next;
  }
  return files;
}

// -> { setupFiles: [{ name, size }], files: [{ name, dir, dest, size, extract() }] }
// files: the installed files; dir is the folder below %AppDir% (null for
// system/Windows folders).
export function readSetupFactory(u8) {
  if (!isSetupFactory(u8)) throw tError('', 'fmt.notSf');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let p = peOverlayStart(u8) + 7;
  const n = u8[p++];
  const setupFiles = [];
  let script = null;
  for (let i = 0; i < n; i++) {
    if (p + 24 > u8.length) throw tError('Setup Factory: ', 'fmt.headerTruncated');
    let name = '';
    for (let k = 0; k < 16 && u8[p + k]; k++) name += String.fromCharCode(u8[p + k]);
    const comp = dv.getUint32(p + 16, true);
    const crc = dv.getUint32(p + 20, true);
    p += 24;
    if (p + comp > u8.length) throw tError('Setup Factory: ', 'fmt.truncated', { name });
    setupFiles.push({ name, size: comp });
    if (name.toLowerCase() === 'irsetup.dat') script = unpack(u8.subarray(p, p + comp), -1, crc, name);
    p += comp;
  }
  if (!script) throw tError('Setup Factory: ', 'fmt.missing', { what: 'irsetup.dat' });
  const list = scriptFiles(script);
  const files = [];
  for (const f of list) {
    if (p + f.comp > u8.length) throw tError('Setup Factory: ', 'fmt.truncated', { name: f.name });
    const data = u8.subarray(p, p + f.comp);
    p += f.comp;
    let cache = null;
    files.push({ name: f.name, dir: f.dir, dest: f.dest, size: f.size, extract: () => (cache ||= unpack(data, f.size, f.crc, f.name)) });
  }
  if (p !== u8.length) throw tError('Setup Factory: ', 'fmt.sfTrailing', { n: u8.length - p });
  return { setupFiles, files };
}
