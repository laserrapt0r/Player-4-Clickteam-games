// Firefox remote control over WebDriver (geckodriver: session over HTTP,
// everything else over WebDriver BiDi on a WebSocket). Offers the few
// operations tools/ui-check.mjs and tools/browser-sweep.mjs need, with the
// same meaning as their Chrome (DevTools protocol) counterparts:
// load a page, evaluate script, keys, mouse, file upload, screenshot.
//
// No dependencies: Node >= 22 (global fetch, node:net). Firefox and
// geckodriver run in a container, see tools/firefox/container.sh.

import net from 'node:net';
import { randomBytes } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimal WebSocket client (RFC 6455, text messages) on node:net. Node's
// built-in WebSocket is not used here: in Node 22 its frame masks run out
// after 4096 sent frames per process (mask buffer of 16386 bytes, four per
// frame, never refilled), and Firefox then drops the connection – as it
// does every new one from the same process. A sweep sends that many
// commands within a few minutes.
class Socket {
  constructor(url) {
    const u = new URL(url);
    this.onmessage = null; this.onclose = null;
    this.buf = Buffer.alloc(0); this.parts = []; this.open = false; this.done = false;
    this.ready = new Promise((res, rej) => {
      const key = randomBytes(16).toString('base64');
      this.sock = net.connect(+u.port || 80, u.hostname, () => {
        this.sock.write(`GET ${u.pathname}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
          + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      this.sock.setNoDelay(true);
      this.sock.on('data', (d) => {
        this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
        if (!this.open) {
          const end = this.buf.indexOf('\r\n\r\n');
          if (end < 0) return;
          const head = this.buf.toString('latin1', 0, end);
          this.buf = this.buf.subarray(end + 4);
          if (!/^HTTP\/1\.1 101/.test(head)) { rej(new Error(`WebSocket ${url}: ${head.split('\r\n')[0]}`)); this.sock.destroy(); return; }
          this.open = true;
          res();
        }
        this.frames();
      });
      this.sock.on('error', (e) => { rej(new Error(`WebSocket ${url} nicht erreichbar: ${e.message}`)); this.end(1006, e.message); });
      this.sock.on('close', () => { rej(new Error(`WebSocket ${url} geschlossen`)); this.end(1006, ''); });
    });
  }

  end(code, reason) {
    if (this.done) return;
    this.done = true;
    this.onclose?.({ code, reason });
  }

  frames() {
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let len = b[1] & 0x7f, off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (b.length < off + len) return;
      const op = b[0] & 0x0f, fin = b[0] & 0x80, body = b.subarray(off, off + len);
      this.buf = b.subarray(off + len);
      if (op === 0x8) { this.frame(0x8, body.subarray(0, 2)); this.end(len >= 2 ? body.readUInt16BE(0) : 1005, body.toString('utf8', 2)); this.sock.end(); return; }
      if (op === 0x9) { this.frame(0xA, body); continue; }
      if (op === 0xA) continue;
      this.parts.push(body);
      if (fin) {
        const text = (this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)).toString('utf8');
        this.parts = [];
        this.onmessage?.({ data: text });
      }
    }
  }

  frame(op, body) {
    if (this.done || this.sock.destroyed) return;
    const n = body.length;
    const head = Buffer.alloc(n < 126 ? 6 : n < 65536 ? 8 : 14);
    head[0] = 0x80 | op;
    let off = 2;
    if (n < 126) head[1] = 0x80 | n;
    else if (n < 65536) { head[1] = 0x80 | 126; head.writeUInt16BE(n, 2); off = 4; }
    else { head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(n), 2); off = 10; }
    const mask = randomBytes(4);
    mask.copy(head, off);
    const out = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) out[i] = body[i] ^ mask[i & 3];
    this.sock.write(Buffer.concat([head, out]));
  }

  send(text) { this.frame(0x1, Buffer.from(text, 'utf8')); }

  close() {
    if (this.done) return;
    this.frame(0x8, Buffer.from([0x03, 0xe8]));
    this.end(1000, '');
    this.sock.end();
  }
}

// Preferences of the test profile: no first-run pages, sound may start
// without a user gesture (as Chrome's --autoplay-policy), no throttling of
// windows in the background, no middle-click paste/autoscroll, fullscreen
// without animation.
export const FIREFOX_PREFS = {
  'media.autoplay.default': 0,
  'media.autoplay.blocking_policy': 0,
  'media.autoplay.block-webaudio': false,
  'media.volume_scale': '0.0',
  'dom.min_background_timeout_value': 4,
  'dom.timeout.enable_budget_timer_throttling': false,
  'general.autoScroll': false,
  'middlemouse.paste': false,
  'middlemouse.contentLoadURL': false,
  'full-screen-api.transition-duration.enter': '0 0',
  'full-screen-api.transition-duration.leave': '0 0',
  'full-screen-api.warning.timeout': 0,
  'full-screen-api.warning.delay': 0,
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'app.update.auto': false,
  'browser.tabs.warnOnClose': false,
  'ui.prefersReducedMotion': 1,
  'intl.accept_languages': 'en-US,en',
};

// KeyboardEvent.code -> WebDriver key value (the "normalised key value"
// table of the WebDriver specification). Keys without an entry there
// (CapsLock, NumLock, ScrollLock) cannot be pressed through WebDriver.
const WD_KEYS = {
  Backspace: '\uE003', Tab: '\uE004', Enter: '\uE006', NumpadEnter: '\uE007',
  ShiftLeft: '\uE008', ControlLeft: '\uE009', AltLeft: '\uE00A', Pause: '\uE00B',
  Escape: '\uE00C', Space: ' ', PageUp: '\uE00E', PageDown: '\uE00F', End: '\uE010',
  Home: '\uE011', ArrowLeft: '\uE012', ArrowUp: '\uE013', ArrowRight: '\uE014',
  ArrowDown: '\uE015', Insert: '\uE016', Delete: '\uE017',
  NumpadMultiply: '\uE024', NumpadAdd: '\uE025', NumpadSubtract: '\uE027',
  NumpadDecimal: '\uE028', NumpadDivide: '\uE029',
  ShiftRight: '\uE050', ControlRight: '\uE051', AltRight: '\uE052',
};
for (let i = 0; i < 10; i++) WD_KEYS[`Numpad${i}`] = String.fromCharCode(0xE01A + i);
for (let i = 1; i <= 12; i++) WD_KEYS[`F${i}`] = String.fromCharCode(0xE030 + i);

// key description { key, code } (as used for CDP) -> WebDriver key value
export function wdKey(k) {
  if (WD_KEYS[k.code] !== undefined) return WD_KEYS[k.code];
  if (typeof k.key === 'string' && [...k.key].length === 1) return k.key;
  return null;
}

// BiDi remote value -> plain value (as CDP's returnByValue)
function plain(v) {
  if (!v) return undefined;
  switch (v.type) {
    case 'undefined': return undefined;
    case 'null': return null;
    case 'string': case 'boolean': return v.value;
    case 'number':
      if (typeof v.value === 'number') return v.value;
      return v.value === 'NaN' ? NaN : v.value === '-0' ? -0 : v.value === 'Infinity' ? Infinity : -Infinity;
    case 'bigint': return Number(v.value);
    case 'array': case 'set': case 'nodelist': case 'htmlcollection': return (v.value || []).map(plain);
    case 'object': case 'map': {
      const o = {};
      for (const [key, val] of v.value || []) {
        const p = plain(val);
        if (p !== undefined || val.type === 'undefined') o[typeof key === 'string' ? key : String(plain(key))] = p;
      }
      return o;
    }
    case 'date': return v.value;
    case 'regexp': return {};
    default: return undefined; // function, symbol, node, window, …
  }
}

class Bidi {
  constructor(url) { this.url = url; this.nextId = 1; this.pending = new Map(); this.handlers = new Set(); }

  open() {
    this.ws = new Socket(this.url);
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined && m.type !== 'event') {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        clearTimeout(p.timer);
        if (m.type === 'error') p.reject(new Error(`${p.method}: ${m.error}: ${m.message}`));
        else p.resolve(m.result);
      } else if (m.type === 'event') {
        for (const h of this.handlers) h(m.method, m.params);
      }
    };
    // a closed connection answers nothing any more: say so instead of
    // letting every command run into its timeout
    this.ws.onclose = (ev) => {
      this.closed = `BiDi-Verbindung geschlossen (${ev.code}${ev.reason ? ` ${ev.reason}` : ''})`;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(`${p.method}: ${this.closed}`)); }
      this.pending.clear();
    };
    return this.ws.ready;
  }

  send(method, params = {}, timeoutMs = 20000) {
    if (this.closed) return Promise.reject(new Error(`${method}: ${this.closed}`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() { try { this.ws.close(); } catch { /* noop */ } }
}

// One browsing context (window or tab).
export class FirefoxPage {
  constructor(browser, context, userContext = null) {
    this.browser = browser;
    this.bidi = browser.bidi;
    this.context = context;
    this.userContext = userContext;
    this.on = {}; // consoleError(text), warning(), exception(text)
    this.keyId = `k-${context}`;
    this.mouseId = `m-${context}`;
  }

  async eval(expression, timeoutMs = 20000) {
    const r = await this.bidi.send('script.evaluate', {
      expression, target: { context: this.context }, awaitPromise: true, resultOwnership: 'none',
      userActivation: false,
    }, timeoutMs);
    if (r.type === 'exception') {
      const d = r.exceptionDetails || {};
      throw new Error(d.text || 'Ausnahme im Seitenskript');
    }
    return plain(r.result);
  }

  // like CDP Page.navigate: returns once the document is there (its module
  // scripts have run), not when everything has finished loading
  async navigate(url) {
    await this.bidi.send('browsingContext.navigate', { context: this.context, url, wait: 'interactive' }, 30000);
  }

  async reload() {
    await this.bidi.send('browsingContext.reload', { context: this.context, wait: 'interactive' }, 30000);
  }

  // script that runs in every new document before the page's own scripts
  async preload(source) {
    await this.bidi.send('script.addPreloadScript', { functionDeclaration: `() => { ${source} }`, contexts: [this.context] });
  }

  async viewport(width, height) {
    await this.bidi.send('browsingContext.setViewport', { context: this.context, viewport: { width, height }, devicePixelRatio: 1 });
  }

  actions(actions) {
    return this.bidi.send('input.performActions', { context: this.context, actions });
  }

  // k: { key, code } as for CDP. Returns false when WebDriver has no such key.
  async keyDown(k) {
    const value = wdKey(k);
    if (value === null) return false;
    await this.actions([{ type: 'key', id: this.keyId, actions: [{ type: 'keyDown', value }] }]);
    return true;
  }

  async keyUp(k) {
    const value = wdKey(k);
    if (value === null) return false;
    await this.actions([{ type: 'key', id: this.keyId, actions: [{ type: 'keyUp', value }] }]);
    return true;
  }

  async key(k, holdMs = 90) {
    if (!(await this.keyDown(k))) return false;
    await sleep(holdMs);
    await this.keyUp(k);
    return true;
  }

  // text into the focused element, key by key
  async type(text) {
    const acts = [];
    for (const ch of String(text)) acts.push({ type: 'keyDown', value: ch }, { type: 'keyUp', value: ch });
    if (acts.length) await this.actions([{ type: 'key', id: this.keyId, actions: acts }]);
  }

  pointer(acts) {
    return this.actions([{ type: 'pointer', id: this.mouseId, parameters: { pointerType: 'mouse' }, actions: acts }]);
  }

  async move(x, y) {
    await this.pointer([{ type: 'pointerMove', x, y, duration: 0 }]);
  }

  async click(x, y, button = 'left', holdMs = 70) {
    const b = button === 'middle' ? 1 : button === 'right' ? 2 : 0;
    await this.pointer([{ type: 'pointerMove', x, y, duration: 0 }, { type: 'pause', duration: 40 },
      { type: 'pointerDown', button: b }, { type: 'pause', duration: holdMs }, { type: 'pointerUp', button: b }]);
  }

  async dblclick(x, y) {
    await this.pointer([{ type: 'pointerMove', x, y, duration: 0 }, { type: 'pause', duration: 40 },
      { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 50 }, { type: 'pointerUp', button: 0 },
      { type: 'pause', duration: 60 },
      { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 50 }, { type: 'pointerUp', button: 0 }]);
  }

  // files: paths as the browser sees them (a folder for a webkitdirectory input)
  async setFiles(selector, files) {
    const r = await this.bidi.send('script.evaluate', {
      expression: `document.querySelector(${JSON.stringify(selector)})`, target: { context: this.context },
      awaitPromise: false, resultOwnership: 'none',
    });
    const sharedId = r.result?.sharedId;
    if (!sharedId) throw new Error(`Element ${selector} nicht gefunden`);
    await this.bidi.send('input.setFiles', { context: this.context, element: { sharedId }, files });
  }

  // PNG of the viewport or of clip { x, y, width, height } (CSS px)
  async screenshot(clip = null) {
    const r = await this.bidi.send('browsingContext.captureScreenshot', {
      context: this.context, origin: 'viewport', format: { type: 'image/png' },
      ...(clip ? { clip: { type: 'box', x: clip.x, y: clip.y, width: clip.width, height: clip.height } } : {}),
    }, 15000);
    return Buffer.from(r.data, 'base64');
  }

  async close() {
    this.browser.pages.delete(this.context);
    await this.bidi.send('browsingContext.close', { context: this.context }, 5000).catch(() => {});
    if (this.userContext) await this.bidi.send('browser.removeUserContext', { userContext: this.userContext }, 5000).catch(() => {});
  }
}

export class Firefox {
  // port: geckodriver; languages: value of intl.accept_languages
  constructor({ port = 4444, languages = null, prefs = {} } = {}) {
    this.base = `http://127.0.0.1:${port}`;
    this.prefs = { ...FIREFOX_PREFS, ...prefs, ...(languages ? { 'intl.accept_languages': languages } : {}) };
    this.pages = new Map();
  }

  async start() {
    let lastErr;
    for (let i = 0; i < 60; i++) {
      try {
        const st = await (await fetch(`${this.base}/status`)).json();
        if (st.value?.ready) break;
        lastErr = new Error(st.value?.message || 'nicht bereit');
      } catch (e) { lastErr = e; }
      if (i === 59) throw new Error(`geckodriver ${this.base} nicht erreichbar: ${lastErr?.message}`);
      await sleep(250);
    }
    const res = await fetch(`${this.base}/session`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ capabilities: { alwaysMatch: {
        webSocketUrl: true, unhandledPromptBehavior: 'ignore',
        'moz:firefoxOptions': { args: ['-headless', '-width', '1280', '-height', '900'], prefs: this.prefs },
      } } }),
    });
    const body = await res.json();
    if (!body.value?.sessionId) throw new Error(`Firefox-Sitzung: ${body.value?.message || res.status}`);
    this.sessionId = body.value.sessionId;
    this.version = `${body.value.capabilities.browserName} ${body.value.capabilities.browserVersion}`;
    this.bidi = new Bidi(body.value.capabilities.webSocketUrl);
    await this.bidi.open();
    this.bidi.handlers.add((method, p) => {
      if (method !== 'log.entryAdded') return;
      const page = this.pages.get(p.source?.context);
      if (!page) return;
      const text = String(p.text ?? '');
      if (p.type === 'javascript') {
        if (p.level === 'error') {
          const f = p.stackTrace?.callFrames?.[0];
          page.on.exception?.(`${text}${f ? `\n    at ${f.functionName || '?'} (${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1})` : ''}`);
        }
      } else if (p.level === 'error') page.on.consoleError?.(text);
      else if (p.level === 'warn') page.on.warning?.();
    });
    await this.bidi.send('session.subscribe', { events: ['log.entryAdded'] });
    return this;
  }

  // the window Firefox starts with
  async firstPage() {
    const { contexts } = await this.bidi.send('browsingContext.getTree', { maxDepth: 0 });
    const page = new FirefoxPage(this, contexts[0].context);
    this.pages.set(page.context, page);
    return page;
  }

  // New tab in the foreground of Firefox's window; isolated: own
  // cookie/localStorage jar (user context). Only this one page animates
  // then: a tab in the background gets no animation frames, and a second
  // window is no way out – headless Firefox composites just one window, the
  // canvas frames of a page in another one pile up in its content process
  // (about 100 MB per second until the memory limit ends it).
  async newPage({ isolated = false } = {}) {
    let userContext = null;
    if (isolated) ({ userContext } = await this.bidi.send('browser.createUserContext', {}));
    const { context } = await this.bidi.send('browsingContext.create', { type: 'tab', ...(userContext ? { userContext } : {}) });
    const page = new FirefoxPage(this, context, userContext);
    this.pages.set(context, page);
    return page;
  }

  // ends the session (geckodriver closes Firefox, by force if it hangs)
  async stop() {
    this.bidi?.close();
    this.pages.clear();
    if (this.sessionId) {
      await fetch(`${this.base}/session/${this.sessionId}`, { method: 'DELETE', signal: AbortSignal.timeout(70000) }).catch(() => {});
    }
    this.sessionId = null;
  }
}
