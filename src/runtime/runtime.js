// The live game runtime: owns the tick loop, frame state, input, audio,
// players (score/lives), and delegates game logic to the event interpreter.
//
// RuntimeCore is DOM-free (frame switching, players, globals, the logical
// tick) so Node test drivers can run real games headlessly with their own
// input/audio stand-ins; Runtime adds canvas, keyboard/mouse, WebAudio, the
// requestAnimationFrame ticker and drawing.

import { FrameState } from './framestate.js';
import { coloursToScreen } from '../format/screencolour.js';
import { Input } from './input.js';
import { Audio } from './audio.js';
import { renderRuntime, computeView, fontSpec, textCell, coreFontCell, gdiCharWidths, gdiTextWidth, systemCharWidths } from './render.js';
import { OBJ } from './instance.js';
import { offstage } from './offstage.js';
import { telemetry } from './telemetry.js';
import { EventInterpreter } from './events/interpreter.js';
import { parseEvents } from '../format/loaders/events.js';
import { ByteReader } from '../format/bytereader.js';
import * as movementsModule from './movements/index.js';
import { VirtualFS } from './vfs.js';
import { WidgetHost } from './widgets.js';
import { MenuState, MENU_CMD } from './menubar.js';
import { parseGameBytes } from './subapp.js';
import { oldFormatKind } from '../format/oldgame.js';
import { videoCanvas } from './ext-apps.js';
import { t } from '../i18n.js';
import { frameTransition, createTransitionRun } from './transitions.js';

// what an object marked "global" hands over to the next frame
const GLOBAL_STATE = ['values', 'strings', 'flags', 'counterValue', 'counterMin', 'counterMax', 'textOverride', 'paragraphIndex'];
const globalKey = (inst) => `${inst.objectType}:${inst.item.name || `#${inst.handle}`}`;

export class RuntimeCore {
  constructor(game, { input, audio, log = console.log } = {}) {
    this.game = game;
    this.log = log;
    this.input = input;
    this.audio = audio;

    const header = game.header || {};
    this.frameRate = header.frameRate || 50;
    this.players = [];
    for (let i = 0; i < 4; i++) {
      this.players.push({
        score: header.initialScore ?? 0,
        lives: header.initialLives ?? 3,
        keys: this.input.playerKeys(header, i),
        controlsIgnored: false,
      });
    }
    this.resetGlobals();

    this.movementsModule = movementsModule;
    this.frameIndex = -1;
    this.frameState = null;
    this.events = null;
    this.qualifiers = new Map();
    this.running = false;
    this.paused = false;
    this.tickCount = 0;
    this.time = 0; // seconds since frame start
    this.timeOffset = 0; // set by the action "set timer"
    this.pendingFrameJump = null;
    this.ended = false;
    this.question = null;   // open question object (modal)
    this.textPrompt = null; // open text entry (modal)
    this.popup = null;      // open extension message box (kcpop, modal)
    this.popupQueue = [];
    this.widgets = null;    // HTML controls of extensions (browser only)
    // files of the game folder + saved writes (INI, kcfile, lists)
    this.vfs = new VirtualFS(game.externalFiles, game.name || 'game');
    this.menu = new MenuState(game); // Menüleiste (menubar.js)
    this.isSub = false;              // Unteranwendung (subapp.js): keine Telemetrie
    this.transition = null;          // laufender Frame-Übergang (transitions.js)
    // display: scroll position + window->playfield mapping for the mouse
    this.scrollX = 0;
    this.scrollY = 0;
    this.view = null;
  }

  resetGlobals() {
    const game = this.game;
    this.globalValues = (game.globalValues?.items || []).slice();
    this.globalStrings = (game.globalStrings?.items || []).slice();
    this.extGlobals = new Map(); // contents of global stores and arrays (ext-data.js)
    this.globalObjects = new Map(); // state of the objects marked "global", see below
    this.forgetObjects = true;      // the frame that is left now saves nothing
  }

  // Objects with the option "global object" keep their values, strings and
  // flags, counters their value and range, texts their contents from frame to
  // frame, and when a frame is restarted. The n-th copy hands over to the n-th
  // copy of the object of the same name and type; an object without a copy
  // leaves the older state alone. Position and animation start anew.
  saveGlobalObjects() {
    for (const list of this.frameState.byHandle.values()) {
      const saved = list.filter((i) => i.item.flags?.Global && !i.destroying).map((i) => Object.fromEntries(
        GLOBAL_STATE.map((key) => [key, Array.isArray(i[key]) ? i[key].slice() : i[key]])));
      if (saved.length) this.globalObjects.set(globalKey(list[0]), saved);
    }
  }

  restoreGlobalObjects() {
    if (!this.globalObjects.size) return;
    for (const list of this.frameState.byHandle.values()) {
      const saved = list[0]?.item.flags?.Global && this.globalObjects.get(globalKey(list[0]));
      if (!saved) continue;
      for (const [n, state] of saved.entries()) {
        if (!list[n]) break;
        for (const [key, v] of Object.entries(state)) if (v !== undefined) list[n][key] = Array.isArray(v) ? v.slice() : v;
      }
    }
  }

  resetPlayers() {
    const header = this.game.header || {};
    this.input.players = this.players; // the gamepad follows changed keys
    for (const [i, p] of this.players.entries()) {
      p.keys = this.input.playerKeys(header, i);
      p.score = header.initialScore ?? 0;
      p.lives = header.initialLives ?? 3;
      p.controlsIgnored = false;
    }
  }

  // Synchronous frame switch. Returns false when the index is outside the
  // frame list (application ends, like the Clickteam runtime).
  // restartAfterFadeIn (set by tick): this is the start that follows the
  // frame's fade-in program; it is the same frame start for telemetry and
  // log, and the frame has not ended in between.
  startFrame(index) {
    const afterFadeIn = this.restartAfterFadeIn === true;
    this.restartAfterFadeIn = false;
    this.transition = null;
    if (!this.canvas) { this.scrollX = 0; this.scrollY = 0; this.view = null; }
    if (this.events && this.frameState && !afterFadeIn) {
      // anaconda set_frame: "end of frame" is generated before detaching
      try { this.events.endOfFrame(); } catch (e) { telemetry.error('endOfFrame', e); }
    }
    if (this.frameState && !afterFadeIn && !this.forgetObjects) this.saveGlobalObjects();
    this.forgetObjects = false;
    // Clickteam: samples and music stop at frame change unless the app has
    // "play samples over frames" (audio.js decides)
    this.audio.frameChanged?.();
    for (const p of this.players) p.controlsIgnored = false;
    if (index < 0 || index >= this.game.frames.length) {
      this.endOfApplication();
      if (!this.isSub) telemetry.endReason = `Sprung zu Frame ${index + 1} (von ${this.game.frames.length}) aus Frame ${this.frameIndex + 1}`;
      this.destroyExtensions();
      this.log(t('rt.ended'));
      this.running = false;
      this.ended = true;
      return false;
    }
    this.destroyExtensions();
    const frame = this.game.frames[index];
    if (this.game.imagesOf) this.game.images = this.game.imagesOf(frame); // palette of the frame
    this.frameIndex = index;
    this.tickCount = 0;
    this.time = 0;
    this.timeOffset = 0;
    this.paused = false;
    this.pauseTicks = 0;
    this.question = null;
    // Klik & Play: Bild-/Animationsframes laufen ohne Menüleiste (menubar.js)
    this.menu.frameChanged(frame);
    this.textPrompt = null;
    this.popup = null;
    this.popupQueue = [];
    this.widgets?.clear();
    this.frameState = new FrameState(this, frame);

    // event tables are per frame
    this.events = null;
    try {
      if (frame.eventsData) {
        const parsed = parseEvents(new ByteReader(frame.eventsData), {
          unicode: this.game.unicode,
          build: this.game.productBuild,
          twoFivePlus: this.game.twoFivePlus,
        });
        if (this.game.screenBits) coloursToScreen(parsed, this.game.screenBits);
        this.buildQualifiers(parsed);
        this.events = new EventInterpreter(this, parsed);
      } else if (frame.parsedEvents) {
        // older products (TGF/CnC/MMF 1.x): converted by format/oldevents.js
        this.buildQualifiers(frame.parsedEvents);
        this.events = new EventInterpreter(this, frame.parsedEvents);
      }
    } catch (e) {
      this.log(t('rt.eventsFailed', { detail: e.message }));
      telemetry.error('events-init', e);
    }

    try {
      this.frameState.populate();
      this.restoreGlobalObjects();
    } catch (e) {
      this.log(t('rt.frameSetup', { detail: e.message }));
      telemetry.error('populate', e);
    }
    this.running = true;
    if (afterFadeIn) return true;
    if (!this.isSub) telemetry.frameStarted(index, frame.name);
    this.log(t('rt.frameStarted', { n: index + 1, name: frame.name }));
    const fadeIn = this.isSub ? null : frameTransition(frame, 'in');
    if (fadeIn) this.transition = { kind: 'in', index, frame, spec: fadeIn, run: null };
    return true;
  }

  buildQualifiers(parsedEvents) {
    this.qualifiers = new Map();
    for (const q of parsedEvents.qualifiers || []) {
      // objects belonging to qualifier: all frameItems whose qualifier
      // list includes this qualifier id and matching type
      const members = [];
      for (const [handle, item] of this.game.frameItems) {
        const quals = item.properties?.qualifiers || [];
        if (item.objectType === q.type && quals.includes(q.qualifier)) {
          members.push(handle);
        }
      }
      this.qualifiers.set(q.qualifier & 2047, members);
    }
  }

  // Tick with exception accounting: a throwing tick is counted and reported
  // (telemetry + log, once per message) and the loop keeps running.
  // Test-Hook für Szenarien mit "clock": "ticks" (browser-sweep.mjs):
  // Tasten zu festen Ticks seit Start, wie test/headless.mjs sie setzt ->
  // gleicher Ablauf unabhängig von der Wanduhr. list: [{ tick, vk, down }]
  scheduleInput(list) {
    this.inputScript = list.slice().sort((a, b) => a.tick - b.tick || (b.down ? 1 : 0) - (a.down ? 1 : 0));
  }

  safeTick() {
    const q = this.inputScript;
    while (q?.length && q[0].tick <= (this.globalTicks ?? 0)) {
      const k = q.shift();
      if (k.down) (this.input.pressVk ?? this.input.press).call(this.input, k.vk);
      else (this.input.releaseVk ?? this.input.release).call(this.input, k.vk);
    }
    this.globalTicks = (this.globalTicks ?? 0) + 1;
    try {
      this.tick();
    } catch (e) {
      if (!this.isSub) telemetry.tickErrors++;
      const entry = telemetry.error('tick', e);
      if (entry.count === 1) this.log(t('rt.tickError', { detail: e.message }));
      this.input.endTick();
    }
    if (!this.isSub) telemetry.ticks++;
  }

  // Aufräumen von Objekten mit eigenem Zustand außerhalb des Frames
  // (Unteranwendungen, Video) beim Frame-Wechsel und Programmende
  destroyExtensions() {
    for (const inst of this.frameState?.instances || []) {
      try { inst.extDef?.destroy?.(inst, this); } catch (e) { telemetry.error('destroy', e); }
    }
  }

  // "Ende der Anwendung" (Game.EndOfApplication, anaconda TrueCondition):
  // einmal, bevor die Anwendung endet
  endOfApplication() {
    if (this.endOfAppDone || !this.events) return;
    this.endOfAppDone = true;
    try { this.events.generateEvent('EndOfApplication'); } catch (e) { telemetry.error('EndOfApplication', e); }
  }

  // --- Menüleiste (menubar.js) ---
  // gepufferte Auswahl und Kürzel zu Beginn des Ticks auswerten
  processMenu() {
    const m = this.menu;
    if (!m.present) return;
    m.pollAccelerators(this.input);
    for (const id of m.take()) {
      m.selected.push({ id, text: m.state(id)?.text ?? '', tick: this.tickCount });
      if (!this.isSub) telemetry.note('menu', { id, text: m.state(id)?.text ?? '' });
      const handled = this.events?.menuSelected(id) ?? false;
      if (!handled) this.menuDefault(id);
    }
  }

  // Standardbefehle der Laufzeit (nur ohne eigene Ereignisse des Spiels)
  menuDefault(id) {
    const m = this.menu;
    switch (id) {
      case MENU_CMD.QUIT: this.endApplication(); break;
      case MENU_CMD.NEW: this.restartApplication(); break;
      case MENU_CMD.PAUSE: this.pause(null); break;
      case MENU_CMD.SAMPLES: {
        const on = !(m.state(id)?.checked ?? true);
        m.setChecked(id, on);
        this.audio.setSamplesOn?.(on);
        break;
      }
      case MENU_CMD.MUSIC: {
        const on = !(m.state(id)?.checked ?? true);
        m.setChecked(id, on);
        this.audio.setMusicOn?.(on);
        break;
      }
      case MENU_CMD.HIDE: m.setVisible(!m.visible); this.onMenuChange?.(); break; // F8 schaltet um
      case MENU_CMD.FULLSCREEN: this.onFullscreen?.(); break;
      case MENU_CMD.ABOUT:
        this.openPopup({
          title: t('rt.about'), titleKey: 'rt.about', text: [this.game.name, this.game.author, this.game.copyright].filter(Boolean).join('\n'),
          buttons: [t('btn.ok')], buttonKeys: ['btn.ok'], icon: 2, cancel: 0, done() {},
        });
        break;
      default:
        this.log(id >= 1009 && id <= 1025
          ? t('rt.menuStd', { id, text: m.state(id)?.text ?? '' })
          : t('rt.menuNoEvent', { id, text: m.state(id)?.text ?? '' }));
    }
  }

  // ExecuteFixedProgram / kcfile "Programm starten": ein Spiel aus dem
  // geladenen Ordner wird anstelle des laufenden geladen (Browser:
  // onExecuteProgram, app.js), alles andere nur protokolliert.
  executeProgram(path, command = '') {
    let hit = this.vfs.find(path);
    // TGF/CnC-EXE ist nur die Laufzeit: das Spiel ist die .cca/.gam daneben
    if (hit && oldFormatKind(hit.data) === 'runtime') {
      const base = hit.name.replace(/\.[^./]*$/, '');
      hit = this.vfs.find(`${base}.cca`) ?? this.vfs.find(`${base}.gam`) ?? hit;
    }
    let ok = false;
    if (hit) {
      try { parseGameBytes(hit.data); ok = true; } catch { ok = false; }
    }
    const rel = hit ? hit.name.replace(/^\/GAME\//i, '') : null;
    if (!this.isSub) telemetry.note('execute', { path: String(path), command: String(command ?? ''), found: rel, game: ok });
    if (ok && this.onExecuteProgram) {
      this.log(t('rt.execLoad', { path, rel }));
      this.onExecuteProgram(rel, hit.data);
      return true;
    }
    this.log(t('rt.execIgnored', { cmd: `${path}${command ? ` ${command}` : ''}`, reason: t(hit ? (ok ? 'rt.execNoLoad' : 'rt.execNotGame') : 'rt.notInFolder') }));
    return false;
  }

  // Frame transitions (transitions.js; what is measured on the original
  // and what is assumed is told apart there).
  // Fade-in program of The Games Factory / Click & Create: the frame runs
  // its first loop - that is the picture the wipe reveals, and what the
  // loop started to play is cut off again -, then only the program runs,
  // tick by tick, and when it ends the frame starts once more from the
  // beginning.
  // Timed transition (Multimedia Fusion): the frame stands still for the
  // stored duration - before its first loop (fade in) or after the loop
  // that asked for another frame (fade out).
  tick() {
    const tr = this.transition;
    if (!tr) { this.frameTick(); return; }
    if (tr.kind === 'in' && !tr.run) {
      if (tr.spec.events) {
        this.transition = null;
        this.frameTick();
        // the first loop left the frame, ended the game or opened a dialog:
        // no wipe
        if (this.transition || !this.running || this.frameState?.frame !== tr.frame
            || this.events?.suspended || this.question || this.textPrompt || this.popup) return;
        this.audio.frameChanged?.();
        this.transition = tr;
      }
      tr.run = createTransitionRun(this, tr.frame, tr.spec, 'in');
      this.transitionStarted?.(tr);
      if (tr.spec.events) return;
    }
    const more = tr.run.tick();
    this.input.endTick();
    if (more) return;
    this.transition = null;
    if (tr.kind === 'out') this.changeFrame(tr.target);
    else if (tr.spec.events) { this.restartAfterFadeIn = true; this.changeFrame(tr.index); }
  }

  frameTick() {
    if (this.events?.suspended) return; // waiting for a modal dialog
    if (this.question) {
      // modal question (anaconda pause(-2)): nothing else runs
      this.updateQuestion();
      this.input.endTick();
      return;
    }
    if (this.textPrompt) {
      this.updateTextPrompt();
      this.input.endTick();
      return;
    }
    if (this.pauseTicks > 0) { // TimeX "pause for n ms"
      this.pauseTicks--;
      this.input.endTick();
      return;
    }
    if (this.paused) {
      // paused application: only the resume key is watched (and the menu:
      // "Pause" again resumes)
      if (this.menu.present && this.menu.queue.includes(MENU_CMD.PAUSE)) {
        this.menu.queue = this.menu.queue.filter((id) => id !== MENU_CMD.PAUSE);
        this.paused = false;
      }
      if (this.pauseKey == null ? this.input.anyPressed : this.input.wasPressed(this.pauseKey)) {
        this.paused = false;
      }
      if (!this.paused) this.resumedAt = this.tickCount + 1; // "Application resumed"
      this.input.endTick();
      return;
    }
    this.tickCount++;
    this.time = this.tickCount / this.frameRate + this.timeOffset;
    this.processMenu();
    if (!this.running) { this.input.endTick(); return; }

    // 1. movements + animations (+ extension objects' own update)
    for (const inst of [...this.frameState.instances]) {
      if (inst.destroying === true) continue;
      const { far } = inst; // as seen at the end of the last tick's movement
      if (far === 'gone' && offstage(this, inst) === 'gone') { this.frameState.destroyInstance(inst, true); continue; }
      if (inst.extDef?.update) inst.extDef.update(inst, this);
      // an object playing its disappearing animation no longer moves
      // (anaconda Instance.update; Memories of Bagman destroys its
      // 'falling_hero' at frame start - still falling, it reached the floor
      // and cost a life before the level began)
      if (inst.movement && inst.movementEnabled && !inst.destroying && !far) inst.movement.update();
      if (inst.objectType === OBJ.ACTIVE) inst.far = offstage(this, inst);
      if (inst.animations) inst.updateAnimation(1);
    }
    // 2. events (a modal extension dialog suspends them, see answerPopup)
    if (this.events) {
      this.events.loop();
      if (this.events.suspended) {
        this.events.resumeStack.push(() => this.finishTick());
        return;
      }
    }
    this.finishTick();
  }

  finishTick() {
    // A question object placed in the frame that is "visible at start" (new
    // flags bit 3) asks itself right away, after the start-of-frame events
    // ran; a hidden one waits for its "ask question" action. Seen on the
    // original: AWESOME-O frame 1 (flag set) opens with "Menu/Start/Quit",
    // Tic-Tac-Cartman frame 2 (flag clear) shows only the question its
    // events ask. TGF/Click & Create keep the flag in the object header
    // (tgf.js): all their question objects in the corpus are hidden at
    // start, like the "GAME OVER" question in the levels of Memories of
    // Bagman.
    if (this.tickCount === 1 && !this.question && this.pendingFrameJump === null) {
      const q = this.frameState.allActive().find((i) => i.objectType === OBJ.QUESTION && i.visible);
      if (q) this.askQuestion(q, q.x, q.y);
    }
    // 3. frame jump requested by an action?
    if (this.pendingFrameJump !== null) {
      const target = this.pendingFrameJump;
      this.pendingFrameJump = null;
      const frame = this.frameState?.frame;
      const fadeOut = this.isSub || !this.running ? null : frameTransition(frame, 'out');
      if (fadeOut) {
        this.transition = { kind: 'out', target, frame, spec: fadeOut, run: createTransitionRun(this, frame, fadeOut, 'out') };
        this.transitionStarted?.(this.transition);
      } else {
        this.changeFrame(target);
      }
    }
    this.input.endTick();
  }

  // overridden by the browser runtime (ticker restart)
  changeFrame(target) { this.startFrame(target); }

  // --- actions API used by the event interpreter ---

  jumpToFrame(index) { this.pendingFrameJump = index; }
  nextFrame() { this.jumpToFrame(this.frameIndex + 1); }
  previousFrame() { this.jumpToFrame(Math.max(0, this.frameIndex - 1)); }
  restartFrame() { this.jumpToFrame(this.frameIndex); }
  restartApplication() {
    this.resetPlayers();
    this.resetGlobals();
    this.jumpToFrame(0);
  }
  pause(key = null) {
    this.paused = true;
    this.pauseKey = key;
  }
  endApplication() {
    if (this.ended) return;
    this.endOfApplication();
    if (!this.isSub) telemetry.endReason = `EndApplication in Frame ${this.frameIndex + 1}`;
    this.running = false;
    this.ended = true;
    this.destroyExtensions();
    this.audio.stopAll?.();
    this.log(t('rt.ended'));
  }

  // --- question object ---

  // text width in px for a font spec: the GDI widths where a table has the
  // face (System, bitmap and core faces), else an estimate; the browser
  // runtime measures those
  measureText(text, spec) {
    const gdi = spec.system ? systemCharWidths() : gdiCharWidths(spec.face, spec.size, spec.bold, spec.italic);
    return gdi ? gdiTextWidth(gdi, String(text)) : String(text).length * spec.size * 0.55;
  }
  // line height (Windows tmHeight) of a font spec
  textLineHeight(spec) {
    // (System and the other bitmap faces: the cell of the size GDI picks -
    // "Courier" is a bitmap face there, not Courier New)
    const c = spec.system || spec.bitmap ? null : coreFontCell(spec.face, spec.size, spec.bold, spec.italic);
    return c ? c.ascent + c.descent : spec.lineHeight;
  }

  // Layout of the question box, measured on the original under Wine with
  // the real fonts (South Park Ultra frames 2, 58, 64 and AWESOME-O: System
  // font; Tic-Tac-Cartman: Arial 21/27 px and copies of it with other sizes
  // in the font bank, answers 4-48 px, question 4-21 px). From the line
  // heights tq/ta of question and answers and the width X of the letter "X"
  // in the answer font (the original measures exactly that):
  //  - question strip 3/2 tq high with a groove below it, buttons 3/2 ta
  //    high (1 px less drawn) and a quarter of that apart;
  //  - margin unit m = 3 * (X / 2 + 1), whole numbers: System 15, Arial
  //    27 px 27, 16 px 18, 40 px 42. A button is its widest text + 2 m wide,
  //    at least 64 (1 px less drawn); m + 1 px left of it and m right;
  //  - a question wider than that widens box and buttons: text + 2 tq - 2.
  // Ultra frame 2: 189 px question -> 219 wide, buttons 188; frame 58:
  // 225 px answer -> 285, buttons 254; AWESOME-O: 94, buttons 63;
  // Tic-Tac-Cartman: 258 px question -> 304, buttons 249 with 28/27 px
  // beside them. (x, y) is its top left corner.
  askQuestion(inst, x, y) {
    const paragraphs = inst.item.properties?.text?.paragraphs || [];
    if (!paragraphs.length) return;
    const qSpec = fontSpec(this.game, paragraphs[0].font);
    const aSpec = fontSpec(this.game, (paragraphs[1] || paragraphs[0]).font);
    const label = (p, spec) => {
      const lines = String(p.value ?? '').split(/\r\n|\r|\n/);
      const w = Math.max(...lines.map((l) => this.measureText(l, spec)));
      const lh = this.textLineHeight(spec);
      return { text: p.value ?? '', lines, color: p.color, spec, w, lh, h: lines.length * lh, relief: !!p.flags?.Relief };
    };
    const labels = [label(paragraphs[0], qSpec), ...paragraphs.slice(1).map((p) => label(p, aSpec))];
    const question = labels[0];
    const answerLabels = labels.slice(1);
    const hq = Math.floor(question.h * 3 / 2);
    const hb = Math.floor(Math.max(0, ...answerLabels.map((l) => l.h)) * 3 / 2);
    const gap = Math.max(2, hb >> 2);
    const m = 3 * (Math.floor(Math.round(this.measureText('X', aSpec)) / 2) + 1);
    const wb = Math.max(64, Math.ceil(Math.max(0, ...answerLabels.map((l) => l.w))) + 2 * m);
    const width = Math.max(Math.ceil(question.w) + 2 * question.lh - 2, wb + 2 * m);
    const height = 5 + hq + gap + answerLabels.length * (hb + gap);
    question.y = y + 3 + Math.floor((hq - question.h) / 2) - 1;
    inst.visible = true;
    inst.setPosition(x, y);
    inst.x1 = x; inst.y1 = y; inst.x2 = x + width; inst.y2 = y + height;
    const answers = answerLabels.map((l, id) => {
      const top = y + 4 + hq + gap + id * (hb + gap);
      l.y = top + Math.floor((hb - l.h) / 2) - 2;
      return {
        ...l, id, correct: !!paragraphs[id + 1].flags?.Correct,
        box: [x + m + 1, top, x + width - m, top + hb - 1],
      };
    });
    this.question = { inst, x, y, width, height, hq, label: question, answers, over: null };
  }

  updateQuestion() {
    const q = this.question;
    const { mouseX: mx, mouseY: my } = this.input;
    q.over = null;
    for (const a of q.answers) {
      if (mx >= a.box[0] && mx < a.box[2] && my >= a.box[1] && my < a.box[3]) q.over = a.id;
    }
    if (this.input.mouseClicked?.[0] && q.over !== null) this.answerQuestion(q.over);
  }

  // modal one-line text entry (kchisc "enter your name"): letters, digits,
  // space, backspace, Enter confirms
  askText(title, maxLength, done) {
    this.textPrompt = { title, text: '', maxLength: maxLength || 15, done };
  }

  updateTextPrompt() {
    const p = this.textPrompt;
    for (const vk of this.input.pressed || []) {
      if (vk === 13) {
        this.textPrompt = null;
        p.done(p.text);
        return;
      }
      if (vk === 8) p.text = p.text.slice(0, -1);
      else if (p.text.length < p.maxLength) {
        if ((vk >= 65 && vk <= 90) || (vk >= 48 && vk <= 57) || vk === 32) {
          const shift = this.input.isDown(16);
          const ch = String.fromCharCode(vk);
          p.text += vk >= 65 && !shift ? ch.toLowerCase() : ch;
        }
      }
    }
  }

  // --- extension message boxes (kcpop) ---
  // spec: { title, text, buttons: [label…], icon, done(index) }. The event
  // loop is suspended until the box is answered (blocking MessageBox).
  openPopup(spec) {
    this.events?.requestSuspend();
    if (this.popup) { this.popupQueue.push(spec); return; }
    this.popup = spec;
    this.showPopup?.(spec);
  }

  // index into spec.buttons
  // value: chosen file or typed name (file selectors)
  answerPopup(index, value) {
    const p = this.popup;
    if (!p) return;
    this.popup = null;
    this.hidePopup?.();
    try { p.done(index, value); } catch (e) { telemetry.error('popup', e); }
    if (this.popupQueue.length) {
      this.popup = this.popupQueue.shift();
      this.showPopup?.(this.popup);
      return;
    }
    if (this.events?.suspended) this.events.resume();
    else if (this.events) this.events.suspendRequested = false;
  }

  // id: 0-based answer index
  answerQuestion(id) {
    const q = this.question;
    if (!q || !q.answers[id]) return;
    this.question = null;
    q.inst.visible = false;
    this.events?.questionAnswered(q.inst, id + 1, q.answers[id].correct);
  }

  // Display/scroll API for the display actions: the window shows the
  // playfield from (scrollX, scrollY); render.js clamps it to the frame.
  get windowSize() {
    const h = this.game.header || {};
    return this.canvas ?? { width: h.windowWidth || 640, height: h.windowHeight || 480 };
  }
  centerDisplay(x, y) {
    if (x != null) this.centerDisplayX(x);
    if (y != null) this.centerDisplayY(y);
  }
  setDisplayCenter(x, y) { this.centerDisplay(x, y); } // name used by actions.js
  centerDisplayX(x) { this.scrollX = Math.round(x - this.windowSize.width / 2); this.syncView(); }
  centerDisplayY(y) { this.scrollY = Math.round(y - this.windowSize.height / 2); this.syncView(); }
  syncView() {
    const v = computeView(this.game, this.frameState?.frame, this.windowSize, this.scrollX, this.scrollY);
    this.scrollX = v.scrollX;
    this.scrollY = v.scrollY;
    this.view = v;
    this.frameState?.scrolledTo(v.scrollX, v.scrollY);
  }

  attachMovement(instance, index = 0) {
    const movements = instance.item.properties?.movements;
    if (!movements || !movements[index] || !this.movementsModule) return;
    instance.movementIndex = index;
    instance.movement = this.movementsModule.createMovement(this, instance, movements[index]);
    instance.movement?.ready?.();
  }
}

RuntimeCore.Core = RuntimeCore; // für Unteranwendungen (subapp.js)

// Browser runtimes with a running rAF chain (test hook __knp.tickers.size:
// more than one means an old runtime still ticks and draws on the canvas)
const liveTickers = new Set();
telemetry.tickers = liveTickers;

export class Runtime extends RuntimeCore {
  constructor(game, canvas, { log = console.log } = {}) {
    super(game, { input: new Input(canvas), audio: new Audio(game, { log }), log });
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.timer = null;
    this.uiPaused = false; // player's pause button (not the game's Pause action)
    this.input.header = game.header || null;
    this.input.toPlayfield = (cx, cy) => {
      const v = this.view;
      return v ? [cx - v.offX + v.scrollX, cy - v.offY + v.scrollY] : [cx, cy];
    };
    this.widgets = new WidgetHost(this, canvas);
  }

  showPopup(spec) {
    this.widgets.showDialog(spec, (i, value) => {
      this.answerPopup(i, value);
      try { this.render(); } catch (e) { telemetry.error('render', e); }
    });
  }

  hidePopup() { this.widgets.closeDialog(); }

  // Ton einer Unteranwendung: eigene Bänke, derselbe AudioContext
  createChildAudio(game) {
    return new Audio(game, { log: this.log, createContext: () => this.audio.ensureContext() });
  }

  renderChild(sub) { renderRuntime(sub); }

  // kcwctrl "window size": the canvas is the game window's client area
  setWindowSize(w, h) {
    const W = Math.max(1, Math.round(w ?? this.canvas.width));
    const H = Math.max(1, Math.round(h ?? this.canvas.height));
    // "resize display to fill window size": the picture is stretched to the
    // window (MMF 1.x) or fitted into it (Fusion 2); without the option the
    // window shows more or less of the frame (Mina of the Pirates / JonnyRPG)
    const flags = this.game.header?.flags;
    if (flags?.resizeDisplay ?? (flags?.value & 16)) {
      const { width, height } = this.canvas;
      const k = Math.min(W / width, H / height);
      this.displaySize = this.game.isOld ? { width: W, height: H } : { width: width * k, height: height * k };
      this.onResize?.();
      return;
    }
    if (W === this.canvas.width && H === this.canvas.height) return;
    this.canvas.width = W;
    this.canvas.height = H;
    this.syncView();
    this.onResize?.();
  }

  async startFrame(index) {
    // a stopped runtime (game switch, "play" again) stays dead: a late frame
    // change must not set it running again next to its successor
    if (this.stopped) return;
    this.stopTicker();
    this.scrollX = 0;
    this.scrollY = 0;
    this.readsScreen = false;
    if (!super.startFrame(index)) return;
    this.syncView();
    if (!this.uiPaused) this.startTicker();
    try { this.render(); } catch (e) { telemetry.error('render', e); }
  }

  // pause button of the player UI: stops ticking (and sound, see app.js)
  setUiPaused(paused) {
    this.uiPaused = !!paused;
    if (this.uiPaused) this.stopTicker();
    else if (this.running && !this.rafId) this.startTicker();
  }

  changeFrame(target) {
    this.startFrame(target).catch((e) => telemetry.error('startFrame', e));
  }

  // A transition begins (RuntimeCore.tick). The screen keeps the picture
  // it shows; for a fade in the frame's picture is drawn once and kept
  // beside it.
  transitionStarted(tr) {
    const copy = () => {
      const c = document.createElement('canvas');
      c.width = this.canvas.width;
      c.height = this.canvas.height;
      c.getContext('2d').drawImage(this.canvas, 0, 0);
      return c;
    };
    const draw = () => {
      try {
        renderRuntime(this);
        this.drawExtensions();
      } catch (e) { telemetry.error('render', e); }
    };
    // fade out: from the frame's last picture
    if (tr.kind !== 'in') draw();
    tr.old = copy();
    if (tr.kind === 'in') {
      draw();
      tr.picture = copy();
      this.paintWhole(tr.old, 1);
      // controls of the frame appear when the transition is over
      this.widgets.clear();
    }
    if (tr.spec.events) return;
    // timed transition: the two sides - the stored colour when the
    // transition asks for one (flag 1), else the picture on screen (fade
    // in) or black (fade out) - and the picture it works on
    const c = (tr.spec.flags & 1) && tr.spec.color;
    const colour = c ? `rgb(${c.r},${c.g},${c.b})` : '#000';
    tr.from = tr.kind === 'in' && c ? colour : tr.old;
    tr.to = tr.kind === 'in' ? tr.picture : colour;
    tr.stage = copy();
    this.putSide(tr.stage.getContext('2d'), tr.from, 0, 0, tr.stage.width, tr.stage.height);
  }

  // a part of one side of a timed transition (a colour or a picture)
  putSide(ctx, side, x, y, w, h, alpha = 1) {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    if (typeof side === 'string') {
      ctx.fillStyle = side;
      ctx.fillRect(x, y, w, h);
    } else {
      ctx.drawImage(side, x, y, w, h, x, y, w, h);
    }
    ctx.restore();
  }

  paintWhole(source, alpha) {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = alpha >= 1 ? 'copy' : 'source-over';
    if (typeof source === 'string') {
      ctx.fillStyle = source;
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    } else {
      ctx.drawImage(source, 0, 0);
    }
    ctx.restore();
  }

  renderTransition() {
    const tr = this.transition;
    if (!tr.run) return;
    if (!tr.spec.events) {
      // timed (transitions.js says which effects are measured)
      const W = tr.stage.width;
      const H = tr.stage.height;
      const sctx = tr.stage.getContext('2d');
      const st = tr.run.step(W, H);
      if (st.rects) {
        for (const [x, y, w, h] of st.rects) this.putSide(sctx, tr.to, x, y, Math.min(w, W - x), Math.min(h, H - y));
      } else if (st.zoom) {
        const [back, small] = st.zoom === 'to' ? [tr.from, tr.to] : [tr.to, tr.from];
        this.putSide(sctx, back, 0, 0, W, H);
        if (st.w >= 1 && st.h >= 1) {
          const x = (W - st.w) >> 1;
          const y = (H - st.h) >> 1;
          sctx.save();
          sctx.imageSmoothingEnabled = false;
          if (typeof small === 'string') { sctx.fillStyle = small; sctx.fillRect(x, y, st.w, st.h); } else sctx.drawImage(small, 0, 0, W, H, x, y, st.w, st.h);
          sctx.restore();
        }
      } else {
        this.putSide(sctx, tr.from, 0, 0, W, H);
        this.putSide(sctx, tr.to, 0, 0, W, H, st.blend);
      }
      this.paintWhole(tr.stage, 1);
      return;
    }
    // fade-in program: what the transition objects swept over since the
    // last picture now shows the new frame
    const v = this.view;
    const dx = (v?.offX ?? 0) - (v?.scrollX ?? 0);
    const dy = (v?.offY ?? 0) - (v?.scrollY ?? 0);
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    for (const [x, y, w, h] of tr.run.take()) ctx.drawImage(tr.picture, x + dx, y + dy, w, h, x + dx, y + dy, w, h);
    ctx.restore();
  }

  endApplication() {
    super.endApplication();
    this.stopTicker();
  }

  // Exactly one rAF chain per runtime: a new start ends the previous one, and
  // a callback of an ended chain (cancelled too late, held back while the
  // tab was hidden) stops instead of re-arming itself.
  startTicker() {
    this.stopTicker();
    const gen = this.tickerGen = (this.tickerGen || 0) + 1;
    liveTickers.add(this);
    const interval = 1000 / this.frameRate;
    let last = performance.now();
    let acc = 0;
    const step = (now) => {
      if (!this.running || gen !== this.tickerGen) return;
      this.rafId = requestAnimationFrame(step);
      acc += now - last;
      last = now;
      // catch up at most 3 ticks to avoid spiral of death
      let ticks = 0;
      while (acc >= interval && ticks < 3) {
        if (ticks && this.readsScreen) this.render(); // (GetPix)
        acc -= interval;
        ticks++;
        this.safeTick();
      }
      // no backlog: after a stall (busy machine, throttled background
      // window) the game goes on at normal speed instead of running three
      // ticks per display frame until the lost time is made up
      if (acc >= interval) acc = 0;
      if (ticks) {
        try {
          this.render();
        } catch (e) {
          telemetry.error('render', e);
        }
      }
    };
    this.rafId = requestAnimationFrame(step);
  }

  stopTicker() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.tickerGen = (this.tickerGen || 0) + 1;
    liveTickers.delete(this);
  }

  stop() {
    this.stopped = true;
    this.running = false;
    this.destroyExtensions();
    this.stopTicker();
    this.input.detach();
    this.audio.dispose();
    this.vfs.flush();
    this.widgets.destroy();
  }

  // Tick with exception accounting: a throwing tick is counted and reported

  // --- rendering ---

  // --- rendering (src/runtime/render.js) ---

  render() {
    if (this.transition) { this.renderTransition(); return; }
    renderRuntime(this);
    this.drawExtensions();
    if (this.question) this.drawQuestion();
    if (this.textPrompt) this.drawTextPrompt();
    this.widgets.layout();
  }

  // playfield -> canvas transform of the current view
  withPlayfield(fn) {
    const v = this.view;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate((v?.offX ?? 0) - (v?.scrollX ?? 0), (v?.offY ?? 0) - (v?.scrollY ?? 0));
    try { fn(ctx); } finally { ctx.restore(); }
  }

  // extension objects drawn here (render.js knows only built-in types):
  // kchisc hi-score tables, kcdraw surfaces; controls with an HTML widget (buttons, lists,
  // edits) are placed by WidgetHost.layout
  drawExtensions() {
    const list = this.frameState?.instances.filter((i) => i.ext && i.visible && !i.destroying && !i.widget && !i.extDef?.draw);
    if (!list?.length) return;
    const css = (c, d) => (c ? `rgb(${c.r | 0},${c.g | 0},${c.b | 0})` : d);
    this.withPlayfield((ctx) => {
      for (const inst of list) {
        const s = inst.ext;
        const font = `${s.font?.weight >= 600 ? 'bold ' : ''}${Math.abs(s.font?.height || 13)}px ${s.font?.faceName ? `"${s.font.faceName}", ` : ''}Arial, sans-serif`;
        ctx.font = font;
        ctx.textBaseline = 'middle';
        if (s.surface) { // kcdraw drawing surface
          ctx.drawImage(s.surface, inst.x1, inst.y1);
          continue;
        }
        if (s.subApp) { // Unteranwendung: eigenes Canvas
          const c = s.subApp.finished ? null : s.subApp.render();
          if (c) ctx.drawImage(c, inst.x1, inst.y1);
          continue;
        }
        if (s.video !== undefined) { // KCVFW (avi.js)
          const c = s.plays ? videoCanvas(inst) : null;
          if (c) ctx.drawImage(c, inst.x1, inst.y1, s.width || c.width, s.height || c.height);
          continue;
        }
        if (s.scores) {
          const rowH = s.height / s.scoreCount;
          ctx.fillStyle = css(s.color, '#000');
          s.scores.forEach(([name, score], i) => {
            const y = inst.y1 + rowH * (i + 0.5);
            const [left, right] = s.nameFirst ? [name, String(score)] : [String(score), name];
            ctx.textAlign = 'left';
            ctx.fillText(left, inst.x1, y);
            if (!s.hideScores) { ctx.textAlign = 'right'; ctx.fillText(right, inst.x1 + s.width, y); }
          });
        } else if (s.strings) {
          const pressed = this.input.mouseDown?.[0] && this.events?.mouseOver(inst);
          ctx.fillStyle = '#000';
          ctx.fillRect(inst.x1, inst.y1, s.width, s.height);
          ctx.fillStyle = pressed ? '#a0a0a0' : css(s.backColor, '#c0c0c0');
          ctx.fillRect(inst.x1 + 1, inst.y1 + 1, s.width - 2, s.height - 2);
          ctx.fillStyle = s.enabled?.[0] === false ? '#808080' : css(s.fontColor, '#000');
          ctx.textAlign = 'center';
          ctx.fillText(s.strings?.[0] ?? '', inst.x1 + s.width / 2, inst.y1 + s.height / 2);
        }
      }
    });
  }

  drawTextPrompt() {
    const p = this.textPrompt;
    const ctx = this.ctx;
    const W = 400, H = 70;
    const x = Math.round((this.canvas.width - W) / 2), y = Math.round((this.canvas.height - H) / 2);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(x, y, W, H);
    ctx.fillStyle = '#c0c0c0';
    ctx.fillRect(x + 1, y + 1, W - 2, H - 2);
    ctx.fillStyle = '#fff';
    ctx.fillRect(x + 10, y + 36, W - 20, 22);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 13px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(typeof p.title === 'function' ? p.title() : p.title, x + W / 2, y + 18);
    ctx.font = '13px Arial, sans-serif';
    ctx.fillText(`${p.text}_`, x + W / 2, y + 47);
    ctx.restore();
  }

  measureText(text, spec) {
    const cell = textCell(this.ctx, spec);
    const stretch = cell.stretch || 1;
    // widths as GDI measures them where the table has the face (render.js)
    // and the system font's own table
    const gdi = spec.system ? systemCharWidths()
      : cell.exact && stretch === 1 ? gdiCharWidths(spec.face, spec.size, spec.bold, spec.italic) : null;
    if (gdi) return gdiTextWidth(gdi, String(text), (ch) => Math.round(this.ctx.measureText(ch).width));
    return this.ctx.measureText(String(text)).width * stretch;
  }

  textLineHeight(spec) { return textCell(this.ctx, spec).lineHeight; }

  // Question box as the original draws it: grey panel with a raised 3D
  // edge, the question in a strip with a groove below, one raised button
  // per answer (sunken while the mouse is held on it), texts centred.
  drawQuestion() {
    const q = this.question;
    const v = this.view;
    const ctx = this.ctx;
    const css = (c) => (c ? `rgb(${c.r | 0},${c.g | 0},${c.b | 0})` : '#000');
    const FACE = '#c0c0c0', LIGHT = '#fff', DARK = '#808080';
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate((v?.offX ?? 0) - (v?.scrollX ?? 0), (v?.offY ?? 0) - (v?.scrollY ?? 0));
    const rect = (c, x, y, w, h) => { ctx.fillStyle = c; ctx.fillRect(x, y, w, h); };
    // raised (or sunken) panel: 2 px light at the top/left, 2 px dark at
    // the bottom/right, inside the rows/columns `inset` leaves free
    const bevel = (x1, y1, x2, y2, inset, sunken) => {
      rect(FACE, x1, y1, x2 - x1, y2 - y1);
      rect(sunken ? DARK : LIGHT, x1 + inset, y1 + inset, x2 - x1 - inset, 2);
      rect(sunken ? DARK : LIGHT, x1 + inset, y1 + inset, 2, y2 - y1 - inset);
      rect(sunken ? LIGHT : DARK, x1 + inset, y2 - 2, x2 - x1 - inset, 2);
      rect(sunken ? LIGHT : DARK, x2 - 2, y1 + inset, 2, y2 - y1 - inset);
    };
    const text = (l, dx = 0) => {
      const cell = textCell(ctx, l.spec);
      const stretch = cell.stretch || 1;
      ctx.textAlign = 'center';
      const cx = Math.round(q.x + q.width / 2) + dx;
      l.lines.forEach((line, i) => {
        const ly = l.y + i * l.lh + cell.base + dx;
        ctx.save();
        ctx.translate(cx, 0);
        if (stretch !== 1) ctx.scale(stretch, 1);
        if (l.relief) { ctx.fillStyle = LIGHT; ctx.fillText(line, 1 / stretch, ly + 1); }
        ctx.fillStyle = css(l.color);
        ctx.fillText(line, 0, ly);
        ctx.restore();
      });
      ctx.textAlign = 'left';
    };
    bevel(q.x, q.y, q.x + q.width, q.y + q.height, 1, false);
    rect(DARK, q.x + 3, q.y + 2 + q.hq, q.width - 5, 1);
    rect(LIGHT, q.x + 3, q.y + 3 + q.hq, q.width - 5, 1);
    text(q.label);
    for (const a of q.answers) {
      const pressed = a.id === q.over && !!this.input.mouseDown?.[0];
      bevel(a.box[0], a.box[1], a.box[2], a.box[3], 0, pressed);
      text(a, pressed ? 1 : 0);
    }
    ctx.restore();
  }

  // playfield rectangle currently visible in the window
  get displayLeft() { return this.view?.scrollX ?? 0; }
  get displayTop() { return this.view?.scrollY ?? 0; }
  get displayRight() { return (this.view?.scrollX ?? 0) + Math.min(this.canvas.width, this.view?.frameWidth ?? this.canvas.width); }
  get displayBottom() { return (this.view?.scrollY ?? 0) + Math.min(this.canvas.height, this.view?.frameHeight ?? this.canvas.height); }

  setCursorVisible(visible) { this.canvas.style.cursor = visible ? '' : 'none'; }

}
