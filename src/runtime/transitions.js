// Frame transitions (fade in / fade out).
//
// The Games Factory / Click & Create store a transition as a small program
// inside the frame (format/tgf.js splitTransition): event rows plus the
// active objects they move across the playfield. The objects are never
// drawn; what they sweep over changes the screen.
//
// Measured on the original (Click & Create 32 bit under Wine, Twig frame 2,
// "rain" of 20x40 blocks from the right; blit log and sound log):
//  - The program runs at the tick rate of the game (one step every 21 ms,
//    like the frames before and after it), with the ordinary movements:
//    blocks at speed 100 advance 12.5 px per tick.
//  - Fade in: the last picture of the previous frame stays on screen. Each
//    tick the runtime copies, for every transition object, the rectangle
//    it covered before and after this tick's move from the new frame's
//    picture to the screen (32/33x40 px for the 20x40 blocks, clipped at
//    the frame). The first tick copies nothing (the blocks placed at
//    x = 640 are first seen as 615..640, two steps in).
//  - The new frame's picture is its state after the first event loop: the
//    start-of-frame events ran before the wipe began (their music is opened
//    at that moment and closed 13 ms later), and nothing in the frame
//    animates while the wipe runs.
//  - When the program says "next frame" the frame starts again from the
//    beginning: its start-of-frame music is opened a second time, and its
//    animations and timers count from there (a whole-frame blit, then the
//    usual per-object blits).
// Not measured: whether start-of-frame actions with a lasting effect
// (global values, score) count twice in the original as they do here; the
// music command does. The original's wipe ends about 3 ticks earlier than
// this run (which ends when the last object is 300 px outside the frame).
// Fade-out programs (rows with group flag 0x40) are not measured and not
// played: the frame changes at once, as before. format/tgf.js keeps them in
// frame.transitionOut. (All four games of the corpus that have one come
// with a 16-bit runtime, whose CNCS.DLL stops under Wine with "Hook
// problem..."; 32-bit runtimes of other games refuse their files.)
//
// A transition run is its own little runtime (RuntimeCore) on a frame made
// of the program's rows and objects, so movements, conditions and actions
// are the interpreter's own.

const MAX_TICKS = 1500; // 30 s: a program that never says "next frame"

function quietInput(input) {
  return new Proxy(input, {
    get(target, key) {
      if (key === 'endTick' || key === 'detach') return () => {};
      const v = target[key];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

const silentAudio = new Proxy({}, { get: () => () => undefined });

const box = (i) => [i.x1, i.y1, i.x2, i.y2];

export class TransitionRun {
  // rt: the game's runtime; frame: the frame the program belongs to;
  // program: { events, instances } (frame.transitionIn / transitionOut)
  constructor(rt, frame, program) {
    this.ticks = 0;
    this.done = false;
    this.rects = []; // playfield rectangles swept since the last take()
    const game = Object.create(rt.game);
    game.frames = [{
      name: frame.name, width: frame.width, height: frame.height,
      background: frame.background, flags: {}, palette: frame.palette, layers: [],
      instances: program.instances, eventsData: null, parsedEvents: program.events,
    }];
    game.externalFiles = null;
    game.menuData = null;
    const Core = rt.constructor.Core;
    const sub = new Core(game, { input: quietInput(rt.input), audio: silentAudio, log: () => {} });
    sub.isSub = true;
    sub.vfs = rt.vfs;
    sub.frameRate = rt.frameRate;
    // "next frame" (any frame change) ends the transition
    sub.changeFrame = () => { this.done = true; };
    sub.endApplication = () => { this.done = true; };
    this.sub = sub;
    try {
      sub.startFrame(0);
    } catch {
      this.done = true;
    }
    this.width = frame.width;
    this.height = frame.height;
  }

  // one step; returns true while the transition goes on
  tick() {
    if (this.done) return false;
    const sub = this.sub;
    const before = [];
    for (const inst of sub.frameState?.instances || []) if (!inst.destroying) before.push([inst, box(inst)]);
    sub.tick();
    this.ticks++;
    if (this.ticks > 1) {
      for (const [inst, b] of before) {
        const a = box(inst);
        const x1 = Math.max(0, Math.floor(Math.min(a[0], b[0])));
        const y1 = Math.max(0, Math.floor(Math.min(a[1], b[1])));
        const x2 = Math.min(this.width, Math.floor(Math.max(a[2], b[2])));
        const y2 = Math.min(this.height, Math.floor(Math.max(a[3], b[3])));
        if (x2 > x1 && y2 > y1) this.rects.push([x1, y1, x2 - x1, y2 - y1]);
      }
    }
    if (!sub.running || this.ticks >= MAX_TICKS) this.done = true;
    return !this.done;
  }

  take() {
    const r = this.rects;
    this.rects = [];
    return r;
  }
}

// Transitions of Multimedia Fusion (1.x frame chunks 0x333B/0x333C, the
// same data in Fusion 2): an effect of a transition module (name, e.g.
// 'FADE', 'ZOOM', 'BAND' of cctrans.dll) with a duration in milliseconds.
//
// Measured on the originals (Multimedia Fusion 1.x under Wine, window
// shots and blit log):
//  - Marcello's Life Preview frame 1, 'ZOOM' in, 2000 ms: the frame's
//    picture grows from the centre on black, 64 px wider every 0.2 s -
//    640 px in the stored 2 s -, redrawn every tick.
//  - The same frame, 'FADE' out, 4180 ms: brightness falls evenly to black
//    over the stored time (white at 231 after 0.38 s, 128 after 2.2 s, 8
//    after 3.98 s). Frame 2, 'FADE' in, 3610 ms: from black to the picture
//    in that time; the frame's animation only starts afterwards.
//  - The times add up: frame 1 leaves on a 15 s timer 15.1 s after its
//    fade in ended, the fade in of frame 2 follows the fade out at once -
//    a frame's clock starts when its fade in is over, and the frame stands
//    still during its fade out.
//  - Ultimate Computer Program frame 1, 'FADE' out, 970 ms: the same slope
//    (not explained: there the darkening stops after 0.6 s at 40 % and the
//    next frame appears 1.3 s after the start).
//  - RT Demo frame 1, 'BAND' out, 500 ms, parameter 10: ten vertical bands
//    of 64 px (640 / 10); each turns to the colour from its left edge, all
//    at the same pace: 12 px after 0.09 s, 28, 44 after 0.33 s, 58 after
//    0.45 s - the band width in the stored time.
//  - RT Demo frame 2, 'MOSA' in, 2000 ms, parameter 1: squares of 5 px on
//    a grid from the top left (128 x 96) show the new picture; their number
//    grows evenly with the time (3 % after 0.06 s, 98 % after 1.97 s). The
//    order is the same in every run and is the one of the C runtime's
//    rand() from its start value 1: column = rand() * columns >> 15, row =
//    rand() * rows >> 15; if that square already shows, the next free one
//    is taken from a bit field of all squares - from the byte of the drawn
//    square forwards (round the end) to the first byte with a free bit,
//    there the lowest. Ten shots of 380 to 12122 squares agree with this
//    square for square.
//  - Marcello's Life Preview frame 2, 'ZIGZ' out, 3500 ms, and frame 3,
//    'ZIGZ' in, 2000 ms, parameters 15, 0, 0: whole squares of 84 px, 8 x 6
//    on 640x480 (the last column and row cut off), row by row from the top
//    left, the first row to the right, the next one back, and so on; the
//    number of squares is 48 * elapsed / duration, rounded down.
//  - The same game, 'ZOOM' out, 2000 ms (frames 3 to 5): the old picture
//    shrinks to the centre over black, evenly - 93 % of the width after
//    0.14 s, 48 % after 1.05 s, 18 % after 1.64 s.
//  - Frame 6, 'DOOR' in, 10280 ms, and out, 2000 ms, parameter 0: a stripe
//    around the vertical centre line shows the other side and widens evenly
//    to both edges (half width 16 px after 0.51 s, 128 after 4.11 s, 315
//    after 10.12 s; out: 33 after 0.1 s, 305 after 1.8 s).
// Unmeasured approximations, shown as a plain blend over the stored
// duration: 'BAND' in, 'MOSA' out, 'ZIGZ' and 'DOOR' with other parameters
// than above (other start corner or direction), and every other effect of
// the module. Also assumed: flag 1 puts the stored colour on the other side
// (it is black in all measured cases), without it a fade in starts from the
// picture on screen; whether the frame's first loop runs before or after
// its fade in. A 'MOSA' or 'BAND' whose squares or bands do not divide the
// picture evenly is not measured either (here: the grid is cut off at the
// right and bottom like the one of 'ZIGZ'; bands are w / n wide, rounded
// down).
const i32At = (d, o) => (d && d.length >= o + 4 ? (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) : 0);
const i16At = (d, o) => (d && d.length >= o + 2 ? ((d[o] | (d[o + 1] << 8)) << 16) >> 16 : 0);

// edge of the square "spots" of MOSA and ZIGZ from their percentage
// (measured: 1 % -> 5 px, 15 % -> 84 px, both on 640x480)
const spotSize = (percent, w, h) => Math.max(1, (Math.floor(w * percent / 100) + Math.floor(h * percent / 100)) >> 1);

// The order in which MOSA shows its squares (measured, see above): the
// rand() of the Microsoft C runtime from start value 1 draws a column and a
// row; a square that already shows is replaced by the first free one in
// the bit field of all squares, searched bytewise forwards from the drawn
// square's byte, the lowest free bit of that byte.
export function mosaicOrder(cols, rows) {
  const count = cols * rows;
  const bytes = (count + 7) >> 3;
  const field = new Uint8Array(bytes);
  // squares that do not exist count as shown
  for (let i = count; i < bytes * 8; i++) field[i >> 3] |= 1 << (i & 7);
  let seed = 1;
  const rand = () => {
    seed = (Math.imul(seed, 214013) + 2531011) | 0;
    return (seed >>> 16) & 0x7fff;
  };
  let left = count;
  return {
    count,
    next() {
      if (left <= 0) return -1;
      const x = (rand() * cols) >> 15;
      const y = (rand() * rows) >> 15;
      let i = y * cols + x;
      if (field[i >> 3] & (1 << (i & 7))) {
        let b = i >> 3;
        while (field[b] === 0xff) b = (b + 1) % bytes;
        let bit = 0;
        while (field[b] & (1 << bit)) bit++;
        i = b * 8 + bit;
      }
      field[i >> 3] |= 1 << (i & 7);
      left--;
      return i;
    },
  };
}

export class TimedTransition {
  // kind: 'in' (fade in) or 'out'
  constructor(rt, spec, kind = 'in') {
    this.spec = spec;
    this.kind = kind;
    this.total = Math.max(1, Math.round((spec.duration || 0) * (rt.frameRate || 50) / 1000));
    this.ticks = 0;
    this.done = false;
    this.shown = 0;     // spots already handed out (MOSA, ZIGZ)
    this.order = null;  // MOSA: the generator of its spot order
  }

  get progress() { return Math.min(1, this.ticks / this.total); }

  tick() {
    this.ticks++;
    if (this.ticks >= this.total) this.done = true;
    return !this.done;
  }

  take() { return []; }

  // What the picture of w x h pixels shows now. "from" is what was there
  // (fade in: the stored colour or the old picture; fade out: the frame),
  // "to" what comes (fade in: the frame; fade out: the colour). One of
  //   { rects: [[x, y, w, h], ...] }  parts that show "to" from now on
  //                                   (only what is new since the last call)
  //   { zoom: 'to' | 'from', w, h }   that side scaled to w x h around the
  //                                   centre, over the other side
  //   { blend: alpha }                "to" over "from" with this opacity
  step(w, h) {
    const p = this.progress;
    const d = this.spec.parameterData;
    switch (`${this.spec.name}/${this.kind}`) {
      case 'ZOOM/in': return { zoom: 'to', w: Math.round(w * p), h: Math.round(h * p) };
      case 'ZOOM/out': return { zoom: 'from', w: Math.round(w * (1 - p)), h: Math.round(h * (1 - p)) };
      case 'BAND/out': {
        // parameter: number of bands; each fills from its left edge
        let bands = Math.max(1, i32At(d, 0));
        let bw = Math.floor(w / bands);
        if (bw < 1) { bw = 1; bands = w; }
        const fill = Math.max(1, Math.floor(bw * p));
        if (p >= 1) return { rects: [[0, 0, w, h]] };
        const rects = [];
        for (let n = 0; n < bands; n++) rects.push([n * bw, 0, fill, h]);
        return { rects };
      }
      case 'MOSA/in': {
        // parameter: spot size in percent; the number of spots shown grows
        // with the time, their order is mosaicOrder()
        const size = spotSize(i32At(d, 0), w, h);
        const cols = Math.ceil(w / size);
        const rows = Math.ceil(h / size);
        const count = cols * rows;
        if (!this.order || this.order.count !== count) {
          this.order = mosaicOrder(cols, rows);
          this.shown = 0;
        }
        const upTo = Math.min(count, Math.floor(count * p));
        const rects = [];
        for (; this.shown < upTo; this.shown++) {
          const i = this.order.next();
          rects.push([(i % cols) * size, Math.floor(i / cols) * size, size, size]);
        }
        return { rects };
      }
      case 'DOOR/in':
      case 'DOOR/out': {
        // parameter: direction; measured with 0 only: opening from the
        // vertical centre line to the left and right
        if (i16At(d, 0) !== 0) break;
        if (p >= 1) return { rects: [[0, 0, w, h]] };
        const half = Math.floor(w / 2 * p);
        return { rects: half > 0 ? [[Math.floor(w / 2) - half, 0, 2 * half, h]] : [] };
      }
      case 'ZIGZ/in':
      case 'ZIGZ/out': {
        // parameters: spot size in percent, start corner, direction;
        // measured with corner 0 and direction 0 only: from the top left,
        // row by row, to the right and back
        if (i16At(d, 4) !== 0 || i16At(d, 6) !== 0) break;
        const size = spotSize(i32At(d, 0), w, h);
        const cols = Math.ceil(w / size);
        const count = cols * Math.ceil(h / size);
        const upTo = Math.min(count, Math.floor(count * p));
        const rects = [];
        for (; this.shown < upTo; this.shown++) {
          const row = Math.floor(this.shown / cols);
          const i = this.shown % cols;
          rects.push([(row % 2 ? cols - 1 - i : i) * size, row * size, size, size]);
        }
        return { rects };
      }
      case 'FADE/in':
      case 'FADE/out':
      default:
    }
    // FADE as measured. UNMEASURED APPROXIMATION for everything else that
    // arrives here (see the list above): the same even blend
    return { blend: p };
  }
}

// the transition of a frame start ('in') or frame end ('out'), or null:
// a fade-in program of TGF/CnC or a timed transition of Multimedia Fusion
export function frameTransition(frame, kind) {
  if (!frame) return null;
  return kind === 'in' ? (frame.transitionIn || frame.fadeIn || null) : (frame.fadeOut || null);
}

export function createTransitionRun(rt, frame, spec, kind) {
  return spec.events ? new TransitionRun(rt, frame, spec) : new TimedTransition(rt, spec, kind);
}
