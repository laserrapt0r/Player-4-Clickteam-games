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
  OBJ.SCORE, OBJ.LIVES, OBJ.COUNTER, OBJ.SUBAPPLICATION,
]);
const TYPE_NAMES = {
  [OBJ.QUESTION]: 'Question', [OBJ.RTF]: 'RTF', [OBJ.SUBAPPLICATION]: 'SubApplication',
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
      this.createInstance(item, inst.x, inst.y, inst.layer);
    }
  }

  createInstance(item, x, y, layer = 0) {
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
    // anaconda ObjectPlayer.initialize: hidden unless "visible at start"
    const newFlags = item.properties?.newFlags;
    if (item.objectType > OBJ.BACKDROP && newFlags && !newFlags.VisibleAtStart) {
      instance.visible = false;
    }
    if (ext) initExtensionInstance(this.rt, instance);
    if (item.objectType === OBJ.SUBAPPLICATION) initSubApplication(this.rt, instance);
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
    }
    return instance;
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
