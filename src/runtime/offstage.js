// Fusion 2 looks after objects far away from the screen: it lets them sleep
// (no movement) or removes them from the frame. Measured on the original
// (MMF2 build 245, test programs of tools/wine/messprogramm.mjs: moving and
// still objects in all four directions, all combinations of the flags):
//
// - Inside the frame, but more than 64 px beside or 16 px above/below the
//   window: the movement rests until the window comes near again.
// - More than 480 px beside or 300 px above/below the frame: destroyed.
// - "Never sleep" counts only together with "manual"; otherwise an object
//   stays awake if an event asks for its collision with the background or
//   with another object (both of them), or whether it leaves the playfield;
//   conditions that only look at the state ("overlaps a backdrop", "is
//   outside the playfield") do not count. What never sleeps is not
//   destroyed either.
// The earlier products are not measured and stay as they are.
import { computeView } from './render.js';

const SLEEP_X = 64; const SLEEP_Y = 16;
const KILL_X = 480; const KILL_Y = 300;

export function offstage(rt, inst) {
  const flags = inst.item.properties?.flags;
  if (rt.game.isOld || !flags || flags.NeverKill === undefined || !rt.events) return null;
  if (flags.ManualSleep ? flags.NeverSleep : rt.events.keepsAwake(inst.handle)) return null;
  const { width, height } = rt.frameState;
  if (inst.x2 >= 0 && inst.x1 <= width && inst.y2 >= 0 && inst.y1 <= height) {
    const v = rt.view ?? (rt.view = computeView(rt.game, rt.frameState.frame, rt.windowSize));
    return inst.x1 > v.scrollX + v.width + SLEEP_X || inst.x2 < v.scrollX - SLEEP_X
      || inst.y1 > v.scrollY + v.height + SLEEP_Y || inst.y2 < v.scrollY - SLEEP_Y ? 'asleep' : null;
  }
  return !flags.NeverKill && (inst.x1 > width + KILL_X || inst.x2 < -KILL_X
    || inst.y1 > height + KILL_Y || inst.y2 < -KILL_Y) ? 'gone' : null;
}
