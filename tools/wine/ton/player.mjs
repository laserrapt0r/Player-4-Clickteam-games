// Player-Seite der Tonmessung: spielt ein Szenario ohne Browser (wie
// test/headless.mjs, in Spielzeit) mit der echten Ton-Logik aus
// src/runtime/audio.js und gibt deren Ablaufprotokoll als TSV aus – zum
// Vergleich mit ereignisse.tsv von tools/wine/ton/ton.sh.
//
//   node tools/wine/ton/player.mjs <spiel|ordner|.gam> <szenario.json> [--wine]
//
// Szenario wie tools/scenarios (steps mit t, key/hold, click, move; frame,
// duration, seed). --wine gibt stattdessen die Zeitleiste für
// `ton.sh --actions` aus (gleiche Eingaben; eigene Wine-Schritte stehen im
// Szenario als {"t": 5, "wine": "fokusweg"} und werden vom Player übergangen).
import { readFile } from 'node:fs/promises';
import { FakeAudio, loadGameFile, attachExternalFiles, runHeadless } from '../../../test/headless.mjs';
import { Audio } from '../../../src/runtime/audio.js';
import { telemetry } from '../../../src/runtime/telemetry.js';

const [path, scriptPath, flag] = process.argv.slice(2);
if (!path || !scriptPath) { console.error('Aufruf: player.mjs <spiel> <szenario.json> [--wine]'); process.exit(2); }
const sc = JSON.parse(await readFile(scriptPath, 'utf8'));

if (flag === '--wine') {
  const X = { Space: 'space', Enter: 'Return', Shift: 'Shift_L', Ctrl: 'Control_L', Esc: 'Escape', Alt: 'Alt_L', Backspace: 'BackSpace' };
  const key = (k) => X[k] ?? (/^[A-Z]$/.test(k) ? k.toLowerCase() : k);
  const out = [];
  for (const s of sc.steps || []) {
    if (s.wine) out.push(`${s.t} ${s.wine}`);
    else if (s.key) { out.push(`${s.t} keydown ${key(s.key)}`); out.push(`${(s.t + (s.hold ?? 0.4)).toFixed(2)} keyup ${key(s.key)}`); }
    else if (s.click) out.push(`${s.t} click ${s.click[0]} ${s.click[1]}`);
    else if (s.move) out.push(`${s.t} move ${s.move[0]} ${s.move[1]}`);
  }
  console.log(out.join('\n'));
  process.exit(0);
}

// Die Ton-Attrappe des Headless-Laufs leitet an eine echte Audio-Instanz
// weiter (ohne AudioContext; Uhr = Spielzeit).
const real = new WeakMap();
function audioOf(fake) {
  let a = real.get(fake);
  if (!a) {
    const rt = telemetry.runtime;
    a = new Audio(rt.game, { createContext: () => null, clock: () => rt.globalTime ?? 0 });
    real.set(fake, a);
  }
  return a;
}
for (const name of Object.getOwnPropertyNames(Audio.prototype)) {
  if (name === 'constructor') continue;
  const d = Object.getOwnPropertyDescriptor(Audio.prototype, name);
  if (typeof d.value !== 'function') continue;
  FakeAudio.prototype[name] = function (...args) { return audioOf(this)[name](...args); };
}

if (sc.seed !== undefined) {
  let seed = sc.seed | 0;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const { game, file, fails } = await loadGameFile(path);
if (!game) { console.error(`nicht ladbar: ${fails.join('; ')}`); process.exit(1); }
await attachExternalFiles(game, file);
const steps = (sc.steps || []).filter((s) => !s.wine).map((s) => (s.key && s.hold === undefined ? { ...s, hold: 0.4 } : s));
const r = runHeadless(game, { frame: (sc.frame || 1) - 1, seconds: sc.duration || 20, steps });
const h = game.header || {};
console.log(`# ${file.split('/').slice(-2).join('/')}  mehrere-samples=${!!h.flags?.multiSamples} samples-ueber-frames=${!!h.newFlags?.samplesOverFrames}`);
console.log(`# frames: ${r.frames.map((f) => `${f.t}s:F${f.index + 1}`).join(' ')}`);
for (const e of telemetry.audio.protokoll || []) {
  const { t, art, name = '', kanal = '', ...rest } = e;
  console.log([(t / 1000).toFixed(3), art, name, kanal, Object.entries(rest).map(([k, v]) => `${k}=${v}`).join(' ')].join('\t'));
}
for (const [k, v] of Object.entries({ ...telemetry.audio.decodeErrors, ...telemetry.audio.musicErrors })) console.log(`# fehler ${k}: ${v.message}`);
