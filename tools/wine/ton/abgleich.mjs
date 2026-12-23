// Legt den Mitschnitt eines Laufs von tools/wine/ton/ton.sh (KNP_TON_WAV=1)
// auf ein Sample der Soundbank: an welcher Stelle des Samples steht die
// Ausgabe zu welcher Zeit? So lässt sich hören-ohne-Hören prüfen, ob ein
// Sample durchläuft, neu beginnt oder mehrfach übereinander liegt.
//
//   node tools/wine/ton/abgleich.mjs <ton.wav> <bank.snd> <samplename> [ab=0] [schritt=1] [anzahl=10] [fenster=0.1]
//
// Je Fenster (Sekunden im Mitschnitt; „aufnahme-ab“ aus info.txt addieren,
// um auf Fensterzeit zu kommen): beste Stelle im Sample [s], Korrelation
// (1 = deckungsgleich), Pegel des Fensters und Pegel der passenden
// Samplestelle (Verhältnis ≈ Zahl gleichzeitig laufender Kopien bei gleicher
// Stelle). Bank: Klik-&-Play-.snd (u32 Anzahl, Offset/Größe, Kopf 32 Byte,
// WAVEFORMAT, PCM). Nur 8-/16-Bit-PCM.
import { readFile } from 'node:fs/promises';
const [wavPath, bankPath, name, ab = '0', schritt = '1', anzahl = '10', fenster = '0.1'] = process.argv.slice(2);
if (!name) { console.error('Aufruf: abgleich.mjs <ton.wav> <bank.snd> <samplename> [ab] [schritt] [anzahl] [fenster]'); process.exit(2); }

function readWav(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 12, fmt = null;
  while (o + 8 <= u8.length) {
    const id = String.fromCharCode(...u8.subarray(o, o + 4)); let size = dv.getUint32(o + 4, true);
    if (id === 'fmt ') fmt = { ch: dv.getUint16(o + 10, true), hz: dv.getUint32(o + 12, true), bits: dv.getUint16(o + 22, true) };
    if (id === 'data') {
      // parec schreibt die Länge erst beim sauberen Ende: sonst bis Dateiende
      if (size === 0 || o + 8 + size > u8.length) size = u8.length - o - 8;
      return { ...fmt, pcm: u8.subarray(o + 8, o + 8 + size) };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('kein data-Abschnitt');
}
// -> Float32 mono
function mono({ ch, bits, pcm }) {
  const bytes = bits / 8, n = Math.floor(pcm.length / (bytes * ch));
  const dv = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += bits === 8 ? (pcm[i * ch + c] - 128) / 128 : dv.getInt16((i * ch + c) * 2, true) / 32768;
    out[i] = s / ch;
  }
  return out;
}
function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.floor(x.length * to / from), out = new Float32Array(n);
  for (let i = 0; i < n; i++) { const p = i * from / to, k = Math.floor(p), f = p - k; out[i] = x[k] * (1 - f) + (x[Math.min(k + 1, x.length - 1)]) * f; }
  return out;
}

const bank = new Uint8Array(await readFile(bankPath)); const bdv = new DataView(bank.buffer);
let smp = null;
for (let i = 0; i < bdv.getUint32(0, true); i++) {
  const off = bdv.getUint32(4 + 8 * i, true); if (!off) continue;
  let nm = ''; for (let k = 0; k < 22 && bank[off + 10 + k]; k++) nm += String.fromCharCode(bank[off + 10 + k]);
  if (nm.toLowerCase() !== name.toLowerCase()) continue;
  const size = bdv.getUint32(off + 6, true), f = off + 32;
  smp = { ch: bdv.getUint16(f + 2, true), hz: bdv.getUint32(f + 4, true), bits: bdv.getUint16(f + 14, true), pcm: bank.subarray(f + 16, f + size) };
}
if (!smp) { console.error(`Sample ${name} nicht in der Bank`); process.exit(1); }
const rec = readWav(new Uint8Array(await readFile(wavPath)));
const hz = Math.min(smp.hz, rec.hz);
const s = resample(mono(smp), smp.hz, hz), r = resample(mono(rec), rec.hz, hz);
const W = Math.round(+fenster * hz);
// laufende Quadratsumme des Samples für die Normierung
const sq = new Float64Array(s.length + 1);
for (let i = 0; i < s.length; i++) sq[i + 1] = sq[i] + s[i] * s[i];
console.log(`# Sample ${name}: ${(s.length / hz).toFixed(3)} s, ${smp.hz} Hz; Mitschnitt ${(r.length / hz).toFixed(2)} s; Fenster ${fenster} s`);
console.log('# t Mitschnitt\tStelle im Sample\tKorrelation\tPegel Mitschnitt\tPegel Sample');
for (let k = 0; k < +anzahl; k++) {
  const t = +ab + k * +schritt, a = Math.round(t * hz);
  if (a < 0 || a + W > r.length) continue;
  const w = r.subarray(a, a + W);
  let ww = 0; for (let i = 0; i < W; i++) ww += w[i] * w[i];
  let best = -2, at = -1;
  for (let o = 0; o + W <= s.length; o++) {
    const ss = sq[o + W] - sq[o]; if (ss < 1e-9) continue;
    let d = 0; for (let i = 0; i < W; i++) d += w[i] * s[o + i];
    const c = d / Math.sqrt(ww * ss);
    if (c > best) { best = c; at = o; }
  }
  const ss = at >= 0 ? sq[at + W] - sq[at] : 0;
  console.log(`${t.toFixed(3)}\t${at < 0 ? '-' : (at / hz).toFixed(3)}\t${best.toFixed(3)}\t${Math.sqrt(ww / W).toFixed(4)}\t${Math.sqrt(ss / W).toFixed(4)}`);
}
