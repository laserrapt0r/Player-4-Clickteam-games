// Entry point for the products before Fusion 2: detects the file kind and
// returns the shared GameData-like model (see tgf.js / mmf1.js).
//
//   tgf      The Games Factory .gam / Click & Create, MMF Express .cca
//            (GAME/GAPP/PAME/PAPP, version 0x0207)
//   knp      Klik & Play .gam (version 0x0126, knp.js; the banks .img/.snd/
//            .mus/.mtf beside it come in through opts.banks)
//   runtime  a TGF/CnC stand-alone .exe (only the runtime; the data file
//            beside it is the game); knp-runtime: the Klik & Play one
//   mmf1     Multimedia Fusion 1.x package ('PAME' product 0/1, major 3):
//            bare .ccn or overlay of a stand-alone .exe
//   cnc2     MMF 1.x editor file (.cca, 'CnC2') - not supported

import { tgfFamily, isTgfRuntimeExe, parseTgf } from './tgf.js';
import { findMmf1Package, parseMmf1 } from './mmf1.js';
import { parseKnp } from './knp.js';

export function oldFormatKind(u8) {
  if (!u8 || u8.length < 16) return null;
  const fam = tgfFamily(u8);
  if (fam === 'tgf' || fam === 'cnc') return 'tgf';
  if (fam === 'knp') return 'knp';
  const magic = String.fromCharCode(u8[0], u8[1], u8[2], u8[3]);
  if (magic === 'CnC2') return 'cnc2';
  if (magic === 'PAME' && u8[5] === 3 && u8[4] <= 1) return 'mmf1';
  if (u8[0] === 0x4d && u8[1] === 0x5a) {
    if (findMmf1Package(u8) >= 0) return 'mmf1';
    if (hasFusion2Package(u8)) return null;
    if (isTgfRuntimeExe(u8)) return 'runtime';
    if (containsAscii(u8, 'Klik & Play')) return 'knp-runtime';
  }
  return null;
}

// 'PAME'/'PAMU' followed by product 2, major 3: a Fusion 2.x game
function hasFusion2Package(u8) {
  for (let i = 0; i + 6 <= u8.length; i++) {
    if (u8[i] === 0x50 && u8[i + 1] === 0x41 && u8[i + 2] === 0x4d && (u8[i + 3] === 0x45 || u8[i + 3] === 0x55)
        && u8[i + 4] === 2 && u8[i + 5] === 3) return true;
  }
  return false;
}

function containsAscii(u8, text) {
  const m = [...text].map((c) => c.charCodeAt(0));
  const end = Math.min(u8.length, 0x100000);
  outer: for (let i = 0; i + m.length <= end; i++) {
    if (u8[i] !== m[0]) continue;
    for (let k = 1; k < m.length; k++) if (u8[i + k] !== m[k]) continue outer;
    return true;
  }
  return false;
}

const LABELS = {
  tgf: 'The Games Factory',
  cnc: 'Click & Create / MMF Express',
};

export function loadOldGame(u8, kind = oldFormatKind(u8), opts = {}) {
  switch (kind) {
    case 'tgf': {
      const gd = parseTgf(u8);
      gd.oldFormat.label = `${LABELS[gd.oldFormat.family]}${gd.oldFormat.protected ? ', geschützt' : ''}`;
      return gd;
    }
    case 'mmf1': {
      const gd = parseMmf1(u8);
      return gd;
    }
    case 'knp':
      return parseKnp(u8, opts);
    case 'knp-runtime':
      throw new Error('tgf: Das ist nur die Klik-&-Play-Laufzeit (oder ihr Installer); das Spiel steckt in der .gam daneben – bitte den ganzen Ordner laden.');
    case 'runtime':
      throw new Error('tgf: Das ist nur die TGF/Click & Create-Laufzeit; das Spiel steckt in der .gam/.cca-Datei daneben – bitte den ganzen Ordner laden.');
    case 'cnc2':
      throw new Error('mmf1: Multimedia-Fusion-1-Projektdateien (.cca mit Kennung „CnC2“, Editorformat) werden nicht gelesen – bitte das gebaute Spiel (.exe, .scr oder .ccn) laden, im Ordner-/Zip-Modus geschieht das automatisch.');
    default:
      throw new Error('tgf: unbekanntes Format');
  }
}
