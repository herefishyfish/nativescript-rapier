import {
  BodySlot,
  ColliderSlot,
  CommandType,
  JointSlot,
  NativeColliderDesc,
  NativeJointDesc,
  NativeRapierWorld,
  NativeRigidBodyDesc,
  RaycastHit,
  WorldConfig,
  asBodySlot,
  asColliderSlot,
  asJointSlot,
} from './common';
import {
  SharedPhysicsSlab,
  SlabHeader,
  WorkerLifecycleState,
  createPhysicsSlab,
  enqueueRadialImpulseCommand,
  enqueueRingCommand,
  getActiveEventPage,
  getActiveTransformPage,
} from './physics-slab';
import { loadRapierAddon } from './index';

export interface BodySpawnItem {
  readonly body: NativeRigidBodyDesc;
  readonly collider: Omit<NativeColliderDesc, 'parentBody'>;
}

export interface OffThreadClientOptions extends WorldConfig {
  /** Fixed physics tick rate in Hz (60 or 120). Defaults to 60. */
  readonly targetHz?: 60 | 120;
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

/**
 * Main-thread client backed by a dedicated Rust simulation `std::thread`
 * writing directly into a lock-free double-buffered `SharedArrayBuffer`.
 *
 * - Hot path (`getActiveTransforms`, `getActiveEvents`, `enqueueCommand`,
 *   `applyRadialImpulse`, `readTelemetry`) is lock-free, synchronous, and zero-allocation.
 * - Cold path (`init`, `createRigidBody`, `spawnBodiesBatch`, `createJoint`,
 *   `castRay`, `reset`, `pause`, `resume`, `dispose`) synchronizes cleanly with the
 *   native simulation thread with no JS Worker or `postMessage` serialization.
 */
export class OffThreadPhysicsClient {
  readonly slab: SharedPhysicsSlab;
  readonly targetHz: 60 | 120;
  private readonly config: WorldConfig;
  private world: NativeRapierWorld | null = null;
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
    const addon = loadRapierAddon();
    const world = new addon.RapierWorld({
      ...this.config,
      maxBodies: this.slab.maxBodies,
      maxCommands: this.slab.cmdRingCapacity,
      maxEvents: this.slab.maxEvents,
      timestep: 1 / this.targetHz,
    });
    world.startBackgroundLoop(
      this.slab.header,
      this.slab.transformPages[0],
      this.slab.transformPages[1],
      this.slab.eventPages[0],
      this.slab.eventPages[1],
      this.slab.cmdRingU32,
      this.targetHz
    );
    this.world = world;
    this.initialized = true;
  }

  /** Returns the currently active `Float32Array` transform page (`maxBodies * 7` floats). Zero allocations. */
  getActiveTransforms(): Float32Array {
    return getActiveTransformPage(this.slab);
  }

  /** Returns the collision/trigger event slab matched to the currently active transform page. */
  getActiveEvents(): { events: Uint32Array; count: number } {
    return getActiveEventPage(this.slab);
  }

  /** Writes live telemetry counters into a caller-owned `PhysicsTelemetry` object with zero allocations. */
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
    const world = this.requireWorld();
    const bodySlot = world.createRigidBody(body);
    let colliderSlot: number | null = null;
    if (collider) {
      colliderSlot = world.createCollider({ ...collider, parentBody: bodySlot });
    }
    return {
      bodySlot: asBodySlot(bodySlot),
      colliderSlot: colliderSlot === null ? null : asColliderSlot(colliderSlot),
    };
  }

  async spawnBodiesBatch(
    items: ReadonlyArray<BodySpawnItem>
  ): Promise<{ bodySlots: BodySlot[]; colliderSlots: ColliderSlot[] }> {
    const world = this.requireWorld();
    const bodySlots: BodySlot[] = new Array(items.length);
    const colliderSlots: ColliderSlot[] = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const bSlot = world.createRigidBody(item.body);
      const cSlot = world.createCollider({ ...item.collider, parentBody: bSlot });
      bodySlots[i] = asBodySlot(bSlot);
      colliderSlots[i] = asColliderSlot(cSlot);
    }
    return { bodySlots, colliderSlots };
  }

  async removeRigidBody(bodySlot: BodySlot): Promise<boolean> {
    return this.requireWorld().removeRigidBody(bodySlot);
  }

  async createJoint(joint: NativeJointDesc): Promise<JointSlot> {
    return asJointSlot(this.requireWorld().createJoint(joint));
  }

  async removeJoint(jointSlot: JointSlot): Promise<boolean> {
    return this.requireWorld().removeJoint(jointSlot);
  }

  castRay(
    originX: number,
    originY: number,
    originZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    maxToi: number,
    solid = true
  ): RaycastHit | null {
    return this.requireWorld().castRay(originX, originY, originZ, dirX, dirY, dirZ, maxToi, solid);
  }

  async setGravity(x: number, y: number, z: number): Promise<void> {
    this.requireWorld().setGravity(x, y, z);
  }

  async reset(): Promise<void> {
    this.requireWorld().clear();
  }

  async pause(): Promise<void> {
    this.requireWorld();
    Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Paused);
  }

  async resume(): Promise<void> {
    this.requireWorld();
    Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Running);
  }

  async dispose(): Promise<void> {
    if (this.world) {
      this.world.dispose();
      this.world = null;
    }
    Atomics.store(this.slab.header, SlabHeader.WorkerState, WorkerLifecycleState.Stopped);
    this.initialized = false;
  }

  private requireWorld(): NativeRapierWorld {
    if (!this.world) {
      throw new Error('OffThreadPhysicsClient has not been initialized.');
    }
    return this.world;
  }
}
