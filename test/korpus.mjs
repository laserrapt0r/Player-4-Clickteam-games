// Shared corpus location for the test drivers: $KNP_KORPUS, else the
// container mount used by the docker commands in docs/ENTWICKLUNG.md
// (-v ~/.cache/knp-testkorpus:/k:ro -> /k/sp/SPGames_knp).

import { join } from 'node:path';

export const KORPUS = process.env.KNP_KORPUS || '/k/sp/SPGames_knp';

export const korpusPath = (...parts) => join(KORPUS, ...parts);

// reference game used by the single-file tests
export const PONG = korpusPath('South Pong', 'pong.exe');
