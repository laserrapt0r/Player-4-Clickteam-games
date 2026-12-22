// Ball (bouncing) movement. Port of anaconda's movements/ball.py.

import { MovementPlayer } from './common.js';
import { collidesInstances, getBorders } from '../collision.js';
import { ANIM } from '../instance.js';

// REBOND_LIST[rebond * 32 + direction]: rebond bit 0x01 = up-left corner
// free, 0x02 = up-right, 0x04 = down-right, 0x08 = down-left blocked probes.
const REBOND_LIST = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
  21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 30, 31, 0, 1, 4, 3, 2, 1, 0, 31,
  30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 24, 25, 26, 27, 27, 28, 28, 28,
  28, 29, 29, 24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 16, 17, 18,
  19, 19, 20, 20, 20, 20, 21, 21, 22, 23, 24, 25, 28, 27, 26, 25, 0, 31, 30,
  29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17, 16, 20, 21, 22, 22, 23,
  24, 24, 24, 24, 25, 26, 27, 28, 29, 30, 8, 7, 6, 5, 4, 8, 9, 10, 11, 11, 12,
  12, 12, 12, 13, 13, 14, 15, 16, 17, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11,
  10, 9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 16, 15, 14, 13, 12, 11, 10,
  9, 8, 12, 13, 14, 15, 15, 16, 16, 16, 16, 17, 17, 18, 19, 20, 21, 24, 23,
  22, 21, 20, 19, 18, 17, 16, 17, 18, 19, 20, 21, 22, 23, 24, 23, 22, 21, 20,
  19, 18, 17, 16, 17, 18, 19, 20, 21, 22, 23, 24, 23, 22, 21, 20, 19, 18, 17,
  3, 3, 4, 4, 4, 4, 5, 5, 6, 7, 8, 9, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
  0, 31, 30, 29, 28, 0, 1, 2, 0, 0, 1, 1, 2, 3, 4, 5, 8, 7, 6, 5, 4, 3, 2, 1,
  0, 31, 30, 29, 28, 27, 26, 25, 24, 28, 29, 30, 31, 31, 0, 0, 0, 1, 2, 3, 4,
  5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
  25, 26, 27, 28, 29, 30, 31, 0, 31, 30, 29, 28, 27, 26, 25, 24, 25, 26, 27,
  28, 29, 30, 31, 0, 31, 30, 29, 28, 27, 25, 25, 24, 25, 26, 27, 28, 29, 30,
  31, 0, 4, 5, 6, 7, 7, 8, 8, 8, 8, 9, 9, 10, 11, 12, 13, 16, 15, 14, 13, 12,
  11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3,
  2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1, 16, 15, 14, 13, 12,
  11, 10, 9, 8, 9, 10, 11, 12, 13, 14, 15, 16, 15, 14, 13, 12, 11, 10, 9, 8,
  9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14,
  15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31,
];

const PLUS_ANGLES_TRY = [-4, 4, -4, 4, -4, 4];
const DIRECTION_MASKS = [0xFFFFFFFC, 0xFFFFFFFE, 0xFFFFFFFF];

const DEG = Math.PI / 180;

export class Ball extends MovementPlayer {
  // a ball bounces off its partners (getReverseDirection) instead of being
  // held back while it still overlaps them (MovementPlayer.handleCollisions)
  holdInOverlap = false;

  created() {
    const d = this.def?.data || {};
    this.maxSpeed = this.minSpeed = this.oldSpeed = d.speed ?? 0;
    this.deceleration = 0;
    this.lastBounce = null;
    if (this.def?.movingAtStart) this.setSpeed(this.maxSpeed);
    this.setDeceleration(d.deceleration ?? 0);
    this.setWalk();
    this.angles = d.angles ?? 0;
    this.directionMask = DIRECTION_MASKS[this.angles] ?? 0xFFFFFFFF;
    // Klik & Play: while the appearing animation of a new object plays, its
    // ball movement rests, and "Stop" does not outlast it. Measured on the
    // original (peng frame 1, per tick): a penguin placed inside the
    // playfield stands for the 63 ticks of its appearing animation and then
    // walks off - with "Start of frame -> Stop" plus "Appearing is playing
    // -> Stop" just as without any Stop action; a single Stop after the
    // animation (timer equals 2 s) holds for good. Measured for objects
    // placed in the frame; objects created by events, other movements and
    // the later products: not measured, unchanged.
    const inst = this.instance;
    this.appearing = this.rt.game?.isOld === 'knp' && !(this.rt.tickCount > 0)
      && !!inst.oneShot && inst.animIndex === ANIM.APPEARING;
  }

  // true while the appearing animation the object was created with runs
  heldByAppearing() {
    if (!this.appearing) return false;
    const inst = this.instance;
    if (inst.oneShot && inst.animIndex === ANIM.APPEARING) return true;
    this.appearing = false;
    return false;
  }

  update() {
    if (this.heldByAppearing()) { this._tick++; return; }
    super.update();
  }

  setDeceleration(value) {
    this.decelerationValue = value;
    if (value !== 0) this.deceleration = this.getAccelerator(value);
  }

  speedChanged() {
    this.pixelPerMove = this.getPixels(this.speed);
  }

  getMove() { return this.pixelPerMove * this.multiplier; }

  stop(/* collision = false */) {
    if (this.heldByAppearing()) return;
    this.collisionFlag = true;
    if (this.speed > 0) this.oldSpeed = this.speed;
    this.setSpeed(0);
  }

  onStart() { this.setSpeed(this.oldSpeed); }

  bounce() {
    this.collisionFlag = true;
    // one bounce per event loop (anaconda uses eventPlayer.loopCount)
    const loopCount = this.rt.events?.loopCount ?? this._tick;
    if (this.lastBounce === loopCount) return;
    this.lastBounce = loopCount;
    const direction = this.getReverseDirection(this.collisionCandidates());
    this.setDirection(direction);
  }

  getReverseDirection(instances) {
    const parent = this.instance;
    const oldX = parent.x;
    const oldY = parent.y;
    let x = oldX - 8;
    let y = oldY - 8;
    let rebond = 0;
    if (!this.testCollision(x, y, instances)) rebond |= 0x01;
    x += 16;
    if (!this.testCollision(x, y, instances)) rebond |= 0x02;
    y += 16;
    if (!this.testCollision(x, y, instances)) rebond |= 0x04;
    x -= 16;
    if (!this.testCollision(x, y, instances)) rebond |= 0x08;
    parent.setPosition(oldX, oldY);
    let value = REBOND_LIST[rebond * 32 + this.direction];
    value &= this.directionMask;
    if (!this.testDirection(value, instances)) {
      let angles = PLUS_ANGLES_TRY[this.angles * 2 + 1];
      const angles2 = angles;
      let free = false;
      for (;;) {
        value -= angles; value &= 31;
        if (this.testDirection(value, instances)) { free = true; break; }
        value += 2 * angles; value &= 31;
        if (this.testDirection(value, instances)) { free = true; break; }
        value -= angles; value &= 31;
        angles += angles2;
        if (!(angles <= 16)) break;
      }
      if (!free) {
        value = Math.floor(Math.random() * 32) % (this.directionMask >>> 0);
      }
    }
    parent.setPosition(oldX, oldY);
    return value;
  }

  // true when the position is free of stoppers (anaconda test_collision)
  testCollision(x, y, instances) {
    const parent = this.instance;
    parent.setPosition(x, y);
    if (this.rt.events?.hasBorderCollision?.(parent.handle)) {
      const fs = this.rt.frameState;
      if (getBorders(parent, fs.width, fs.height).any) return false;
    }
    for (const inst of instances) {
      if (inst === parent || inst.destroying === true) continue;
      if (!this.instanceCollides(inst)) continue;
      if (collidesInstances(inst, parent)) return false;
    }
    return true;
  }

  testDirection(direction, instances) {
    const parent = this.instance;
    const oldX = parent.x;
    const oldY = parent.y;
    const xSpeed = Math.cos(direction * 11.25 * DEG) * 8;
    const ySpeed = Math.sin(direction * -11.25 * DEG) * 8;
    const value = this.testCollision(parent.x + xSpeed, parent.y + ySpeed,
      instances);
    parent.setPosition(oldX, oldY);
    return value;
  }

  move() {
    const move = this.getMove();
    const [collidedX, collidedY] = this.moveObject(
      this.xSpeed * move, this.ySpeed * move);
    if (collidedX || collidedY) {
      this.setSpeed(0);
    } else {
      this.setSpeed(this.speed - this.deceleration * this.multiplier);
    }
    this.setWalk();
  }
}
