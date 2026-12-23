// UI/Eingabe-Check gegen einen laufenden Headless-Chrome (CDP) oder – mit
// --firefox – gegen Firefox (WebDriver BiDi, tools/firefox/bidi.mjs), gestartet
// von tools/ui-check.sh. Alle Prüfungen gehen über dieselbe kleine
// Treiber-Schicht (`drv`: Seite laden, Skript auswerten, Tasten, Maus, Datei
// hochladen, Bildschirmfoto). Prüft:
//   - Start der Seite (auch dist/knp-player.html per file://)
//   - Laden: einzelne EXE, Zip mit mehreren Spielen (Auswahl), Ordner,
//     selbstentpackende EXE mit genau einem Spiel (über die Datei-Eingabe,
//     der Weg des Nutzers), Archiv ohne Spiel (Meldung in der Oberflächensprache)
//   - Klickgenauigkeit: CDP-Klicks auf Objektmitten bei verschiedenen
//     Skalierungen/Fenstergrößen/Vollbild/Scrollposition landen in
//     Spielfeldkoordinaten im Objekt (input.lastClick)
//   - ein Klick auf einen Menüeintrag wechselt tatsächlich den Frame
//   - Tastatur: VK-Codes, Seitenmodifier, Loslassen bei Fokusverlust
//   - Erweiterungs-Steuerelemente (HTML über dem Canvas): Lage in allen
//     Skalierungen, verschoben und im Vollbild; Tippen erreicht das Spiel nicht
//   - Rollbalken der Steuerelemente (eigene Elemente, widgets.js ScrollBars):
//     sichtbar und 16 px breit am Feld, Schieber proportional; Ziehen mit der
//     Maus, gehaltener Pfeil, Mausrad (über Feld und Balken) und Tasten rollen
//     den Inhalt, der Schieber folgt – auch bei gebrochener Skalierung
//   - Canvas, Menüleiste und Steuerelemente liegen auf ganzen Pixeln, auch
//     wenn der Platz um den Canvas ungerade ist
//   - Tastenbelegung (⌨): Knopf öffnet/schließt die Einblendung (auch Esc),
//     Inhalt für Sonic 3D (Frame 1 wartet auf Feuer 2 = S), Tasten erreichen
//     das Spiel nicht, solange sie offen ist; danach wieder; Neustart schließt
//     sie (kein Spiel, das dahinter weiterläuft), die Pause des Nutzers und
//     die der Einblendung heben sich nicht gegenseitig auf
//   - Sammlung: Spieleliste und darunter die Frameliste des gewählten Spiels
//     („Frames of …“), beide auch bei langen Listen sichtbar und scrollbar
//   - Sprache: automatisch (en-US/de-DE), manueller Wechsel sofort und ohne
//     Spielunterbrechung, bleibt nach Neuladen, Leiste bricht nicht um
//   - nach schnellen Spielwechseln, Doppelklicks, Neustart, Pause und
//     Tab-Wechseln läuft genau eine rAF-Kette (Tick-Rate = Frame-Rate, ein
//     offener AudioContext) – sonst zeichnen alte Runtimes mit und es flackert
// Ausgabe: Zeilen "OK"/"FEHLER" + Screenshots in --out; Exit-Code 1 bei Fehlern.

import { writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const opt = { chromePort: 9355, url: '', corpus: '', zip: '', sfxEmpty: '', out: '/out', firefox: false, webdriverPort: 4444 };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i], v = process.argv[i + 1];
  if (a === '--chrome-port') { opt.chromePort = +v; i++; }
  else if (a === '--url') { opt.url = v; i++; }
  else if (a === '--corpus') { opt.corpus = v; i++; } // host path (Chrome reads it)
  else if (a === '--zip') { opt.zip = v; i++; }       // host path of the test zip
  else if (a === '--sfx-empty') { opt.sfxEmpty = v; i++; } // host path: self-extractor without a game
  else if (a === '--out') { opt.out = v; i++; }
  else if (a === '--firefox') opt.firefox = true;
  else if (a === '--webdriver-port') { opt.webdriverPort = +v; i++; }
}
const browserName = opt.firefox ? 'Firefox' : 'Chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => {
  console.log(`${cond ? 'OK     ' : 'FEHLER '} ${msg}`);
  if (!cond) failures++;
  return cond;
};

// ------------------------------------------------------------------ CDP
class CDP {
  constructor(url) { this.url = url; this.id = 1; this.pending = new Map(); this.events = []; }
  open() {
    this.ws = new WebSocket(this.url);
    this.ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== undefined) {
        const p = this.pending.get(m.id);
        if (!p) return;
        this.pending.delete(m.id);
        if (m.error) p.rej(new Error(`${p.method}: ${m.error.message}`)); else p.res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails || {};
        const f = d.stackTrace?.callFrames?.[0];
        this.events.push(`${d.exception?.description || d.text}${f ? ` @ ${f.functionName || '?'} ${String(f.url).split('/').pop()}:${f.lineNumber + 1}` : ''}`);
      }
    };
    return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = () => rej(new Error('ws')); });
  }
  send(method, params = {}, sessionId) {
    const id = this.id++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej, method });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`timeout ${method}`)); }, 20000);
    });
  }
}

// ------------------------------------------------------------- Treiber
// Chrome: ein Target über CDP. Tasten als { key, code, vk[, text] }.
async function chromeDriver() {
  const v = await (await fetch(`http://127.0.0.1:${opt.chromePort}/json/version`)).json();
  const cdp = new CDP(v.webSocketDebuggerUrl);
  await cdp.open();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => cdp.send(m, p, sid);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  const keyParams = (k) => ({ key: k.key, code: k.code, ...(k.vk ? { windowsVirtualKeyCode: k.vk } : {}) });
  return {
    exceptions: cdp.events,
    navigate: (url) => send('Page.navigate', { url }),
    reload: () => send('Page.reload', {}),
    preload: (source) => send('Page.addScriptToEvaluateOnNewDocument', { source }),
    async eval(expression) {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async click(x, y, button = 'left') {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
      await sleep(30);
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
    },
    // press at x1,y1, hold, move to x2,y2 in steps, release
    async drag(x1, y1, x2, y2, holdMs = 60) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1 });
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
      await sleep(holdMs);
      for (let i = 1; i <= 4; i++) {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1 + ((x2 - x1) * i) / 4, y: y1 + ((y2 - y1) * i) / 4, button: 'left', buttons: 1 });
        await sleep(20);
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1 });
    },
    wheel: (x, y, deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY }),
    keyDown: (k) => send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', ...keyParams(k), ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}) }),
    keyUp: (k) => send('Input.dispatchKeyEvent', { type: 'keyUp', ...keyParams(k) }),
    async screenshot() {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      return Buffer.from(r.data, 'base64');
    },
    async setFiles(selector, files) {
      const { root } = await send('DOM.getDocument', { depth: 0 });
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
      await send('DOM.setFileInputFiles', { nodeId, files });
    },
    viewport: (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }),
    async locale(locale) {
      const { userAgent } = await cdp.send('Browser.getVersion');
      await send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage: `${locale},${locale.split('-')[0]}` });
      await send('Emulation.setLocaleOverride', { locale: '' }).catch(() => {});
      await send('Emulation.setLocaleOverride', { locale }).catch((e) => console.log(`  (setLocaleOverride: ${e.message})`));
    },
    close: () => cdp.send('Target.closeTarget', { targetId }),
  };
}

// Firefox: das Startfenster über WebDriver BiDi. Einen Ordner kann BiDi nicht
// in eine Datei-Eingabe legen: seine Dateien gehen einzeln hinein (ohne
// webkitRelativePath, also wie eine Mehrfachauswahl).
async function firefoxDriver() {
  const { Firefox } = await import('./firefox/bidi.mjs');
  const ff = await new Firefox({ port: opt.webdriverPort }).start();
  console.log(`  (${ff.version})`);
  const page = await ff.firstPage();
  const exceptions = [];
  page.on.exception = (t) => exceptions.push(t.replace(/\n\s*/g, ' '));
  const walk = async (dir) => {
    const out = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory()) out.push(...await walk(join(dir, e.name))); else out.push(join(dir, e.name));
    }
    return out;
  };
  return {
    exceptions,
    navigate: (url) => page.navigate(url),
    reload: () => page.reload(),
    preload: (source) => page.preload(source),
    eval: (expression) => page.eval(expression),
    click: (x, y, button) => page.click(x, y, button, 30),
    drag: (x1, y1, x2, y2, holdMs = 60) => page.pointer([{ type: 'pointerMove', x: Math.round(x1), y: Math.round(y1), duration: 0 }, { type: 'pause', duration: 40 },
      { type: 'pointerDown', button: 0 }, { type: 'pause', duration: holdMs },
      ...[1, 2, 3, 4].map((i) => ({ type: 'pointerMove', x: Math.round(x1 + ((x2 - x1) * i) / 4), y: Math.round(y1 + ((y2 - y1) * i) / 4), duration: 20 })),
      { type: 'pointerUp', button: 0 }]),
    wheel: (x, y, deltaY) => page.actions([{ type: 'wheel', id: 'rad', actions: [{ type: 'scroll', x: Math.round(x), y: Math.round(y), deltaX: 0, deltaY }] }]),
    keyDown: (k) => page.keyDown(k),
    keyUp: (k) => page.keyUp(k),
    screenshot: () => page.screenshot(),
    async setFiles(selector, files) {
      const multiple = await page.eval(`!!document.querySelector(${JSON.stringify(selector)})?.webkitdirectory`);
      await page.setFiles(selector, multiple ? (await Promise.all(files.map(walk))).flat() : files);
    },
    viewport: (w, h) => page.viewport(w, h),
    locale: (locale) => ff.bidi.send('emulation.setLocaleOverride', { locale, contexts: [page.context] }),
    close: () => ff.stop(),
  };
}

let drv;
const evalJs = (expression) => drv.eval(expression);
async function waitFor(expr, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await evalJs(expr)) return true; } catch { /* page not ready */ }
    await sleep(150);
  }
  return false;
}
const click = (x, y, button = 'left') => drv.click(x, y, button);
async function screenshot(name) {
  await writeFile(`${opt.out}/${name}.png`, await drv.screenshot());
}
const setFiles = (selector, files) => drv.setFiles(selector, files);
async function viewport(w, h) {
  await drv.viewport(w, h);
  await sleep(250);
}
// Tasten: { key, code, vk[, text] } (text: Zeichen, das die Taste eintippt)
const K = {
  Alt: { key: 'Alt', code: 'AltLeft', vk: 18 }, Left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  F2: { key: 'F2', code: 'F2', vk: 113 }, Num8: { key: '8', code: 'Numpad8', vk: 104 },
  S: { key: 's', code: 'KeyS', vk: 83 }, Esc: { key: 'Escape', code: 'Escape', vk: 27 },
  A: { key: 'a', code: 'KeyA', vk: 65, text: 'a' },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
};
// counts pending requestAnimationFrame callbacks (= live rAF chains) and
// open AudioContexts; installed before the page scripts run
const LOOP_PROBE = `(() => {
  const pending = new Set();
  const raf = window.requestAnimationFrame.bind(window), caf = window.cancelAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => { const id = raf((t) => { pending.delete(id); cb(t); }); pending.add(id); return id; };
  window.cancelAnimationFrame = (id) => { pending.delete(id); caf(id); };
  const contexts = new Set();
  const AC = window.AudioContext;
  if (AC) window.AudioContext = class extends AC {
    constructor(...a) { super(...a); contexts.add(this); }
    close() { contexts.delete(this); return super.close(); }
  };
  window.__loops = { chains: () => pending.size, audioContexts: () => [...contexts].filter((c) => c.state !== 'closed').length };
})()`;
// simulated tab switch: document.hidden + visibilitychange
const setHidden = (h) => evalJs(`Object.defineProperty(document, 'hidden', { configurable: true, get: () => ${h} });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${h ? 'hidden' : 'visible'}' });
  document.dispatchEvent(new Event('visibilitychange'))`);
const running = '!!(window.__knp && __knp.runtime && __knp.runtime.running && __knp.ticks > 5)';

// Clicks the centers of up to `max` visible objects; checks that the
// runtime's playfield click position lies inside the object box.
async function clickAccuracy(label, max = 6) {
  await evalJs('__knp.ui.fit()');
  await sleep(150);
  const objs = await evalJs(`(() => { const c = document.querySelector('#stage').getBoundingClientRect();
    return __knp.objects().filter((o) => o.px > c.left + 2 && o.py > c.top + 2 && o.px < c.right - 2 && o.py < c.bottom - 2
      && o.x2 - o.x1 >= 4 && o.y2 - o.y1 >= 4).slice(0, ${max}); })()`);
  let good = 0, worst = 0;
  const bad = [];
  for (const o of objs) {
    await click(o.px, o.py, 'middle'); // middle button: no game reaction expected
    await sleep(60);
    const lc = await evalJs('__knp.runtime && __knp.runtime.input.lastClick');
    if (!lc) { bad.push(`${o.name}: kein Klick`); continue; }
    const cx = o.cx ?? (o.x1 + o.x2) / 2, cy = o.cy ?? (o.y1 + o.y2) / 2;
    const err = Math.max(Math.abs(lc.x - cx), Math.abs(lc.y - cy));
    worst = Math.max(worst, err);
    if (lc.x >= o.x1 && lc.x <= o.x2 && lc.y >= o.y1 && lc.y <= o.y2 && err <= 1.5) good++;
    else bad.push(`${o.name}: erwartet ${cx.toFixed(1)},${cy.toFixed(1)} bekam ${lc.x.toFixed(1)},${lc.y.toFixed(1)}`);
  }
  const info = await evalJs(`(() => { const c = document.querySelector('#stage'); const r = c.getBoundingClientRect();
    const v = __knp.runtime.view; return \`\${c.width}x\${c.height} -> \${r.width.toFixed(1)}x\${r.height.toFixed(1)} px, off \${v.offX},\${v.offY} scroll \${v.scrollX},\${v.scrollY}\`; })()`);
  ok(objs.length > 0 && good === objs.length,
    `Klickgenauigkeit ${label}: ${good}/${objs.length} Objekte getroffen, max. Abweichung ${worst.toFixed(2)} px (${info})${bad.length ? ` — ${bad.join('; ')}` : ''}`);
}

// HTML controls of extension objects (src/runtime/widgets.js) must cover
// exactly their instance box mapped to the page (frameToClient)
async function widgetAlignment(label) {
  await evalJs('__knp.ui.fit(); __knp.runtime.render()');
  await sleep(150);
  const res = await evalJs(`(() => { const rt = __knp.runtime; const out = [];
    const c = document.querySelector('#stage'); const k = c.getBoundingClientRect().width / c.width;
    for (const el of document.querySelectorAll('.knp-widgets [data-object]')) {
      if (el.offsetParent === null) continue;
      const inst = rt.frameState.instances.find((i) => i.widget === el);
      if (!inst) continue;
      const a = __knp.frameToClient(inst.x1, inst.y1), b = __knp.frameToClient(inst.x2, inst.y2);
      const r = el.getBoundingClientRect();
      out.push({ n: inst.item.name, k, err: Math.max(Math.abs(r.left - a.x), Math.abs(r.top - a.y), Math.abs(r.right - b.x), Math.abs(r.bottom - b.y)) });
    }
    return out; })()`);
  const worst = Math.max(0, ...res.map((x) => x.err));
  const limit = 0.5 * (res[0]?.k ?? 1) + 0.6;
  ok(res.length > 0 && worst <= limit,
    `Steuerelemente ${label}: ${res.length} HTML-Elemente auf ihren Objekten, max. Abweichung ${worst.toFixed(2)} px (Grenze ${limit.toFixed(2)})`);
}

// Scroll bars of the extension controls: real mouse, wheel and keys.
async function scrollBarChecks(folder) {
  await setFiles('#dirinput', [folder]).catch((e) => console.log(`(Ordner-Upload: ${e.message})`));
  // the installer holds several applications (list of games): the one whose
  // second frame has the 640 px wide edit box with bars
  const TA = `[...document.querySelectorAll('textarea.knp-edit')].find((x) => x.offsetWidth === 640)`;
  await waitFor('document.querySelectorAll("#gamelist .entry").length > 1', 15000);
  const entries = await evalJs('document.querySelectorAll("#gamelist .entry").length');
  let found = false;
  for (let i = 0; i < entries && !found; i++) {
    await evalJs(`window.__rtBefore = __knp.runtime; document.querySelectorAll('#gamelist .entry')[${i}].click()`);
    if (!(await waitFor(`__knp.runtime !== window.__rtBefore && ${running}`, 8000))) continue;
    if ((await evalJs('__knp.game?.frames ?? 0')) < 2) continue;
    await evalJs('(async () => { await __knp.play(1); })()');
    found = await waitFor(`!!(${TA})?.nextElementSibling?.classList.contains('knp-sbox')`, 3000);
  }
  if (!ok(found, `Net-Edit PRO aus dem Installer-Ordner (${entries} Anwendungen): Eingabefeld mit Rollbalken gefunden`)) return;
  // whole pixels: whatever the rest of the room, the canvas' corner lies on
  // a pixel, the menu bar ends where the canvas begins and the overlay of
  // the controls starts with it (app.js fitCanvas; half pixels are rounded
  // differently by the browsers)
  const grid = [];
  for (const [w, h, mode] of [[1000, 700, 'int'], [1001, 701, 'int'], [1002, 703, '1'], [1003, 700, '1']]) {
    await viewport(w, h);
    await evalJs(`__knp.ui.setScale('${mode}')`);
    await sleep(200);
    const g = await evalJs(`(() => { const c = document.querySelector('#stage').getBoundingClientRect(), m = document.querySelector('.knp-menubar')?.getBoundingClientRect(),
      o = document.querySelector('.knp-widgets').getBoundingClientRect(); return { l: c.left, t: c.top, mb: m ? m.bottom : c.top, ml: m ? m.left : c.left, ol: o.left, ot: o.top }; })()`);
    if (g.l % 1 || g.t % 1 || g.mb !== g.t || g.ml !== g.l || g.ol !== g.l || g.ot !== g.t) grid.push(`${w}x${h} ${mode}: Canvas ${g.l},${g.t}, Menü bis ${g.mb} ab ${g.ml}, Steuerelemente ${g.ol},${g.ot}`);
  }
  ok(!grid.length, `Canvas, Menüleiste und Steuerelemente auf ganzen Pixeln bei gerader und ungerader Fenstergröße${grid.length ? ` — ${grid.join('; ')}` : ''}`);
  await viewport(1000, 700);
  await evalJs(`__knp.ui.setScale('fill')`);
  await sleep(300);
  // state of the box: content metrics, thumb (own px), page rectangles
  const state = `(() => { const e = ${TA}, box = e.nextElementSibling;
    const v = box.querySelector('.knp-sbar.v'), h = box.querySelector('.knp-sbar.h');
    const vt = v.querySelector('.th'), vtr = v.querySelector('.tr'), ht = h.querySelector('.th');
    const R = (x) => { const r = x.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
    const hit = (x) => { const r = x.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.knp-sbar') === x; };
    return { k: e.getBoundingClientRect().width / e.offsetWidth, top: e.scrollTop, left: e.scrollLeft, max: e.scrollHeight - e.clientHeight,
      ch: e.clientHeight, sh: e.scrollHeight, cw: e.clientWidth, lh: parseFloat(getComputedStyle(e).lineHeight),
      native: getComputedStyle(e).scrollbarWidth, e: R(e), v: R(v), h: R(h), vt: R(vt), up: R(v.querySelector('.up')), down: R(v.querySelector('.down')),
      tpos: vt.offsetTop, tlen: vt.offsetHeight, track: vtr.offsetHeight, hpos: ht.offsetLeft, shown: getComputedStyle(vt).display !== 'none',
      onTop: hit(v) && hit(h), focus: document.activeElement === e }; })()`;
  await evalJs(`(() => { const e = ${TA}; e.value = Array.from({ length: 120 }, (_, i) => 'Zeile ' + (i + 1) + ' ' + 'x'.repeat(400)).join('\\n');
    e.dispatchEvent(new Event('input')); e.scrollTop = 0; e.scrollLeft = 0; })()`);
  await sleep(150);
  const s0 = await evalJs(state);
  const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
  // thumb where Chrome puts the thumb of a scroll bar (see ScrollBars.update)
  const follows = (s) => near(s.tlen, (s.ch / s.sh) * s.track, 0.51)
    && near(s.tpos, s.top > s.max - 1 ? s.track - s.tlen : Math.trunc((s.top * (s.track - s.tlen)) / s.max), 1);
  ok(s0.native === 'none' && s0.cw === 620 && s0.ch === 434 && s0.onTop && s0.shown && near(s0.v.w, 16 * s0.k, 0.6) && near(s0.h.h, 16 * s0.k, 0.6)
    && near(s0.v.r, s0.e.r - 2 * s0.k) && near(s0.h.b, s0.e.b - 2 * s0.k) && near(s0.v.t, s0.e.t + 2 * s0.k) && s0.tpos === 0 && follows(s0),
    `Rollbalken (${browserName}, Skalierung ${s0.k.toFixed(3)}): eigene Balken ${s0.v.w.toFixed(1)} px breit am rechten und unteren Rand, Browser-Balken aus (${s0.native}), Inhalt ${s0.cw}x${s0.ch}, Schieber ${s0.tlen}/${s0.track} px bei ${s0.ch}/${s0.sh} px sichtbar`);
  await screenshot('06-rollbalken');
  // drag the thumb 60 own pixels down with the mouse
  const cx = s0.vt.l + s0.vt.w / 2, cy = s0.vt.t + s0.vt.h / 2;
  await drv.drag(cx, cy, cx + 3, cy + 60 * s0.k);
  await sleep(200);
  const s1 = await evalJs(state);
  ok(near(s1.tpos, 60, 1.5) && near(s1.top, (s1.tpos / (s1.track - s1.tlen)) * s1.max, s1.max / (s1.track - s1.tlen) + 1) && follows(s1) && !s1.focus,
    `Schieber mit der Maus 60 px gezogen: Schieber bei ${s1.tpos} px, Inhalt bei ${s1.top.toFixed(0)}/${s1.max} px, Feld ohne Fokus`);
  // arrow held down: one line at once, more after the repeat delay
  await evalJs(`(${TA}).scrollTop = 0`);
  const dx = s0.down.l + s0.down.w / 2, dy = s0.down.t + s0.down.h / 2;
  await click(dx, dy);
  await sleep(150);
  const s2 = await evalJs(state);
  await drv.drag(dx, dy, dx, dy, 900);
  await sleep(150);
  const s3 = await evalJs(state);
  await sleep(300);
  const s3b = await evalJs(state);
  ok(near(s2.top, s2.lh, 0.5) && s3.top >= s2.top + 3 * s2.lh && near(s3.top % s2.lh, 0, 0.5) && s3b.top === s3.top && follows(s3),
    `Pfeil unten: Klick eine Zeile (${s2.top} px bei Zeilenhöhe ${s2.lh}), 0,9 s gehalten ${((s3.top - s2.top) / s2.lh).toFixed(0)} Zeilen weiter, nach dem Loslassen Ruhe`);
  // wheel over the box and over the bar
  await evalJs(`(${TA}).scrollTop = 0`);
  await drv.wheel(s0.e.l + s0.e.w / 2, s0.e.t + s0.e.h / 2, 120);
  await sleep(700);
  const s4 = await evalJs(state);
  await drv.wheel(s0.v.l + s0.v.w / 2, s0.v.t + s0.v.h / 2, 120);
  await sleep(700);
  const s5 = await evalJs(state);
  ok(s4.top > 0 && follows(s4) && s5.top > s4.top && follows(s5),
    `Mausrad über dem Feld rollt (${s4.top.toFixed(0)} px), über dem Balken weiter (${s5.top.toFixed(0)} px), Schieber folgt (${s5.tpos} px)`);
  // keys in the focused box
  await click(s0.e.l + 40 * s0.k, s0.e.t + 40 * s0.k);
  await sleep(100);
  await drv.keyDown(K.PageDown);
  await drv.keyUp(K.PageDown);
  await sleep(400);
  const s6 = await evalJs(state);
  ok(s6.focus && s6.top > s5.top && follows(s6), `Bild-ab im Feld rollt weiter (${s6.top.toFixed(0)} px), Schieber folgt (${s6.tpos} px)`);
  // click into the track below the thumb: one page
  const tx = s0.v.l + s0.v.w / 2, ty = s0.down.t - 6 * s0.k;
  await click(tx, ty);
  await sleep(150);
  const s7 = await evalJs(state);
  ok(near(s7.top, Math.min(s7.max, s6.top + s7.ch - s7.lh), 1) && follows(s7), `Klick in die Spur: eine Seite (${(s7.top - s6.top).toFixed(0)} px bei ${s7.ch} px sichtbar)`);
  await screenshot('06b-rollbalken-gerollt');
  await evalJs(`__knp.ui.setScale('int')`);
  await viewport(1280, 900);
}

// Interface language (src/i18n.js): automatic from the browser languages
// (en-US -> English, de-DE -> German), manual choice applies at once without
// disturbing the running game and survives a reload, no header wrap.
const browserLocale = (locale) => drv.locale(locale);
const langState = `({ lang: __knp.ui.getLang(), html: document.documentElement.lang, nav: [...navigator.languages].join(','),
  log: document.querySelector('#btn-log').textContent, drop: document.querySelector('#dropzone b').textContent,
  scale: document.querySelector('#sel-scale option').textContent, side: document.querySelector('#btn-side').title,
  sel: document.querySelector('#sel-lang').value, title: document.title })`;
async function freshPage() {
  await evalJs('try { localStorage.removeItem("knp-player-lang"); } catch {}').catch(() => {});
  await drv.navigate(opt.url);
  await sleep(300);
  return waitFor('typeof window.__knp === "object" && !!__knp.ui && !!__knp.ui.getLang');
}
// header: one line, nothing overflowing (buttons, page width)
const headerState = `(() => { const h = document.querySelector('header'); const tb = document.querySelector('#toolbar');
  const btns = [...tb.children];
  const mids = [document.querySelector('header h1'), ...btns].map((b) => { const r = b.getBoundingClientRect(); return r.top + r.height / 2; }).sort((a, b) => a - b);
  const rows = mids.filter((m, i) => i === 0 || m - mids[i - 1] > 6).length;
  return { h: Math.round(h.getBoundingClientRect().height), rows,
    clipped: btns.filter((b) => b.scrollWidth > b.clientWidth + 1).map((b) => b.id),
    overflow: document.documentElement.scrollWidth > innerWidth }; })()`;

async function languageChecks(game) {
  for (const [locale, want, logText] of [['en-US', 'en', 'Log'], ['de-DE', 'de', 'Protokoll']]) {
    await browserLocale(locale);
    ok(await freshPage(), `Seite startet mit Browsersprache ${locale}`);
    const st = await evalJs(langState);
    ok(st.lang === want && st.html === want && st.sel === want && st.log === logText,
      `Automatische Sprache bei ${locale}: ${st.lang} (navigator.languages ${st.nav}, <html lang=${st.html}>, „${st.log}“, „${st.drop}“)`);
  }
  // manual switch while a game runs (browser on en-US)
  await browserLocale('en-US');
  await freshPage();
  await setFiles('#fileinput', [game]);
  await waitFor(running);
  await sleep(300);
  const before = await evalJs('({ rt: (window.__rt0 = __knp.runtime, 1), frame: __knp.frameIndex, ticks: __knp.ticks, play: document.querySelector("#btn-play .lbl").textContent })');
  await evalJs('(() => { const s = document.querySelector("#sel-lang"); s.value = "de"; s.dispatchEvent(new Event("change", { bubbles: true })); })()');
  const now = await evalJs(langState);
  const play = await evalJs('document.querySelector("#btn-play .lbl").textContent');
  ok(now.lang === 'de' && now.html === 'de' && now.log === 'Protokoll' && now.scale === 'Ganzzahlig skalieren' && now.side === 'Seitenleiste ein/aus' && play === 'Frame neu',
    `Wechsel EN -> DE wirkt sofort: „${before.play}“ -> „${play}“, „${now.log}“, „${now.scale}“, Tooltip „${now.side}“, <html lang=${now.html}>, Titel „${now.title}“`);
  await sleep(400);
  const after = await evalJs('({ same: __knp.runtime === window.__rt0, frame: __knp.frameIndex, ticks: __knp.ticks, running: __knp.runtime.running })');
  ok(after.same && after.running && after.frame === before.frame && after.ticks > before.ticks,
    `Spiel läuft beim Sprachwechsel ungestört weiter (gleiche Runtime, Frame ${after.frame + 1}, Ticks ${before.ticks} -> ${after.ticks})`);
  ok(/Player 4 Clickteam games/.test(now.title), `Seitentitel mit Spielname: „${now.title}“`);
  await drv.reload();
  await sleep(300);
  await waitFor('typeof window.__knp === "object" && !!__knp.ui && !!__knp.ui.getLang');
  const kept = await evalJs(langState);
  ok(kept.lang === 'de' && kept.log === 'Protokoll' && kept.sel === 'de', `Manuelle Wahl (DE) bleibt nach Neuladen trotz Browsersprache en-US: ${kept.lang}`);
  // switching back to EN, title follows
  await evalJs('__knp.ui.setLang("en")');
  const en = await evalJs(langState);
  ok(en.lang === 'en' && en.log === 'Log' && en.title === 'Player 4 Clickteam games' && en.html === 'en', `Wechsel DE -> EN: „${en.log}“, Titel „${en.title}“`);

  // layout: longest button states (game running, paused, muted) in both
  // languages; one header row down to 720 px (narrower: icon-only buttons,
  // index.html), below that EN never takes more rows than DE; nothing is
  // clipped or scrolls sideways
  await setFiles('#fileinput', [game]);
  await waitFor(running);
  await evalJs('__knp.ui.setPaused(true); __knp.ui.setMuted(true)');
  for (const w of [1280, 1250, 1100, 1000, 820, 720, 640, 420]) {
    await viewport(w, 700);
    const res = {};
    for (const l of ['de', 'en']) {
      await evalJs(`__knp.ui.setLang("${l}")`);
      await sleep(80);
      res[l] = await evalJs(headerState);
    }
    if (w === 820 || w === 1280) await screenshot(`06-leiste-en-${w}`);
    const fine = (r) => !r.clipped.length && !r.overflow;
    ok(fine(res.de) && fine(res.en) && res.en.rows <= res.de.rows && (w < 720 || (res.de.rows === 1 && res.en.rows === 1 && res.de.h <= 46 && res.en.h <= 46)),
      `Leiste bei ${w} px: DE ${res.de.h} px/${res.de.rows} Reihe(n), EN ${res.en.h} px/${res.en.rows} Reihe(n)${[...res.de.clipped, ...res.en.clipped].length ? `, abgeschnitten: ${[...res.de.clipped, ...res.en.clipped].join(',')}` : ''}${res.de.overflow || res.en.overflow ? ', seitlicher Überlauf' : ''}`);
  }
  await evalJs('__knp.ui.setPaused(false); __knp.ui.setMuted(false); try { localStorage.removeItem("knp-player-lang"); } catch {}');
  await viewport(1280, 900);
}

async function main() {
  drv = await (opt.firefox ? firefoxDriver() : chromeDriver());
  await viewport(1280, 900);
  await drv.preload(LOOP_PROBE);

  // 1. page start
  await drv.navigate(opt.url);
  ok(await waitFor('typeof window.__knp === "object" && !!__knp.ui'), `Seite startet in ${browserName}: ${opt.url}`);

  // 2. single EXE via file input
  const pong = `${opt.corpus}/South Pong/pong.exe`;
  await setFiles('#fileinput', [pong]);
  ok(await waitFor(running), 'Einzelne EXE (South Pong) laden + Spiel läuft');
  const ft = await evalJs('({ t: document.querySelector("#frames-title").textContent, n: document.querySelectorAll("#framelist .entry").length, list: getComputedStyle(document.querySelector("#gamelist-wrap")).display })');
  ok(ft.t === 'Frames' && ft.n === 5 && ft.list === 'none', `Einzelspiel: Überschrift „${ft.t}“, ${ft.n} Frames, keine Spieleliste`);
  await sleep(800);
  await screenshot('01-pong');
  const t1 = await evalJs('__knp.ticks'); await sleep(500);
  ok((await evalJs('__knp.ticks')) > t1, 'Ticks laufen weiter');

  // 2b. self-extracting EXE holding exactly one game (tgf/tgfcnc/htflip.exe)
  // through the file input: the game inside loads as part of the same load.
  // (The load queue used to wait for itself here: nothing happened and
  // every later load hung as well; the ?game= test hook bypassed the queue.)
  const root = opt.corpus.replace(/\/sp\/SPGames_knp\/?$/, '');
  const isPong = "/pong/i.test(__knp.game?.name || '')";
  await setFiles('#fileinput', [`${root}/tgf/tgfcnc/htflip.exe`]);
  ok(await waitFor(`${running} && !!__knp.game && !${isPong}`, 15000),
    `Selbstentpacker mit genau einem Spiel (htflip.exe) per Datei-Eingabe: „${await evalJs('__knp.game?.name ?? null')}“ läuft`);
  await setFiles('#fileinput', [pong]);
  ok(await waitFor(`${running} && ${isPong}`), 'danach lädt die nächste Datei wieder (South Pong)');
  // 2c. self-extractor without any game: one message, in the UI language
  if (opt.sfxEmpty) {
    const lang0 = await evalJs('({ l: __knp.ui.getLang(), k: localStorage.getItem("knp-player-lang") })');
    for (const [lang, re] of [['en', /^No game file found/], ['de', /wurde keine Spieldatei gefunden/]]) {
      await evalJs(`__knp.ui.setLang('${lang}')`);
      await setFiles('#fileinput', [opt.sfxEmpty]);
      await waitFor('!!__knp.loadError', 8000);
      await sleep(300);
      const m = await evalJs('({ shown: document.querySelector("#message span").textContent, tele: __knp.loadError })');
      ok(re.test(m.shown || '') && re.test(m.tele || ''), `Archiv ohne Spiel, Oberfläche ${lang}: Meldung „${String(m.shown).slice(0, 48)}…“`);
    }
    await evalJs(`__knp.ui.setLang('${lang0.l}'); try { ${lang0.k === null ? 'localStorage.removeItem("knp-player-lang")' : `localStorage.setItem("knp-player-lang", "${lang0.k}")`}; } catch {}`);
    await setFiles('#fileinput', [pong]);
    ok(await waitFor(`${running} && ${isPong}`), 'nach der Fehlermeldung lädt South Pong wieder');
  }
  await sleep(500);

  // 3. pause / resume / mute
  await evalJs('__knp.ui.setPaused(true)');
  const p0 = await evalJs('__knp.ticks'); await sleep(400);
  ok((await evalJs('__knp.ticks')) === p0, 'Pause hält das Spiel an');
  await evalJs('__knp.ui.setPaused(false)'); await sleep(300);
  ok((await evalJs('__knp.ticks')) > p0, 'Fortsetzen läuft weiter');

  // 4. click accuracy at several scales / window sizes
  for (const [w, h] of [[1280, 900], [1000, 620], [1700, 1050]]) {
    await viewport(w, h);
    for (const mode of ['int', 'fill', '1']) {
      await evalJs(`__knp.ui.setScale('${mode}')`);
      await clickAccuracy(`${w}x${h} ${mode}`);
    }
  }
  await viewport(1280, 900);
  await evalJs(`__knp.ui.setScale('int')`);

  // 5. a real menu click changes the frame in two scale modes
  for (const mode of ['fill', 'int']) {
    await evalJs('__knp.ui.restart()');
    await waitFor(running);
    await evalJs(`__knp.ui.setScale('${mode}'); __knp.ui.fit()`);
    // South Pong frame 2: clicking the icon "Active object 6" -> NextFrame
    const find = `__knp.objects().find((o) => o.name === 'Active object 6')`;
    await waitFor(`!!${find}`, 12000);
    await sleep(300);
    const target = await evalJs(find);
    if (!ok(!!target, `Menü-Symbol „1 Player Match“ gefunden (${mode})`)) continue;
    const f0 = await evalJs('__knp.frameIndex');
    await click(target.px, target.py);
    await waitFor(`__knp.frameIndex !== ${f0}`, 3000);
    ok((await evalJs('__knp.frameIndex')) !== f0, `Klick auf „1 Player Match“ (${mode}) wechselt den Frame (${f0 + 1} -> ${(await evalJs('__knp.frameIndex')) + 1})`);
  }

  // 6. keyboard
  await evalJs('__knp.ui.restart()');
  await waitFor(running);
  for (const k of [K.Alt, K.Left, K.F2, K.Num8]) await drv.keyDown(k);
  const downs = await evalJs('[...__knp.runtime.input.down].sort((a, b) => a - b).join(",")');
  ok(downs === '18,37,104,113,164', `Tastencodes Alt/Links/F2/Num8 -> VK ${downs}`);
  await evalJs('window.dispatchEvent(new Event("blur"))');
  ok((await evalJs('__knp.runtime.input.down.size')) === 0, 'Fokusverlust lässt alle Tasten los');
  for (const k of [K.Alt, K.Left, K.F2, K.Num8]) await drv.keyUp({ ...k, vk: 0 });
  // every key a game can ask for arrives with its Windows code and is let
  // go again; none of them makes the browser do something of its own (F5
  // reload, F1 help, Tab focus, "/" and "'" quick find, Backspace back)
  {
    const table = [];
    for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') table.push({ key: ch.toLowerCase(), code: `Key${ch}`, vk: ch.charCodeAt(0) });
    for (let i = 0; i < 10; i++) table.push({ key: String(i), code: `Digit${i}`, vk: 48 + i }, { key: String(i), code: `Numpad${i}`, vk: 96 + i });
    for (let i = 1; i <= 10; i++) table.push({ key: `F${i}`, code: `F${i}`, vk: 111 + i });
    for (const [key, code, vk] of [['ArrowUp', 'ArrowUp', 38], ['ArrowDown', 'ArrowDown', 40], ['ArrowRight', 'ArrowRight', 39],
      ['Enter', 'Enter', 13], [' ', 'Space', 32], ['Tab', 'Tab', 9], ['Backspace', 'Backspace', 8], ['Shift', 'ShiftLeft', 16],
      ['Control', 'ControlLeft', 17], ['Insert', 'Insert', 45], ['Delete', 'Delete', 46], ['Home', 'Home', 36], ['End', 'End', 35],
      ['PageUp', 'PageUp', 33], ['PageDown', 'PageDown', 34], ['*', 'NumpadMultiply', 106], ['+', 'NumpadAdd', 107],
      ['-', 'NumpadSubtract', 109], ['.', 'NumpadDecimal', 110], ['/', 'NumpadDivide', 111], [';', 'Semicolon', 186],
      ['=', 'Equal', 187], [',', 'Comma', 188], ['-', 'Minus', 189], ['.', 'Period', 190], ['/', 'Slash', 191], ['`', 'Backquote', 192],
      ['[', 'BracketLeft', 219], ['\\', 'Backslash', 220], [']', 'BracketRight', 221], ["'", 'Quote', 222]]) table.push({ key, code, vk });
    await evalJs('window.__rtKeys = __knp.runtime; document.querySelector("#stage").focus()');
    const wrong = [];
    for (const k of table) {
      await drv.keyDown(k);
      const got = await evalJs('[...__knp.runtime.input.down].join(",")');
      await drv.keyUp(k);
      const left = await evalJs('__knp.runtime.input.down.size');
      if (!got.split(',').includes(String(k.vk)) || left) wrong.push(`${k.code}: ${got || 'nichts'}${left ? ' (bleibt gedrückt)' : ''}`);
    }
    const page = await evalJs('({ same: __knp.runtime === window.__rtKeys, focus: document.activeElement?.id || document.activeElement?.tagName, find: !!document.querySelector(":focus-visible:not(#stage)") })');
    ok(!wrong.length && page.same, `Tastentabelle: ${table.length - wrong.length}/${table.length} Tasten kommen mit ihrem VK-Code an und werden losgelassen, Seite bleibt (Fokus ${page.focus})${wrong.length ? ` — ${wrong.slice(0, 8).join('; ')}` : ''}`);
  }
  const keys = await evalJs('JSON.stringify(__knp.runtime.players[0].keys)');
  ok(/"up":38,"down":40,"left":37,"right":39/.test(keys), `Spieler-1-Steuerung aus den Spieldaten: ${keys}`);
  ok((await evalJs('window.scrollY + document.scrollingElement.scrollTop')) === 0, 'Seite scrollt nicht');

  // 7. scrolled view (large frame): Deputy Cartman frame 8 (3600 px)
  await setFiles('#fileinput', [`${opt.corpus}/Deputy Cartman/depcart.exe`]);
  if (await waitFor(`${running} && __knp.game?.file === 'depcart.exe'`, 10000)) {
    // start frame 8 and pause at once, so the game logic cannot leave it
    await evalJs('(async () => { await __knp.play(7); __knp.ui.setPaused(true); })()');
    await evalJs('__knp.runtime.centerDisplayX(1400); __knp.runtime.render()');
    await sleep(100);
    console.log('  Scroll-Zustand:', await evalJs('JSON.stringify({ frame: __knp.frameIndex + 1, w: __knp.runtime.frameState.frame.width, sx: __knp.runtime.scrollX, view: __knp.runtime.view })'));
    await clickAccuracy('Deputy Cartman Frame 8, gescrollt', 6);
    await screenshot('02-scrolled');
    await evalJs('__knp.ui.setPaused(false)');
  } else {
    console.log('(Scroll-Test übersprungen: Deputy Cartman nicht geladen)');
  }

  // 7b. frame smaller than the window (centered): Cartman Leap frame 4,
  // 640x480 in a 1024x768 window
  const leap = `${opt.corpus}/Cartman Leap - Jamie Bailey/Leap 1.exe`;
  await setFiles('#fileinput', [leap]);
  if (await waitFor(`${running} && /leap/i.test(__knp.game?.file || '')`, 10000)) {
    await evalJs('(async () => { await __knp.play(3); __knp.ui.setPaused(true); })()');
    for (const mode of ['fill', 'int']) {
      await evalJs(`__knp.ui.setScale('${mode}')`);
      await clickAccuracy(`Cartman Leap Frame 4 zentriert (${mode})`, 6);
    }
    await screenshot('02b-zentriert');
    await evalJs('__knp.ui.setPaused(false)');
  } else {
    ok(false, 'Cartman Leap nicht geladen');
  }

  // 8. zip with two games -> list, then pick one
  if (opt.zip) {
    await setFiles('#fileinput', [opt.zip]);
    ok(await waitFor('document.querySelectorAll("#gamelist .entry").length === 2', 8000), 'Zip mit 2 Spielen in Unterordnern -> Auswahlliste mit 2 Einträgen');
    await evalJs('document.querySelectorAll("#gamelist .entry")[1].click()');
    ok(await waitFor(running), 'Spiel aus der Liste startet');
    await screenshot('03-zipwahl');
    // collection: game list, below it the frame list of the chosen game
    const side = `(() => { const r = (s) => document.querySelector(s).getBoundingClientRect();
      const gl = document.querySelector('#gamelist'), fl = document.querySelector('#framelist'), sb = r('#sidebar');
      return { games: gl.children.length, frames: fl.children.length, want: __knp.game?.frames, title: document.querySelector('#frames-title').textContent,
        active: document.querySelector('#gamelist .entry.active')?.textContent, glH: gl.clientHeight, flH: fl.clientHeight,
        glScroll: gl.scrollHeight > gl.clientHeight + 1, flScroll: fl.scrollHeight > fl.clientHeight + 1,
        order: r('#framelist').top >= r('#gamelist').bottom, inside: r('#framelist').bottom <= sb.bottom + 1 && r('#gamelist').bottom <= sb.bottom + 1,
        row: fl.firstElementChild?.offsetHeight || 0 }; })()`;
    const c0 = await evalJs(side);
    ok(c0.games === 2 && c0.frames === c0.want && c0.frames > 0 && c0.order && c0.inside && c0.glH > 0 && c0.flH > 0
      && (c0.title === `Frames of ${c0.active}` || c0.title === `Frames von ${c0.active}`), `Sammlung: ${c0.games} Spiele, darunter „${c0.title}“ mit ${c0.frames} Frames`);
    // long lists in a low window: both stay visible (>= 2 rows) and scroll on their own
    await evalJs(`(() => { for (const s of ['#gamelist', '#framelist']) { const b = document.querySelector(s); const e = b.firstElementChild;
      for (let i = 0; i < 80; i++) { const c = e.cloneNode(true); c.classList.remove('active'); c.dataset.clone = '1'; b.appendChild(c); } } })()`);
    await viewport(1280, 560);
    await sleep(150);
    const c1 = await evalJs(side);
    await screenshot('03b-lange-listen');
    ok(c1.glScroll && c1.flScroll && c1.glH >= 2 * c1.row && c1.flH >= 2 * c1.row && c1.order && c1.inside,
      `lange Listen bei 560 px Höhe: Spiele ${c1.glH} px, Frames ${c1.flH} px, beide scrollbar, nichts ragt heraus`);
    await evalJs('document.querySelectorAll("[data-clone]").forEach((e) => e.remove())');
    await viewport(1280, 900);

    // 8b. one live runtime after fast switches: double clicks in the game
    // list (two loads at once), double "play", restart, pause, tab switches
    for (let i = 0; i < 4; i++) {
      await evalJs(`(() => { const e = document.querySelectorAll('#gamelist .entry'); e[${i % 2}].click(); e[${(i + 1) % 2}].click(); e[${i % 2}].click(); })()`);
      await sleep(i * 120);
      await evalJs(`document.querySelectorAll('#gamelist .entry')[${i % 2}].click()`);
      await waitFor(running);
      await evalJs(`(() => { const b = document.querySelector('#btn-play'); b.click(); b.click(); document.querySelector('#btn-restart').click(); })()`);
      await waitFor(running);
      await evalJs('__knp.ui.setPaused(true); __knp.ui.setPaused(false); __knp.ui.setPaused(false)');
      await setHidden(true); await sleep(60); await setHidden(false);
      await setHidden(true); await setHidden(false);
    }
    await waitFor(running);
    await sleep(600);
    const m0 = await evalJs('({ t: __knp.runtime.globalTicks, ms: performance.now() })');
    await sleep(2000);
    const m1 = await evalJs('({ t: __knp.runtime.globalTicks, ms: performance.now(), fps: __knp.runtime.frameRate, chains: __loops.chains(), ac: __loops.audioContexts() })');
    const tps = (m1.t - m0.t) / ((m1.ms - m0.ms) / 1000);
    ok(m1.chains === 1, `nach Spielwechseln/Doppelklicks/Neustart/Pause/Tabwechsel genau eine rAF-Kette (${m1.chains})`);
    ok(Math.abs(tps - m1.fps) <= m1.fps * 0.2, `Tick-Rate ${tps.toFixed(1)}/s = Frame-Rate ${m1.fps}`);
    ok(m1.ac <= 1, `höchstens ein offener AudioContext (${m1.ac})`);
  }

  // 9. folder input (webkitdirectory)
  await setFiles('#dirinput', [`${opt.corpus}/Tic-Tac-Cartman`]).catch((e) => console.log(`(Ordner-Upload: ${e.message})`));
  ok(await waitFor(`${running} && /tic/i.test(__knp.game?.name || __knp.game?.file || '')`, 8000), 'Ordner wählen (Tic-Tac-Cartman) lädt + startet');

  // 10. fullscreen via the button (user gesture)
  const r = await evalJs('(() => { const b = document.querySelector("#btn-full").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()');
  await click(r.x, r.y);
  if (await waitFor('!!document.fullscreenElement', 2000)) {
    await sleep(300);
    await clickAccuracy('Vollbild');
    await screenshot('04-vollbild');
    await evalJs('document.exitFullscreen()');
  } else {
    console.log(`(Vollbild im Headless-${browserName} nicht verfügbar)`);
  }

  // 11. extension controls (TGF installer folder tgf/mcad, frame 3 "Save":
  // edit boxes + buttons): placement in every scale mode, scrolled view,
  // fullscreen; typing goes into the edit box, not to the game
  const mcad = `${opt.corpus.replace(/\/sp\/SPGames_knp\/?$/, '')}/tgf/tgfcnc/mcad`;
  await setFiles('#dirinput', [mcad]).catch((e) => console.log(`(Ordner-Upload: ${e.message})`));
  if (await waitFor(`${running} && /mcad/i.test(__knp.game?.file || __knp.game?.name || '')`, 15000)) {
    await evalJs('(async () => { await __knp.play(2); __knp.ui.setPaused(true); })()');
    for (const mode of ['int', 'fill', '1']) {
      await evalJs(`__knp.ui.setScale('${mode}')`);
      await widgetAlignment(`mcad Frame 3 (${mode})`);
    }
    await evalJs(`__knp.ui.setScale('fill')`);
    // scrolled/offset view (simulated): controls follow the view mapping
    await evalJs('(() => { const rt = __knp.runtime; rt.view = { ...rt.view, scrollX: rt.view.scrollX + 37, scrollY: rt.view.scrollY + 21 }; rt.widgets.layout(); })()');
    await widgetAlignment('mcad, verschobene Ansicht');
    await evalJs('__knp.runtime.syncView(); __knp.runtime.render()');
    await screenshot('05-steuerelemente');
    await evalJs('__knp.ui.setPaused(false)');
    const edit = await evalJs(`(() => { const r = document.querySelector('.knp-widgets [data-object="Edit Object"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await click(edit.x, edit.y);
    await sleep(100);
    await drv.keyDown(K.A);
    const typed = await evalJs(`({ v: document.activeElement.value, down: __knp.runtime.input.down.has(65), pressed: __knp.runtime.input.pressed.has(65) })`);
    await drv.keyUp(K.A);
    ok(/a/i.test(typed.v || '') && !typed.down && !typed.pressed, `Tippen ins Eingabefeld: Text „${typed.v}“, Taste nicht im Spiel (${typed.down || typed.pressed ? 'durchgeschlagen' : 'ok'})`);
    const b = await evalJs('(() => { const b = document.querySelector("#btn-full").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()');
    await click(b.x, b.y);
    if (await waitFor('!!document.fullscreenElement', 2000)) {
      await sleep(300);
      await widgetAlignment('mcad Vollbild');
      await screenshot('05b-steuerelemente-vollbild');
      await evalJs('document.exitFullscreen()');
      await sleep(300);
    }
  } else {
    ok(false, 'mcad (Steuerelemente) nicht geladen');
  }

  // 11b. scroll bars of the controls (own elements in the Windows 9x look,
  // src/runtime/widgets.js ScrollBars; the same in Chrome and Firefox):
  // Net-Edit PRO (TGF installer folder tgf/nepro), frame 2, the edit box
  // "Main Area" with both bars, at a fractional scale
  await scrollBarChecks(mcad.replace(/mcad$/, 'nepro'));

  // 12. controls overlay ("Tastenbelegung"): Sonic 3D (Klik & Play
  // installer folder), frame 1 waits for fire 2 = S
  const sonic = `${opt.corpus.replace(/\/sp\/SPGames_knp\/?$/, '')}/kgames/sonic3d`;
  await setFiles('#dirinput', [sonic]).catch((e) => console.log(`(Ordner-Upload: ${e.message})`));
  if (await waitFor(`${running} && /sonic/i.test(__knp.game?.name || '') && __knp.frameIndex === 0`, 15000)) {
    const kb = await evalJs('(() => { const b = document.querySelector("#btn-keys").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()');
    const ov = `(() => { const o = document.querySelector('#controls'); const td = o.querySelector('.ci-body table td');
      return { open: !o.hidden && o.getBoundingClientRect().height > 0, first: td?.textContent, fx: td?.nextElementSibling?.textContent,
        frameRows: (() => { const h = o.querySelector('.ci-game'); let n = 0; for (let e = o.querySelector('.ci-frame'); e && e !== h; e = e.nextElementSibling) n += e.querySelectorAll('tr').length; return n; })(),
        game: !!o.querySelector('.ci-game'), paused: __knp.ui.isPaused(), on: document.querySelector('#btn-keys').classList.contains('on') }; })()`;
    await click(kb.x, kb.y);
    await sleep(150);
    const o1 = await evalJs(ov);
    await screenshot('07-tastenbelegung');
    ok(o1.open && o1.on && o1.paused, `Knopf „Tastenbelegung“ öffnet die Einblendung (Spiel pausiert: ${o1.paused})`);
    ok(/^S \((fire|Feuer) 2\)$/.test(o1.first || '') && /next screen|nächster Bildschirm/.test(o1.fx || '') && o1.frameRows === 1 && o1.game,
      `Inhalt Sonic 3D, erster Bildschirm: „${o1.first}“ -> „${o1.fx}“ (${o1.frameRows} Zeile), Abschnitt „ganzes Spiel“ vorhanden`);
    await drv.keyDown(K.S);
    await drv.keyDown(K.Left);
    const blocked = await evalJs('({ down: __knp.runtime.input.down.size, pressed: __knp.runtime.input.pressed.size, frame: __knp.frameIndex })');
    await drv.keyUp(K.S);
    await drv.keyUp(K.Left);
    ok(blocked.down === 0 && blocked.pressed === 0 && blocked.frame === 0, `Tasten bei offener Einblendung erreichen das Spiel nicht (gehalten ${blocked.down}, gedrückt ${blocked.pressed})`);
    await drv.keyDown(K.Esc);
    await drv.keyUp(K.Esc);
    await sleep(150);
    const o2 = await evalJs(ov);
    const t2 = await evalJs('__knp.ticks'); await sleep(300);
    ok(!o2.open && !o2.on && !o2.paused && (await evalJs('__knp.ticks')) > t2 && (await evalJs('__knp.runtime.input.enabled')), 'Esc schließt die Einblendung, Spiel läuft weiter');
    await click(kb.x, kb.y); await sleep(150);
    const o3 = (await evalJs(ov)).open;
    await click(kb.x, kb.y); await sleep(150);
    ok(o3 && !(await evalJs(ov)).open, 'erneuter Klick auf den Knopf schließt die Einblendung');
    // overlay open + "restart": the overlay closes, the new runtime runs
    // with keyboard (it used to run on behind the overlay, input locked)
    const btn = async (id) => { const b = await evalJs(`(() => { const r = document.querySelector('${id}').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`); await click(b.x, b.y); await sleep(200); };
    const ticking = async () => { const a = await evalJs('__knp.ticks'); await sleep(350); return (await evalJs('__knp.ticks')) > a; };
    await click(kb.x, kb.y); await sleep(150);
    await btn('#btn-restart');
    await waitFor(running);
    const r1 = await evalJs(`({ open: ${ov}.open, paused: __knp.ui.isPaused(), input: __knp.runtime.input.enabled, frame: __knp.frameIndex })`);
    ok(!r1.open && !r1.paused && r1.input && r1.frame === 0 && await ticking(), `Neustart bei offener Einblendung schließt sie, das Spiel läuft mit Tastatur (offen ${r1.open}, Pause ${r1.paused}, Eingabe ${r1.input})`);
    // overlay open, pause button twice, close: not paused; once: the user's pause stays
    await click(kb.x, kb.y); await sleep(150);
    await btn('#btn-pause'); await btn('#btn-pause');
    const p2 = await evalJs('__knp.ui.isPaused()');
    await click(kb.x, kb.y); await sleep(150);
    ok(p2 && !(await evalJs('__knp.ui.isPaused()')) && await ticking(), 'Einblendung offen, Pause-Knopf zweimal, schließen: Spiel läuft (hinter der Einblendung blieb es angehalten)');
    await click(kb.x, kb.y); await sleep(150);
    await btn('#btn-pause');
    await click(kb.x, kb.y); await sleep(150);
    const p3 = await evalJs(`({ paused: __knp.ui.isPaused(), on: document.querySelector('#btn-pause').classList.contains('on'), open: ${ov}.open })`);
    ok(!p3.open && p3.paused && p3.on && !(await ticking()), 'Einblendung offen, Pause-Knopf einmal, schließen: die Pause des Nutzers bleibt');
    await btn('#btn-pause');
    ok(!(await evalJs('__knp.ui.isPaused()')) && await ticking(), 'Pause-Knopf setzt fort');
    // now S reaches the game again: fire 2 -> next screen
    await drv.keyDown(K.S);
    await sleep(120);
    await drv.keyUp(K.S);
    ok(await waitFor('__knp.frameIndex === 1', 3000), `nach dem Schließen wirkt S wieder (Frame ${(await evalJs('__knp.frameIndex')) + 1})`);
    // the open overlay follows a frame change and narrow windows
    await evalJs('__knp.ui.setControlsOpen(true)');
    await sleep(500);
    const o4 = await evalJs(ov);
    await viewport(420, 700);
    await sleep(150);
    const narrow = await evalJs(`(() => { const p = document.querySelector('#controls .ci-panel').getBoundingClientRect();
      return { w: Math.round(p.width), fits: p.left >= 0 && p.right <= innerWidth + 1, overflow: document.documentElement.scrollWidth > innerWidth }; })()`);
    await screenshot('07b-tastenbelegung-schmal');
    await viewport(1280, 900);
    ok(o4.open && /(A|S) \((fire|Feuer) \d\)/.test(o4.first || '') && narrow.fits && !narrow.overflow,
      `Einblendung zeigt Frame 2 („${o4.first}“ -> „${o4.fx}“), passt bei 420 px (${narrow.w} px breit)`);
    await evalJs('__knp.ui.setControlsOpen(false)');
  } else {
    ok(false, 'Sonic 3D (Tastenbelegung) nicht geladen');
  }

  await languageChecks(pong);

  ok(drv.exceptions.length === 0, `keine JS-Ausnahmen${drv.exceptions.length ? `: ${drv.exceptions.slice(0, 3).join(' | ')}` : ''}`);
  await drv.close();
  console.log(failures ? `${failures} Fehler` : 'alles OK');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
