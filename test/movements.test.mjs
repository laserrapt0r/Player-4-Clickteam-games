// Movement system tests (no DOM). Run with:
//   node test/movements.test.mjs
//
// Scenarios:
//   (a) ball with a "collides with backdrop -> Bounce" event stays inside a
//       walled arena; without such an event it passes through the walls
//   (b) 8-directions accelerates per ACCELERATORS to maxSpeed, decelerates to 0
//   (c) path movement follows a small loop and returns to its start
//   (d) platform with a "collides with backdrop -> Stop" event falls under
//       gravity onto a platform obstacle, rests there and can jump; without
//       the event it falls through
//
// Obstacles are not automatic in Clickteam runtimes (anaconda
// frame.get_collision_instances / handle_collisions / test_below only look
// at backdrops for objects with a background-collision condition, and the
// reaction comes from the Stop/Bounce action of that event; every platform
// object in the corpus has "collides with backdrop -> Stop"). The fake
// runtime below therefore stands in for the event interpreter.

import { Instance } from '../src/runtime/instance.js';
import { createMovement, ACCELERATORS } from '../src/runtime/movements/index.js';

// --- minimal fake runtime ---------------------------------------------------

function makeRt(events = null) {
  const down = new Set();
  const rt = {
    frameRate: 50,
    multiplier: 1,
    game: { header: {}, images: new Map() },
    events,
    input: {
      down,
      mouseX: 0,
      mouseY: 0,
      isDown: (vk) => down.has(vk),
      playerKeys: () => ({
        up: 38, down: 40, left: 37, right: 39,
        button1: 16, button2: 17, button3: 32, button4: 13,
      }),
    },
    frameState: null,
    attachMovement() {},
  };
  rt.frameState = {
    width: 640,
    height: 480,
    instances: [],
    backdrops: [],
    obstaclesNear() { return this.obstacles(); },
    obstacles() {
      return this.backdrops.filter((b) => {
        const t = b.item.properties?.obstacleType;
        return t === 1 || t === 2 || t === 3;
      });
    },
    getInstances: () => [],
  };
  return rt;
}

// Stand-in for the event interpreter: every object has a "collides with
// backdrop" event running `response(instance)` (or none at all when
// response is null). The interpreter calls movement.bounce() for Bounce and
// movement.stop(true) for Stop in a collision event.
function backdropEvent(response) {
  return {
    hasBackgroundCollision: () => response !== null,
    notifyCollision(a, b) {
      if (response && b.objectType <= 1) response(a);
      return response !== null;
    },
  };
}
const BOUNCE = (inst) => inst.movement.bounce();
const STOP = (inst) => inst.movement.stop(true);

let nextHandle = 1;

function makeBackdrop(rt, x, y, w, h, obstacleType) {
  const item = {
    handle: 1000 + nextHandle++,
    objectType: 1, // BACKDROP
    properties: { obstacleType, collisionMode: 1, width: w, height: h, image: null },
  };
  const inst = new Instance(rt, item, x, y);
  rt.frameState.backdrops.push(inst);
  return inst;
}

function makeActive(rt, x, y, w, h, movementDef) {
  const item = {
    handle: nextHandle++,
    objectType: 2, // ACTIVE
    properties: { width: w, height: h, movements: [movementDef] },
  };
  const inst = new Instance(rt, item, x, y);
  rt.frameState.instances.push(inst);
  inst.movement = createMovement(rt, inst, movementDef);
  inst.movement.ready();
  return inst;
}

function tick(rt) {
  for (const inst of rt.frameState.instances) {
    if (inst.movement && inst.movementEnabled) inst.movement.update();
  }
}

const results = [];
function report(name, pass, detail = '') {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// --- (a) ball in a walled arena ----------------------------------------------

function ballArena(events) {
  const rt = makeRt(events);
  // walls (solid backdrops) around the 640x480 playfield
  makeBackdrop(rt, 0, 0, 640, 20, 1);    // top
  makeBackdrop(rt, 0, 460, 640, 20, 1);  // bottom
  makeBackdrop(rt, 0, 0, 20, 480, 1);    // left
  makeBackdrop(rt, 620, 0, 20, 480, 1);  // right
  const ball = makeActive(rt, 320, 240, 16, 16, {
    type: 4, player: 1, movingAtStart: 1, directionAtStart: 1 << 5,
    data: { speed: 100, randomizer: 0, angles: 0, security: 0, deceleration: 0 },
  });
  return { rt, ball };
}

{
  const { rt, ball } = ballArena(backdropEvent(BOUNCE));
  let ok = true;
  let bounces = 0;
  let lastDir = ball.direction;
  let firstFail = '';
  for (let i = 0; i < 1000; i++) {
    tick(rt);
    if (ball.direction !== lastDir) { bounces++; lastDir = ball.direction; }
    // allow 2px of transient overlap (bounce fires mid pixel-step)
    if (ball.x1 < 18 || ball.y1 < 18 || ball.x2 > 622 || ball.y2 > 462) {
      ok = false;
      if (!firstFail) {
        firstFail = `escaped at tick ${i}: bbox ${ball.x1},${ball.y1},${ball.x2},${ball.y2}`;
      }
    }
  }
  const speedOk = ball.movement.speed === 100;
  report('(a) ball with backdrop->Bounce event stays in walled arena for 1000 ticks',
    ok && bounces >= 4 && speedOk,
    firstFail || `bounces=${bounces} speed=${ball.movement.speed}`);
}

{
  const { rt, ball } = ballArena(backdropEvent(null));
  const dir = ball.direction;
  for (let i = 0; i < 200; i++) tick(rt);
  const out = ball.x2 < 0 || ball.y2 < 0 || ball.x1 > 640 || ball.y1 > 480;
  report('(a2) ball without backdrop event passes through the walls',
    out && ball.direction === dir,
    `bbox ${ball.x1},${ball.y1},${ball.x2},${ball.y2} direction ${dir}->${ball.direction}`);
}

// --- (b) 8-directions acceleration/deceleration ------------------------------

{
  const rt = makeRt();
  const obj = makeActive(rt, 320, 240, 16, 16, {
    type: 3, player: 1, movingAtStart: 0, directionAtStart: 1 << 0,
    data: { speed: 50, acceleration: 20, deceleration: 30, bounceFactor: 0, directions: -1 },
  });
  const mv = obj.movement;
  const accel = ACCELERATORS[20];   // 0.5625
  const decel = ACCELERATORS[30];   // 1.25
  const startX = obj.x;
  let ok = true;
  let detail = '';

  rt.input.down.add(39); // hold right
  for (let i = 1; i <= 120; i++) {
    tick(rt);
    const expected = Math.min(50, i * accel);
    if (Math.abs(mv.speed - expected) > 1e-9) {
      ok = false;
      detail = `tick ${i}: speed ${mv.speed} != ${expected}`;
      break;
    }
  }
  if (ok && mv.speed !== 50) { ok = false; detail = `did not reach maxSpeed: ${mv.speed}`; }
  if (ok && !(obj.x > startX + 100)) { ok = false; detail = `barely moved: x=${obj.x}`; }
  if (ok && obj.direction !== 0) { ok = false; detail = `direction=${obj.direction}`; }

  if (ok) {
    rt.input.down.delete(39); // release
    const atMax = mv.speed;
    for (let i = 1; i <= 60 && mv.speed > 0; i++) {
      tick(rt);
      const expected = Math.max(0, atMax - i * decel);
      if (Math.abs(mv.speed - expected) > 1e-9) {
        ok = false;
        detail = `decel tick ${i}: speed ${mv.speed} != ${expected}`;
        break;
      }
    }
    if (ok && mv.speed !== 0) { ok = false; detail = `did not stop: ${mv.speed}`; }
  }
  report('(b) 8dir accelerates to maxSpeed and decelerates to 0', ok, detail);
}

// --- (b2) 8-directions moves with the whole part of the speed ---------------
// (measured on the original, South Park vs Pokémon: steps of floor(1.25 n)/8
// px per tick while speeding up)
{
  const rt = makeRt();
  const obj = makeActive(rt, 100, 240, 16, 16, {
    type: 3, player: 1, movingAtStart: 0, directionAtStart: 1 << 0,
    data: { speed: 50, acceleration: 30, deceleration: 30, bounceFactor: 0, directions: -1 },
  });
  rt.input.down.add(39);
  let want = 0;
  for (let i = 1; i <= 40; i++) { tick(rt); want += Math.floor(ACCELERATORS[30] * i) / 8; }
  const moved = obj.x - 100;
  report('(b2) 8dir steps by the whole part of the speed', Math.abs(moved - want) <= 0.6,
    `moved ${moved}, expected ${want} (unrounded speed would give 128.125)`);
}

// --- (c) path loop returns near start ----------------------------------------

{
  const rt = makeRt();
  const L = 50;
  const steps = [
    { flags: 0, speed: 50, direction: 0, destinationX: L, destinationY: 0, cosinus: 1, sinus: 0, length: L, pause: 0, name: null },
    { flags: 0, speed: 50, direction: 24, destinationX: 0, destinationY: L, cosinus: 0, sinus: 1, length: L, pause: 0, name: null },
    { flags: 0, speed: 50, direction: 16, destinationX: -L, destinationY: 0, cosinus: -1, sinus: 0, length: L, pause: 0, name: null },
    { flags: 0, speed: 50, direction: 8, destinationX: 0, destinationY: -L, cosinus: 0, sinus: -1, length: L, pause: 0, name: null },
  ];
  const obj = makeActive(rt, 100, 100, 16, 16, {
    type: 5, player: 1, movingAtStart: 1, directionAtStart: 0,
    data: {
      minimumSpeed: 0, maximumSpeed: 100, loop: 1,
      repositionAtEnd: 0, reverseAtEnd: 0, steps,
    },
  });
  const startX = obj.x;
  const startY = obj.y;
  let maxDist = 0;
  // 50 speed -> 6.25 px/tick, 50 px per step = 8 ticks -> 32 ticks/loop
  for (let i = 0; i < 32; i++) {
    tick(rt);
    maxDist = Math.max(maxDist, Math.abs(obj.x - startX) + Math.abs(obj.y - startY));
  }
  const dist = Math.abs(obj.x - startX) + Math.abs(obj.y - startY);
  const ok = dist < 0.001 && maxDist > 40 && obj.movement.speed === 50;
  report('(c) path follows loop and returns to start', ok,
    `end offset=${dist.toFixed(4)} maxDist=${maxDist.toFixed(1)} speed=${obj.movement.speed}`);
}

// --- (c2) path: the rest of a tick carries over to the next step -------------
// (Clickteam runtime CMovePath: rhMT_VBLCount; recorded paths are chains of
// 1-3 px steps - Kenny's Quest frame 2, K&P prowler frame 1)
{
  const rt = makeRt();
  const mk = (dx, dy, speed, pause = 0) => ({
    flags: 0, speed, direction: dx > 0 ? 0 : dy > 0 ? 24 : 8, destinationX: dx, destinationY: dy,
    cosinus: Math.sign(dx), sinus: Math.sign(dy), length: Math.abs(dx + dy), pause, name: null,
  });
  // 50 one-pixel steps at 6.25 px/tick: 8 ticks, not 50
  const taped = makeActive(rt, 0, 0, 16, 16, {
    type: 5, player: 1, movingAtStart: 1, directionAtStart: 0,
    data: { minimumSpeed: 0, maximumSpeed: 100, loop: 0, repositionAtEnd: 0, reverseAtEnd: 0,
      steps: Array.from({ length: 50 }, () => mk(1, 0, 50)) },
  });
  // down 10 at 6.25 px/tick, then up at 4 px/tick: tick 2 uses 0.6 of the
  // tick to reach the node and the other 0.4 to go 1.6 px back up
  const bounce = makeActive(rt, 100, 0, 16, 16, {
    type: 5, player: 1, movingAtStart: 1, directionAtStart: 24,
    data: { minimumSpeed: 0, maximumSpeed: 100, loop: 0, repositionAtEnd: 0, reverseAtEnd: 0,
      steps: [mk(0, 10, 50), mk(0, -20, 32)] },
  });
  // a pause (1/50 s) at the next step ends the tick at the node
  const paused = makeActive(rt, 200, 0, 16, 16, {
    type: 5, player: 1, movingAtStart: 1, directionAtStart: 0,
    data: { minimumSpeed: 0, maximumSpeed: 100, loop: 0, repositionAtEnd: 0, reverseAtEnd: 0,
      steps: [mk(10, 0, 50), mk(10, 0, 50, 5)] },
  });
  const x0 = taped.x, by0 = bounce.y, px0 = paused.x;
  tick(rt); tick(rt);
  const bounceY = bounce.y - by0;
  const pausedAt2 = paused.x - px0;
  for (let i = 0; i < 5; i++) tick(rt);
  const tapedAt7 = taped.x - x0;
  const pausedAt7 = paused.x - px0; // pause ticks 3-7, moving again from tick 8
  tick(rt);
  const tapedAt8 = taped.x - x0;
  const pausedAt8 = paused.x - px0;
  const ok = Math.abs(tapedAt7 - 43.75) < 1e-6 && Math.abs(tapedAt8 - 50) < 1e-6 && taped.movement.speed === 0
    && Math.abs(bounceY - 8.4) < 1e-6 && pausedAt2 === 10 && pausedAt7 === 10 && Math.abs(pausedAt8 - 16.25) < 1e-6;
  report('(c2) path carries the rest of a tick over a node', ok,
    `taped ${tapedAt7}/${tapedAt8} bounce ${bounceY.toFixed(2)} paused ${pausedAt2}/${pausedAt7}/${pausedAt8}`);
}

// --- (c3) path with "reverse at end": one pause per round trip, "path finished"
// at the far end (original under Wine, Kenny Kong Racing frame 1: a 788 px
// step at speed 50 with pause 10 comes round every 265 ticks at 60/s =
// 2 * 126 ticks + one pause of 12 ticks, hidden on the way back by the
// "path finished" event)
{
  let finished = 0;
  let nodes = 0;
  const rt = makeRt({ notifyPathFinished: () => { finished++; }, notifyNodeReached: () => { nodes++; } });
  rt.frameRate = 60;
  const obj = makeActive(rt, 0, 0, 16, 16, {
    type: 5, player: 1, movingAtStart: 1, directionAtStart: 0,
    data: { minimumSpeed: 0, maximumSpeed: 100, loop: 1, repositionAtEnd: 0, reverseAtEnd: 1,
      steps: [{ flags: 0, speed: 50, direction: 0, destinationX: 788, destinationY: 0,
        cosinus: 1, sinus: 0, length: 788, pause: 10, name: null }] },
  });
  const leave = []; // ticks at which the object leaves the start node
  let finishedAtFirstTurn = -1;
  let prev = obj.x;
  for (let t = 1; t <= 600; t++) {
    tick(rt);
    if (prev === 0 && obj.x > 0) leave.push(t);
    if (finishedAtFirstTurn < 0 && obj.x < prev) finishedAtFirstTurn = finished;
    prev = obj.x;
  }
  const period = leave[1] - leave[0];
  const ok = leave.length >= 2 && Math.abs(period - 265) <= 1 && finishedAtFirstTurn === 1 && nodes >= 1;
  report('(c3) reversing path: one pause per round trip, path finished at the far end', ok,
    `period=${period} ticks (original 265) finished@turn=${finishedAtFirstTurn} nodes=${nodes}`);
}

// --- (d) platform gravity + landing + jump -----------------------------------

function platformScene(events) {
  const rt = makeRt(events);
  makeBackdrop(rt, 0, 300, 640, 20, 2); // platform obstacle floor
  const obj = makeActive(rt, 100, 200, 16, 16, {
    type: 9, player: 1, movingAtStart: 1, directionAtStart: 1 << 0,
    data: { speed: 50, acceleration: 20, deceleration: 30, control: 2, gravity: 30, jumpStrength: 60 },
  });
  return { rt, obj };
}

{
  const { rt, obj } = platformScene(backdropEvent(STOP));
  const mv = obj.movement;
  let ok = true;
  let detail = '';

  // fall until landed
  let landedTick = -1;
  for (let i = 0; i < 200; i++) {
    tick(rt);
    if (mv.standing) { landedTick = i; break; }
  }
  if (landedTick < 0) { ok = false; detail = 'never landed'; }
  if (ok && Math.abs(obj.y2 - 300) > 1) {
    ok = false;
    detail = `landed at y2=${obj.y2}, expected ~300`;
  }
  // stays put on the platform
  if (ok) {
    for (let i = 0; i < 20; i++) tick(rt);
    if (!mv.standing || Math.abs(obj.y2 - 300) > 1) {
      ok = false;
      detail = `did not rest on platform: standing=${mv.standing} y2=${obj.y2}`;
    }
  }
  // jump with button1
  if (ok) {
    const restY = obj.y;
    rt.input.down.add(16);
    tick(rt);
    rt.input.down.delete(16);
    if (mv.gravity !== -60) { ok = false; detail = `jump gravity=${mv.gravity}`; }
    if (ok) {
      for (let i = 0; i < 5; i++) tick(rt);
      if (!(obj.y < restY - 10)) { ok = false; detail = `did not rise: y=${obj.y} rest=${restY}`; }
      if (ok && mv.standing) { ok = false; detail = 'still standing mid-jump'; }
    }
    // falls back down and lands again
    if (ok) {
      let relanded = false;
      for (let i = 0; i < 200; i++) {
        tick(rt);
        if (mv.standing) { relanded = true; break; }
      }
      if (!relanded || Math.abs(obj.y2 - 300) > 1) {
        ok = false;
        detail = `did not reland: standing=${mv.standing} y2=${obj.y2}`;
      }
    }
  }
  report('(d) platform with backdrop->Stop event lands on platform obstacle, jumps',
    ok, detail);
}

{
  const { rt, obj } = platformScene(backdropEvent(null));
  let stood = false;
  for (let i = 0; i < 200; i++) {
    tick(rt);
    if (obj.movement.standing) stood = true;
  }
  report('(d2) platform without backdrop event falls through the floor',
    !stood && obj.y1 > 320, `standing seen=${stood} y1=${obj.y1}`);
}

// (d3) An active in a pit whose collision event does not stop the object is
// no ground (measured on the original, 3D South Park Platformer frame 4:
// "Kyle collides with Active object 2 -> set speed 20": Kyle falls through
// and leaves the playfield at the bottom). With Stop in the event it carries.
for (const stops of [false, true]) {
  let lava = null;
  const events = {
    hasBackgroundCollision: () => true,
    notifyCollision(a, b) {
      if (b.objectType <= 1 || stops) STOP(a);
      return true;
    },
    getCollisionInstances: (inst) => (lava && inst !== lava ? [lava] : null),
    isStopPair: () => stops,
  };
  const rt = makeRt(events);
  makeBackdrop(rt, 0, 300, 100, 20, 2); // floor ends at x=100
  lava = makeActive(rt, 100, 306, 200, 16, { type: 0, player: 0, data: {} });
  const obj = makeActive(rt, 60, 280, 16, 16, {
    type: 9, player: 1, movingAtStart: 1, directionAtStart: 1 << 0,
    data: { speed: 30, acceleration: 50, deceleration: 50, control: 2, gravity: 30, jumpStrength: 60 },
  });
  for (let i = 0; i < 30; i++) tick(rt);
  const onFloor = obj.movement.standing && Math.abs(obj.y2 - 300) <= 1;
  rt.input.down.add(39);
  let maxY2 = 0;
  for (let i = 0; i < 120 && obj.x1 < 280; i++) { tick(rt); maxY2 = Math.max(maxY2, obj.y2); }
  rt.input.down.delete(39);
  if (stops) {
    report('(d3) platform object stands on an active whose collision event stops it',
      onFloor && obj.movement.standing && Math.abs(obj.y2 - 306) <= 1 && obj.x1 > 110,
      `onFloor=${onFloor} standing=${obj.movement.standing} y2=${obj.y2} x1=${obj.x1}`);
  } else {
    report('(d3) platform object falls through an active whose collision event does not stop it',
      onFloor && maxY2 > 340, `onFloor=${onFloor} maxY2=${maxY2} x1=${obj.x1}`);
  }
}

// --- (e) bonus: pixel-accurate fine collision --------------------------------

{
  const rt = makeRt();
  const { collidesInstances } = await import('../src/runtime/collision.js');
  // two 8x8 images: alpha only in the top-left / bottom-right 4x4 quadrant
  const makeImage = (handle, quadX, quadY) => {
    const rgba = new Uint8ClampedArray(8 * 8 * 4);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        rgba[((quadY + y) * 8 + (quadX + x)) * 4 + 3] = 255;
      }
    }
    rt.game.images.set(handle, {
      width: 8, height: 8, hotspotX: 0, hotspotY: 0, actionX: 0, actionY: 0, rgba,
    });
  };
  makeImage(1, 0, 0); // top-left quadrant solid
  makeImage(2, 4, 4); // bottom-right quadrant solid
  const dir = (h) => ({ frames: [h], repeat: 0, backTo: 0, minSpeed: 0, maxSpeed: 0 });
  const makeMasked = (handle, x, y) => {
    const item = {
      handle: nextHandle++,
      objectType: 2,
      properties: {
        width: 8, height: 8,
        animations: new Map([[0, { directions: [dir(handle)] }]]),
      },
    };
    const inst = new Instance(rt, item, x, y);
    rt.frameState.instances.push(inst);
    return inst;
  };
  const a = makeMasked(1, 100, 100); // solid pixels at 100..104
  const b = makeMasked(2, 100, 100); // solid pixels at 104..108
  const separate = !collidesInstances(a, b); // boxes overlap, masks do not
  b.setPosition(97, 97); // b's solid quadrant now overlaps a's
  const touching = collidesInstances(a, b);
  report('(e) fine collision uses image alpha masks', separate && touching,
    `separate=${separate} touching=${touching}`);
}

// --- (f) rules measured on the originals under Wine (blits per tick) --------

// (f1) ball: 32 directions from the 1/256 table, position = whole part of
// a carried 16.16 sum (three games; e.g. direction 26 at speed 20 for 80
// ticks, direction 21 at speed 11 for 105 ticks). Expected values are the
// table sums; the exact cosine is 1-2 px off after 100 ticks.
{
  const COS = [256, 251, 236, 212, 181, 142, 97, 49, 0, -49, -97, -142, -181, -212, -236, -251, -256,
    -251, -236, -212, -181, -142, -97, -49, 0, 49, 97, 142, 181, 212, 236, 251];
  let ok = true;
  let detail = '';
  for (const [dir, speed] of [[2, 50], [6, 20], [13, 50], [19, 14], [21, 11], [26, 20], [29, 50]]) {
    const rt = makeRt(backdropEvent(null));
    const obj = makeActive(rt, 1000, 1000, 16, 16, {
      type: 4, player: 0, movingAtStart: 1, directionAtStart: 1 << dir,
      data: { speed, randomizer: 0, angles: 2, security: 0, deceleration: 0 },
    });
    for (let n = 1; n <= 100 && ok; n++) {
      tick(rt);
      const wx = 1000 + Math.floor((n * speed * 32 * COS[dir]) / 65536);
      const wy = 1000 + Math.floor((n * speed * 32 * COS[(dir + 8) % 32]) / 65536);
      if (obj.x !== wx || obj.y !== wy) {
        ok = false;
        detail = `direction ${dir} speed ${speed} tick ${n}: ${obj.x},${obj.y} != ${wx},${wy}`;
      }
    }
  }
  report('(f1) ball steps with the 1/256 direction table, position rounded down', ok, detail);
}

// (f2) race car: whole part of the speed, position rounded down (South Park
// Pro-Racing, acceleration 31, top speed 46: steps per tick forward and,
// after a stop, in reverse)
{
  const FORWARD = [0, 0, 0, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 3, 4, 4, 5, 4, 4,
    5, 5, 5, 5, 6, 5, 6, 6, 5, 6, 6, 6, 5, 6];
  const REVERSE = [-1, 0, 0, -1, -1, 0, -2, -1, -1, -2, -2, -1, -3, -2, -2, -3, -3, -2, -3, -4, -3,
    -4, -3, -4, -4, -4, -5, -4, -5, -5, -5, -5, -6, -5, -6, -5, -6, -6, -6, -5];
  const run = (key, want) => {
    const rt = makeRt(backdropEvent(null));
    const obj = makeActive(rt, 1000, 1000, 16, 16, {
      type: 2, player: 1, movingAtStart: 1, directionAtStart: 1 << 0,
      data: { speed: 46, acceleration: 31, deceleration: 42, rotationSpeed: 25, bounceFactor: 50, angles: 3, reverseEnabled: 1 },
    });
    rt.input.down.add(key);
    const got = [];
    let prev = obj.x;
    for (let i = 0; i < want.length; i++) { tick(rt); got.push(obj.x - prev); prev = obj.x; }
    return got.join(' ') === want.join(' ') ? '' : got.join(' ');
  };
  const f = run(38, FORWARD);
  const r = run(40, REVERSE);
  report('(f2) race car steps by the whole part of the speed, position rounded down', !f && !r,
    f ? `forward ${f}` : r ? `reverse ${r}` : '');
}

// (f3) platform: step along the nearest of the 32 directions with a whole
// speed (Cartman Armageddon: speed 50, acceleration 50, gravity 31, jump
// 100). Jump on the spot: y steps of the first 7 ticks. Jump 13 ticks into
// speeding up to the left, with "fire 1 pressed -> Bounce": one tick at
// rest, then the 17 measured steps in x and y (the carried fractions of
// the measured run are those that fit all 17 ticks).
{
  const scene = () => {
    const rt = makeRt(backdropEvent(STOP));
    makeBackdrop(rt, 0, 700, 1024, 20, 1);
    const obj = makeActive(rt, 500, 684, 16, 16, {
      type: 9, player: 1, movingAtStart: 1, directionAtStart: 1 << 0,
      data: { speed: 50, acceleration: 50, deceleration: 50, control: 2, gravity: 31, jumpStrength: 100 },
    });
    for (let i = 0; i < 5; i++) tick(rt);
    return { rt, obj };
  };
  let detail = '';
  {
    const { rt, obj } = scene();
    rt.input.down.add(16);
    tick(rt);
    const got = [];
    let prev = obj.y;
    for (let i = 0; i < 7; i++) { tick(rt); got.push(obj.y - prev); prev = obj.y; }
    if (got.join(' ') !== '-12 -12 -11 -10 -10 -10 -9') detail = `on the spot: ${got.join(' ')}`;
  }
  if (!detail) {
    const { rt, obj } = scene();
    rt.input.down.add(37);
    for (let i = 0; i < 13; i++) tick(rt);
    rt.input.down.add(16);
    tick(rt);                 // movement sees the key ...
    obj.movement.bounce();    // ... then the event of the key press
    let prev = obj.y;
    tick(rt);
    const rest = obj.y - prev;
    obj.movement.fracX = 0.6875;
    obj.movement.fracY = 0.75;
    const x0 = obj.x;
    const dy = [];
    const dx = [];
    for (let i = 0; i < 17; i++) { tick(rt); dy.push(obj.y - prev); prev = obj.y; dx.push(obj.x - x0); }
    const wantY = '-12 -11 -11 -11 -10 -9 -10 -8 -8 -8 -7 -6 -6 -5 -6 -4 -4';
    const wantX = [0, 0, -2, -4, -6, -8, -12, -15, -18, -23, -28, -33, -38, -43, -49, -56, -62];
    if (rest !== 0) detail = `tick after the bounce: y ${rest}`;
    else if (dy.join(' ') !== wantY) detail = `running jump y: ${dy.join(' ')}`;
    else if (dx.join(' ') !== wantX.join(' ')) detail = `running jump x: ${dx.join(' ')}`;
  }
  report('(f3) platform steps along the nearest of 32 directions with a whole speed', !detail, detail);
}

// (g) platform bumping into things in the air, with the arrow key held all the
// time (numbers from the original under Wine, Cartman Armageddon)
{
  const def = { type: 9, player: 1, directionAtStart: 1, data: { speed: 50, acceleration: 50, deceleration: 50, control: 2, gravity: 31, jumpStrength: 100 } };
  const run = (walls, x, y, keysAt, ticks) => {
    const rt = makeRt(backdropEvent(STOP));
    rt.frameRate = 60;
    makeBackdrop(rt, -1000, 674, 4000, 32, 1);
    for (const w of walls) makeBackdrop(rt, ...w, 1);
    const p = makeActive(rt, x, y, 32, 32, def);
    for (let i = 0; i < 5; i++) tick(rt);
    const out = [];
    for (let i = 0; i < ticks; i++) {
      rt.input.down.clear();
      for (const k of keysAt(i)) rt.input.down.add(k);
      const a = [p.x, p.y];
      tick(rt);
      out.push([p.x - a[0], p.y - a[1]]);
    }
    return { out, p };
  };
  const RIGHT = 39; const LEFT = 37; const JUMP = 16;
  // ceiling 81 px above the figure
  const c = run([[300, 400, 600, 161]], 400, 642, (i) => (i < 3 ? [RIGHT, JUMP] : [RIGHT]), 48);
  const up = c.out.findIndex((d) => d[1] < 0);
  const fall = c.out.findIndex((d) => d[1] > 0);
  const rise = c.out.slice(0, fall).reduce((n, d) => n + d[1], 0);
  const drop = c.out.slice(fall);
  const air = drop.slice(0, 17);
  report('(g1) ceiling: the figure hangs until the jump speed is used up, then falls straight down',
    rise === -81 && fall - up >= 26 && fall - up <= 28 && air.every((d) => d[0] === 0) && drop.some((d) => d[0] > 0),
    `rise=${rise} ticks=${fall - up}`);
  // wall 50 px high right beside the figure
  const w = run([[533, 624, 200, 50]], 501, 642, (i) => (i < 3 ? [RIGHT, JUMP] : [RIGHT]), 48);
  const top = Math.min(...w.out.reduce((l, d) => [...l, (l.at(-1) ?? 0) + d[1]], []));
  report('(g2) wall: a jump goes up along it to full height, without sideways movement until the landing',
    top < -130 && w.out.every((d) => d[0] === 0), `top=${top}`);
  // falling with the key held against a wall on the left
  const f = run([[300, 200, 200, 474]], 501, 300, () => [LEFT], 30);
  const still = f.out.slice(8, 26).filter((d) => d[0] === 0 && d[1] === 0).length;
  report('(g3) falling against a wall: about every third tick is lost', still >= 5 && still <= 7, `lost=${still}/18`);
}

// (h) paths of the runtimes before Fusion 2: position per tick, recorded from
// the originals under Wine, straight steps of the given lengths (negative: to
// the left)
{
  const run = (kind, steps, from, n) => {
    const rt = makeRt(null);
    rt.game.isOld = kind;
    const p = makeActive(rt, 0, 0, 8, 8, { type: 5, player: 1, directionAtStart: 1, data: {
      minimumSpeed: 50, maximumSpeed: 50, loop: 0, repositionAtEnd: 0, reverseAtEnd: 0,
      steps: steps.map(([speed, l]) => ({ speed, direction: l < 0 ? 16 : 0, destinationX: l, destinationY: 0, cosinus: Math.sign(l), sinus: 0, length: Math.abs(l), pause: 0, name: null })),
    } });
    const xs = [];
    for (let i = 0; i < 400; i++) { tick(rt); xs.push(p.x); }
    const at = xs.indexOf(from);
    return xs.slice(at, at + n).join(' ');
  };
  const rep = (speed, length, n) => Array.from({ length: n }, () => [speed, length]);
  const cases = [
    ['50: 72 x 5 px', rep(50, 5, 72), '80 86 94 100 106 114 120 126 134 140'],
    ['50: 18 x 20 px', rep(50, 20, 18), '81 87 94 106 112 118 127 133 139 147 153 159 169 175 181 187 194 206'],
    ['50: 14 x 25 px', rep(50, 25, 14), '75 81 87 93 100 106 112 118 125'],
    ['50: 72 x 4 px', rep(50, 4, 72), '72 79 84 91 96 103 108'],
    ['40: 16 x 22 px', rep(40, 22, 16), '60 65 71 76 81 86 91 96 101 106 111 116 121 126 131 137'],
    ['speed changes', [[40, 63], [64, 62], [40, 61], [64, 63], [24, 61], [64, 50]], '60 67 75 83 91 99 107 115 123 132 137'],
    ['40 and 20 in turn', [[40, 30], [20, 30], [40, 31], [20, 31], [40, 32], [20, 32], [40, 33], [20, 33]],
      '15 20 25 30 32 35 37 40 42 45 47 50 52 55 57 60 65 70 75 80 85 90 93 95 98 100 103 105 108 110', 'cnc'],
    ['48 and 24 in turn', [[48, 30], [24, 30], [48, 31], [24, 31], [48, 32], [24, 32]],
      '18 24 30 33 36 39 42 45 48 51 54 57 60 66 72 78 84 90 94 97 100 103 106 109 112 115 118 121 125 131', 'cnc'],
    ['65: 600 px', [[65, 600]], '50 67 84 101 118 134 151 168 185 202 219 236 253 269 286 303 320 337 354 371 388 404 421 438', 'cnc'],
    ['100: 600 px', [[100, 600]], '49 65 82 98 114 131 147 164 180 197 213 229 246 262 279 295 311 328 344 361 377 394 410 426', 'cnc'],
    ['80: 25 to 37 px', [[80, 25], [80, 26], [80, 27], [80, 28], [80, 29], [80, 30], [80, 31], [80, 32], [80, 33], [80, 34], [80, 35], [80, 36], [80, 37]],
      '68 93 113 130 142 159 169 186 211 228 244 261 277 294 312 329 347 364 380 397 403', 'cnc'],
    ['100: 25 to 40 px', [[100, 25], [100, 26], [100, 27], [100, 28], [100, 29], [100, 30], [100, 31], [100, 32], [100, 33], [100, 34], [100, 35], [100, 36], [100, 37], [100, 38], [100, 39], [100, 40]],
      '60 76 96 124 150 168 185 211 227 249 273 290 304 320 348 365 387 403 420 436 450 467 489 505 520', 'cnc'],
    ['72: 101 to 105 px', [[72, 101], [72, 102], [72, 103], [72, 104], [72, 105]],
      '50 67 84 101 117 134 151 168 185 202 218 235 252 269 286 303 317 334 351 368 385 402 418 435 452 469 486 503 515', 'cnc'],
    ['50: 2, 3, 4 and 5 px', [[50, 2], [50, 2], [50, 2], [50, 2], [50, 3], [50, 3], [50, 3], [50, 3], [50, 4], [50, 4], [50, 4], [50, 4], [50, 4]],
      '14 20 27 32 39 40', 'cnc'],
    ['25: 29 to 47 px', [[25, 41], [25, 37], [25, 33], [25, 29], [25, 47]],
      '9 12 15 18 21 25 28 31 34 37 40 42 45 48 51 54 57 61 64 67 70 73 76 78 81 84 87 90 93 97 100 103 106 109 111 114', 'cnc'],
    ['40: to and fro', [[64, 100], ...Array.from({ length: 20 }, (_, i) => [40, i % 2 ? -11 - i : 11 + i])],
      '105 110 106 101 102 107 112 107 102 99 104 109 112 107 102 97 102 107 112 111 106 101 96 101 106 111 114 109 104 99 96 101 106 111 116 111 106 101 96 97', 'mmf1'],
  ];
  for (const [name, steps, want, kind = 'knp'] of cases) {
    const w = want.split(' ');
    const got = run(kind, steps, +w[0], w.length);
    report(`(h) ${kind} path ${name}`, got === want, got === want ? '' : got);
  }

  // slanting steps, some to the left: positions inside a step are rounded
  // down, not towards zero (the first path of the frame, one snowflake)
  const rt = makeRt(null);
  rt.game.isOld = 'cnc';
  const steps = [[23, 28, 32, 29, 12140, 11002, 43], [23, 23, 0, 30, 0, 16384, 30], [23, 19, -31, 21, -13564, 9188, 37],
    [23, 21, -8, 18, -6654, 14971, 19], [23, 29, 44, 23, 14519, 7589, 49]];
  const p = makeActive(rt, 60, 60, 8, 8, { type: 5, player: 1, directionAtStart: 1, data: {
    minimumSpeed: 23, maximumSpeed: 23, loop: 0, repositionAtEnd: 0, reverseAtEnd: 0,
    steps: steps.map(([speed, direction, x, y, cos, sin, length]) => ({ speed, direction, destinationX: x, destinationY: y, cosinus: cos / 16384, sinus: sin / 16384, length, pause: 0, name: null })),
  } });
  const want = '61,61 63,63 65,65 68,67 70,69 72,71 74,73 77,75 78,76 80,78 82,80 85,82 87,84 89,86 92,92 92,95 92,98 92,101 92,104 92,107 92,109 92,112 92,115 92,118 91,119 88,121 86,122 83,124 81,126 78,127 77,129 74,130 72,132 69,134 67,135 64,137 62,139 60,140 59,142 58,145 57,148 56,150 54,153 53,156 53,158 56,159 59,161 61,162';
  const got = [];
  for (let i = 0; i < 48; i++) { tick(rt); got.push(`${p.x},${p.y}`); }
  report('(h) cnc path with slanting steps', got.join(' ') === want, got.join(' '));
}

// (i) a fraction in the position (set by an event) plus the one carried by
// the movement: the target lies a pixel against the step; used to loop forever
{
  const rt = makeRt(null);
  const p = makeActive(rt, 100, 100, 8, 8, { type: 5, player: 1, directionAtStart: 1, data: {
    minimumSpeed: 1, maximumSpeed: 1, loop: 0, repositionAtEnd: 0, reverseAtEnd: 0, steps: [] } });
  const m = p.movement;
  const calls = m.handleCollisions;
  let n = 0;
  m.handleCollisions = function (...a) { if (++n > 1000) throw new Error('endless'); return calls.apply(this, a); };
  let got;
  try {
    p.setPosition(100.9, 100.9); m.fracX = m.fracY = 0.9;
    m.moveObject(-0.7, -0.7);
    got = `${p.x},${p.y}`;
  } catch (e) { got = e.message; }
  report('(i) step against its own direction ends', got === '101,101', got);
}

// -----------------------------------------------------------------------------

const failed = results.filter((r) => !r).length;
console.log(failed === 0 ? `\nAll ${results.length} scenarios passed.`
  : `\n${failed}/${results.length} scenarios FAILED.`);
process.exit(failed === 0 ? 0 : 1);
