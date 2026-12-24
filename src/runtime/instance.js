// A live object instance on the playfield. Ports the semantics of
// anaconda's Instance + Active object player (animation state machine,
// direction handling, hotspot-based bounding box).

// Animation slot indices (KNP/MMF standard)
export const ANIM = {
  STOPPED: 0, WALKING: 1, RUNNING: 2, APPEARING: 3, DISAPPEARING: 4,
  BOUNCING: 5, SHOOTING: 6, JUMPING: 7, FALLING: 8, CLIMBING: 9,
  CROUCH_DOWN: 10, STAND_UP: 11,
};

export const OBJ = {
  QUICKBACKDROP: 0, BACKDROP: 1, ACTIVE: 2, TEXT: 3, QUESTION: 4,
  SCORE: 5, LIVES: 6, COUNTER: 7, RTF: 8, SUBAPPLICATION: 9,
};

// anaconda objects.pyx ANIMATION_ALTERNATIVES
const ANIM_ALTERNATIVES = {
  [ANIM.STOPPED]: [ANIM.APPEARING, ANIM.WALKING, ANIM.RUNNING],
  [ANIM.WALKING]: [ANIM.RUNNING],
  [ANIM.RUNNING]: [ANIM.WALKING],
  [ANIM.APPEARING]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.BOUNCING]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.SHOOTING]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.JUMPING]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.FALLING]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.CLIMBING]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.CROUCH_DOWN]: [ANIM.WALKING, ANIM.RUNNING],
  [ANIM.STAND_UP]: [ANIM.WALKING, ANIM.RUNNING],
};

let nextId = 1;

// "Replace color": the object's images with other colors, kept in the image
// bank under a name of their own (images of the bank have numbers)
function recoloredImage(game, handle, colors) {
  const key = `${handle}|${colors.map(([a, b]) => `${a}>${b}`).join('|')}`;
  if (game.images.has(key)) return key;
  const img = game.images.get(handle);
  if (!img?.rgba) return handle;
  const rgba = img.rgba.slice();
  const table = new Map(colors);
  for (let i = 0; i < rgba.length; i += 4) {
    const to = rgba[i + 3] ? table.get((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]) : undefined;
    if (to === undefined) continue;
    rgba[i] = to >> 16; rgba[i + 1] = (to >> 8) & 255; rgba[i + 2] = to & 255;
  }
  // (own properties only would lose the getters of lazily decoded images)
  game.images.set(key, {
    handle: key, width: img.width, height: img.height, hotspotX: img.hotspotX, hotspotY: img.hotspotY, actionX: img.actionX, actionY: img.actionY, rgba,
  });
  return key;
}

export class Instance {
  constructor(rt, item, x, y, layerIndex = 0) {
    this.id = nextId++;
    this.rt = rt;
    this.item = item;               // frameItem definition
    this.handle = item.handle;      // objectInfo handle
    this.objectType = item.objectType;
    this.x = x;
    this.y = y;
    this.layer = layerIndex;
    this.instanceNumber = 0; // see IsInstanceNumber; set for objects placed in the editor
    this.destroying = false;
    this.visible = true;
    // RGBA effect of Fusion 2.5 (0x1000): opacity in the top byte
    if (item.inkEffect & 0x1000 && item.blend !== undefined) this.alpha = item.blend;
    this.ink = null; // { effect, value } set by an action, replaces the object's
    // display transform/font overrides (render.js)
    this.angle = 0;
    this.scaleX = 1;
    this.scaleY = 1;
    this.mirrorX = false;
    this.mirrorY = false;
    this.font = null;

    // collision box (playfield coords)
    this.x1 = x; this.y1 = y; this.x2 = x; this.y2 = y;

    // alterables
    const p = item.properties || {};
    this.values = (p.values?.items ?? p.values ?? []).slice(); // Fusion 2.x: { items, flags }
    while (this.values.length < 26) this.values.push(0);
    this.strings = (p.strings?.items ?? p.strings ?? []).slice();
    while (this.strings.length < 10) this.strings.push('');
    const bits = p.values?.flags ?? 0;
    this.flags = Array.from({ length: 32 }, (_, i) => ((bits >>> i) & 1) === 1); // alterable flags

    // animation state (Active + others with animations)
    this.animations = p.animations || null;
    this.direction = 0;
    this.animIndex = -1;
    this.animForced = false;
    this.oldAnimIndex = 0;
    this.frameIndex = 0;
    this.frameForced = false;
    this.animCounter = 0;
    this.animSpeed = 0;
    this.speedForced = false;
    this.forcedSpeed = 0;
    this.animStopped = false;
    this.loopsLeft = -1;
    this.currentDir = null;         // resolved direction entry
    this.currentState = ANIM.WALKING;

    // counter/score/lives state
    if (this.objectType === OBJ.COUNTER) {
      this.counterValue = p.counter?.initial ?? 0;
      this.counterMin = p.counter?.minimum ?? 0;
      this.counterMax = p.counter?.maximum ?? 9999999;
    }

    // movement is attached by the runtime after construction
    this.movement = null;
    this.movementEnabled = this.objectType === OBJ.ACTIVE;

    // active.pyx created(): an appearing animation plays once (forced),
    // then the object falls back to its normal stopped/walking animation
    if (this.animations) {
      this.setAnimationIndex(ANIM.STOPPED, false, true);
      if (this.playOnce(ANIM.APPEARING)) this.oldAnimIndex = ANIM.STOPPED;
    }
    this.updateBoundingBox();
  }

  get currentImageHandle() {
    if (!this.currentDir || !this.currentDir.frames.length) return null;
    const handle = this.currentDir.frames[Math.min(this.frameIndex, this.currentDir.frames.length - 1)];
    const colors = this.rt?.recolored?.get(this.handle);
    return colors ? recoloredImage(this.rt.game, handle, colors) : handle;
  }

  currentImage() {
    const h = this.currentImageHandle;
    return h == null ? null : this.rt.game.images.get(h) || null;
  }

  // --- geometry ---

  setPosition(x, y) {
    // Log(0), overflowing powers: the original stores whole numbers, and the
    // processor turns infinity and NaN into the smallest one. An object
    // without a position would also never end a pixel-stepped move.
    this.x = Number.isFinite(x) ? x : -2147483648;
    this.y = Number.isFinite(y) ? y : -2147483648;
    this.updateBoundingBox();
  }

  updateBoundingBox() {
    const p = this.item.properties || {};
    if (this.objectType === OBJ.ACTIVE || this.animations) {
      const img = this.currentImage();
      if (img) {
        this.x1 = this.x - (img.hotspotX || 0);
        this.y1 = this.y - (img.hotspotY || 0);
        this.x2 = this.x1 + img.width;
        this.y2 = this.y1 + img.height;
        return;
      }
    }
    // (texts keep their size with the text)
    const w = this.ext?.width || p.width || p.text?.width || 32, h = this.ext?.height || p.height || p.text?.height || 32;
    this.x1 = this.x; this.y1 = this.y;
    this.x2 = this.x + w; this.y2 = this.y + h;
  }

  get width() { return this.x2 - this.x1; }
  get height() { return this.y2 - this.y1; }

  // action point (for shooting)
  actionPoint() {
    const img = this.currentImage();
    if (!img) return [this.x, this.y];
    return [
      this.x1 + (img.actionX ?? img.hotspotX ?? 0),
      this.y1 + (img.actionY ?? img.hotspotY ?? 0),
    ];
  }

  // --- animation state machine (port of active.pyx) ---

  animationAt(index) {
    if (!this.animations) return null;
    const get = (i) => (this.animations instanceof Map
      ? this.animations.get(i) : this.animations[i]);
    return get(index) || null;
  }

  // anaconda objects.pyx getClosestAnimation: missing slots map to an
  // alternative (ANIMATION_ALTERNATIVES), else to the first loaded one.
  // The requested index stays the logical animation (AnimationNumber,
  // AnimationFinished, "is playing"), like Clickteam's raAnimOn.
  resolveAnimation(index) {
    const own = this.animationAt(index);
    if (own) return own;
    for (const alt of ANIM_ALTERNATIVES[index] || []) {
      const a = this.animationAt(alt);
      if (a) return a;
    }
    return this.firstAnimation();
  }

  setAnimationIndex(index, force = false, initial = false) {
    if (!this.animations) return;
    if (!force) this.oldAnimIndex = index;
    if (this.animForced && !force) return;
    this.animForced = force;
    if (this.destroying) return;
    const anim = this.resolveAnimation(index);
    if (!anim) return;
    const sameData = anim === this.currentAnim;
    if (sameData && index === this.animIndex && !initial) return;
    this.animIndex = index;
    if (sameData && !initial) return; // same frames: keep playing
    this.currentAnim = anim;
    this.animFinished = false;
    this.loopsLeft = -1;
    this.applyDirection(this.direction, true);
    if (!this.animStopped && !this.frameForced && !initial) this.frameIndex = 0;
  }

  // one-shot animations (appearing at creation, disappearing on destroy):
  // restart from the first frame and end after a single loop
  playOnce(index) {
    if (!this.animationAt(index)) return false;
    this.setAnimationIndex(index, true, true);
    this.frameIndex = 0;
    this.animCounter = 0;
    this.animStopped = false;
    this.frameForced = false;
    this.loopsLeft = 0;
    this.oneShot = true;
    this.animFinished = false;
    this.updateBoundingBox();
    return true;
  }

  firstAnimation() {
    if (!this.animations) return null;
    const list = this.animations instanceof Map
      ? [...this.animations.values()] : Object.values(this.animations);
    return list.find((a) => a && a.directions?.some((d) => d?.frames?.length)) || null;
  }

  // pick the direction entry; loader is expected to have resolved
  // missing directions to the closest available one.
  applyDirection(direction, force = false) {
    direction = ((direction % 32) + 32) % 32;
    this.direction = direction;
    const anim = this.currentAnim;
    if (!anim) return;
    // a forced direction (ForceDirection action) keeps the displayed
    // direction while movements change the logical one
    const shown = this.directionForced ? this.forcedDirection : direction;
    let dir = anim.directions?.[shown];
    if (!dir || !dir.frames || !dir.frames.length) {
      dir = this.closestDirection(anim, shown);
    }
    if (!dir) return;
    if (dir !== this.currentDir) this.animFinished = false;
    this.currentDir = dir;
    this.backTo = dir.backTo || 0;
    if (this.oneShot) { /* keep the single loop */ }
    else if ((dir.repeat || 0) === 0) this.loopsLeft = -1;
    else if (this.loopsLeft === 0 || this.loopsLeft === -1) {
      this.loopsLeft = dir.repeat;
      this.animFinished = false; // direction change re-arms the loops
    }
    if (this.frameIndex >= dir.frames.length) this.frameIndex = 0;
    this.updateAnimSpeed();
    this.updateBoundingBox();
  }

  closestDirection(anim, direction) {
    const dirs = anim.directions || [];
    for (let delta = 0; delta <= 16; delta++) {
      for (const cand of [direction + delta, direction - delta]) {
        const d = dirs[((cand % 32) + 32) % 32];
        if (d && d.frames && d.frames.length) return d;
      }
    }
    return null;
  }

  setDirection(direction, force = true) {
    direction = ((Math.round(direction) % 32) + 32) % 32;
    if (this.directionForced && !force) { this.direction = direction; return; }
    if (!force && direction === this.direction) return;
    this.applyDirection(direction, force);
  }

  // anaconda active.pyx force_direction / restore_direction
  forceDirection(direction) {
    direction = ((Math.round(direction) % 32) + 32) % 32;
    if (!this.directionForced) this.oldDirection = this.direction;
    this.directionForced = false;
    this.setDirection(direction, true);
    this.forcedDirection = direction;
    this.directionForced = true;
  }

  restoreDirection() {
    if (!this.directionForced) return;
    this.directionForced = false;
    this.setDirection(this.oldDirection ?? this.direction, true);
  }

  // movement speed -> animation speed mapping (update_speed in active.pyx)
  updateAnimSpeed() {
    const dir = this.currentDir;
    if (!dir) return;
    let speed;
    if (this.speedForced) {
      speed = this.forcedSpeed;
    } else {
      const mv = this.movement;
      const movementSpeed = mv ? Math.floor(mv.speed) : 0;
      const delta = (dir.maxSpeed ?? 0) - (dir.minSpeed ?? 0);
      if (delta === 0) {
        speed = dir.minSpeed ?? 0;
      } else {
        // movement players expose live maxSpeed/minSpeed (movement system)
        // anaconda: min/max default to 0 (static movement, no movement), so
        // such objects animate at the middle of the direction's speed range
        const mvMax = mv?.maxSpeed ?? mv?.def?.maxSpeed ?? 0;
        const mvMin = mv?.minSpeed ?? mv?.def?.minSpeed ?? 0;
        const deltaSpeed = mvMax - mvMin;
        if (deltaSpeed === 0) {
          speed = Math.floor(delta / 2) + (dir.minSpeed ?? 0);
        } else {
          let v = Math.floor((delta * movementSpeed) / deltaSpeed) + (dir.minSpeed ?? 0);
          if (v > dir.maxSpeed) v = dir.maxSpeed;
          speed = v;
        }
      }
    }
    this.animSpeed = speed;
  }

  // called by movement when its speed changes (walking/stopped/running)
  updateWalking() {
    if (!this.animations || this.animForced) return;
    const mv = this.movement;
    const movementSpeed = this.speedForced ? this.forcedSpeed : (mv ? Math.floor(mv.speed) : 0);
    if (this.currentState === ANIM.WALKING && this.animIndex !== ANIM.APPEARING) {
      if (movementSpeed === 0) this.setAnimationIndex(ANIM.STOPPED);
      else if (movementSpeed >= 75) this.setAnimationIndex(ANIM.RUNNING);
      else this.setAnimationIndex(ANIM.WALKING);
    }
    this.updateAnimSpeed();
  }

  atLast() {
    return this.currentDir && this.frameIndex > this.currentDir.frames.length - 1;
  }

  atEnd() {
    if (this.loopsLeft === -1) return false;
    return this.atLast() && this.loopsLeft === 0;
  }

  updateAnimation(multiplier = 1) {
    if (this.animStopped || this.frameForced || !this.currentDir) return;
    // a finished (non-looping) animation rests on its last frame until
    // another animation/direction is chosen; AnimationFinished fires once
    if (this.animFinished) return;
    this.animCounter += Math.floor(this.animSpeed * multiplier);
    while (this.animCounter > 100) {
      this.animCounter -= 100;
      if (this.atEnd()) continue;
      this.frameIndex += 1;
      if (this.atLast()) {
        if (this.loopsLeft > 0) this.loopsLeft -= 1;
        if (!this.atEnd()) {
          this.frameIndex = this.backTo;
        } else {
          this.frameIndex -= 1;
          const anim = this.currentAnim;
          this.animationEnded();
          if (this.currentAnim === anim && this.loopsLeft === 0 && !this.oneShot) {
            this.animFinished = true;
            this.animCounter = 0;
            break;
          }
        }
      }
      this.updateBoundingBox();
    }
  }

  // Appearing and Disappearing are the only animations: the object comes and
  // goes by itself (the birds in the title of Ancient Sword), like one that
  // has nothing but Disappearing
  onlyAppears() {
    let gone = false;
    for (const [index, anim] of this.animations) {
      if (!anim?.directions?.some((d) => d?.frames?.length)) continue;
      if (index === ANIM.DISAPPEARING) gone = true;
      else if (index !== ANIM.APPEARING) return false;
    }
    return gone;
  }

  animationEnded() {
    const wasForced = this.animForced;
    this.animForced = false;
    this.oneShot = false;
    this.rt.events?.notifyAnimationFinished(this, this.animIndex);
    if (this.animIndex === ANIM.DISAPPEARING) {
      this.rt.frameState.destroyInstance(this, true);
    } else if (!this.destroying && this.animIndex === ANIM.APPEARING && this.onlyAppears()) {
      this.rt.frameState.destroyInstance(this); // with its disappearing animation
    } else if (!this.destroying && wasForced && this.oldAnimIndex !== -1) {
      // forced one-shot (appearing, shooting, ForceAnimation) is over:
      // back to the animation the movement/state asked for meanwhile
      const prev = this.animIndex;
      this.setAnimationIndex(this.oldAnimIndex === prev ? ANIM.STOPPED : this.oldAnimIndex);
      if (this.currentState === ANIM.WALKING) this.updateWalking();
    }
  }

  // state helpers used by movements
  setWalk() { this.currentState = ANIM.WALKING; this.updateWalking(); }
  setState(state) {
    if (this.currentState !== state) {
      this.currentState = state;
      if (this.animations) this.setAnimationIndex(state);
    }
  }
}
