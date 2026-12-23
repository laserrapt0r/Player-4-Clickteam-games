// Movement player registry. createMovement(rt, instance, movementDef)
// instantiates the right player for a movement definition parsed by
// src/format/loaders/objects.js.

import { MOVEMENT_TYPE, MOVEMENT_TYPE_NAMES } from '../../format/loaders/objects.js';
import { telemetry } from '../telemetry.js';
import { Static } from './static.js';
import { Mouse } from './mouse.js';
import { Race } from './race.js';
import { EightDirections } from './eightdirections.js';
import { Ball } from './ball.js';
import { Path } from './path.js';
import { Platform } from './platform.js';
import { MOVEMENT_MODULES } from './extension.js';

export {
  MovementPlayer, ACCELERATORS, getDirection, getDirections, makeDirection,
} from './common.js';
export { Static } from './static.js';
export { Mouse } from './mouse.js';
export { Race } from './race.js';
export { EightDirections } from './eightdirections.js';
export { Ball } from './ball.js';
export { Path } from './path.js';
export { Platform } from './platform.js';

const REGISTRY = {
  [MOVEMENT_TYPE.STATIC]: Static,
  [MOVEMENT_TYPE.MOUSE]: Mouse,
  [MOVEMENT_TYPE.RACE]: Race,
  [MOVEMENT_TYPE.EIGHT_DIRECTIONS]: EightDirections,
  [MOVEMENT_TYPE.BALL]: Ball,
  [MOVEMENT_TYPE.PATH]: Path,
  [MOVEMENT_TYPE.PLATFORM]: Platform,
};

// Unimplemented movement types (extension movements etc.) fall back to
// Static, like anaconda does.
export function createMovement(rt, instance, movementDef) {
  if (!movementDef) return null;
  let MovementClass = REGISTRY[movementDef.type];
  if (movementDef.type === MOVEMENT_TYPE.EXTENSION) {
    MovementClass = MOVEMENT_MODULES[movementDef.data?.name?.toLowerCase()];
  }
  if (!MovementClass) {
    const typeName = MOVEMENT_TYPE_NAMES[movementDef.type] ?? `Type${movementDef.type}`;
    const extName = movementDef.data?.name;
    const ext = movementDef.type === MOVEMENT_TYPE.EXTENSION && extName
      ? `[${extName}]` : '';
    telemetry.missingFeature('movement', `${typeName}${ext}`);
    MovementClass = Static;
  }
  return new MovementClass(rt, instance, movementDef);
}
