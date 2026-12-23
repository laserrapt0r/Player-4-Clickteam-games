// Browser entry point: collect game files (zip, folder, single exe/mfa/ccn),
// pick the game, parse it, show frames, run the runtime; player UI
// (pause, restart, sound, scaling, fullscreen).

import { readZip } from './zip.js';
import { openExe } from './format/exe.js';
import { ByteReader } from './format/bytereader.js';
import { GameData } from './format/gamedata.js';
import { LOADERS } from './format/loaders/index.js';
import { loadOldGame, oldFormatKind } from './format/oldgame.js';
import { expandInstallers, sfxEntries, knpBanksFor, knpGamFor } from './format/knpload.js';
import { identifyInstaller, installerMessage } from './format/installers.js';
import { telemetry } from './runtime/telemetry.js';
import { windowSize, drawFrameStill, computeView } from './runtime/render.js';
import { t, getLang, setLang, onLangChange, applyDom, errText, APP_NAME } from './i18n.js';
import { formatControls } from './runtime/controls-info.js';

const $ = (sel) => document.querySelector(sel);
const logEl = $('#log');
const canvas = $('#stage');
const wrap = $('#stage-wrap');

// msg: string or () => string (rendered again when the language changes)
function log(msg, cls = '') {
  const line = document.createElement('div');
  if (cls) line.className = cls;
  if (typeof msg === 'function') { line._text = msg; msg = msg(); }
  line.textContent = msg;
  telemetry.log(cls ? `[${cls}] ${msg}` : msg);
  logEl.appendChild(line);
  while (logEl.childNodes.length > 500) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

// ------------------------------------------------------------ settings

const settings = { scale: 'int', muted: false };
try {
  Object.assign(settings, JSON.parse(localStorage.getItem('knp-player') || '{}'));
} catch { /* private mode etc. */ }
function saveSettings() {
  try { localStorage.setItem('knp-player', JSON.stringify(settings)); } catch { /* ignore */ }
}

// ------------------------------------------------------------- messages

// text: string or () => string (follows a language change while shown)
let messageText = null;
function showMessage(text, kind = 'err') {
  const m = $('#message');
  m.className = kind === 'info' ? 'info' : '';
  messageText = typeof text === 'function' ? text : null;
  const s = messageText ? messageText() : text;
  m.querySelector('span').textContent = s;
  m.style.display = s ? 'block' : 'none';
  if (s && kind !== 'info') log(messageText || s, 'err');
}
$('#message button').addEventListener('click', () => showMessage(''));

// user message for a load error, as () => string in the current language
const friendlyError = (e, name) => () => friendlyText(e, name);
function friendlyText(e, name) {
  if (e?.render) return e.render();
  const m = errText(e);
  if (e?.userMessage) return m;
  if (/missing MZ|not an executable/.test(m)) return t('err.notExe', { name });
  if (/PAME\/PAMU game data not found|no sections|PackData|missing PE/.test(m)) return t('err.noGameData', { name });
  if (/unknown magic|unknown chunk flag/.test(m)) return t('err.unknownFormat', { name, detail: m });
  if (/end-of-central-directory|bad central directory|bad local header/.test(m)) return t('err.badZip', { name });
  if (/unsupported compression method/.test(m)) return t('err.zipMethod', { name });
  if (/encrypted/.test(m)) return t('err.zipEncrypted', { name });
  if (/^(tgf|mmf1|knp|lha):/.test(m)) return t('err.named', { name, detail: m.replace(/^(tgf|mmf1|knp|lha): /, '') });
  if (/^Installer:/.test(m)) return m;
  if (/^mfa:/.test(m)) return t('err.mfa', { name, detail: m });
  if (/inflate|zlib/i.test(m)) return t('err.corrupt', { name, detail: m });
  return t('err.load', { name, detail: m });
}

// --------------------------------------------------------- file sources
// A source is { path, size, read(): Promise<Uint8Array> }.

const fileSource = (f, path = f.webkitRelativePath || f.name) => ({
  path, size: f.size, read: async () => new Uint8Array(await f.arrayBuffer()),
});

function baseName(p) { return p.split('/').filter(Boolean).pop() || p; }
function dirName(p) { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); }

// Replace zip sources by their entries (also zips inside zips, 2 levels).
async function expandZips(sources, depth = 0) {
  const out = [];
  for (const s of sources) {
    if (!/\.zip$/i.test(s.path) || depth > 2) { out.push(s); continue; }
    let zip;
    try {
      zip = readZip(await s.read());
    } catch (e) {
      showMessage(friendlyError(e, baseName(s.path)));
      continue;
    }
    log(() => t('log.zip', { name: baseName(s.path), n: zip.entries.length }));
    const inner = [];
    for (const entry of zip.entries) {
      if (/\/$/.test(entry.name) || /(^|\/)__MACOSX\//.test(entry.name)) continue;
      inner.push({
        path: `${s.path}/${entry.name.replace(/\\/g, '/')}`,
        size: entry.uncompressedSize,
        read: async () => zip.extract(entry),
      });
    }
    out.push(...await expandZips(inner, depth + 1));
  }
  return out;
}

const SKIP_EXE = /^(setup|install|instal|unins|uninst|uninstall|config|readme|dxsetup|vcredist|directx|autorun|update|patch)/i;

// Group candidate files into games: per directory, every game .exe/.ccn is
// a game (MFA in the same folder becomes its fallback); folders with only
// MFAs list those.
function findGames(sources) {
  const dirs = new Map();
  for (const s of sources) {
    if (!/\.(exe|ccn|scr|mfa|gam|cca)$/i.test(s.path)) continue;
    const d = dirName(s.path);
    if (!dirs.has(d)) dirs.set(d, []);
    dirs.get(d).push(s);
  }
  const games = [];
  for (const [d, files] of dirs) {
    // (.scr: a screen saver built with Click & Create / MMF, same runtime as an .exe)
    const exes = files.filter((f) => /\.(exe|ccn|scr)$/i.test(f.path) && !SKIP_EXE.test(baseName(f.path)))
      .sort((a, b) => b.size - a.size);
    const mfas = files.filter((f) => /\.mfa$/i.test(f.path));
    const folder = baseName(d) || '';
    const stem = (p) => baseName(p).replace(/\.[^.]+$/, '').toLowerCase();
    // TGF/CnC/MMF Express: the .exe is only a runtime, the game is the
    // .gam/.cca beside it (MMF 1.x: the .cca is the editor file). Data
    // files with a same-stem exe become that exe's fallback, the others
    // are games of their own.
    const datas = files.filter((f) => /\.(gam|cca)$/i.test(f.path));
    const paired = new Set();
    for (const f of datas) {
      if (exes.some((e) => stem(e.path) === stem(f.path)) || (exes.length === 1 && datas.length === 1)) paired.add(f);
    }
    for (const f of datas) {
      if (!paired.has(f)) games.push({ title: datas.length === 1 && !exes.length && folder ? folder : baseName(f.path), primary: f, alts: [] });
    }
    if (exes.length) {
      for (const exe of exes) {
        const alts = datas.filter((f) => paired.has(f) && (stem(f.path) === stem(exe.path) || exes.length === 1));
        for (const m of mfas.filter((m) => stem(m.path) === stem(exe.path))) alts.push(m);
        if (exes.length === 1) for (const m of mfas) if (!alts.includes(m)) alts.push(m);
        games.push({
          title: exes.length === 1 && folder ? folder : baseName(exe.path),
          primary: exe, alts,
        });
      }
    } else {
      for (const m of mfas) {
        games.push({ title: mfas.length === 1 && folder ? folder : baseName(m.path), primary: m, alts: [] });
      }
    }
  }
  games.sort((a, b) => a.title.localeCompare(b.title, 'de'));
  return games;
}

let gameList = [];
let currentEntry = null; // game list entry of the loaded game (frame list heading)
let currentSources = []; // every file of the current selection (bank/.gam lookup)
let currentGameSrc = null; // source of the loaded game (ExecuteFixedProgram)

// "Programm starten" (RuntimeCore.executeProgram) mit einem Spiel aus dem
// Spielordner: dieses laden und starten (wie ein neuer Prozess)
function launchProgram(rel) {
  const dir = currentGameSrc ? dirName(currentGameSrc.path) : '';
  const want = `${dir ? `${dir}/` : ''}${rel}`.toLowerCase();
  const src = currentSources.find((x) => x.path.toLowerCase() === want);
  if (!src) { log(() => t('log.launchMissing', { file: rel }), 'err'); return; }
  setTimeout(() => { loadGame({ title: baseName(src.path), primary: src, alts: [] }, { autostart: true }); }, 0);
}

// `nested`: called from inside a running load (a self-extracting archive or
// a zip that turned out to hold the game): the single game inside is loaded
// right away as part of that load, not appended to the queue the caller is
// itself waiting in (that queue entry would never get its turn).
async function openSources(sources, { autostart = true, nested = null } = {}) {
  showMessage('');
  if (!sources.length) return false;
  // zips, then installers (setup.bin + .dat: Klik & Play, TGF/CnC)
  const all = await expandInstallers(await expandZips(sources), (m) => log(m));
  currentSources = all;
  const games = findGames(all);
  gameList = games;
  renderGameList(null);
  if (!games.length) {
    // only installers/helper programs: name the installer type if known
    const helpers = all.filter((s) => /\.exe$/i.test(s.path) && SKIP_EXE.test(baseName(s.path)) && !/^unins/i.test(baseName(s.path)))
      .sort((a, b) => b.size - a.size);
    for (const h of helpers) {
      let info = null;
      let buf = null;
      try { buf = await h.read(); } catch { /* unreadable */ }
      // a self-extracting installer the player can unpack (Setup Factory, PKZIP/LHA)
      let inner = null;
      if (buf && !h.fromSfx) {
        try { inner = sfxEntries(buf, h.path); } catch (e) { log(`${baseName(h.path)}: ${e.message}`, 'err'); }
      }
      if (inner?.length) {
        log(() => t('log.sfxUnpacked', { name: baseName(h.path), n: inner.length }));
        return openSources(inner.map((s) => ({ ...s, fromSfx: true })), { autostart, nested });
      }
      try { info = buf && identifyInstaller(buf, h.path); } catch { /* unreadable */ }
      if (info) {
        showMessage(() => installerMessage(info, baseName(h.path)));
        telemetry.loadError = installerMessage(info, baseName(h.path));
        return false;
      }
    }
    const one = sources.length === 1 ? baseName(sources[0].path) : null;
    const none = () => (one ? t('err.noGameIn', { name: one }) : t('err.noGameSel'));
    // (an error shown while unpacking, e.g. a broken zip, stays)
    if (!$('#message').textContent || $('#message').style.display === 'none') showMessage(none);
    telemetry.loadError = none();
    return false;
  }
  if (games.length === 1) {
    if (nested) { renderGameList(games[0]); return loadGameNow(games[0], { autostart, gen: nested.gen }); }
    return loadGame(games[0], { autostart });
  }
  showMessage(() => t('msg.pickGame', { n: games.length }), 'info');
  document.body.classList.remove('no-sidebar');
  return false;
}

function renderGameList(active) {
  const box = $('#gamelist');
  box.innerHTML = '';
  $('#gamelist-wrap').style.display = gameList.length > 1 ? '' : 'none';
  for (const g of gameList) {
    const div = document.createElement('div');
    div.className = 'entry' + (g === active ? ' active' : '');
    div.textContent = g.title;
    div.title = g.primary.path;
    div.onclick = () => { showMessage(''); loadGame(g, { autostart: true }); };
    box.appendChild(div);
  }
  keepRows(box);
}

// a scrolling list keeps up to 4 rows when the sidebar runs out of height
function keepRows(box) {
  const n = box.children.length;
  box.style.minHeight = `${Math.min(n, 4) * (box.firstElementChild?.offsetHeight || 29)}px`;
}

// Game list clicks load one after another; a load that is overtaken by a
// newer click before its turn is skipped (no interleaved setGame/play).
let loadQueue = Promise.resolve();
let loadGen = 0;
function loadGame(g, opts) {
  const gen = ++loadGen;
  renderGameList(g);
  const run = loadQueue.then(() => (gen === loadGen ? loadGameNow(g, { ...opts, gen }) : false));
  loadQueue = run.catch(() => false);
  return run;
}

// gen: the load generation this call belongs to (null: test hook, never
// overtaken). A load that a newer click has overtaken while it was reading
// or parsing stops quietly: it neither starts its game nor reports errors.
async function loadGameNow(g, { autostart = true, gen = null } = {}) {
  const tries = [g.primary, ...g.alts];
  const overtaken = () => gen !== null && gen !== loadGen;
  let lastError = null;
  for (const src of tries) {
    let buf;
    try {
      buf = await src.read();
    } catch (e) {
      lastError = friendlyError(e, baseName(src.path));
      continue;
    }
    if (overtaken()) return false;
    currentEntry = g;
    const nestedLoad = { gen, loaded: false };
    const ok = await loadBuffer(baseName(src.path), buf, { silentError: src !== tries[tries.length - 1], src, nested: nestedLoad });
    if (overtaken()) return false;
    if (ok) {
      // (a game found inside an archive has set its own entry and source)
      if (!nestedLoad.loaded) currentGameSrc = src;
      if (src !== g.primary) log(() => t('log.altUsed', { a: baseName(g.primary.path), b: baseName(src.path) }));
      if (autostart) await play(0);
      return true;
    }
    lastError = loadErrorText;
  }
  if (lastError) showMessage(lastError);
  return false;
}

// ---------------------------------------------------------------- parse

let game = null;        // parsed GameData
let currentFrame = -1;
let runtime = null;     // active Runtime instance
let loadErrorText = null; // () => string of the last load error

async function loadBuffer(name, buf, { silentError = false, src = null, nested = { gen: null, loaded: false } } = {}) {
  logEl.textContent = '';
  telemetry.reset();
  stopRuntime();
  game = null;
  loadErrorText = null;
  log(() => t('log.loading', { name, mb: (buf.length / 1024 / 1024).toFixed(1) }));
  try {
    if (/\.zip$/i.test(name)) {
      const ok = await openSources([{ path: name, size: buf.length, read: async () => buf }], { autostart: false, nested });
      nested.loaded = ok;
      return ok;
    } else if (/\.mfa$/i.test(name)) {
      await loadMfa(buf);
    } else {
      try {
        await loadExe(buf, src);
      } catch (e) {
        // self-extracting archive (PKZIP/LHA stub, e.g. a packed installer)
        const inner = sfxEntries(buf, src?.path || name);
        if (!inner) {
          // an installer type the player cannot unpack: say so plainly
          const info = identifyInstaller(buf, src?.path || name);
          if (info) throw Object.assign(new Error(installerMessage(info, name)), { userMessage: true, render: () => installerMessage(info, name) });
          throw e;
        }
        log(() => t('log.sfx', { name, n: inner.length }));
        const ok = await openSources(inner, { autostart: false, nested });
        nested.loaded = ok;
        return ok;
      }
    }
  } catch (e) {
    const msg = friendlyError(e, name);
    if (silentError) log(msg, 'err'); else showMessage(msg);
    loadErrorText = msg;
    telemetry.loadError = msg();
    telemetry.error('load', e);
    return false;
  }
  if (game) {
    telemetry.game = {
      name: game.name, file: name, frames: game.frames.length,
      frameNames: game.frames.map((f) => f.name), build: game.productBuild, frameRate: game.header?.frameRate ?? null,
      extensions: (game.extensions || []).filter(Boolean).map((e) => e.name),
    };
    telemetry.loaded = true;
  }
  return !!game;
}

// Files beside the game that extensions open by name at run time (KCMCI
// "play x.mid", KCINI, kcfile, KCLIST/KCCOMBO file lists, KCEDIT): every
// file of the game's folder (and subfolders), loaded up front into
// game.externalFiles (relative path -> bytes), the C:\GAME folder of the
// runtime's virtual file system (src/runtime/vfs.js).
// Ältere Produkte (klein) bekommen den Ordner immer (Unteranwendungen,
// "Programm starten"), Fusion-Spiele bei Datei-Erweiterungen bzw.
// Unteranwendungs-Objekten.
const EXTERNAL_FILE_EXTENSIONS = new Set(['kcmci', 'kcini', 'gfini', 'kcfile', 'kclist', 'kccombo', 'kcedit',
  'cragedit', 'iniplus', 'kcpict', 'kcvfw', 'kcprint']);
async function attachExternalFiles(gd, src) {
  const wanted = !!gd.isOld || [...(gd.frameItems?.values?.() || [])].some((it) => it?.objectType === 9)
    || (gd.extensions || []).some((e) => e && EXTERNAL_FILE_EXTENSIONS.has(String(e.name).toLowerCase()));
  if (!wanted || !src) return;
  const dir = dirName(src.path);
  const files = new Map();
  let total = 0;
  for (const s of currentSources) {
    if (dir && !s.path.startsWith(`${dir}/`)) continue;
    if (s.size > 16 << 20 || total > 96 << 20) continue;
    try {
      const data = await s.read();
      files.set(dir ? s.path.slice(dir.length + 1) : s.path, data);
      total += data.length;
    } catch { /* unreadable: skipped */ }
  }
  gd.externalFiles = files;
  log(() => t('log.externalFiles', { list: files.size ? [...files.keys()].slice(0, 12).join(', ') + (files.size > 12 ? ` … (${files.size})` : '') : t('log.none') }));
}

async function loadExe(buf, src = null) {
  const t0 = performance.now();
  let reader;
  let old = oldFormatKind(buf);
  let opts = {};
  if (old === 'knp-runtime' && src) {
    // Klik & Play runtime: the game is the .gam beside it
    const gam = knpGamFor(src.path, currentSources);
    if (gam) {
      const exe = baseName(src.path), gamName = baseName(gam.path);
      log(() => t('log.knpRuntime', { exe, gam: gamName }));
      buf = await gam.read();
      src = gam;
      old = oldFormatKind(buf);
    }
  }
  if (old === 'knp') {
    const banks = src ? await knpBanksFor(src.path, currentSources) : {};
    const have = Object.entries(banks).filter(([, v]) => v).map(([k]) => k);
    log(() => t('log.knpBanks', { list: have.length ? have.join(', ') : t('log.noneFound') }));
    opts = { banks, name: src ? baseName(src.path).replace(/\.[^.]*$/, '') : '' };
  }
  if (old) {
    const gd = loadOldGame(buf, old, opts);
    const ms = (performance.now() - t0).toFixed(0);
    log(() => t('log.parsed', { ms, name: gd.name, kind: gd.oldFormat.label }));
    logStats(gd);
    for (const w of gd.warnings || []) log(() => t('log.note', { text: w }));
    await attachExternalFiles(gd, src);
    setGame(gd);
    return;
  }
  const magic = String.fromCharCode(buf[0], buf[1], buf[2], buf[3]);
  if (magic === 'PAME' || magic === 'PAMU') reader = new ByteReader(buf); // bare .ccn/.dat game data
  else reader = openExe(buf).reader;
  const gd = new GameData();
  gd.read(reader, { loaders: LOADERS });
  if (!gd.frames.length) throw new Error(t('err.noFrames'));
  const ms = (performance.now() - t0).toFixed(0);
  log(() => t('log.parsed', { ms, name: gd.name, kind: `Build ${gd.productBuild}` }));
  logStats(gd);
  await attachExternalFiles(gd, src);
  setGame(gd);
}

function logStats(gd) {
  log(() => t('log.stats', { frames: gd.frames.length, objects: gd.frameItems.size, images: gd.images.size, sounds: gd.sounds.length, music: gd.music.length }));
}

async function loadMfa(buf) {
  const { adaptMfa } = await import('./format/mfa-adapter.js');
  const gd = adaptMfa(buf);
  log(() => t('log.mfaParsed', { name: gd.name, n: gd.frames.length }));
  log(() => t('log.mfaPartial'));
  setGame(gd);
}

function setGame(gd) {
  game = gd;
  stopRuntime();
  const win = windowSize(gd, gd.frames[0]);
  canvas.width = win.width;
  canvas.height = win.height;
  canvas.style.display = 'block';
  $('#placeholder').style.display = 'none';
  $('#title').textContent = gd.name || '';
  setPageTitle();
  renderGameInfo();
  $('#frames-title').style.display = '';
  const list = $('#framelist');
  list.innerHTML = '';
  gd.frames.forEach((f, i) => {
    const div = document.createElement('div');
    div.className = 'entry';
    div.onclick = () => selectFrame(i);
    list.appendChild(div);
  });
  renderFrameNames();
  keepRows(list);
  fitCanvas();
  if (gd.frames.length) selectFrame(0);
  updateUi();
}

// page title: game name + app name (a title set by the game itself, e.g.
// via kcwctrl, is kept on a language change)
let pageTitle = APP_NAME;
function setPageTitle(force = true) {
  if (!force && document.title !== pageTitle) return;
  pageTitle = game ? `${game.name || t('info.game')} – ${APP_NAME}` : APP_NAME;
  document.title = pageTitle;
}

function renderGameInfo() {
  const gd = game;
  if (!gd) return;
  const h = gd.header || {};
  const win = windowSize(gd, gd.frames[0]);
  $('#gameinfo').innerHTML = `
    <b>${esc(gd.name || t('info.untitled'))}</b><br>
    ${gd.author ? `${esc(t('info.by', { author: gd.author }))}<br>` : ''}
    ${esc(t('info.window', { w: win.width, h: win.height, fps: h.frameRate || '?' }))}<br>
    ${esc(t('info.counts', { frames: gd.frames.length, objects: gd.frameItems?.size ?? 0 }))}
  `;
}

function renderFrameNames() {
  if (!game) return;
  // in a collection the heading names the game the frames belong to
  const title = currentEntry && gameList.includes(currentEntry) && gameList.length > 1
    ? t('ui.framesOf', { game: currentEntry.title }) : t('ui.frames');
  $('#frames-title').textContent = title;
  $('#frames-title').title = title;
  document.querySelectorAll('#framelist .entry').forEach((div, i) => {
    const f = game.frames[i];
    if (f) div.textContent = `${i + 1}. ${f.name || t('info.unnamedFrame')}`;
  });
}

function markFrame(i) {
  document.querySelectorAll('#framelist .entry').forEach((el, j) => {
    const was = el.classList.contains('active');
    el.classList.toggle('active', j === i);
    if (j === i && !was) el.scrollIntoView?.({ block: 'nearest' });
  });
}

function selectFrame(i) {
  currentFrame = i;
  stopRuntime();
  markFrame(i);
  try {
    drawFrameStill(canvas.getContext('2d'), game, game.frames[i]);
  } catch (e) {
    log(() => t('log.preview', { detail: errText(e) }), 'err');
  }
  updateUi();
}

// ------------------------------------------------------------- runtime

// Every play()/stopRuntime() bumps this: a play() that resumes after its
// await while a newer one (double click, fast game switch) has started must
// not create a second Runtime, which would keep ticking and drawing on the
// shared canvas next to the current one (flicker between two games/frames).
let playGen = 0;

async function play(frame = currentFrame) {
  if (!game || frame < 0) return;
  stopRuntime();
  // a (re)start is for playing: the key overview closes, or the new runtime
  // would run behind it
  setControlsOpen(false);
  const gen = ++playGen;
  currentFrame = frame;
  markFrame(frame);
  wrap.classList.remove('paused');
  try {
    const { Runtime } = await import('./runtime/runtime.js');
    if (gen !== playGen) return;
    const win = windowSize(game, game.frames[0]);
    if (canvas.width !== win.width || canvas.height !== win.height) {
      canvas.width = win.width; // kcwctrl may have resized the window
      canvas.height = win.height;
      fitCanvas();
    }
    runtime = new Runtime(game, canvas, { log });
    runtime.onResize = fitCanvas;
    runtime.onMenuChange = fitCanvas;
    runtime.onFullscreen = toggleFullscreen;
    runtime.onExecuteProgram = launchProgram;
    fitCanvas();
    telemetry.runtime = runtime;
    applyMute();
    await runtime.startFrame(frame);
    canvas.focus({ preventScroll: true });
    if (gen === playGen) {
      if (controls.open) blockGameInput(); // opened while the frame started
      syncPause();
    }
  } catch (e) {
    log(() => t('log.runtimeError', { detail: errText(e) }), 'err');
    showMessage(() => t('err.start', { detail: errText(e) }));
    telemetry.error('play', e);
  }
  updateUi();
}

function stopRuntime() {
  playGen++;
  if (runtime) {
    try { runtime.stop(); } catch (e) { telemetry.error('stop', e); }
    runtime = null;
  }
  telemetry.runtime = null;
  pause.user = false;
  wrap.classList.remove('paused');
}

// Three independent reasons hold the game: the pause button (`user`), the
// open key overview (`overlay`) and a hidden tab (`hidden`). The runtime is
// paused while any of them is set, so that closing the overview or coming
// back to the tab never cancels a pause the user asked for (and the other
// way round). A new runtime starts with `user` cleared; play() applies the
// remaining reasons to it.
const pause = { user: false, overlay: false, hidden: false };
const wantPaused = () => pause.user || pause.overlay || pause.hidden;
function isPaused() { return !!runtime?.uiPaused; }

function syncPause() {
  if (!runtime || !runtime.running) return;
  const p = wantPaused();
  if (p !== !!runtime.uiPaused) {
    runtime.setUiPaused?.(p);
    const audio = runtime.audio;
    try {
      // (a restart may close the context while these are still pending:
      // their rejection is not an error)
      if (p) { audio?.pauseAll?.(); audio?.ctx?.suspend?.()?.catch?.(() => {}); }
      else { audio?.ctx?.resume?.()?.catch?.(() => {}); audio?.resumeAll?.(); }
    } catch (e) { telemetry.error('audio-pause', e); }
    if (!p) canvas.focus({ preventScroll: true });
  }
  wrap.classList.toggle('paused', p);
  updateUi();
}

// the pause button
function setPaused(p) {
  if (!runtime || !runtime.running) return;
  pause.user = !!p;
  syncPause();
}

// Sound on/off: prefers Audio.setMuted(); otherwise holds both buses at 0.
function applyMute() {
  const audio = runtime?.audio;
  if (!audio) return;
  if (typeof audio.setMuted === 'function') { audio.setMuted(settings.muted); return; }
  if (audio.sampleBus) audio.sampleBus.gain.value = settings.muted ? 0 : (audio.mainVolume ?? 100) / 100;
  if (audio.musicBus) audio.musicBus.gain.value = settings.muted ? 0 : (audio.musicVolume ?? 100) / 100;
}
setInterval(() => { if (settings.muted) applyMute(); }, 150);

// toolbar button: icon + label (label hidden in narrow windows, index.html)
function setButton(sel, icon, key) {
  const b = $(sel);
  b.querySelector('.ic').textContent = icon;
  b.querySelector('.lbl').textContent = t(key);
}

function updateUi() {
  const has = !!game;
  const live = !!runtime && runtime.running && !runtime.ended;
  $('#btn-play').disabled = !has;
  setButton('#btn-play', '▶', live ? 'ui.replayFrame' : 'ui.play');
  $('#btn-pause').disabled = !live;
  // (the button shows the user's own pause, not the hold of the overview)
  const userPaused = live && pause.user;
  setButton('#btn-pause', userPaused ? '▶' : '⏸', userPaused ? 'ui.resume' : 'ui.pause');
  $('#btn-pause').classList.toggle('on', userPaused);
  $('#btn-restart').disabled = !has;
  $('#btn-keys').disabled = !has;
  $('#btn-keys').classList.toggle('on', controls.open);
  setButton('#btn-sound', settings.muted ? '🔇' : '🔊', settings.muted ? 'ui.soundOff' : 'ui.soundOn');
  $('#btn-sound').classList.toggle('on', settings.muted);
  $('#sel-scale').value = settings.scale;
  $('#sel-lang').value = getLang();
  if (runtime && runtime.frameIndex >= 0 && runtime.frameIndex !== currentFrame) {
    currentFrame = runtime.frameIndex;
    markFrame(currentFrame);
  }
  if (controls.open) {
    blockGameInput();
    if (controls.game !== game || controls.frame !== controlsFrame()) renderControls();
  }
}

// ------------------------------------------------------- controls overlay
// "Tastenbelegung": keys, mouse actions, controls and menu shortcuts of the
// current frame and of the whole game (runtime/controls-info.js). While it
// is open the game pauses and gets no keyboard input; Esc, the button again
// or a click beside the panel closes it.
const controls = { open: false, game: null, frame: -1 };
const controlsFrame = () => (runtime && runtime.frameIndex >= 0 ? runtime.frameIndex : Math.max(0, currentFrame));

function blockGameInput() {
  const input = runtime?.input;
  if (!input || !input.enabled) return;
  input.enabled = false;
  input._releaseAll?.();
  input.pressed?.clear?.();
}

function renderControls() {
  const body = $('#controls .ci-body');
  if (!game) { body.innerHTML = ''; return; }
  const fi = controlsFrame();
  controls.game = game;
  controls.frame = fi;
  let info;
  try {
    info = formatControls(game, fi);
  } catch (e) {
    telemetry.error('controls', e);
    body.innerHTML = `<p>${esc(t('ci.none'))}</p>`;
    return;
  }
  const table = (rows) => {
    let h = '';
    for (const cat of ['keys', 'mouse', 'controls', 'menu']) {
      const list = rows.filter((r) => r.cat === cat);
      if (!list.length) continue;
      h += `<h4>${esc(t(`ci.cat.${cat}`))}</h4><table>${list.map((r) => `<tr><td class="in">${esc(r.input)}</td>`
        + `<td class="fx">${esc(r.effect)}${r.where ? `<small>${esc(r.where)}</small>` : ''}</td></tr>`).join('')}</table>`;
    }
    return h || `<p>${esc(t('ci.none'))}</p>`;
  };
  const f = game.frames[fi];
  const name = `${fi + 1}. ${f?.name || t('info.unnamedFrame')}`;
  const whole = game.frames.length > 1 ? info.game : info.game.filter((r) => r.cat === 'menu');
  body.innerHTML = `<h3 class="ci-frame">${esc(t('ci.thisFrame', { frame: name }))}</h3>${table(info.frame)}`
    + (whole.length || game.frames.length > 1 ? `<h3 class="ci-game">${esc(t('ci.wholeGame'))}</h3>${table(whole)}` : '')
    + `<p class="ci-foot">${info.gamepad ? `${esc(t('ci.gamepad'))}<br>` : ''}${esc(t('ci.note'))}</p>`;
}

function setControlsOpen(open) {
  if (open && !game) return;
  if (open === controls.open) return;
  controls.open = open;
  $('#controls').hidden = !open;
  if (open) {
    renderControls();
    $('#controls .ci-body').scrollTop = 0;
    blockGameInput();
    pause.overlay = true;
  } else {
    if (runtime?.input) runtime.input.enabled = true;
    pause.overlay = false;
    focusGame();
  }
  syncPause();
  updateUi();
}
let lastEnded = false;
setInterval(() => {
  updateUi();
  const ended = !!runtime?.ended;
  if (ended && !lastEnded) showMessage(() => t('msg.ended'), 'info');
  lastEnded = ended;
}, 400);

// -------------------------------------------------------------- display

function fitCanvas() {
  if (!canvas.width || canvas.style.display === 'none') return;
  const fs = document.fullscreenElement === wrap;
  const pad = fs ? 0 : 12;
  const aw = Math.max(1, wrap.clientWidth - pad * 2);
  // Menüleiste des Spiels (widgets.js) über dem Canvas
  const menuH = runtime?.widgets?.menuHeight || 0;
  const ah = Math.max(1, wrap.clientHeight - pad * 2 - menuH);
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.width, h = canvas.height;
  let cssW, cssH;
  const fit = Math.min(aw / w, ah / h);
  if (settings.scale === 'fill') {
    cssW = w * fit; cssH = h * fit;
  } else {
    // integer factor in device pixels -> crisp, evenly sized pixels
    let s = settings.scale === '1' ? 1 : Math.floor(Math.min(aw * dpr / w, ah * dpr / h));
    if (settings.scale === '1') s = Math.max(1, Math.round(dpr));
    if (s < 1 || w * s / dpr > aw + 0.5 || h * s / dpr > ah + 0.5) {
      if (settings.scale === '1') { cssW = w * s / dpr; cssH = h * s / dpr; } // may overflow: crop
      else { cssW = w * fit; cssH = h * fit; } // window smaller than 1:1
    } else {
      cssW = w * s / dpr; cssH = h * s / dpr;
    }
  }
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  // The canvas' corner on whole device pixels: centred in a room with an odd
  // rest it would sit on half a pixel, and browsers resolve that differently
  // (Chrome rounds offsetTop up, Firefox down: menu bar and controls 1 px
  // apart; the scaled picture is snapped each its own way). A margin of
  // twice the missing fraction moves the centred canvas onto the next pixel.
  const snap = (room, size) => { const at = (room - size) / 2; return 2 * (Math.ceil(at * dpr - 1e-6) / dpr - at); };
  canvas.style.marginLeft = `${snap(wrap.clientWidth, cssW)}px`;
  canvas.style.marginTop = `${menuH + snap(wrap.clientHeight, cssH + menuH)}px`;
  runtime?.widgets?.layout();
}
window.addEventListener('resize', fitCanvas);
document.addEventListener('fullscreenchange', () => {
  $('#btn-full').classList.toggle('on', !!document.fullscreenElement);
  fitCanvas();
  canvas.focus({ preventScroll: true });
});
new ResizeObserver(fitCanvas).observe(wrap);

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else (wrap.requestFullscreen || wrap.webkitRequestFullscreen)?.call(wrap)?.catch?.((e) => log(() => t('log.fullscreen', { detail: e.message }), 'err'));
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// --------------------------------------------------------------- wiring

const focusGame = () => { if (runtime) canvas.focus({ preventScroll: true }); };
for (const b of document.querySelectorAll('#toolbar button')) {
  b.addEventListener('mouseup', () => setTimeout(focusGame, 0));
}
$('#btn-play').addEventListener('click', () => play(currentFrame < 0 ? 0 : currentFrame));
$('#btn-pause').addEventListener('click', () => setPaused(!pause.user));
$('#btn-restart').addEventListener('click', () => { showMessage(''); play(0); });
$('#btn-sound').addEventListener('click', () => {
  settings.muted = !settings.muted;
  saveSettings();
  applyMute();
  updateUi();
});
$('#sel-scale').addEventListener('change', (e) => {
  settings.scale = e.target.value;
  saveSettings();
  fitCanvas();
  focusGame();
});
$('#btn-full').addEventListener('click', toggleFullscreen);
$('#btn-keys').addEventListener('click', () => setControlsOpen(!controls.open));
$('#ci-close').addEventListener('click', () => setControlsOpen(false));
$('#controls').addEventListener('click', (e) => { if (e.target === e.currentTarget) setControlsOpen(false); });
// Esc closes the overlay (before the game's own keyboard handler sees it)
window.addEventListener('keydown', (e) => {
  if (!controls.open || e.key !== 'Escape') return;
  e.preventDefault();
  e.stopImmediatePropagation();
  setControlsOpen(false);
}, true);
$('#sel-lang').addEventListener('change', (e) => { setLang(e.target.value, { persist: true }); focusGame(); });
$('#btn-side').addEventListener('click', () => { document.body.classList.toggle('no-sidebar'); fitCanvas(); });
$('#btn-log').addEventListener('click', () => { document.body.classList.toggle('no-log'); fitCanvas(); });
canvas.addEventListener('mousedown', () => canvas.focus({ preventScroll: true }));
canvas.addEventListener('dblclick', (e) => { if (!runtime) e.preventDefault(); });

// file pickers
$('#btn-file').addEventListener('click', () => $('#fileinput').click());
$('#btn-dir').addEventListener('click', () => $('#dirinput').click());
$('#fileinput').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  openSources(files.map((f) => fileSource(f, f.name)));
});
$('#dirinput').addEventListener('change', (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  openSources(files.map((f) => fileSource(f)));
});

// drag & drop (files and whole folders) anywhere on the page
async function entriesToSources(entries) {
  const out = [];
  const walk = async (entry, prefix) => {
    if (!entry) return;
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej)).catch(() => null);
      if (file) out.push(fileSource(file, prefix + entry.name));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise((res) => reader.readEntries(res, () => res([])));
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      } while (batch.length);
    }
  };
  for (const e of entries) await walk(e, '');
  return out;
}

let dragDepth = 0;
document.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; $('#dropzone').classList.add('hover'); });
document.addEventListener('dragover', (e) => { e.preventDefault(); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#dropzone').classList.remove('hover'); } });
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#dropzone').classList.remove('hover');
  const items = [...(e.dataTransfer.items || [])];
  const entries = items.map((it) => it.webkitGetAsEntry?.()).filter(Boolean);
  let sources;
  if (entries.length) sources = await entriesToSources(entries);
  else sources = [...e.dataTransfer.files].map((f) => fileSource(f, f.name));
  openSources(sources);
});

// pause when the tab is hidden, resume when it comes back
document.addEventListener('visibilitychange', () => {
  pause.hidden = !!document.hidden;
  syncPause();
});

// ------------------------------------------------------------ test hook
// index.html?game=<url>[&with=a|b|c][&pick=main|text][&autoplay=1][&frame=N][&scale=int|fill|1]:
// loads zip/exe/mfa/gam via fetch (frame is 1-based; `with`: sibling files
// of the same folder). Telemetry: window.__knp.
window.addEventListener('error', (e) => telemetry.error('window', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => telemetry.error('promise', e.reason));
// still image of frame i (stops the runtime) as PNG data URL
telemetry.still = (i) => {
  if (!game || i < 0 || i >= game.frames.length) return null;
  selectFrame(i);
  return canvas.toDataURL('image/png');
};
telemetry.play = async (frame = null) => {
  if (frame !== null) selectFrame(frame);
  await play();
};
telemetry.ui = {
  setScale(mode) { settings.scale = String(mode); fitCanvas(); },
  setPaused, isPaused,
  restart: () => play(0),
  setMuted(m) { settings.muted = !!m; applyMute(); updateUi(); },
  fit: fitCanvas,
  setControlsOpen,
  controlsOpen: () => controls.open,
};
// playfield -> page (CSS px) coordinates of the current view
telemetry.frameToClient = (x, y) => {
  const r = canvas.getBoundingClientRect();
  const v = runtime?.view || (game ? computeView(game, game.frames[Math.max(0, currentFrame)], canvas) : null);
  const cx = v ? x - v.scrollX + v.offX : x;
  const cy = v ? y - v.scrollY + v.offY : y;
  return { x: r.left + (cx / canvas.width) * r.width, y: r.top + (cy / canvas.height) * r.height };
};

async function loadFromQuery() {
  const params = new URLSearchParams(location.search);
  if (params.get('scale')) settings.scale = params.get('scale');
  if (params.get('seed')) {
    // test hook: reproducible random numbers (mulberry32) for scenarios
    let seed = parseInt(params.get('seed'), 10) | 0;
    Math.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const url = params.get('game');
  if (!url) return;
  try {
    const fetchBuf = async (u) => {
      const res = await fetch(u);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    };
    const buf = await fetchBuf(url);
    const name = decodeURIComponent(url.split(/[?#]/)[0].split('/').pop() || 'game');
    // &with=a|b|c: further files of the game's folder (Klik & Play banks,
    // installer setup.bin/.dat), loaded together like a dropped folder
    const withFiles = (params.get('with') || '').split('|').filter(Boolean);
    let ok;
    if (withFiles.length) {
      const base = url.split(/[?#]/)[0].replace(/[^/]*$/, '');
      const sources = [{ path: name, size: buf.length, read: async () => buf }];
      for (const f of withFiles) {
        const b = await fetchBuf(base + encodeURIComponent(f));
        sources.push({ path: f, size: b.length, read: async () => b });
      }
      ok = await openSources(sources, { autostart: false });
    } else {
      // the same way as a file picked in the UI (game search, load queue);
      // only names the game search does not take go straight to the parser
      ok = /\.(zip|exe|ccn|scr|mfa|gam|cca)$/i.test(name) && !SKIP_EXE.test(name)
        ? await openSources([{ path: name, size: buf.length, read: async () => buf }], { autostart: false })
        : await loadBuffer(name, buf);
    }
    // &pick=main|<Teilstring>: several games (e.g. an installer with tools in
    // subfolders): the top-level one (largest), or the first whose path matches
    const pick = params.get('pick');
    if (!ok && pick && gameList.length > 1) {
      const depth = (g) => g.primary.path.split('/').length;
      const g = pick === 'main'
        ? [...gameList].sort((a, b) => depth(a) - depth(b) || b.primary.size - a.primary.size)[0]
        : gameList.find((x) => x.primary.path.toLowerCase().includes(pick.toLowerCase()));
      if (g) ok = await loadGame(g, { autostart: false });
      if (ok) showMessage('');
    }
    if (!ok || !game) return;
  } catch (e) {
    showMessage(() => t('err.fetch', { url, detail: errText(e) }));
    telemetry.loadError = e.message;
    telemetry.error('fetch', e);
    return;
  }
  const frame = parseInt(params.get('frame') || '1', 10) - 1;
  if (frame > 0 && frame < game.frames.length) selectFrame(frame);
  if (params.get('autoplay') === '1') await play();
}

// ------------------------------------------------------------- language
// everything visible follows at once; the running game is not touched
function applyLang() {
  applyDom(document);
  setPageTitle(false);
  renderGameInfo();
  renderFrameNames();
  if (controls.open) renderControls();
  if (messageText) $('#message span').textContent = messageText();
  for (const line of logEl.children) if (line._text) line.textContent = line._text();
  updateUi();
}
onLangChange(applyLang);
telemetry.ui.setLang = (l) => setLang(l, { persist: true });
telemetry.ui.getLang = getLang;
applyLang();

log(() => t('log.ready'));
loadFromQuery();
