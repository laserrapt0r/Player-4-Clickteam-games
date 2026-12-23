// Schreibt eine Variante einer Klik-&-Play-.gam für Experimente am Original
// (tools/wine/knp16/knp16.sh): einzelne Aktionen ausschalten, Nummern oder
// Zeitwerte ändern, Objekte verschieben. Die Bänke (.img/.snd/.mus/.mtf)
// unter dem neuen Namen daneben kopieren. Läuft im Node-Container:
//
//   node tools/wine/knp16/variante.mjs <ein.gam> <aus.gam> <frame 0-basiert> <angabe…>
//
//   G=num[,num]   Aktionen der Zeile G mit K&P-Aktionsnummer num -> No-op (G=* alle);
//                 Zeilennummern wie test/dump-events.mjs (Kommentarzeilen zählen nicht),
//                 Nummern: Tabellen in src/format/oldevents.js (Active: 6 Stopp, 7 Start, 11 Abprallen)
//   G:aI.num=V    Aktion I (0-basiert) der Zeile G bekommt die Nummer V (z. B. Stopp -> Start)
//   G:cI.num=V    Bedingung I bekommt die Nummer V (Timer: -1 größer, -2 kleiner, -3 gleich)
//   G:cI.timer=MS Zeitwert der Bedingung I in Millisekunden
//   G:cI.anim=N   Animationsnummer der Bedingung I
//   G:cI@N=hex    Bytes ab Offset N der Bedingung I überschreiben (ebenso G:aI@N=hex für Aktionen),
//                 z. B. 20:c0@2=ffff00000000 – Typ/Nummer/Objekt/Liste: so wird aus einer Objekt-
//                 bedingung ohne Parameter „Immer“ (-1/-1) und umgekehrt; die Satzlänge bleibt
//   G:dump        Rohbytes der Zeile ausgeben
//   P<satz>=x,y   Platzierungssatz (0-basiert) verschieben
//   B<offset>=hex Bytes an einem absoluten Dateioffset überschreiben (Kopf; z. B. B0x100=e402)
//
// Beispiel (peng: nur ein Pinguin im Feld, keine Musik, kein Stopp):
//   variante.mjs peng.gam pengG.gam 0 P2=300,200 108=5,6 111=6 112=6
import { readFile, writeFile } from 'node:fs/promises';
const [inp, out, fi, ...specs] = process.argv.slice(2);
const u8 = new Uint8Array(await readFile(inp)); const dv = new DataView(u8.buffer);
const fo = dv.getUint32(0x166 + 4 * +fi, true);
const dataSize = dv.getUint32(fo + 0x38, true);
let ev = -1;
for (let o = fo; o < fo + dataSize - 8; o++) if (u8[o] === 0x46 && u8[o + 1] === 0x72 && u8[o + 2] === 0x61 && u8[o + 3] === 0 && dv.getUint16(o + 4, true) === 0x113) ev = o;
if (ev < 0) throw new Error('kein Eventblock');
const hex = (a, b) => [...u8.subarray(a, b)].map((x) => x.toString(16).padStart(2, '0')).join(' ');
// Platzierungen: enden direkt vor dem Eventblock
const pc = dv.getUint16(fo + 0x70, true);
for (const s of specs.filter((x) => x[0] === 'P')) {
  const [rec, xy] = s.slice(1).split('='); const [x, y] = xy.split(',').map(Number);
  const r = ev - 32 * (pc - +rec);
  console.log(`Satz ${rec}: Objekt ${dv.getUint16(r, true)} ${dv.getInt16(r + 2, true)},${dv.getInt16(r + 4, true)} -> ${x},${y}`);
  dv.setInt16(r + 2, x, true); dv.setInt16(r + 4, y, true);
}
const size = dv.getUint16(ev + 6, true); const end = ev + 6 + size;
for (const s of specs.filter((x) => x[0] === 'B')) {
  const [at, h] = s.slice(1).split('='); const b = h.match(/../g).map((x) => parseInt(x, 16));
  console.log(`Offset ${at}: ${hex(+at, +at + b.length)} -> ${h}`); u8.set(b, +at);
}
const want = new Map();
for (const s of specs.filter((x) => x[0] !== 'P' && x[0] !== 'B')) { const g = parseInt(s, 10); (want.get(g) ?? want.set(g, []).get(g)).push(s.slice(String(g).length)); }
let o = ev + 8, gi = 0;
while (o + 2 <= end) {
  const gs = dv.getInt16(o, true); if (gs >= 0) break;
  const nc = u8[o + 2], na = u8[o + 3];
  let p = o + 10; const conds = [], acts = [];
  for (let i = 0; i < nc; i++) { conds.push(p); p += dv.getUint16(p, true); }
  for (let i = 0; i < na; i++) { acts.push(p); p += dv.getUint16(p, true); }
  const remark = nc && dv.getInt8(conds[0] + 2) === -1 && dv.getInt8(conds[0] + 3) === -9;
  if (!remark) {
    gi++;
    for (const sp of want.get(gi) ?? []) {
      let m;
      if (sp === ':dump') {
        console.log(`Zeile ${gi} Kopf ${hex(o, o + 10)}`);
        conds.forEach((c, i) => console.log(`  c${i} ${hex(c, c + dv.getUint16(c, true))}`));
        acts.forEach((a, i) => console.log(`  a${i} ${hex(a, a + dv.getUint16(a, true))}`));
      } else if ((m = /^:([ac])(\d+)\.num=(-?\d+)$/.exec(sp))) {
        const q = (m[1] === 'a' ? acts : conds)[+m[2]]; console.log(`Zeile ${gi} ${m[1]}${m[2]}: ${dv.getInt8(q + 2)}/${dv.getInt8(q + 3)} -> Nummer ${m[3]}`); dv.setInt8(q + 3, +m[3]);
      } else if ((m = /^:([ac])(\d+)@(\d+)=([0-9a-fA-F ]+)$/.exec(sp))) {
        const q = (m[1] === 'a' ? acts : conds)[+m[2]]; const len = dv.getUint16(q, true);
        const b = m[4].replace(/ /g, '').match(/../g).map((x) => parseInt(x, 16));
        if (+m[3] + b.length > len) throw new Error(`Zeile ${gi} ${m[1]}${m[2]}: ${b.length} Byte ab ${m[3]} passen nicht in ${len}`);
        console.log(`Zeile ${gi} ${m[1]}${m[2]}@${m[3]}: ${hex(q + +m[3], q + +m[3] + b.length)} -> ${m[4]}`); u8.set(b, q + +m[3]);
      } else if ((m = /^:c(\d+)\.timer=(\d+)$/.exec(sp))) {
        const q = conds[+m[1]] + 14; console.log(`Zeile ${gi} c${m[1]}: Param ${hex(q, q + dv.getUint16(q, true))} -> ${m[2]} ms`); dv.setInt32(q + 4, +m[2], true);
      } else if ((m = /^:c(\d+)\.anim=(\d+)$/.exec(sp))) {
        const q = conds[+m[1]] + 14; console.log(`Zeile ${gi} c${m[1]}: Param ${hex(q, q + 8)} -> Animation ${m[2]}`); dv.setUint16(q + 4, +m[2], true);
      } else if (sp[0] === '=') {
        const nums = sp === '=*' ? null : sp.slice(1).split(',').map(Number);
        for (const a of acts) {
          const t = dv.getInt8(a + 2), num = dv.getInt8(a + 3);
          if (nums === null || nums.includes(num)) { console.log(`Zeile ${gi}: Aktion ${t}/${num} -> No-op`); u8[a + 2] = 0xff; u8[a + 3] = 0; }
        }
      } else throw new Error('spec? ' + sp);
    }
  }
  o -= gs;
}
await writeFile(out, u8);
