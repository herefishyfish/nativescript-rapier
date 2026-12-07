import {
  COMMAND_STRIDE,
  NativeColliderDesc,
  NativeJointDesc,
  NativeRapierWorld,
  NativeRigidBodyDesc,
  WorldConfig,
} from '../common';
import {
  SharedPhysicsSlab,
  SlabHeader,
  WorkerLifecycleState,
  attachPhysicsSlab,
  drainRingCommands,
} from './physics-slab';
import { loadRapierAddon } from '../index';

export interface BodySpawnItem {
  readonly body: NativeRigidBodyDesc;
  readonly collider: Omit<NativeColliderDesc, 'parentBody'>;
}

export type WorkerRequestMessage =
  | {
      readonly kind: 'init';
      readonly id: number;
      readonly sab: SharedArrayBuffer;
      readonly config: WorldConfig;
      readonly targetHz: number;
    }
  | {
      readonly kind: 'createBody';
      readonly id: number;
      readonly body: NativeRigidBodyDesc;
      readonly collider?: Omit<NativeColliderDesc, 'parentBody'>;
    }
  | {
      readonly kind: 'spawnBatch';
      readonly id: number;
      readonly items: ReadonlyArray<BodySpawnItem>;
    }
  | {
      readonly kind: 'removeBody';
      readonly id: number;
      readonly bodySlot: number;
    }
  | {
      readonly kind: 'createJoint';
      readonly id: number;
      readonly joint: NativeJointDesc;
    }
  | {
      readonly kind: 'removeJoint';
      readonly id: number;
      readonly jointSlot: number;
    }
  | {
      readonly kind: 'setGravity';
      readonly id: number;
      readonly x: number;
      readonly y: number;
      readonly z: number;
    }
  | {
      readonly kind: 'reset';
      readonly id: number;
    }
  | {
      readonly kind: 'pause';
      readonly id: number;
    }
  | {
      readonly kind: 'resume';
      readonly id: number;
    }
  | {
      readonly kind: 'dispose';
      readonly id: number;
    };

export type WorkerResponseMessage =
  | { readonly kind: 'ack'; readonly id: number }
  | { readonly kind: 'bodyCreated'; readonly id: number; readonly bodySlot: number; readonly colliderSlot: number | null }
  | {
      readonly kind: 'batchSpawned';
      readonly id: number;
      readonly bodySlots: number[];
      readonly colliderSlots: number[];
    }
  | { readonly kind: 'jointCreated'; readonly id: number; readonly jointSlot: number }
  | { readonly kind: 'bool'; readonly id: number; readonly value: boolean }
  | { readonly kind: 'error'; readonly id: number; readonly message: string };

interface WorkerGlobalLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: WorkerResponseMessage): void;
  close?: () => void;
}

const workerScope = globalThis as unknown as WorkerGlobalLike;

let slab: SharedPhysicsSlab | null = null;
let world: NativeRapierWorld | null = null;
let cmdScratch: Uint32Array | null = null;
let stepTimer: ReturnType<typeof setInterval> | null = null;
let fixedDt = 1 / 60;
let paused = false;

function nowMicroseconds(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now() * 1000;
  }
  return Date.now() * 1000;
}

function publishImmediateSnapshot(): void {
  if (!world || !slab) {
    return;
  }
  const active = Atomics.load(slab.header, SlabHeader.ActivePage) & 1;
  const inactive = active ^ 1;
  world.syncTransformsInto(slab.transformPages[inactive]);
  world.syncTransformsInto(slab.transformPages[active]);
  Atomics.store(slab.header, SlabHeader.TotalBodyCount, world.bodyCount());
  Atomics.store(slab.header, SlabHeader.ActiveBodyCount, world.activeBodyCount());
}

function tickStep(): void {
  if (paused || !world || !slab || !cmdScratch) {
    return;
  }
  const startUs = nowMicroseconds();
  const cmdCount = drainRingCommands(slab, cmdScratch, slab.cmdRingCapacity);
  const currentPage = Atomics.load(slab.header, SlabHeader.ActivePage) & 1;
  const writePage = currentPage ^ 1;

  const eventCount = world.stepInto(
    fixedDt,
    slab.transformPages[writePage],
    cmdScratch,
    cmdCount,
    slab.eventPages[writePage]
  );

  const elapsedUs = Math.max(0, Math.round(nowMicroseconds() - startUs));
  Atomics.store(
    slab.header,
    writePage === 0 ? SlabHeader.Page0EventCount : SlabHeader.Page1EventCount,
    eventCount
  );
  Atomics.store(slab.header, SlabHeader.ActiveBodyCount, world.activeBodyCount());
  Atomics.store(slab.header, SlabHeader.TotalBodyCount, world.bodyCount());
  Atomics.store(slab.header, SlabHeader.LastStepUs, elapsedUs);
  if (eventCount > 0) {
    Atomics.add(slab.header, SlabHeader.TotalCollisionEvents, eventCount);
  }
  Atomics.add(slab.header, SlabHeader.FrameSeq, 1);
  // Release fence: flip active page only after all transforms, events, and stats are written.
  Atomics.store(slab.header, SlabHeader.ActivePage, writePage);
}

function stopLoop(): void {
  if (stepTimer !== null) {
    clearInterval(stepTimer);
    stepTimer = null;
  }
}

function startLoop(targetHz: number): void {
  stopLoop();
  const clampedHz = targetHz >= 100 ? 120 : 60;
  fixedDt = 1 / clampedHz;
  const intervalMs = Math.max(4, Math.floor(1000 / clampedHz));
  stepTimer = setInterval(tickStep, intervalMs);
}

function handleMessage(msg: WorkerRequestMessage): void {
  try {
    switch (msg.kind) {
      case 'init': {
        stopLoop();
        if (world) {
          world.dispose();
          world = null;
        }
        const addon = loadRapierAddon();
        slab = attachPhysicsSlab(msg.sab);
        world = new addon.RapierWorld({
          ...msg.config,
          maxBodies: slab.maxBodies,
          maxCommands: slab.cmdRingCapacity,
          maxEvents: slab.maxEvents,
          timestep: 1 / (msg.targetHz >= 100 ? 120 : 60),
        });
        cmdScratch = new Uint32Array(slab.cmdRingCapacity * COMMAND_STRIDE);
        paused = false;
        Atomics.store(slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Running);
        startLoop(msg.targetHz);
        workerScope.postMessage({ kind: 'ack', id: msg.id });
        return;
      }

      case 'createBody': {
        if (!world) throw new Error('Physics worker not initialized');
        const bodySlot = world.createRigidBody(msg.body);
        let colliderSlot: number | null = null;
        if (msg.collider) {
          colliderSlot = world.createCollider({ ...msg.collider, parentBody: bodySlot });
        }
        publishImmediateSnapshot();
        workerScope.postMessage({ kind: 'bodyCreated', id: msg.id, bodySlot, colliderSlot });
        return;
      }

      case 'spawnBatch': {
        if (!world) throw new Error('Physics worker not initialized');
        const bodySlots: number[] = new Array(msg.items.length);
        const colliderSlots: number[] = new Array(msg.items.length);
        for (let i = 0; i < msg.items.length; i++) {
          const item = msg.items[i];
          const bSlot = world.createRigidBody(item.body);
          const cSlot = world.createCollider({ ...item.collider, parentBody: bSlot });
          bodySlots[i] = bSlot;
          colliderSlots[i] = cSlot;
        }
        publishImmediateSnapshot();
        workerScope.postMessage({ kind: 'batchSpawned', id: msg.id, bodySlots, colliderSlots });
        return;
      }

      case 'removeBody': {
        if (!world) throw new Error('Physics worker not initialized');
        const removed = world.removeRigidBody(msg.bodySlot);
        publishImmediateSnapshot();
        workerScope.postMessage({ kind: 'bool', id: msg.id, value: removed });
        return;
      }

      case 'createJoint': {
        if (!world) throw new Error('Physics worker not initialized');
        const jointSlot = world.createJoint(msg.joint);
        workerScope.postMessage({ kind: 'jointCreated', id: msg.id, jointSlot });
        return;
      }

      case 'removeJoint': {
        if (!world) throw new Error('Physics worker not initialized');
        const removed = world.removeJoint(msg.jointSlot);
        workerScope.postMessage({ kind: 'bool', id: msg.id, value: removed });
        return;
      }

      case 'setGravity': {
        if (!world) throw new Error('Physics worker not initialized');
        world.setGravity(msg.x, msg.y, msg.z);
        workerScope.postMessage({ kind: 'ack', id: msg.id });
        return;
      }

      case 'reset': {
        if (!world || !slab) throw new Error('Physics worker not initialized');
        world.clear();
        slab.transformPages[0].fill(0);
        slab.transformPages[1].fill(0);
        slab.eventPages[0].fill(0);
        slab.eventPages[1].fill(0);
        Atomics.store(slab.header, SlabHeader.Page0EventCount, 0);
        Atomics.store(slab.header, SlabHeader.Page1EventCount, 0);
        Atomics.store(slab.header, SlabHeader.TotalBodyCount, 0);
        Atomics.store(slab.header, SlabHeader.ActiveBodyCount, 0);
        Atomics.store(slab.header, SlabHeader.TotalCollisionEvents, 0);
        workerScope.postMessage({ kind: 'ack', id: msg.id });
        return;
      }

      case 'pause': {
        paused = true;
        if (slab) {
          Atomics.store(slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Paused);
        }
        workerScope.postMessage({ kind: 'ack', id: msg.id });
        return;
      }

      case 'resume': {
        paused = false;
        if (slab) {
          Atomics.store(slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Running);
        }
        workerScope.postMessage({ kind: 'ack', id: msg.id });
        return;
      }

      case 'dispose': {
        stopLoop();
        if (world) {
          world.dispose();
          world = null;
        }
        if (slab) {
          Atomics.store(slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Stopped);
          slab = null;
        }
        cmdScratch = null;
        workerScope.postMessage({ kind: 'ack', id: msg.id });
        if (typeof workerScope.close === 'function') {
          workerScope.close();
        }
        return;
      }

      default: {
        const _exhaustive: never = msg;
        throw new Error(`Unknown worker message: ${String(_exhaustive)}`);
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ kind: 'error', id: msg.id, message });
  }
}

workerScope.onmessage = (event: { data: unknown }) => {
  if (event && typeof event.data === 'object' && event.data !== null && 'kind' in event.data) {
    handleMessage(event.data as WorkerRequestMessage);
  }
};
