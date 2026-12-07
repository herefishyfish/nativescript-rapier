export * from './common';
export * from './worker/physics-slab';
export * from './worker/client';
export type { BodySpawnItem, WorkerRequestMessage, WorkerResponseMessage } from './worker/physics.worker';

import type { NativeRapierAddon } from './common';

export declare function loadRapierAddon(): NativeRapierAddon;
