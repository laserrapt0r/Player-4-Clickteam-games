// Bildvergleich zweier Sweep-Ausgaben (z. B. Chrome gegen Firefox, beide mit
// `tools/browser-sweep.sh --seed 1 --freeze 100,250` erzeugt): vergleicht
// gleichnamige PNGs gleichnamiger Spielordner Pixel für Pixel.
//
//   node tools/firefox-vergleich.mjs <A> <B> <aus> [--schwelle 32] [--nachbar 1] [--paare 60] [--muster tick-]
//
// Ausgabe: <aus>/vergleich.tsv (Spiel, Bild, Größe A/B, abweichende Pixel,
// Anteil, größte Kanalabweichung, Kasten der Abweichung), Zusammenfassung auf
// der Konsole, und für die --paare am stärksten abweichenden Bilder
// <aus>/paare/<spiel>--<bild>.png: A | B | Abweichung (rot).
// Ein Pixel weicht ab, wenn sich ein Farbkanal um mehr als --schwelle
// unterscheidet und auch kein Pixel des anderen Bildes im Umkreis von
// --nachbar Pixeln passt (beide Richtungen). So zählen die Kanten anders
// geglätteter Schrift nicht, wohl aber verschobener, anders umbrochener oder
// abgeschnittener Text. `--nachbar 0`: strenger Vergleich.
// Keine Abhängigkeiten (PNG lesen/schreiben mit node:zlib).

import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync, crc32 } from 'node:zlib';

const args = process.argv.slice(2);
const pos = [];
const opt = { schwelle: 32, paare: 60, muster: '', nachbar: 1 };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--schwelle') opt.schwelle = +args[++i];
  else if (args[i] === '--paare') opt.paare = +args[++i];
  else if (args[i] === '--nachbar') opt.nachbar = +args[++i];
  else if (args[i] === '--muster') opt.muster = args[++i];
  else pos.push(args[i]);
}
if (pos.length < 3) { console.error('Aufruf: firefox-vergleich.mjs <A> <B> <aus> [--schwelle N] [--paare N] [--muster text]'); process.exit(2); }
const [dirA, dirB, out] = pos;

// PNG (8 Bit, nicht interlaced; Farbtyp 0/2/3/4/6) -> { w, h, data: RGBA }
function readPng(buf) {
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), tag = buf.toString('latin1', p + 4, p + 8), body = buf.subarray(p + 8, p + 8 + len);
    if (tag === 'IHDR') { w = body.readUInt32BE(0); h = body.readUInt32BE(4); depth = body[8]; type = body[9]; interlace = body[12]; }
    else if (tag === 'PLTE') plte = body;
    else if (tag === 'tRNS') trns = body;
    else if (tag === 'IDAT') idat.push(body);
    else if (tag === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error(`PNG-Art nicht unterstützt (Tiefe ${depth}, interlace ${interlace})`);
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = y * stride, src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[row + x - ch] : 0, b = y ? px[row - stride + x] : 0, c = x >= ch && y ? px[row - stride + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + x] = v;
    }
  }
  const data = Buffer.alloc(w * h * 4);
  for (let i = 0, o = 0; i < w * h; i++, o += 4) {
    if (type === 6) { data[o] = px[i * 4]; data[o + 1] = px[i * 4 + 1]; data[o + 2] = px[i * 4 + 2]; data[o + 3] = px[i * 4 + 3]; }
    else if (type === 2) { data[o] = px[i * 3]; data[o + 1] = px[i * 3 + 1]; data[o + 2] = px[i * 3 + 2]; data[o + 3] = 255; }
    else if (type === 3) { const k = px[i]; data[o] = plte[k * 3]; data[o + 1] = plte[k * 3 + 1]; data[o + 2] = plte[k * 3 + 2]; data[o + 3] = trns && k < trns.length ? trns[k] : 255; }
    else { const g = px[i * ch]; data[o] = data[o + 1] = data[o + 2] = g; data[o + 3] = type === 4 ? px[i * 2 + 1] : 255; }
  }
  return { w, h, data };
}

function writePng({ w, h, data }) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const r = y * (w * 3 + 1);
    for (let x = 0; x < w; x++) { const s = (y * w + x) * 4; raw[r + 1 + x * 3] = data[s]; raw[r + 2 + x * 3] = data[s + 1]; raw[r + 3 + x * 3] = data[s + 2]; }
  }
  const chunk = (tag, body) => {
    const b = Buffer.alloc(12 + body.length);
    b.writeUInt32BE(body.length, 0); b.write(tag, 4, 'latin1'); body.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// auf weißem Grund (durchsichtige Canvas-Pixel vergleichbar machen)
const flat = (img, i, c) => { const a = img.data[i + 3]; return a === 255 ? img.data[i + c] : Math.round((img.data[i + c] * a + 255 * (255 - a)) / 255); };

function compare(a, b) {
  const w = Math.min(a.w, b.w), h = Math.min(a.h, b.h), R = opt.nachbar, T = opt.schwelle;
  // beide Bilder auf weißem Grund, RGB
  const fa = new Uint8Array(w * h * 3), fb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3, ia = (y * a.w + x) * 4, ib = (y * b.w + x) * 4;
      for (let c = 0; c < 3; c++) { fa[o + c] = flat(a, ia, c); fb[o + c] = flat(b, ib, c); }
    }
  }
  const dist = (p, i, q, j) => Math.max(Math.abs(p[i] - q[j]), Math.abs(p[i + 1] - q[j + 1]), Math.abs(p[i + 2] - q[j + 2]));
  // Pixel (x, y) von p hat in q im Umkreis R einen passenden Nachbarn
  const near = (p, q, x, y) => {
    const i = (y * w + x) * 3;
    for (let dy = -R; dy <= R; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -R; dx <= R; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx >= w) continue;
        if (dist(p, i, q, (yy * w + xx) * 3) <= T) return true;
      }
    }
    return false;
  };
  let n = 0, max = 0, x1 = w, y1 = h, x2 = -1, y2 = -1;
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const d = dist(fa, i, fb, i);
      if (d > max) max = d;
      if (d > T && !(R > 0 && near(fa, fb, x, y) && near(fb, fa, x, y))) {
        n++; mask[y * w + x] = 1;
        if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      }
    }
  }
  return { w, h, n, max, box: n ? [x1, y1, x2, y2] : null, mask };
}

function sideBySide(a, b, cmp) {
  const w = cmp.w, h = cmp.h, W = w * 3 + 8;
  const data = Buffer.alloc(W * h * 4, 128);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ia = (y * a.w + x) * 4, ib = (y * b.w + x) * 4;
      for (let c = 0; c < 3; c++) {
        data[(y * W + x) * 4 + c] = flat(a, ia, c);
        data[(y * W + w + 4 + x) * 4 + c] = flat(b, ib, c);
        const g = (flat(a, ia, 0) + flat(a, ia, 1) + flat(a, ia, 2)) / 3;
        data[(y * W + 2 * w + 8 + x) * 4 + c] = cmp.mask[y * w + x] ? (c === 0 ? 255 : 0) : 200 + g * 55 / 255;
      }
    }
  }
  return writePng({ w: W, h, data });
}

const rows = [];
let missing = 0;
for (const game of (await readdir(dirA)).sort()) {
  if (!existsSync(join(dirB, game))) continue;
  let files;
  try { files = (await readdir(join(dirA, game))).filter((f) => f.endsWith('.png') && f.includes(opt.muster)).sort(); } catch { continue; }
  for (const f of files) {
    if (!existsSync(join(dirB, game, f))) { missing++; continue; }
    try {
      const a = readPng(await readFile(join(dirA, game, f))), b = readPng(await readFile(join(dirB, game, f)));
      const cmp = compare(a, b);
      rows.push({ game, f, a, b, cmp, size: a.w === b.w && a.h === b.h, frac: cmp.n / (cmp.w * cmp.h) });
      // Bilddaten nur für die späteren Paare behalten
      if (rows.length > opt.paare * 4) {
        const keep = new Set([...rows].sort((x, y) => y.frac - x.frac).slice(0, opt.paare));
        for (const r of rows) if (!keep.has(r)) { r.a = { w: r.a.w, h: r.a.h }; r.b = { w: r.b.w, h: r.b.h }; r.cmp.mask = null; }
      }
    } catch (e) {
      console.log(`${game}/${f}: ${e.message}`);
    }
  }
}
rows.sort((x, y) => y.frac - x.frac || (x.game + x.f).localeCompare(y.game + y.f));
await mkdir(join(out, 'paare'), { recursive: true });
const L = ['spiel\tbild\tgroesse_a\tgroesse_b\tpixel_ab\tanteil\tmax\tkasten'];
for (const r of rows) L.push([r.game, r.f, `${r.a.w}x${r.a.h}`, `${r.b.w}x${r.b.h}`, r.cmp.n, r.frac.toFixed(5), r.cmp.max, r.cmp.box ? r.cmp.box.join(',') : ''].join('\t'));
await writeFile(join(out, 'vergleich.tsv'), L.join('\n') + '\n');
let written = 0;
for (const r of rows.slice(0, opt.paare)) {
  if (!r.cmp.n || !r.a.data || !r.cmp.mask) continue;
  await writeFile(join(out, 'paare', `${r.game}--${r.f}`), sideBySide(r.a, r.b, r.cmp));
  written++;
}
const cnt = (fn) => rows.filter(fn).length;
console.log(`${rows.length} Bildpaare (Schwelle ${opt.schwelle}, Nachbarschaft ${opt.nachbar}): ${cnt((r) => r.cmp.max === 0 && r.size)} pixelgleich, `
  + `${cnt((r) => r.cmp.n === 0 && r.cmp.max > 0 && r.size)} nur unter der Schwelle, ${cnt((r) => r.cmp.n > 0 && r.frac < 0.001)} unter 0,1 %, `
  + `${cnt((r) => r.frac >= 0.001 && r.frac < 0.01)} mit 0,1–1 %, ${cnt((r) => r.frac >= 0.01)} über 1 %, `
  + `${cnt((r) => !r.size)} mit anderer Bildgröße${missing ? `, ${missing} fehlen in B` : ''}`);
console.log(`Tabelle: ${join(out, 'vergleich.tsv')}, ${written} Paarbilder in ${join(out, 'paare')}`);
