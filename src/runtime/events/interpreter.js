// The event interpreter: executes a parsed event table (parseEvents output)
// each tick. Port of anaconda mmfparser/player/event/player.pyx (Group
// execution with per-group selectedInstances scoping, triggered vs always
// groups, notAlways/once via loopCount, containers) on top of the dispatch
// tables in conditions.js / actions.js / expressions.js.

import { menuParam } from '../menubar.js';
import { conditionName, actionName, objectTypeName } from '../../format/loaders/eventnames.js';
import { CONDITIONS } from './conditions.js';
import { ACTIONS } from './actions.js';
import { Evaluator, compareValues } from './expressions.js';
import { telemetry } from '../telemetry.js';
import * as collisionModule from '../collision.js';
import { extensionFor } from '../extensions.js';
import { t } from '../../i18n.js';

const OR_NONE = 0;
const OR_LOGICAL = 1;
const OR_FILTERED = 2;

const MISSING_CONDITION = { check: () => false };

// check()-style conditions that evaluate e.negated themselves
const SELF_NEGATING = new Set([
  'GroupActivated', 'KeyPressed', 'KeyDown', 'MouseInZone', 'MouseOnObject',
  'WhileMousePressed', 'PlayerKeyDown', 'PlayerKeyPressed', 'MusicFinished',
  'NoMusicPlaying', 'NoSamplesPlaying', 'IsOverlapping',
]);
const MISSING_ACTION = { execute: () => {} };

const isQualifier = (handle) => (handle & 32768) === 32768;

// LeavingPlayfield/EnteringPlayfield parameter bits (anaconda PLAYFIELD_FLAGS)
const DIR_LEFT = 1;
const DIR_RIGHT = 2;
const DIR_UP = 4;
const DIR_DOWN = 8;
// corner bits (anaconda get_leaving_corners): 1 up, 2 down, 4 left, 8 right
function cornersMatch(dirs, corners) {
  return ((corners & 1) && (dirs & DIR_UP))
    || ((corners & 2) && (dirs & DIR_DOWN))
    || ((corners & 4) && (dirs & DIR_LEFT))
    || ((corners & 8) && (dirs & DIR_RIGHT));
}

function leavingCorners(box, width, height) {
  let corners = 0;
  if (box[1] < 0) corners |= 1;
  if (box[3] > height) corners |= 2;
  if (box[0] < 0) corners |= 4;
  if (box[2] > width) corners |= 8;
  return corners;
}

const sameBox = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

function enteringCorners(box, width, height) {
  let corners = 15;
  if (box[0] < width) corners &= ~8;
  if (box[1] < height) corners &= ~2;
  if (box[2] > 0) corners &= ~4;
  if (box[3] > 0) corners &= ~1;
  return corners;
}

// wrap an instance that is completely outside the playfield (anaconda
// update_playfield; inst.wrapDirs: PLAYFIELD_FLAGS of the LeavingPlayfield
// conditions, all sides when unknown)
export function wrapInstance(inst, width, height) {
  const dirs = inst.wrapDirs || 15;
  const hx = inst.x - inst.x1;
  const hy = inst.y - inst.y1;
  let { x, y } = inst;
  if ((dirs & DIR_UP) && inst.y2 < 0) y = height - inst.height + hy;
  if ((dirs & DIR_DOWN) && inst.y1 > height) y = hy;
  if ((dirs & DIR_LEFT) && inst.x2 < 0) x = width - inst.width + hx;
  if ((dirs & DIR_RIGHT) && inst.x1 > width) x = hx;
  if (x !== inst.x || y !== inst.y) inst.setPosition(x, y);
}

class Container {
  constructor(parent, enabled = true, name = '') {
    this.parent = parent;
    this.enabled = enabled;
    this.name = name;
  }

  isEnabled() {
    return this.enabled && (!this.parent || this.parent.isEnabled());
  }

  enable() {
    if (this.enabled) return;
    this.enabled = true;
  }

  disable() { this.enabled = false; }
}

class Group {
  constructor(interp, conditionGroups, actions, container, index, orType) {
    this.interp = interp;
    this.container = container;
    this.index = index;
    this.orType = orType;
    this.enabled = true;
    this.loopCountMark = -2;
    this.swaps = null;
    // per anaconda, the first condition of each OR subgroup determines
    // whether that subgroup is triggered
    this.conditionGroups = conditionGroups.map((list) => list.map(
      (raw, ci) => interp.compileCondition(raw, this, ci)));
    this.actions = actions.map((raw) => interp.compileAction(raw, this));
    const first = this.conditionGroups[0]?.[0];
    this.triggered = first ? first.triggered : false;
    this.notAlways = this.conditionGroups.some(
      (list) => list.some((c) => c.name === 'NotAlways'));
    interp.finishGroupCompile(this);
  }

  execute() {
    if (!this.container.isEnabled()) return;
    const ep = this.interp;
    const oldSelected = ep.selected;
    const oldGroup = ep.currentGroup;
    ep.currentGroup = this;
    let allSelected = null;
    if (this.orType === OR_NONE) ep.selected = new Map();
    else allSelected = new Map();

    let value = false;
    for (const conditionGroup of this.conditionGroups) {
      let groupValue = false;
      if (this.orType !== OR_NONE) ep.selected = new Map();
      let ok = true;
      for (const cond of conditionGroup) {
        if (!ep.checkCondition(cond)) { ok = false; break; }
      }
      if (ok) { groupValue = true; value = true; }
      if ((this.orType === OR_LOGICAL && groupValue) || this.orType === OR_FILTERED) {
        for (const [k, v] of ep.selected) {
          const existing = allSelected.get(k);
          if (existing) {
            for (const inst of v) if (!existing.includes(inst)) existing.push(inst);
          } else {
            allSelected.set(k, v.slice());
          }
        }
      }
    }

    // notAlways / only-once handling (anaconda Group.execute)
    if (!value) {
      if (this.notAlways) this.enabled = true;
    } else if (!this.enabled) {
      if (this.triggered) {
        if (this.loopCountMark + 1 >= ep.loopCount) {
          this.loopCountMark = ep.loopCount;
          value = false;
        }
      } else if (this.loopCountMark + 1 < ep.loopCount) {
        this.enabled = true;
      } else {
        this.loopCountMark = ep.loopCount;
        value = false;
      }
    }
    if (!value) {
      ep.selected = oldSelected;
      ep.currentGroup = oldGroup;
      return;
    }
    if (this.orType !== OR_NONE) ep.selected = allSelected;

    this.fired = (this.fired ?? 0) + 1; // diagnostics (test/headless.mjs)
    // id of this action list run (explicit positioning, see clampCorner)
    const oldRun = ep.actionRun;
    ep.actionRun = ep.actionSerial = (ep.actionSerial ?? 0) + 1;
    this.runActions(0, oldSelected, oldGroup, oldRun);
  }

  // actions from index `from` on, then the group's epilogue. A modal
  // extension dialog (kcpop) suspends the event loop right after its
  // action when this group runs at the top of the main loop; the rest of
  // the action list continues when the dialog is answered
  // (EventInterpreter.resume), like the blocking Windows MessageBox.
  runActions(from, oldSelected, oldGroup, oldRun) {
    const ep = this.interp;
    const acts = this.actions;
    for (let i = from; i < acts.length; i++) {
      ep.executeAction(acts[i]);
      if (ep.suspendRequested && ep.inMainLoop && ep.groupDepth === 1 && i + 1 < acts.length) {
        const selected = ep.selected;
        const run = ep.actionRun;
        ep.suspendHere(() => {
          ep.selected = selected;
          ep.currentGroup = this;
          ep.actionRun = run;
          ep.groupDepth++;
          ep.inMainLoop = true;
          try {
            this.runActions(i + 1, oldSelected, oldGroup, oldRun);
          } finally {
            ep.groupDepth--;
            ep.inMainLoop = false;
          }
        });
        ep.selected = oldSelected;
        ep.currentGroup = oldGroup;
        ep.actionRun = oldRun;
        return;
      }
    }
    ep.actionRun = oldRun;

    if (this.swaps && this.swaps.length > 1) {
      const i = Math.floor(ep.random() * this.swaps.length);
      let j = Math.floor(ep.random() * this.swaps.length);
      if (j === i) j = (i + 1) % this.swaps.length;
      const a = this.swaps[i];
      const b = this.swaps[j];
      const [ax, ay] = [a.x, a.y];
      a.setPosition(b.x, b.y);
      b.setPosition(ax, ay);
    }
    this.swaps = null;

    if (this.notAlways) {
      this.enabled = false;
      this.loopCountMark = ep.loopCount;
    }
    // NOTE: anaconda leaves the selection map in place on success; we
    // restore it so nested generated events cannot corrupt an outer group.
    ep.selected = oldSelected;
    ep.currentGroup = oldGroup;
  }
}

// Instance-pair bookkeeping for collision polling without hashing pair
// keys: the lower-id instance of a pair keeps Maps partner id -> poll
// generation, `_ov` (overlapping at that poll) and `_tc` (reported by a
// movement in the interval before that poll).
const pairLo = (a, b) => (a.id < b.id ? a : b);
const pairHi = (a, b) => (a.id < b.id ? b : a);
function pairMap(inst, field) {
  let m = inst[field];
  if (!m) { m = new Map(); inst[field] = m; }
  return m;
}
function prunePairs(m, keepFrom) {
  for (const [k, v] of m) if (v < keepFrom) m.delete(k);
}

export class EventInterpreter {
  constructor(rt, parsed) {
    this.rt = rt;
    this.parsed = parsed;
    this.evaluator = new Evaluator(this);
    this.random = Math.random;

    this.missing = new Set();
    this.missingCounts = new Map();
    this.errorCount = 0;
    this.loggedErrors = new Set();

    this.loopCount = 0;
    this.started = false;
    // modal dialog suspension (runMainLoop / resume)
    this.groupDepth = 0;
    this.inMainLoop = false;
    this.suspendRequested = false;
    this.suspended = false;
    this.resumeStack = [];
    this.fastLoops = new Map(); // name -> { index, running }
    this.fastLoopDepth = 0;
    this.fastLoopRounds = 0;
    this.selected = new Map();
    this.objectIndex = -1;
    this.currentGroup = null;
    this.numberOfPlayers = parsed.numberOfPlayers || 1;

    this.groups = [];
    this.alwaysGroups = [];
    this.containersById = new Map();
    this.conditionsByName = new Map();

    // trigger bookkeeping
    // collision poll generation: pairs overlapping at poll `pollGen` or
    // reported in the interval before it are "in contact"; pairs reported
    // since then carry pollGen + 1 (see pairMap)
    this.pollGen = 0;
    this.bgContacts = new Set();    // instance ids in background contact
    this.prevBoxes = new Map();     // instance id -> [x1,y1,x2,y2]

    this.collision = collisionModule;

    this.compile(parsed);
  }

  // ------------------------------------------------------------- compile

  compile(parsed) {
    const base = new Container(null, true, '(base)');
    let container = base;
    for (const [index, group] of (parsed.groups || []).entries()) {
      const conds = group.conditions;
      if (!conds.length) continue;
      const firstName = conditionName(conds[0].objectType, conds[0].num);
      if (firstName === 'NewGroup') {
        const value = conds[0].parameters[0]?.value || {};
        container = new Container(container, (value.flags & 1) === 0, value.name || '');
        container.index = index;
        if (value.id !== undefined) {
          const same = this.containersById.get(value.id);
          if (same) same.push(container); else this.containersById.set(value.id, [container]);
        }
        continue;
      }
      if (firstName === 'GroupEnd') {
        container = container.parent || base;
        continue;
      }

      // OrLogical / OrFiltered split (anaconda EventPlayer.initialize)
      let orType = OR_NONE;
      const subGroups = [];
      let current = [];
      for (const c of conds) {
        const name = conditionName(c.objectType, c.num);
        if (name === 'OrLogical' || name === 'OrFiltered') {
          orType = name === 'OrLogical' ? OR_LOGICAL : OR_FILTERED;
          if (current.length) subGroups.push(current);
          current = [];
          continue;
        }
        current.push(c);
      }
      if (current.length) subGroups.push(current);

      if (orType === OR_NONE || subGroups.length <= 1) {
        this.addGroup(new Group(this, [subGroups[0] || conds], group.actions,
          container, index, OR_NONE));
      } else {
        const alwaysSubs = subGroups.filter((s) => (s[0].flags & 32) !== 0);
        const generatedSubs = subGroups.filter((s) => (s[0].flags & 32) === 0);
        for (const sub of generatedSubs) {
          this.addGroup(new Group(this, [sub], group.actions, container, index, OR_NONE));
        }
        if (alwaysSubs.length) {
          this.addGroup(new Group(this, alwaysSubs, group.actions, container,
            index, orType));
        }
      }
    }

    // trigger condition buckets
    const byName = (...names) => names.flatMap((n) => this.conditionsByName.get(n) || []);
    this.startConds = byName('StartOfFrame');
    this.timerConds = byName('TimerEquals', 'TimerGreater', 'TimerLess', 'Every');
    this.keyConds = byName('KeyPressed', 'AnyKeyPressed');
    this.mouseConds = byName('MouseClicked', 'MouseClickedInZone');
    this.objectClickConds = byName('ObjectClicked');
    this.playerKeyConds = byName('PlayerKeyPressed');
    this.leavingConds = byName('LeavingPlayfield');
    this.enteringConds = byName('EnteringPlayfield');
    this.collisionConds = byName('OnCollision');
    this.bgConds = byName('OnBackgroundCollision');
    this.animFinishedConds = byName('AnimationFinished');
    this.allDestroyedConds = byName('AllDestroyed');
    this.playerDiedConds = byName('PlayerDied');
    this.pathConds = byName('PathFinished');
    this.extClickConds = [...this.conditionsByName.values()].flat()
      .filter((e) => e.def.clickTrigger);
    this.nodeConds = byName('NodeReached');
    this.namedNodeConds = byName('NamedNodeReached');

    // anaconda frame.register_stop_collision: pairs (object, partner) whose
    // OnCollision event stops/bounces the object
    this.stopPairs = new Set();
    for (const e of this.collisionConds) {
      e.firstHandles = this.resolveObjects(e.objectInfo);
      e.secondHandles = this.resolveObjects(e.params[0]?.value?.objectInfo ?? 0xffff);
      for (const act of e.group?.actions || []) {
        if (act.name !== 'Stop' && act.name !== 'Bounce') continue;
        for (const h of this.resolveObjects(act.objectInfo)) {
          for (const [own, other] of [[e.firstHandles, e.secondHandles], [e.secondHandles, e.firstHandles]]) {
            if (own.includes(h)) for (const o of other) this.stopPairs.add(`${h}:${o}`);
          }
        }
      }
    }
    // set of handles that need box snapshots / collision sweeps
    this.borderHandles = new Set();
    for (const e of [...this.leavingConds, ...this.enteringConds]) {
      for (const h of this.resolveObjects(e.objectInfo)) this.borderHandles.add(h);
    }
    // anaconda OutsidePlayfield/InsidePlayfield also register the object
    // for border handling (ball bounce)
    for (const e of byName('OutsidePlayfield', 'InsidePlayfield')) {
      for (const h of this.resolveObjects(e.objectInfo)) this.borderHandles.add(h);
    }
    this.bgHandles = new Set();
    for (const e of [...this.bgConds, ...byName('IsOverlappingBackground')]) {
      for (const h of this.resolveObjects(e.objectInfo)) this.bgHandles.add(h);
    }
    // objects that never fall asleep far from the screen (offstage.js)
    this.awakeHandles = new Set();
    for (const e of [...this.bgConds, ...this.leavingConds, ...this.enteringConds, ...this.collisionConds, ...byName('IsOverlapping')]) {
      for (const h of this.resolveObjects(e.objectInfo)) this.awakeHandles.add(h);
      const other = e.params[0]?.value?.objectInfo;
      if (other !== undefined) for (const h of this.resolveObjects(other)) this.awakeHandles.add(h);
    }
    // LeavingPlayfield groups containing Wrap for the object set the wrap
    // directions of leaving instances (anaconda LeavingPlayfield.set_corners)
    for (const e of this.leavingConds) {
      const own = new Set(this.resolveObjects(e.objectInfo));
      e.wrap = e.group.actions.some((a) => a.name === 'Wrap'
        && this.resolveObjects(a.objectInfo).some((h) => own.has(h)));
    }
  }

  addGroup(group) {
    this.groups.push(group);
    if (!group.triggered) this.alwaysGroups.push(group);
  }

  compileCondition(raw, group, index) {
    let name = conditionName(raw.objectType, raw.num);
    let def = (name && CONDITIONS[name]) || null;
    if (!def && raw.objectType >= 32 && raw.num <= -81) {
      def = extensionFor(this.rt.game, raw.objectType)?.conditions?.[-raw.num - 81] ?? null;
      if (def) name = `ext:${raw.objectType}:${raw.num}`;
    }
    if (!def) {
      this.reportMissing('condition', raw.objectType, raw.num);
      def = MISSING_CONDITION;
    }
    let comparison;
    for (const p of raw.parameters) {
      if (p.value && p.value.comparison !== undefined) comparison = p.value.comparison;
    }
    const e = {
      kind: 'condition',
      raw,
      name,
      def,
      objectType: raw.objectType,
      num: raw.num,
      objectInfo: raw.objectInfo,
      params: raw.parameters,
      negated: (raw.otherFlags & 1) !== 0,
      comparison,
      // (extension conditions the player answers by asking each tick, `poll`,
      // have nothing that would generate them)
      triggered: index === 0 && (raw.flags & 32) === 0 && !def.poll,
      state: {},
      group,
      iterate: def.checkInstance !== undefined,
    };
    if (name) {
      let list = this.conditionsByName.get(name);
      if (!list) { list = []; this.conditionsByName.set(name, list); }
      list.push(e);
    }
    return e;
  }

  compileAction(raw, group) {
    let name = actionName(raw.objectType, raw.num);
    let def = (name && ACTIONS[name]) || null;
    if (!def && raw.objectType >= 32 && raw.num >= 80) {
      def = extensionFor(this.rt.game, raw.objectType)?.actions?.[raw.num - 80] ?? null;
      if (def) name = `ext:${raw.objectType}:${raw.num}`;
    }
    if (!def) {
      this.reportMissing('action', raw.objectType, raw.num);
      def = MISSING_ACTION;
    }
    return {
      kind: 'action',
      raw,
      name,
      def,
      objectType: raw.objectType,
      num: raw.num,
      objectInfo: raw.objectInfo,
      params: raw.parameters,
      state: {},
      group,
      iterate: def.executeInstance !== undefined,
    };
  }

  // post-compile pass: flags that depend on the whole group (anaconda
  // CollidingCommon + CreateObject.created)
  finishGroupCompile(group) {
    const conds = group.conditionGroups.flat();
    const overlapHandles = (a, b) => {
      const setA = this.resolveObjects(a);
      const setB = new Set(this.resolveObjects(b));
      return setA.some((h) => setB.has(h));
    };
    for (const act of group.actions) {
      if (act.name === 'Stop' || act.name === 'Bounce') {
        // anaconda CollidingCommon.created (first matching rule wins)
        const own = (c) => overlapHandles(c.objectInfo, act.objectInfo);
        act.stopCorner = conds.some((c) => c.name === 'LeavingPlayfield' && own(c));
        act.colliding = !act.stopCorner && (
          conds.some((c) => c.name === 'IsOverlapping' && own(c))
          || conds.some((c) => c.name === 'OnCollision')
          || conds.some((c) => c.name === 'OnBackgroundCollision' && own(c))
          || conds.some((c) => c.name === 'IsOverlappingBackground'));
      } else if (act.name === 'CreateObject') {
        const objectInfo = act.params[0]?.value?.objectInfo;
        const parent = act.params[0]?.value?.position?.objectInfoParent;
        for (const other of group.actions) {
          if (other.name === 'CreateObject') {
            if (other.params[0]?.value?.objectInfo === objectInfo) {
              if (other === act) act.clearInstances = objectInfo !== parent;
              break;
            }
          } else if (other.objectType >= 2 && other.objectInfo === objectInfo) {
            act.selectInstance = false;
            break;
          }
        }
      }
    }
  }

  reportMissing(kind, objectType, num) {
    const name = kind === 'condition'
      ? conditionName(objectType, num)
      : kind === 'action' ? actionName(objectType, num) : null;
    const typeName = objectType >= 32
      ? `Extension[${this.rt.game?.extensions?.[objectType - 32]?.name ?? objectType - 32}]`
      : objectTypeName(objectType);
    const label = `${typeName}.${name ?? `(${objectType},${num})`}`;
    const key = `${kind} ${label}`;
    telemetry.missingFeature(kind, label);
    this.missing.add(key);
    this.missingCounts.set(key, (this.missingCounts.get(key) ?? 0) + 1);
  }

  // ---------------------------------------------------------- main loop

  loop() {
    this.loopCount++;
    if (!this.started) {
      this.started = true;
      this.snapshotBoxes();
      this.generateEvent('StartOfFrame');
    }
    this.pollFlashStart();
    this.pollTimers();
    this.pollInput();
    this.applyWrap();
    this.pollBorders();
    this.pollCollisions();
    this.pollBackground();
    this.runMainLoop(0);
  }

  // the non-triggered groups in order; a dialog opened by a triggered
  // group (poll phases) or a nested generated event suspends the loop at
  // the next group boundary instead
  runMainLoop(from) {
    const groups = this.alwaysGroups;
    this.inMainLoop = true;
    for (let i = from; i < groups.length; i++) {
      if (this.suspendRequested) {
        this.inMainLoop = false;
        this.suspendHere(() => this.runMainLoop(i));
        return;
      }
      this.runGroup(groups[i]);
      if (this.suspended) {
        this.inMainLoop = false;
        this.resumeStack.push(() => this.runMainLoop(i + 1));
        return;
      }
    }
    this.inMainLoop = false;
    if (this.suspendRequested) {
      this.suspendHere(() => this.snapshotBoxes());
      return;
    }
    this.snapshotBoxes();
  }

  // --- modal dialogs (kcpop): suspend / resume the running event loop ---
  requestSuspend() { this.suspendRequested = true; }

  suspendHere(continuation) {
    this.suspendRequested = false;
    this.suspended = true;
    this.resumeStack.push(continuation);
  }

  // runs the saved continuations innermost first; one that suspends again
  // keeps the outer ones queued behind its own
  resume() {
    if (!this.suspended) return;
    this.suspended = false;
    const conts = this.resumeStack;
    this.resumeStack = [];
    for (let k = 0; k < conts.length; k++) {
      try { conts[k](); } catch (err) { telemetry.error('resume', err); }
      if (this.suspended) {
        this.resumeStack.push(...conts.slice(k + 1));
        return;
      }
    }
  }

  runGroup(group) {
    this.groupDepth++;
    try {
      group.execute();
    } catch (err) {
      this.errorCount++;
      telemetry.error(`event group ${group.index + 1}`, err);
      const key = `group${group.index}:${err.message}`;
      if (!this.loggedErrors.has(key)) {
        this.loggedErrors.add(key);
        this.rt.log?.(t('rt.groupError', { n: group.index + 1, detail: err.message }));
      }
    } finally {
      this.groupDepth--;
    }
  }

  generateFor(cond, payload) {
    cond.state.payload = payload;
    this.runGroup(cond.group);
    cond.state.payload = undefined;
  }

  takePayload(e) {
    const p = e.state.payload;
    e.state.payload = undefined;
    return p;
  }

  // --- fast loops ---------------------------------------------------------
  // Names are compared without case. The loop keeps its last index after the
  // end; starting a running loop again (nested) replaces its counter. A
  // negative count runs until "stop loop".
  fastLoopKey(name) { return String(name ?? '').toLowerCase(); }

  fastLoop(name) { return this.fastLoops.get(this.fastLoopKey(name)); }

  startFastLoop(name, times) {
    const key = this.fastLoopKey(name);
    const count = Math.trunc(Number(times) || 0);
    if (!key || count === 0) return;
    if (this.fastLoopDepth >= 64) return; // a loop starting itself without end
    const loop = { index: 0, running: true };
    this.fastLoops.set(key, loop);
    const conds = (this.conditionsByName.get('OnLoop') || []).filter((e) => e.triggered);
    this.runRounds(loop, count, `"${key}"`, () => {
      for (const e of conds) {
        if (!loop.running) break;
        this.generateFor(e, key);
      }
    });
  }

  // The rounds of one loop ({ index, running }; count < 0: until stopped),
  // also for the loop extensions (ext-data.js). They are counted over all
  // nested loops: loops starting each other several times grow exponentially
  // with the depth.
  runRounds(loop, count, name, round) {
    if (this.fastLoopDepth >= 64) return;
    if (this.fastLoopDepth++ === 0) this.fastLoopRounds = 0;
    try {
      while (loop.running && (count < 0 || loop.index < count)) {
        if (++this.fastLoopRounds > 1000000) {
          telemetry.error('fast loop', new Error(`loop ${name} stopped after ${this.fastLoopRounds} rounds`));
          break;
        }
        round();
        loop.index++;
      }
    } finally {
      this.fastLoopDepth--;
      loop.running = false;
    }
  }

  // Fusion 2.5 "for each": one round per object, which is then the selection
  forEachObject(name, instances) {
    if (this.fastLoopDepth >= 64) return;
    const key = this.fastLoopKey(name);
    const loop = { index: 0, running: true };
    this.fastLoops.set(key, loop);
    if (this.fastLoopDepth++ === 0) this.fastLoopRounds = 0;
    try {
      for (const inst of instances) {
        if (!loop.running || ++this.fastLoopRounds > 1000000) break;
        for (const e of this.conditionsByName.get('OnEachObject') || []) {
          if (!loop.running || inst.destroying) break;
          if (e.triggered && this.resolveObjects(e.objectInfo).includes(inst.handle)) this.generateFor(e, { name: key, inst });
        }
        loop.index++;
      }
    } finally {
      this.fastLoopDepth--;
      loop.running = false;
    }
  }

  // "Set timer": conditions waiting for a time are armed again if it lies ahead
  setTimer(seconds) {
    this.rt.timeOffset += seconds - this.rt.time;
    this.rt.time = seconds;
    for (const e of this.timerConds) {
      if (e.name === 'TimerEquals') e.state.done = this.timeParam(e, 0) < seconds;
    }
  }

  // public: generate all conditions with the given resolved name
  generateEvent(name, objectInfo = null) {
    for (const e of this.conditionsByName.get(name) || []) {
      if (objectInfo !== null && e.objectInfo !== objectInfo) continue;
      this.generateFor(e, true);
    }
  }

  // Menüleiste: "Menü gewählt" für die id; true, wenn das Spiel die id mit
  // eigenen Ereignissen behandelt (dann kein Standardbefehl)
  menuSelected(id) {
    const list = (this.conditionsByName.get('MenuSelected') || []).filter((e) => menuParam(e) === id);
    for (const e of list) {
      if (e.triggered) this.generateFor(e, true);
      else e.state.fireTick = this.rt.tickCount;
    }
    return list.length > 0;
  }

  // called by the runtime right before the frame is left
  endOfFrame() {
    this.generateEvent('EndOfFrame');
  }

  // GROUPOINTER parameter -> Container (anaconda _GroupAction.created:
  // compiled games reference groups by their id). Global events come with
  // ids of their own, so an id can occur twice; the stored pointer is the
  // distance from the reference to the group: of several groups the nearest
  // one on that side is meant (The Modarchive Story II: "Menu" and "No
  // Clipping Device" are both 2)
  containerForPointer(e) {
    const value = e.params[0]?.value;
    const list = value ? this.containersById.get(value.id) : null;
    if (!list) return null;
    if (list.length === 1 || !value.pointer) return list.at(-1);
    const from = e.group?.index ?? 0;
    const side = Math.sign(value.pointer);
    const near = (c) => { const d = (c.index - from) * side; return d >= 0 ? d : 1e6 - d; };
    return list.reduce((a, b) => (near(b) < near(a) ? b : a));
  }

  // Question object answered (anaconda objects/question.py
  // on_mouse_release): "answered" with the 1-based answer number first,
  // then answer_true / answer_false.
  questionAnswered(inst, value, correct) {
    for (const e of this.conditionsByName.get('AnswerMatches') || []) {
      if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
      if (this.expr(e, 0) !== value) continue;
      this.generateFor(e, inst);
    }
    const name = correct ? 'AnswerTrue' : 'AnswerFalse';
    for (const e of this.conditionsByName.get(name) || []) {
      if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
      this.generateFor(e, inst);
    }
  }

  // headless/test helper: answer the open question (1-based)
  answerQuestion(value) { this.rt.answerQuestion?.(value - 1); }

  // ------------------------------------------------------- notify hooks

  // Called by movements during stepping and by the internal sweep.
  // Returns true when the event table has an OnCollision /
  // OnBackgroundCollision condition covering the pair, so the movement
  // knows the response is scripted and skips its default obstacle reaction.
  notifyCollision(a, b) {
    if (!a || !b || a === b) return false;
    // background object involved -> background collision
    if (b.objectType <= 1) return this.notifyBackgroundCollision(a);
    if (a.objectType <= 1) return this.notifyBackgroundCollision(b);
    const matched = this.collisionConds.some((e) => (
      (e.firstHandles.includes(a.handle) && e.secondHandles.includes(b.handle))
      || (e.firstHandles.includes(b.handle) && e.secondHandles.includes(a.handle))));
    const lo = pairLo(a, b); const hi = pairHi(a, b).id;
    const g = this.pollGen;
    const tc = lo._tc?.get(hi);
    if (lo._ov?.get(hi) === g || tc === g || tc === g + 1) return matched;
    const tcs = pairMap(lo, '_tc');
    if (tc === undefined && tcs.size >= 1024) prunePairs(tcs, g);
    tcs.set(hi, g + 1);
    this.fireCollision(a, b);
    return matched;
  }

  // instances the movement of `inst` must collision-test because an
  // OnCollision condition pairs them with it
  getCollisionInstances(inst) {
    if (!this.collisionConds.length) return null;
    // per handle, cached until the instance list changes (callers skip the
    // instance itself)
    const fs = this.rt.frameState;
    if (this.collisionInstancesVersion !== fs.version || this.collisionInstancesFs !== fs) {
      this.collisionInstancesVersion = fs.version;
      this.collisionInstancesFs = fs;
      this.collisionInstancesCache = new Map();
    }
    let out = this.collisionInstancesCache.get(inst.handle);
    if (out) return out;
    const seen = new Set();
    out = [];
    for (const e of this.collisionConds) {
      let otherHandles = null;
      if (e.firstHandles.includes(inst.handle)) otherHandles = e.secondHandles;
      else if (e.secondHandles.includes(inst.handle)) otherHandles = e.firstHandles;
      if (!otherHandles) continue;
      for (const h of otherHandles) {
        for (const other of fs.getInstances(h)) {
          if (!seen.has(other)) { seen.add(other); out.push(other); }
        }
      }
    }
    this.collisionInstancesCache.set(inst.handle, out);
    return out;
  }

  fireCollision(a, b) {
    for (const e of this.collisionConds) {
      if (!e.triggered) continue;
      if (e.firstHandles.includes(a.handle) && e.secondHandles.includes(b.handle)) {
        this.generateFor(e, { inst: a, other: b });
      } else if (e.firstHandles.includes(b.handle) && e.secondHandles.includes(a.handle)) {
        this.generateFor(e, { inst: b, other: a });
      }
    }
  }

  notifyBackgroundCollision(inst) {
    const matching = this.bgConds.filter(
      (e) => this.resolveObjects(e.objectInfo).includes(inst.handle));
    if (this.bgContacts.has(inst.id)) return matching.length > 0;
    this.bgContacts.add(inst.id);
    for (const e of matching) {
      if (e.triggered) this.generateFor(e, inst);
    }
    return matching.length > 0;
  }

  notifyAnimationFinished(inst, animIndex) {
    for (const e of this.animFinishedConds) {
      if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
      const wanted = e.params.length ? this.val(e, 0) : animIndex;
      if (wanted !== animIndex) continue;
      if (e.triggered) this.generateFor(e, inst);
      else (e.state.pending ??= []).push(inst);
    }
  }

  // called by FrameState.destroyInstance
  notifyDestroyed(inst) {
    for (const e of this.allDestroyedConds) {
      if (!e.triggered) continue;
      if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
      if (this.allOfHandle(e.objectInfo).length === 0) this.generateFor(e, true);
    }
  }

  notifyPathFinished(inst) { this.pushObjectEvent(this.pathConds, inst); }
  notifyNodeReached(inst) { this.pushObjectEvent(this.nodeConds, inst); }
  notifyNamedNodeReached(inst, name) {
    const wanted = String(name).toLowerCase();
    this.pushObjectEvent(this.namedNodeConds.filter(
      (e) => String(this.val(e, 0)).toLowerCase() === wanted), inst);
  }

  // anaconda frame.borderCollisionHandles: objects with leaving/entering
  // playfield conditions treat the frame border as an obstacle when the
  // ball movement computes its bounce direction
  hasBorderCollision(handle) { return this.borderHandles.has(handle); }
  keepsAwake(handle) { return this.awakeHandles.has(handle); }
  hasBackgroundCollision(handle) { return this.bgHandles.has(handle); }

  // does a collision with `other` stop `handle` (Stop/Bounce in the event)?
  isStopPair(handle, other) { return this.stopPairs.has(`${handle}:${other}`); }

  pushObjectEvent(conds, inst) {
    for (const e of conds) {
      if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
      (e.state.pending ??= []).push(inst);
      if (e.triggered) this.runGroup(e.group);
    }
  }

  // -------------------------------------------------------- poll phases

  // "Flash text" on a text that was not on screen (TGF/CnC, see actions.js
  // displayText): its first picture comes two intervals after the action
  pollFlashStart() {
    const list = this.flashWaiting;
    if (!list || !list.length) return;
    const tick = this.rt.tickCount || 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const inst = list[i];
      if (inst.destroying !== true && inst.flashing && inst.flashShowTick != null) {
        if (tick < inst.flashShowTick) continue;
        inst.visible = true;
        inst.flashStartTick = inst.flashShowTick;
        inst.flashShowTick = null;
      }
      list.splice(i, 1);
    }
  }

  pollTimers() {
    for (const e of this.timerConds) {
      if (!e.triggered) continue;
      const time = this.rt.time;
      if (e.name === 'TimerEquals') {
        if (!e.state.done && time >= this.timeParam(e, 0)) {
          e.state.done = true;
          this.generateFor(e, true);
        }
      } else if (e.name === 'TimerGreater') {
        if (time > this.timeParam(e, 0)) this.generateFor(e, true);
      } else if (e.name === 'TimerLess') {
        if (time < this.timeParam(e, 0)) this.generateFor(e, true);
      } else if (e.name === 'Every') {
        if (this.stepEvery(e)) this.generateFor(e, true);
      }
    }
  }

  stepEvery(e) {
    const seconds = this.timeParam(e, 0);
    const s = e.state;
    if (s.left === undefined) s.left = seconds;
    s.left -= 1 / (this.rt.frameRate || 50);
    if (s.left > 0) return false;
    s.left += seconds;
    return true;
  }

  pollInput() {
    const input = this.rt.input;
    for (const e of this.keyConds) {
      if (!e.triggered) continue;
      if (e.name === 'KeyPressed' ? input.wasPressed(this.val(e, 0)) : input.anyPressed) {
        this.generateFor(e, true);
      }
    }
    if (input.wheelUp) this.generateEvent('MouseWheelUp');
    if (input.wheelDown) this.generateEvent('MouseWheelDown');
    for (const e of this.mouseConds) {
      if (!e.triggered) continue;
      if (!this.clickedNow(e.params[0]?.value)) continue;
      if (e.name === 'MouseClickedInZone' && !this.mouseInZone(e.params[1]?.value)) continue;
      this.generateFor(e, true);
    }
    // Non-triggered click/key conditions (not first in their line) see the
    // input of this tick only: a click or key press that arrives while an
    // earlier condition of the line is false must not stay latched until
    // that condition becomes true (Kirby: the inhale press with Ctrl held
    // spat the swallowed enemy out as soon as "has enemy" turned true).
    for (const e of this.objectClickConds) {
      if (!e.triggered) e.state.pending = [];
      if (!this.clickedNow(e.params[0]?.value)) continue;
      const objectInfo = e.params[1]?.value?.objectInfo ?? e.objectInfo;
      const over = this.allOfHandle(objectInfo).filter((i) => this.mouseOver(i));
      if (!over.length) continue;
      (e.state.pending ??= []).push(...over);
      if (e.triggered) this.runGroup(e.group);
    }
    for (const e of this.extClickConds) if (!e.triggered) e.state.pending = [];
    if (this.extClickConds.length && input.mouseClicked?.[0]) {
      // extension buttons (KcButton): click on a visible, enabled instance
      for (const e of this.extClickConds) {
        const hit = this.allOfHandle(e.objectInfo).filter((i) => i.visible && this.mouseOver(i)
          && i.extDef?.click?.(i, input.mouseX, input.mouseY) !== false);
        if (!hit.length) continue;
        (e.state.pending ??= []).push(...hit);
        if (e.triggered) this.runGroup(e.group);
      }
    }
    for (const e of this.playerKeyConds) {
      const down = this.playerKeysDown(e.objectInfo, this.val(e, 0));
      const was = e.state.wasDown === true;
      e.state.wasDown = down;
      e.state.fire = down && !was;
      if (e.state.fire && e.triggered) this.generateFor(e, true);
    }
  }

  // anaconda Instance.update_playfield: instances whose Wrap action ran
  // reappear at the opposite side once completely outside
  applyWrap() {
    const fs = this.rt.frameState;
    for (const inst of fs.allActive()) {
      if (inst.wrap) wrapInstance(inst, fs.width, fs.height);
    }
  }

  pollBorders() {
    if (!this.borderHandles.size) return;
    const fs = this.rt.frameState;
    for (const handle of this.borderHandles) {
      for (const inst of fs.getInstances(handle)) {
        const prev = this.prevBoxes.get(inst.id);
        if (!prev) continue;
        const box = [inst.x1, inst.y1, inst.x2, inst.y2];
        // fresh: moving object not moved since it appeared. If it starts
        // across a border (partly inside) and its first move goes further
        // out there, that counts as leaving; otherwise e.g. a platform hero
        // placed across the bottom border never gets its "leaving -> Stop"
        // and falls forever (Megakid X, SP Games RPG, Kenny's Quest).
        // Anaconda zeroes the old box instead, which also fires for objects
        // starting outside the playfield (cut scenes in SP True Lies, Kenny
        // Raiders, SPF2 would jump frames at once), so those are left out.
        if (prev.fresh && sameBox(prev, box)) continue;
        // Klik & Play / TGF: an object that an action put completely outside
        // the playfield (parking) has not "left" it - the old runtimes test
        // the border in the movement. Faces moves the dropped piece to
        // (-72,223) onto an off-screen marker (colour swap) while "leaving
        // -> destroy" exists; Kirby parks its second form below the frame
        // ("leaving -> stop" would pull it back in).
        if (this.rt.game?.isOld && inst.placedSerial === this.boxSerial
          && (box[2] <= 0 || box[0] >= fs.width || box[3] <= 0 || box[1] >= fs.height)) continue;
        let prevCorners = leavingCorners(prev, fs.width, fs.height);
        if (prev.fresh && prev[0] < fs.width && prev[2] > 0
            && prev[1] < fs.height && prev[3] > 0) {
          if (box[1] < prev[1]) prevCorners &= ~1;
          if (box[3] > prev[3]) prevCorners &= ~2;
          if (box[0] < prev[0]) prevCorners &= ~4;
          if (box[2] > prev[2]) prevCorners &= ~8;
        }
        const leaving = ~prevCorners & leavingCorners(box, fs.width, fs.height) & 15;
        if (leaving) {
          for (const e of this.leavingConds) {
            if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
            if (e.wrap) inst.wrapDirs = (inst.wrapDirs ?? 0) | this.val(e, 0);
            if (!cornersMatch(this.val(e, 0), leaving)) continue;
            (e.state.pending ??= []).push(inst);
            if (e.triggered) this.runGroup(e.group);
          }
        }
        if (this.enteringConds.length) {
          const prevEnter = enteringCorners(prev, fs.width, fs.height);
          if (prevEnter !== 0
            && enteringCorners(box, fs.width, fs.height) === 0) {
            for (const e of this.enteringConds) {
              if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
              if (!cornersMatch(this.val(e, 0), prevEnter)) continue;
              (e.state.pending ??= []).push(inst);
              if (e.triggered) this.runGroup(e.group);
            }
          }
        }
      }
    }
  }

  pollCollisions() {
    if (!this.collisionConds.length) {
      this.pollGen++;
      return;
    }
    const fs = this.rt.frameState;
    const seenPairs = new Set();
    const gen = this.pollGen + 1;
    const fireA = [];              // new contacts in discovery order
    const fireB = [];
    const lists = new Map();
    const listOf = (h) => {
      let l = lists.get(h);
      if (!l) { l = fs.getInstances(h); lists.set(h, l); }
      return l;
    };
    for (const e of this.collisionConds) {
      for (const h1 of e.firstHandles) {
        for (const h2 of e.secondHandles) {
          const hKey = h1 < h2 ? `${h1}:${h2}` : `${h2}:${h1}`;
          if (seenPairs.has(hKey)) continue;
          seenPairs.add(hKey);
          const list1 = listOf(h1);
          const list2 = h1 === h2 ? list1 : listOf(h2);
          if (!list1.length || !list2.length) continue;
          // broadphase: list2 indices sorted by left edge; only boxes that
          // can reach a's horizontal range are tested and hits are handled
          // in list order (same pairs and insertion order as the plain
          // n x m loop; within one list a pair is first met as (earlier,
          // later), so later-only is enough there)
          const self = list1 === list2;
          const n2 = list2.length;
          const order = list2.map((_, i) => i).sort((p, q) => list2[p].x1 - list2[q].x1);
          let maxW = 0;
          for (const b of list2) maxW = Math.max(maxW, b.x2 - b.x1);
          const mark = new Int32Array(n2);
          let stamp = 0;
          for (let ai = 0; ai < list1.length; ai++) {
            const a = list1[ai];
            if (a.destroying) continue;
            const from = a.x1 - maxW - 1; // b.x2 + 1 > a.x1 needs b.x1 > from
            let lo = 0; let hi = n2;
            while (lo < hi) { const m = (lo + hi) >> 1; if (list2[order[m]].x1 <= from) lo = m + 1; else hi = m; }
            stamp++;
            let minI = n2; let maxI = -1;
            const ax2 = a.x2 + 1;
            for (let j = lo; j < n2; j++) {
              const i = order[j];
              const b = list2[i];
              if (b.x1 >= ax2) break;
              if (self && i <= ai) continue;
              if (a.y1 < b.y2 + 1 && a.y2 + 1 > b.y1 && a.x1 < b.x2 + 1) {
                mark[i] = stamp;
                if (i < minI) minI = i;
                if (i > maxI) maxI = i;
              }
            }
            for (let i = minI; i <= maxI; i++) {
              if (mark[i] !== stamp) continue;
              const b = list2[i];
              if (a === b || b.destroying) continue;
              if (!this.overlap(a, b)) continue;
              const lo = pairLo(a, b); const hi = pairHi(a, b).id;
              const ov = pairMap(lo, '_ov');
              const prev = ov.get(hi);
              if (prev === gen) continue; // already met via another handle pair
              if (prev === undefined && ov.size >= 1024) prunePairs(ov, gen - 1);
              ov.set(hi, gen);
              const tc = lo._tc?.get(hi);
              if (prev !== gen - 1 && tc !== gen - 1 && tc !== gen) { fireA.push(a); fireB.push(b); }
            }
          }
        }
      }
    }
    this.pollGen = gen;
    for (let i = 0; i < fireA.length; i++) this.fireCollision(fireA[i], fireB[i]);
  }

  pollBackground() {
    if (!this.bgHandles.size) return;
    const fs = this.rt.frameState;
    const current = new Set();
    for (const handle of this.bgHandles) {
      for (const inst of fs.getInstances(handle)) {
        if (inst.destroying) continue;
        if (!this.bgOverlap(inst, false)) continue;
        current.add(inst.id);
        if (this.bgContacts.has(inst.id)) continue;
        for (const e of this.bgConds) {
          if (!e.triggered) continue;
          if (!this.resolveObjects(e.objectInfo).includes(inst.handle)) continue;
          this.generateFor(e, inst);
        }
      }
    }
    this.bgContacts = current;
  }

  snapshotBoxes() {
    // serial of the snapshot period (actions stamp inst.placedSerial)
    this.boxSerial = (this.boxSerial ?? 0) + 1;
    if (!this.borderHandles.size) return;
    const fs = this.rt.frameState;
    const old = this.prevBoxes;
    this.prevBoxes = new Map();
    for (const handle of this.borderHandles) {
      for (const inst of fs.getInstances(handle)) {
        const box = [inst.x1, inst.y1, inst.x2, inst.y2];
        // first sight of a moving object (frame start or created): keep it
        // "fresh" until it moves, see pollBorders
        const p = old?.get(inst.id);
        if (p ? p.fresh && sameBox(p, box)
          : inst.movement && !inst.movement.isStatic) box.fresh = true;
        this.prevBoxes.set(inst.id, box);
      }
    }
  }

  // -------------------------------------------- condition/action driving

  checkCondition(e) {
    if (!e.iterate) {
      const r = !!e.def.check(this, e);
      // conditions in SELF_NEGATING apply the "Not" flag themselves (they
      // must select instances differently when negated); triggered ones
      // cannot meaningfully be negated
      if (!e.negated || e.triggered || SELF_NEGATING.has(e.name)) return r;
      return !r;
    }
    const instances = this.getInstances(e);
    const selected = [];
    for (const inst of instances) {
      this.selectFor(e, [inst]);
      const r = !!e.def.checkInstance(this, e, inst);
      if (r !== e.negated) selected.push(inst);
    }
    this.selectFor(e, selected);
    return selected.length > 0;
  }

  executeAction(e) {
    if (!e.iterate) {
      e.def.execute(this, e);
      return;
    }
    const oldIndex = this.objectIndex;
    const all = this.getInstances(e);
    for (let i = 0; i < all.length; i++) {
      this.objectIndex = i;
      this.selectFor(e, [all[i]]);
      e.def.executeInstance(this, e, all[i]);
    }
    this.selectFor(e, all);
    this.objectIndex = oldIndex;
  }

  // ----------------------------------------------------------- instances

  resolveObjects(objectInfo) {
    if (isQualifier(objectInfo)) {
      return this.rt.qualifiers?.get(objectInfo & 2047) || [];
    }
    return [objectInfo];
  }

  // selection-aware instance lookup. As in anaconda (EventPlayer
  // selectedInstances) a destroyed instance leaves the frame at once but
  // stays in the current event's selection: actions after Destroy (e.g.
  // CreateObject at its position, X("obj")) still see it.
  getInstances(e, objectInfo = e.objectInfo) {
    const out = [];
    for (const handle of this.resolveObjects(objectInfo)) {
      if (this.selected.has(handle)) out.push(...this.selected.get(handle));
      else out.push(...this.rt.frameState.getInstances(handle));
    }
    return out;
  }

  // frame-level (ignores selection)
  allOf(e, objectInfo = e.objectInfo) {
    return this.allOfHandle(objectInfo);
  }

  allOfHandle(objectInfo) {
    const out = [];
    for (const handle of this.resolveObjects(objectInfo)) {
      out.push(...this.rt.frameState.getInstances(handle));
    }
    return out;
  }

  selectFor(e, instances, objectInfo = e.objectInfo) {
    for (const handle of this.resolveObjects(objectInfo)) {
      this.selected.set(handle, instances.filter((i) => i.handle === handle));
    }
  }

  // all non-backdrop instances on the frame
  frameObjects() {
    return this.rt.frameState.allActive();
  }

  // system "pick" conditions: the picked instances become the selection of
  // their object types; other types stay untouched (Clickteam runtime
  // evt_AddCurrentObject - anaconda empties every other type, which breaks
  // Space Mouse: "pick one in zone" + "set position relative to Mouse")
  selectFrameInstances(e, instances) {
    const byHandle = new Map();
    for (const inst of instances) {
      if (!byHandle.has(inst.handle)) byHandle.set(inst.handle, []);
      byHandle.get(inst.handle).push(inst);
    }
    for (const [handle, list] of byHandle) this.selected.set(handle, list);
  }

  // instance an object expression token resolves to (anaconda get_instance)
  exprInstance(objectInfo) {
    const list = this.getInstances({ objectInfo });
    if (!list.length) return null;
    if (this.objectIndex === -1) return list[list.length - 1];
    return list[this.objectIndex % list.length];
  }

  // ----------------------------------------------------------- parameters

  // parameter value; expression parameters are evaluated
  val(e, i) {
    const param = e.params[i];
    if (!param) return 0;
    if (param.value && Array.isArray(param.value.items)) {
      return this.evaluator.evaluate(param.value);
    }
    return param.value ?? 0;
  }

  // force expression evaluation of parameter i
  expr(e, i) {
    const param = e.params[i];
    if (!param) return 0;
    if (param.value && Array.isArray(param.value.items)) {
      return this.evaluator.evaluate(param.value);
    }
    if (typeof param.value === 'string') return param.value; // fast loop names
    return typeof param.value === 'number' ? param.value : 0;
  }

  cmp(e, a, b) {
    return compareValues(e.comparison ?? 0, a, b);
  }

  // TIME/EVERY parameters in seconds
  timeParam(e, i) {
    const param = e.params[i];
    if (!param) return 0;
    const v = param.value;
    if (v && Array.isArray(v.items)) return this.evaluator.evaluate(v) / 1000;
    if (v && typeof v === 'object') return (v.timer ?? v.delay ?? 0) / 1000;
    return (v ?? 0) / 1000;
  }

  // global value/string index: expressions are 1-based
  globalIndex(e, i) {
    const param = e.params[i];
    if (!param) return 0;
    if (param.value && Array.isArray(param.value.items)) {
      return this.evaluator.evaluate(param.value) - 1;
    }
    return param.value ?? 0;
  }

  // direction parameter: expression -> value, otherwise a 32-bit mask
  direction(e, i) {
    const param = e.params[i];
    if (!param) return 0;
    if (param.value && Array.isArray(param.value.items)) {
      return this.evaluator.evaluate(param.value);
    }
    return this.makeDirection(param.value ?? 0);
  }

  makeDirection(mask) {
    if (mask === 0 || mask === -1) return Math.floor(this.random() * 32);
    const directions = [];
    for (let i = 0; i < 32; i++) if (mask & (1 << i)) directions.push(i);
    if (!directions.length) return 0;
    return directions[Math.floor(this.random() * directions.length)];
  }

  directionsOf(e, i) {
    const param = e.params[i];
    if (!param) return [];
    if (param.value && Array.isArray(param.value.items)) {
      return [this.evaluator.evaluate(param.value)];
    }
    const mask = param.value ?? 0;
    const directions = [];
    for (let d = 0; d < 32; d++) if (mask & (1 << d)) directions.push(d);
    return directions;
  }

  // POSITION parameter -> [{x, y, parent}] (anaconda get_positions)
  positions(e, position) {
    if (!position) return [];
    const out = [];
    const useAction = (position.flags & 2) !== 0; // 'Action' flag
    if (position.objectInfoParent !== 0xffff) {
      for (const parent of this.getInstances(e, position.objectInfoParent)) {
        const [px, py] = useAction ? parent.actionPoint() : [parent.x, parent.y];
        out.push({ x: position.x + px, y: position.y + py, parent });
      }
    } else {
      out.push({ x: position.x, y: position.y, parent: null });
    }
    return out;
  }

  directionFrom(x1, y1, x2, y2) {
    const value = Math.trunc((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI / -11.25);
    return ((value % 32) + 32) % 32;
  }

  // ------------------------------------------------------------- helpers

  getGlobalValue(index) {
    const v = this.rt.globalValues[index];
    if (v && typeof v === 'object') return v.value ?? 0;
    return v ?? 0;
  }

  setGlobalValue(index, value) {
    if (index < 0) return;
    this.rt.globalValues[index] = value;
  }

  getGlobalString(index) {
    const v = this.rt.globalStrings[index];
    if (v && typeof v === 'object') return v.value ?? '';
    return v ?? '';
  }

  setGlobalString(index, value) {
    if (index < 0) return;
    this.rt.globalStrings[index] = value;
  }

  setScore(playerIndex, value) {
    const p = this.rt.players[playerIndex];
    if (p) p.score = value;
  }

  setLives(playerIndex, value) {
    const p = this.rt.players[playerIndex];
    if (!p) return;
    p.lives = Math.max(0, value);
    if (p.lives === 0) {
      for (const e of this.playerDiedConds) {
        if (e.triggered && e.objectInfo === playerIndex) this.generateFor(e, true);
      }
    }
  }

  playerKeysDown(playerIndex, mask) {
    const p = this.rt.players[playerIndex];
    // anaconda Player.is_down: ignored controls read as "not pressed"
    if (!p || !p.keys || p.controlsIgnored) return false;
    const names = ['up', 'down', 'left', 'right', 'button1', 'button2', 'button3', 'button4'];
    for (let bit = 0; bit < 8; bit++) {
      if (!(mask & (1 << bit))) continue;
      if (!this.rt.input.isDown(p.keys[names[bit]])) return false;
    }
    return true;
  }

  clickedNow(clickValue) {
    if (!clickValue) return false;
    const input = this.rt.input;
    const list = clickValue.double ? input.mouseDblClicked : input.mouseClicked;
    return list?.[clickValue.button ?? 0] === true;
  }

  mouseInZone(zone) {
    if (!zone) return false;
    const { mouseX: x, mouseY: y } = this.rt.input;
    return x >= zone.x1 && x <= zone.x2 && y >= zone.y1 && y <= zone.y2;
  }

  // Mouse on an object ("user clicks on object", "mouse pointer is over
  // object"): pixel exact like the original - the point must lie on an
  // opaque pixel of the object's current image (the same fine mask its
  // collisions use), not just inside the box. Measured on Cartman Goes
  // Hunting frame 1: a click on a transparent spot inside the box of the
  // start button does nothing. Objects with box collisions (flag
  // "CollisionBox", old formats without fine masks) and objects without an
  // image (texts, counters, controls) keep the box. A hidden object is hit
  // like a visible one: Mini-View (tgf/miniview) shows its menu icons with
  // "mouse pointer is over object" and hides them with the negation, which
  // only works if the hidden icon still notices the pointer.
  mouseOver(inst) {
    const { mouseX: x, mouseY: y } = this.rt.input;
    if (!(x >= inst.x1 && x < inst.x2 && y >= inst.y1 && y < inst.y2)) return false;
    const mask = this.collision?.instanceMask?.(inst);
    if (!mask) return true;
    const x1 = Math.floor(inst.x1), y1 = Math.floor(inst.y1);
    // (a scaled or rotated image no longer matches its mask: box)
    if (mask.width !== Math.floor(inst.x2) - x1 || mask.height !== Math.floor(inst.y2) - y1) return true;
    const px = Math.floor(x) - x1, py = Math.floor(y) - y1;
    if (px < 0 || py < 0 || px >= mask.width || py >= mask.height) return false;
    return mask.data[py * mask.width + px] === 1;
  }

  // A point of the instance a click will hit (tests, auto drivers): the
  // box centre, or with a fine mask the opaque pixel nearest to it.
  clickPoint(inst) {
    const cx = (inst.x1 + inst.x2) / 2, cy = (inst.y1 + inst.y2) / 2;
    const mask = this.collision?.instanceMask?.(inst);
    const x1 = Math.floor(inst.x1), y1 = Math.floor(inst.y1);
    if (!mask || mask.width !== Math.floor(inst.x2) - x1 || mask.height !== Math.floor(inst.y2) - y1) return [cx, cy];
    const mx = Math.floor(cx) - x1, my = Math.floor(cy) - y1;
    if (mask.data[my * mask.width + mx] === 1) return [cx, cy];
    let best = null, bd = Infinity;
    for (let y = 0; y < mask.height; y++) {
      for (let x = 0; x < mask.width; x++) {
        if (!mask.data[y * mask.width + x]) continue;
        const d = (x - mx) * (x - mx) + (y - my) * (y - my);
        if (d < bd) { bd = d; best = [x1 + x + 0.5, y1 + y + 0.5]; }
      }
    }
    return best || [cx, cy];
  }

  inZone(inst, zone) {
    if (!zone) return false;
    return inst.x >= zone.x1 && inst.x <= zone.x2
      && inst.y >= zone.y1 && inst.y <= zone.y2;
  }

  outsidePlayfield(inst) {
    const fs = this.rt.frameState;
    return inst.x1 > fs.width || inst.x2 < 0 || inst.y1 > fs.height || inst.y2 < 0;
  }

  overlap(a, b) {
    if (this.collision?.collidesInstances) {
      try {
        return this.collision.collidesInstances(a, b);
      } catch {
        // fall through to bbox
      }
    }
    return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
  }

  // overlap with obstacle backdrops/quickbackdrops (obstacleType solid or
  // platform; ladders included only when the caller asks for them)
  obstacleAt(x, y) {
    for (const b of this.rt.frameState.obstaclesNear(x, y, x, y)) {
      if (b.item.properties?.obstacleType === 3 /* LADDER */) continue;
      const [x1, y1, x2, y2] = collisionModule.collisionRect(b);
      if (x < x1 || y < y1 || x >= x2 || y >= y2) continue;
      const m = collisionModule.instanceMask(b);
      if (!m || m.data[(y - b.y1) * m.width + (x - b.x1)]) return true;
    }
    return false;
  }

  bgOverlap(inst, includeLadders) {
    if (inst.destroying) return false;
    for (const backdrop of this.rt.frameState.obstaclesNear(inst.x1, inst.y1, inst.x2, inst.y2)) {
      if (backdrop.x1 >= inst.x2 + 1 || backdrop.x2 <= inst.x1 - 1 || backdrop.y1 >= inst.y2 + 1 || backdrop.y2 <= inst.y1 - 1) continue;
      const type = backdrop.item.properties?.obstacleType;
      if (!includeLadders && type === 3 /* LADDER */) continue;
      if (this.overlap(inst, backdrop)) return true;
    }
    return false;
  }

  musicPlaying() {
    const audio = this.rt.audio;
    if (typeof audio.musicPlaying === 'function') return audio.musicPlaying();
    return !!audio.midi;
  }
}
