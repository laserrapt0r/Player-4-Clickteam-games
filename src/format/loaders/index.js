// Wires chunk ids to loader functions. GameData.read() calls these with
// (gd, reader, rawData) after decompression/decryption.

import { parseAppHeader } from './appheader.js';
import { parseImageBank } from './imagebank.js';
import { parseFrame } from './frame.js';
import { parseFrameItems, parsePlusHeaders, parsePlusNames, parsePlusProperties } from './objects.js';
import { parseSoundBank } from './soundbank.js';
import { parseMusicBank } from './musicbank.js';
import { parseFontBank } from './fontbank.js';

const settingsOf = (gd) => ({
  unicode: gd.unicode,
  build: gd.productBuild,
  twoFivePlus: gd.twoFivePlus,
  decryptor: gd.decryptor,
});

// Extension List chunk 8756 (anaconda chunkloaders/extensions.py ExtensionList):
//   i16 count, i16 preload; per entry: i16 size (negative on some builds),
//   i16 handle, i32 magic, i32 versionLS, i32 versionMS, name ("Foo.mfx"),
//   subType string. Extension objects have objectType = 32 + handle.
function parseExtensions(r, unicode) {
  const count = r.i16();
  r.i16(); // preload count
  const list = [];
  for (let i = 0; i < count && r.remaining() > 4; i++) {
    const start = r.tell();
    let size = r.i16();
    if (size < 0) size = -size;
    const handle = r.i16();
    const magic = r.i32();
    r.i32(); r.i32(); // versionLS / versionMS
    const file = r.string(unicode);
    const subType = r.remaining() > 0 ? r.string(unicode) : '';
    list[handle] = { handle, magic, file, name: file.replace(/\.[^.]*$/, ''), subType };
    if (size <= 0) break;
    r.seek(start + size);
  }
  return list;
}

export const LOADERS = {
  8756: (gd, r) => { // Extension List
    try { gd.extensions = parseExtensions(r, gd.unicode); } catch { gd.extensions = []; }
  },
  8739: (gd, r) => { gd.header = parseAppHeader(r); },
  8745: (gd, r) => { gd.frameItems = parseFrameItems(r, settingsOf(gd)); },
  8787: (gd, r) => { // Fusion 2.5+: headers, names, properties apart
    gd.plusItems = parsePlusHeaders(r);
    gd.frameItems = new Map(gd.plusItems.map((item) => [item.handle, item]));
  },
  8788: (gd, r) => { parsePlusNames(r, gd.plusItems || [], gd.unicode); },
  8790: (gd, r) => { parsePlusProperties(r, gd.plusItems || [], settingsOf(gd)); },
  8747: (gd, r) => {
    // Frame handles: one u16 per frame slot
    const handles = [];
    while (r.remaining() >= 2) handles.push(r.u16());
    gd.frameHandles = handles;
  },
  13107: (gd, r) => { gd.frames.push(parseFrame(r, settingsOf(gd))); },
  26214: (gd, r, data) => {
    // 8-bit images resolve through the frame palette; default to frame 0's.
    // Keep the raw bank so the runtime can re-decode if a later frame uses
    // a different palette.
    gd.imageBankData = data;
    const palette = gd.frames.find((f) => f.palette)?.palette || null;
    gd.images = parseImageBank(r, { ...settingsOf(gd), palette });
  },
  26215: (gd, r) => {
    try { gd.fontBank = parseFontBank(r, settingsOf(gd)); } catch { gd.fontBank = new Map(); }
  },
  26216: (gd, r) => { gd.sounds = parseSoundBank(r, settingsOf(gd)); },
  26217: (gd, r) => { gd.music = parseMusicBank(r, settingsOf(gd)); },
};
