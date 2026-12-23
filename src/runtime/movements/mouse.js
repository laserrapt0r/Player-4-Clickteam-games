// Mouse-controlled movement. Port of anaconda's movements/mouse.py.
// Instead of relative (exclusive-pointer) deltas, the browser runtime
// steers toward rt.input.mouseX/mouseY each tick; the object stays inside
// the constraint box defined relative to its start position.

import { MovementPlayer } from './common.js';

export class Mouse extends MovementPlayer {
  created() {
    this.minSpeed = 0;   // anaconda mouse.py class attributes
    this.maxSpeed = 100;
    const parent = this.instance;
    const d = this.def?.data || {};
    this.x1 = parent.x + (d.x1 || 0);
    this.y1 = parent.y + (d.y1 || 0);
    this.x2 = parent.x + (d.x2 || 0);
    this.y2 = parent.y + (d.y2 || 0);
  }

  move() {
    const parent = this.instance;
    const input = this.rt.input;
    // the pointer is at a whole pixel (it can lie between pixels on a
    // scaled canvas); moveObject carries fractions, a fractional target
    // would make the object swing by one pixel
    const movedX = Math.floor(input.mouseX ?? parent.x) - parent.x;
    const movedY = Math.floor(input.mouseY ?? parent.y) - parent.y;
    const speed = Math.min(250, (Math.abs(movedX) + Math.abs(movedY)) * 4);
    this.setSpeed(speed);
    if (movedX === 0 && movedY === 0) return;
    // direction_from(0, 0, movedX, movedY)
    const direction = Math.trunc(
      (Math.atan2(movedY, movedX) * (180 / Math.PI)) / -11.25,
    );
    this.setDirection(direction);
    this.moveObject(movedX, movedY);
    const x = Math.max(this.x1, Math.min(this.x2, parent.x));
    const y = Math.max(this.y1, Math.min(this.y2, parent.y));
    if (x !== parent.x || y !== parent.y) parent.setPosition(x, y);
  }
}
