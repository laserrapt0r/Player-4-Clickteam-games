// Path movement. Port of anaconda's movements/path.py; node handling as in
// the Clickteam runtime (CMovePath.move/mtMove).
// Steps come from the loaders (objects.js readPathMovement, tgf.js
// readOldMovement): speed, direction, destinationX/Y, cosinus/sinus
// (1/16384 units, already divided), length, pause (1/50 s; the readers of
// the older formats convert their 1/10 s), name.
//
// A tick is a time budget: when a node is reached inside the tick, the
// unused part of the tick moves the object along the next step at that
// step's speed (rhMT_VBLCount in the runtime). Recorded ("taped") paths
// consist of many 1-3 px steps; stopping at every node made them up to
// 40 % slower than the original (Kenny's Quest frame 2). At a node the
// object sits exactly on the step's destination (dx/dy), between nodes at
// start + cos/sin * distance.
// The runtimes before Fusion 2 also carry the rest of the tick over a node,
// but convert it with a rule of their own: see moveOld.

import { MovementPlayer } from './common.js';

const CARRY_OLD = new Set(['knp', 'tgf', 'cnc', 'mmf1']); // see moveOld

export class Path extends MovementPlayer {
  created() {
    const d = this.def?.data || {};
    this.maxSpeed = d.maximumSpeed ?? 100;
    this.minSpeed = d.minimumSpeed ?? 0;
    this.reverseAtEnd = !!d.reverseAtEnd;
    this.loop = !!d.loop;
    this.repositionAtEnd = !!d.repositionAtEnd;
    this.steps = d.steps || [];
    this.step = null;
    this.stepIndex = null;
    this.sinus = 0;
    this.cosinus = 0;
    this.distanceLeft = 0;
    this.reversed = false;
    this.paused = false;
    this.goToIndex = null;
    this.turning = false;
    this._pausePending = null;
    this.doneX = 0;
    this.doneY = 0;
    if (this.steps.length) this.setStep(0);
    else this.stop();
    this.endX = 0;
    this.endY = 0;
    for (const step of this.steps) {
      this.endX += step.destinationX;
      this.endY += step.destinationY;
    }
  }

  speedChanged() {
    this.pixelPerMove = this.getPixels(this.speed);
  }

  getMove() { return this.pixelPerMove * this.multiplier; }

  move() {
    // pending pause (anaconda schedules depause on the clock)
    if (this._pausePending) {
      if (--this._pausePending.ticksLeft <= 0) {
        const index = this._pausePending.index;
        this._pausePending = null;
        this.setStep(index);
      }
      return;
    }
    if (CARRY_OLD.has(this.rt.game?.isOld)) { this.moveOld(); return; }
    const parent = this.instance;
    let budget = 1; // part of this tick still to be moved
    for (let guard = 0; guard < 512 && budget > 1e-9; guard++) {
      if (this.speed === 0 || this._pausePending || !this.step || parent.destroying) break;
      const perTick = this.getMove();
      if (!(perTick > 0)) break;
      const want = perTick * budget;
      const reached = want >= this.distanceLeft - 1e-9;
      const move = reached ? Math.max(0, this.distanceLeft) : want;
      budget = reached ? budget - move / perTick : 0;
      this.distanceLeft -= move;

      // position inside the step: exact destination at the node
      const step = this.step;
      const sign = this.reversed ? -1 : 1;
      const done = step.length - this.distanceLeft;
      const tx = reached ? sign * step.destinationX : this.cosinus * done;
      const ty = reached ? sign * step.destinationY : this.sinus * done;
      this.placeInStep(tx, ty);
      this.handleCollisions();
      if (!reached) break;
      this.nodeReached();
    }
  }

  // The runtimes before Fusion 2: one tick. Between nodes the object keeps
  // the step's speed; at a node the original turns the pixels beyond it into
  // time at a fixed 4 px per tick instead of the real speed, so they come out
  // multiplied by speed / 32. Measured under Wine with paths replaced by steps
  // of known length and speed, position per tick from the redraw bounds:
  //  - Klik & Play (The Jedi's Confrontation frame 6): 774 of 816 ticks in 19
  //    series exact, nearly all others 1 px off;
  //  - Click & Create (Mr Hankey Saves Christmas frame 1): 11 of 16 series up
  //    to speed 64 and all 6 straight ones above exact in every tick, the
  //    others a few px off after some nodes;
  //  - MMF 1.x (Mini Man frame 1): 2 of 4 series exact, 1 within 1 px.
  // The Games Factory was not available as a runtime; it sits between the
  // first two. Fusion 2.5 carries time-exactly (three intros within 2 px).
  // With v = speed / 8 px per tick and e = pixels beyond the node:
  //  - e = 0: the object rests on the node, the next tick starts there;
  //  - e >= 1: the rest is floor(floor(e) * v / 4) px at the next step's v;
  //  - 0 < e < 1: a whole extra tick is moved;
  //  - the fraction of the new position is the negative of the old one;
  //  - a second node reached with that rest ends the tick on that node.
  // Above speed 64 (8 px) a tick is split into parts of at most 8 px, their
  // time counted in whole 1/256 ticks, and covers about 16.5 px whatever the
  // speed: two such parts and one of 1 - frac(v).
  moveOld() {
    const parent = this.instance;
    const frac = (n) => n - Math.floor(n);
    const parts = (v) => {
      if (v <= 8) return [v];
      const part = (Math.floor(2048 / v) * v) / 256;
      return [part, part, 1 - frac(v)];
    };
    let todo = parts(this.getMove());
    let resting = false; // moving the rest of a tick beyond a node
    while (todo.length) {
      if (this.speed === 0 || this._pausePending || !this.step || parent.destroying) return;
      const px = todo.shift();
      const step = this.step;
      const from = step.length - this.distanceLeft;
      const to = from + px;
      const beyond = to - step.length;
      const reached = beyond >= 0;
      this.distanceLeft = reached ? 0 : -beyond;
      const sign = this.reversed ? -1 : 1;
      const done = Math.floor(to);
      this.placeInStep(reached ? sign * step.destinationX : Math.trunc(this.cosinus * done),
        reached ? sign * step.destinationY : Math.trunc(this.sinus * done));
      this.handleCollisions();
      if (!reached) continue;
      this.nodeReached();
      if (resting || beyond === 0 || !this.step || this.speed === 0 || this._pausePending) return;
      resting = true;
      const v = this.getMove();
      const whole = Math.floor(beyond);
      this.distanceLeft = Math.max(0, this.step.length - frac(whole ? -beyond : -from));
      const rest = whole ? Math.floor((whole * v) / 4) : v;
      if (rest <= 0) return;
      todo = [rest];
    }
  }

  // put the object at the offset (tx, ty) from the start of the step
  placeInStep(tx, ty) {
    const parent = this.instance;
    parent.setPosition(parent.x + tx - this.doneX, parent.y + ty - this.doneY);
    this.doneX = tx;
    this.doneY = ty;
  }

  // the object sits on the end of its step: go on to the next one
  nodeReached() {
    const parent = this.instance;
    let stepIndex;
    let realIndex;
    if (this.reversed) {
      stepIndex = this.stepIndex - 1;
      realIndex = this.stepIndex;
    } else {
      stepIndex = realIndex = this.stepIndex + 1;
    }
    if (realIndex !== this.goToIndex) {
      this.setStep(stepIndex);
    } else {
      this.goToIndex = true;
      this.stop();
    }
    if (stepIndex <= this.steps.length - 1) {
      this.rt.events?.notifyNodeReached?.(parent);
      if (this.step?.name) {
        this.rt.events?.notifyNamedNodeReached?.(parent, this.step.name);
      }
    }
  }

  onStart() {
    // MMF2 behaviour -- we can't go anywhere now!
    if (this.goToIndex === true) return;
    this.setSpeed(this.step?.speed ?? 0);
    this.setWalk();
  }

  onStop() {
    this.unschedule();
    this.setSpeed(0);
    this.setWalk();
  }

  reverse() {
    this.reversed = !this.reversed;
    this.cosinus *= -1;
    this.sinus *= -1;
    this.distanceLeft = (this.step?.length ?? 0) - this.distanceLeft;
    // the step now starts at its former destination
    if (this.step) {
      const sign = this.reversed ? 1 : -1; // direction before the reversal
      this.doneX -= sign * this.step.destinationX;
      this.doneY -= sign * this.step.destinationY;
    }
  }

  unschedule() { this._pausePending = null; }

  setStep(index) {
    if (this.goToIndex == null) {
      if (index > this.steps.length - 1) {
        if (this.repositionAtEnd && !this.reverseAtEnd) {
          const parent = this.instance;
          parent.setPosition(parent.x - this.endX, parent.y - this.endY);
        }
        if (!this.reversed && this.reverseAtEnd) {
          // Turning round at the end of the path (measured from the blits
          // of the original under Wine, Kenny Kong Racing frame 1, four
          // one-step paths with pause 10-40, "reverse" + "loop"): "path
          // finished" fires here too (its Hide keeps the object hidden on
          // the way back), and the object turns without waiting - a pause
          // belongs to the node its step starts from, so a round trip
          // holds it once (at the start), not twice.
          this.rt.events?.notifyPathFinished?.(this.instance);
          this.reversed = true;
          this.turning = true;
          this.setStep(this.stepIndex);
          this.turning = false;
        } else if (this.loop) {
          this.setStep(0);
        } else {
          this.rt.events?.notifyPathFinished?.(this.instance);
          // Klik & Play runs the actions of a "path finished" line twice in
          // the tick the path ends. Measured on the original (16-bit
          // runtime under Wine) with the line's sound action replaced by
          // "subtract n lives" and another line turned into "no more lives
          // -> next frame / end": with 3 lives, 2 end the game in the same
          // tick as 3 do, 1 never does (prowler frame 1, The Jedi's
          // Confrontation frame 6, Delmore's Vacation frame 3 - there the
          // line destroys the object first); the same action in a "start
          // of frame" line counts once. Not measured: paths that turn
          // round or loop, and the later runtimes.
          if (this.rt.game?.isOld === 'knp') this.rt.events?.notifyPathFinished?.(this.instance);
          this.stop();
        }
        return;
      }
      if (index < 0) {
        this.reversed = false;
        this.setStep(0);
        if (!this.loop) this.stop();
        return;
      }
    }

    this.stepIndex = index;
    const step = this.step = this.steps[index];
    this.distanceLeft = step.length;
    this.doneX = 0; // offset from the step's start already applied
    this.doneY = 0;
    let sinus = step.sinus;
    let cosinus = step.cosinus;
    if (this.reversed) {
      sinus = -sinus;
      cosinus = -cosinus;
    }
    this.sinus = sinus;
    this.cosinus = cosinus;
    if (step.pause && !this.paused && !this.turning) {
      this.paused = true;
      this.stop();
      // pause in 1/50 s (the runtime counts pause * 20 ms)
      this._pausePending = {
        ticksLeft: Math.max(1, Math.round((step.pause / 50) * (this.rt.frameRate || 50))),
        index,
      };
      return;
    }
    this.paused = false;
    this.start();
    this.setDirection(step.direction);
    this.setSpeed(step.speed);
  }

  branchNode(name) {
    const index = this.findNodeIndex(name);
    if (index === null) return;
    this.goToIndex = null;
    this.setStep(this.reversed ? index - 1 : index);
  }

  gotoNode(name) {
    const index = this.findNodeIndex(name);
    if (index === null) return;
    this.unschedule();
    if (this.stepIndex >= index && !this.reversed) this.reverse();
    this.goToIndex = index;
  }

  findNodeIndex(name) {
    name = String(name).toLowerCase();
    for (let i = 0; i < this.steps.length; i++) {
      const step = this.steps[i];
      if (step.name != null && step.name.toLowerCase() === name) return i;
    }
    return null;
  }
}
