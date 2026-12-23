// fusion-variante.mjs <quelle.exe> <ziel.exe> <op…>: ändert Daten in den zlib-Blöcken einer Fusion-EXE,
// ohne Größen zu ändern (neu gepackt, mit Nullen auf die alte Blocklänge aufgefüllt).
//   s:alt=neu            Zeichenkette gleicher Länge ersetzen (UTF-16LE und 8 Bit; \r\n als "|")
//   f:altehöhe:neuehöhe  LOGFONT-Höhe im Schriftbank-Eintrag (Block von 12 + LOGFONT) ändern
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';
import * as await_zlib from 'node:zlib';

// zlib-Strom mit GENAU n Bytes (die Laufzeit nimmt keine Füllbytes hinter dem Strom hin): verschiedene
// Packstufen probieren; sonst roh packen, mit Sync-Flush enden und leere Blöcke anhängen
// (leerer fester Huffman-Block = 10 Bit, leerer gespeicherter Block = 3 Bit + Auffüllen + 4 Bytes).
function adler32(d) { let a = 1, b = 0; for (const x of d) { a = (a + x) % 65521; b = (b + a) % 65521; } return ((b << 16) | a) >>> 0; }
function tail(bytes) { // Bitfolgen: k leere feste Blöcke, dann Schluss (fest oder gespeichert) -> genau `bytes` Bytes
  for (let k = 0; k < 40; k++) for (const last of ['fix', 'sto']) for (let st = 0; st < 8; st++) {
    const bits = []; const put = (v, n) => { for (let i = 0; i < n; i++) bits.push((v >> i) & 1); };
    for (let i = 0; i < st; i++) { put(0, 3); while (bits.length % 8) bits.push(0); put(0, 16); put(0xffff, 16); }
    for (let i = 0; i < k; i++) { put(0, 1); put(1, 2); put(0, 7); }
    if (last === 'fix') { put(1, 1); put(1, 2); put(0, 7); while (bits.length % 8) bits.push(0); }
    else { put(1, 1); put(0, 2); while (bits.length % 8) bits.push(0); put(0, 16); put(0xffff, 16); }
    if (bits.length / 8 !== bytes) continue;
    const out = Buffer.alloc(bytes); bits.forEach((b, i) => { out[i >> 3] |= b << (i & 7); }); return out;
  }
  return null;
}
function packExact(data, n) {
  const zl = await_zlib;
  if (!process.env.TAILONLY)
  for (const level of [9, 8, 7, 6, 5, 4, 3, 2, 1]) for (const strategy of [0, 1, 2, 3]) for (const memLevel of [9, 8, 7, 5, 3, 1]) {
    const d = zl.deflateSync(data, { level, strategy, memLevel });
    if (d.length === n) return d;
  }
  for (const level of [9, 6, 3, 1]) for (const strategy of [0, 1, 3]) {
    const raw = zl.deflateRawSync(data, { level, strategy, finishFlush: zl.constants.Z_SYNC_FLUSH });
    const rest = n - 2 - raw.length - 4;
    if (rest < 2) continue;
    const t = tail(rest);
    if (!t) continue;
    const ad = Buffer.alloc(4); ad.writeUInt32BE(adler32(data));
    const out = Buffer.concat([Buffer.from([0x78, 0x9c]), raw, t, ad]);
    if (zl.inflateSync(out).equals(Buffer.from(data))) return out;
  }
  throw new Error(`keine Packung mit genau ${n} Bytes`);
}

const [src, dst, ...ops] = process.argv.slice(2);
const buf = Buffer.from(readFileSync(src));
const start = Math.max(buf.indexOf('PAMU'), buf.indexOf('PAME'));
if (start < 0) throw new Error('kein PAMU/PAME');
const todo = ops.map((o) => {
  if (o.startsWith('s:')) { const [a, b] = o.slice(2).replace(/\|/g, '\r\n').split('='); if (a.length !== b.length) throw new Error('Länge: ' + o); return { o, kind: 's', a, b, n: 0 }; }
  const [, a, b] = o.split(':'); return { o, kind: 'f', a: +a, b: +b, n: 0 };
});
for (let p = start + 8; p < buf.length - 2; p++) {
  if (buf[p] !== 0x78) continue;
  const dec = buf.readInt32LE(p - 8), comp = buf.readInt32LE(p - 4);
  if (!(dec > 0 && comp > 2 && dec < 5e6 && p + comp <= buf.length)) continue;
  let data;
  try { data = inflateSync(buf.subarray(p, p + comp)); } catch { continue; }
  if (data.length !== dec) continue;
  let changed = false;
  for (const t of todo) {
    if (t.kind === 's') {
      for (const enc of ['utf16le', 'latin1']) {
        const a = Buffer.from(t.a, enc), b = Buffer.from(t.b, enc);
        let i = -1;
        while ((i = data.indexOf(a, i + 1)) >= 0) { b.copy(data, i); t.n++; changed = true; }
      }
    } else if (dec >= 12 + 28 + 32 && dec <= 12 + 28 + 64 && data.readInt32LE(12) === t.a) {
      data.writeInt32LE(t.b, 12); t.n++; changed = true;
    }
  }
  if (!changed) continue;
  const out = packExact(data, comp);
  out.copy(buf, p);
  console.log(`Block bei ${p}: ${comp} -> ${out.length} Bytes`);
}
// verschlüsselte Objekt-Eigenschaften (Unterchunk 0x4446, Flag 3): u32 Länge entpackt, dann verschlüsselt
// (u32 Länge gepackt + zlib); der Schlüssel kommt aus dem Lader des Projekts
if (!process.env.NOCRYPT && todo.some((t) => t.kind === 's')) {
  const { loadGameFile } = await import('../../test/headless.mjs');
  const { game } = await loadGameFile(src);
  const dec = game.decryptor;
  for (let p = start; p < buf.length - 16; p++) {
    if (buf[p] !== 0x46 || buf[p + 1] !== 0x44 || buf[p + 2] !== 3 || buf[p + 3] !== 0) continue;
    const size = buf.readInt32LE(p + 4);
    if (!(size > 8 && size < 1e6 && p + 8 + size <= buf.length)) continue;
    const decSize = buf.readUInt32LE(p + 8);
    const raw = Uint8Array.from(buf.subarray(p + 12, p + 8 + size));
    dec.transformChunk(raw);
    const comp = Buffer.from(raw.buffer).readUInt32LE(0);
    if (comp + 4 > raw.length) continue;
    let data;
    try { data = inflateSync(Buffer.from(raw.subarray(4, 4 + comp))); } catch { continue; }
    if (data.length !== decSize) continue;
    let changed = false;
    for (const t of todo) {
      if (t.kind !== 's') continue;
      for (const enc of ['utf16le', 'latin1']) {
        const a = Buffer.from(t.a, enc), b = Buffer.from(t.b, enc);
        let i = -1;
        while ((i = data.indexOf(a, i + 1)) >= 0) { b.copy(data, i); t.n++; changed = true; }
      }
    }
    if (!changed) continue;
    const out = packExact(data, comp);
    raw.set(out, 4);
    dec.transformChunk(raw);
    Buffer.from(raw.buffer).copy(buf, p + 12);
    console.log(`Chunk 0x4446 bei ${p}: ${comp} -> ${out.length} Bytes (verschlüsselt)`);
  }
}
for (const t of todo) console.log(`${t.o}: ${t.n} Stelle(n)`);
writeFileSync(dst, buf);
