import {
  BodySlot,
  COMMAND_STRIDE,
  ColliderSlot,
  CommandType,
  JointSlot,
  NativeColliderDesc,
  NativeJointDesc,
  NativeRapierWorld,
  NativeRigidBodyDesc,
  WorldConfig,
  asBodySlot,
  asColliderSlot,
  asJointSlot,
} from '../common';
import {
  SharedPhysicsSlab,
  SlabHeader,
  WorkerLifecycleState,
  createPhysicsSlab,
  drainRingCommands,
  enqueueRadialImpulseCommand,
  enqueueRingCommand,
  getActiveEventPage,
  getActiveTransformPage,
} from './physics-slab';
import { loadRapierAddon } from '../index';
import type {
  BodySpawnItem,
  WorkerRequestMessage,
  WorkerResponseMessage,
} from './physics.worker';

export interface OffThreadClientOptions extends WorldConfig {
  /** Fixed physics tick rate in Hz (60 or 120). Defaults to 60. */
  readonly targetHz?: 60 | 120;
  /** Optional factory to instantiate the NativeScript / Web Worker (e.g., webpack worker loader). */
  readonly createWorker?: () => WorkerLike;
}

export interface WorkerLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export interface PhysicsTelemetry {
  frameSeq: number;
  activeBodyCount: number;
  totalBodyCount: number;
  lastEventCount: number;
  totalCollisionEvents: number;
  lastStepUs: number;
  state: WorkerLifecycleState;
}

interface PendingRpc {
  resolve: (msg: WorkerResponseMessage) => void;
  reject: (err: Error) => void;
}

function defaultCreateWorker(): WorkerLike {
  const WorkerCtor = (globalThis as unknown as { Worker?: new (url: string) => WorkerLike }).Worker;
  if (typeof WorkerCtor !== 'function') {
    throw new Error('Global Worker constructor is not available in this runtime.');
  }
  return new WorkerCtor('./physics.worker');
}

/**
 * Main-thread client for the off-thread `SharedArrayBuffer` physics worker.
 *
 * - Hot path (`getActiveTransforms`, `getActiveEvents`, `enqueueCommand`,
 *   `applyRadialImpulse`, `readTelemetry`) is completely lock-free, synchronous,
 *   and zero-allocation.
 * - Cold path (`init`, `createRigidBody`, `spawnBodiesBatch`, `createJoint`,
 *   `reset`, `dispose`) coordinates with the worker via typed RPC messages.
 */
export class OffThreadPhysicsClient {
  readonly slab: SharedPhysicsSlab;
  readonly targetHz: 60 | 120;
  private readonly config: WorldConfig;
  private readonly workerFactory: () => WorkerLike;
  private worker: WorkerLike | null = null;
  private directWorld: NativeRapierWorld | null = null;
  private directCmdScratch: Uint32Array | null = null;
  private directTimer: ReturnType<typeof setInterval> | null = null;
  private directPaused = false;
  private nextRpcId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private initialized = false;

  constructor(options: OffThreadClientOptions = {}) {
    this.targetHz = options.targetHz === 120 ? 120 : 60;
    this.config = {
      gravityX: options.gravityX ?? 0,
      gravityY: options.gravityY ?? -9.81,
      gravityZ: options.gravityZ ?? 0,
      maxBodies: options.maxBodies ?? 2048,
      maxCommands: options.maxCommands ?? 1024,
      maxEvents: options.maxEvents ?? 2048,
      timestep: options.timestep ?? 1 / this.targetHz,
    };
    this.workerFactory = options.createWorker ?? defaultCreateWorker;
    this.slab = createPhysicsSlab({
      maxBodies: this.config.maxBodies ?? 2048,
      maxCommands: this.config.maxCommands ?? 1024,
      maxEvents: this.config.maxEvents ?? 2048,
      targetHz: this.targetHz,
    });
  }

  get isReady(): boolean {
    return this.initialized;
  }

  async init(): Promise<void> {
    if (this.initialized) {
      return;
    }
    try {
      const worker = this.workerFactory();
      worker.onmessage = (event) => {
        if (event && typeof event.data === 'object' && event.data !== null && 'id' in event.data) {
          const res = event.data as WorkerResponseMessage;
          const entry = this.pending.get(res.id);
          if (!entry) {
            return;
          }
          this.pending.delete(res.id);
          if (res.kind === 'error') {
            entry.reject(new Error(res.message));
          } else {
            entry.resolve(res);
          }
        }
      };
      worker.onerror = (err) => {
        const error = err instanceof Error ? err : new Error(`Physics worker error: ${String(err)}`);
        for (const [, entry] of this.pending) {
          entry.reject(error);
        }
        this.pending.clear();
      };
      this.worker = worker;

      await this.sendRpc({
        kind: 'init',
        id: this.allocateRpcId(),
        sab: this.slab.buffer,
        config: this.config,
        targetHz: this.targetHz,
      });
      this.initialized = true;
    } catch (err) {
      // Runtimes that do not yet support SharedArrayBuffer cloning in Worker.postMessage
      // fall back cleanly to an in-process RapierWorld writing into the same double-buffered
      // slab (still parallelized internally across CPU cores via Rayon).
      if (this.worker) {
        try {
          this.worker.terminate();
        } catch {
          // Ignore worker shutdown errors during fallback.
        }
        this.worker = null;
      }
      this.pending.clear();
      const message = err instanceof Error ? err.message : String(err);
      if (
        message.includes('SharedArrayBuffer') ||
        message.includes('could not be cloned') ||
        message.includes('Worker')
      ) {
        this.initDirectInProcess();
        this.initialized = true;
        return;
      }
      throw err;
    }
  }

  /** Returns the currently active `Float32Array` transform page (`maxBodies * 7` floats). Zero allocations. */
  getActiveTransforms(): Float32Array {
    return getActiveTransformPage(this.slab);
  }

  /** Returns the collision/trigger event slab matched to the currently active transform page. */
  getActiveEvents(): { events: Uint32Array; count: number } {
    return getActiveEventPage(this.slab);
  }

  /** Writes live worker counters into a caller-owned `PhysicsTelemetry` object with zero allocations. */
  readTelemetry(out: PhysicsTelemetry): void {
    const h = this.slab.header;
    const page = Atomics.load(h, SlabHeader.ActivePage) & 1;
    out.frameSeq = Atomics.load(h, SlabHeader.FrameSeq);
    out.activeBodyCount = Atomics.load(h, SlabHeader.ActiveBodyCount);
    out.totalBodyCount = Atomics.load(h, SlabHeader.TotalBodyCount);
    out.lastEventCount = Atomics.load(
      h,
      page === 0 ? SlabHeader.Page0EventCount : SlabHeader.Page1EventCount
    );
    out.totalCollisionEvents = Atomics.load(h, SlabHeader.TotalCollisionEvents);
    out.lastStepUs = Atomics.load(h, SlabHeader.LastStepUs);
    out.state = Atomics.load(h, SlabHeader.WorkerState) as WorkerLifecycleState;
  }

  /** Enqueues a lock-free physics command into the `SharedArrayBuffer` ring. Zero allocations. */
  enqueueCommand(
    cmdType: CommandType,
    bodySlot: BodySlot,
    arg0: number,
    arg1: number,
    arg2: number,
    arg3 = 1
  ): boolean {
    return enqueueRingCommand(this.slab, cmdType, bodySlot, arg0, arg1, arg2, arg3);
  }

  /** Enqueues a world-wide radial explosion impulse into the `SharedArrayBuffer` ring. Zero allocations. */
  applyRadialImpulse(
    originX: number,
    originY: number,
    originZ: number,
    radius: number,
    strength: number
  ): boolean {
    return enqueueRadialImpulseCommand(this.slab, originX, originY, originZ, radius, strength);
  }

  async createRigidBody(
    body: NativeRigidBodyDesc,
    collider?: Omit<NativeColliderDesc, 'parentBody'>
  ): Promise<{ bodySlot: BodySlot; colliderSlot: ColliderSlot | null }> {
    if (this.directWorld) {
      const bodySlot = this.directWorld.createRigidBody(body);
      let colliderSlot: number | null = null;
      if (collider) {
        colliderSlot = this.directWorld.createCollider({ ...collider, parentBody: bodySlot });
      }
      this.publishDirectSnapshot();
      return {
        bodySlot: asBodySlot(bodySlot),
        colliderSlot: colliderSlot === null ? null : asColliderSlot(colliderSlot),
      };
    }
    const res = await this.sendRpc({
      kind: 'createBody',
      id: this.allocateRpcId(),
      body,
      collider,
    });
    if (res.kind !== 'bodyCreated') {
      throw new Error(`Unexpected worker response: ${res.kind}`);
    }
    return {
      bodySlot: asBodySlot(res.bodySlot),
      colliderSlot: res.colliderSlot === null ? null : asColliderSlot(res.colliderSlot),
    };
  }

  async spawnBodiesBatch(
    items: ReadonlyArray<BodySpawnItem>
  ): Promise<{ bodySlots: BodySlot[]; colliderSlots: ColliderSlot[] }> {
    if (this.directWorld) {
      const bodySlots: BodySlot[] = new Array(items.length);
      const colliderSlots: ColliderSlot[] = new Array(items.length);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const bSlot = this.directWorld.createRigidBody(item.body);
        const cSlot = this.directWorld.createCollider({ ...item.collider, parentBody: bSlot });
        bodySlots[i] = asBodySlot(bSlot);
        colliderSlots[i] = asColliderSlot(cSlot);
      }
      this.publishDirectSnapshot();
      return { bodySlots, colliderSlots };
    }
    const res = await this.sendRpc({
      kind: 'spawnBatch',
      id: this.allocateRpcId(),
      items,
    });
    if (res.kind !== 'batchSpawned') {
      throw new Error(`Unexpected worker response: ${res.kind}`);
    }
    return {
      bodySlots: res.bodySlots.map(asBodySlot),
      colliderSlots: res.colliderSlots.map(asColliderSlot),
    };
  }

  async removeRigidBody(bodySlot: BodySlot): Promise<boolean> {
    if (this.directWorld) {
      const removed = this.directWorld.removeRigidBody(bodySlot);
      this.publishDirectSnapshot();
      return removed;
    }
    const res = await this.sendRpc({
      kind: 'removeBody',
      id: this.allocateRpcId(),
      bodySlot,
    });
    return res.kind === 'bool' ? res.value : false;
  }

  async createJoint(joint: NativeJointDesc): Promise<JointSlot> {
    if (this.directWorld) {
      return asJointSlot(this.directWorld.createJoint(joint));
    }
    const res = await this.sendRpc({
      kind: 'createJoint',
      id: this.allocateRpcId(),
      joint,
    });
    if (res.kind !== 'jointCreated') {
      throw new Error(`Unexpected worker response: ${res.kind}`);
    }
    return asJointSlot(res.jointSlot);
  }

  async removeJoint(jointSlot: JointSlot): Promise<boolean> {
    if (this.directWorld) {
      return this.directWorld.removeJoint(jointSlot);
    }
    const res = await this.sendRpc({
      kind: 'removeJoint',
      id: this.allocateRpcId(),
      jointSlot,
    });
    return res.kind === 'bool' ? res.value : false;
  }

  async setGravity(x: number, y: number, z: number): Promise<void> {
    if (this.directWorld) {
      this.directWorld.setGravity(x, y, z);
      return;
    }
    await this.sendRpc({ kind: 'setGravity', id: this.allocateRpcId(), x, y, z });
  }

  async reset(): Promise<void> {
    if (this.directWorld) {
      this.directWorld.clear();
      this.slab.transformPages[0].fill(0);
      this.slab.transformPages[1].fill(0);
      this.slab.eventPages[0].fill(0);
      this.slab.eventPages[1].fill(0);
      Atomics.store(this.slab.header, SlabHeader.Page0EventCount, 0);
      Atomics.store(this.slab.header, SlabHeader.Page1EventCount, 0);
      Atomics.store(this.slab.header, SlabHeader.TotalBodyCount, 0);
      Atomics.store(this.slab.header, SlabHeader.ActiveBodyCount, 0);
      Atomics.store(this.slab.header, SlabHeader.TotalCollisionEvents, 0);
      return;
    }
    await this.sendRpc({ kind: 'reset', id: this.allocateRpcId() });
  }

  async pause(): Promise<void> {
    if (this.directWorld) {
      this.directPaused = true;
      Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Paused);
      return;
    }
    await this.sendRpc({ kind: 'pause', id: this.allocateRpcId() });
  }

  async resume(): Promise<void> {
    if (this.directWorld) {
      this.directPaused = false;
      Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Running);
      return;
    }
    await this.sendRpc({ kind: 'resume', id: this.allocateRpcId() });
  }

  async dispose(): Promise<void> {
    if (this.directTimer !== null) {
      clearInterval(this.directTimer);
      this.directTimer = null;
    }
    if (this.directWorld) {
      this.directWorld.dispose();
      this.directWorld = null;
      this.directCmdScratch = null;
      Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Stopped);
      this.initialized = false;
      return;
    }
    if (!this.worker) {
      return;
    }
    try {
      await this.sendRpc({ kind: 'dispose', id: this.allocateRpcId() });
    } finally {
      this.worker.terminate();
      this.worker = null;
      this.initialized = false;
      this.pending.clear();
    }
  }

  private initDirectInProcess(): void {
    const addon = loadRapierAddon();
    const fixedDt = 1 / this.targetHz;
    this.directWorld = new addon.RapierWorld({
      ...this.config,
      maxBodies: this.slab.maxBodies,
      maxCommands: this.slab.cmdRingCapacity,
      maxEvents: this.slab.maxEvents,
      timestep: fixedDt,
    });
    this.directCmdScratch = new Uint32Array(this.slab.cmdRingCapacity * COMMAND_STRIDE);
    this.directPaused = false;
    Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Running);

    const intervalMs = Math.max(4, Math.floor(1000 / this.targetHz));
    this.directTimer = setInterval(() => {
      if (this.directPaused || !this.directWorld || !this.directCmdScratch) {
        return;
      }
      const startUs =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now() * 1000
          : Date.now() * 1000;
      const cmdCount = drainRingCommands(this.slab, this.directCmdScratch, this.slab.cmdRingCapacity);
      const currentPage = Atomics.load(this.slab.header, SlabHeader.ActivePage) & 1;
      const writePage = currentPage ^ 1;
      const eventCount = this.directWorld.stepInto(
        fixedDt,
        this.slab.transformPages[writePage],
        this.directCmdScratch,
        cmdCount,
        this.slab.eventPages[writePage]
      );
      const endUs =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now() * 1000
          : Date.now() * 1000;
      Atomics.store(
        this.slab.header,
        writePage === 0 ? SlabHeader.Page0EventCount : SlabHeader.Page1EventCount,
        eventCount
      );
      Atomics.store(this.slab.header, SlabHeader.ActiveBodyCount, this.directWorld.activeBodyCount());
      Atomics.store(this.slab.header, SlabHeader.TotalBodyCount, this.directWorld.bodyCount());
      Atomics.store(this.slab.header, SlabHeader.LastStepUs, Math.max(0, Math.round(endUs - startUs)));
      if (eventCount > 0) {
        Atomics.add(this.slab.header, SlabHeader.TotalCollisionEvents, eventCount);
      }
      Atomics.add(this.slab.header, SlabHeader.FrameSeq, 1);
      Atomics.store(this.slab.header, SlabHeader.ActivePage, writePage);
    }, intervalMs);
  }

  private publishDirectSnapshot(): void {
    if (!this.directWorld) {
      return;
    }
    const active = Atomics.load(this.slab.header, SlabHeader.ActivePage) & 1;
    const inactive = active ^ 1;
    this.directWorld.syncTransformsInto(this.slab.transformPages[inactive]);
    this.directWorld.syncTransformsInto(this.slab.transformPages[active]);
    Atomics.store(this.slab.header, SlabHeader.TotalBodyCount, this.directWorld.bodyCount());
    Atomics.store(this.slab.header, SlabHeader.ActiveBodyCount, this.directWorld.activeBodyCount());
  }

  private allocateRpcId(): number {
    const id = this.nextRpcId;
    this.nextRpcId += 1;
    return id;
  }

  private sendRpc(msg: WorkerRequestMessage): Promise<WorkerResponseMessage> {
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(new Error('OffThreadPhysicsClient has not been initialized.'));
    }
    return new Promise<WorkerResponseMessage>((resolve, reject) => {
      this.pending.set(msg.id, { resolve, reject });
      worker.postMessage(msg);
    });
  }
}
