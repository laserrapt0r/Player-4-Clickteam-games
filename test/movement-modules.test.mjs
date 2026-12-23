// Movements of the Fusion 2 modules (movements/extension.js), the Movement
// Controller (ext-data.js) and objects far off the screen (offstage.js)
// against the original. Run with:
//   node test/movement-modules.test.mjs
//
// The paths were written by test programs in the original under Wine
// (tools/wine/messprogramm.mjs): the position every 6th tick. No game file
// is needed here. Around objects with a wall the event "collides with the
// background -> Bounce" is active.

import { Instance } from '../src/runtime/instance.js';
import { createMovement } from '../src/runtime/movements/index.js';
import { DATA_EXTENSIONS } from '../src/runtime/ext-data.js';
import { offstage } from '../src/runtime/offstage.js';

// actions: [tick, number of the object's action or 'c' + number of the
// Movement Controller's, arguments …]
const PATHS = [
  { name: 'c1.1', module: 'pinball.mvx', fields: [30, 0, 10, 1, 1], at: [100, 300], actions: [[10, '6', 70], [25, '6', 0], [35, '6', 20]], tolerance: 1,
    path: '102,300 120,302 146,311 185,329 225,350 231,356 231,362 231,377 231,395 231,417' },
  { name: 'c2.1', module: 'pinball.mvx', fields: [30, 0, 10, 1, 1], at: [100, 300], actions: [[10, '4'], [20, '5'], [30, '10']], tolerance: 1,
    path: '102,300 120,302 132,306 132,306 144,312 162,323 144,312 127,305 109,302 91,302' },
  { name: 'c3.0', module: 'pinball.mvx', fields: [30, 0, 0, 1, 1], at: [100, 100], actions: [[10, '47', 50], [25, '43', 30], [40, '7', 15]], tolerance: 1,
    path: '103,100 121,100 138,101 156,118 174,152 192,204 209,271 226,355 242,454 258,569' },
  { name: 'c4.0', module: 'pinball.mvx', fields: [30, 0, 0, 1, 1], at: [100, 100], actions: [[10, '23', 8], [25, '2', 500], [35, '3', 400], [45, '23', 16]], tolerance: 1,
    path: '103,100 121,100 132,94 132,76 132,58 499,40 499,397 499,379 490,369 472,369' },
  { name: 'd1.1', module: 'pinball.mvx', fields: [40, 0, 0, 1048576, 1], at: [500, 200], wall: [305, 305], tolerance: 2,
    path: '497,202 480,219 463,236 446,253 429,270 412,287 394,274 377,257 360,240 343,223 326,206 310,190 293,173 276,156' },
  { name: 'd2.2', module: 'pinball.mvx', fields: [40, 0, 0, 8, 1], at: [200, 400], wall: [304, 304], tolerance: 2,
    path: '203,397 223,384 243,371 263,357 283,344 274,330 254,316 234,303 214,290 194,276 174,263 154,250 135,236 115,223' },
  { name: 'd3.0', module: 'pinball.mvx', fields: [30, 0, 10, 1, 1], at: [350, 200], wall: [309, 309], tolerance: 4,
    path: '352,200 370,202 388,209 406,219 424,232 442,249 460,270 476,292 492,267 509,246 526,229 543,215 560,205 577,199' },
  { name: 'd3.1', module: 'pinball.mvx', fields: [30, 0, 10, 268435456, 1], at: [450, 200], wall: [305, 305], tolerance: 4,
    path: '452,202 464,217 477,236 490,259 503,285 513,266 524,242 535,222 546,205 557,192 568,182 579,176 590,174 601,175' },
  { name: 'd3.4', module: 'pinball.mvx', fields: [40, 10, 20, 4096, 1], at: [700, 200], wall: [311, 311], tolerance: 4,
    path: '697,197 680,186 664,182 649,185 635,196 621,213 607,236 594,266 581,287 570,254 560,229 551,211 541,202 533,200' },
  { name: 'g1.0', module: 'clickteam-vector.mvx', fields: [1, 100, 0, 0, 0], at: [100, 50], tolerance: 1,
    path: '101,50 107,50 113,50 119,50 125,50 131,50 137,50 143,50 149,50 155,50 161,50 167,50 173,50 179,50' },
  { name: 'g1.6', module: 'clickteam-vector.mvx', fields: [1, 1000, 30, 500, 200], at: [200, 300], tolerance: 1,
    path: '209,295 259,265 308,237 356,208 401,181 445,153 487,127 528,101 567,76 604,51 639,27 673,4 705,-18 736,-40' },
  { name: 'g2.1', module: 'clickteam-simple_ellipse.mvx', fields: [400, 300, 100, 50, 45, 1, 100, 0], at: [10, 10], tolerance: 1,
    path: '470,264 454,258 435,253 415,250 394,250 374,251 354,255 337,261 322,268 310,277' },
  { name: 'g2.5', module: 'clickteam-simple_ellipse.mvx', fields: [400, 300, 50, 100, 90, 1, 60, 30], at: [10, 10], tolerance: 1,
    path: '350,213 344,217 340,222 337,228 335,236 334,244 333,253 334,264 336,274 339,285' },
  { name: 'k4.0', module: 'clickteam-simple_ellipse.mvx', fields: [400, 300, 100, 50, 0, 1, 100, 0], at: [10, 10], actions: [[10, '6', 200], [20, '23', 8], [40, '4'], [50, '5'], [60, '10'], [70, '2', 300], [75, '3', 200]], tolerance: 1,
    path: '500,300 497,289 489,278 464,261 427,251 386,250 347,257 325,266 325,266 310,278 300,298 304,284 308,266 342,195 383,191' },
  { name: 'h2.0', module: 'clickteam-vector.mvx', fields: [1, 200, 0, 0, 270], at: [200, 300], actions: [[1, 'c74', 'self'], [5, 'c51', 500, 500], [25, 'c52', 'other'], [45, 'c55', 'other', 10], [50, 'c55', 'other', 10], [55, 'c55', 'other', 90], [65, 'c55', 'other', -10], [70, 'c65', 180]], tolerance: 1,
    path: '202,300 214,301 223,308 233,315 243,322 251,315 257,305 264,295 271,285 278,275 285,266 292,256 301,248 309,239 318,231' },
  { name: 'h1.0', module: 'clickteam-vector.mvx', fields: [1, 200, 0, 0, 270], at: [200, 300], actions: [[1, 'c74', 'self'], [5, 'c50', 90], [15, 'c56', 500], [25, 'c63', 250], [35, 'c62', 400], [45, 'c50', 200], [55, 'c64', 800], [56, 'c65', 90], [75, 'c63', 0]], tolerance: 3,
    path: '202,300 212,298 212,286 212,265 212,235 212,218 212,203 212,188 205,183 191,188 177,192 162,193 148,192 141,190 141,189' },
  { name: 'h3.0', module: 'clickteam-circular.mvx', fields: [320, 240, 0, 180, 0, 640, 1, 0, 180, 35], at: [400, 300], actions: [[1, 'c74', 'self'], [2, 'c0', 400], [2, 'c1', 300]], tolerance: 1,
    path: '320,240 396,301 393,305 394,311 398,316 406,319 416,319 425,314 433,304 436,290 433,275 424,260 409,250 389,246 368,250 349,262 334,283 329,308 333,336 349,361 374,379 405,388 439,383 470,366 493,337' },
  { name: 'k2.0', module: 'spaceship.mvx', fields: [0, 10, 20, 0, 0, 20, 16777216, 0, 0, 0], at: [200, 200], actions: [[10, '6', 50], [20, '23', 8], [30, '6', 30], [40, '4'], [50, '5'], [60, '10'], [70, '2', 500], [75, '3', 400]], tolerance: 1,
    path: '201,200 213,200 231,200 261,201 271,181 271,152 271,134 271,123 271,123 271,111 271,95 271,111 500,128 500,409 500,427' },
];

const results = [];
function report(name, pass, detail = '') {
  results.push(pass);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function makeRt(wall) {
  const backdrops = [];
  const rt = {
    frameRate: 50,
    windowSize: { width: 800, height: 600 },
    players: [],
    game: { header: { windowWidth: 800, windowHeight: 600 }, images: new Map() },
    input: { isDown: () => false, playerKeys: () => ({}) },
    events: {
      hasBackgroundCollision: () => !!wall,
      notifyCollision(a, b) { if (b.objectType === 1) a.movement.bounce(); },
      keepsAwake: () => false,
    },
    frameState: {
      width: 2000, height: 2000, instances: [], backdrops,
      obstacles: () => backdrops, obstaclesNear: () => backdrops,
    },
  };
  // (the wall of the measurement begins at 300, 300; the object there is not
  // a box: how deep it gets in depends on where its outline meets the wall)
  if (wall) backdrops.push(new Instance(rt, { handle: 99, objectType: 1, properties: { obstacleType: 1, collisionMode: 1, width: 800, height: 600, image: null } }, ...wall));
  return rt;
}

let handle = 1;
function makeObject(rt, x, y, movement = null, flags = {}) {
  const inst = new Instance(rt, { handle: handle++, objectType: 2, properties: { width: 32, height: 32, flags, movements: [movement] } }, x, y);
  inst.currentImage = () => ({ width: 32, height: 32, hotspotX: 16, hotspotY: 16 });
  inst.updateBoundingBox();
  rt.frameState.instances.push(inst);
  if (movement) { inst.movement = createMovement(rt, inst, movement); inst.movement.ready(); }
  return inst;
}

function moduleDef(name, fields) {
  const bytes = new Uint8Array(1 + 4 * fields.length);
  const view = new DataView(bytes.buffer);
  fields.forEach((v, i) => view.setInt32(1 + 4 * i, v, true));
  return { type: 14, player: 1, data: { name, bytes } };
}

const ACTIONS = {
  2: (o, x) => o.setPosition(x, o.y),
  3: (o, y) => o.setPosition(o.x, y),
  4: (o) => o.movement.stop(),
  5: (o) => o.movement.start(),
  6: (o, v) => o.movement.setSpeed(v),
  7: (o, v) => o.movement.setMaxSpeed(v),
  10: (o) => o.movement.reverse(),
  23: (o, v) => o.movement.setDirection(v),
  43: (o, v) => o.movement.setDeceleration(v),
  47: (o, v) => o.movement.setGravity(v),
};

for (const p of PATHS) {
  const rt = makeRt(p.wall);
  const self = makeObject(rt, ...p.at, moduleDef(p.module, p.fields));
  const other = makeObject(rt, 400, 100);
  const objects = { self, other };
  const controller = DATA_EXTENSIONS['clickteam-movement-controller'];
  const ctl = {};
  controller.create(ctl);
  const interp = { rt, expr: (e, i) => e.args[i], getInstances: (e, oi) => [objects[oi]] };
  let worst = 0; let at = -1;
  p.path.split(' ').forEach((s, i) => {
    const [x, y] = s.split(',').map(Number);
    for (let t = i ? 6 * i - 5 : 0; t <= 6 * i; t++) {
      self.movement.update();
      for (const [when, num, ...args] of p.actions || []) {
        if (when !== t) continue;
        if (num[0] === 'c') {
          controller.actions[num.slice(1)].executeInstance(interp, { args, params: args.map((a) => ({ value: { objectInfo: a } })) }, ctl);
        } else ACTIONS[num](self, ...args);
      }
    }
    const off = Math.max(Math.abs(self.x - x), Math.abs(self.y - y));
    if (off > worst) { worst = off; at = 6 * i; }
  });
  report(`${p.module} ${p.name} follows the original`, worst <= p.tolerance, `off by ${worst} px${worst ? ` at tick ${at}` : ''}`);
}

// --- InAndOut: comes from above, ends at its place
{
  const rt = makeRt(false);
  const o = makeObject(rt, 300, 144, moduleDef('inandout.mvx', [1, 270, 900, 3, 0, 0]));
  const start = o.y;
  for (let i = 0; i < 25; i++) o.movement.update();
  const half = o.y;
  for (let i = 0; i < 30; i++) o.movement.update();
  report('InAndOut glides from above the playfield to its place', start === -36 && half > 80 && half < 144 && o.y === 144 && o.movement.stopped, `${start} … ${half} … ${o.y}`);
}

// --- SpaceShip: keys
{
  const rt = makeRt(false);
  const down = new Set();
  rt.input = { isDown: (k) => down.has(k), playerKeys: () => ({ up: 1, left: 2, right: 3 }) };
  const o = makeObject(rt, 300, 300, moduleDef('spaceship.mvx', [150, 100, 0, 1, 0, 0, 1 << 24, 0, 0]));
  down.add(2);
  for (let i = 0; i < 8; i++) o.movement.update();
  down.delete(2); down.add(1);
  for (let i = 0; i < 10; i++) o.movement.update();
  // thrust 150/150 per tick: 1 + 2 + … + 10 = 55 tenths of a pixel
  report('SpaceShip turns with left and accelerates with up', o.direction === 8 && Math.abs(o.x - 300) <= 1 && Math.abs(o.y - 294.5) <= 1, `direction ${o.direction}, ${o.x},${o.y}`);
}

// --- far from the screen: window 800x600 in a frame of 2000x2000
{
  const rt = makeRt(false);
  const flags = { NeverKill: false, NeverSleep: false, ManualSleep: false };
  const state = (x, y, f = {}) => offstage(rt, makeObject(rt, x, y, null, { ...flags, ...f }));
  const list = [
    [state(880, 300), null], [state(890, 300), 'asleep'], [state(400, 630), null], [state(400, 640), 'asleep'],
    [state(-490, 300), null], [state(-500, 300), 'gone'], [state(400, -310), null], [state(400, -320), 'gone'],
    [state(890, 300, { NeverSleep: true }), 'asleep'], [state(890, 300, { ManualSleep: true, NeverSleep: true }), null],
    [state(-500, 300, { ManualSleep: true, NeverSleep: true }), null], [state(-500, 300, { NeverKill: true }), null],
  ];
  rt.events.keepsAwake = () => true;
  list.push([state(890, 300), null], [state(-500, 300), null]);
  report('objects far away sleep or go as measured', list.every(([a, b]) => a === b), list.map(([a]) => a ?? '-').join(' '));
}

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
