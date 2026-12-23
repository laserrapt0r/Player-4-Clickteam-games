// Platform movement. Port of anaconda's movements/platform.py:
// gravity/jump, platform obstacles solid from above only (foot zone),
// ladders, crouching.

import {
  MovementPlayer, getDirection, COS32, SIN32, directionFromSlope,
} from './common.js';
import { collides, collidesInstances } from '../collision.js';
import { OBJ } from '../instance.js';
import { OBSTACLE } from '../framestate.js';

export class Platform extends MovementPlayer {
  useKeys = true;

  created() {
    const d = this.def?.data || {};
    this.gravity = 0;
    this.crouching = false;
    this.standing = false;
    this.climbing = false;
    this.checkingPlatform = false;
    this.firstMove = true;
    this.lastInstance = null;
    this.maxSpeed = d.speed ?? 0;
    // Clickteam starts a platform object at rest (speed is the maximum);
    // anaconda's set_speed(speed) made figures slide at level start
    this.setSpeed(0);
    // jump control (objects.js PLATFORM_CONTROLS): 0 no jump, 1 up arrow
    // (alone or with left/right), 2 button 1, 3 button 2
    this.jumpControl = d.control ?? 2;
    this.setDeceleration(d.deceleration ?? 0);
    this.setAcceleration(d.acceleration ?? 0);
    this.jumpStrength = d.jumpStrength ?? 0;
    this.setGravity(d.gravity ?? 0);
    this.lastDirection = this.direction;
    this.setWalk();
  }

  speedChanged() {
    this.pixelPerMove = this.getPixels(this.speed);
  }

  getMove() { return this.pixelPerMove * this.multiplier; }

  // Step of one tick for the speed vector (vx, vy) in speed units. The
  // original does not move the two axes on their own: it takes the nearest
  // of the 32 directions (slope table), a whole speed = longer axis /
  // |cos| resp. |sin| of that direction (rounded down, at most 250) and
  // steps with the 1/256 tables. Measured from the blits of the originals
  // under Wine: Cartman Armageddon (jump 100, gravity 31), jump on the spot
  // -12 -12 -11 -10 -10 -10 -9 px and a jump while speeding up to the left
  // 17 of 17 ticks exact in x and y (x steps 0 0 -2 -2 -2 -2 -4 -3 -3 -5
  // ...); SP Extreme (gravity 50), falling while walking at full speed 17
  // of 19 ticks exact (x steps -7 -7 -5 -5 -5 at the end). Moving the axes
  // separately matches 5 of 17 resp. 9 of 19 ticks. Walking alone therefore
  // uses the whole part of the speed, like the other movements.
  vectorStep(vx, vy) {
    const x = Math.trunc(vx * 256);
    const y = Math.trunc(vy * 256);
    if (x === 0 && y === 0) return [0, 0];
    const dir = directionFromSlope(x, y);
    const c = Math.abs(COS32[dir]);
    const s = Math.abs(SIN32[dir]);
    const speed = Math.min(250, Math.floor(c >= s ? Math.abs(x) / c : Math.abs(y) / s));
    const m = (speed * this.multiplier) / 2048;
    return [COS32[dir] * m, SIN32[dir] * m];
  }

  setGravity(value) {
    this.gravityAcceleration = this.getPixels(value);
  }

  setAcceleration(value) {
    this.accelerationValue = value;
    this.acceleration = this.getAccelerator(value);
  }

  setDeceleration(value) {
    this.decelerationValue = value;
    this.deceleration = this.getAccelerator(value);
  }

  // pull the object up until it no longer overlaps `instance`
  setAbove(instance) {
    const parent = this.instance;
    let guard = 0;
    while (collidesInstances(parent, instance) && guard++ < 4096) {
      parent.setPosition(parent.x, Math.trunc(parent.y) - 1);
    }
  }

  // obstacle type of a candidate, normalized (actives can be obstacles too)
  obstacleTypeOf(instance) {
    if (instance.objectType <= OBJ.BACKDROP) {
      return instance.item.properties?.obstacleType ?? OBSTACLE.NONE;
    }
    const nf = instance.item.properties?.newFlags;
    if (nf?.ObstacleSolid) return OBSTACLE.SOLID;
    if (nf?.ObstaclePlatform) return OBSTACLE.PLATFORM;
    return null; // not an obstacle (event-registered candidate)
  }

  instanceCollides(instance) {
    this.lastInstance = null;
    let t = this.obstacleTypeOf(instance);
    // An active stopping the object through a collision event (Klik & Play
    // floors made of actives, often with a bumpy top) behaves like a solid
    // obstacle while the object itself moves: touching it with the feet
    // lands the object on top (Stop/Bounce -> setAbove) instead of blocking
    // the walk. Anaconda only does this for backdrops, which left figures
    // stuck on the first bump of such a floor.
    if (t === null) {
      if (instance.objectType <= OBJ.BACKDROP) return true;
      // ground test: an active only carries the object if its collision
      // event stops it. Measured on the original (3D South Park Platformer,
      // frame 4): the pit is filled with actives whose collision event only
      // sets the speed - Kyle falls through them and leaves the playfield
      // at the bottom; standing on them let him walk across the pit.
      if (this.testingBelow) {
        return !!this.rt.events?.isStopPair?.(this.instance.handle, instance.handle);
      }
      if (!this.checkingPlatform) return true;
      t = OBSTACLE.SOLID;
    }
    if (t === OBSTACLE.PLATFORM || t === OBSTACLE.SOLID) {
      const parent = this.instance;
      const value = t !== OBSTACLE.PLATFORM;
      const aY2 = parent.y2;
      const bY1 = instance.y1;
      const foot = Math.floor(((parent.y2 - parent.y1) * 3) / 8);
      if (aY2 >= bY1 && aY2 < bY1 + 6 + foot
          && this.gravity >= 0 && !this.climbing) {
        this.lastInstance = instance;
        return true;
      }
      return value;
    }
    return false; // ladder/none backdrops never block
  }

  testBelow(dy) {
    this.testingBelow = true;
    try { return super.testBelow(dy); } finally { this.testingBelow = false; }
  }

  stop(collision = false) {
    if (collision) this.stopRequested = true; // see MovementPlayer.stop
    if (this.lastInstance !== null && this.lastInstance !== true) {
      // landed on a platform: settle on top instead of stopping
      this.setAbove(this.lastInstance);
      this.lastInstance = true;
      this.breakMovement = true;
      return;
    }
    // Stop/Bounce from an event outside the movement's own collision steps
    // (e.g. "leaves the playfield at the bottom -> bounce"): a falling
    // object has landed (Klik & Play idiom for floors without obstacles)
    if (!this.checkingPlatform && this.gravity >= 0 && !this.climbing) {
      this.stopLanded = true;
      this.gravity = 0;
    }
    super.stop(collision);
  }

  // Stop action outside a collision: horizontal speed drops to zero
  onStop() { this.setSpeed(0); }

  // Bounce from an event outside the movement's own collision steps stops
  // the figure in both axes. Measured on the original (Cartman Armageddon,
  // "player pressed fire 1 -> Bounce" on the jump key, 13 ticks into
  // speeding up to the left): the steps are -5,0 then -1,0 and only then
  // the jump 0,-12 0,-11 -2,-11 ... - the walk starts again from speed 0
  // and the jump begun in the tick of the key press is dropped; it starts
  // one tick later because the key is still held (see vectorStep).
  bounce() {
    if (!this.checkingPlatform) {
      this.setSpeed(0);
      if (this.gravity < 0) this.gravity = 0;
    }
    this.stop(true);
  }

  jumpPressed(up, button1, button2) {
    switch (this.jumpControl) {
      case 0: return false;
      case 1: return up && !this.climbing;
      case 3: return button2;
      default: return button1;
    }
  }

  ladderAt(x, y) {
    for (const inst of this.rt.frameState.obstacles()) {
      if (inst.item.properties?.obstacleType !== OBSTACLE.LADDER) continue;
      if (collides(x, y, x + 1, y + 1, inst.x1, inst.y1, inst.x2, inst.y2)) {
        return inst;
      }
    }
    return null;
  }

  move(up, down, left, right, button1, button2) {
    this.handleCollisions();
    const parent = this.instance;
    if (this.firstMove) {
      // snap to the ground below at frame start
      if (this.testBelow(10)) {
        let guard = 0;
        while (!this.testBelow(1) && guard++ < 4096) {
          parent.setPosition(parent.x, parent.y + 1);
        }
        this.standing = true;
      }
      this.firstMove = false;
    }
    let climbing = this.climbing;
    if (left && right) right = false;
    if (up && down) down = false;
    let direction;
    if (left || right || (climbing && (up || down))) {
      this.setSpeed(Math.min(this.maxSpeed,
        this.speed + this.acceleration * this.multiplier));
      if (climbing) {
        direction = this.lastDirection = getDirection(up, down, left, right);
      } else {
        direction = this.lastDirection = getDirection(false, false, left, right);
      }
    } else {
      this.setSpeed(this.speed - this.deceleration * this.multiplier);
      if (this.direction !== this.lastDirection) {
        direction = this.lastDirection = this.direction;
      } else {
        direction = this.lastDirection;
      }
    }
    if (direction !== null && direction !== undefined) {
      this.setDirection(direction);
    }

    const y2 = parent.y2;
    const x = parent.x;
    let ySpeed = this.ySpeed;
    if (climbing && !this.ladderAt(x, y2 - 1) && !this.ladderAt(parent.x, y2 - 4)) {
      if (ySpeed < 0 && this.ladderAt(x, y2)) {
        ySpeed = 0;
      } else {
        this.climbing = climbing = false;
        this.setFall();
      }
    } else if (!climbing && this.gravity >= 0 && (up || down || !this.standing)) {
      let value = 0;
      if (up) value = -4;
      else if (down) value = 4;
      if (this.ladderAt(x, y2 + value)) {
        this.climbing = climbing = true;
        this.gravity = 0;
        this.setClimb();
      }
    }

    let platformUnder = false;
    let speedY;
    if (climbing) {
      speedY = ySpeed * this.speed;
    } else {
      this.gravity = Math.min(250,
        this.gravity + this.gravityAcceleration * this.multiplier);
      if (this.gravity >= 0 && this.standing && this.testBelow(10)) {
        platformUnder = true;
        speedY = 0;
      } else {
        speedY = this.gravity;
      }
    }
    const [addX, addY] = this.vectorStep(this.xSpeed * this.speed, speedY);

    this.checkingPlatform = true;
    let [collidedX, collidedY] = this.moveObject(addX, addY);
    if (this.lastInstance === true) {
      this.lastInstance = null;
      collidedX = false;
      collidedY = true;
    }
    this.checkingPlatform = false;
    if (collidedX) this.setSpeed(0);

    if (platformUnder) {
      // follow slopes/moving ground: step down up to 10px
      let landed = false;
      for (let i = 0; i < 10; i++) {
        if (this.testBelow(1)) { landed = true; break; }
        parent.setPosition(parent.x, parent.y + 1);
      }
      if (!landed) {
        parent.setPosition(parent.x, parent.y - 10);
        platformUnder = false;
      }
    }
    if (!platformUnder) {
      this.standing = !this.climbing && this.gravity >= 0 && (collidedY || !!this.stopLanded);
    }
    this.stopLanded = false;
    if (this.standing) {
      this.gravity = 0;
      if (down && !this.crouching) {
        this.crouching = true;
        this.setCrouch();
      } else if (!down && this.crouching) {
        this.crouching = false;
        this.setUncrouch();
      } else if (!this.crouching) {
        this.setWalk();
      }
    } else if (!this.climbing && this.gravity > 0) {
      this.setFall();
    }
    if (!this.crouching && (this.standing || this.climbing)
        && this.jumpPressed(up, button1, button2)) {
      this.climbing = false;
      this.gravity = -this.jumpStrength;
      this.setJump();
    }
  }
}
