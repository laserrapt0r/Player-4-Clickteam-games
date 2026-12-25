// Automated browser sweep over the test corpus.
//
// Serves the project + corpus over a tiny static HTTP server, drives a
// headless Chrome (already running, remote debugging) via the DevTools
// Protocol – or, with --firefox, Firefox via WebDriver BiDi
// (tools/firefox/bidi.mjs; same page operations: load, evaluate, keys,
// mouse, screenshot) –, loads every game with index.html?game=…&autoplay=1, feeds
// realistic mouse/keyboard input for ~20 s, takes screenshots and collects
// console errors + window.__knp telemetry. Writes <out>/<game>/report.json,
// screenshots and an aggregated <out>/summary.txt.
//
// Normally started through tools/browser-sweep.sh (which launches Chrome
// and the Node container). Options:
//   --chrome-port N   Chrome remote debugging port (default 9333)
//   --http-port N     port of the built-in static server (default 8765)
//   --root DIR        project root to serve (default: parent of tools/)
//   --corpus DIR      folder with one subfolder per game
//   --out DIR         output folder (default /tmp/knp-sweep)
//   --duration S      seconds of play per game (default 20)
//   --jobs N          games in parallel (default 2)
//   --scenario DIR    scripted play: DIR/*.json, each { "match": "<folder
//                     substring>", "steps": [...], "expect": {...} } (step
//                     format as in test/headless.mjs; see tools/scenarios/)
//   --stills N        contact-sheet mode: save a still of each of the first
//                     N frames (still-NN.png) instead of playing
//   --freeze N[,M…]   comparison mode (Chrome vs. Firefox, tools/firefox-vergleich.mjs):
//                     no input except tick-scripted scenario keys; the game
//                     stops at these ticks since start and a picture of the
//                     page (tick-NNNN.png, with HTML controls) and of the
//                     canvas alone (tick-NNNN-canvas.png) is saved. Use with
//                     --seed: the same pictures in every browser
//   --seed N          Math.random seed for games without a scenario seed
//   --firefox         drive Firefox (geckodriver on --webdriver-port, default
//                     4444) instead of Chrome
//   --summary-only    only rebuild summary.txt from existing reports
//   --list            list detected games and exit
//   other args        case-insensitive substrings selecting game folders
//
// No dependencies: Node >= 22 (global WebSocket/fetch).

import http from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat, open } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, normalize, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameCandidates } from '../test/gamepick.mjs';

// ------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const opt = {
  chromePort: 9333,
  httpPort: 8765,
  root: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
  corpus: '/k/sp/SPGames_knp',
  out: '/tmp/knp-sweep',
  duration: 20,
  jobs: 2,
  summaryOnly: false,
  list: false,
  scenarioDir: null,
  filters: [],
  firefox: false,
  webdriverPort: 4444,
  freeze: null,
  seed: null,
};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  switch (a) {
    case '--chrome-port': opt.chromePort = +next(); break;
    case '--http-port': opt.httpPort = +next(); break;
    case '--root': opt.root = resolve(next()); break;
    case '--corpus': opt.corpus = resolve(next()); break;
    case '--out': opt.out = resolve(next()); break;
    case '--duration': opt.duration = +next(); break;
    case '--jobs': opt.jobs = Math.max(1, +next()); break;
    case '--summary-only': opt.summaryOnly = true; break;
    case '--stills': opt.stills = Math.max(1, +next()); break;
    case '--list': opt.list = true; break;
    case '--scenario': opt.scenarioDir = resolve(next()); break;
    case '--firefox': opt.firefox = true; break;
    case '--webdriver-port': opt.webdriverPort = +next(); break;
    case '--freeze': opt.freeze = next().split(',').map(Number).filter((n) => n > 0).sort((a, b) => a - b); break;
    case '--seed': opt.seed = +next(); break;
    default: opt.filters.push(a.toLowerCase());
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slugOf = (s) => s.normalize('NFKD').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

// ------------------------------------------------------------ game list

async function findGames() {
  const games = [];
  for (const dir of (await readdir(opt.corpus)).sort()) {
    const full = join(opt.corpus, dir);
    if (!(await stat(full).catch(() => null))?.isDirectory()) continue; // also dangling links
    const candidates = await gameCandidates(full);
    if (!candidates.length) continue;
    games.push({ dir, ...candidates[0], candidates, slug: slugOf(dir) });
  }
  if (!opt.filters.length) return games;
  return games.filter((g) => opt.filters.some((f) => g.dir.toLowerCase().includes(f)));
}

// ---------------------------------------------------------- static server

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.wasm': 'application/wasm',
};

function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      let path = decodeURIComponent(url.pathname);
      let base = opt.root;
      if (path.startsWith('/corpus/')) { base = opt.corpus; path = path.slice(7); }
      if (path === '/') path = '/index.html';
      if (path === '/favicon.ico') { res.writeHead(204).end(); return; }
      const file = normalize(join(base, path));
      if (!file.startsWith(base)) { res.writeHead(403).end(); return; }
      const data = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(data);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((r) => server.listen(opt.httpPort, '127.0.0.1', () => r(server)));
}

// ---------------------------------------------------------------- CDP

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map(); // sessionId -> fn(method, params)
  }

  open() {
    this.ws = new WebSocket(this.wsUrl);
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else {
        this.listeners.get(msg.sessionId ?? '')?.(msg.method, msg.params);
      }
    };
    return new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = () => rej(new Error(`WebSocket ${this.wsUrl} nicht erreichbar`));
    });
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = 15000) {
    const id = this.nextId++;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify(msg));
    });
  }

  close() { try { this.ws.close(); } catch { /* noop */ } }
}

// Chrome: every page is a target in its own browser context (own
// localStorage); protocol events go to page.on.* handlers
class ChromeBrowser {
  constructor(cdp) { this.cdp = cdp; this.name = 'Chrome'; }

  async newPage() {
    const { browserContextId } = await this.cdp.send('Target.createBrowserContext', { disposeOnDetach: true });
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = new Page(this.cdp, sessionId);
    Object.assign(page, { targetId, browserContextId });
    this.cdp.listeners.set(sessionId, (method, p) => {
      if (method === 'Runtime.consoleAPICalled') {
        if (p.type === 'error' || p.type === 'assert') page.on.consoleError?.(p.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
        else if (p.type === 'warning') page.on.warning?.();
      } else if (method === 'Runtime.exceptionThrown') {
        const d = p.exceptionDetails;
        page.on.exception?.(d.exception?.description || d.text || '');
      } else if (method === 'Log.entryAdded') {
        if (p.entry.level === 'error') page.on.logError?.(`${p.entry.text} ${p.entry.url || ''}`);
      } else if (method === 'Inspector.targetCrashed') {
        page.crashed = true;
      }
    });
    return page;
  }

  close() { this.cdp.close(); }
}

// Firefox: every page is a tab in its own user context (container), one at
// a time (see newPage in firefox/bidi.mjs); keys by name as in KEYS
class FirefoxBrowser {
  constructor(ff) { this.ff = ff; this.name = ff.version; }

  // Firefox answers no more (stalled, connection lost): one new session for
  // all workers, the pages of the old one are gone
  restart(reason) {
    this.restarting ??= (async () => {
      console.log(`  Firefox antwortet nicht (${reason}) – neue Sitzung`);
      await this.ff.stop();
      await this.ff.start();
    })().finally(() => { this.restarting = null; });
    return this.restarting;
  }

  async newPage() {
    if (this.restarting) await this.restarting.catch(() => {});
    let page;
    try {
      page = await this.ff.newPage({ isolated: true });
    } catch (e) {
      await this.restart(e.message);
      page = await this.ff.newPage({ isolated: true });
    }
    const key = page.key.bind(page);
    page.crashed = false;
    page.init = () => page.viewport(1280, 900);
    page.key = async (name, holdMs = 90) => {
      if (!(await key(KEYS[name], holdMs))) throw new Error(`Taste ${name} gibt es in WebDriver nicht`);
    };
    page.keyUntil = async (name, holdMs, until) => {
      if (!(await page.keyDown(KEYS[name]))) throw new Error(`Taste ${name} gibt es in WebDriver nicht`);
      const end = Date.now() + holdMs;
      while (Date.now() < end) {
        if (await page.eval(`!!(${until})`).catch(() => false)) break;
        await sleep(15);
      }
      await page.keyUp(KEYS[name]);
    };
    return page;
  }

  async close() { await this.ff.stop(); }
}

async function connectBrowser() {
  if (opt.firefox) {
    const { Firefox } = await import('./firefox/bidi.mjs');
    return new FirefoxBrowser(await new Firefox({ port: opt.webdriverPort }).start());
  }
  let lastErr;
  for (let i = 0; i < 40; i++) {
    try {
      const v = await (await fetch(`http://127.0.0.1:${opt.chromePort}/json/version`)).json();
      const cdp = new CDP(v.webSocketDebuggerUrl);
      await cdp.open();
      return new ChromeBrowser(cdp);
    } catch (e) { lastErr = e; await sleep(250); }
  }
  throw new Error(`Chrome auf Port ${opt.chromePort} nicht erreichbar: ${lastErr?.message}`);
}

// ------------------------------------------------------------- input

const KEYS = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  Left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  Up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  Right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  Ctrl: { key: 'Control', code: 'ControlLeft', vk: 17, mod: 2 },
  Shift: { key: 'Shift', code: 'ShiftLeft', vk: 16, mod: 8 },
};
KEYS.Esc = { key: 'Escape', code: 'Escape', vk: 27 };
KEYS.Backspace = { key: 'Backspace', code: 'Backspace', vk: 8 };
KEYS.Tab = { key: 'Tab', code: 'Tab', vk: 9 };
KEYS.Alt = { key: 'Alt', code: 'AltLeft', vk: 18, mod: 1 };
for (const [name, vk] of [['Pause', 19], ['CapsLock', 20], ['PageUp', 33], ['PageDown', 34],
  ['End', 35], ['Home', 36], ['Insert', 45], ['Delete', 46], ['NumLock', 144], ['ScrollLock', 145]]) {
  KEYS[name] = { key: name, code: name, vk };
}
for (let i = 1; i <= 12; i++) KEYS[`F${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };
for (let i = 0; i < 10; i++) KEYS[`Numpad${i}`] = { key: String(i), code: `Numpad${i}`, vk: 96 + i, text: String(i), location: 3 };
for (const [name, ch, vk] of [['NumpadMultiply', '*', 106], ['NumpadAdd', '+', 107],
  ['NumpadSubtract', '-', 109], ['NumpadDecimal', '.', 110], ['NumpadDivide', '/', 111]]) {
  KEYS[name] = { key: ch, code: name, vk, text: ch, location: 3 };
}
for (const [name, ch, vk] of [['Semicolon', ';', 186], ['Equal', '=', 187], ['Comma', ',', 188],
  ['Minus', '-', 189], ['Period', '.', 190], ['Slash', '/', 191], ['Backquote', '`', 192],
  ['BracketLeft', '[', 219], ['Backslash', '\\', 220], ['BracketRight', ']', 221], ['Quote', "'", 222]]) {
  KEYS[name] = { key: ch, code: name, vk, text: ch };
}
// German key-cap names (as in test/headless.mjs)
Object.assign(KEYS, { Einfg: KEYS.Insert, Entf: KEYS.Delete, Pos1: KEYS.Home, Ende: KEYS.End,
  'Bild↑': KEYS.PageUp, 'Bild↓': KEYS.PageDown });
for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') {
  const isDigit = /\d/.test(ch);
  KEYS[ch] = {
    key: ch.toLowerCase(), code: isDigit ? `Digit${ch}` : `Key${ch}`,
    vk: ch.charCodeAt(0), text: ch.toLowerCase(),
  };
}

// deterministic PRNG so runs are reproducible
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

class Page {
  constructor(cdp, sessionId) {
    this.cdp = cdp;
    this.sid = sessionId;
    this.on = {}; // consoleError(text), warning(), exception(text), logError(text)
    this.crashed = false;
  }

  send(method, params, timeoutMs) { return this.cdp.send(method, params, this.sid, timeoutMs); }

  init() {
    return Promise.all([this.send('Runtime.enable'), this.send('Log.enable'), this.send('Page.enable'),
      this.send('Inspector.enable')]);
  }

  navigate(url) { return this.send('Page.navigate', { url }); }

  viewport(width, height) {
    return this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }

  // PNG of the viewport or of clip { x, y, width, height } (CSS px)
  async screenshot(clip = null) {
    const shot = await this.send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, 8000);
    return Buffer.from(shot.data, 'base64');
  }

  async close() {
    this.cdp.listeners.delete(this.sid);
    await this.cdp.send('Target.closeTarget', { targetId: this.targetId }, undefined, 5000).catch(() => {});
    await this.cdp.send('Target.disposeBrowserContext', { browserContextId: this.browserContextId }, undefined, 5000).catch(() => {});
  }

  async eval(expression, timeoutMs = 4000) {
    const r = await this.send('Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result.value;
  }

  // Taste halten, bis der Seitenausdruck `until` wahr ist (höchstens holdMs)
  async keyUntil(name, holdMs, until) {
    const k = KEYS[name];
    const base = {
      key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk,
      modifiers: k.mod || 0, ...(k.location ? { location: k.location } : {}),
    };
    await this.send('Input.dispatchKeyEvent',
      { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    const end = Date.now() + holdMs;
    while (Date.now() < end) {
      if (await this.eval(`!!(${until})`).catch(() => false)) break;
      await sleep(15);
    }
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, modifiers: 0 });
  }

  async key(name, holdMs = 90) {
    const k = KEYS[name];
    const base = {
      key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk,
      modifiers: k.mod || 0, ...(k.location ? { location: k.location } : {}),
    };
    await this.send('Input.dispatchKeyEvent',
      { type: k.text ? 'keyDown' : 'rawKeyDown', ...base, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) });
    await sleep(holdMs);
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base, modifiers: 0 });
  }

  async click(x, y, button = 'left') {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
    await sleep(70);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
  }

  async move(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  async dblclick(x, y) {
    await this.click(x, y);
    await sleep(60);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 2 });
    await sleep(50);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 2 });
  }

  // text into the focused element (extension edit boxes)
  async type(text) {
    await this.send('Input.insertText', { text: String(text) });
  }
}

// page centre of the visible extension control / message box element
// (src/runtime/widgets.js) whose own text is the given text (buttons, list items)
const domTextJs = (text) => `(() => {
  const want = ${JSON.stringify(String(text))};
  const vis = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent !== null);
  // open list items first, then message box buttons, menu entries, buttons, objects by name
  const el = vis('.knp-widgets .knp-item').find((e) => e.textContent.trim() === want)
    || vis('.knp-msgbox button').find((e) => e.textContent.trim() === want)
    // Menüleiste: offene Klappmenüs vor der Leiste (Text ohne & und Kürzel)
    || vis('.knp-menu .knp-mi').find((e) => e.dataset.label === want)
    || vis('.knp-menubar .top').find((e) => e.dataset.label === want)
    || vis('.knp-widgets .knp-btn').find((e) => e.textContent.trim() === want)
    || vis('.knp-widgets [data-object]').find((e) => e.dataset.object === want);
  if (!el) return null;
  if (el.classList.contains('knp-item')) el.scrollIntoView({ block: 'nearest' });
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
})()`;

// canvas rect (CSS px) + canvas pixel size + clickable instance centers
const TARGETS_JS = `(() => {
  const c = document.querySelector('#stage');
  const r = c.getBoundingClientRect();
  const k = window.__knp;
  const objs = k ? k.objects() : [];
  return { rect: { x: r.left, y: r.top, w: r.width, h: r.height },
           cw: c.width, ch: c.height,
           objs: objs.map((o) => ({ n: o.name, txt: o.text, t: o.type,
             cx: o.cx ?? (o.x1 + o.x2) / 2, cy: o.cy ?? (o.y1 + o.y2) / 2, px: o.px, py: o.py,
             w: o.x2 - o.x1, h: o.y2 - o.y1 })) };
})()`;

// playfield points the running frame's events react to (MouseClickedInZone
// zones, ObjectClicked / MouseOnObject objects, KcButton buttons, open
// question answers), skipping groups that end the application; plus the
// view mapping playfield -> canvas
const CLICK_TARGETS_JS = `(() => {
  const rt = window.__knp?.runtime;
  const ev = rt?.events;
  const v = rt?.view || { offX: 0, offY: 0, scrollX: 0, scrollY: 0 };
  const out = [];
  if (rt?.question) {
    for (const a of rt.question.answers) out.push([(a.box[0] + a.box[2]) / 2, (a.box[1] + a.box[3]) / 2, 'answer']);
  } else if (ev) {
    const quits = (g) => g.actions.some((a) => a.name === 'EndApplication');
    for (const e of ev.conditionsByName.get('MouseClickedInZone') || []) {
      const z = e.params[1]?.value;
      if (z && !quits(e.group)) out.push([(z.x1 + z.x2) / 2, (z.y1 + z.y2) / 2, 'zone']);
    }
    for (const e of ev.conditionsByName.get('MouseClicked') || []) {
      if (!quits(e.group) && (e.params[0]?.value?.button ?? 0) === 0) { out.push([rt.frameState.width / 2, rt.frameState.height / 2, 'click']); break; }
    }
    const objConds = [...(ev.conditionsByName.get('ObjectClicked') || []).map((e) => [e, e.params[1]?.value?.objectInfo ?? e.objectInfo]),
      ...(ev.conditionsByName.get('MouseOnObject') || []).map((e) => [e, e.params[0]?.value?.objectInfo]),
      ...(ev.extClickConds || []).map((e) => [e, e.objectInfo])];
    for (const [e, oi] of objConds) {
      if (quits(e.group) || oi == null) continue;
      for (const i of ev.allOfHandle(oi)) if (i.visible) { const c = ev.clickPoint ? ev.clickPoint(i) : [(i.x1 + i.x2) / 2, (i.y1 + i.y2) / 2]; out.push([c[0], c[1], i.item?.name || 'obj']); }
    }
  }
  return { view: { offX: v.offX || 0, offY: v.offY || 0, scrollX: v.scrollX || 0, scrollY: v.scrollY || 0 }, points: out };
})()`;

// in-page pixel statistics of the stage canvas (for black/uniform/frozen)
const CANVAS_STATS_JS = `(() => {
  const c = document.querySelector('#stage');
  if (!c || !c.width) return null;
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  const counts = new Map();
  let n = 0, luma = 0, h = 2166136261;
  for (let i = 0; i < d.length; i += 4 * 3) {
    const key = ((d[i] >> 3) << 10) | ((d[i + 1] >> 3) << 5) | (d[i + 2] >> 3);
    counts.set(key, (counts.get(key) || 0) + 1);
    luma += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    h = Math.imul(h ^ d[i] ^ (d[i + 1] << 8) ^ (d[i + 2] << 16), 16777619);
    n++;
  }
  let top = 0, topKey = 0;
  for (const [k, v] of counts) if (v > top) { top = v; topKey = k; }
  return { w: c.width, h: c.height, colors: counts.size, dominant: +(top / n).toFixed(4),
           dominantRgb: [(topKey >> 10) << 3, ((topKey >> 5) & 31) << 3, (topKey & 31) << 3],
           meanLuma: Math.round(luma / n), hash: (h >>> 0).toString(16) };
})()`;

// ------------------------------------------------------------ one game

const SHOTS = [1, 8, 20];

async function runGame(browser, game) {
  const outDir = join(opt.out, game.slug);
  await mkdir(outDir, { recursive: true });
  const report = {
    dir: game.dir, file: game.file, startedAt: new Date().toISOString(),
    url: null, loadMs: null, status: 'ok', flags: [],
    console: { errors: [], warnings: 0, exceptions: [], logErrors: [] },
    frames: [], shots: [], inputs: 0, telemetry: null, ticksPerSecond: null,
  };
  const page = await browser.newPage();
  page.on.consoleError = (text) => { if (report.console.errors.length < 100) report.console.errors.push(text.slice(0, 400)); };
  page.on.warning = () => { report.console.warnings++; };
  page.on.exception = (text) => { if (report.console.exceptions.length < 100) report.console.exceptions.push(text.split('\n').slice(0, 4).join('\n')); };
  page.on.logError = (text) => { if (report.console.logErrors.length < 50) report.console.logErrors.push(text.slice(0, 300)); };

  try {
    await page.init();
    if (opt.freeze) await page.viewport(1280, 800); // same layout in every browser
    const gameUrl = `/corpus/${[game.dir, ...game.file.split('/')].map(encodeURIComponent).join('/')}`;
    const seed = game.scenario?.seed ?? opt.seed ?? undefined;
    const frameArg = (game.scenario?.frame ? `&frame=${game.scenario.frame}` : '')
      + (seed !== undefined ? `&seed=${seed}` : '')
      + (game.scenario?.lang ? `&lang=${game.scenario.lang}` : '');
    const withArg = (game.with?.length ? `&with=${encodeURIComponent(game.with.join('|'))}` : '')
      + (game.pick ? `&pick=${encodeURIComponent(game.pick)}` : '');
    report.url = `http://127.0.0.1:${opt.httpPort}/index.html?game=${encodeURIComponent(gameUrl)}${withArg}&autoplay=1${frameArg}`;
    if (game.scenario) report.scenarioDef = game.scenario;
    const t0 = Date.now();
    await page.navigate(report.url);

    // wait for parse + runtime start
    let snap = null;
    for (;;) {
      await sleep(250);
      if (page.crashed) throw new Error('Renderer abgestürzt beim Laden');
      snap = await page.eval('window.__knp ? { l: __knp.loaded, e: __knp.loadError, f: __knp.frameIndex } : null', 10000)
        .catch(() => null);
      if (snap?.e) { report.status = 'load-error'; report.loadError = snap.e; break; }
      if (snap?.l && snap.f >= 0) break;
      if (Date.now() - t0 > 45000) { report.status = 'load-timeout'; break; }
    }
    report.loadMs = Date.now() - t0;
    if (report.status === 'ok' && opt.stills) {
      // contact-sheet mode: one still per frame (first N frames), no play
      const n = Math.min(opt.stills, (await page.eval('__knp.game?.frames ?? 0').catch(() => 0)) || 0);
      report.stills = [];
      for (let i = 0; i < n; i++) {
        const url = await page.eval(`__knp.still(${i})`, 15000).catch(() => null);
        if (!url) continue;
        const name = `still-${String(i + 1).padStart(2, '0')}.png`;
        await writeFile(join(outDir, name), Buffer.from(url.split(',')[1], 'base64'));
        report.stills.push(name);
      }
    } else if (report.status === 'ok' && opt.freeze) await freezeGame(page, report, outDir);
    else if (report.status === 'ok') await playGame(page, report, outDir, () => page.crashed);
  } catch (e) {
    report.status = report.status === 'ok' ? 'harness-error' : report.status;
    report.harnessError = e.message;
  }
  const crashed = page.crashed;
  if (crashed) report.status = 'crashed';

  // final telemetry (may fail when hung)
  if (!report.telemetry && report.status !== 'hung' && !crashed) {
    report.telemetry = await page.eval('__knp.snapshot()', 5000).catch(() => null);
  }
  await page.close();
  report.flags = computeFlags(report);
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  return report;
}

// Comparison mode (--freeze): the runtime stops by itself at fixed ticks
// since its start (hook on safeTick, installed from here), keys of a
// "clock": "ticks" scenario go through scheduleInput. With a seed the game
// state at such a tick does not depend on the wall clock or the browser, so
// the pictures of two browsers can be compared pixel by pixel.
async function freezeGame(page, report, outDir) {
  const sc = report.scenarioDef;
  delete report.scenarioDef;
  const t0 = Date.now();
  while (!(await page.eval('!!(window.__knp?.runtime?.running)').catch(() => false))) {
    if (Date.now() - t0 > 20000) throw new Error('Runtime läuft nicht');
    await sleep(20);
  }
  const list = [];
  if (sc?.clock === 'ticks') {
    const rate = await page.eval('__knp.runtime.frameRate').catch(() => 50);
    for (const st of sc.steps) {
      const vk = st.key ? KEYS[st.key]?.vk : undefined;
      if (vk === undefined) continue;
      list.push({ tick: Math.ceil(st.t * rate - 1e-9), vk, down: true },
        { tick: Math.ceil((st.t + (st.hold ?? 0.09)) * rate - 1e-9), vk, down: false });
    }
  }
  report.freeze = { hookedAt: null, viewport: null, shots: [] };
  report.freeze.hookedAt = await page.eval(`(() => { const rt = __knp.runtime;
    window.__freeze = { at: ${opt.freeze[0]}, hit: false };
    const tick = rt.safeTick;
    rt.safeTick = function () {
      if ((this.globalTicks ?? 0) >= window.__freeze.at) { window.__freeze.hit = true; return undefined; }
      return tick.call(this);
    };
    ${list.length ? `rt.scheduleInput(${JSON.stringify(list)});` : ''}
    return rt.globalTicks ?? 0; })()`);
  report.freeze.viewport = await page.eval('[innerWidth, innerHeight, devicePixelRatio]').catch(() => null);
  for (const at of opt.freeze) {
    await page.eval(`window.__freeze.at = ${at}; window.__freeze.hit = false`);
    const tw = Date.now();
    let st = null;
    for (;;) {
      st = await page.eval('({ hit: __freeze.hit, t: __knp.runtime?.globalTicks ?? 0, r: !!__knp.runtime?.running, f: __knp.frameIndex })', 5000).catch(() => null);
      if (st?.hit || (st && !st.r) || Date.now() - tw > 20000 + at * 40) break;
      await sleep(50);
    }
    // two animation frames: the stopped state is drawn and composited
    await page.eval('new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res(1))))', 5000).catch(() => {});
    const name = `tick-${String(at).padStart(4, '0')}`;
    const shot = { at, ticks: st?.t ?? null, hit: !!st?.hit, frame: st?.f ?? null, files: [] };
    try {
      const rect = await page.eval(`(() => { const r = document.querySelector('#stage').getBoundingClientRect();
        const m = document.querySelector('.knp-menubar')?.getBoundingClientRect();
        const top = m && m.height ? Math.min(r.top, m.top) : r.top;
        return { x: r.left, y: top, width: r.width, height: r.bottom - top }; })()`, 3000);
      await writeFile(join(outDir, `${name}.png`), await page.screenshot(rect));
      shot.files.push(`${name}.png`);
      const url = await page.eval('document.querySelector("#stage").toDataURL("image/png")', 8000);
      await writeFile(join(outDir, `${name}-canvas.png`), Buffer.from(url.split(',')[1], 'base64'));
      shot.files.push(`${name}-canvas.png`);
      shot.rect = rect;
      // text objects on the screen (for reading the differences)
      shot.widgets = await page.eval(`[...document.querySelectorAll('.knp-widgets [data-object], .knp-menubar, .knp-msgbox')].filter((e) => e.offsetParent !== null).map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.object || e.className, Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })`, 3000).catch(() => null);
    } catch (e) { shot.error = e.message; }
    report.freeze.shots.push(shot);
    report.frames.push({ atMs: Date.now() - t0, index: st?.f ?? -1, name: null, instances: null, after: `tick ${at}` });
    if (!st?.hit) break;
  }
  report.telemetry = await page.eval('__knp.snapshot()', 5000).catch(() => null);
}

async function playGame(page, report, outDir, isCrashed) {
  const durationMs = (report.scenarioDef?.duration ?? opt.duration) * 1000;
  const t0 = Date.now();
  const rand = rng(report.dir.length * 7919 + 17);
  let done = false;
  let lastInput = 'start';
  let unresponsive = 0;
  let reloading = false;

  // objects carry their page position (px/py, honours centering/scrolling)
  const toPage = (tg, cx, cy, o = null) => (o && o.px != null ? { x: o.px, y: o.py } : {
    x: tg.rect.x + (cx / tg.cw) * tg.rect.w,
    y: tg.rect.y + (cy / tg.ch) * tg.rect.h,
  });

  const clickObjects = async (max) => {
    const tg = await page.eval(TARGETS_JS).catch(() => null);
    if (!tg || !tg.cw) return;
    // buttons/extensions and texts first, then small actives (likely UI)
    const prio = (o) => (o.t >= 32 ? 0 : o.t === 3 ? 1 : o.t === 2 ? 2 : 3);
    // skip things that would just quit the game
    const quit = /\b(quit|exit|beenden|ende)\b/i;
    const onCanvas = (o) => (o.px != null
      ? o.px >= tg.rect.x && o.py >= tg.rect.y && o.px < tg.rect.x + tg.rect.w && o.py < tg.rect.y + tg.rect.h
      : o.cx >= 0 && o.cy >= 0 && o.cx < tg.cw && o.cy < tg.ch);
    const inside = tg.objs.filter((o) => onCanvas(o)
      && o.w < tg.cw * 0.9 && !quit.test(o.n || '') && !quit.test(o.txt || ''));
    inside.sort((a, b) => prio(a) - prio(b) || a.w * a.h - b.w * b.h);
    const seen = new Set();
    for (const o of inside) {
      if (done || seen.size >= max) break;
      const k = `${Math.round(o.cx / 8)}:${Math.round(o.cy / 8)}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const p = toPage(tg, o.cx, o.cy, o);
      lastInput = `click "${o.n}"${o.txt ? ` [${o.txt.slice(0, 20)}]` : ''} @${Math.round(o.cx)},${Math.round(o.cy)}`;
      await page.click(p.x, p.y);
      report.inputs++;
      await sleep(300);
    }
  };

  const clickRandom = async (n) => {
    const tg = await page.eval(TARGETS_JS).catch(() => null);
    if (!tg || !tg.cw) return;
    for (let i = 0; i < n && !done; i++) {
      const cx = Math.floor(rand() * tg.cw), cy = Math.floor(rand() * tg.ch);
      const p = toPage(tg, cx, cy);
      lastInput = `click @${cx},${cy}`;
      await page.click(p.x, p.y);
      report.inputs++;
      await sleep(200);
    }
  };

  // playfield coordinates -> page coordinates
  const pfToPage = (tg, view, x, y) => toPage(tg, x - view.scrollX + view.offX, y - view.scrollY + view.offY);

  let targetRot = 0;
  const clickTargets = async (n) => {
    const tg = await page.eval(TARGETS_JS).catch(() => null);
    const ct = await page.eval(CLICK_TARGETS_JS).catch(() => null);
    if (!tg || !tg.cw || !ct || !ct.points.length) return;
    for (let i = 0; i < n && !done; i++) {
      const [x, y, what] = ct.points[(targetRot++) % ct.points.length];
      const p = pfToPage(tg, ct.view, x, y);
      lastInput = `click target ${what} @${Math.round(x)},${Math.round(y)}`;
      await page.click(p.x, p.y);
      report.inputs++;
      await sleep(300);
    }
  };

  const key = async (name, hold = 90) => {
    if (done) return;
    lastInput = `key ${name}${hold > 200 ? ` (${hold} ms)` : ''}`;
    await page.key(name, hold);
    report.inputs++;
    await sleep(120);
  };

  // scripted input: menus first (clicks/Enter), then gameplay keys, then mix
  const driver = async () => {
    await sleep(1300);
    await clickTargets(1);
    await clickObjects(6);
    await key('Enter');
    await key('Space');
    while (!done) {
      for (const k of ['Right', 'Left', 'Up', 'Down']) await key(k, 500);
      await key('Ctrl'); await key('Shift'); await key('Space');
      await key('Ctrl', 400); await key('Shift', 400);
      for (const k of ['A', 'S', 'D', 'W', 'Z', 'X', 'Y', 'N', 'J', '1']) await key(k);
      await key('Enter');
      await clickTargets(2);
      await clickRandom(3);
      await clickObjects(8);
      await key('Right', 900); await key('Space'); await key('Left', 900); await key('Up', 300);
      await key('Enter'); await key('Space');
    }
  };

  // scripted play (--scenario): steps at wall-clock seconds since start
  const scripted = async (scenario) => {
    report.scenario = { match: scenario.match, steps: scenario.steps.length, probes: [] };
    const holds = [];
    // "clock": "ticks": Zeiten in Spielzeit seit Start der Runtime; Tasten
    // gehen tick-genau über RuntimeCore.scheduleInput (wie test/headless.mjs),
    // unabhängig von der Wanduhr
    const ticks = scenario.clock === 'ticks';
    let gameT0 = 0;
    if (ticks) {
      for (;;) {
        const ok = await page.eval('!!(window.__knp?.runtime?.running)').catch(() => false);
        if (ok || done || Date.now() - t0 > 30000) break;
        await sleep(20);
      }
      const rate = await page.eval('__knp.runtime.frameRate').catch(() => 50);
      const list = [];
      for (const st of scenario.steps) {
        if (!st.key) continue;
        const vk = KEYS[st.key]?.vk;
        if (vk === undefined) continue;
        list.push({ tick: Math.ceil(st.t * rate - 1e-9), vk, down: true },
          { tick: Math.ceil((st.t + (st.hold ?? 0.09)) * rate - 1e-9), vk, down: false });
      }
      await page.eval(`__knp.runtime.scheduleInput(${JSON.stringify(list)})`).catch((e) => { report.driverError = e.message; });
      gameT0 = Date.now();
    }
    const gameTime = async () => (ticks ? await page.eval('(__knp.runtime?.globalTicks ?? 0) / (__knp.runtime?.frameRate || 50)').catch(() => 0) : (Date.now() - t0) / 1000);
    for (const st of scenario.steps) {
      while (!done && (await gameTime()) < st.t && !(ticks && Date.now() - gameT0 > (st.t + 10) * 1000)) await sleep(20);
      if (done) break;
      const tg = await page.eval(TARGETS_JS).catch(() => null);
      if (st.key && ticks) {
        lastInput = `key ${st.key} (Tick-Skript)`;
        report.inputs++;
      } else if (st.key) {
        const ms = Math.round((st.hold ?? 0.09) * 1000);
        lastInput = `key ${st.key} (${ms} ms)`;
        report.inputs++;
        if (st.until) holds.push(page.keyUntil(st.key, ms, st.until));
        else if (ms > 300) holds.push(page.key(st.key, ms)); else await page.key(st.key, ms);
      } else if ((st.click || st.move) && tg) {
        const ct = await page.eval(CLICK_TARGETS_JS).catch(() => ({ view: { offX: 0, offY: 0, scrollX: 0, scrollY: 0 } }));
        let [x, y] = st.click || st.move;
        // "window": the point is meant in the window, not in the playfield
        if (st.window) [x, y] = await page.eval(`__knp.runtime.input.toPlayfield(${+x}, ${+y})`);
        const p = pfToPage(tg, ct.view, x, y);
        lastInput = `${st.click ? 'click' : 'move'} @${x},${y}`;
        report.inputs++;
        if (st.click) await page.click(p.x, p.y); else await page.move(p.x, p.y);
      } else if (st.clickObject !== undefined && tg) {
        const o = tg.objs.find((ob) => (ob.n || '').includes(st.clickObject));
        if (o) { lastInput = `click "${o.n}"`; report.inputs++; const p = toPage(tg, o.cx, o.cy, o); await page.click(p.x, p.y); }
      } else if (st.answer !== undefined) {
        const ct = await page.eval(CLICK_TARGETS_JS).catch(() => null);
        const ans = ct?.points.filter((pt) => pt[2] === 'answer')[st.answer - 1];
        if (ans && tg) { lastInput = `answer ${st.answer}`; report.inputs++; const p = pfToPage(tg, ct.view, ans[0], ans[1]); await page.click(p.x, p.y); }
      } else if (st.track) {
        // steer obj toward target along an axis with the two keys until
        // st.track.until (paddle games): [minusKey, plusKey]
        const tr = st.track;
        const [minus, plus] = tr.keys || (tr.axis === 'y' ? ['Up', 'Down'] : ['Left', 'Right']);
        const ax = tr.axis === 'y' ? 'y' : 'x';
        const js = `(() => { const fs = window.__knp?.runtime?.frameState; if (!fs) return null;
          const f = (n) => fs.allActive().find((i) => (i.item?.name || '') === n);
          const a = f(${JSON.stringify(tr.obj)}), b = f(${JSON.stringify(tr.target)});
          return a && b ? [a.${ax}, b.${ax}] : null; })()`;
        lastInput = `track ${tr.obj} -> ${tr.target}`;
        while (!done && Date.now() - t0 < tr.until * 1000) {
          const v = await page.eval(js).catch(() => null);
          if (v && Math.abs(v[1] - v[0]) > (tr.dead ?? 6)) {
            await page.key(v[1] < v[0] ? minus : plus, 60);
            report.inputs++;
          } else await sleep(40);
        }
      } else if (st.clickText !== undefined || st.dblclickText !== undefined) {
        // extension controls / message box buttons by their text
        const text = st.clickText ?? st.dblclickText;
        const p = await page.eval(domTextJs(text)).catch(() => null);
        lastInput = `${st.clickText !== undefined ? 'click' : 'dblclick'} „${text}“`;
        if (p) {
          report.inputs++;
          if (st.clickText !== undefined) await page.click(p.x, p.y); else await page.dblclick(p.x, p.y);
        } else report.scenario.missingTargets = [...(report.scenario.missingTargets || []), text];
      } else if (st.type !== undefined) {
        lastInput = `type „${st.type}“`;
        report.inputs++;
        await page.type(st.type);
      } else if (st.reload) {
        // reload the page (same browser context: localStorage stays), with
        // another start frame if given; then wait for the game to run again
        reloading = true;
        const url = report.url.replace(/&frame=\d+/, '') + (st.reload.frame ? `&frame=${st.reload.frame}` : '');
        lastInput = `reload${st.reload.frame ? ` frame ${st.reload.frame}` : ''}`;
        await page.navigate(url);
        const tr = Date.now();
        for (;;) {
          await sleep(250);
          const ok = await page.eval('!!(window.__knp?.loaded && __knp.frameIndex >= 0 && __knp.runtime?.running)', 3000).catch(() => false);
          if (ok || Date.now() - tr > 30000) break;
        }
        report.reloads = (report.reloads ?? 0) + 1;
        reloading = false;
      } else if (st.assert) {
        // Seitenausdruck, der zu diesem Zeitpunkt wahr sein muss
        const v = await page.eval(`(() => { try { return !!(${st.assert}); } catch (e) { return 'Fehler: ' + e.message; } })()`).catch((e) => e.message);
        if (v !== true) (report.scenario.assertFailures ??= []).push(`t=${st.t}: ${st.assert}${typeof v === 'string' ? ` (${v})` : ''}`);
      } else if (st.probe) {
        const v = await page.eval(PROBE_JS).catch((e) => ({ error: e.message }));
        report.scenario.probes.push({ t: st.t, label: st.probe, ...v });
      }
    }
    await Promise.all(holds);
  };

  // monitor: frame changes, responsiveness, screenshots
  const monitor = async () => {
    const shotTimes = SHOTS.map((s) => Math.min(s * 1000, durationMs));
    let nextShot = 0;
    let lastFrame = null;
    let firstTicks = null, lastTicks = 0;
    while (!done) {
      const el = Date.now() - t0;
      if (isCrashed()) { report.status = 'crashed'; break; }
      if (reloading) { await sleep(250); continue; }
      const s = await page.eval('({ f: __knp.frameIndex, n: __knp.frameName, t: __knp.ticks, '
        + 'i: __knp.instanceCount, r: !!__knp.runtime?.running, p: !!__knp.runtime?.popup })', 3000).catch(() => null);
      if (!s) {
        if (++unresponsive >= 3) { report.status = 'hung'; report.hungAtMs = el; break; }
      } else {
        unresponsive = 0;
        // a reload within the scenario starts the count again
        if (firstTicks === null || s.t < lastTicks) firstTicks = { t: s.t, at: el };
        lastTicks = s.t;
        report.lastTicks = { t: s.t, at: el };
        if (s.f !== lastFrame) {
          report.frames.push({ atMs: el, index: s.f, name: s.n, instances: s.i, after: lastInput });
          lastFrame = s.f;
        }
        if (report.running !== false && !s.r) report.ended = { atMs: el, after: lastInput };
        // random play: an extension message box (kcpop) waits for an
        // answer; take the last button (No/Cancel) so the game goes on
        if (s.p && !report.scenarioDef) {
          report.popups = (report.popups ?? 0) + 1;
          const p = await page.eval(`(() => { const b = [...document.querySelectorAll('.knp-msgbox button')].pop();
            if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`).catch(() => null);
          if (p) { await page.click(p.x, p.y); lastInput = 'Meldungsfenster beantwortet'; }
        }
        report.running = s.r;
        if (s.r && firstTicks && el - firstTicks.at > 2000) {
          report.ticksPerSecond = +((s.t - firstTicks.t) / ((el - firstTicks.at) / 1000)).toFixed(1);
        }
      }
      if (nextShot < shotTimes.length && el >= shotTimes[nextShot]) {
        await screenshot(page, report, outDir, SHOTS[nextShot]);
        nextShot++;
      }
      if (el >= durationMs && nextShot >= shotTimes.length) break;
      await sleep(250);
    }
    done = true;
  };

  const scenario = report.scenarioDef;
  const drive = scenario ? () => scripted(scenario) : driver;
  await Promise.all([monitor(), drive().catch((e) => { report.driverError = e.message; })]);
  delete report.scenarioDef;
  if (scenario) {
    const end = await page.eval(PROBE_JS).catch(() => null);
    report.scenario.end = end;
    report.scenario.file = scenario.file || null;
    report.scenario.failures = checkExpect(scenario.expect || {}, report, end);
    // "js": page expressions that must be true at the end
    for (const js of scenario.expect?.js || []) {
      const v = await page.eval(`(() => { try { return !!(${js}); } catch (e) { return 'Fehler: ' + e.message; } })()`).catch((e) => e.message);
      if (v !== true) report.scenario.failures.push(`js: ${js}${typeof v === 'string' ? ` (${v})` : ''}`);
    }
    // an aborted script checked nothing after that point: never "ok"
    if (report.driverError) report.scenario.failures.push(`Ablauf abgebrochen: ${report.driverError}`);
    for (const t of report.scenario.missingTargets || []) report.scenario.failures.push(`Element „${t}“ nicht gefunden`);
    for (const f of report.scenario.assertFailures || []) report.scenario.failures.push(`assert ${f}`);
  }
  if (report.status !== 'hung' && report.status !== 'crashed') {
    report.telemetry = await page.eval('__knp.snapshot()', 5000).catch(() => null);
  }
}

async function screenshot(page, report, outDir, sec) {
  const name = `t${String(sec).padStart(2, '0')}.png`;
  const entry = { sec, file: name, stats: null };
  try {
    entry.stats = await page.eval(CANVAS_STATS_JS, 4000);
    // Canvas, mit Menüleiste des Spiels darüber, falls vorhanden
    const rect = await page.eval(`(() => { const r = document.querySelector('#stage').getBoundingClientRect();
      const m = document.querySelector('.knp-menubar')?.getBoundingClientRect();
      const top = m && m.height ? Math.min(r.top, m.top) : r.top;
      return { x: r.left, y: top, width: r.width, height: r.bottom - top }; })()`, 3000);
    await writeFile(join(outDir, name), await page.screenshot(rect && rect.width > 0 ? rect : null));
  } catch (e) {
    entry.error = e.message;
  }
  report.shots.push(entry);
}

// game state snapshot for scenario probes/expectations
const PROBE_JS = `(() => {
  const rt = window.__knp?.runtime;
  if (!rt) return null;
  const objs = {};
  for (const i of rt.frameState?.allActive() || []) {
    const n = i.item?.name || '?';
    const o = objs[n] ??= { n: 0, x: Math.round(i.x), y: Math.round(i.y), d: i.direction, box: [i.x1, i.y1, i.x2, i.y2].map(Math.round) };
    o.n++;
    if (i.counterValue !== undefined) o.value = i.counterValue;
    // extension controls: selection, text, message box result
    if (i.ext && (i.ext.sel !== undefined || i.ext.text !== undefined || i.ext.result !== undefined)) {
      o.ext = { sel: i.ext.sel, open: i.ext.open, text: i.ext.text, result: i.ext.result, vis: i.visible };
    }
  }
  return { frame: rt.frameIndex, running: rt.running, question: !!rt.question, popup: rt.popup?.text ?? null,
    starts: window.__knp.frameHistory?.length ?? 0,
    samples: window.__knp.audio?.samplesStarted ?? 0, music: window.__knp.audio?.musicStarted ?? 0,
    players: rt.players.map((p) => ({ score: p.score, lives: p.lives })).slice(0, 2), objs };
})()`;

// scenario expectations: frames (indices 0-based that must have been
// visited), notFrames (must not be visited), minFrames, min/maxFrameStarts
// (frame starts incl. restarts), scoreMin/livesMin/livesMax (player 1), running,
// samplesMin/musicMin (sounds/music started since loading), objects
// ({ name: { minCount, maxCount, value, valueMin, valueMax (counters), xMin, xMax, direction,
// directionNot, moved: true, still: true } } vs. the first probe), js (page
// expressions that must be true, e.g. on __knp.runtime.vfs); "seed": N in a
// scenario makes Math.random reproducible (index.html?seed=N); "lang": "de"|"en"
// fixes the interface language (index.html?lang=…, e.g. for clickText on the
// standard buttons of a message box). Steps beyond
// test/headless.mjs: clickText / dblclickText (extension control or message
// box button by its text), type (text into the focused control), reload
// ({ frame }: reload the page, localStorage kept)
function checkExpect(ex, report, end) {
  const fails = [];
  const visited = new Set(report.frames.map((f) => f.index));
  for (const f of ex.frames || []) if (!visited.has(f)) fails.push(`Frame ${f + 1} nicht erreicht`);
  for (const f of ex.notFrames || []) if (visited.has(f)) fails.push(`Frame ${f + 1} erreicht (unerwartet)`);
  if (ex.minFrames && visited.size < ex.minFrames) fails.push(`nur ${visited.size} Frames (< ${ex.minFrames})`);
  if (ex.maxFrameStarts !== undefined && !(end && end.starts <= ex.maxFrameStarts)) fails.push(`${end?.starts} Framestarts (> ${ex.maxFrameStarts})`);
  if (ex.minFrameStarts !== undefined && !(end && end.starts >= ex.minFrameStarts)) fails.push(`${end?.starts} Framestarts (< ${ex.minFrameStarts})`);
  const p1 = end?.players?.[0];
  if (ex.scoreMin !== undefined && !(p1 && p1.score >= ex.scoreMin)) fails.push(`Score ${p1?.score} < ${ex.scoreMin}`);
  if (ex.livesMax !== undefined && !(p1 && p1.lives <= ex.livesMax)) fails.push(`Leben ${p1?.lives} > ${ex.livesMax}`);
  if (ex.livesMin !== undefined && !(p1 && p1.lives >= ex.livesMin)) fails.push(`Leben ${p1?.lives} < ${ex.livesMin}`);
  if (ex.running !== undefined && end?.running !== ex.running) fails.push(`running=${end?.running}`);
  if (ex.samplesMin !== undefined && !((end?.samples ?? 0) >= ex.samplesMin)) fails.push(`${end?.samples ?? 0} Sounds (< ${ex.samplesMin})`);
  if (ex.musicMin !== undefined && !((end?.music ?? 0) >= ex.musicMin)) fails.push(`${end?.music ?? 0} Musikstarts (< ${ex.musicMin})`);
  const first = report.scenario?.probes?.[0]?.objs || {};
  for (const [name, want] of Object.entries(ex.objects || {})) {
    const o = end?.objs?.[name];
    if (want.minCount !== undefined && !((o?.n ?? 0) >= want.minCount)) fails.push(`${name}: ${o?.n ?? 0} < ${want.minCount}`);
    if (want.maxCount !== undefined && !((o?.n ?? 0) <= want.maxCount)) fails.push(`${name}: ${o?.n ?? 0} > ${want.maxCount}`);
    if (want.value !== undefined && o?.value !== want.value) fails.push(`${name}: Wert ${o?.value} != ${want.value}`);
    if (want.valueMin !== undefined && !((o?.value ?? -Infinity) >= want.valueMin)) fails.push(`${name}: Wert ${o?.value} < ${want.valueMin}`);
    if (want.xMin !== undefined && !(o && o.x >= want.xMin)) fails.push(`${name}: x ${o?.x} < ${want.xMin}`);
    if (want.xMax !== undefined && !(o && o.x <= want.xMax)) fails.push(`${name}: x ${o?.x} > ${want.xMax}`);
    if (want.direction !== undefined && o?.d !== want.direction) fails.push(`${name}: Richtung ${o?.d} != ${want.direction}`);
    if (want.directionNot !== undefined && (!o || o.d === want.directionNot)) fails.push(`${name}: Richtung ${o?.d} (soll != ${want.directionNot})`);
    if (want.valueMax !== undefined && !((o?.value ?? Infinity) <= want.valueMax)) fails.push(`${name}: Wert ${o?.value} > ${want.valueMax}`);
    if (want.moved && first[name] && o && first[name].x === o.x && first[name].y === o.y) fails.push(`${name} hat sich nicht bewegt`);
    if (want.still && first[name] && o && (first[name].x !== o.x || first[name].y !== o.y)) fails.push(`${name} hat sich ohne Eingabe bewegt`);
  }
  return fails;
}

// ---------------------------------------------------------------- flags

const isUniform = (st) => st && st.dominant >= 0.999;
const isBlack = (st) => isUniform(st) && st.meanLuma < 12;

function computeFlags(r) {
  const f = [];
  if (r.status !== 'ok') f.push(r.status);
  const tel = r.telemetry;
  const shots = r.shots.filter((s) => s.stats);
  const last = shots[shots.length - 1]?.stats;
  if (shots.length && shots.every((s) => isBlack(s.stats))) f.push('black');
  else if (shots.length && shots.every((s) => isUniform(s.stats))) f.push('uniform');
  else if (isBlack(last)) f.push('black-at-end');
  else if (isUniform(last)) f.push('uniform-at-end');
  const s8 = shots.find((s) => s.sec === 8)?.stats, s20 = shots.find((s) => s.sec === 20)?.stats;
  const framesVisited = new Set(r.frames.map((x) => x.index));
  if (s8 && s20 && s8.hash === s20.hash && framesVisited.size <= 1 && !isUniform(s20)) f.push('static-image');
  if (tel && tel.game?.frames > 1 && framesVisited.size <= 1) f.push('no-frame-change');
  if (r.status === 'ok' && r.running === false) f.push('ended');
  const fps = tel?.game?.frameRate;
  if (r.ticksPerSecond !== null && fps && r.ticksPerSecond < fps * 0.6 && r.running !== false) f.push('slow');
  if (r.ticksPerSecond === 0 && r.running) f.push('stalled');
  if (r.scenario?.failures?.length) f.push('scenario-failed');
  if (tel && tel.tickErrors > 0) f.push('tick-errors');
  if (tel && Object.keys(tel.errors).length) f.push('runtime-errors');
  if (r.console.exceptions.length) f.push('uncaught');
  if (tel && (Object.keys(tel.audio.decodeErrors).length || Object.keys(tel.audio.musicErrors).length)) f.push('audio-errors');
  return f;
}

// -------------------------------------------------------------- summary

// first "src/…js:line:col" in a stack, else null
function topLocation(stack) {
  const m = /((?:src|tools)\/[\w./-]+\.m?js):(\d+)(?::\d+)?/.exec(stack || '');
  return m ? `${m[1]}:${m[2]}` : null;
}

async function buildSummary() {
  const reports = [];
  for (const d of (await readdir(opt.out)).sort()) {
    const p = join(opt.out, d, 'report.json');
    if (existsSync(p)) reports.push(JSON.parse(await readFile(p, 'utf8')));
  }
  const L = [];
  const add = (s = '') => L.push(s);
  const top = (map, n = 25) => [...map.entries()].sort((a, b) => b[1].games.size - a[1].games.size
    || b[1].count - a[1].count).slice(0, n);
  const short = (g) => g.replace(/ - .*$/, '').slice(0, 28);
  const gameList = (set, n = 6) => {
    const a = [...set].map(short);
    return a.slice(0, n).join(', ') + (a.length > n ? `, … (+${a.length - n})` : '');
  };

  add(`knp-player Browser-Sweep — ${new Date().toISOString()}  (${reports.length} Spiele)`);
  const statusCount = {};
  for (const r of reports) statusCount[r.status] = (statusCount[r.status] || 0) + 1;
  add(`Status: ${Object.entries(statusCount).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const flagCount = {};
  for (const r of reports) for (const fl of r.flags) flagCount[fl] = (flagCount[fl] || 0) + 1;
  add(`Flags:  ${Object.entries(flagCount).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  add();

  // exceptions (telemetry + uncaught + console)
  const errs = new Map();
  for (const r of reports) {
    const tel = r.telemetry;
    for (const e of Object.values(tel?.errors || {})) {
      const loc = topLocation(e.stack);
      const key = `${e.message}  @ ${loc ?? '?'}`;
      let x = errs.get(key);
      if (!x) errs.set(key, x = { count: 0, games: new Set(), where: new Set() });
      x.count += e.count; x.games.add(r.dir); x.where.add(e.where.replace(/\d+/g, 'N'));
    }
    for (const text of r.console.exceptions) {
      const key = `UNCAUGHT ${text.split('\n')[0]}  @ ${topLocation(text) ?? '?'}`;
      let x = errs.get(key);
      if (!x) errs.set(key, x = { count: 0, games: new Set(), where: new Set(['uncaught']) });
      x.count++; x.games.add(r.dir);
    }
  }
  add('== Häufigste Laufzeitfehler (Spiele | Anzahl | Ort | Meldung) ==');
  for (const [k, v] of top(errs, 30)) {
    add(`${String(v.games.size).padStart(3)} | ${String(v.count).padStart(7)} | [${[...v.where].join(',')}] ${k.slice(0, 160)}`);
    add(`      ${gameList(v.games)}`);
  }
  if (!errs.size) add('(keine)');
  add();

  // console errors not coming from telemetry
  const cons = new Map();
  for (const r of reports) {
    for (const t of [...r.console.errors, ...r.console.logErrors]) {
      if (t.startsWith('[knp]')) continue;
      const key = t.replace(/\d+/g, 'N').slice(0, 140);
      let x = cons.get(key);
      if (!x) cons.set(key, x = { count: 0, games: new Set() });
      x.count++; x.games.add(r.dir);
    }
  }
  add('== Konsolenfehler außerhalb der Telemetrie ==');
  for (const [k, v] of top(cons, 15)) add(`${String(v.games.size).padStart(3)} | ${String(v.count).padStart(5)} | ${k}`);
  if (!cons.size) add('(keine)');
  add();

  // missing features
  const miss = new Map();
  for (const r of reports) {
    for (const m of Object.values(r.telemetry?.missing || {})) {
      const key = `${m.kind.padEnd(10)} ${m.name}`;
      let x = miss.get(key);
      if (!x) miss.set(key, x = { count: 0, games: new Set() });
      x.count += m.count; x.games.add(r.dir);
    }
  }
  add('== Nicht implementiert (Spiele | Treffer | Art Name) ==');
  for (const [k, v] of top(miss, 60)) add(`${String(v.games.size).padStart(3)} | ${String(v.count).padStart(8)} | ${k}`);
  if (!miss.size) add('(keine)');
  add();

  // audio
  add('== Audio ==');
  let samples = 0, music = 0;
  const audioErr = new Map();
  const silent = [];
  for (const r of reports) {
    const a = r.telemetry?.audio;
    if (!a) continue;
    samples += a.samplesStarted; music += a.musicStarted;
    if (!a.samplesStarted && !a.musicStarted && r.status === 'ok') silent.push(r.dir);
    for (const [kind, map] of [['sample', a.decodeErrors], ['music', a.musicErrors]]) {
      for (const [name, e] of Object.entries(map)) {
        const key = `${kind}: ${e.message}`.slice(0, 140);
        let x = audioErr.get(key);
        if (!x) audioErr.set(key, x = { count: 0, games: new Set(), names: new Set() });
        x.count += e.count; x.games.add(r.dir);
        if (x.names.size < 4) x.names.add(name);
      }
    }
  }
  add(`Samples gestartet: ${samples}, Musikstücke gestartet: ${music}`);
  for (const [k, v] of top(audioErr, 15)) {
    add(`${String(v.games.size).padStart(3)} | ${String(v.count).padStart(5)} | ${k} (z. B. ${[...v.names].join(', ')})`);
    add(`      ${gameList(v.games, 8)}`);
  }
  add(`Ohne jeden Ton in ${opt.duration} s (${silent.length}): ${gameList(new Set(silent), 40)}`);
  add();

  // suspicious games
  add('== Auffällige Spiele ==');
  const groups = [
    ['hung', 'Hängen (Seite reagiert nicht)'],
    ['crashed', 'Renderer-Absturz'],
    ['load-error', 'Ladefehler'], ['load-timeout', 'Lade-Timeout'], ['harness-error', 'Harness-Fehler'],
    ['black', 'Durchgehend schwarz'], ['uniform', 'Durchgehend einfarbig'],
    ['black-at-end', 'Schwarz bei 20 s'], ['uniform-at-end', 'Einfarbig bei 20 s'],
    ['stalled', 'Ticks stehen'], ['slow', 'Zu langsam (<60 % Soll-FPS)'],
    ['ended', 'Anwendung beendet'],
    ['no-frame-change', 'Kein Frame-Wechsel trotz Eingaben'],
    ['static-image', 'Bild 8 s = 20 s unverändert, kein Frame-Wechsel'],
    ['tick-errors', 'Tick-Exceptions'],
  ];
  for (const [flag, label] of groups) {
    const g = reports.filter((r) => r.flags.includes(flag));
    if (g.length) add(`${label} (${g.length}): ${gameList(new Set(g.map((r) => r.dir)), 40)}`);
    if (flag === 'ended') {
      for (const r of g) {
        add(`      ${short(r.dir)}: ${r.telemetry?.endReason ?? '?'}`
          + `${r.ended ? ` nach ${(r.ended.atMs / 1000).toFixed(1)} s, letzte Eingabe: ${r.ended.after}` : ''}`);
      }
    }
  }
  add();

  // per-game table
  const withScenario = reports.filter((r) => r.scenario);
  if (withScenario.length) {
    add('== Szenarien ==');
    for (const r of withScenario) {
      const sc = r.scenario;
      const end = sc.end;
      const visited = [...new Set(r.frames.map((f) => f.index + 1))].join(',');
      const what = r.dir.slice(0, 26) + (sc.file ? ` [${sc.file.replace(/\.json$/, '')}]` : '');
      add(`  ${sc.failures?.length ? 'FEHLER' : 'ok    '} ${what.slice(0, 60).padEnd(60)} Frames ${visited}  `
        + `P1 ${end?.players?.[0]?.score ?? '?'}/${end?.players?.[0]?.lives ?? '?'}`
        + `${sc.failures?.length ? `  — ${sc.failures.join('; ')}` : ''}`);
    }
    add('');
  }
  add('== Pro Spiel (Frames besucht/gesamt | Ticks/s / Soll | Fehler | Fehlend | Flags) ==');
  for (const r of reports) {
    const tel = r.telemetry;
    const visited = new Set(r.frames.map((x) => x.index)).size;
    const errN = Object.values(tel?.errors || {}).reduce((a, e) => a + e.count, 0);
    const missN = Object.keys(tel?.missing || {}).length;
    add(`${short(r.dir).padEnd(28)} ${String(visited).padStart(2)}/${String(tel?.game?.frames ?? '?').padEnd(3)}`
      + ` ${String(r.ticksPerSecond ?? '-').padStart(5)}/${String(tel?.game?.frameRate ?? '?').padEnd(3)}`
      + ` err ${String(errN).padStart(5)} miss ${String(missN).padStart(3)}  ${r.flags.join(' ')}`);
  }
  await writeFile(join(opt.out, 'summary.txt'), L.join('\n') + '\n');
  return L.length;
}

// ----------------------------------------------------------------- main

async function main() {
  await mkdir(opt.out, { recursive: true });
  if (opt.summaryOnly) {
    await buildSummary();
    console.log(`summary: ${join(opt.out, 'summary.txt')}`);
    return;
  }
  let games = await findGames();
  if (opt.scenarioDir) {
    // one scenario per game (first match wins); without explicit filters
    // only games that have a scenario run
    const scenarios = [];
    for (const f of (await readdir(opt.scenarioDir)).filter((n) => n.endsWith('.json')).sort()) {
      const sc = JSON.parse(await readFile(join(opt.scenarioDir, f), 'utf8'));
      sc.file = f;
      scenarios.push(sc);
    }
    // every scenario of a game runs: the first one under the game's own
    // output folder, further ones (other frames/aspects of the same game)
    // under <game>--<scenario file>
    const all = [];
    for (const g of games) {
      const own = scenarios.filter((sc) => (sc.dir ? g.dir === sc.dir
        : g.dir.toLowerCase().includes(String(sc.match).toLowerCase())));
      g.scenario = own[0] || null;
      all.push(g);
      for (const sc of own.slice(1)) all.push({ ...g, scenario: sc, slug: `${g.slug}--${sc.file.replace(/\.json$/, '')}`.slice(0, 100) });
    }
    games = opt.filters.length ? all : all.filter((g) => g.scenario);
  }
  if (opt.list) { for (const g of games) console.log(`${g.slug}\t${g.dir}/${g.file}`); return; }
  if (!games.length) throw new Error('keine Spiele gefunden');

  const server = await startServer();
  const browser = await connectBrowser();
  if (opt.firefox && opt.jobs > 1) {
    console.log('Firefox: ein Spiel zur Zeit (--jobs 1), nur der Tab im Vordergrund wird gezeichnet');
    opt.jobs = 1;
  }
  console.log(`${browser.name}: ${games.length} Spiele, ${opt.jobs} parallel, je ${opt.duration} s`);
  const queue = [...games];
  let finished = 0;
  const worker = async () => {
    for (;;) {
      const g = queue.shift();
      if (!g) return;
      const t = Date.now();
      let r;
      // candidates in order of reliability: the next one when loading fails
      const cands = g.candidates?.length ? g.candidates : [{ file: g.file, with: g.with }];
      for (let i = 0; i < cands.length; i++) {
        const c = { ...g, file: cands[i].file, with: cands[i].with, pick: cands[i].pick };
        // a load timeout is usually the host's network changing under the
        // browser (ERR_NETWORK_CHANGED while modules load): one more try
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            r = await runGame(browser, c);
          } catch (e) {
            r = { status: 'harness-error', flags: [e.message] };
          }
          if (r.status !== 'load-timeout') break;
          if (attempt === 0) console.log(`  ${g.dir}/${c.file}: Lade-Timeout – zweiter Versuch`);
        }
        if (r.status !== 'load-error' || i === cands.length - 1) break;
        console.log(`  ${g.dir}/${c.file}: ${r.loadError ?? 'Ladefehler'} – nächster Kandidat`);
      }
      finished++;
      console.log(`[${finished}/${games.length}] ${g.dir}${g.scenario?.file ? ` (${g.scenario.file})` : ''} — ${r.status} ${((Date.now() - t) / 1000).toFixed(0)}s ${r.flags.join(' ')}`);
    }
  };
  await Promise.all(Array.from({ length: opt.jobs }, worker));
  await browser.close();
  server.close();
  await buildSummary();
  console.log(`summary: ${join(opt.out, 'summary.txt')}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
