// Movements that Multimedia Fusion 2 keeps in modules of their own (.mvx):
// Pinball, Vector, Circular, Simple Ellipse, InAndOut, SpaceShip.
//
// Every rule here is measured, none is taken from the modules' code: small
// test programs (tools/wine/messprogramm.mjs) ran in the original under Wine
// and wrote position, speed and direction of each object per tick. What the
// measurements did not show an effect of is left out and named at the class.

import { MovementPlayer, getDirections } from './common.js';
import { Ball } from './ball.js';

const RAD = Math.PI / 180;
// pi as a 32-bit float, as the modules turn directions into angles
const PI32 = Math.fround(Math.PI);
const angleOf = (direction) => (direction * PI32) / 16;

const startDirection = (mask) => {
  const list = getDirections(mask);
  return list.length ? list[Math.floor(Math.random() * list.length)] : 0;
};

class ExtensionMovement extends MovementPlayer {
  // objects go on after a collision unless an action of the event stops them
  holdInOverlap = false;

  constructor(rt, instance, movementDef) {
    super(rt, instance, movementDef);
    const bytes = movementDef.data?.bytes ?? new Uint8Array(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // one byte version, then 32-bit numbers
    this.field = (i) => (1 + 4 * i + 4 <= view.byteLength ? view.getInt32(1 + 4 * i, true) : 0);
    this.running = false;
    this.maxSpeed = 100;
    this.px = this.shownX = instance.x;
    this.py = this.shownY = instance.y;
  }

  // the modules read their own start direction, not the general one
  ready() {
    this.created();
    this.show();
  }

  get stopped() { return !this.running || this.speed === 0; }

  // a position set by an action (or anything else) is the new start
  adoptPosition() {
    const { x, y } = this.instance;
    if (x !== this.shownX) { this.moved(x - this.shownX, 0); this.px = x; }
    if (y !== this.shownY) { this.moved(0, y - this.shownY); this.py = y; }
    this.shownX = x;
    this.shownY = y;
  }

  moved() {}

  // speed as the object reports it (the animations follow it)
  report(speed) {
    if (speed === this.speed) return;
    this.speed = speed;
    this.instance.updateWalking();
  }

  show() {}

  setDirection(direction) {
    this.instance.setDirection(((Math.round(direction) % 32) + 32) % 32, false);
  }

  setMaxSpeed() {} // no effect in any of the modules
  bounce() {}
  stop() { this.running = false; }
  start() { this.running = true; }

  update() {
    this._tick++;
    this.adoptPosition();
    if (this.running) this.step1();
    this.stopRequested = false;
  }

  step1() {}

  place(x, y) {
    this.shownX = x;
    this.shownY = y;
    if (this.instance.x === x && this.instance.y === y) return;
    this.instance.setPosition(x, y);
    this.breakMovement = false;
    this.handleCollisions();
    if (this.instance.x !== x || this.instance.y !== y) this.adoptPosition();
  }
}

// Velocity by components, y downwards; at speed 0 the angle is kept. The
// original turns components into speed and angle and back at every change
// and has two slightly different values of pi for it: that is why a straight
// run shows 1 px or one direction less than expected here and there.
class Velocity {
  constructor(speed, angle) { this.set(speed, angle); }

  get speed() { return Math.sqrt(this.vx * this.vx + this.vy * this.vy); }

  get angle() {
    if (!this.vx && !this.vy) return this.kept;
    const a = Math.atan2(-this.vy, this.vx);
    return a < 0 ? a + 2 * 3.1415926 : a;
  }

  get direction() { return Math.trunc((this.angle * 16) / PI32) & 31; }

  set(speed, angle = this.angle) {
    this.kept = angle;
    this.vx = speed * Math.cos(angle);
    this.vy = -speed * Math.sin(angle);
  }

  add(amount, angle) {
    this.vx += amount * Math.cos(angle);
    this.vy -= amount * Math.sin(angle);
  }

  reverse() { this.kept = this.angle + PI32; this.vx = -this.vx; this.vy = -this.vy; }
}

// --------------------------------------------------------------- Pinball
// Fields: speed, deceleration, gravity, start directions, flags (1 = moving
// at start). Per tick gravity/10 is added downwards, deceleration/50 taken
// off the speed, then the object moves by speed/10 px. The speed it reports
// ends at 100, the movement itself knows no limit.
export class Pinball extends ExtensionMovement {
  created() {
    this.deceleration = this.field(1);
    this.gravity = this.field(2);
    this.v = new Velocity(this.field(0), angleOf(startDirection(this.field(3))));
    this.running = !!(this.field(4) & 1);
  }

  show() {
    this.report(Math.min(100, Math.trunc(this.v.speed + 1e-9)));
    super.setDirection(this.v.direction);
  }

  setSpeed(speed) {
    if (!this.v) { super.setSpeed(speed); return; } // from the constructor
    speed = Math.max(0, Number(speed) || 0);
    this.v.set(speed);
    this.report(Math.min(100, Math.trunc(speed)));
  }

  turn(direction) { this.v.set(this.v.speed, angleOf(direction)); }

  setDirection(direction) {
    direction = ((Math.round(direction) % 32) + 32) % 32;
    this.turn(direction);
    super.setDirection(direction);
  }

  setGravity(value) { this.gravity = value; }
  setDeceleration(value) { this.deceleration = value; }
  // (shown from the next step on, like the new direction after a bounce)
  reverse() { this.v.reverse(); }

  // the direction the rebound table is asked for (see bounce)
  get direction() { return Math.floor((this.v.angle * 16) / PI32 + 0.75) & 31; }

  // back to a free place of the way, found by halving it in whole pixels,
  // and off as the rebound table of the ball movement says. The angle is
  // turned by whole directions, its fraction stays: measured in -> out (in
  // directions) 27.10 -> 5.10, 26.15 -> 6.15, 26.48 -> 5.48, 22.34 -> 9.34,
  // 26.85 -> 4.85, 25.81 -> 5.81. The speed stays.
  bounce() {
    if (this.bounced === this._tick) return;
    this.bounced = this._tick;
    const inst = this.instance;
    const partners = this.collisionCandidates();
    if (this.from) {
      let [x1, y1] = this.from; // free
      let { x: x2, y: y2 } = inst; // blocked
      for (;;) {
        const x = Math.trunc((x1 + x2) / 2);
        const y = Math.trunc((y1 + y2) / 2);
        if ((x === x1 && y === y1) || (x === x2 && y === y2)) break;
        if (this.testCollision(x, y, partners)) { x1 = x; y1 = y; } else { x2 = x; y2 = y; }
      }
      inst.setPosition(x1, y1);
      this.px = this.shownX = inst.x;
      this.py = this.shownY = inst.y;
    }
    const angle = (this.v.angle * 16) / PI32;
    this.turn(angle + this.getReverseDirection(partners) - Math.floor(angle + 0.25));
  }

  step1() {
    const { v } = this;
    if (this.gravity) { v.vy += this.gravity / 10; v.set(v.speed); }
    if (this.deceleration) v.set(Math.max(0, v.speed - this.deceleration / 50));
    this.show();
    this.px += v.vx / 10;
    this.py += v.vy / 10;
    this.from = [this.instance.x, this.instance.y];
    this.place(Math.floor(this.px), Math.floor(this.py));
    this.from = null;
  }
}
// the rebound table of the ball movement
Pinball.prototype.angles = 0;
Pinball.prototype.directionMask = 0xFFFFFFFF;
for (const name of ['getReverseDirection', 'testCollision', 'testDirection']) {
  Pinball.prototype[name] = Ball.prototype[name];
}

// ---------------------------------------------------------------- Vector
// Fields: flags (1 = moving at start), speed, angle, gravity, angle of the
// gravity (degrees, counterclockwise). Per tick gravity/100 is added, then
// the object moves by speed/100 px; its place is rounded, not cut off. The
// displayed direction is independent of the movement. "Bounce" and "Set
// gravity" have no effect, the Movement Controller changes the values.
export class Vector extends ExtensionMovement {
  created() {
    this.v = new Velocity(this.field(1), this.field(2) * RAD);
    this.gravity = this.field(3);
    this.gravityAngle = this.field(4);
    this.limit = Infinity;
    this.running = !!(this.field(0) & 1);
  }

  show() { this.report(Math.trunc(this.v.speed + 1e-9)); }

  setSpeed(speed) {
    if (!this.v) { super.setSpeed(speed); return; }
    speed = Math.min(this.limit, Number(speed) || 0);
    this.v.set(speed);
    this.report(Math.trunc(speed));
  }

  get angle() { return this.v.angle / RAD; }
  setAngle(degrees) { this.v.set(this.v.speed, (((degrees % 360) + 360) % 360) * RAD); }

  setLimit(value) {
    this.limit = value;
    if (this.v.speed > value) this.setSpeed(value);
  }

  reverse() { this.v.reverse(); }

  step1() {
    const { v } = this;
    if (this.gravity) v.add(this.gravity / 100, this.gravityAngle * RAD);
    this.px += v.vx / 100;
    this.py += v.vy / 100;
    if (v.speed > this.limit) v.set(this.limit);
    this.show();
    this.place(Math.round(this.px), Math.round(this.py));
  }
}

// ------------------------------------------------- Circular, Simple Ellipse
class Orbit extends ExtensionMovement {
  // an object set elsewhere takes its centre along
  moved(dx, dy) { this.cx += dx; this.cy += dy; }
  sense = 1;
  setSpeed(speed) { this.speed = Number(speed) || 0; }
  reverse() { this.sense = -this.sense; } // the reported speed stays
}

// Fields: centre x, y, radius x, y, start angle, moving at start, speed,
// rotation of the whole ellipse (degrees). speed/50 degrees per tick,
// counterclockwise.
export class SimpleEllipse extends Orbit {
  created() {
    [this.cx, this.cy, this.rx, this.ry, this.angle] = [0, 1, 2, 3, 4].map(this.field);
    this.running = !!this.field(5);
    this.speed = this.field(6);
    this.tilt = this.field(7) * RAD;
  }

  step1() {
    const a = this.angle * RAD;
    const x = this.rx * Math.cos(a); const y = this.ry * Math.sin(a);
    const cos = Math.cos(this.tilt); const sin = Math.sin(this.tilt);
    this.angle += (this.sense * this.speed) / 50;
    this.place(Math.trunc(this.cx + x * cos - y * sin), Math.trunc(this.cy - x * sin - y * cos));
  }
}

// Fields: centre x, y, smallest radius, start angle, what happens at the
// largest radius, that radius, moving at start, (0), speed, growth of the
// radius. speed/50 degrees and growth/50 px per tick.
export class Circular extends Orbit {
  created() {
    [this.cx, this.cy, this.radius, this.angle] = [0, 1, 2, 3].map(this.field);
    this.running = !!this.field(6);
    this.speed = this.field(8);
    this.growth = this.field(9);
  }

  moved() {} // the Movement Controller moves the centre

  step1() {
    const a = this.angle * RAD;
    const { radius } = this;
    this.angle += (this.sense * this.speed) / 50;
    this.radius += this.growth / 50;
    this.place(Math.trunc(this.cx + radius * Math.cos(a)), Math.trunc(this.cy - radius * Math.sin(a)));
  }
}

// -------------------------------------------------------------- InAndOut
// The object comes in from above the playfield to the place it has in the
// frame, slowing down like the first quarter of a sine. Field 2 is the
// duration in milliseconds; no other field showed an effect.
export class InAndOut extends ExtensionMovement {
  created() {
    const inst = this.instance;
    this.targetY = inst.y;
    this.duration = Math.max(1, this.field(2));
    this.elapsed = 0;
    this.running = true;
    const height = inst.y2 - inst.y1;
    this.fromY = -height - 4;
    super.setDirection(24);
    inst.setPosition(inst.x, this.fromY);
    this.shownY = inst.y;
  }

  step1() {
    const p = Math.min(1, this.elapsed / this.duration);
    this.report(p > 0 ? 100 : 0);
    this.elapsed += 1000 / this.rt.frameRate;
    this.place(this.instance.x, Math.trunc(this.fromY + (this.targetY - this.fromY) * Math.sin((p * Math.PI) / 2)));
    if (p === 1) { this.running = false; this.report(0); }
  }
}

// -------------------------------------------------------------- SpaceShip
// Fields: thrust, turning speed, start speed, start directions,
// deceleration, gravity, direction of the gravity (mask). Up accelerates by
// thrust/150 the way the ship looks, left/right turn it by turning speed/100
// of a direction; gravity/150 and deceleration/250 per tick; speed/10 px.
export class SpaceShip extends ExtensionMovement {
  created() {
    [this.thrust, this.turning] = [0, 1].map(this.field);
    this.look = startDirection(this.field(3));
    this.v = new Velocity(this.field(2), angleOf(this.look));
    this.deceleration = this.field(4);
    this.gravity = this.field(5);
    this.gravityAngle = angleOf(startDirection(this.field(6)));
    this.running = true;
  }

  show() {
    this.report(Math.min(100, Math.trunc(this.v.speed + 1e-9)));
    super.setDirection(Math.trunc(this.look) & 31);
  }

  setSpeed(speed) {
    if (!this.v) { super.setSpeed(speed); return; }
    this.v.set(Math.max(0, Number(speed) || 0), angleOf(this.look));
    this.show();
  }

  setDirection(direction) {
    this.look = ((Math.round(direction) % 32) + 32) % 32;
    this.v.set(this.v.speed, angleOf(this.look));
    this.show();
  }

  reverse() { this.v.reverse(); }

  step1() {
    const { v, rt } = this;
    const player = (this.def?.player || 1) - 1;
    if (!rt.players?.[player]?.controlsIgnored) {
      const keys = rt.input.playerKeys(rt.game.header, player);
      const turn = (rt.input.isDown(keys.left) ? 1 : 0) - (rt.input.isDown(keys.right) ? 1 : 0);
      if (turn) this.look = (this.look + (turn * this.turning) / 100 + 32) % 32;
      if (rt.input.isDown(keys.up)) v.add(this.thrust / 150, angleOf(Math.trunc(this.look)));
    }
    if (this.deceleration) v.set(Math.max(0, v.speed - this.deceleration / 250));
    if (this.gravity) v.add(this.gravity / 150, this.gravityAngle);
    this.show();
    this.px += v.vx / 10;
    this.py += v.vy / 10;
    this.place(Math.floor(this.px), Math.floor(this.py));
  }
}

export const MOVEMENT_MODULES = {
  'pinball.mvx': Pinball,
  'clickteam-vector.mvx': Vector,
  'clickteam-circular.mvx': Circular,
  'clickteam-simple_ellipse.mvx': SimpleEllipse,
  'inandout.mvx': InAndOut,
  'spaceship.mvx': SpaceShip,
};
