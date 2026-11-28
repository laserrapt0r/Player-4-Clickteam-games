// Path movement. Port of anaconda's movements/path.py.
// Steps come from the loader (objects.js readPathMovement): speed,
// direction, destinationX/Y, cosinus/sinus (1/16384 units, already
// divided), length, pause, name.

import { MovementPlayer } from './common.js';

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
    this._pausePending = null;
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
    if (this.speed === 0) return;
    let move = this.getMove();
    this.distanceLeft -= move;
    if (this.distanceLeft <= 0) move += this.distanceLeft;

    const ySpeed = this.sinus * move;
    const xSpeed = this.cosinus * move;
    const parent = this.instance;
    parent.setPosition(parent.x + xSpeed, parent.y + ySpeed);
    this.handleCollisions();

    if (this.distanceLeft <= 0) {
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
          this.reversed = true;
          this.setStep(this.stepIndex);
        } else if (this.loop) {
          this.setStep(0);
        } else {
          this.rt.events?.notifyPathFinished?.(this.instance);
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
    let sinus = step.sinus;
    let cosinus = step.cosinus;
    if (this.reversed) {
      sinus = -sinus;
      cosinus = -cosinus;
    }
    this.sinus = sinus;
    this.cosinus = cosinus;
    if (step.pause && !this.paused) {
      this.paused = true;
      this.stop();
      // pause is stored in 1/50s units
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
