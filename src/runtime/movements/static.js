// Static movement. Port of anaconda's movements/static.pyx: never moves,
// but still detects collisions and fires collision events.

import { MovementPlayer, makeDirection } from './common.js';
import { collidesInstances } from '../collision.js';

export class Static extends MovementPlayer {
  isStatic = true;

  ready() {
    // anaconda Static.initialize: only apply directionAtStart when set;
    // ready()/set_direction() is never called for static movements.
    const direction = this.def?.directionAtStart | 0;
    if (direction !== 0) this.setDirection(makeDirection(direction));
  }

  move() {
    this.staticCollisions();
  }

  // Static handle_collisions: fire events for new overlaps, never block.
  staticCollisions() {
    const parent = this.instance;
    if (parent.destroying) return;
    this.breakMovement = false;
    const oldCollisions = this.collisions;
    const collisions = new Set();
    this.collisions = collisions;
    for (const inst of this.candidatesNear(parent.x1 - 1, parent.y1 - 1, parent.x2 + 1, parent.y2 + 1)) {
      if (inst === parent || inst.destroying === true) continue;
      if (collidesInstances(inst, parent)) {
        collisions.add(inst);
        if (!oldCollisions.has(inst)
            && !(inst.movement && inst.movement.collisions?.has(parent))) {
          this.rt.events?.notifyCollision?.(parent, inst);
          if (this.breakMovement || parent.destroying) return;
        }
      }
    }
  }
}
