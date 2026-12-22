// Eight-direction keyboard movement. Port of anaconda's
// movements/eightdirections.py.

import { MovementPlayer, getDirection } from './common.js';

export class EightDirections extends MovementPlayer {
  useKeys = true;

  created() {
    const d = this.def?.data || {};
    this.maxSpeed = d.speed ?? 0;
    this.setDeceleration(d.deceleration ?? 0);
    this.setAcceleration(d.acceleration ?? 0);
    this.directions = d.directions ?? -1; // allowed-direction bitmask
    this.lastDirection = null;
    this.bouncing = false;
  }

  setAcceleration(value) {
    this.accelerationValue = value;
    this.acceleration = this.getAccelerator(value);
  }

  setDeceleration(value) {
    this.decelerationValue = value;
    this.deceleration = this.getAccelerator(value);
  }

  // The original moves with the whole part of the speed: while speeding
  // up, South Park vs Pokémon steps by floor(1.25 n) / 8 px per tick
  // (measured from the blits of the original under Wine).
  speedChanged() {
    this.pixelPerMove = this.getPixels(Math.floor(this.speed));
  }

  getMove() { return this.pixelPerMove * this.multiplier; }

  bounce() {
    this.bouncing = true;
    this.stop(true);
  }

  onStop() { this.setSpeed(0); }

  move(up, down, left, right) {
    if (up && down) { up = down = false; }
    if (left && right) { left = right = false; }
    let direction = getDirection(up, down, left, right);
    const moving = direction !== null
      && (this.directions & (1 << direction)) !== 0;
    if (!(up || down || left || right) || this.bouncing || !moving) {
      this.setSpeed(this.speed - this.deceleration * this.multiplier);
      direction = this.lastDirection;
    } else {
      this.setSpeed(Math.min(this.maxSpeed,
        this.speed + this.acceleration * this.multiplier));
      this.lastDirection = direction;
    }
    if (direction === null || direction === undefined) return;
    this.setDirection(direction);
    if (!this.stopped) {
      let xSpeed = this.xSpeed;
      let ySpeed = this.ySpeed;
      if (this.bouncing) {
        xSpeed = -xSpeed;
        ySpeed = -ySpeed;
      }
      const move = this.getMove();
      const [collidedX, collidedY] = this.moveObject(xSpeed * move, ySpeed * move);
      if ((collidedX || collidedY) && !this.bouncing) this.setSpeed(0);
    }
    if (this.stopped && this.bouncing) this.bouncing = false;
  }
}
