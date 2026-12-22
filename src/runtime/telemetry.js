// Test/diagnostics telemetry. A single global object (window.__knp in the
// browser) that the runtime feeds with frame changes, caught exceptions,
// unimplemented features and audio events. Used by tools/browser-sweep.mjs
// via the Chrome DevTools Protocol; harmless in normal play.

const MAX_LIST = 200;

function bump(map, key, extra) {
  let e = map[key];
  if (!e) { e = map[key] = { count: 0, ...extra }; }
  e.count++;
  return e;
}

function shortStack(err) {
  const s = String(err?.stack || '');
  // keep the first few frames; strip origin to make file:line readable
  return s.split('\n').slice(0, 6).map((l) => l.replace(/https?:\/\/[^/]+\//g, '')).join('\n');
}

export const telemetry = {
  version: 1,
  loaded: false,        // game parsed and ready
  loadError: null,
  game: null,           // { name, file, frames, build }
  runtime: null,        // live Runtime (set by app.js)
  frameIndex: -1,
  frameName: null,
  frameHistory: [],     // [{ t, index, name }]
  endReason: null,      // why the application ended (EndApplication / jump past last frame)
  ticks: 0,
  tickErrors: 0,
  errors: {},           // "where: message" -> { count, where, message, stack }
  missing: {},          // "kind name" -> { count, kind }
  audio: {
    samplesStarted: 0,
    musicStarted: 0,
    decodeErrors: {},   // name -> { count, message }
    musicErrors: {},
    events: [],         // last N { t, kind, name }
  },
  logs: [],             // runtime log lines (last N)
  notes: [],            // { kind, ... }: Unteranwendungen, Programmstarts, Menüwahl, Video, Druck

  reset() {
    this.loaded = false;
    this.loadError = null;
    this.game = null;
    this.runtime = null;
    this.frameIndex = -1;
    this.frameName = null;
    this.frameHistory = [];
    this.endReason = null;
    this.ticks = 0;
    this.tickErrors = 0;
    this.errors = {};
    this.missing = {};
    this.audio = { samplesStarted: 0, musicStarted: 0, decodeErrors: {}, musicErrors: {}, events: [] };
    this.logs = [];
    this.notes = [];
  },

  note(kind, data = {}) {
    if (this.notes.length < MAX_LIST) this.notes.push({ kind, ...data });
  },

  now() { return typeof performance !== 'undefined' ? Math.round(performance.now()) : Date.now(); },

  error(where, err) {
    const message = String(err?.message ?? err);
    const e = bump(this.errors, `${where}: ${message}`, { where, message, stack: shortStack(err) });
    if (e.count === 1 && typeof console !== 'undefined') {
      console.error(`[knp] ${where}:`, err);
    }
    return e;
  },

  // kind: condition | action | expression | movement | objectType | extension | parameter
  missingFeature(kind, name) {
    bump(this.missing, `${kind} ${name}`, { kind, name });
  },

  frameStarted(index, name) {
    this.frameIndex = index;
    this.frameName = name;
    this.frameHistory.push({ t: this.now(), index, name });
    if (this.frameHistory.length > MAX_LIST) this.frameHistory.shift();
  },

  audioEvent(kind, name) {
    if (kind === 'sample') this.audio.samplesStarted++;
    else if (kind === 'music') this.audio.musicStarted++;
    this.audio.events.push({ t: this.now(), kind, name });
    if (this.audio.events.length > MAX_LIST) this.audio.events.shift();
  },

  audioError(kind, name, err) {
    const map = kind === 'music' ? this.audio.musicErrors : this.audio.decodeErrors;
    bump(map, String(name), { message: String(err?.message ?? err) });
  },

  log(line) {
    this.logs.push(line);
    if (this.logs.length > MAX_LIST) this.logs.shift();
  },

  // live counters
  get instanceCount() {
    return this.runtime?.frameState?.instances?.length ?? 0;
  },

  // Visible instances with their collision box in canvas pixels, for
  // clicking at plausible spots. Optional type filter (array of numbers).
  objects(types = null) {
    const fs = this.runtime?.frameState;
    if (!fs) return [];
    const out = [];
    for (const inst of fs.instances) {
      if (inst.destroying || !inst.visible) continue;
      if (types && !types.includes(inst.objectType)) continue;
      let { x1, y1, x2, y2 } = inst;
      if (!(x2 > x1 && y2 > y1)) { x1 = inst.x; y1 = inst.y; x2 = inst.x + 8; y2 = inst.y + 8; }
      let text = null;
      if (inst.objectType === 3) {
        const paras = inst.item?.properties?.text?.paragraphs || [];
        const para = paras[inst.paragraphIndex ?? 0] || paras[0];
        text = String(inst.textOverride ?? para?.value ?? para?.text ?? '').slice(0, 60);
      }
      const o = {
        handle: inst.handle,
        name: inst.item?.name ?? null,
        text,
        type: inst.objectType,
        x1, y1, x2, y2,
      };
      // where to click it: the box centre, or (objects are hit pixel
      // exactly) the opaque pixel nearest to it; px/py = that point on the
      // page (CSS px), honoring scale/scroll
      let c = [(x1 + x2) / 2, (y1 + y2) / 2];
      try { if (inst.x2 > inst.x1) c = this.runtime.events?.clickPoint?.(inst) || c; } catch { /* centre */ }
      o.cx = c[0]; o.cy = c[1];
      if (this.frameToClient) {
        const p = this.frameToClient(c[0], c[1]);
        o.px = p.x; o.py = p.y;
      }
      out.push(o);
    }
    return out;
  },

  // Plain-JSON snapshot for the test harness.
  snapshot() {
    const rt = this.runtime;
    return {
      loaded: this.loaded,
      loadError: this.loadError,
      game: this.game,
      running: !!rt?.running,
      frameIndex: this.frameIndex,
      frameName: this.frameName,
      frameHistory: this.frameHistory,
      endReason: this.endReason,
      ticks: this.ticks,
      tickErrors: this.tickErrors,
      instanceCount: this.instanceCount,
      canvas: rt ? { width: rt.canvas.width, height: rt.canvas.height } : null,
      errors: this.errors,
      missing: this.missing,
      audio: this.audio,
      logs: this.logs.slice(-50),
      notes: this.notes,
    };
  },
};

if (typeof window !== 'undefined') window.__knp = telemetry;
