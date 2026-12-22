// Menüleiste der Anwendung: Win32-Menüvorlage (MENUITEMTEMPLATE, immer
// UTF-16) plus Tastenkürzel-Tabelle (ACCEL), wie Clickteam sie speichert.
//
// Fusion 2 (Chunk 8742, anaconda chunkloaders/appmenu.py): u32 headerSize,
// i32 menuOffset, i32 menuSize, i32 accelOffset, i32 accelSize; am
// menuOffset der 4-Byte-MENUITEMTEMPLATEHEADER, dann die Einträge.
// TGF/CnC (Segment 09) und MMF 1.x (Chunk 0x2226), am Korpus gemessen:
// u32 menuSize, Vorlage (Kopf + Einträge), u32 accelSize, ACCEL-Einträge.
//
// Eintrag: u16 flags (0x10 POPUP, 0x80 END = letzter seiner Ebene,
// 0x01 GRAYED, 0x02 DISABLED, 0x08 CHECKED), u16 id (fehlt bei POPUP),
// nullterminierter UTF-16-Text ("&" = Unterstreichung, "\t" trennt das
// Kürzel); id 0 mit leerem Text = Trennlinie. ACCEL: u8 fVirt (0x01 VIRTKEY,
// 0x04 SHIFT, 0x08 CONTROL, 0x10 ALT, 0x80 = letzter), pad, u16 key,
// u16 cmd, pad.

const MF = { GRAYED: 0x01, DISABLED: 0x02, CHECKED: 0x08, POPUP: 0x10, END: 0x80 };

function readItems(dv, pos, end, out, depth) {
  while (pos + 2 <= end) {
    const flags = dv.getUint16(pos, true); pos += 2;
    let id = 0;
    if (!(flags & MF.POPUP)) { id = dv.getUint16(pos, true); pos += 2; }
    let text = '';
    while (pos + 2 <= end) {
      const c = dv.getUint16(pos, true); pos += 2;
      if (!c) break;
      text += String.fromCharCode(c);
    }
    const item = {
      id, text, flags,
      separator: !(flags & MF.POPUP) && id === 0 && text === '',
      disabled: !!(flags & (MF.GRAYED | MF.DISABLED)),
      checked: !!(flags & MF.CHECKED),
      children: null,
    };
    if (flags & MF.POPUP) {
      item.children = [];
      if (depth < 8) pos = readItems(dv, pos, end, item.children, depth + 1);
    }
    out.push(item);
    if (flags & MF.END) break;
  }
  return pos;
}

function readAccels(dv, pos, end) {
  const list = [];
  for (; pos + 8 <= end; pos += 8) {
    const f = dv.getUint8(pos);
    list.push({ virt: !!(f & 1), shift: !!(f & 4), ctrl: !!(f & 8), alt: !!(f & 0x10), key: dv.getUint16(pos + 2, true), id: dv.getUint16(pos + 4, true) });
    if (f & 0x80) break;
  }
  return list;
}

// -> { items, accels } oder null (kein/leeres Menü)
export function parseMenu(u8) {
  if (!u8 || u8.length < 12) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const a = dv.getUint32(0, true);
  let items = [], accels = [];
  if (a === 20 && u8.length >= 20) { // Fusion-Kopf
    const menuOffset = dv.getInt32(4, true), menuSize = dv.getInt32(8, true);
    const accelOffset = dv.getInt32(12, true), accelSize = dv.getInt32(16, true);
    if (menuSize <= 0 || menuOffset + 4 > u8.length) return null;
    readItems(dv, menuOffset + 4, Math.min(u8.length, menuOffset + menuSize), items, 0);
    if (accelSize > 0) accels = readAccels(dv, accelOffset, Math.min(u8.length, accelOffset + accelSize));
  } else {
    const menuEnd = 4 + a;
    if (a < 6 || menuEnd > u8.length) return null;
    readItems(dv, 8, menuEnd, items, 0);
    if (menuEnd + 4 <= u8.length) {
      const n = dv.getUint32(menuEnd, true);
      accels = readAccels(dv, menuEnd + 4, Math.min(u8.length, menuEnd + 4 + n));
    }
  }
  if (!items.length) return null;
  return { items, accels };
}

// Gegenstück zu parseMenu im Layout von TGF/CnC: u32 menuSize, Vorlage
// (4-Byte-Kopf + Einträge), u32 accelSize, ACCEL-Einträge.
// tops: [[Titel, [[Text, id] | null (Trennlinie), …]], …]; accels:
// [[vk, id, 'ctrl' | 'alt' | ''], …]
export function buildMenuData(tops, accels = []) {
  const bytes = [0, 0, 0, 0];
  const u16 = (v) => bytes.push(v & 0xff, (v >> 8) & 0xff);
  const str = (t) => { for (const c of t) u16(c.charCodeAt(0)); u16(0); };
  tops.forEach(([title, items], ti) => {
    u16(MF.POPUP | (ti === tops.length - 1 ? MF.END : 0));
    str(title);
    items.forEach((it, i) => {
      u16(i === items.length - 1 ? MF.END : 0);
      u16(it ? it[1] : 0);
      str(it ? it[0] : '');
    });
  });
  const out = new Uint8Array(4 + bytes.length + 4 + 8 * accels.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, bytes.length, true);
  out.set(bytes, 4);
  let o = 4 + bytes.length;
  dv.setUint32(o, 8 * accels.length, true);
  o += 4;
  accels.forEach(([vk, id, mod], i) => {
    out[o] = 0x01 | (mod === 'ctrl' ? 0x08 : mod === 'alt' ? 0x10 : 0) | (i === accels.length - 1 ? 0x80 : 0);
    dv.setUint16(o + 2, vk, true);
    dv.setUint16(o + 4, id, true);
    o += 8;
  });
  return out;
}

// Standardmenü der Laufzeit für Spiele ohne gespeicherte Vorlage, deren
// Kopf trotzdem "Menüleiste" setzt (ids = Standardbefehle, menubar.js).
// 'knp': Klik & Play, an der Laufzeit abgelesen (BAR unter Wine: Game /
// Options / Help). 'tgf'/'cnc': The Games Factory zeigt "Game" (Komando
// Kent X2), Click & Create "Application" (South Park Master Mind); die
// Einträge sind die der unverändert gespeicherten Vorlagen im Korpus
// (Sword of Darkness, tlc, lock6). 'mmf1': wie Click & Create, aber
// "Quit" mit Alt+F4 (Lazer Lounge).
export function defaultMenuData(kind) {
  const options = [['Play &samples\tCtrl+S', 1020], ['Play &musics\tCtrl+M', 1021], null, ['&Hide the menu\tF8', 1022]];
  const accels = [[80, 1012, 'ctrl'], [89, 1013, 'ctrl'], [83, 1020, 'ctrl'], [77, 1021, 'ctrl'], [112, 1023, ''], [113, 1010, ''], [119, 1022, '']];
  if (kind === 'knp') {
    return buildMenuData([
      ['&Game', [['&New game\tF2', 1010], ['&Pause\tCtrl+P', 1012], null, ['Pla&yers\tCtrl+Y', 1013], null, ['&Quit\tAlt+F4', 1009]]],
      ['&Options', options],
      ['&Help', [['&How to play\tF1', 1023], null, ['&About...', 1024]]],
    ], [...accels, [115, 1009, 'alt']]);
  }
  return buildMenuData([
    [kind === 'tgf' ? '&Game' : '&Application', [['&New\tF2', 1010], null, ['Pass&word', 1011], ['&Pause\tCtrl+P', 1012], ['Pla&yers\tCtrl+Y', 1013], null, [kind === 'mmf1' ? '&Quit\tAlt+F4' : '&Quit', 1009]]],
    ['&Options', [...options, null, ['&Full Screen\tAlt+Enter', 1025]]],
    ['&Help', [['&How to use...\tF1', 1023], null, ['&About...', 1024]]],
  ], [[13, 1025, 'alt'], ...accels, ...(kind === 'mmf1' ? [[115, 1009, 'alt']] : [])]);
}

// alle wählbaren Einträge (ohne Untermenüs/Trennlinien)
export function menuCommands(menu) {
  const out = [];
  const walk = (list) => { for (const it of list || []) { if (it.children) walk(it.children); else if (!it.separator) out.push(it); } };
  walk(menu?.items);
  return out;
}
