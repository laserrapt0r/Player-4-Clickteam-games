// Listet Fenstergröße, Menüleisten-Flag und alle Text-/Zählerobjekte eines
// Frames mit Box, Schrift, Ausrichtung und Text – als TSV, für den
// Textvergleich Original <-> Player (tools/wine/vergleich.py --texte).
//
//   node tools/wine/texte.mjs <exe|gam|cca|ordner> [frame (1-basiert, Standard 1)]
//
// Zeilen:  app  <fensterbreite> <fensterhöhe> <menü 0|1> <framebreite> <framehöhe>
//          text <x> <y> <w> <h> <schrift> <höhe> <gewicht> <ausrichtung> <r,g,b> <text, Umbrüche als |>
//          (Schrift "<System>": Font-Handle ohne Eintrag in der Schriftbank, z. B. 65535 –
//          das Original nimmt dann die fette Systemschrift, nicht Arial)
import { loadGameFile } from '../../test/headless.mjs';
import { logFont } from '../../src/runtime/render.js';

const [path, frameArg] = process.argv.slice(2);
const { game } = await loadGameFile(path);
const fr = game.frames[(+frameArg || 1) - 1];
const h = game.header || {};
const KEIN_FONT = logFont(game, -98765); // Ersatzobjekt für Handles ohne Eintrag
const out = [];
out.push(['app', h.windowWidth ?? h.width ?? '?', h.windowHeight ?? h.height ?? '?',
  h.flags?.menuBar && !h.flags?.dontDisplayMenu ? 1 : 0, fr.width, fr.height].join('\t'));
const item = (hnd) => (game.frameItems instanceof Map ? game.frameItems.get(hnd) : game.frameItems[hnd]);
for (const inst of fr.instances || []) {
  const it = item(inst.objectInfo);
  const p = it?.properties;
  if (!p) continue;
  const clean = (s) => String(s ?? '').replace(/[\r\n\t]+/g, '|').slice(0, 300);
  if (p.text) {
    const para = p.text.paragraphs?.[0];
    const lf = logFont(game, para?.font ?? 0);
    const fl = para?.flags || {};
    const al = (fl.HorizontalCenter ? 'c' : fl.RightAligned ? 'r' : 'l') + (fl.VerticalCenter ? 'm' : fl.BottomAligned ? 'b' : 't');
    const c = para?.color || {};
    out.push(['text', inst.x, inst.y, p.text.width, p.text.height, lf === KEIN_FONT ? '<System>' : lf.faceName, lf.height, lf.weight + (lf.italic ? 'i' : ''), al,
      [c.r ?? 0, c.g ?? 0, c.b ?? 0].join(','), clean(para?.value ?? para?.text)].join('\t'));
  } else if (p.counters && (it.objectType === 5 || it.objectType === 6 || it.objectType === 7)) {
    const c = p.counters;
    const lf = c.font != null ? logFont(game, c.font) : null;
    out.push(['zaehler', inst.x, inst.y, c.width ?? 0, c.height ?? 0, lf?.faceName ?? '-', lf?.height ?? 0, lf?.weight ?? 0,
      `typ${it.objectType}/anzeige${c.displayType ?? c.type ?? '?'}`, '-', clean(it.name)].join('\t'));
  }
}
console.log(out.join('\n'));
