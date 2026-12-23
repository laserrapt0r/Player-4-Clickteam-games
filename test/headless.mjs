// Headless game driver: runs a real game through RuntimeCore (same logic as
// the browser, without canvas/WebAudio) in simulated time with scripted or
// automatic input. Fast way to check frame progression / game logic.
//
// Usage:
//   node test/headless.mjs <exe|gam|cca|folder> [--frame N] [--seconds S] [--auto]
//        [--script file.json] [--watch name,name] [--groups] [--quiet]
//
// Script format (also accepted by tools/browser-sweep.mjs --scenario):
//   { "steps": [ { "t": 1.0, "key": "Space" },             // tap (90 ms)
//                { "t": 2.0, "key": "Right", "hold": 1.5 }, // hold seconds
//                { "t": 4.0, "click": [320, 240] },         // frame coords
//                { "t": 5.0, "clickObject": "Start" },      // by object name
//                { "t": 6.0, "answer": 1 },                 // question object
//                { "t": 7.0, "move": [100, 50] } ] }        // mouse position
// Key names: Space Enter Left Right Up Down Shift Ctrl Alt Esc Tab Backspace
// A..Z 0..9 F1..F12 Insert Delete Home End PageUp PageDown Numpad0..9
// NumpadAdd/Subtract/Multiply/Divide/Decimal, OEM keys (Comma, Minus, ...),
// German aliases Einfg Entf Pos1 Ende Bild↑ Bild↓

import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { openExe } from '../src/format/exe.js';
import { oldFormatKind, loadOldGame } from '../src/format/oldgame.js';
import { identifyInstaller, installerMessage } from '../src/format/installers.js';
import { gameCandidates, SKIP_EXE } from './gamepick.mjs';
import { expandInstallers, knpBanksFor, knpGamFor, sfxEntries } from '../src/format/knpload.js';
import { GameData } from '../src/format/gamedata.js';
import { LOADERS } from '../src/format/loaders/index.js';
import { RuntimeCore } from '../src/runtime/runtime.js';
import { Audio } from '../src/runtime/audio.js';
import { Tracks } from '../src/runtime/tracks.js';
import { telemetry } from '../src/runtime/telemetry.js';
import { setLang } from '../src/i18n.js';

export const KEY_VK = {
  Space: 32, Enter: 13, Left: 37, Up: 38, Right: 39, Down: 40, Shift: 16, Ctrl: 17,
  Esc: 27, Tab: 9, Backspace: 8,
};
for (let i = 0; i < 26; i++) KEY_VK[String.fromCharCode(65 + i)] = 65 + i;
for (let i = 0; i < 10; i++) KEY_VK[String(i)] = 48 + i;
for (let i = 1; i <= 12; i++) KEY_VK[`F${i}`] = 111 + i;
Object.assign(KEY_VK, {
  Alt: 18, Pause: 19, CapsLock: 20, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  Insert: 45, Delete: 46, NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109,
  NumpadDecimal: 110, NumpadDivide: 111, NumLock: 144, ScrollLock: 145,
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190, Slash: 191,
  Backquote: 192, BracketLeft: 219, Backslash: 220, BracketRight: 221, Quote: 222,
  // German key-cap names
  Einfg: 45, Entf: 46, Pos1: 36, Ende: 35, 'Bild↑': 33, 'Bild↓': 34,
});
for (let i = 0; i < 10; i++) KEY_VK[`Numpad${i}`] = 96 + i;

const DEFAULT_KEYS = { up: 38, down: 40, left: 37, right: 39, button1: 16, button2: 17, button3: 32, button4: 13 };

export class FakeInput {
  constructor() {
    this.down = new Set();
    this.pressed = new Set();
    this.anyPressed = false;
    this.lastKey = 0;
    this.mouseX = 0;
    this.mouseY = 0;
    this.mouseDown = [false, false, false];
    this.mouseClicked = [false, false, false];
    this.mouseDblClicked = [false, false, false];
  }

  isDown(vk) { return this.down.has(vk); }
  wasPressed(vk) { return this.pressed.has(vk); }

  playerKeys(header, player = 0) {
    const k = header?.controls?.[player]?.keys || {};
    const out = {};
    for (const n of Object.keys(DEFAULT_KEYS)) out[n] = k[n] > 0 ? k[n] : DEFAULT_KEYS[n];
    return out;
  }

  press(vk) {
    if (!this.down.has(vk)) this.pressed.add(vk);
    this.down.add(vk);
    this.anyPressed = true;
  }

  release(vk) { this.down.delete(vk); }

  pressVk(vk) { this.press(vk); this.lastKey = vk; }
  releaseVk(vk) { this.release(vk); }

  click(x, y, button = 0) {
    this.mouseX = x;
    this.mouseY = y;
    this.mouseDown[button] = true;
    this.mouseClicked[button] = true;
    this._releaseMouse = button;
  }

  endTick() {
    this.pressed.clear();
    this.anyPressed = false;
    this.mouseClicked = [false, false, false];
    this.mouseDblClicked = [false, false, false];
    if (this._releaseMouse !== undefined) {
      this.mouseDown[this._releaseMouse] = false;
      this._releaseMouse = undefined;
    }
  }
}

export class FakeAudio {
  constructor() {
    this.samples = 0; this.music = 0; this.playing = []; this.musicNames = [];
    // files played by extensions (ext-music.js): silent, on simulated time
    this.running = false; this.muted = false;
    this.clock = () => (globalThis.__knp?.runtime?.globalTicks ?? 0) / (globalThis.__knp?.runtime?.frameRate || 50);
    this.tracks = new Tracks(this);
  }
  ensureContext() { return null; }
  playSample() { this.samples++; }
  playMusic(ref) { this.music++; this.musicNames.push(ref?.name ?? String(ref?.handle ?? ref)); }
  stopMusic() {}
  stopAllSamples() {}
  stopAll() {}
  musicPlaying() { return false; }
}
// everything else the runtime can ask of Audio: silence
for (const name of Object.getOwnPropertyNames(Audio.prototype)) {
  if (name === 'constructor' || Object.hasOwn(FakeAudio.prototype, name)) continue;
  if (typeof Object.getOwnPropertyDescriptor(Audio.prototype, name).value !== 'function') continue;
  FakeAudio.prototype[name] = () => (/^get/.test(name) ? 0 : undefined);
}

export function loadGame(buf) {
  const old = oldFormatKind(buf);
  if (old === 'tgf' || old === 'mmf1' || old === 'cnc2') return loadOldGame(buf, old);
  const { reader } = openExe(buf);
  const gd = new GameData();
  gd.read(reader, { loaders: LOADERS });
  return gd;
}

// Sources ({ path, size, read }, as in src/format/knpload.js) of a folder:
// files and symlinks to files, subfolders down to `depth`.
export async function folderSources(dir, depth = 0) {
  const out = [];
  for (const name of (await readdir(dir)).sort()) {
    const path = join(dir, name);
    const st = await stat(path).catch(() => null);
    if (!st) continue;
    if (st.isDirectory()) {
      if (depth > 0) out.push(...await folderSources(path, depth - 1));
    } else if (st.isFile()) {
      out.push({ path, size: st.size, read: async () => new Uint8Array(await readFile(path)) });
    }
  }
  return out;
}

// One source as the browser opens it (src/app.js loadExe): a Klik & Play
// runtime EXE loads the .gam beside it, a K&P .gam gets its banks, a
// self-extracting EXE is unpacked and its game loaded.
async function loadSource(src, sources) {
  let buf = await src.read();
  let kind = oldFormatKind(buf);
  if (kind === 'knp-runtime') {
    const gam = knpGamFor(src.path, sources);
    if (gam) { src = gam; buf = await gam.read(); kind = oldFormatKind(buf); }
  }
  if (kind === 'knp') {
    const banks = await knpBanksFor(src.path, sources);
    return { game: loadOldGame(buf, kind, { banks, name: basename(src.path).replace(/\.[^.]*$/, '') }), file: src.path };
  }
  try {
    return { game: loadGame(buf), file: src.path };
  } catch (e) {
    const inner = sfxEntries(buf, src.path);
    if (!inner) throw e;
    const all = await expandInstallers(inner);
    for (const c of rankSources(all)) {
      try { return await loadSource(c, all); } catch { /* next */ }
    }
    throw e;
  }
}

// game files of a source list, most reliable first: .gam/.cca, then EXEs
function rankSources(all) {
  const bySize = (a, b) => b.size - a.size;
  const datas = all.filter((s) => /\.(gam|cca)$/i.test(s.path)).sort(bySize);
  const exes = all.filter((s) => /\.(exe|ccn|scr)$/i.test(s.path) && !SKIP_EXE.test(basename(s.path))).sort(bySize);
  return [...datas, ...exes];
}

// Load a game file or folder the way the browser does: Fusion EXE/CCN,
// TGF/CnC/MMF1, Klik & Play .gam with its banks (also a K&P runtime EXE),
// installer folders (setup.bin + .dat) and self-extractors. Folder
// candidates in the order of test/gamepick.mjs, the next one when loading
// fails. Returns { game, file, fails }.
export async function loadGameFile(path) {
  const isDir = (await stat(path)).isDirectory();
  const dir = isDir ? path : dirname(path);
  const sources = await expandInstallers(await folderSources(dir, isDir ? 2 : 0));
  let list;
  if (isDir) {
    list = [];
    for (const c of await gameCandidates(path)) {
      const full = join(path, c.file);
      if (/(^|\/)setup\.bin$/i.test(full) || /\.da[t_]$/i.test(full)) list.push(...rankSources(sources.filter((s) => s.fromInstaller === full)));
      else list.push(sources.find((s) => s.path === full) || { path: full, size: 0, read: async () => new Uint8Array(await readFile(full)) });
    }
  } else {
    list = [sources.find((s) => s.path === path) || { path, size: 0, read: async () => new Uint8Array(await readFile(path)) }];
  }
  const fails = [];
  for (const src of list) {
    try {
      const r = await loadSource(src, sources);
      if (r.game) installerFiles.set(r.game, { file: r.file, sources });
      return { ...r, fails };
    } catch (e) {
      let buf = null;
      try { buf = await src.read(); } catch { /* unreadable */ }
      const info = buf && identifyInstaller(buf, src.path);
      fails.push(info ? installerMessage(info, basename(src.path)) : `${src.path}: ${e.message}`);
    }
  }
  return { game: null, file: null, fails };
}

// Files beside the game for extensions that open them by name
// (KCMCI, KCINI, kcfile, lists; the browser does the same in app.js
// attachExternalFiles): the files of the game's folder, the C:\GAME folder
// of the runtime's virtual file system
const installerFiles = new WeakMap(); // game -> { file, sources } (loadGameFile)
export async function attachExternalFiles(gd, file) {
  const dir = dirname(file);
  gd.externalFiles = new Map();
  let names = [];
  const onDisk = !!(await stat(file).catch(() => null));
  try { if (!onDisk) throw new Error('installer'); names = await readdir(dir, { recursive: true }); } catch { // inside an archive/installer: its files
    const inst = installerFiles.get(gd);
    const prefix = `${dirname(inst?.file ?? file)}/`;
    for (const s of inst?.sources || []) {
      if (!s.path.startsWith(prefix) || s.size > 16 << 20) continue;
      try { gd.externalFiles.set(s.path.slice(prefix.length), await s.read()); } catch { /* unreadable */ }
    }
    return;
  }
  let total = 0;
  for (const f of names) {
    if (total > 96 << 20) break;
    const st = await stat(join(dir, f)).catch(() => null);
    if (st?.isFile() && st.size <= 16 << 20) {
      gd.externalFiles.set(f, new Uint8Array(await readFile(join(dir, f))));
      total += st.size;
    }
  }
}

// Click points the current frame's events react to: MouseClickedInZone
// zones and ObjectClicked / MouseOnObject objects, skipping groups that end
// the application. Rotates so repeated calls try different targets.
export function clickTargets(rt) {
  const ev = rt.events;
  if (!ev) return [];
  const quits = (g) => g.actions.some((a) => a.name === 'EndApplication');
  const out = [];
  for (const e of ev.conditionsByName.get('MouseClickedInZone') || []) {
    const z = e.params[1]?.value;
    if (z && !quits(e.group)) out.push([(z.x1 + z.x2) / 2, (z.y1 + z.y2) / 2]);
  }
  for (const e of ev.conditionsByName.get('MouseClicked') || []) {
    if (!quits(e.group) && (e.params[0]?.value?.button ?? 0) === 0) {
      out.push([rt.frameState.width / 2, rt.frameState.height / 2]);
      break;
    }
  }
  for (const name of ['ObjectClicked', 'MouseOnObject']) {
    for (const e of ev.conditionsByName.get(name) || []) {
      if (quits(e.group)) continue;
      const oi = name === 'ObjectClicked' ? (e.params[1]?.value?.objectInfo ?? e.objectInfo) : e.params[0]?.value?.objectInfo;
      for (const inst of ev.allOfHandle(oi ?? -1)) {
        if (inst.visible) out.push(ev.clickPoint(inst));
      }
    }
  }
  if (rt.question) {
    for (const a of rt.question.answers) out.push([(a.box[0] + a.box[2]) / 2, (a.box[1] + a.box[3]) / 2]);
  }
  rt._clickRot = ((rt._clickRot ?? -1) + 1) % Math.max(1, out.length);
  return out.slice(rt._clickRot).concat(out.slice(0, rt._clickRot));
}

// Auto driver resembling tools/browser-sweep.mjs (menus first, then keys).
export function autoSteps(seconds) {
  const steps = [];
  let t = 1.3;
  const tap = (key, hold = 0.09) => { steps.push({ t, key, hold }); t += hold + 0.12; };
  steps.push({ t, clickTargets: 1 }); t += 0.6;
  steps.push({ t, clickObjects: 6 }); t += 1.8;
  tap('Enter'); tap('Space');
  while (t < seconds) {
    for (const k of ['Right', 'Left', 'Up', 'Down']) tap(k, 0.5);
    tap('Ctrl'); tap('Shift'); tap('Space'); tap('Ctrl', 0.4); tap('Shift', 0.4);
    for (const k of ['A', 'S', 'D', 'W', 'Z', 'X', 'Y', 'N', 'J', '1']) tap(k);
    tap('Enter');
    steps.push({ t, clickTargets: 1 }); t += 0.6;
    steps.push({ t, clickObjects: 8 }); t += 2.4;
    tap('Right', 0.9); tap('Space'); tap('Left', 0.9); tap('Up', 0.3); tap('Enter'); tap('Space');
  }
  return steps;
}

// Ausdruck aus einem Szenario (Seitenkontext des Browser-Sweeps) als Funktion
function pageExpr(src) {
  return new Function(`return (${src});`);
}

export function runHeadless(game, {
  frame = 0, seconds = 20, steps = [], watch = [], groups = false, log = () => {},
  onTick = null, // (rt) => void after every tick (debug drivers)
} = {}) {
  telemetry.reset();
  const input = new FakeInput();
  const audio = new FakeAudio();
  const rt = new RuntimeCore(game, { input, audio, log });
  telemetry.runtime = rt;
  globalThis.__knp = telemetry; // für "until"-Ausdrücke der Szenarien
  const frames = [];
  const origStart = rt.startFrame.bind(rt);
  rt.startFrame = (i) => {
    frames.push({ t: +(rt.globalTime ?? 0).toFixed(2), index: i, name: game.frames[i]?.name });
    return origStart(i);
  };
  rt.globalTime = 0;
  rt.startFrame(frame);
  const dt = 1 / rt.frameRate;
  const pending = [...steps].sort((a, b) => a.t - b.t);
  const releases = [];
  const tracks = [];
  const watchLog = [];
  const groupFires = new Map();
  const assertFailures = [];
  let lastWatch = -1;
  while (rt.globalTime < seconds && rt.running && !rt.ended) {
    const now = rt.globalTime;
    while (pending.length && pending[0].t <= now) {
      const s = pending.shift();
      if (s.key) {
        const vk = KEY_VK[s.key] ?? s.key;
        input.press(vk);
        // "until": Seitenausdruck (wie expect.js, __knp = Telemetrie);
        // die Taste bleibt bis dahin gedrückt, höchstens "hold" Sekunden
        releases.push({ t: now + (s.hold ?? 0.09), vk, until: s.until ? pageExpr(s.until) : null });
      } else if (s.track) {
        tracks.push(s.track);
      } else if (s.move) {
        input.mouseX = s.move[0];
        input.mouseY = s.move[1];
      } else if (s.click) {
        input.click(s.click[0], s.click[1]);
      } else if (s.clickObject !== undefined || s.clickObjects) {
        const objs = rt.frameState.allActive().filter((o) => o.visible
          && (s.clickObjects || (o.item.name || '').includes(s.clickObject)));
        const list = s.clickObjects ? objs.slice(0, s.clickObjects) : objs.slice(0, 1);
        list.forEach((o, i) => pending.push({ t: now + 0.3 * (i + 1), click: rt.events?.clickPoint?.(o) ?? [(o.x1 + o.x2) / 2, (o.y1 + o.y2) / 2] }));
        pending.sort((a, b) => a.t - b.t);
      } else if (s.clickTargets) {
        // auto driver: click zones/objects the event table reacts to
        const targets = clickTargets(rt);
        targets.slice(0, s.clickTargets).forEach((p, i) => pending.push({ t: now + 0.3 * (i + 1), click: p }));
        pending.sort((a, b) => a.t - b.t);
      } else if (s.assert) {
        let ok = false;
        try { ok = !!pageExpr(s.assert)(); } catch { ok = false; }
        if (!ok) assertFailures.push(`t=${s.t}: ${s.assert}`);
      } else if (s.answer !== undefined) {
        rt.events?.answerQuestion?.(s.answer);
      }
    }
    for (let i = tracks.length - 1; i >= 0; i--) {
      // steer an object toward another one with two keys (see browser sweep)
      const tr = tracks[i];
      const [minus, plus] = (tr.keys || (tr.axis === 'y' ? ['Up', 'Down'] : ['Left', 'Right'])).map((k) => KEY_VK[k]);
      input.release(minus); input.release(plus);
      if (now >= tr.until) { tracks.splice(i, 1); continue; }
      const f = (n) => rt.frameState.allActive().find((o) => (o.item.name || '') === n);
      const a = f(tr.obj); const b = f(tr.target);
      const ax = tr.axis === 'y' ? 'y' : 'x';
      if (a && b && Math.abs(b[ax] - a[ax]) > (tr.dead ?? 6)) input.press(b[ax] < a[ax] ? minus : plus);
    }
    for (let i = releases.length - 1; i >= 0; i--) {
      let stop = releases[i].t <= now;
      if (!stop && releases[i].until) { try { stop = !!releases[i].until(); } catch { /* noch nicht */ } }
      if (stop) { input.release(releases[i].vk); releases.splice(i, 1); }
    }
    const fi = rt.frameIndex;
    rt.safeTick();
    onTick?.(rt);
    if (groups && rt.events && fi === rt.frameIndex) {
      for (const g of rt.events.groups) {
        if (g.fired) {
          const k = `F${fi + 1} #${g.index + 1}`;
          groupFires.set(k, (groupFires.get(k) ?? 0) + g.fired);
          g.fired = 0;
        }
      }
    }
    rt.globalTime = (rt.globalTicks ?? 0) * dt; // ganzzahlig wie im Browser (scheduleInput)
    if (watch.length && Math.floor(rt.globalTime * 2) !== lastWatch) {
      lastWatch = Math.floor(rt.globalTime * 2);
      const parts = [];
      for (const inst of rt.frameState?.allActive() || []) {
        if (watch.some((w) => (w.endsWith('$') ? (inst.item.name || '') === w.slice(0, -1) : (inst.item.name || '').includes(w)))) {
          parts.push(`${inst.item.name}@${Math.round(inst.x)},${Math.round(inst.y)}${inst.visible ? '' : '(h)'}${inst.counterValue !== undefined ? `=${inst.counterValue}` : ''}`);
        }
      }
      watchLog.push(`${rt.globalTime.toFixed(1)}s F${rt.frameIndex + 1}: ${parts.join(' ')}`);
    }
  }
  return {
    rt,
    frames,
    ended: rt.ended ? telemetry.endReason : null,
    players: rt.players.map((p) => ({ score: p.score, lives: p.lives })),
    missing: Object.keys(telemetry.missing),
    errors: Object.values(telemetry.errors).map((e) => `${e.where}: ${e.message} x${e.count}`),
    samples: audio.samples,
    musicNames: audio.musicNames,
    watchLog,
    groupFires,
    assertFailures,
  };
}

// ------------------------------------------------------------------ CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = { frame: 0, seconds: 20, auto: false, script: null, watch: [], groups: false, quiet: false };
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--frame') opt.frame = +args[++i] - 1;
    else if (a === '--seconds') opt.seconds = +args[++i];
    else if (a === '--auto') opt.auto = true;
    else if (a === '--script') opt.script = args[++i];
    else if (a === '--watch') opt.watch = args[++i].split(',');
    else if (a === '--groups') opt.groups = true;
    else if (a === '--quiet') opt.quiet = true;
    else files.push(a);
  }
  for (const arg of files) {
    // a folder: candidates in order of reliability, the next one when
    // loading fails (test/gamepick.mjs, like the browser sweep)
    const { game, file, fails } = await loadGameFile(arg);
    for (const m of fails) console.log(`   ${game ? 'übersprungen' : 'Fehler'}: ${m}`);
    if (!game) { console.log(`== ${arg}: nicht ladbar`); continue; }
    await attachExternalFiles(game, file);
    let steps = [];
    let frame = opt.frame;
    if (opt.script) {
      const sc = JSON.parse(await readFile(opt.script, 'utf8'));
      steps = sc.steps || [];
      if (sc.frame && !args.includes('--frame')) frame = sc.frame - 1;
      if (sc.lang) setLang(sc.lang); // interface language (message box buttons)
      if (sc.seed !== undefined) {
        // reproducible random numbers like index.html?seed=N (mulberry32)
        let seed = sc.seed | 0;
        Math.random = () => {
          seed = (seed + 0x6d2b79f5) | 0;
          let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
          t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
    }
    if (opt.auto) steps = steps.concat(autoSteps(opt.seconds));
    const r = runHeadless(game, { frame, seconds: opt.seconds, steps, watch: opt.watch, groups: opt.groups });
    const name = (await stat(arg)).isDirectory() ? file.split('/').at(-2) : basename(file);
    const seen = new Set(r.frames.map((f) => f.index));
    console.log(`== ${name}: frames ${seen.size}/${game.frames.length}  ${r.frames.map((f) => `${f.t}s:F${f.index + 1}`).join(' ')}`);
    if (r.ended) console.log(`   ended: ${r.ended}`);
    console.log(`   players: ${JSON.stringify(r.players.slice(0, 2))} samples=${r.samples}${r.musicNames.length ? ` music=${r.musicNames.slice(0, 6).join(",")}` : ""}`);
    if (r.missing.length) console.log(`   missing: ${r.missing.join(', ')}`);
    if (r.errors.length) console.log(`   errors: ${r.errors.slice(0, 8).join(' | ')}`);
    if (!opt.quiet) for (const l of r.watchLog) console.log(`   ${l}`);
    for (const f of r.assertFailures || []) console.log(`   ASSERT FEHLER ${f}`);
    if (opt.groups) console.log(`   groups: ${[...r.groupFires].map(([k, v]) => `${k}:${v}`).join(' ')}`);
  }
}
