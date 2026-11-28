// Condition dispatch table for the event interpreter, keyed by the names
// from src/format/loaders/eventnames.js. Semantics ported from anaconda
// mmfparser/player/event/conditions/*.
//
// Entry shapes:
//   { check(interp, e) }              -- evaluated once; handles selection
//                                        and negation itself where relevant
//   { checkInstance(interp, e, inst) }-- iterated over the (selected)
//                                        instances of e.objectInfo; the
//                                        interpreter narrows the selection
//                                        and applies the "Not" flag.
//
// Trigger-style conditions (collisions, leaving playfield, timers, keys...)
// consume payloads/pending lists that the interpreter's poll phase or the
// notify* entry points fill in.

// Consume a pending instance list: keep only instances still alive and
// belonging to the condition's object, select them.
import { menuParam } from '../menubar.js';
import { SUBAPP_CONDITIONS } from '../subapp.js';
function consumePending(interp, e) {
  const pending = e.state.pending;
  if (!pending || !pending.length) return false;
  e.state.pending = [];
  const current = interp.getInstances(e);
  const alive = pending.filter((i) => current.includes(i));
  if (!alive.length) return false;
  interp.selectFor(e, alive);
  return true;
}

// live overlap check between two instance lists (anaconda check_overlap)
function checkOverlap(interp, instances, otherInstances) {
  const first = new Set();
  const second = new Set();
  for (const a of instances) {
    if (a.destroying) continue;
    for (const b of otherInstances) {
      if (a === b || b.destroying) continue;
      if (interp.overlap(a, b)) { first.add(a); second.add(b); }
    }
  }
  return [[...first], [...second]];
}

const TRUE_CONDITION = { check: () => true };

// triggered condition whose payload is the instance it fired for
function selectPayload(interp, e) {
  const inst = interp.takePayload(e);
  if (!inst || inst === true) return inst === true;
  interp.selectFor(e, [inst]);
  return true;
}

export const CONDITIONS = {
  ...SUBAPP_CONDITIONS,
  // ------------------------------------------------------------- system
  Always: TRUE_CONDITION,
  NotAlways: TRUE_CONDITION,
  OrLogical: TRUE_CONDITION, // structural; handled at group compile time
  OrFiltered: TRUE_CONDITION,
  NewGroup: TRUE_CONDITION,
  GroupEnd: TRUE_CONDITION,
  Never: { check: () => false },
  // Menüleiste (runtime/menubar.js): ausgelöst von EventInterpreter.menuSelected
  MenuSelected: {
    check(interp, e) {
      if (interp.takePayload(e) !== undefined) return true;
      return e.state.fireTick === interp.rt.tickCount;
    },
  },
  MenuChecked: { check: (interp, e) => !!interp.rt.menu?.state(menuParam(e))?.checked },
  MenuEnabled: { check: (interp, e) => { const st = interp.rt.menu?.state(menuParam(e)); return !!st && !st.disabled; } },
  MenuVisible: { check: (interp) => !!interp.rt.menu?.visible },
  EndOfApplication: { check: (interp, e) => interp.takePayload(e) !== undefined },
  Once: {
    check(interp, e) {
      if (e.state.done) return false;
      e.state.done = true;
      return true;
    },
  },
  Repeat: {
    check(interp, e) {
      const times = e.state.times || 0;
      if (times >= interp.expr(e, 0)) return false;
      e.state.times = times + 1;
      return true;
    },
  },
  RestrictFor: {
    check(interp, e) {
      const secs = interp.timeParam(e, 0);
      const now = interp.rt.time;
      if (e.state.last === undefined || now - e.state.last > secs) {
        e.state.last = now;
        return true;
      }
      return false;
    },
  },
  Compare: {
    check(interp, e) {
      return interp.cmp(e, interp.expr(e, 0), interp.expr(e, 1));
    },
  },
  CompareGlobalValue: {
    check(interp, e) {
      const value = interp.getGlobalValue(interp.globalIndex(e, 0));
      return interp.cmp(e, value, interp.expr(e, 1));
    },
  },
  CompareGlobalString: {
    check(interp, e) {
      const value = interp.getGlobalString(interp.globalIndex(e, 0));
      return interp.cmp(e, value, interp.expr(e, 1));
    },
  },
  Chance: {
    check(interp, e) {
      const v1 = interp.expr(e, 0);
      const v2 = interp.expr(e, 1);
      if (v2 <= 0) return false;
      return Math.floor(interp.random() * v2) <= v1;
    },
  },
  GroupActivated: {
    check(interp, e) {
      const container = interp.containerForPointer(e.params[0]?.value);
      return (container ? container.isEnabled() : false) !== e.negated;
    },
  },
  OnGroupActivation: {
    check(interp, e) {
      if (e.state.activated) { e.state.activated = false; return true; }
      return false;
    },
  },
  OnLoop: { check: (interp, e) => interp.takePayload(e) !== undefined },

  // -------------------------------------------------------------- timer
  // Poll phase generates these for triggered groups; the checks below
  // cover always-flagged occurrences.
  TimerEquals: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      if (!e.state.done && interp.rt.time >= interp.timeParam(e, 0)) {
        e.state.done = true;
        return true;
      }
      return false;
    },
  },
  TimerGreater: {
    check(interp, e) {
      if (e.triggered && interp.takePayload(e) !== undefined) return true;
      return interp.rt.time > interp.timeParam(e, 0);
    },
  },
  TimerLess: {
    check(interp, e) {
      if (e.triggered && interp.takePayload(e) !== undefined) return true;
      return interp.rt.time < interp.timeParam(e, 0);
    },
  },
  Every: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      return interp.stepEvery(e);
    },
  },
  CompareAwayTime: { check: () => false },

  // ----------------------------------------------------------- keyboard
  KeyPressed: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      return interp.rt.input.wasPressed(interp.val(e, 0)) !== e.negated;
    },
  },
  KeyDown: {
    check(interp, e) {
      return interp.rt.input.isDown(interp.val(e, 0)) !== e.negated;
    },
  },
  AnyKeyPressed: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      return interp.rt.input.anyPressed;
    },
  },

  // -------------------------------------------------------------- mouse
  MouseClicked: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      return interp.clickedNow(e.params[0]?.value);
    },
  },
  MouseClickedInZone: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      if (!interp.clickedNow(e.params[0]?.value)) return false;
      return interp.mouseInZone(e.params[1]?.value);
    },
  },
  MouseInZone: {
    check(interp, e) {
      return interp.mouseInZone(e.params[0]?.value) !== e.negated;
    },
  },
  MouseOnObject: {
    check(interp, e) {
      const objectInfo = e.params[0]?.value?.objectInfo;
      if (objectInfo === undefined) return e.negated;
      const over = interp.getInstances(e, objectInfo).filter((i) => interp.mouseOver(i));
      if (!e.negated) interp.selectFor(e, over, objectInfo);
      return (over.length > 0) !== e.negated;
    },
  },
  // Both the Keyboard "user clicks on object" (params [CLICK, OBJECT]) and
  // the sprite-click variant (params [CLICK], own objectInfo).
  ObjectClicked: {
    check(interp, e) {
      const pending = e.state.pending;
      e.state.pending = [];
      if (!pending || !pending.length) return false;
      const objectInfo = e.params[1]?.value?.objectInfo ?? e.objectInfo;
      const current = interp.getInstances(e, objectInfo);
      const alive = pending.filter((i) => current.includes(i));
      if (!alive.length) return false;
      interp.selectFor(e, alive, objectInfo);
      return true;
    },
  },
  WhileMousePressed: {
    check(interp, e) {
      const button = interp.val(e, 0); // VK: 1=left, 2=right, 4=middle
      const idx = button === 1 ? 0 : button === 2 ? 2 : 1;
      return (interp.rt.input.mouseDown[idx] === true) !== e.negated;
    },
  },

  // --------------------------------------------------------------- game
  // anaconda: TrueCondition; triggered groups only run when generated
  // (first loop), always-flagged ones run every tick.
  StartOfFrame: TRUE_CONDITION,
  // generated by EventInterpreter.endOfFrame() before the frame is left
  EndOfFrame: { check: (interp, e) => interp.takePayload(e) !== undefined },

  // ------------------------------------------------------------- player
  // e.objectInfo is the 0-based player index for these.
  CompareScore: {
    check(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      return interp.cmp(e, p ? p.score : 0, interp.expr(e, 0));
    },
  },
  NumberOfLives: {
    check(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      return interp.cmp(e, p ? p.lives : 0, interp.expr(e, 0));
    },
  },
  PlayerDied: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      const p = interp.rt.players[e.objectInfo];
      return p ? p.lives === 0 : false;
    },
  },
  PlayerKeyDown: {
    check(interp, e) {
      return interp.playerKeysDown(e.objectInfo, interp.val(e, 0)) !== e.negated;
    },
  },
  PlayerKeyPressed: {
    // edge detection happens in the interpreter's poll phase (state.fire,
    // true only in the tick of the press, like KeyPressed)
    check(interp, e) {
      if (e.triggered && interp.takePayload(e) !== undefined) return true;
      return e.state.fire === true ? !e.negated : e.negated;
    },
  },
  PlayerPlaying: { check: () => true },

  // ------------------------------------------------------------ speaker
  // Sample/music parameters are passed whole ({handle, flags, name}); see
  // audio.js for the handle mapping. Channels: 1-based in the editor.
  // Optional calls keep stand-in audio objects (tests) working.
  MusicFinished: {
    // fires once each time that music ends by itself
    check(interp, e) {
      const audio = interp.rt.audio;
      const ref = e.params[0]?.value;
      if (typeof audio.musicEndCount !== 'function') {
        const playing = interp.musicPlaying();
        const s = e.state;
        if (s.playing && !playing) { s.playing = false; return !e.negated; }
        if (playing) s.playing = true;
        return e.negated;
      }
      const n = audio.musicEndCount(ref);
      const s = e.state;
      if (s.ends === undefined) s.ends = n;
      if (n !== s.ends) { s.ends = n; return !e.negated; }
      return e.negated;
    },
  },
  NoMusicPlaying: {
    check(interp, e) { return !interp.musicPlaying() !== e.negated; },
  },
  SpecificMusicNotPlaying: {
    check(interp, e) {
      const audio = interp.rt.audio;
      const playing = audio.musicPlaying?.(e.params[0]?.value) ?? false;
      return !playing !== e.negated;
    },
  },
  MusicPaused: {
    check(interp, e) { return (interp.rt.audio.musicPaused?.(e.params[0]?.value) ?? false) !== e.negated; },
  },
  NoSamplesPlaying: {
    check(interp, e) {
      const audio = interp.rt.audio;
      const playing = audio.samplesPlaying ? audio.samplesPlaying() : (audio.playing?.length ?? 0) > 0;
      return !playing !== e.negated;
    },
  },
  SampleNotPlaying: {
    check(interp, e) {
      const playing = interp.rt.audio.isSamplePlaying?.(e.params[0]?.value) ?? false;
      return !playing !== e.negated;
    },
  },
  SamplePaused: {
    check(interp, e) { return (interp.rt.audio.isSamplePaused?.(e.params[0]?.value) ?? false) !== e.negated; },
  },
  ChannelNotPlaying: {
    check(interp, e) {
      const playing = interp.rt.audio.isChannelPlaying?.(interp.expr(e, 0) - 1) ?? false;
      return !playing !== e.negated;
    },
  },
  ChannelPaused: {
    check(interp, e) {
      return (interp.rt.audio.isChannelPaused?.(interp.expr(e, 0) - 1) ?? false) !== e.negated;
    },
  },

  // ------------------------------------------------- collisions/borders
  OnCollision: {
    check(interp, e) {
      const otherInfo = e.params[0]?.value?.objectInfo;
      if (e.triggered) {
        const payload = interp.takePayload(e);
        if (!payload) return false;
        interp.selectFor(e, [payload.inst], e.objectInfo);
        if (otherInfo !== undefined) interp.selectFor(e, [payload.other], otherInfo);
        return true;
      }
      const [first, second] = checkOverlap(interp,
        interp.getInstances(e), interp.getInstances(e, otherInfo));
      interp.selectFor(e, first);
      if (otherInfo !== undefined) interp.selectFor(e, second, otherInfo);
      return first.length > 0;
    },
  },
  OnBackgroundCollision: {
    check(interp, e) {
      if (e.triggered) {
        const inst = interp.takePayload(e);
        if (!inst || !interp.getInstances(e).includes(inst)) return false;
        interp.selectFor(e, [inst]);
        return true;
      }
      const hits = interp.getInstances(e).filter((i) => interp.bgOverlap(i, true));
      interp.selectFor(e, hits);
      return hits.length > 0;
    },
  },
  IsOverlapping: {
    check(interp, e) {
      const otherInfo = e.params[0]?.value?.objectInfo;
      const instances = e.negated ? interp.allOf(e) : interp.getInstances(e);
      const others = e.negated
        ? interp.allOf(e, otherInfo) : interp.getInstances(e, otherInfo);
      const [first, second] = checkOverlap(interp, instances, others);
      if (!e.negated) {
        interp.selectFor(e, first);
        if (otherInfo !== undefined) interp.selectFor(e, second, otherInfo);
      }
      return (first.length > 0) !== e.negated;
    },
  },
  IsOverlappingBackground: {
    checkInstance(interp, e, inst) { return interp.bgOverlap(inst, true); },
  },
  LeavingPlayfield: { check: consumePending },
  EnteringPlayfield: { check: consumePending },
  OutsidePlayfield: {
    checkInstance(interp, e, inst) { return interp.outsidePlayfield(inst); },
  },
  InsidePlayfield: {
    checkInstance(interp, e, inst) { return !interp.outsidePlayfield(inst); },
  },

  // ------------------------------------------------------------ objects
  AnimationPlaying: {
    checkInstance(interp, e, inst) { return inst.animIndex === interp.val(e, 0); },
  },
  AnimationFinished: {
    check(interp, e) {
      if (e.triggered) {
        const inst = interp.takePayload(e);
        if (!inst || !interp.getInstances(e).includes(inst)) return false;
        interp.selectFor(e, [inst]);
        return true;
      }
      return consumePending(interp, e);
    },
  },
  AnimationFrame: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, inst.frameIndex, interp.expr(e, 0));
    },
  },
  NumberOfObjects: {
    check(interp, e) {
      return interp.cmp(e, interp.allOf(e).length, interp.expr(e, 0));
    },
  },
  AllDestroyed: {
    check(interp, e) {
      if (e.triggered) return interp.takePayload(e) !== undefined;
      return interp.allOf(e).length === 0;
    },
  },
  ObjectsInZone: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      const count = interp.allOf(e).filter((i) => interp.inZone(i, zone)).length;
      return interp.cmp(e, count, interp.expr(e, 1));
    },
  },
  NoObjectsInZone: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      return interp.allOf(e).filter((i) => interp.inZone(i, zone)).length === 0;
    },
  },
  CompareX: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, Math.trunc(inst.x), interp.expr(e, 0));
    },
  },
  CompareY: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, Math.trunc(inst.y), interp.expr(e, 0));
    },
  },
  CompareSpeed: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, Math.floor(inst.movement?.speed ?? 0), interp.expr(e, 0));
    },
  },
  CompareAcceleration: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, inst.movement?.def?.acceleration ?? 0, interp.expr(e, 0));
    },
  },
  CompareDeceleration: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, inst.movement?.def?.deceleration ?? 0, interp.expr(e, 0));
    },
  },
  CompareAlterableValue: {
    checkInstance(interp, e, inst) {
      const index = interp.val(e, 0);
      return interp.cmp(e, inst.values[index] ?? 0, interp.expr(e, 1));
    },
  },
  CompareAlterableString: {
    checkInstance(interp, e, inst) {
      const index = interp.val(e, 0);
      return interp.cmp(e, inst.strings[index] ?? '', interp.expr(e, 1));
    },
  },
  CompareFixedValue: {
    checkInstance(interp, e, inst) { return interp.expr(e, 0) === inst.id; },
  },
  FlagOn: {
    checkInstance(interp, e, inst) {
      const index = ((interp.val(e, 0) % 32) + 32) % 32;
      return inst.flags[index] === true;
    },
  },
  FlagOff: {
    checkInstance(interp, e, inst) {
      const index = ((interp.val(e, 0) % 32) + 32) % 32;
      return inst.flags[index] !== true;
    },
  },
  ObjectVisible: {
    checkInstance(interp, e, inst) { return inst.visible; },
  },
  ObjectInvisible: {
    checkInstance(interp, e, inst) { return !inst.visible; },
  },
  MovementStopped: {
    checkInstance(interp, e, inst) {
      const mv = inst.movement;
      if (!mv) return true;
      return mv.stopped ?? mv.speed === 0;
    },
  },
  Bouncing: {
    checkInstance(interp, e, inst) { return inst.movement?.bouncing === true; },
  },
  Reversed: {
    checkInstance(interp, e, inst) { return inst.movement?.reversed === true; },
  },
  FacingInDirection: {
    checkInstance(interp, e, inst) {
      return interp.directionsOf(e, 0).includes(inst.direction);
    },
  },
  NearWindowBorder: {
    checkInstance(interp, e, inst) {
      // anaconda: not inside_window(v, v) - the visible window, not the frame
      const v = interp.expr(e, 0);
      const rt = interp.rt;
      const fs = rt.frameState;
      const left = rt.displayLeft ?? 0;
      const top = rt.displayTop ?? 0;
      const right = rt.displayRight ?? fs.width;
      const bottom = rt.displayBottom ?? fs.height;
      return inst.x1 < left + v || inst.y1 < top + v
        || inst.x2 > right - v || inst.y2 > bottom - v;
    },
  },
  PickRandom: {
    check(interp, e) {
      const instances = interp.getInstances(e);
      if (!instances.length) return false;
      interp.selectFor(e, [instances[Math.floor(interp.random() * instances.length)]]);
      return true;
    },
  },
  PathFinished: { check: consumePending },
  NodeReached: { check: consumePending },
  NamedNodeReached: { check: consumePending },

  // ----------------------------------------------------------- question
  // generated by EventInterpreter.questionAnswered (payload = instance)
  AnswerTrue: { check: selectPayload },
  AnswerFalse: { check: selectPayload },
  AnswerMatches: { check: selectPayload },

  // ------------------------------------------------------------ counter
  CompareCounter: {
    checkInstance(interp, e, inst) {
      return interp.cmp(e, inst.counterValue ?? 0, interp.expr(e, 0));
    },
  },

  // ---------------------------------------------- "Create" object picks
  NoAllObjectsInZone: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      return interp.frameObjects().filter((i) => interp.inZone(i, zone)).length === 0;
    },
  },
  AllObjectsInZone: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      const count = interp.frameObjects().filter((i) => interp.inZone(i, zone)).length;
      return interp.cmp(e, count, interp.expr(e, 1));
    },
  },
  CompareObjectCount: {
    check(interp, e) {
      return interp.cmp(e, interp.frameObjects().length, interp.expr(e, 0));
    },
  },
  PickRandomObject: {
    check(interp, e) {
      const all = interp.frameObjects();
      if (!all.length) return false;
      interp.selectFrameInstances(e, [all[Math.floor(interp.random() * all.length)]]);
      return true;
    },
  },
  PickRandomObjectInZone: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      const inZone = interp.frameObjects().filter((i) => interp.inZone(i, zone));
      if (inZone.length) {
        const pick = inZone[Math.floor(interp.random() * inZone.length)];
        interp.selectFrameInstances(e, [pick]);
      }
      return inZone.length > 0;
    },
  },
  PickRandomObjectInZoneOld: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      const inZone = interp.frameObjects().filter(
        (i) => i.objectType === 2 && interp.inZone(i, zone));
      if (inZone.length) {
        const pick = inZone[Math.floor(interp.random() * inZone.length)];
        interp.selectFrameInstances(e, [pick]);
      }
      return inZone.length > 0;
    },
  },
  PickObjectsInZone: {
    check(interp, e) {
      const zone = e.params[0]?.value;
      const inZone = interp.frameObjects().filter((i) => interp.inZone(i, zone));
      interp.selectFrameInstances(e, inZone);
      return inZone.length > 0;
    },
  },
};
