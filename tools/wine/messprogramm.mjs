// messprogramm.mjs <hülle.exe> <ziel.exe> <plan.json> [weitere quelle.exe …]
// Baut aus einer vorhandenen MMF2-EXE (ANSI, Build < 284, ohne Prüfblock) ein
// leeres Messprogramm: im ersten Frame frei gewählte Bewegungen und feste
// Aktionen je Takt. Es schreibt Lage, Tempo und Richtung jedes Objekts je Takt
// nach Z:\out\mess.ini (kcini). Dieselbe EXE läuft im Original (original.sh)
// und im Player (test/headless.mjs; die INI liegt danach im rt.vfs), beide
// INI-Dateien lassen sich direkt vergleichen. Umgesetzt wird nur der Aufbau
// der Daten, kein Programmcode.
//
// plan.json: { "ticks": 100, "frame": [b, h], "sprite": 0,
//   "movers": [{ "module": "pinball.mvx", "data": "hex ab dem Kopf", "x":, "y":,
//     "dir": 0, "moving": 1, "type": 14, "flags": 0x8000 }],
//   "actions": [{ "t": 10, "o": 0, "num": 6, "args": [50] }],
//   "logs": [{ "num": 58, "args": [1, 2, { "fix": 0 }] }],
//   "bounce": { "wall": [x, y], "num": 9, "cond": -13, "with": 1, "only": [0] } }
// "sprite": das wievielte aktive Objekt der Hülle das Bild liefert (0).
// "o": Nummer des Körpers oder "ctl" (Movement Controller; { "o": 1 } als
// Argument = Körper 1). "logs": Ausdrücke des Controllers, { "fix": i } =
// Kennung des Körpers i. "bounce": Ereignis je Körper, ohne Angabe
// „berührt den Hintergrund -> abprallen“. "flags": Zusätze zu den
// Objektmerkmalen (0x2000 nie entfernen, 0x4000 nie schlafen, 0x8000 manuell).
// Weitere Quellen liefern Module (.mvx) und den Controller, wenn sie der
// Hülle fehlen.
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync, deflateSync } from 'node:zlib';
import { findOverlayStart, openExe } from '../../src/format/exe.js';
import { ByteReader } from '../../src/format/bytereader.js';

const [src, dst, planFile, ...more] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
const buf = readFileSync(src);
const open = (b) => openExe(new Uint8Array(b)).pack;
const pack = open(buf);
if (pack.unicode) throw new Error('Hülle muss ANSI sein');

const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v & 0xffff); return b; };
const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v | 0); return b; };
const zero = (n) => Buffer.alloc(n);
const cat = (...l) => Buffer.concat(l);
const chunk = (id, data, z = true) => {
  if (!z || !data.length) return cat(u16(id), u16(0), i32(data.length), data);
  const p = deflateSync(data);
  return cat(u16(id), u16(1), i32(p.length + 8), i32(data.length), i32(p.length), p);
};
function* chunks(b, p) {
  while (p < b.length - 7) {
    const id = b.readUInt16LE(p), fl = b.readUInt16LE(p + 2), size = b.readInt32LE(p + 4);
    const raw = b.subarray(p, p + 8 + size);
    yield { id, raw, get data() { return fl & 1 ? inflateSync(raw.subarray(16)) : raw.subarray(8); } };
    p += 8 + size;
    if (id === 0x7f7f) return;
  }
}
function readItems(b) {
  const out = []; let p = 4;
  for (let n = b.readInt32LE(0); n > 0; n--) {
    const it = { sub: [] };
    for (const c of chunks(b, p)) { it.sub.push(c); p += c.raw.length; }
    const h = it.sub.find((c) => c.id === 0x4444).data;
    it.handle = h.readUInt16LE(0); it.type = h.readInt16LE(2); it.head = h;
    it.props = it.sub.find((c) => c.id === 0x4446)?.data;
    out.push(it);
  }
  return out;
}

// --- Hülle zerlegen
const g = pack.gameDataOffset;
const top = [...chunks(buf, g + 16)];
const items = readItems(top.find((c) => c.id === 0x2229).data);
const ext = top.find((c) => c.id === 0x2234).data;
function extEntries(x) {
  const out = []; let p = 4;
  for (let n = x.readUInt16LE(0); n > 0; n--) {
    const size = Math.abs(x.readInt16LE(p));
    out.push({ handle: x.readInt16LE(p + 2), name: x.toString('latin1', p + 16, p + size), raw: x.subarray(p, p + size) });
    p += size;
  }
  return out;
}
const extHandle = (re) => extEntries(ext).find((e) => re.test(e.name))?.handle ?? -1;
const byExt = (re) => items.find((i) => i.type === 32 + extHandle(re));
const ini = byExt(/^kcini/i);
const active = items.filter((i) => i.type === 2 && i.props?.readUInt16LE(4))[plan.sprite ?? 0];
const wall = items.find((i) => i.type === 1);
if (!ini || !active) throw new Error('Hülle ohne kcini oder aktives Objekt');

// --- Bewegungsmodule: Kennung aus vorhandenen Daten, Dateien aus allen Quellen
// (Einträge samt ihrer Kennung unverändert, nur der Name wird bei Bedarf ANSI)
function packEntries(b, mark = 4) { // ältere Builds: ohne Kennung (mark = 0)
  let p = findOverlayStart(new ByteReader(new Uint8Array(b))) + 32;
  const wide = open(b).unicode ? 2 : 1; const list = []; const out = { list, mark };
  for (let n = b.readInt32LE(p - 4); n > 0; n--) {
    if (p + 2 > b.length) return mark ? packEntries(b, 0) : out;
    const len = b.readUInt16LE(p) * wide;
    const name = b.toString(wide === 2 ? 'utf16le' : 'latin1', p + 2, p + 2 + len);
    const q = p + 2 + len;
    const size = q + mark + 4 <= b.length ? b.readInt32LE(q + mark) : -1;
    if (size < 0 || q + size > b.length) return mark ? packEntries(b, 0) : out;
    list.push({ name, data: b.subarray(q + mark + 4, q + mark + 4 + size) });
    p = q + mark + 4 + size;
  }
  return out;
}
const hull = packEntries(buf);
const files = hull.list.filter((f, i, l) => l.findIndex((x) => x.name === f.name) === i);
const wanted = new Set(plan.movers.map((m) => m.module?.toLowerCase()).filter(Boolean));
const withCtl = !!plan.logs?.length || !!plan.actions?.some((a) => a.o === 'ctl');
const complete = () => !(withCtl && !ctl) && [...wanted].every((k) => files.some((f) => f.name.toLowerCase() === k));
let extRaw = ext; let ctl = null;
for (const m of more) {
  if (complete()) break;
  const b = readFileSync(m);
  for (const f of packEntries(b).list) {
    const k = f.name.toLowerCase();
    if ((wanted.has(k) || (withCtl && /movement-controller/.test(k) && !open(b).unicode)) && !files.some((x) => x.name.toLowerCase() === k)) files.splice(files.findLastIndex((x) => /\.mvx$/i.test(x.name)) + 1, 0, { name: f.name, data: f.data[0] === 0x78 && f.data[1] === 0xda ? deflateSync(inflateSync(f.data)) : f.data }); // Kopf 78 9c wie in der Hülle
  }
  if (open(b).unicode || ctl || !withCtl) continue;
  // Movement Controller: Eintrag der Erweiterungsliste und Objekt übernehmen
  const t2 = [...chunks(b, open(b).gameDataOffset + 16)];
  const e2 = extEntries(t2.find((c) => c.id === 0x2234).data).find((e) => /movement-controller/i.test(e.name));
  if (!e2) continue;
  ctl = readItems(t2.find((c) => c.id === 0x2229).data).find((i) => i.type === 32 + e2.handle);
  if (!ctl) continue;
  const nh = Math.max(...extEntries(ext).map((e) => e.handle)) + 1;
  const raw = Buffer.from(e2.raw); raw.writeInt16LE(nh, 2);
  extRaw = cat(ext, raw); extRaw.writeUInt16LE(ext.readUInt16LE(0) + 1, 0); extRaw.writeUInt16LE(nh + 1, 2);
  ctl.head = Buffer.from(ctl.head); ctl.head.writeInt16LE(32 + nh, 2); ctl.type = 32 + nh;
}
const IDS = {
  'pinball.mvx': 1112426832, 'spaceship.mvx': 827543635, 'clickteam-vector.mvx': 827282000,
  'clickteam-circular.mvx': 827084884, 'clickteam-simple_ellipse.mvx': 827148627, 'inandout.mvx': 1431260745,
};
function movementBlock(m) {
  const type = m.type ?? 14;
  const data = Buffer.from(m.data, 'hex');
  const pay = cat(u16(m.player ?? 0), u16(type), Buffer.from([m.moving ?? 1, 0, 0, 0]), i32(m.dir ?? 0), type === 14 ? zero(14) : zero(0), data);
  const name = Buffer.from((m.module ?? '') + '\0', 'latin1');
  return cat(i32(1), type === 14 ? i32(20) : i32(0), i32(type === 14 ? IDS[m.module.toLowerCase()] : 0), i32(20 + name.length), i32(pay.length), name, pay);
}
// Handles lückenlos: die Laufzeit legt ihre Tabelle nach der Anzahl an
const H = 1; const N = plan.movers.length; const handles = { wall: 0, ini: N + 1, ctl: N + 2 };
const outItems = [];
const item = (from, handle, props, name) => {
  const head = Buffer.from(from.head); head.writeUInt16LE(handle, 0);
  if (from.type === 2) head.fill(0, 8, 16); // deckend
  outItems.push(cat(chunk(0x4444, head), chunk(0x4445, Buffer.from(name + '\0')), chunk(0x4446, props), chunk(0x7f7f, zero(0), false)));
};
{ const p = Buffer.from(wall.props); p.writeInt16LE(plan.bounce ? 1 : 0, 4); item(wall, handles.wall, p, 'Wall'); }
plan.movers.forEach((m, i) => {
  const mv = movementBlock(m);
  const p = cat(active.props, mv);
  p.writeInt32LE(p.length, 0); p.writeUInt16LE(active.props.length, 4);
  p.writeInt16LE(0, 18); // 2 = nicht beim Start erzeugen
  p.fill(0xff, 20, 36); // keine Qualifizierer
  p.writeUInt16LE(p.readUInt16LE(16) | (m.flags ?? 0), 16);
  item(active, H + i, p, `Mover ${i}`);
});
item(ini, handles.ini, ini.props, 'Ini');
if (ctl) item(ctl, handles.ctl, ctl.props, 'Controller');

// --- Ereignisse
const INI = ini.type, CTL = ctl?.type;
const tok = (type, num, rest = zero(0)) => cat(u16(type), u16(num), u16(6 + rest.length), rest);
const X = {
  n: (v) => tok(-1, 0, i32(v)), s: (v) => tok(-1, 3, Buffer.from(v + '\0', 'latin1')),
  g: (i) => tok(-1, 24, cat(zero(4), u16(i))), o: (oi, num) => tok(2, num, cat(u16(oi), u16(0))),
  str: tok(-1, 4), close: tok(-1, -2), add: tok(0, 2), mul: tok(0, 6),
};
const expr = (code, cmp, ...t) => { const b = cat(u16(code), u16(cmp), ...t, zero(4)); return cat(u16(b.length + 2), b); };
const obj = (h) => cat(u16(10), u16(1), u16(0), u16(h), u16(2));
const cond = (type, num, oi, fl, ...p) => { const b = cat(u16(type), u16(num), u16(oi), u16(0), Buffer.from([fl, 0, p.length, 0]), u16(0), ...p); return cat(u16(b.length + 2), b); };
const act = (type, num, oi, ...p) => { const b = cat(u16(type), u16(num), u16(oi), u16(0), Buffer.from([0, 0, p.length, 0]), ...p); return cat(u16(b.length + 2), b); };
let gid = 0;
const group = (conds, acts) => {
  gid++; const b = cat(Buffer.from([conds.length, acts.length]), u16(0x2000), u16(0), u16(1), u16(gid), u16(gid - 1), ...conds, ...acts); // Kopf wie im Original
  return cat(u16(-(b.length + 2)), b);
};
const always = () => cond(-1, -1, 0xffff, 0x20);
const tickIs = (t) => cond(-1, -8, 0xffff, 0x20, cat(u16(6), u16(49), u16(0)), expr(23, 0, X.n(t)));
const oh = (o) => H + o;
const userAct = (a) => {
  const args = (a.args || []).map((v) => (v && v.o !== undefined ? obj(oh(v.o)) : expr(22, 0, X.n(v))));
  if (a.o === 'ctl') return act(CTL, 80 + a.num, handles.ctl, ...args);
  return act(2, a.num, oh(a.o), ...(a.raw ? a.raw.map((h) => Buffer.from(h, 'hex')) : args));
};
const groups = [];
groups.push(group([cond(-3, -1, 0xffff, 0)], [
  act(INI, 86, handles.ini, expr(45, 0, X.s('Z:\\out\\mess.ini'))), act(INI, 80, handles.ini, expr(45, 0, X.s('m')))]));
if (plan.bounce) plan.movers.forEach((m, i) => (plan.bounce.only ?? [i]).includes(i) && groups.push(group([cond(2, plan.bounce.cond ?? -13, oh(i), 0, ...(plan.bounce.args || []).map((h) => Buffer.from(h, 'hex')), ...(plan.bounce.with !== undefined ? [obj(oh(plan.bounce.with))] : []))], [act(2, plan.bounce.num ?? 9, oh(i))])));
for (const a of plan.actions || []) groups.push(group([tickIs(a.t)], [userAct(a)]));
for (let i = 0; i < plan.movers.length; i++) {
  const h = oh(i);
  for (const [k, e] of [['p', [X.o(h, 11), X.add, X.n(5000), X.mul, X.n(20000), X.add, X.o(h, 1), X.add, X.n(5000)]],
    ['s', [X.o(h, 3), X.mul, X.n(100), X.add, X.o(h, 6)]]]) {
    groups.push(group([always()], [
      act(INI, 81, handles.ini, expr(45, 0, X.s(`${k}${i}_`), X.add, X.str, X.g(0), X.close)),
      act(INI, 82, handles.ini, expr(22, 0, ...(k === 'p' ? [tok(-1, -1), X.o(h, 11), X.add, X.n(5000), X.close, X.mul, X.n(20000), X.add, X.o(h, 1), X.add, X.n(5000)] : e)))]));
  }
}
// zusätzliche Werte: Ausdrücke des Movement Controllers ({ fix: i } = Kennung des Körpers i)
(plan.logs || []).forEach((l, j) => {
  const args = l.args.flatMap((a, k) => [...(k ? [tok(-1, -3)] : []), a.fix !== undefined ? X.o(oh(a.fix), 12) : X.n(a)]);
  groups.push(group([always()], [
    act(INI, 81, handles.ini, expr(45, 0, X.s(`l${j}_`), X.add, X.str, X.g(0), X.close)),
    act(INI, 82, handles.ini, expr(22, 0, tok(CTL, 80 + l.num, cat(u16(handles.ctl), u16(0))), ...args, X.close))]));
});
groups.push(group([always()], [act(-1, 5, 0xffff, cat(u16(6), u16(49), u16(0)), expr(22, 0, X.n(1)))]));
groups.push(group([tickIs(plan.ticks ?? 100)], [act(-3, 4, 0xffff)]));
const ev = cat(...groups);
const f0 = top.find((c) => c.id === 0x3333);
const fsub = [...chunks(f0.data, 0)];
const evHead = Buffer.from(fsub.find((c) => c.id === 0x333d).data.subarray(0, 44));
evHead.writeInt16LE(outItems.length, 6);
const events = cat(evHead, u16(0), Buffer.from('ERes'), i32(ev.length), Buffer.from('ERev'), i32(ev.length), ev, Buffer.from('<<ER'));

// --- Frame
const inst = [];
const place = (oi, x, y) => inst.push(cat(u16(inst.length), u16(oi), i32(x), i32(y), zero(8)));
place(handles.wall, ...(plan.bounce?.wall ?? [0, 0])); // an erster Stelle steht immer eine Kulisse
plan.movers.forEach((m, i) => place(H + i, m.x, m.y));
place(handles.ini, 10, 10); if (ctl) place(handles.ctl, 50, 10);
const [fw, fh] = plan.frame ?? [800, 600];
const frame = cat(...fsub.filter((c) => [0x3334, 0x3342, 0x3335, 0x3337, 0x3341, 0x3338, 0x333d, 0x3347, 0x7f7f].includes(c.id)).map((c) => {
  if (c.id === 0x3334) { const d = Buffer.from(c.data); d.writeInt32LE(fw, 0); d.writeInt32LE(fh, 4); return chunk(c.id, d); }
  if (c.id === 0x3342) { const d = Buffer.from(c.data); d.writeInt32LE(fw, 8); d.writeInt32LE(fh, 12); return chunk(c.id, d); }
  if (c.id === 0x3338) return chunk(c.id, cat(i32(inst.length), ...inst, c.data.subarray(-4)));
  if (c.id === 0x333d) return chunk(c.id, events);
  return Buffer.from(c.raw);
}));

// --- alles wieder zusammensetzen
let first = true;
const data = cat(buf.subarray(g, g + 16), ...top.flatMap((c) => {
  if (c.id === 0x2229) return [chunk(c.id, cat(i32(outItems.length), ...outItems), false)];
  if (c.id === 0x223e || c.id === 0x2231) { // Listen der Bewegungsmodule und der mitgelieferten Dateien
    const mv = files.filter((f) => /\.mvx$/i.test(f.name)).map((f) => Buffer.from(f.name + '\0', 'latin1'));
    if (c.id === 0x223e) return [chunk(c.id, cat(u16(mv.length), ...mv.map((n) => cat(u16(8 + n.length), u16(8), zero(4), n))))];
    return [chunk(c.id, cat(u16(mv.length + 1), Buffer.from('cctrans.dll\0'), ...mv))];
  }
  if (c.id === 0x2242) throw new Error('Hülle mit Prüfblock (Protection): nimmt keine Änderungen an');
  if (c.id === 0x2234) return [chunk(c.id, extRaw)];
  if (c.id === 0x3333) { // die übrigen Frames bleiben, sonst startet das Programm nicht
    if (!first) return [c.raw];
    first = false;
    return [chunk(c.id, frame, false)];
  }
  return [c.raw];
}));
const ov = findOverlayStart(new ByteReader(new Uint8Array(buf)));
const body = cat(...files.map((f) => cat(u16(f.name.length), Buffer.from(f.name, 'latin1'), zero(hull.mark), i32(f.data.length), f.data)));
const oh32 = Buffer.from(buf.subarray(ov, ov + 32));
oh32.writeInt32LE(body.length + 64, 12); oh32.writeInt32LE(files.length, 28);
writeFileSync(dst, cat(buf.subarray(0, ov), oh32, body, data));
console.log('geschrieben', dst, 'Objekte', outItems.length, 'Ereignisse', groups.length);
