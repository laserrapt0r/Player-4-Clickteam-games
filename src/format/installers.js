// Recognize installers and self-extractors the player cannot unpack, so the
// user gets a clear message instead of a parse error. Only consulted after
// a file turned out not to be a game (and not a supported self-extractor:
// PKZIP/LHA stub, Setup Factory 4/5, Clickteam's MMF 1.x installer; nor a
// Klik & Play/INSA setup.bin or GkSetup SETUP.DA_ folder, see knpload.js).

const ascii = (s) => Array.from(s, (c) => c.charCodeAt(0));

function find(u8, text, from = 0, to = u8.length) {
  const pat = ascii(text);
  const end = Math.min(to, u8.length) - pat.length;
  outer: for (let i = from; i <= end; i++) {
    for (let j = 0; j < pat.length; j++) if (u8[i + j] !== pat[j]) continue outer;
    return i;
  }
  return -1;
}

// end of the last PE section = start of the appended data (overlay)
export function peOverlayStart(u8) {
  if (u8.length < 0x40 || u8[0] !== 0x4d || u8[1] !== 0x5a) return -1;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const pe = dv.getUint32(0x3c, true);
  if (pe + 24 > u8.length || dv.getUint32(pe, true) !== 0x00004550) return -1;
  const nsec = dv.getUint16(pe + 6, true);
  const opt = dv.getUint16(pe + 20, true);
  let end = 0;
  for (let i = 0; i < nsec; i++) {
    const o = pe + 24 + opt + i * 40;
    if (o + 40 > u8.length) return -1;
    end = Math.max(end, dv.getUint32(o + 16, true) + dv.getUint32(o + 20, true));
  }
  return end;
}

// last "xyz.exe" named in the trailing bytes (unknown self-extractors list
// the program they start)
function trailingExeName(u8) {
  const from = Math.max(0, u8.length - 512);
  let text = '';
  for (let i = from; i < u8.length; i++) text += u8[i] >= 0x20 && u8[i] < 0x7f ? String.fromCharCode(u8[i]) : '\n';
  const m = text.match(/[\w .~!-]{1,64}\.exe/gi);
  return m ? m[m.length - 1].trim() : null;
}

// -> { type, detail? } or null when it does not look like an installer
export function identifyInstaller(u8, name = '') {
  if (!u8 || u8.length < 0x40 || u8[0] !== 0x4d || u8[1] !== 0x5a) return null;
  const overlay = peOverlayStart(u8);
  const head = Math.min(u8.length, 0x80000);
  // Indigo Rose Setup Factory: overlay starts e0 e1 e2 e3 e4 e5 e6, then the
  // file table (irsetup.exe first)
  if (overlay > 0 && u8[overlay] === 0xe0 && u8[overlay + 1] === 0xe1 && u8[overlay + 2] === 0xe2
      && u8[overlay + 3] === 0xe3) return { type: 'Indigo Rose Setup Factory' };
  if (find(u8, 'irsetup', 0, head) >= 0 && find(u8, 'Setup Factory', 0, head) >= 0) return { type: 'Indigo Rose Setup Factory' };
  if (find(u8, 'Inno Setup', 0, head) >= 0) return { type: 'Inno Setup' };
  if (find(u8, 'NullsoftInst') >= 0 || find(u8, 'Nullsoft Install System', 0, head) >= 0) return { type: 'NSIS (Nullsoft)' };
  if (find(u8, 'InstallShield', 0, head) >= 0) return { type: 'InstallShield' };
  if (find(u8, 'WiseMain', 0, head) >= 0 || find(u8, 'Wise Installation', 0, head) >= 0) return { type: 'Wise' };
  if (find(u8, 'GKSETUP', 0, head) >= 0) return { type: 'GkSetup', folder: 'SETUP.DA_' };
  if (find(u8, 'InstallWizard', 0, head) >= 0 && /^instal/i.test(name.split('/').pop())) {
    return { type: 'Installations-Assistent (instal32.exe + Data.bin)' };
  }
  // a small program with a large blob appended: some self-extractor
  // (not Clickteam game data, which starts with PAME/PAMU or the 0x7777
  // pack header near the overlay start)
  const gameData = overlay > 0 && (find(u8, 'PAME', overlay, overlay + 0x10000) >= 0
    || find(u8, 'PAMU', overlay, overlay + 0x10000) >= 0
    || (u8[overlay] === 0x77 && u8[overlay + 1] === 0x77));
  if (!gameData && overlay > 0 && u8.length - overlay > 0x10000 && u8.length - overlay > u8.length / 3) {
    return { type: 'unbekannter Selbstentpacker', detail: trailingExeName(u8) };
  }
  // named like an installer, no game data
  if (/^(setup|install|instal)/i.test(name.split('/').pop())) return { type: 'unbekannter Typ' };
  return null;
}

export function installerMessage(info, name) {
  // unpackable, but the data file beside it is missing
  if (info.folder) {
    return `„${name}“ ist ein Installer (${info.type}); die Spieldateien stecken in ${info.folder} daneben – `
      + 'bitte den ganzen Installer-Ordner (oder ein Zip davon) laden.';
  }
  const what = info.detail ? `${info.type}, startet „${info.detail}“` : info.type;
  return `„${name}“ ist ein Installer (${what}). Dieser Installer-Typ wird nicht unterstützt – `
    + 'bitte das Spiel vorher unter Windows/Wine installieren und dann den Installationsordner laden.';
}
