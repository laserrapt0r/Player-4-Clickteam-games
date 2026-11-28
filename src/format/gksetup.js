// GkSetup installers ("GKSETUP" in setup.exe): setup.exe + SETUP.OP_ (options)
// + SETUP.DA_ (data), both SZDD-compressed (Microsoft COMPRESS.EXE: "SZDD"
// 88 f0 27 33, 'A', u8 missing char, u32 size, then LZSS with a 4-KiB window
// of spaces, write position 4096-16, flag byte LSB first: 1 = literal,
// 0 = u16 [pos lo8 | pos hi4 << 8 | len-3 low4]).
//
// The unpacked SETUP.DAT: "This is a binary data file. Keep out !" ^Z,
// "GK" at 0x50, section headers at 0x100, 0x200 … (char name[0x28], u32
// start offset: NORMAL, SYSTEM, OPT1 …) up to the first section's start.
// Each section is a list of entries: char name[0x100], u32 0, u32
// attributes (0x10 = folder), 3 × FILETIME, u32 size, then the raw bytes.
// A folder entry descends into it, ".." goes back up.

import { tError } from '../i18n.js';

const latin1z = (u8, p, n) => { let s = ''; for (let i = 0; i < n && u8[p + i]; i++) s += String.fromCharCode(u8[p + i]); return s; };

export function isSzdd(u8) {
  return u8 && u8.length >= 14 && u8[0] === 0x53 && u8[1] === 0x5a && u8[2] === 0x44 && u8[3] === 0x44
    && u8[4] === 0x88 && u8[5] === 0xf0 && u8[6] === 0x27 && u8[7] === 0x33;
}

export function unSzdd(u8) {
  if (!isSzdd(u8)) throw tError('', 'fmt.notSzdd');
  const size = new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(10, true);
  const out = new Uint8Array(size);
  const win = new Uint8Array(4096).fill(0x20);
  let wp = 4096 - 16;
  let n = 0;
  let i = 14;
  while (n < size && i < u8.length) {
    const ctl = u8[i++];
    for (let b = 0; b < 8 && n < size && i < u8.length; b++) {
      if (ctl & (1 << b)) {
        const c = u8[i++];
        out[n++] = c; win[wp] = c; wp = (wp + 1) & 4095;
      } else {
        if (i + 1 >= u8.length) break;
        let m = u8[i] | ((u8[i + 1] & 0xf0) << 4);
        const len = (u8[i + 1] & 15) + 3;
        i += 2;
        for (let k = 0; k < len && n < size; k++) {
          const c = win[m]; m = (m + 1) & 4095;
          out[n++] = c; win[wp] = c; wp = (wp + 1) & 4095;
        }
      }
    }
  }
  if (n !== size) throw tError('SZDD: ', 'fmt.sizeMismatch', { name: 'SZDD', n, size });
  return out;
}

const MAGIC = 'This is a binary data file.';

export function isGkData(u8) {
  return u8 && u8.length > 0x130 && latin1z(u8, 0, MAGIC.length) === MAGIC && u8[0x50] === 0x47 && u8[0x51] === 0x4b;
}

// -> [{ section, path, size, data }] (path with '/', relative to the
// install folder)
export function readGkData(u8) {
  if (!isGkData(u8)) throw tError('GkSetup: ', 'fmt.gkNoData');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const sections = [];
  let first = u8.length;
  for (let h = 0x100; h + 0x2c <= first; h += 0x100) {
    const name = latin1z(u8, h, 0x28);
    const start = dv.getUint32(h + 0x28, true);
    if (!name || start < h + 0x100 || start > u8.length) break;
    sections.push({ name, start });
    first = Math.min(first, start);
  }
  if (!sections.length) throw tError('GkSetup: ', 'fmt.gkNoSections');
  const files = [];
  sections.forEach((sec, si) => {
    const end = sections.slice(si + 1).reduce((m, s) => (s.start > sec.start ? Math.min(m, s.start) : m), u8.length);
    const dirs = [];
    let p = sec.start;
    while (p + 0x124 <= end) {
      const name = latin1z(u8, p, 0x100);
      const attr = dv.getUint32(p + 0x104, true);
      const size = dv.getUint32(p + 0x120, true);
      p += 0x124;
      if (p + size > end) throw tError('GkSetup: ', 'fmt.truncated', { name });
      if (name === '..') dirs.pop();
      else if (attr & 0x10) dirs.push(name);
      else if (name) files.push({ section: sec.name, path: [...dirs, name].join('/'), size, data: u8.subarray(p, p + size) });
      p += size;
    }
    if (p !== end) throw tError('GkSetup: ', 'fmt.gkSection', { name: sec.name });
  });
  return files;
}
