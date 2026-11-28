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

// alle wählbaren Einträge (ohne Untermenüs/Trennlinien)
export function menuCommands(menu) {
  const out = [];
  const walk = (list) => { for (const it of list || []) { if (it.children) walk(it.children); else if (!it.separator) out.push(it); } };
  walk(menu?.items);
  return out;
}
