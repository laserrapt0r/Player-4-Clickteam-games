// Live state of the running frame: instance lists, creation/destruction,
// obstacle queries. Ports the relevant parts of anaconda's player Frame.

import { Instance, OBJ } from './instance.js';
import { telemetry } from './telemetry.js';
import { initExtensionInstance, extensionFor } from './extensions.js';
import { initSubApplication } from './subapp.js';

// object types the runtime can display/run (everything else is created as
// an inert instance and reported to telemetry)
const SUPPORTED_TYPES = new Set([
  OBJ.QUICKBACKDROP, OBJ.BACKDROP, OBJ.ACTIVE, OBJ.TEXT, OBJ.QUESTION,
  OBJ.SCORE, OBJ.LIVES, OBJ.COUNTER, OBJ.RTF, OBJ.SUBAPPLICATION,
]);
const TYPE_NAMES = {
  [OBJ.QUESTION]: 'Question', [OBJ.SUBAPPLICATION]: 'SubApplication',
};

// obstacle types (backdrop properties)
export const OBSTACLE = { NONE: 0, SOLID: 1, PLATFORM: 2, LADDER: 3, TRANSPARENT: 4 };

export class FrameState {
  constructor(rt, frame) {
    this.rt = rt;
    this.frame = frame;
    this.instances = [];            // draw/update order
    this.version = 0;               // bumped when instances/order change
    this.byHandle = new Map();      // objectInfo handle -> [instances]
    this.backdrops = [];            // static backdrop instances
    // what is drawn behind all objects, in frame order: the backdrops and
    // extensions with the "background" flag (KcBoxB, the background system
    // box: backdrops placed later cover it; seen on the original of Skyhammer)
    this.background = [];
    // changes of the Layer extension end with the frame
    for (const l of frame.layers || []) {
      delete l.shown; delete l.alpha;
      if (l.flags?.toHide) l.shown = false; // "visible at start" switched off (Lobotector: options)
    }
    rt.recolored = null;            // "Replace color" too
    // layers of Fusion 2 with a scroll coefficient of their own (parallax):
    // [xCoeff, yCoeff] per layer, null = scrolls with the playfield
    this.parallax = (frame.layers || []).map(({ flags: f, xCoeff, yCoeff }) => (
      (f?.xCoefficient && xCoeff !== 1) || (f?.yCoefficient && yCoeff !== 1)
        ? [f.xCoefficient ? xCoeff : 1, f.yCoefficient ? yCoeff : 1] : null));
    if (!this.parallax.some(Boolean)) this.parallax = null;
    this.width = frame.width;
    this.height = frame.height;
    this.startTime = 0;
    // Klik & Play draws text, question, score, lives and counter objects
    // behind every active object, whatever their place in the object list
    // (measured on the original: the Millennium Falcon of "hansolor", first
    // in the list, covers the title texts; the bricks of "colorz" hide the
    // "GAME OVER" placed over them until they are destroyed; an active moved
    // onto a counter or a score covers its digits). Such objects are kept in
    // front of the actives in `instances`, among themselves in creation order.
    this.systemBehind = rt.game?.isOld === 'knp';
  }

  // index in `instances` of the lowest object that is drawn like a sprite
  // (= number of text/counter objects kept below them in Klik & Play)
  spriteBase() {
    if (!this.systemBehind) return 0;
    const list = this.instances;
    let i = 0;
    while (i < list.length && list[i].objectType !== OBJ.ACTIVE) i++;
    return i;
  }

  populate() {
    const game = this.rt.game;
    for (const inst of this.frame.instances || []) {
      // objects attached to a parent (parentType != None) are created by it
      if (inst.parentType) continue;
      const item = game.frameItems.get(inst.objectInfo);
      if (!item) continue;
      // anaconda ObjectPlayer.initialize: "do not create at start"
      if (item.properties?.flags?.DoNotCreateAtStart) continue;
      this.createInstance(item, inst.x, inst.y, inst.layer, inst.instance);
    }
    // Flame lies in front of everything the frame places, but behind what
    // events create later, even at the start (Solar Rescue, Europa, stage 2)
    const late = this.instances?.filter((i) => i.extDef?.aboveFrameObjects);
    if (late?.length) this.instances = [...this.instances.filter((i) => !late.includes(i)), ...late];
  }

  createInstance(item, x, y, layer = 0, instanceNumber = 0) {
    const ext = item.objectType >= 32;
    if (!SUPPORTED_TYPES.has(item.objectType) && !(ext && extensionFor(this.rt.game, item.objectType))) {
      const t = item.objectType;
      if (t >= 32) {
        const ext = this.rt.game?.extensions?.[t - 32];
        telemetry.missingFeature('extension', ext?.name ?? `#${t - 32}`);
      } else {
        telemetry.missingFeature('objectType', TYPE_NAMES[t] ?? `Type${t}`);
      }
    }
    const instance = new Instance(this.rt, item, x, y, layer);
    instance.instanceNumber = instanceNumber;
    // anaconda ObjectPlayer.initialize: hidden unless "visible at start"
    const newFlags = item.properties?.newFlags;
    if (item.objectType > OBJ.BACKDROP && newFlags && !newFlags.VisibleAtStart) {
      instance.visible = false;
    }
    if (ext) initExtensionInstance(this.rt, instance);
    if (item.objectType === OBJ.SUBAPPLICATION) initSubApplication(this.rt, instance);
    instance.inBackground = item.objectType <= OBJ.BACKDROP || (ext && !!item.properties?.flags?.Background);
    if (instance.inBackground) this.background.push(instance);
    if (item.objectType <= OBJ.BACKDROP) {
      this.backdrops.push(instance);
    } else if (this.systemBehind && item.objectType !== OBJ.ACTIVE) {
      this.instances.splice(this.spriteBase(), 0, instance);
    } else {
      this.instances.push(instance);
    }
    let list = this.byHandle.get(item.handle);
    if (!list) { list = []; this.byHandle.set(item.handle, list); }
    list.push(instance);
    this.version++;
    if (item.objectType === OBJ.ACTIVE) this.rt.attachMovement(instance);
    // Erweiterungen mit eigener Bewegung (pdo: das Video fährt auf einem
    // Pfad von oberhalb des Spielfelds herein)
    else if (ext && instance.extDef && (item.properties?.movements?.[0]?.type ?? 0) !== 0) {
      instance.movementEnabled = true;
      this.rt.attachMovement(instance);
    // Fusion 2: texts, counters … can have a movement as well (Lobotector:
    // the lines of the menu glide in from above)
    } else if (!this.rt.game?.isOld && item.objectType > OBJ.ACTIVE && item.objectType < 32
        && (item.properties?.movements?.[0]?.type ?? 0) !== 0) {
      instance.movementEnabled = true;
      this.rt.attachMovement(instance);
    }
    return instance;
  }

  // "Follow the playfield" switched off (common flag 0x0800, the same bit in
  // every product from The Games Factory on): lives, score, status bars keep
  // their place in the window. Their coordinates are those of the playfield,
  // so they move with the window: the title of Ancient Sword, placed at 160
  // before the picture scrolls to 360, stays in the middle.
  //
  // Layers with a coefficient scroll by that part of the window's way. Their
  // objects and backdrops are moved by the rest, so that coordinates,
  // collisions and mouse keep meaning what is seen (Death from Above: sky
  // and sea in the distance, coefficient 0.5).
  scrolledTo(x, y) {
    const ox = this.seenX ?? 0, oy = this.seenY ?? 0;
    const dx = x - ox, dy = y - oy;
    if (!dx && !dy) return;
    this.seenX = x;
    this.seenY = y;
    const ways = this.parallax?.map((c) => c && [
      dx - (Math.trunc(x * c[0]) - Math.trunc(ox * c[0])),
      dy - (Math.trunc(y * c[1]) - Math.trunc(oy * c[1])),
    ]);
    for (const inst of this.instances) {
      if (inst.item?.properties?.flags?.ScrollingIndependant) inst.setPosition(inst.x + dx, inst.y + dy);
      else {
        const w = ways?.[inst.layer || 0];
        if (w && (w[0] || w[1])) inst.setPosition(inst.x + w[0], inst.y + w[1]);
      }
    }
    if (!ways) return;
    const obstacles = new Set(this.obstacles());
    let moved = false;
    for (const b of this.backdrops) {
      const w = ways[b.layer || 0];
      if (!w || (!w[0] && !w[1])) continue;
      b.setPosition(b.x + w[0], b.y + w[1]);
      moved ||= obstacles.has(b);
    }
    if (moved) this.invalidateObstacles();
  }

  destroyInstance(instance, immediate = false) {
    // a running disappearing animation ends with an immediate destroy
    if (instance.destroying === true || (instance.destroying && !immediate)) return;
    // If the object has a disappearing animation, play it first.
    // (active.pyx destroy: forced, single loop, restarted from frame 0)
    if (!immediate && instance.animations && instance.playOnce(4 /* DISAPPEARING */)) {
      instance.destroying = 'anim';
      return;
    }
    instance.destroying = true;
    this.remove(instance);
    try { instance.extDef?.destroy?.(instance, this.rt); } catch { /* noop */ }
    // event-interpreter hook (AllDestroyed conditions)
    this.rt.events?.notifyDestroyed?.(instance);
  }

  remove(instance) {
    const pull = (arr) => {
      const i = arr.indexOf(instance);
      if (i >= 0) arr.splice(i, 1);
    };
    pull(this.instances);
    pull(this.backdrops);
    if (instance.inBackground) pull(this.background);
    const list = this.byHandle.get(instance.handle);
    if (list) pull(list);
    this.version++;
  }

  getInstances(handle) {
    // qualifier?
    if ((handle & 32768) === 32768) {
      const q = this.rt.qualifiers?.get(handle & 2047) || [];
      const out = [];
      for (const h of q) out.push(...(this.byHandle.get(h) || []));
      return out;
    }
    return (this.byHandle.get(handle) || []).filter((i) => i.destroying !== true);
  }

  allActive() {
    return this.instances.filter((i) => !i.destroying);
  }

  // Solid obstacles for movement collision (backdrops marked solid +
  // actives flagged as obstacle).
  obstacles() {
    if (!this._obstacles) {
      this._obstacles = this.backdrops.filter((b) => {
        const t = b.item.properties?.obstacleType;
        return t === OBSTACLE.SOLID || t === OBSTACLE.PLATFORM || t === OBSTACLE.LADDER;
      });
    }
    return this._obstacles;
  }

  invalidateObstacles() { this._obstacles = null; }

  // The obstacles whose boxes can touch the given box (1 px of tolerance), in
  // list order. Obstacles stand still: a grid of 64 px cells finds them, so
  // that levels built of hundreds of tiles stay fast.
  obstaclesNear(x1, y1, x2, y2) {
    const all = this.obstacles();
    if (all.length <= 8) return all;
    let g = this._grid;
    if (g?.of !== all) {
      g = this._grid = { of: all, cells: new Map(), stamp: new Uint32Array(all.length), n: 0 };
      all.forEach((b, i) => {
        for (let cy = (b.y1 - 1) >> 6; cy <= (b.y2 + 1) >> 6; cy++) {
          for (let cx = (b.x1 - 1) >> 6; cx <= (b.x2 + 1) >> 6; cx++) {
            const k = cy * 65536 + cx;
            const c = g.cells.get(k);
            if (c) c.push(i); else g.cells.set(k, [i]);
          }
        }
      });
    }
    const cx1 = x1 >> 6, cx2 = x2 >> 6, cy1 = y1 >> 6, cy2 = y2 >> 6;
    if (!((cx2 - cx1 + 1) * (cy2 - cy1 + 1) <= 256)) return all; // huge box
    if (cx1 === cx2 && cy1 === cy2) { // one cell: already in list order
      return (g.cells.get(cy1 * 65536 + cx1) || []).map((i) => all[i]);
    }
    const n = ++g.n;
    const found = [];
    for (let cy = cy1; cy <= cy2; cy++) {
      for (let cx = cx1; cx <= cx2; cx++) {
        for (const i of g.cells.get(cy * 65536 + cx) || []) if (g.stamp[i] !== n) { g.stamp[i] = n; found.push(i); }
      }
    }
    return found.sort((a, b) => a - b).map((i) => all[i]);
  }

  // actives flagged as solid/platform obstacle, in draw order (cached per
  // instance-list version)
  obstacleActives() {
    if (this._obstacleActivesVersion !== this.version) {
      this._obstacleActivesVersion = this.version;
      this._obstacleActives = this.instances.filter((inst) => {
        const nf = inst.item.properties?.newFlags;
        return !!(nf && (nf.ObstacleSolid || nf.ObstaclePlatform));
      });
    }
    return this._obstacleActives;
  }
}
