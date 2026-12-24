// Base movement player. Port of anaconda's
// mmfparser/player/movements/common.pyx and movements/__init__.py.
//
// Public API contract relied on by the event interpreter:
//   speed, def (the movementDef), direction (getter, mirrors
//   instance.direction), update(), setSpeed(v), addSpeed(v),
//   setDirection(dir), setMaxSpeed(v), stop(collision=false), start(),
//   bounce(), reverse().

import { ANIM, OBJ } from '../instance.js';
import { OBSTACLE } from '../framestate.js';
import { collides, collidesInstances } from '../collision.js';

// taken from the Java runtime (per-tick speed deltas, index = 0..100)
export const ACCELERATORS = [
  0.0078125, 0.01171875, 0.015625, 0.0234375, 0.03125, 0.0390625, 0.046875,
  0.0625, 0.078125, 0.09375, 0.1875, 0.21875, 0.25, 0.28125, 0.3125, 0.34375,
  0.375, 0.40625, 0.4375, 0.46875, 0.5625, 0.625, 0.6875, 0.75, 0.8125, 0.875,
  0.9375, 1.0, 1.0625, 1.125, 1.25, 1.3125, 1.375, 1.4375, 1.5, 1.5625, 1.625,
  1.6875, 1.75, 1.875, 2.0, 2.125, 2.1875, 2.3125, 2.4375, 2.5, 2.625, 2.6875,
  2.8125, 2.875, 3.0, 3.0625, 3.1875, 3.3125, 3.375, 3.5, 3.625, 3.6875,
  3.8125, 3.875, 4.0, 4.375, 4.75, 5.125, 5.625, 6.0, 6.375, 6.75, 7.125,
  7.625, 8.0, 8.75, 9.5, 10.5, 11.25, 12.0, 12.75, 13.5, 14.5, 15.25, 16.0,
  25.5625, 19.1953125, 20.375, 22.390625, 24.0, 25.59765625, 27.1953125,
  28.7734375, 30.390625, 32.0, 38.421875, 45.59375, 52.015625, 58.4375,
  64.859375, 71.28125, 77.703125, 84.0, 100.0, 100.0,
];

// Direction tables of the original: cosine/sine of the 32 directions,
// rounded to 1/256 (y grows downward). Measured from the blits of the
// originals under Wine: a ball keeps to x = floor(F + n * speed/8 *
// COS32/256) with one start fraction F for whole straight runs (up to 143
// ticks, directions 2..29 in three games); with exact cosines the same runs
// break after 8-38 ticks (about 2 px per 100 ticks).
export const COS32 = [
  256, 251, 236, 212, 181, 142, 97, 49, 0, -49, -97, -142, -181, -212, -236,
  -251, -256, -251, -236, -212, -181, -142, -97, -49, 0, 49, 97, 142, 181,
  212, 236, 251,
];
export const SIN32 = [
  0, -49, -97, -142, -181, -212, -236, -251, -256, -251, -236, -212, -181,
  -142, -97, -49, 0, 49, 97, 142, 181, 212, 236, 251, 256, 251, 236, 212,
  181, 142, 97, 49,
];

// slope |x| * 256 / |y| (integer) -> direction in the quadrant right/down;
// pairs [threshold, direction]
const SLOPE_DIRECTIONS = [
  2599, 0, 844, 31, 479, 30, 312, 29, 210, 28, 137, 27, 78, 26, 25, 25, 0, 24,
];

// Direction (0..31) of the vector (x, y), y downward - the original's
// integer slope table (nearest of the 32 directions).
export function directionFromSlope(x, y) {
  if (x === 0) return y >= 0 ? 24 : 8;
  if (y === 0) return x >= 0 ? 0 : 16;
  const left = x < 0; const up = y < 0;
  const d = Math.floor((Math.abs(x) * 256) / Math.abs(y));
  let i = 0;
  while (d < SLOPE_DIRECTIONS[i]) i += 2;
  let dir = SLOPE_DIRECTIONS[i + 1];
  if (up) dir = (32 - dir) & 31;
  if (left) dir = (48 - dir) & 31;
  return dir;
}

// anaconda common.pyx get_direction: 8-way key state -> direction (or null)
export function getDirection(up, down, left, right) {
  if (up && down) { up = false; down = false; }
  if (left && right) { left = false; right = false; }
  if (right && !(up || down || left)) return 0;
  if (up && right && !(left || down)) return 4;
  if (up && !(down || left || right)) return 8;
  if (up && left && !(right || down)) return 12;
  if (left && !(right || down || up)) return 16;
  if (left && down && !(up || right)) return 20;
  if (down && !(up || left || right)) return 24;
  if (down && right && !(left || up)) return 28;
  return null;
}

// anaconda common.pyx get_directions: set bits of an i32 direction bitmask
export function getDirections(value) {
  const out = [];
  for (let i = 0; i < 32; i++) {
    if ((value & (1 << i)) !== 0) out.push(i);
  }
  return out;
}

// anaconda movements/__init__.py make_direction: pick a random start
// direction from the allowed-direction bitmask (0/-1 == fully random).
export function makeDirection(value) {
  value |= 0;
  if (value === 0 || value === -1) return Math.floor(Math.random() * 32);
  const directions = getDirections(value);
  if (!directions.length) return Math.floor(Math.random() * 32);
  return directions[Math.floor(Math.random() * directions.length)];
}

export class MovementPlayer {
  useKeys = false;
  isStatic = false;
  // still overlapping a stop partner: no step further into it
  holdInOverlap = true;

  constructor(rt, instance, movementDef) {
    this.rt = rt;
    this.instance = instance;
    this.def = movementDef;
    this.speed = -1;
    // anaconda cdef ints: 0 unless the concrete movement sets them
    this.maxSpeed = 0;
    this.minSpeed = 0;
    this.xSpeed = 1;
    this.ySpeed = 0;
    this.collided = false;
    this.breakMovement = false;
    this.fracX = 0;                       // carried pixel fractions (moveObject)
    this.fracY = 0;
    this.collisions = new Set();          // instances overlapped last check
    this.collidingInstances = new Set();  // instances actively blocking
    this._tick = 0;
    this.setSpeed(0);
  }

  get parent() { return this.instance; }
  get direction() { return this.instance.direction; }
  get stopped() { return this.speed === 0; }
  get multiplier() { return this.rt.multiplier ?? 1; }

  // called by Runtime.attachMovement after construction
  ready() {
    this.created();
    this.setDirection();
  }

  created() {}

  getAccelerator(value) {
    if (value <= 100) return ACCELERATORS[Math.max(0, Math.round(value))];
    return value;
  }

  getPixels(value) { return value * 0.125; }

  // --- direction -------------------------------------------------------

  setDirection(direction = null) {
    if (direction === null || direction === undefined) {
      direction = makeDirection(this.def?.directionAtStart | 0);
    }
    direction = ((Math.round(direction) % 32) + 32) % 32;
    this.breakMovement = true;
    this.xSpeed = COS32[direction] / 256;
    this.ySpeed = SIN32[direction] / 256;
    this.instance.setDirection(direction, false);
    this.directionChanged();
  }

  directionChanged() {}

  // --- stop/start/bounce -------------------------------------------------

  stop(collision = false) {
    this.collided = collision;
    // remembered until the end of this object's next movement step: a
    // collision event fired by the *other* object's movement (both objects
    // stopped in it, e.g. two fighters walking into each other) must also
    // block this object when it steps into the partner (see
    // handleCollisions). Anaconda dropped it, so the second object walked
    // through the first.
    if (collision) this.stopRequested = true;
    if (!collision) this.onStop();
  }

  onStop() {}

  bounce() { this.stop(true); }

  start() { this.onStart(); }

  onStart() {}

  reverse() { this.setDirection((this.direction + 16) % 32); }

  // --- speed -------------------------------------------------------------

  setSpeed(speed) {
    speed = Math.max(speed, 0);
    if (speed === this.speed) return;
    this.speed = speed;
    this.instance.updateWalking();
    this.speedChanged();
  }

  addSpeed(value) { this.setSpeed(this.speed + value); }

  getSpeed() { return this.speed; }

  setMaxSpeed(value) {
    this.maxSpeed = Math.max(0, value);
    if (this.speed > this.maxSpeed) this.setSpeed(this.maxSpeed);
  }

  speedChanged() {}

  // --- per-tick update -----------------------------------------------------

  update() {
    this._tick++;
    if (this.useKeys) {
      const input = this.rt.input;
      const playerIdx = (this.def?.player || 1) - 1;
      if (this.rt.players?.[playerIdx]?.controlsIgnored) {
        this.move(false, false, false, false, false, false);
        this.stopRequested = false;
        return;
      }
      const keys = input.playerKeys(this.rt.game.header, playerIdx);
      this.move(
        input.isDown(keys.up), input.isDown(keys.down),
        input.isDown(keys.left), input.isDown(keys.right),
        input.isDown(keys.button1), input.isDown(keys.button2),
      );
    } else {
      this.move();
    }
    this.stopRequested = false;
  }

  move() {}

  // --- collision handling --------------------------------------------------

  // Instances the movement can collide with: solid/platform/ladder
  // backdrops, obstacle-flagged actives, plus whatever the event
  // interpreter registers via rt.events.getCollisionInstances(instance).
  // anaconda frame.get_collision_instances: obstacles only take part when
  // the event table has a background-collision condition for the object
  // (Clickteam objects pass through backdrops unless an event stops them)
  // (near: obstacles left out, the list says in `fixed` that they belong to it)
  collisionCandidates(near = false) {
    const fs = this.rt.frameState;
    const parent = this.instance;
    // cached while the instance list (fs.version) and obstacles are unchanged
    const c = this.candidateCache;
    if (c && c.near === near && c.fs === fs && c.version === fs.version && fs.version !== undefined
        && c.obstacles === fs._obstacles) {
      return c.list;
    }
    const out = [];
    let fixed = false;
    if (this.rt.events?.hasBackgroundCollision?.(parent.handle) ?? true) {
      if (near) fixed = true; else for (const b of fs.obstacles()) out.push(b);
      const actives = fs.obstacleActives ? fs.obstacleActives()
        : fs.instances.filter((i) => i.item.properties?.newFlags?.ObstacleSolid || i.item.properties?.newFlags?.ObstaclePlatform);
      for (const inst of actives) {
        if (inst === parent || inst.destroying === true) continue;
        out.push(inst);
      }
    }
    const extra = this.rt.events?.getCollisionInstances?.(parent);
    if (extra) {
      for (const inst of extra) {
        if (inst !== parent) out.push(inst);
      }
    }
    out.fixed = fixed;
    this.candidateCache = { near, fs, version: fs.version, obstacles: fs._obstacles, list: out };
    return out;
  }

  // the candidates, of the obstacles only those near a box
  candidatesNear(x1, y1, x2, y2) {
    const fs = this.rt.frameState;
    if (!fs.obstaclesNear) return this.collisionCandidates();
    const list = this.collisionCandidates(true);
    return list.fixed ? fs.obstaclesNear(x1, y1, x2, y2).concat(list) : list;
  }

  isObstacle(other) {
    if (other.objectType <= OBJ.BACKDROP) {
      const t = other.item.properties?.obstacleType;
      return t === OBSTACLE.SOLID || t === OBSTACLE.PLATFORM;
    }
    const nf = other.item.properties?.newFlags;
    return !!(nf && (nf.ObstacleSolid || nf.ObstaclePlatform));
  }

  // Does a collision with `other` count for this movement? (anaconda
  // instance_collides; base movements are stopped by solid obstacles only,
  // platform/ladder obstacles are handled by the Platform movement)
  instanceCollides(other) {
    if (other.objectType <= OBJ.BACKDROP) {
      return other.item.properties?.obstacleType === OBSTACLE.SOLID;
    }
    const nf = other.item.properties?.newFlags;
    if (nf?.ObstaclePlatform && !nf?.ObstacleSolid) return false;
    return true;
  }

  // A new collision with `other` started: generate the collision events
  // right away (anaconda fire_handler('on_collision')); a Stop/Bounce
  // action in them sets this.collided, which blocks the step.
  fireCollision(other) {
    this.rt.events?.notifyCollision?.(this.instance, other);
  }

  // anaconda handle_collisions: returns true when the object may stay at
  // its current position, false when a blocking collision exists.
  handleCollisions(instances = null) {
    const parent = this.instance;
    if (parent.destroying) return true;
    const oldCollisions = this.collisions;
    const collisions = new Set();
    this.collisions = collisions;
    const oldInstances = this.collidingInstances;
    const collidingInstances = new Set();
    this.collidingInstances = collidingInstances;
    // box widened by 1 px: never rejects a pair collidesInstances accepts
    const px1 = parent.x1 - 1; const px2 = parent.x2 + 1;
    const py1 = parent.y1 - 1; const py2 = parent.y2 + 1;
    if (instances === null) instances = this.candidatesNear(px1, py1, px2, py2);
    for (const inst of instances) {
      if (inst === parent || inst.destroying === true) continue;
      if (inst.x1 < px2 && inst.x2 > px1 && inst.y1 < py2 && inst.y2 > py1
          && collidesInstances(inst, parent)) {
        if (!this.instanceCollides(inst)) continue;
        collisions.add(inst);
        this.collided = false;
        if (oldInstances.has(inst)) {
          // still blocked by it - but a pixel step away from it is free
          // (anaconda blocks every step; an animation change can leave the
          // object overlapping its stop partner: SP Mario forced 'stopped'
          // after landing on a pipe and could neither walk nor jump)
          this.collided = !(this.holdInOverlap && this.step && !this.stepToward(inst));
        } else if (!oldCollisions.has(inst)) {
          if (!(inst.movement && inst.movement.collisions?.has(parent))) {
            this.fireCollision(inst);
          }
          // the partner's movement already fired this collision (or fired
          // it last tick) and its event stopped this object as well
          if (!this.collided && this.stopRequested
              && this.rt.events?.isStopPair?.(parent.handle, inst.handle)) {
            this.collided = true;
          }
        } else if (this.holdInOverlap && this.stepToward(inst)
            && this.rt.events?.isStopPair?.(parent.handle, inst.handle)) {
          // still overlapping a partner whose collision stops this object
          // (e.g. after an animation change): no stepping further into it,
          // only away from it
          this.collided = true;
        }
        if (this.collided) {
          collidingInstances.add(inst);
          if (parent.destroying) return true;
        }
      } else if (inst.movement) {
        inst.movement.collisions?.delete(parent);
      }
    }
    return collidingInstances.size === 0;
  }

  // during moveObject: does the current pixel step go toward `other`?
  stepToward(other) {
    const step = this.step;
    if (!step) return false;
    const p = this.instance;
    const d = step[0]
      ? (other.x1 + other.x2) - (p.x1 + p.x2)
      : (other.y1 + other.y2) - (p.y1 + p.y2);
    return Math.sign(d) === Math.sign(step[0] || step[1]);
  }

  // anaconda move_object: pixel-stepped movement with per-axis collision
  // stop. Returns [collidedX, collidedY].
  //
  // The position of the instance is the whole pixel, the fraction is
  // carried here (the original keeps a 16.16 position and places the object
  // at its whole part, rounded down). Measured from the blits of the
  // originals: ball (three games), eight directions, race car and platform
  // all show floor(F + sum of steps), also while moving left/up.
  moveObject(addX, addY) {
    const parent = this.instance;
    if (addX === 0 && addY === 0) return [false, false];
    this.breakMovement = false;

    let collidedX = false;
    let collidedY = false;
    const startX = Math.floor(parent.x);
    const startY = Math.floor(parent.y);
    let endX = startX;
    let endY = startY;
    if (addX) {
      const f = (parent.x - startX) + this.fracX + addX;
      endX = startX + Math.floor(f);
      this.fracX = f - Math.floor(f);
    }
    if (addY) {
      const f = (parent.y - startY) + this.fracY + addY;
      endY = startY + Math.floor(f);
      this.fracY = f - Math.floor(f);
    }

    // the way to go follows from the target, not from the sign of addX: with
    // a fraction in the position and one carried here the target can lie a
    // pixel the other way, and the loop below would never reach it
    let x1; let x2; let xStep;
    if (endX > startX) {
      x1 = parent.x1; x2 = parent.x2 + (endX - startX); xStep = 1;
    } else {
      x1 = parent.x1 - (startX - endX); x2 = parent.x2; xStep = -1;
    }
    let y1; let y2; let yStep;
    if (endY > startY) {
      y1 = parent.y1; y2 = parent.y2 + (endY - startY); yStep = 1;
    } else {
      y1 = parent.y1 - (startY - endY); y2 = parent.y2; yStep = -1;
    }

    // instances possibly touched during this move (swept box)
    const instances = new Set();
    for (const inst of this.candidatesNear(x1, y1, x2, y2)) {
      if (collides(inst.x1, inst.y1, inst.x2, inst.y2, x1, y1, x2, y2)) {
        instances.add(inst);
      }
    }

    if (addX) {
      let newX = startX;
      let oldX = startX;
      for (;;) {
        if (newX === endX) {
          parent.setPosition(endX, parent.y);
          break;
        }
        oldX = newX;
        newX += xStep;
        parent.setPosition(newX, parent.y);
        this.step = [xStep, 0];
        const value = this.handleCollisions(instances);
        this.step = null;
        if (this.breakMovement) return [!value, !value];
        if (!value) {
          parent.setPosition(oldX, parent.y);
          collidedX = true;
          break;
        }
      }
    }

    if (addY) {
      let newY = startY;
      let oldY = startY;
      for (;;) {
        if (newY === endY) {
          parent.setPosition(parent.x, endY);
          break;
        }
        oldY = newY;
        newY += yStep;
        parent.setPosition(parent.x, newY);
        this.step = [0, yStep];
        const value = this.handleCollisions(instances);
        this.step = null;
        if (this.breakMovement) return [!value, !value];
        if (!value) {
          parent.setPosition(parent.x, oldY);
          collidedY = true;
          break;
        }
      }
    }

    return [collidedX, collidedY];
  }

  // anaconda test_below: would the object collide `dy` pixels lower?
  testBelow(dy) {
    const parent = this.instance;
    const oldY = parent.y;
    parent.setPosition(parent.x, oldY + dy);
    let collided = false;
    const px1 = parent.x1 - 1; const px2 = parent.x2 + 1;
    const py1 = parent.y1 - 1; const py2 = parent.y2 + 1;
    for (const inst of this.candidatesNear(px1, py1, px2, py2)) {
      if (inst === parent || inst.destroying === true) continue;
      if (!(inst.x1 < px2 && inst.x2 > px1 && inst.y1 < py2 && inst.y2 > py1)) continue;
      if (collidesInstances(inst, parent) && this.instanceCollides(inst)) {
        collided = true;
      }
    }
    parent.setPosition(parent.x, oldY);
    return collided;
  }

  // --- animation state hooks (anaconda set_* from the active object) -------

  setWalk() { this.instance.setWalk(); }
  setBounce() { this.instance.setState(ANIM.BOUNCING); }
  setShoot() { this.instance.setState(ANIM.SHOOTING); }
  setJump() { this.instance.setState(ANIM.JUMPING); }
  setFall() { this.instance.setState(ANIM.FALLING); }
  setClimb() { this.instance.setState(ANIM.CLIMBING); }
  setCrouch() { this.instance.setState(ANIM.CROUCH_DOWN); }
  setUncrouch() { this.instance.setState(ANIM.STAND_UP); }
}
