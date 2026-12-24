// Action dispatch table for the event interpreter, keyed by the names from
// src/format/loaders/eventnames.js. Semantics ported from anaconda
// mmfparser/player/event/actions/*.
//
// Entry shapes:
//   { execute(interp, e) }               -- runs once per group execution
//   { executeInstance(interp, e, inst) } -- iterated over the selected
//                                           instances of e.objectInfo

import { instanceMask } from '../collision.js';
import { ANIM } from '../instance.js';
import { wrapInstance } from './interpreter.js';
import { menuParam } from '../menubar.js';
import { SUBAPP_ACTIONS } from '../subapp.js';
import { soundFile } from '../vfs.js';

// Anaconda CollidingCommon: Stop/Bounce inside a "leaving playfield" group
// push the instance back inside the playfield borders.
// Stop/Bounce in a "leaving the playfield" event keep the object inside -
// unless an action of the same list placed it explicitly (Space Mouse parks
// its shot outside the window: SetPosition(413,169) + Stop)
function clampCorner(interp, e, inst) {
  if (!e.stopCorner || inst.movement?.isShoot) return;
  if (inst.placedInRun !== undefined && inst.placedInRun === interp.actionRun) return;
  const fs = interp.rt.frameState;
  let { x, y } = inst;
  if (inst.y1 < 0) y -= inst.y1;
  if (inst.y2 > fs.height) y -= inst.y2 - fs.height;
  if (inst.x1 < 0) x -= inst.x1;
  if (inst.x2 > fs.width) x -= inst.x2 - fs.width;
  if (x !== inst.x || y !== inst.y) inst.setPosition(x, y);
}

// SetPosition/SetX/SetY (anaconda set_position(fromAction=True)): a move
// that is running (the action came from a collision event inside its pixel
// steps) ends here instead of overwriting the new position with its next
// step (Faces: the dropped piece parked at (-72,223) landed at (-72,349)).
function placedByAction(interp, inst) {
  inst.placedInRun = interp.actionRun;
  inst.placedSerial = interp.boxSerial;
  if (inst.movement) inst.movement.breakMovement = true;
}

function setDirection(inst, direction) {
  direction = ((Math.round(direction) % 32) + 32) % 32;
  if (inst.movement?.setDirection) inst.movement.setDirection(direction);
  else inst.setDirection(direction, false);
}

// Simple straight-line shot movement (KNP "shoot"): speed*0.125 px/tick,
// destroyed once it leaves the playfield after having been inside.
class ShotMovement {
  constructor(rt, inst, speed) {
    this.rt = rt;
    this.inst = inst;
    this.speed = speed;
    this.def = { maxSpeed: speed, minSpeed: 0 };
    this.isShoot = true;
    this.beenIn = false;
    this.direction = 0;
    this.dx = 1;
    this.dy = 0;
    this.stopped = false;
  }

  setDirection(direction) {
    direction = ((Math.round(direction) % 32) + 32) % 32;
    this.direction = direction;
    const rad = (direction * Math.PI) / 16;
    this.dx = Math.cos(rad);
    this.dy = -Math.sin(rad);
    this.inst.setDirection(direction, false);
  }

  setSpeed(v) { this.speed = v; }
  addSpeed(v) { this.speed += v; }
  setMaxSpeed() {}
  stop() {}
  start() {}
  bounce() {}
  reverse() { this.setDirection(this.direction + 16); }

  update() {
    const inst = this.inst;
    const move = this.speed * 0.125;
    inst.setPosition(inst.x + this.dx * move, inst.y + this.dy * move);
    const fs = this.rt.frameState;
    const outside = inst.x1 > fs.width || inst.x2 < 0
      || inst.y1 > fs.height || inst.y2 < 0;
    if (outside && this.beenIn) fs.destroyInstance(inst, true);
    else if (!outside) this.beenIn = true;
  }
}

function shoot(interp, e, aimAt) {
  const shootParam = e.params[0]?.value;
  if (!shootParam) return;
  const item = interp.rt.game.frameItems.get(shootParam.objectInfo);
  if (!item) return;
  const speed = shootParam.shootSpeed ?? 100; // 0: the object stays there (the flames of the torches in Macabre)
  const flags = shootParam.position?.flags ?? 0;
  // POSITION_FLAGS: 1 Direction, 2 Action, 4 InitialDirection
  let fixedDirection = null;
  if (!aimAt && (flags & 2) && !(flags & 4)) {
    fixedDirection = interp.makeDirection(shootParam.position.direction);
  }
  const created = [];
  for (const inst of interp.getInstances(e)) {
    if (inst.objectType === 2 && inst.animations) {
      if (inst.animIndex === ANIM.SHOOTING) continue;
      if (inst.animationAt(ANIM.SHOOTING)) inst.setAnimationIndex(ANIM.SHOOTING, true);
    }
    if (objectLimitReached(interp)) break;
    const [x, y] = inst.actionPoint();
    const shot = interp.rt.frameState.createInstance(item, x, y, inst.layer);
    const movement = new ShotMovement(interp.rt, shot, speed);
    shot.movement = movement;
    shot.movementEnabled = true;
    let direction;
    if (aimAt) direction = interp.directionFrom(inst.x, inst.y, aimAt.x, aimAt.y);
    else if (fixedDirection !== null) direction = fixedDirection;
    else direction = inst.direction;
    movement.setDirection(direction);
    movement.update();
    created.push(shot);
  }
  if (created.length) interp.selectFor(e, created, shootParam.objectInfo);
}

// id of the current tick for audio.playSample (one restart per tick)
function sampleTick(interp) {
  return `${interp.rt.frameIndex}:${interp.rt.tickCount}`;
}

// paragraph parameter: expression -> value-1, plain short -> value
function fixedIndex(interp, e, i) {
  const param = e.params[i];
  if (!param) return 0;
  if (param.value && Array.isArray(param.value.items)) return interp.expr(e, i) - 1;
  return param.value ?? 0;
}

// anaconda Instance.flash(interval, startVisible): toggles visibility every
// `seconds` (render.js instanceVisible evaluates the phase per tick)
function startFlash(interp, inst, seconds, startVisible) {
  inst.flashing = true;
  inst.flashInterval = seconds > 0 ? seconds : 0;
  inst.flashStartTick = interp.rt.tickCount || 0;
  inst.flashStartVisible = startVisible;
}

// The pre-Fusion-2 runtimes refuse new objects beyond the frame's object
// limit (TGF/K&P events header: maxObjects, at least 300); games rely on it
// (Sparky the Dog: fireballs shoot fireballs every tick). Fusion games keep
// the unbounded behaviour.
function objectLimitReached(interp) {
  if (!interp.rt.game.isOld) return false;
  const limit = Math.max(300, interp.parsed?.maxObjects || 0);
  return interp.rt.frameState.instances.length >= limit;
}

function displayText(interp, e, flash) {
  const createValue = e.params[0]?.value;
  const position = createValue?.position ?? createValue;
  const paragraph = fixedIndex(interp, e, 1);
  const positions = position ? interp.positions(e, position) : [];
  const pos = positions[0] ?? null;
  let instances = interp.getInstances(e);
  if (!instances.length && pos) {
    const item = interp.rt.game.frameItems.get(e.objectInfo);
    if (item) instances = [interp.rt.frameState.createInstance(item, pos.x, pos.y)];
  }
  for (const inst of instances) {
    if (pos) inst.setPosition(pos.x, pos.y);
    if (flash && inst.flashShowTick != null) continue; // still waiting for its first picture
    const wasHidden = inst.visible === false;
    inst.visible = true;
    inst.flashShowTick = null;
    inst.paragraphIndex = paragraph;
    inst.textOverride = undefined; // Wert = Absatztext (anaconda set_paragraph)
    // anaconda text.py FlashText: param 2 = interval, starts visible
    if (flash) {
      // interval: third parameter (position, paragraph, time); TGF/CnC
      // store position and time only (Wipe 'em!: 200 ms, read as 0 before)
      const timeAt = e.params.findIndex((p, i) => i >= 1 && p?.value && typeof p.value === 'object' && 'timer' in p.value);
      const seconds = interp.timeParam(e, timeAt >= 0 ? timeAt : 2);
      startFlash(interp, inst, seconds, true);
      // The Games Factory / Click & Create: the action draws nothing, the
      // first change (after one interval) hides the text and the second one
      // shows it - a text that was not on screen before stays away for two
      // intervals. Measured on the original (Wipe 'em! frame 2, interval
      // 0.2 s = 10 ticks: action 2.0 s after the frame start, first picture
      // of the text 0.40 s later, then on/off every 0.21 s under Wine).
      // An action at the start of the frame comes before the first picture
      // of the frame, the text is painted with it (Klik & Play, QBRTOLD
      // frame 1, interval 1 s: on 0-1 s, off 1-2 s, on 2-3 s) - as before.
      // Klik & Play later in the frame: not measured, unchanged.
      const family = interp.rt.game.isOld;
      if (wasHidden && (family === 'tgf' || family === 'cnc') && interp.rt.tickCount > 1) {
        const fps = interp.rt.frameRate || 50;
        const period = Math.max(1, Math.round(seconds > 0 ? seconds * fps : fps / 8)); // as render.js
        inst.visible = false;
        inst.flashShowTick = inst.flashStartTick + 2 * period;
        (interp.flashWaiting ??= []).push(inst);
      }
    }
  }
  if (instances.length) interp.selectFor(e, instances);
}

// Frame handle -> frame index via the FrameHandles chunk (anaconda
// JumpToFrame; Fusion HCellToNFrame). Some converted Klik & Play games
// carry handles whose table entry points past the frame list (e.g. SP
// Soccer: [9,0,1] with 2 frames, Tic-Tac-Cartman: [8,0]). Fallbacks: the
// one frame no valid handle maps to (Tic-Tac-Cartman: the frame whose MFA
// handle is 0), else the next frame.
export function frameIndexForHandle(rt, handle) {
  const handles = rt.game.frameHandles;
  const count = rt.game.frames.length;
  if (!handles) return handle;
  const index = handles[handle];
  if (index !== undefined && index >= 0 && index < count) return index;
  const mapped = new Set(handles.filter((v, h) => h !== handle && v >= 0 && v < count));
  const orphans = [];
  for (let i = 0; i < count; i++) if (!mapped.has(i)) orphans.push(i);
  if (orphans.length === 1) return orphans[0];
  return Math.min(rt.frameIndex + 1, count - 1);
}

// per-instance font override read by render.js
function fontOf(inst) {
  return (inst.font ??= {});
}

function setCounter(interp, inst, value) {
  const min = inst.counterMin ?? -Infinity;
  const max = inst.counterMax ?? Infinity;
  inst.counterValue = Math.min(max, Math.max(min, value));
}

const rgbNumber = (c) => ((c?.r & 255) << 16) | ((c?.g & 255) << 8) | (c?.b & 255);
const colorRef = (v) => ({ r: v & 255, g: (v >> 8) & 255, b: (v >> 16) & 255 });
// value of a parameter that is either a stored number or an expression
const indexOrExpr = (interp, e, i) => (Array.isArray(e.params[i]?.value?.items) ? interp.expr(e, i) : interp.val(e, i));

// Directly behind or in front of the first picked object of another type
// (same layer only; draw order = order of the list)
function moveNextTo(interp, e, inst, inFront) {
  const other = interp.getInstances(e, e.params[0]?.value?.objectInfo)[0];
  if (!other || other === inst || (other.layer | 0) !== (inst.layer | 0)) return;
  const fs = interp.rt.frameState, list = fs.instances;
  const from = list.indexOf(inst);
  if (from < 0) return;
  list.splice(from, 1);
  const at = list.indexOf(other);
  list.splice(at < 0 ? from : at + (inFront ? 1 : 0), 0, inst);
  fs.version++;
}

function playFile(interp, e, loops) {
  const rt = interp.rt;
  const item = soundFile(rt, interp.expr(e, 0));
  if (item) rt.audio.playSample(item, { loops, channel: interp.expr(e, 1) - 1, tick: sampleTick(interp) });
}

export const ACTIONS = {
  ...SUBAPP_ACTIONS,
  // ------------------------------------------------------------- system
  Skip: { execute: () => {} },
  SkipMonitor: { execute: () => {} },
  SetGlobalValue: {
    execute(interp, e) {
      interp.setGlobalValue(interp.globalIndex(e, 0), interp.expr(e, 1));
    },
  },
  AddGlobalValue: {
    execute(interp, e) {
      const i = interp.globalIndex(e, 0);
      interp.setGlobalValue(i, interp.getGlobalValue(i) + interp.expr(e, 1));
    },
  },
  SubtractGlobalValue: {
    execute(interp, e) {
      const i = interp.globalIndex(e, 0);
      interp.setGlobalValue(i, interp.getGlobalValue(i) - interp.expr(e, 1));
    },
  },
  SetGlobalString: {
    execute(interp, e) {
      interp.setGlobalString(interp.globalIndex(e, 0), String(interp.expr(e, 1)));
    },
  },
  ForEach: {
    execute(interp, e) { interp.forEachObject(interp.expr(e, 0), interp.getInstances(e).slice()); },
  },
  SetTimer: {
    execute(interp, e) { interp.setTimer(interp.timeParam(e, 0)); },
  },
  // The keyboard and the gamepad are always both active here, so there is
  // nothing to switch.
  ChangeControlType: { execute() {} },
  ChangeInputKey: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      const name = ['up', 'down', 'left', 'right', 'button1', 'button2', 'button3', 'button4'][interp.expr(e, 0)];
      const key = interp.val(e, 1);
      if (p && name && key > 0 && key < 256) p.keys[name] = key;
    },
  },
  StartLoop: {
    execute(interp, e) { interp.startFastLoop(interp.expr(e, 0), interp.expr(e, 1)); },
  },
  StopLoop: {
    execute(interp, e) {
      const loop = interp.fastLoop(interp.expr(e, 0));
      if (loop) loop.running = false;
    },
  },
  SetLoopIndex: {
    execute(interp, e) {
      const loop = interp.fastLoop(interp.expr(e, 0));
      if (loop) loop.index = Math.trunc(Number(interp.expr(e, 1)) || 0);
    },
  },
  ActivateGroup: {
    execute(interp, e) {
      interp.containerForPointer(e)?.enable();
    },
  },
  DeactivateGroup: {
    execute(interp, e) {
      interp.containerForPointer(e)?.disable();
    },
  },
  SetRandomSeed: { execute: () => {} },

  // --------------------------------------------------------------- game
  NextFrame: { execute: (interp) => interp.rt.nextFrame() },
  FullscreenMode: { execute: () => {} }, // the page decides about its size
  WindowedMode: { execute: () => {} },
  PreviousFrame: { execute: (interp) => interp.rt.previousFrame() },
  RestartFrame: { execute: (interp) => interp.rt.restartFrame() },
  RestartApplication: { execute: (interp) => interp.rt.restartApplication() },
  EndApplication: { execute: (interp) => interp.rt.endApplication() },
  JumpToFrame: {
    execute(interp, e) {
      const param = e.params[0];
      let index;
      if (param?.value && Array.isArray(param.value.items)) {
        index = interp.expr(e, 0) - 1;
      } else {
        index = frameIndexForHandle(interp.rt, param?.value ?? 0);
      }
      interp.rt.jumpToFrame(index);
    },
  },

  PauseApplication: { execute: (interp) => interp.rt.pause() },

  // ------------------------------------------------------------ speaker
  // Sample/music parameters are passed whole ({handle, flags, name}): the
  // audio module maps the 0-based handle to the bank item, verifies it by
  // name and reads the "uninterruptible" flag. Channels are 1-based in the
  // editor, 0-based in the audio module.
  PlaySample: { execute: (interp, e) => interp.rt.audio.playSample(e.params[0]?.value, { loops: 1, tick: sampleTick(interp) }) },
  PlayLoopingSample: {
    execute: (interp, e) => interp.rt.audio.playSample(e.params[0]?.value,
      { loops: interp.expr(e, 1), tick: sampleTick(interp) }),
  },
  PlayChannelSample: {
    execute: (interp, e) => interp.rt.audio.playSample(e.params[0]?.value,
      { loops: 1, channel: interp.expr(e, 1) - 1, tick: sampleTick(interp) }),
  },
  PlayLoopingChannelSample: {
    execute: (interp, e) => interp.rt.audio.playSample(e.params[0]?.value,
      { loops: interp.expr(e, 2), channel: interp.expr(e, 1) - 1, tick: sampleTick(interp) }),
  },
  PlayChannelFileSample: { execute: (interp, e) => playFile(interp, e, 1) },
  PlayLoopingChannelFileSample: { execute: (interp, e) => playFile(interp, e, interp.expr(e, 2)) },
  StopAllSamples: { execute: (interp) => interp.rt.audio.stopAllSamples() },
  StopSample: { execute: (interp, e) => interp.rt.audio.stopSample(e.params[0]?.value) },
  PauseSample: { execute: (interp, e) => interp.rt.audio.pauseSample(e.params[0]?.value) },
  ResumeSample: { execute: (interp, e) => interp.rt.audio.resumeSample(e.params[0]?.value) },
  PauseChannel: { execute: (interp, e) => interp.rt.audio.pauseChannel(interp.expr(e, 0) - 1) },
  ResumeChannel: { execute: (interp, e) => interp.rt.audio.resumeChannel(interp.expr(e, 0) - 1) },
  StopChannel: { execute: (interp, e) => interp.rt.audio.stopChannel(interp.expr(e, 0) - 1) },
  LockChannel: { execute: (interp, e) => interp.rt.audio.lockChannel(interp.expr(e, 0) - 1) },
  UnlockChannel: { execute: (interp, e) => interp.rt.audio.unlockChannel(interp.expr(e, 0) - 1) },
  SetChannelPosition: {
    execute: (interp, e) => interp.rt.audio.setChannelPosition(interp.expr(e, 0) - 1, interp.expr(e, 1)),
  },
  SetChannelVolume: {
    execute: (interp, e) => interp.rt.audio.setChannelVolume(interp.expr(e, 0) - 1, interp.expr(e, 1)),
  },
  SetChannelPan: {
    execute: (interp, e) => interp.rt.audio.setChannelPan(interp.expr(e, 0) - 1, interp.expr(e, 1)),
  },
  SetChannelFrequency: {
    execute: (interp, e) => interp.rt.audio.setChannelFrequency(interp.expr(e, 0) - 1, interp.expr(e, 1)),
  },
  SetSamplePosition: {
    execute: (interp, e) => interp.rt.audio.setSamplePosition(e.params[0]?.value, interp.expr(e, 1)),
  },
  SetSampleVolume: {
    execute: (interp, e) => interp.rt.audio.setSampleVolume(e.params[0]?.value, interp.expr(e, 1)),
  },
  SetSamplePan: {
    execute: (interp, e) => interp.rt.audio.setSamplePan(e.params[0]?.value, interp.expr(e, 1)),
  },
  SetSampleFrequency: {
    execute: (interp, e) => interp.rt.audio.setSampleFrequency(e.params[0]?.value, interp.expr(e, 1)),
  },
  SetMainVolume: { execute: (interp, e) => interp.rt.audio.setMainVolume(interp.expr(e, 0)) },
  SetMainPan: { execute: (interp, e) => interp.rt.audio.setMainPan(interp.expr(e, 0)) },
  PauseAllSounds: { execute: (interp) => interp.rt.audio.pauseAllSounds?.() },
  ResumeAllSounds: { execute: (interp) => interp.rt.audio.resumeAllSounds?.() },
  PlayMusic: { execute: (interp, e) => interp.rt.audio.playMusic(e.params[0]?.value, 1) },
  PlayLoopingMusic: {
    execute: (interp, e) => interp.rt.audio.playMusic(e.params[0]?.value, interp.expr(e, 1)),
  },
  StopMusic: { execute: (interp) => interp.rt.audio.stopMusic() },
  PauseMusic: { execute: (interp) => interp.rt.audio.pauseMusic() },
  ResumeMusic: { execute: (interp) => interp.rt.audio.resumeMusic() },

  // ------------------------------------------------------------- player
  // e.objectInfo is the 0-based player index for these.
  SetScore: {
    execute(interp, e) { interp.setScore(e.objectInfo, interp.expr(e, 0)); },
  },
  AddScore: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      interp.setScore(e.objectInfo, (p?.score ?? 0) + interp.expr(e, 0));
    },
  },
  SubtractScore: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      interp.setScore(e.objectInfo, (p?.score ?? 0) - interp.expr(e, 0));
    },
  },
  SetLives: {
    execute(interp, e) { interp.setLives(e.objectInfo, interp.expr(e, 0)); },
  },
  AddLives: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      interp.setLives(e.objectInfo, (p?.lives ?? 0) + interp.expr(e, 0));
    },
  },
  SubtractLives: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      interp.setLives(e.objectInfo, (p?.lives ?? 0) - interp.expr(e, 0));
    },
  },
  IgnoreControls: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      if (p) p.controlsIgnored = true;
    },
  },
  RestoreControls: {
    execute(interp, e) {
      const p = interp.rt.players[e.objectInfo];
      if (p) p.controlsIgnored = false;
    },
  },

  // ------------------------------------------------------------- create
  CreateObject: {
    execute(interp, e) {
      const createValue = e.params[0]?.value;
      if (!createValue) return;
      const handle = createValue.objectInfo;
      const item = interp.rt.game.frameItems.get(handle);
      if (!item) return;
      if (e.clearInstances) interp.selectFor(e, [], handle);
      const created = [];
      for (const pos of interp.positions(e, createValue.position)) {
        if (objectLimitReached(interp)) break;
        const layer = pos.parent ? pos.parent.layer : (createValue.position.layer ?? 0);
        const inst = interp.rt.frameState.createInstance(item, pos.x, pos.y, layer);
        created.push(inst);
        // Klik & Play/TGF: a question object created by an event asks at once
        if (item.objectType === 4 && interp.rt.game.isOld) interp.rt.askQuestion?.(inst, pos.x, pos.y);
      }
      if (e.selectInstance !== false && created.length) {
        const merged = interp.getInstances(e, handle).slice();
        for (const inst of created) if (!merged.includes(inst)) merged.push(inst);
        interp.selectFor(e, merged, handle);
      }
    },
  },

  CreateObjectAt: {
    execute(interp, e) {
      const o = e.params[0]?.value;
      const layers = interp.rt.frameState.frame.layers?.length || 1;
      const layer = Math.min(layers, Math.max(1, Math.trunc(interp.expr(e, 3)) || 1)) - 1;
      ACTIONS.CreateObject.execute(interp, { ...e, params: [{ value: {
        objectInfo: o?.objectInfo,
        position: { flags: 0, objectInfoParent: 0xffff, x: Math.trunc(interp.expr(e, 1)), y: Math.trunc(interp.expr(e, 2)), layer },
      } }] });
    },
  },

  // ---------------------------------------------------- object movement
  SetPosition: {
    execute(interp, e) {
      const positions = interp.positions(e, e.params[0]?.value);
      if (!positions.length) return;
      const instances = interp.getInstances(e);
      for (let i = 0; i < instances.length; i++) {
        const pos = positions[i % positions.length];
        instances[i].setPosition(pos.x, pos.y);
        placedByAction(interp, instances[i]);
      }
    },
  },
  SetX: {
    executeInstance(interp, e, inst) {
      inst.setPosition(interp.expr(e, 0), inst.y);
      placedByAction(interp, inst);
    },
  },
  SetY: {
    executeInstance(interp, e, inst) {
      inst.setPosition(inst.x, interp.expr(e, 0));
      placedByAction(interp, inst);
    },
  },
  SwapPosition: {
    executeInstance(interp, e, inst) {
      const group = interp.currentGroup;
      if (group) (group.swaps ??= []).push(inst);
    },
  },
  Stop: {
    executeInstance(interp, e, inst) {
      inst.movement?.stop?.(e.colliding === true);
      clampCorner(interp, e, inst);
    },
  },
  Start: {
    executeInstance(interp, e, inst) { inst.movement?.start?.(); },
  },
  Bounce: {
    executeInstance(interp, e, inst) {
      inst.movement?.bounce?.();
      clampCorner(interp, e, inst);
    },
  },
  Reverse: {
    executeInstance(interp, e, inst) { inst.movement?.reverse?.(); },
  },
  SetSpeed: {
    executeInstance(interp, e, inst) {
      inst.movement?.setSpeed?.(interp.expr(e, 0));
    },
  },
  SetAcceleration: {
    executeInstance(interp, e, inst) { inst.movement?.setAcceleration?.(interp.expr(e, 0)); },
  },
  SetDeceleration: {
    executeInstance(interp, e, inst) { inst.movement?.setDeceleration?.(interp.expr(e, 0)); },
  },
  // 0 = opaque … 128
  SetSemiTransparency: {
    executeInstance(interp, e, inst) {
      inst.ink = { effect: 1, value: Math.max(0, Math.min(128, Math.trunc(Number(interp.expr(e, 0)) || 0))) };
    },
  },
  // 0 = opaque … 255
  SetAlphaCoefficient: {
    executeInstance(interp, e, inst) {
      inst.alpha = 255 - Math.max(0, Math.min(255, Math.trunc(Number(interp.expr(e, 0)) || 0)));
    },
  },
  SetInkEffect: {
    executeInstance(interp, e, inst) {
      const p = e.params[0]?.value;
      inst.ink = { effect: p?.value1 ?? 0, value: p?.value2 ?? 0 };
    },
  },
  SetMaximumSpeed: {
    executeInstance(interp, e, inst) {
      inst.movement?.setMaxSpeed?.(interp.expr(e, 0));
    },
  },
  SetDirection: {
    executeInstance(interp, e, inst) {
      const direction = interp.direction(e, 0) & 31;
      if (inst.direction === direction) return;
      setDirection(inst, direction);
    },
  },
  // anaconda: only the displayed direction is forced, the movement keeps
  // its own direction
  ForceDirection: {
    executeInstance(interp, e, inst) { inst.forceDirection(interp.direction(e, 0) & 31); },
  },
  RestoreDirection: {
    executeInstance(interp, e, inst) { inst.restoreDirection(); },
  },
  LookAt: {
    execute(interp, e) {
      const pos = interp.positions(e, e.params[0]?.value)[0];
      if (!pos) return;
      for (const inst of interp.getInstances(e)) {
        setDirection(inst,
          interp.directionFrom(inst.x, inst.y, Math.trunc(pos.x), Math.trunc(pos.y)));
      }
    },
  },
  Wrap: {
    // anaconda: sets the instance's wrap flag; the interpreter wraps it once
    // it is completely outside (usually a few ticks after "leaving")
    executeInstance(interp, e, inst) {
      inst.wrap = true;
      const fs = interp.rt.frameState;
      wrapInstance(inst, fs.width, fs.height);
    },
  },

  // --------------------------------------------------- object animation
  StopAnimation: {
    executeInstance(interp, e, inst) { inst.animStopped = true; },
  },
  StartAnimation: {
    executeInstance(interp, e, inst) { inst.animStopped = false; },
  },
  ForceAnimation: {
    executeInstance(interp, e, inst) {
      inst.setAnimationIndex(interp.val(e, 0), true);
    },
  },
  RestoreAnimation: {
    executeInstance(interp, e, inst) {
      inst.animForced = false;
      inst.setAnimationIndex(inst.oldAnimIndex >= 0 ? inst.oldAnimIndex : 0);
    },
  },
  ForceFrame: {
    executeInstance(interp, e, inst) {
      inst.frameIndex = Math.max(0, interp.expr(e, 0));
      inst.frameForced = true;
      inst.updateBoundingBox();
    },
  },
  RestoreFrame: {
    executeInstance(interp, e, inst) { inst.frameForced = false; },
  },
  ForceSpeed: {
    executeInstance(interp, e, inst) {
      inst.speedForced = true;
      inst.forcedSpeed = interp.expr(e, 0);
      inst.updateAnimSpeed();
    },
  },
  RestoreSpeed: {
    executeInstance(interp, e, inst) {
      inst.speedForced = false;
      inst.updateAnimSpeed();
    },
  },

  // ------------------------------------------------------ object state
  Destroy: {
    executeInstance(interp, e, inst) {
      interp.rt.frameState.destroyInstance(inst);
    },
  },
  Hide: {
    executeInstance(interp, e, inst) { inst.visible = false; },
  },
  // ends blinking as well: the title of Ancient Sword blinks for 10 ticks and
  // stands still from "show" on
  Show: {
    executeInstance(interp, e, inst) { inst.visible = true; inst.flashing = false; },
  },
  // anaconda Instance.flash: blinks from now on (render.js blinks
  // instances with inst.flashing set)
  FlashDuring: {
    executeInstance(interp, e, inst) { startFlash(interp, inst, interp.timeParam(e, 0), false); },
  },
  // Active: paste the current image into the background (param PASTE:
  // obstacle type 0 none, 1 obstacle, 2 platform, 3 ladder); the pasted
  // image becomes a static backdrop drawn from its top-left corner
  PasteActive: {
    executeInstance(interp, e, inst) {
      const handle = inst.currentImageHandle;
      const img = handle == null ? null : interp.rt.game.images?.get(handle);
      if (!img) return;
      const fs = interp.rt.frameState;
      const p = e.params[0]?.value;
      const obstacleType = typeof p === 'number' ? (p === 4 ? 0 : p) : 0;
      fs.pasteCount = (fs.pasteCount || 0) + 1;
      const item = {
        handle: -100000 - fs.pasteCount, objectType: 1, name: 'pasted', flags: {}, inkEffect: 0,
        properties: { kind: 'backdrop', image: handle, obstacleType, collisionMode: 0, width: img.width, height: img.height },
      };
      fs.createInstance(item, Math.round(inst.x1), Math.round(inst.y1), inst.layer);
      fs.invalidateObstacles?.();
    },
  },
  SetFrameBackgroundColor: { // until the end of the frame
    execute(interp, e) {
      const p = e.params[0]?.value;
      interp.rt.frameState.backgroundColor = p?.r !== undefined ? p : colorRef(interp.expr(e, 0));
    },
  },
  // those at a point (layer, x, y, fine detection)
  DeleteCreatedBackdrops: {
    execute(interp, e) {
      const fs = interp.rt.frameState;
      const [layer, x, y, fine] = [0, 1, 2, 3].map((i) => Math.trunc(Number(interp.expr(e, i)) || 0));
      for (const b of [...fs.backdrops]) {
        if (b.item.name !== 'pasted' || (layer > 0 && (b.layer || 0) !== layer - 1)) continue;
        if (x < b.x1 || y < b.y1 || x >= b.x2 || y >= b.y2) continue;
        const m = fine ? instanceMask(b) : null;
        if (!m || m.data[(y - b.y1) * m.width + (x - b.x1)]) fs.remove(b);
      }
      fs.invalidateObstacles();
    },
  },
  // pictures pasted into the background, of one layer (1 = lowest; 0 = all)
  DeleteAllCreatedBackdrops: {
    execute(interp, e) {
      const fs = interp.rt.frameState;
      const layer = Math.trunc(Number(interp.expr(e, 0)) || 0);
      for (const b of [...fs.backdrops]) if (b.item.name === 'pasted' && (layer <= 0 || (b.layer || 0) === layer - 1)) fs.remove(b);
      fs.invalidateObstacles();
    },
  },
  MoveBehind: { executeInstance: (interp, e, inst) => moveNextTo(interp, e, inst, false) },
  MoveInFront: { executeInstance: (interp, e, inst) => moveNextTo(interp, e, inst, true) },
  AddToDebugger: { executeInstance() {} },
  SelectMovement: {
    executeInstance(interp, e, inst) {
      const i = Math.trunc(indexOrExpr(interp, e, 0));
      if (i !== (inst.movementIndex ?? 0)) interp.rt.attachMovement(inst, i);
    },
  },
  SetGravity: { // platform movement
    executeInstance(interp, e, inst) { inst.movement?.setGravity?.(Number(interp.expr(e, 0)) || 0); },
  },
  // changes the images of the object, so of all its instances, until the
  // frame ends
  ReplaceColor: {
    execute(interp, e) {
      const [from, to] = [0, 1].map((i) => rgbNumber(e.params[i]?.value));
      const all = (interp.rt.recolored ??= new Map());
      for (const handle of new Set(interp.getInstances(e).map((i) => i.handle))) {
        const colors = (all.get(handle) ?? []).map(([a, b]) => [a, b === from ? to : b]);
        if (!colors.some(([a]) => a === from)) colors.push([from, to]);
        all.set(handle, colors);
      }
    },
  },
  MoveToLayer: { // 1 = lowest layer; the object becomes the topmost one there
    executeInstance(interp, e, inst) {
      const fs = interp.rt.frameState;
      const layer = Math.trunc(interp.expr(e, 0)) - 1;
      if (!(layer >= 0 && layer < (fs.frame.layers?.length || 1))) return;
      inst.layer = layer;
      ACTIONS.BringToFront.executeInstance(interp, e, inst);
    },
  },
  BringToFront: {
    executeInstance(interp, e, inst) {
      const list = interp.rt.frameState.instances;
      const i = list.indexOf(inst);
      if (i >= 0) { list.splice(i, 1); list.push(inst); interp.rt.frameState.version++; }
    },
  },
  BringToBack: {
    executeInstance(interp, e, inst) {
      const list = interp.rt.frameState.instances;
      const i = list.indexOf(inst);
      if (i < 0) return;
      // Klik & Play: text and counters stay below the actives (FrameState.spriteBase)
      list.splice(i, 1);
      list.splice(interp.rt.frameState.spriteBase?.() ?? 0, 0, inst);
      interp.rt.frameState.version++;
    },
  },
  SetAlterableValue: {
    executeInstance(interp, e, inst) {
      inst.values[interp.val(e, 0)] = interp.expr(e, 1);
    },
  },
  AddToAlterable: {
    executeInstance(interp, e, inst) {
      const i = interp.val(e, 0);
      inst.values[i] = (inst.values[i] ?? 0) + interp.expr(e, 1);
    },
  },
  SubtractFromAlterable: {
    executeInstance(interp, e, inst) {
      const i = interp.val(e, 0);
      inst.values[i] = (inst.values[i] ?? 0) - interp.expr(e, 1);
    },
  },
  SetAlterableString: {
    executeInstance(interp, e, inst) {
      inst.strings[interp.val(e, 0)] = String(interp.expr(e, 1));
    },
  },
  SpreadValue: {
    execute(interp, e) {
      const index = interp.val(e, 0);
      const start = interp.expr(e, 1);
      const instances = interp.getInstances(e);
      for (let n = 0; n < instances.length; n++) {
        instances[instances.length - 1 - n].values[index] = start + n;
      }
    },
  },
  EnableFlag: {
    executeInstance(interp, e, inst) {
      inst.flags[((interp.expr(e, 0) % 32) + 32) % 32] = true;
    },
  },
  DisableFlag: {
    executeInstance(interp, e, inst) {
      inst.flags[((interp.expr(e, 0) % 32) + 32) % 32] = false;
    },
  },
  ToggleFlag: {
    executeInstance(interp, e, inst) {
      const i = ((interp.expr(e, 0) % 32) + 32) % 32;
      inst.flags[i] = !inst.flags[i];
    },
  },
  Shoot: {
    execute(interp, e) { shoot(interp, e, null); },
  },
  ShootToward: {
    execute(interp, e) {
      const pos = interp.positions(e, e.params[1]?.value)[0];
      if (!pos) return;
      shoot(interp, e, pos);
    },
  },

  // ------------------------------------------------------------ counter
  SetCounterValue: {
    executeInstance(interp, e, inst) { setCounter(interp, inst, interp.expr(e, 0)); },
  },
  AddCounterValue: {
    executeInstance(interp, e, inst) {
      setCounter(interp, inst, (inst.counterValue ?? 0) + interp.expr(e, 0));
    },
  },
  SubtractCounterValue: {
    executeInstance(interp, e, inst) {
      setCounter(interp, inst, (inst.counterValue ?? 0) - interp.expr(e, 0));
    },
  },
  SetMinimumValue: {
    executeInstance(interp, e, inst) {
      inst.counterMin = interp.expr(e, 0);
      setCounter(interp, inst, inst.counterValue ?? 0);
    },
  },
  SetCounterColor1: { executeInstance(interp, e, inst) { (inst.barColors ??= {}).color1 = colorRef(interp.expr(e, 0)); } },
  SetCounterColor2: { executeInstance(interp, e, inst) { (inst.barColors ??= {}).color2 = colorRef(interp.expr(e, 0)); } },
  SetMaximumValue: {
    executeInstance(interp, e, inst) {
      inst.counterMax = interp.expr(e, 0);
      setCounter(interp, inst, inst.counterValue ?? 0);
    },
  },

  // --------------------------------------------------------------- text
  DisplayText: {
    execute(interp, e) { displayText(interp, e, false); },
  },
  FlashText: {
    execute(interp, e) { displayText(interp, e, true); },
  },
  EraseText: {
    executeInstance(interp, e, inst) { inst.visible = false; inst.flashShowTick = null; },
  },
  DisplayAlterableString: {
    executeInstance(interp, e, inst) {
      inst.paragraphIndex = -1;
      inst.visible = true;
    },
  },
  SetParagraph: {
    executeInstance(interp, e, inst) {
      inst.paragraphIndex = fixedIndex(interp, e, 0);
      inst.textOverride = undefined;
    },
  },
  NextParagraph: {
    executeInstance(interp, e, inst) {
      inst.paragraphIndex = (inst.paragraphIndex ?? 0) + 1;
      inst.textOverride = undefined;
    },
  },
  PreviousParagraph: {
    executeInstance(interp, e, inst) {
      inst.paragraphIndex = Math.max(0, (inst.paragraphIndex ?? 0) - 1);
      inst.textOverride = undefined;
    },
  },
  SetTextColor: {
    executeInstance(interp, e, inst) {
      inst.textColor = e.params[0]?.value ?? null;
    },
  },
  SetString: {
    executeInstance(interp, e, inst) {
      inst.textOverride = String(interp.expr(e, 0));
    },
  },

  // ----------------------------------------------------------- question
  // anaconda actions/question.py: show the question at the position and
  // pause the application until an answer is clicked
  // Klik & Play: questions that are not created at start get an instance
  // here (like DisplayText)
  AskQuestion: {
    execute(interp, e) {
      const createValue = e.params[0]?.value;
      const position = createValue?.position ?? createValue;
      const pos = position ? interp.positions(e, position)[0] : null;
      let instances = interp.getInstances(e);
      if (!instances.length && interp.rt.game.isOld) {
        const item = interp.rt.game.frameItems.get(e.objectInfo);
        if (item) instances = [interp.rt.frameState.createInstance(item, pos?.x ?? 0, pos?.y ?? 0)];
      }
      const inst = instances[0];
      if (inst) interp.rt.askQuestion?.(inst, pos ? pos.x : inst.x, pos ? pos.y : inst.y);
    },
  },

  // ------------------------------------------- transform / font (render.js)
  SetScale: {
    executeInstance(interp, e, inst) { const v = interp.expr(e, 0); inst.scaleX = v; inst.scaleY = v; },
  },
  SetXScale: { executeInstance(interp, e, inst) { inst.scaleX = interp.expr(e, 0); } },
  SetYScale: { executeInstance(interp, e, inst) { inst.scaleY = interp.expr(e, 0); } },
  SetAngle: {
    executeInstance(interp, e, inst) { inst.angle = ((interp.expr(e, 0) % 360) + 360) % 360; },
  },
  SetFontName: { executeInstance(interp, e, inst) { fontOf(inst).face = String(interp.expr(e, 0)); } },
  SetFontSize: { executeInstance(interp, e, inst) { fontOf(inst).size = interp.expr(e, 0); } },
  SetBold: { executeInstance(interp, e, inst) { fontOf(inst).bold = !!interp.expr(e, 0); } },
  SetItalic: { executeInstance(interp, e, inst) { fontOf(inst).italic = !!interp.expr(e, 0); } },
  SetUnderline: { executeInstance(interp, e, inst) { fontOf(inst).underline = !!interp.expr(e, 0); } },

  // ------------------------------------------------------ window/menu
  HideCursor: { execute: (interp) => interp.rt.setCursorVisible?.(false) },
  ShowCursor: { execute: (interp) => interp.rt.setCursorVisible?.(true) },
  // Programm starten (RuntimeCore.executeProgram): Spiel im Ordner laden,
  // sonst protokollieren
  ExecuteFixedProgram: {
    execute(interp, e) {
      const v = e.params[0]?.value || {};
      interp.rt.executeProgram(v.filename ?? '', v.command ?? '');
    },
  },
  // Menüleiste (runtime/menubar.js, Anzeige widgets.js)
  HideMenu: { execute: (interp) => { interp.rt.menu?.setVisible(false); interp.rt.onMenuChange?.(); } },
  ShowMenu: { execute: (interp) => { interp.rt.menu?.setVisible(true); interp.rt.onMenuChange?.(); } },
  ActivateMenu: { execute: (interp, e) => interp.rt.menu?.setDisabled(menuParam(e), false) },
  DeactivateMenu: { execute: (interp, e) => interp.rt.menu?.setDisabled(menuParam(e), true) },
  CheckMenu: { execute: (interp, e) => interp.rt.menu?.setChecked(menuParam(e), true) },
  UncheckMenu: { execute: (interp, e) => interp.rt.menu?.setChecked(menuParam(e), false) },
  SendMenuCommand: { execute: (interp, e) => interp.rt.menu?.select(menuParam(e)) },
  CenterDisplay: {
    execute(interp, e) {
      const pos = interp.positions(e, e.params[0]?.value)[0];
      if (pos) interp.rt.centerDisplay?.(pos.x, pos.y);
    },
  },
  CenterDisplayX: {
    execute(interp, e) { interp.rt.centerDisplayX?.(interp.expr(e, 0)); },
  },
  CenterDisplayY: {
    execute(interp, e) { interp.rt.centerDisplayY?.(interp.expr(e, 0)); },
  },
};
