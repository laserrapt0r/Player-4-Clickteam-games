// Race-car movement. Port of anaconda's movements/race.py.

import { MovementPlayer } from './common.js';

const ANGLE_MASK = [0xFFFFFFF8, 0xFFFFFFFC, 0xFFFFFFFE, 0xFFFFFFFF];

export function getLimitedDirection(direction, angles) {
  return direction & ANGLE_MASK[angles];
}

export class Race extends MovementPlayer {
  useKeys = true;

  created() {
    const d = this.def?.data || {};
    this.maxSpeed = d.speed ?? 0;
    this.setDeceleration(d.deceleration ?? 0);
    this.setAcceleration(d.acceleration ?? 0);
    this.rotationSpeed = d.rotationSpeed ?? 0;
    this.reverseEnabled = !!d.reverseEnabled;
    this.angles = d.angles ?? 3;
    this.currentAngle = this.direction;
    this.rotationCounter = 0;
    this.bouncing = false;
    this.reversing = false;
    this.moving = false;
    this.lastControls = [false, false];
  }

  setAcceleration(value) {
    this.accelerationValue = value;
    this.acceleration = this.getAccelerator(value);
  }

  setDeceleration(value) {
    this.decelerationValue = value;
    this.deceleration = this.getAccelerator(value);
  }

  // Like the eight-direction movement, the original moves with the whole
  // part of the speed. Measured from the blits of the original under Wine
  // (South Park Pro-Racing, acceleration 31 = 1.3125 per tick): the steps
  // per tick while speeding up are 0 0 0 1 1 1 1 1 1 2 2 2 2 2 2 3 3 3 3 3 3
  // 4 3 4 4 5 4 4 5 5 5 5 6 5 6 6 = floor of the sum of floor(1.3125 n) / 8,
  // forward and in reverse (36 ticks each, exact).
  speedChanged() {
    this.pixelPerMove = this.getPixels(Math.floor(this.speed));
  }

  getMove() { return this.pixelPerMove * this.multiplier; }

  bounce() {
    this.reversing = false;
    this.bouncing = true;
    this.stop(true);
  }

  onStop() { this.setSpeed(0); }

  directionChanged() {
    if (this.angles === undefined) return; // before created()
    const newDirection = getLimitedDirection(this.direction, this.angles);
    if (newDirection === this.direction) return;
    this.setDirection(newDirection);
    if (!this.moving) this.currentAngle = this.direction;
  }

  move(up, down, left, right) {
    this.moving = true;
    if (up && down) { up = down = false; }
    if (left && right) { left = right = false; }
    let accel = 0;
    if (this.reversing) {
      if (up) accel = 1;
      if (down) accel = 2;
    } else {
      if (up) accel = 2;
      if (down) accel = 1;
    }
    if (accel === 1 || this.bouncing) {
      if (!this.bouncing && this.reverseEnabled && this.speed === 0
          && !(this.lastControls[0] || this.lastControls[1])) {
        this.reversing = !this.reversing;
        this.setSpeed(Math.min(this.maxSpeed,
          this.speed + this.acceleration * this.multiplier));
      } else {
        this.setSpeed(this.speed - this.deceleration * this.multiplier);
      }
    } else if (accel === 2) {
      this.setSpeed(Math.min(this.maxSpeed,
        this.speed + this.acceleration * this.multiplier));
    }
    let add = 0;
    if (right) add = -1;
    else if (left) add = 1;
    let direction = this.currentAngle || this.direction;
    if (add !== 0) {
      this.rotationCounter += this.rotationSpeed * this.multiplier;
      while (this.rotationCounter > 100) {
        this.rotationCounter -= 100;
        direction = (((direction + add) % 32) + 32) % 32;
      }
      this.currentAngle = direction;
      this.setDirection(direction);
    }
    if (!this.stopped) {
      let xSpeed = this.xSpeed;
      let ySpeed = this.ySpeed;
      if (this.bouncing || this.reversing) {
        xSpeed = -xSpeed;
        ySpeed = -ySpeed;
      }
      const move = this.getMove();
      const [collidedX, collidedY] = this.moveObject(xSpeed * move, ySpeed * move);
      if ((collidedX || collidedY) && !this.bouncing) this.setSpeed(0);
    }
    if (this.stopped && this.bouncing) this.bouncing = false;
    this.lastControls = [up, down];
    this.moving = false;
  }
}
