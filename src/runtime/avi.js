// AVI-Leser mit Cinepak-Dekoder (für KCVFW, ext-apps.js). Browser spielen
// AVI nicht ab; im Korpus kommt nur Cinepak vor (pdo: E3D1.avi, 140×80,
// 26 Bilder, 15 fps, ohne Ton).
//
// AVI: RIFF 'AVI ', 'hdrl' mit 'avih' (µs pro Bild) und 'strl'/'strh'
// ('vids', fccHandler) /'strf' (BITMAPINFOHEADER), Bilder als '00dc'/'00db'
// im 'movi'-LIST. Cinepak nach der Beschreibung des Formats (FFmpeg
// cinepak.c, Mike Melanson): Bildkopf u8 flags, u24 Länge, u16 Breite,
// u16 Höhe, u16 Streifen; Streifen u16 id, u16 Länge, u16 y1, x1, y2, x2
// (y2 = Höhe des Streifens; y1/x1 werden ignoriert), darin Blöcke u8 id, u24 Länge:
// 0x20/0x21/0x24/0x25 V4-Codebuch, 0x22/0x23/0x26/0x27 V1-Codebuch (Bit 0 =
// teilweise mit Bitmasken, Bit 2 = nur Helligkeit), 0x30 Intra-, 0x31
// Inter-, 0x32 V1-Vektoren. Eintrag Y0..Y3 (+ U, V vorzeichenbehaftet):
// R = Y + 2V, G = Y − U/2 − V, B = Y + 2U. Ein 4×4-Block ist entweder ein
// V1-Eintrag (jede Helligkeit 2×2 Pixel) oder vier V4-Einträge (je 2×2).
// Alle Werte big-endian. Unkomprimierte DIBs (BI_RGB, 8 und 24 Bit) gehen auch.

import { tError } from '../i18n.js';

const fourcc = (u8, o) => String.fromCharCode(u8[o], u8[o + 1], u8[o + 2], u8[o + 3]);

function chunks(u8, start, end, out) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = start;
  while (o + 8 <= end) {
    const id = fourcc(u8, o);
    const size = dv.getUint32(o + 4, true);
    if (id === 'LIST' || id === 'RIFF') {
      out.push({ id, list: fourcc(u8, o + 8), start: o + 12, end: Math.min(end, o + 8 + size) });
      chunks(u8, o + 12, Math.min(end, o + 8 + size), out);
    } else out.push({ id, start: o + 8, end: Math.min(end, o + 8 + size) });
    o += 8 + size + (size & 1);
  }
  return out;
}

export function decodeAvi(u8) {
  if (fourcc(u8, 0) !== 'RIFF' || fourcc(u8, 8) !== 'AVI ') throw tError('', 'fmt.notAvi');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const all = chunks(u8, 12, u8.length, []);
  const avih = all.find((c) => c.id === 'avih');
  const usPerFrame = avih ? dv.getUint32(avih.start, true) : 66667;
  // erster Videostrom: strh 'vids' + folgendes strf
  let handler = '', bih = null, stream = -1, n = -1;
  for (let i = 0; i < all.length; i++) {
    if (all[i].id !== 'strh') continue;
    n++;
    if (fourcc(u8, all[i].start) !== 'vids') continue;
    handler = fourcc(u8, all[i].start + 4).toLowerCase();
    const strf = all.slice(i + 1).find((c) => c.id === 'strf');
    if (strf) bih = { width: dv.getInt32(strf.start + 4, true), height: dv.getInt32(strf.start + 8, true),
      bits: dv.getUint16(strf.start + 14, true), compression: fourcc(u8, strf.start + 16).toLowerCase(),
      palette: u8.subarray(strf.start + dv.getUint32(strf.start, true), strf.end) };
    stream = n;
    break;
  }
  if (!bih) throw tError('', 'fmt.noVideo');
  const codec = bih.compression === '\0\0\0\0' ? 'rgb' : bih.compression || handler;
  const width = bih.width, height = Math.abs(bih.height);
  const tag = String(stream).padStart(2, '0');
  const packets = all.filter((c) => (c.id === `${tag}dc` || c.id === `${tag}db`));
  if (!packets.length) throw tError('', 'fmt.noImages');
  let decode, restart = () => {};
  if (codec === 'cvid') {
    let dec = new Cinepak(width, height);
    decode = (data) => dec.decode(data);
    restart = () => { dec = new Cinepak(width, height); };
  } else if (codec === 'rgb' && bih.bits === 24) {
    decode = (data) => rgb24(data, width, height, bih.height > 0);
  } else if (codec === 'rgb' && bih.bits === 8) {
    decode = (data) => rgb8(data, width, height, bih.height > 0, bih.palette);
  } else throw tError('', 'fmt.codec', { codec: codec.trim() || '?' });
  // Bilder erst bei Bedarf dekodieren (ein langer Film wäre entpackt mehrere
  // hundert MB groß): der Reihe nach, zurück nur über den Anfang. Das
  // Ergebnis gilt bis zum nächsten Aufruf.
  let at = -1, last = null;
  const frame = (i) => {
    if (i < at) { at = -1; last = null; restart(); }
    while (at < Math.min(i, packets.length - 1)) {
      const p = packets[++at];
      if (p.end > p.start) last = decode(u8.subarray(p.start, p.end)); // leeres Paket = Bild wiederholen
    }
    return last;
  };
  return { width, height, fps: 1e6 / (usPerFrame || 66667), count: packets.length, frame, codec };
}

function rgb8(d, w, h, bottomUp, palette) {
  const out = new Uint8ClampedArray(w * h * 4);
  const stride = (w + 3) & ~3;
  for (let y = 0; y < h; y++) {
    const src = (bottomUp ? h - 1 - y : y) * stride;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, p = d[src + x] * 4;
      out[o] = palette[p + 2]; out[o + 1] = palette[p + 1]; out[o + 2] = palette[p]; out[o + 3] = 255;
    }
  }
  return out;
}

function rgb24(d, w, h, bottomUp) {
  const out = new Uint8ClampedArray(w * h * 4);
  const stride = (w * 3 + 3) & ~3;
  for (let y = 0; y < h; y++) {
    const src = (bottomUp ? h - 1 - y : y) * stride;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = src + x * 3;
      out[o] = d[s + 2]; out[o + 1] = d[s + 1]; out[o + 2] = d[s]; out[o + 3] = 255;
    }
  }
  return out;
}

const clip = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

class Cinepak {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.out = new Uint8ClampedArray(w * h * 4);
    for (let i = 3; i < this.out.length; i += 4) this.out[i] = 255;
    this.strips = []; // je Streifen { v4, v1 }: 256 Einträge × 12 Byte (4 × RGB)
  }

  codebook(book, id, d, o, end) {
    const n = id & 0x04 ? 4 : 6;
    const selective = id & 0x01;
    let flag = 0, mask = 0;
    for (let i = 0; i < 256; i++) {
      if (selective && (i & 31) === 0) {
        if (o + 4 > end) break;
        flag = (d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3]) >>> 0; o += 4;
        mask = 0x80000000;
      }
      if (!selective || (flag & mask)) {
        if (o + n > end) break;
        const u = n === 6 ? (d[o + 4] << 24 >> 24) : 0, v = n === 6 ? (d[o + 5] << 24 >> 24) : 0;
        for (let k = 0; k < 4; k++) {
          const y = d[o + k], b = i * 12 + k * 3;
          book[b] = clip(y + 2 * v); book[b + 1] = clip(y - (u >> 1) - v); book[b + 2] = clip(y + 2 * u);
        }
        o += n;
      }
      mask >>>= 1;
    }
  }

  // 2×2 Pixel ab (x, y) aus Eintrag e: entweder vier Farben (V4) oder eine
  // Farbe k für alle (V1-Viertel)
  put(x, y, rgb, b) {
    if (x >= this.w || y >= this.h) return;
    const o = (y * this.w + x) * 4;
    this.out[o] = rgb[b]; this.out[o + 1] = rgb[b + 1]; this.out[o + 2] = rgb[b + 2];
  }

  vectors(st, id, d, o, end, x1, y1, x2, y2) {
    let flag = 0, mask = 0;
    const rb32 = () => { const v = (d[o] << 24 | d[o + 1] << 16 | d[o + 2] << 8 | d[o + 3]) >>> 0; o += 4; return v; };
    for (let y = y1; y < y2; y += 4) {
      for (let x = x1; x < x2; x += 4) {
        if (id & 0x01) { mask >>>= 1; if (!mask) { if (o + 4 > end) return; flag = rb32(); mask = 0x80000000; } }
        if ((id & 0x01) && !(flag & mask)) continue; // Inter: Block unverändert
        let v1 = true;
        if (!(id & 0x02)) {
          mask >>>= 1;
          if (!mask) { if (o + 4 > end) return; flag = rb32(); mask = 0x80000000; }
          v1 = !(flag & mask);
        }
        if (v1) {
          if (o >= end) return;
          const b = d[o++] * 12;
          for (let q = 0; q < 4; q++) {
            const qx = x + (q & 1) * 2, qy = y + (q >> 1) * 2, k = b + q * 3;
            for (let p = 0; p < 4; p++) this.put(qx + (p & 1), qy + (p >> 1), st.v1, k);
          }
        } else {
          if (o + 4 > end) return;
          for (let q = 0; q < 4; q++) {
            const b = d[o++] * 12, qx = x + (q & 1) * 2, qy = y + (q >> 1) * 2;
            for (let p = 0; p < 4; p++) this.put(qx + (p & 1), qy + (p >> 1), st.v4, b + p * 3);
          }
        }
      }
    }
  }

  decode(d) {
    if (d.length < 10) return this.out;
    const flags = d[0];
    const numStrips = d[8] << 8 | d[9];
    let o = 10;
    let y0 = 0;
    for (let i = 0; i < numStrips && o + 12 <= d.length; i++) {
      const size = d[o + 2] << 8 | d[o + 3];
      const sh = d[o + 8] << 8 | d[o + 9];
      const strip = this.strips[i] ??= { v4: new Uint8Array(256 * 12), v1: new Uint8Array(256 * 12) };
      if (i > 0 && !(flags & 0x01)) { strip.v4.set(this.strips[i - 1].v4); strip.v1.set(this.strips[i - 1].v1); }
      // Streifen liegen untereinander; y2 ist die Streifenhöhe (FFmpeg)
      const y1 = y0;
      const y2 = y0 + sh;
      const end = Math.min(d.length, o + size);
      let c = o + 12;
      while (c + 4 <= end) {
        const id = d[c], len = d[c + 1] << 16 | d[c + 2] << 8 | d[c + 3];
        const cEnd = Math.min(end, c + len);
        if (len < 4) break;
        if (id >= 0x20 && id <= 0x27) this.codebook(id & 0x02 ? strip.v1 : strip.v4, id, d, c + 4, cEnd);
        else if (id >= 0x30 && id <= 0x32) this.vectors(strip, id, d, c + 4, cEnd, 0, y1, this.w, Math.min(this.h, y2));
        c += len;
      }
      y0 = y2;
      o += size;
    }
    return this.out;
  }
}
