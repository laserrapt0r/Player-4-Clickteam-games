// UI/Eingabe-Check gegen einen laufenden Headless-Chrome (CDP), gestartet
// von tools/ui-check.sh. Prüft:
//   - Start der Seite (auch dist/knp-player.html per file://)
//   - Laden: einzelne EXE, Zip mit mehreren Spielen (Auswahl), Ordner
//   - Klickgenauigkeit: CDP-Klicks auf Objektmitten bei verschiedenen
//     Skalierungen/Fenstergrößen/Vollbild/Scrollposition landen in
//     Spielfeldkoordinaten im Objekt (input.lastClick)
//   - ein Klick auf einen Menüeintrag wechselt tatsächlich den Frame
//   - Tastatur: VK-Codes, Seitenmodifier, Loslassen bei Fokusverlust
//   - Erweiterungs-Steuerelemente (HTML über dem Canvas): Lage in allen
//     Skalierungen, verschoben und im Vollbild; Tippen erreicht das Spiel nicht
// Ausgabe: Zeilen "OK"/"FEHLER" + Screenshots in --out; Exit-Code 1 bei Fehlern.

import { writeFile } from 'node:fs/promises';

const opt = { chromePort: 9355, url: '', corpus: '', zip: '', out: '/out' };
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i], v = process.argv[i + 1];
  if (a === '--chrome-port') { opt.chromePort = +v; i++; }
  else if (a === '--url') { opt.url = v; i++; }
  else if (a === '--corpus') { opt.corpus = v; i++; } // host path (Chrome reads it)
  else if (a === '--zip') { opt.zip = v; i++; }       // host path of the test zip
  else if (a === '--out') { opt.out = v; i++; }
}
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
        this.events.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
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

let cdp, sid;
const send = (m, p) => cdp.send(m, p, sid);
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expr, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await evalJs(expr)) return true; } catch { /* page not ready */ }
    await sleep(150);
  }
  return false;
}
async function click(x, y, button = 'left') {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
  await sleep(30);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
}
async function screenshot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(`${opt.out}/${name}.png`, Buffer.from(r.data, 'base64'));
}
async function setFiles(selector, files) {
  const { root } = await send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await send('DOM.setFileInputFiles', { nodeId, files });
}
async function viewport(w, h) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await sleep(250);
}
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
    const cx = (o.x1 + o.x2) / 2, cy = (o.y1 + o.y2) / 2;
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

async function main() {
  const v = await (await fetch(`http://127.0.0.1:${opt.chromePort}/json/version`)).json();
  cdp = new CDP(v.webSocketDebuggerUrl);
  await cdp.open();
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  ({ sessionId: sid } = await cdp.send('Target.attachToTarget', { targetId, flatten: true }));
  await send('Page.enable');
  await send('Runtime.enable');
  await send('DOM.enable');
  await viewport(1280, 900);

  // 1. page start
  await send('Page.navigate', { url: opt.url });
  ok(await waitFor('typeof window.__knp === "object" && !!__knp.ui'), `Seite startet: ${opt.url}`);

  // 2. single EXE via file input
  const pong = `${opt.corpus}/South Pong/pong.exe`;
  await setFiles('#fileinput', [pong]);
  ok(await waitFor(running), 'Einzelne EXE (South Pong) laden + Spiel läuft');
  await sleep(800);
  await screenshot('01-pong');
  const t1 = await evalJs('__knp.ticks'); await sleep(500);
  ok((await evalJs('__knp.ticks')) > t1, 'Ticks laufen weiter');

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
  const key = async (type, k) => send('Input.dispatchKeyEvent', { type, ...k });
  await key('rawKeyDown', { key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18 });
  await key('rawKeyDown', { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 });
  await key('rawKeyDown', { key: 'F2', code: 'F2', windowsVirtualKeyCode: 113 });
  await key('rawKeyDown', { key: '8', code: 'Numpad8', windowsVirtualKeyCode: 104 });
  const downs = await evalJs('[...__knp.runtime.input.down].sort((a, b) => a - b).join(",")');
  ok(downs === '18,37,104,113,164', `Tastencodes Alt/Links/F2/Num8 -> VK ${downs}`);
  await evalJs('window.dispatchEvent(new Event("blur"))');
  ok((await evalJs('__knp.runtime.input.down.size')) === 0, 'Fokusverlust lässt alle Tasten los');
  for (const k of ['Alt', 'ArrowLeft', 'F2']) await key('keyUp', { key: k, code: k === 'Alt' ? 'AltLeft' : k });
  await key('keyUp', { key: '8', code: 'Numpad8' });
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
    console.log('(Vollbild im Headless-Chrome nicht verfügbar)');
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
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, text: 'a', unmodifiedText: 'a' });
    const typed = await evalJs(`({ v: document.activeElement.value, down: __knp.runtime.input.down.has(65), pressed: __knp.runtime.input.pressed.has(65) })`);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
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

  ok(cdp.events.length === 0, `keine JS-Ausnahmen${cdp.events.length ? `: ${cdp.events.slice(0, 3).join(' | ')}` : ''}`);
  await cdp.send('Target.closeTarget', { targetId });
  console.log(failures ? `${failures} Fehler` : 'alles OK');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
