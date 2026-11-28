// Clickteam's own install builder of the Multimedia Fusion 1.x era (MMF
// "Create installation", e.g. Marcello's Life Preview.exe): a small Win32
// stub with the files appended.
//
// PE overlay: u32 N (bytes of packed data), then the files as Clickteam
// DEFLATE streams (inflateClick, the MMF 1.x bank compression), then an MFC
// CArchive list: u32 (0xab), u16 count, class header ffff/schema/
// "CCompFileInfo"; per file u32 × 2 (dates), u8, pstr name, u16, u16,
// u32 flags, u32 start, u32 end (offsets of the packed stream from the
// overlay start; start = end for run32.exe, which is the stub itself).
// After it: pstr default folder ("{ProgramFiles}\Project1\"), a
// CBuildItem list (name, destination %inst%/%sysdir%, subfolder, source
// path), CIndexArray, pstr title, pstr program to start.

import { inflateClick } from './inflate.js';
import { peOverlayStart } from './installers.js';
import { tError } from '../i18n.js';

const CLS = 'CCompFileInfo';

function header(u8) {
  const o = peOverlayStart(u8);
  if (o <= 0 || o + 8 > u8.length) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const t = o + 4 + dv.getUint32(o, true);
  if (t + 12 + CLS.length > u8.length) return null;
  if (dv.getUint16(t + 6, true) !== 0xffff || dv.getUint16(t + 10, true) !== CLS.length) return null;
  for (let k = 0; k < CLS.length; k++) if (u8[t + 12 + k] !== CLS.charCodeAt(k)) return null;
  return { o, t, dv, count: dv.getUint16(t + 4, true) };
}

export function isClickInstall(u8) {
  return !!header(u8);
}

const pstr = (u8, p) => { let s = ''; for (let i = 0; i < u8[p]; i++) s += String.fromCharCode(u8[p + 1 + i]); return s; };

// -> { title, run, files: [{ name, size (packed), extract() }] }
export function readClickInstall(u8) {
  const h = header(u8);
  if (!h) throw tError('', 'fmt.notClickInstaller');
  const { o, t, dv, count } = h;
  let p = t + 12 + CLS.length;
  const files = [];
  for (let i = 0; i < count; i++) {
    if (i > 0) {
      if ((dv.getUint16(p, true) & 0x8000) === 0) throw tError('Clickteam-Installer: ', 'fmt.entryMissing', { n: i + 1 });
      p += 2;
    }
    if (p + 9 > u8.length) throw tError('Clickteam-Installer: ', 'fmt.listTruncated');
    const name = pstr(u8, p + 9);
    p += 10 + name.length;
    if (p + 16 > u8.length) throw tError('Clickteam-Installer: ', 'fmt.listTruncated');
    const start = dv.getUint32(p + 8, true);
    const end = dv.getUint32(p + 12, true);
    p += 16;
    if (start < 4 || end < start || o + end > t) throw tError('Clickteam-Installer: ', 'fmt.outsideData', { name });
    if (end === start) continue;
    const data = u8.subarray(o + start, o + end);
    let cache = null;
    files.push({
      name, size: end - start,
      extract: () => {
        if (!cache) {
          const r = inflateClick(data);
          if (r.consumed !== data.length) throw tError('Clickteam-Installer: ', 'fmt.incomplete', { name });
          cache = r.data;
        }
        return cache;
      },
    });
  }
  // the trailing title and program to start (two pstr at the end, then u8 0)
  let title = null, run = null;
  for (let q = u8.length - 2; q > t && q > u8.length - 600; q--) {
    const e = q + 1 + u8[q];
    if ((e === u8.length || (e === u8.length - 1 && u8[e] === 0)) && /\.exe$/i.test(pstr(u8, q))) {
      run = pstr(u8, q);
      for (let r = q - 1; r > q - 257 && r > t; r--) if (r + 1 + u8[r] === q) { title = pstr(u8, r); break; }
      break;
    }
  }
  return { title, run, files };
}
