import {
  BodySlot,
  ColliderSlot,
  CommandType,
  JointSlot,
  NativeCollider2DDesc,
  NativeJoint2DDesc,
  NativeRapierWorld2D,
  NativeRigidBody2DDesc,
  RaycastHit2D,
  World2DConfig,
  asBodySlot,
  asColliderSlot,
  asJointSlot,
} from './common';
import {
  SharedPhysicsSlab2D,
  SlabHeader,
  WorkerLifecycleState,
  createPhysicsSlab2D,
  enqueueRadialImpulse2DCommand,
  enqueueRingCommand2D,
  getActiveEventPage2D,
  getActiveTransformPage2D,
} from './physics-slab';
import { loadRapier2DAddon } from './index';

export interface BodySpawn2DItem {
  readonly body: NativeRigidBody2DDesc;
  readonly collider: Omit<NativeCollider2DDesc, 'parentBody'>;
}

export interface OffThreadClient2DOptions extends World2DConfig {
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
 * Main-thread 2D physics client backed by a dedicated Rust simulation `std::thread`
 * writing directly into a lock-free double-buffered `SharedArrayBuffer`.
 */
export class OffThreadPhysicsClient2D {
  readonly slab: SharedPhysicsSlab2D;
  readonly targetHz: 60 | 120;
  private readonly config: World2DConfig;
  private world: NativeRapierWorld2D | null = null;
  private initialized = false;

  constructor(options: OffThreadClient2DOptions = {}) {
    this.targetHz = options.targetHz === 120 ? 120 : 60;
    this.config = {
      gravityX: options.gravityX ?? 0,
      gravityY: options.gravityY ?? -9.81,
      maxBodies: options.maxBodies ?? 2048,
      maxCommands: options.maxCommands ?? 1024,
      maxEvents: options.maxEvents ?? 2048,
      timestep: options.timestep ?? 1 / this.targetHz,
    };
    this.slab = createPhysicsSlab2D({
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
    const addon = loadRapier2DAddon();
    const world = new addon.RapierWorld2D({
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

  /** Returns the currently active `Float32Array` transform page (`maxBodies * 4` floats: `[x, y, angle, 0]`). */
  getActiveTransforms(): Float32Array {
    return getActiveTransformPage2D(this.slab);
  }

  /** Returns the collision/trigger event slab matched to the currently active transform page. */
  getActiveEvents(): { events: Uint32Array; count: number } {
    return getActiveEventPage2D(this.slab);
  }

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

  enqueueCommand(
    cmdType: CommandType,
    bodySlot: BodySlot,
    arg0: number,
    arg1 = 0,
    arg2 = 0,
    arg3 = 1
  ): boolean {
    return enqueueRingCommand2D(this.slab, cmdType, bodySlot, arg0, arg1, arg2, arg3);
  }

  applyRadialImpulse(originX: number, originY: number, radius: number, strength: number): boolean {
    return enqueueRadialImpulse2DCommand(this.slab, originX, originY, radius, strength);
  }

  async createRigidBody(
    body: NativeRigidBody2DDesc,
    collider?: Omit<NativeCollider2DDesc, 'parentBody'>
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
    items: ReadonlyArray<BodySpawn2DItem>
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

  async createJoint(joint: NativeJoint2DDesc): Promise<JointSlot> {
    return asJointSlot(this.requireWorld().createJoint(joint));
  }

  async removeJoint(jointSlot: JointSlot): Promise<boolean> {
    return this.requireWorld().removeJoint(jointSlot);
  }

  castRay(
    originX: number,
    originY: number,
    dirX: number,
    dirY: number,
    maxToi: number,
    solid = true
  ): RaycastHit2D | null {
    return this.requireWorld().castRay(originX, originY, dirX, dirY, maxToi, solid);
  }

  async setGravity(x: number, y: number): Promise<void> {
    this.requireWorld().setGravity(x, y);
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

  private requireWorld(): NativeRapierWorld2D {
    if (!this.world) {
      throw new Error('OffThreadPhysicsClient2D has not been initialized.');
    }
    return this.world;
  }
}
