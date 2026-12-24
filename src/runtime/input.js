// Keyboard/mouse/gamepad state. Keys are tracked as Windows virtual-key
// codes (what the game data uses); mouse positions in playfield coordinates
// (the runtime installs toPlayfield() for centering/scrolling).

// Default player controls (Fusion defaults: arrows + shift/ctrl/space/enter)
const DEFAULT_KEYS = {
  up: 38, down: 40, left: 37, right: 39,
  button1: 16 /* shift */, button2: 17 /* ctrl */, button3: 32, button4: 13,
};

// browser KeyboardEvent.code -> Windows VK. Modifiers also set their
// left/right specific codes (VK_LSHIFT 160 … VK_RMENU 165), see SIDE_VK.
export const CODE_TO_VK = {
  ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
  ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17,
  AltLeft: 18, AltRight: 18, MetaLeft: 91, MetaRight: 92, OSLeft: 91, OSRight: 92, ContextMenu: 93,
  Space: 32, Enter: 13, NumpadEnter: 13, Escape: 27, Backspace: 8, Tab: 9,
  Pause: 19, CapsLock: 20, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  Insert: 45, Delete: 46, PrintScreen: 44, ScrollLock: 145, NumLock: 144,
  Numpad0: 96, Numpad1: 97, Numpad2: 98, Numpad3: 99, Numpad4: 100,
  Numpad5: 101, Numpad6: 102, Numpad7: 103, Numpad8: 104, Numpad9: 105,
  NumpadMultiply: 106, NumpadAdd: 107, NumpadSubtract: 109,
  NumpadDecimal: 110, NumpadComma: 110, NumpadDivide: 111, NumpadEqual: 187,
  F1: 112, F2: 113, F3: 114, F4: 115, F5: 116, F6: 117, F7: 118, F8: 119,
  F9: 120, F10: 121, F11: 122, F12: 123,
  Semicolon: 186, Equal: 187, Comma: 188, Minus: 189, Period: 190,
  Slash: 191, Backquote: 192, BracketLeft: 219, Backslash: 220,
  BracketRight: 221, Quote: 222, IntlBackslash: 226, IntlRo: 193, IntlYen: 220,
};
for (let i = 0; i < 26; i++) CODE_TO_VK[`Key${String.fromCharCode(65 + i)}`] = 65 + i;
for (let i = 0; i < 10; i++) CODE_TO_VK[`Digit${i}`] = 48 + i;

const SIDE_VK = {
  ShiftLeft: 160, ShiftRight: 161, ControlLeft: 162, ControlRight: 163, AltLeft: 164, AltRight: 165,
};

// keys the browser should keep (fullscreen, devtools); everything else
// mapped is swallowed while the game has the keyboard
const BROWSER_KEYS = new Set(['F11', 'F12']);

// Fallback for keyboards/layouts that report an empty code: key name -> VK
const KEY_TO_VK = {
  ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, ' ': 32, Enter: 13,
  Escape: 27, Shift: 16, Control: 17, Alt: 18, Backspace: 8, Tab: 9,
};

export class Input {
  constructor(target) {
    this.down = new Set();       // VK codes currently held (keyboard)
    this.padDown = new Set();    // VK codes held via gamepad
    this.pressed = new Set();    // VK codes pressed since last tick
    this.anyPressed = false;
    this.lastKey = 0;            // last pressed VK
    this.mouseX = 0;             // playfield coordinates
    this.mouseY = 0;
    this.windowX = 0;            // window (canvas) coordinates
    this.windowY = 0;
    this.mouseDown = [false, false, false];
    this.mouseClicked = [false, false, false];
    this.mouseDblClicked = [false, false, false];
    this.mouseWheel = 0;         // accumulated wheel steps this tick (+ = up)
    this.wheelUp = false;
    this.wheelDown = false;
    this.lastClick = null;       // {x, y, button, double} (playfield, for tests)
    this.enabled = true;         // false while the UI has the keyboard
    this.header = null;          // app header (player controls), set by runtime
    this.toPlayfield = null;     // (canvasX, canvasY) -> [x, y], set by runtime
    this.target = target;
    this._listeners = [];
    this._padPrev = [];
    this.attach(target);
  }

  // client (CSS px) -> canvas pixel -> playfield
  _updateMouse(e) {
    const t = this.target;
    const r = t.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const cx = ((e.clientX - r.left) / r.width) * t.width;
    const cy = ((e.clientY - r.top) / r.height) * t.height;
    this.windowX = cx;
    this.windowY = cy;
    this._placeMouse();
  }

  // The pointer keeps its place in the window: when the view scrolls under
  // a resting mouse its playfield position changes.
  _placeMouse() {
    const [x, y] = this.toPlayfield ? this.toPlayfield(this.windowX, this.windowY) : [this.windowX, this.windowY];
    this.mouseX = x;
    this.mouseY = y;
  }

  _releaseAll() {
    this.down.clear();
    this.padDown.clear();
    this.mouseDown = [false, false, false];
  }

  attach(target) {
    const on = (el, ev, fn, opts) => {
      el.addEventListener(ev, fn, opts);
      this._listeners.push([el, ev, fn, opts]);
    };
    const typing = (e) => {
      const el = e.target;
      return el && el !== target && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
    };
    on(window, 'keydown', (e) => {
      if (!this.enabled || typing(e) || e.metaKey) return;
      let vk = CODE_TO_VK[e.code];
      if (vk === undefined) vk = KEY_TO_VK[e.key];
      if (vk === undefined && e.key && e.key.length === 1) {
        const ch = e.key.toUpperCase().charCodeAt(0);
        if ((ch >= 65 && ch <= 90) || (ch >= 48 && ch <= 57)) vk = ch;
      }
      if (vk === undefined) return;
      if (!this.down.has(vk)) this.pressed.add(vk);
      this.down.add(vk);
      const side = SIDE_VK[e.code];
      if (side) {
        if (!this.down.has(side)) this.pressed.add(side);
        this.down.add(side);
      }
      this.anyPressed = true;
      this.lastKey = vk;
      if (!BROWSER_KEYS.has(e.code) && !(e.ctrlKey && /^Key[RWTNL]$/.test(e.code) && e.shiftKey)) e.preventDefault();
    });
    on(window, 'keyup', (e) => {
      let vk = CODE_TO_VK[e.code];
      if (vk === undefined) vk = KEY_TO_VK[e.key];
      if (vk === undefined && e.key && e.key.length === 1) vk = e.key.toUpperCase().charCodeAt(0);
      if (vk !== undefined) this.down.delete(vk);
      const side = SIDE_VK[e.code];
      if (side) {
        this.down.delete(side);
        // generic modifier stays down while the other side is held
        const other = { 160: 161, 161: 160, 162: 163, 163: 162, 164: 165, 165: 164 }[side];
        if (this.down.has(other)) this.down.add(vk);
      }
    });
    // no stuck keys/buttons when the page or window loses focus
    on(window, 'blur', () => this._releaseAll());
    on(document, 'visibilitychange', () => { if (document.hidden) this._releaseAll(); });

    // mouse: track everywhere (coordinates keep updating outside the
    // canvas like in a window), buttons start only on the canvas
    on(window, 'pointermove', (e) => this._updateMouse(e), { passive: true });
    on(target, 'mousedown', (e) => {
      this._updateMouse(e);
      if (e.button < 3) {
        const b = e.button; // 0 left, 1 middle, 2 right (Fusion click order)
        this.mouseDown[b] = true;
        this.mouseClicked[b] = true;
        this.lastClick = { x: this.mouseX, y: this.mouseY, button: b, double: false };
      }
      if (e.button === 1) e.preventDefault(); // no autoscroll
    });
    on(window, 'mouseup', (e) => {
      if (e.button < 3) this.mouseDown[e.button] = false;
    });
    on(target, 'dblclick', (e) => {
      this._updateMouse(e);
      if (e.button < 3) {
        const b = e.button;
        this.mouseDblClicked[b] = true;
        this.lastClick = { x: this.mouseX, y: this.mouseY, button: b, double: true };
      }
    });
    on(target, 'wheel', (e) => {
      e.preventDefault();
      const steps = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
      this.mouseWheel += steps;
      if (steps > 0) this.wheelUp = true;
      if (steps < 0) this.wheelDown = true;
    }, { passive: false });
    on(target, 'contextmenu', (e) => e.preventDefault());
  }

  detach() {
    for (const [el, ev, fn, opts] of this._listeners) el.removeEventListener(ev, fn, opts);
    this._listeners = [];
    this._releaseAll();
  }

  isDown(vk) { return this.down.has(vk) || this.padDown.has(vk); }
  wasPressed(vk) { return this.pressed.has(vk); }

  // Player controls from the app header. Invalid entries fall back to the
  // Fusion defaults.
  playerKeys(header, player = 0) {
    const c = (header || this.header)?.controls?.[player];
    const k = c?.keys || {};
    const valid = (v) => typeof v === 'number' && v > 0 && v < 256;
    const out = {};
    for (const name of Object.keys(DEFAULT_KEYS)) out[name] = valid(k[name]) ? k[name] : DEFAULT_KEYS[name];
    return out;
  }

  // Gamepads drive the player controls (pad i -> player i): d-pad/left
  // stick = directions, face buttons = fire 1-4.
  pollGamepads() {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const held = new Set();
    for (let i = 0; i < Math.min(4, pads.length); i++) {
      const gp = pads[i];
      if (!gp || !gp.connected) continue;
      const keys = this.players?.[i]?.keys || this.playerKeys(this.header, i);
      const b = (n) => !!gp.buttons[n]?.pressed;
      const ax = gp.axes[0] || 0, ay = gp.axes[1] || 0;
      if (b(12) || ay < -0.5) held.add(keys.up);
      if (b(13) || ay > 0.5) held.add(keys.down);
      if (b(14) || ax < -0.5) held.add(keys.left);
      if (b(15) || ax > 0.5) held.add(keys.right);
      if (b(0)) held.add(keys.button1);
      if (b(1)) held.add(keys.button2);
      if (b(2)) held.add(keys.button3);
      if (b(3)) held.add(keys.button4);
      if (b(9)) held.add(13); // start -> Enter
    }
    for (const vk of held) {
      if (!this.padDown.has(vk) && !this.down.has(vk)) { this.pressed.add(vk); this.anyPressed = true; }
    }
    this.padDown = held;
  }

  // Test-Hook (RuntimeCore.scheduleInput): Taste wie ein keydown/keyup
  pressVk(vk) {
    if (!this.down.has(vk)) this.pressed.add(vk);
    this.down.add(vk);
    this.anyPressed = true;
    this.lastKey = vk;
  }

  releaseVk(vk) { this.down.delete(vk); }

  endTick() {
    this.pressed.clear();
    this.anyPressed = false;
    this.mouseClicked = [false, false, false];
    this.mouseDblClicked = [false, false, false];
    this.mouseWheel = 0;
    this.wheelUp = false;
    this.wheelDown = false;
    if (this.toPlayfield) this._placeMouse();
    if (Input.padsConnected) this.pollGamepads();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('gamepadconnected', () => { Input.padsConnected = true; });
}
