export const TRANSFORM_STRIDE = 7 as const;
export const TRANSFORM_2D_STRIDE = 4 as const;
export const COMMAND_STRIDE = 6 as const;
export const EVENT_STRIDE = 4 as const;

export enum BodyType {
  Fixed = 0,
  Dynamic = 1,
  KinematicPositionBased = 2,
  KinematicVelocityBased = 3,
}

export enum ShapeType {
  Cuboid = 0,
  Ball = 1,
  CapsuleY = 2,
  Cylinder = 3,
  HalfSpace = 4,
}

export enum JointType {
  Fixed = 0,
  Revolute = 1,
  Spherical = 2,
  Prismatic = 3,
  Spring = 4,
}

export enum CommandType {
  AddForce = 1,
  AddTorque = 2,
  ApplyImpulse = 3,
  ApplyTorqueImpulse = 4,
  SetLinvel = 5,
  SetAngvel = 6,
  SetNextKinematicTranslation = 7,
  SetNextKinematicRotation = 8,
  SetTranslation = 9,
  SetRotation = 10,
  ResetForces = 11,
  WakeUp = 12,
  Sleep = 13,
  RadialImpulse = 14,
}

export enum CollisionEventType {
  Started = 1,
  Stopped = 2,
  ContactForce = 3,
}

export enum CollisionEventFlags {
  None = 0,
  Sensor = 0x01,
  Removed = 0x02,
}

export enum ActiveEvents {
  None = 0,
  CollisionEvents = 0b0001,
  ContactForceEvents = 0b0010,
}

export type BodySlot = number & { readonly __brand: 'BodySlot' };
export type ColliderSlot = number & { readonly __brand: 'ColliderSlot' };
export type JointSlot = number & { readonly __brand: 'JointSlot' };

export function asBodySlot(raw: number): BodySlot {
  if (!Number.isInteger(raw) || raw < 0) {
    throw new RangeError(`Invalid BodySlot: ${raw}`);
  }
  return raw as BodySlot;
}

export function asColliderSlot(raw: number): ColliderSlot {
  if (!Number.isInteger(raw) || raw < 0) {
    throw new RangeError(`Invalid ColliderSlot: ${raw}`);
  }
  return raw as ColliderSlot;
}

export function asJointSlot(raw: number): JointSlot {
  if (!Number.isInteger(raw) || raw < 0) {
    throw new RangeError(`Invalid JointSlot: ${raw}`);
  }
  return raw as JointSlot;
}

export interface WorldConfig {
  gravityX?: number;
  gravityY?: number;
  gravityZ?: number;
  maxBodies?: number;
  maxCommands?: number;
  maxEvents?: number;
  timestep?: number;
}

export interface NativeRigidBodyDesc {
  bodyType: number;
  x?: number;
  y?: number;
  z?: number;
  qx?: number;
  qy?: number;
  qz?: number;
  qw?: number;
  linearDamping?: number;
  angularDamping?: number;
  gravityScale?: number;
  canSleep?: boolean;
  ccdEnabled?: boolean;
}

export interface NativeColliderDesc {
  shapeType: number;
  arg0: number;
  arg1?: number;
  arg2?: number;
  parentBody?: number;
  x?: number;
  y?: number;
  z?: number;
  friction?: number;
  restitution?: number;
  density?: number;
  isSensor?: boolean;
  activeEvents?: number;
}

export interface NativeJointDesc {
  jointType: number;
  bodyA: number;
  bodyB: number;
  anchorAx?: number;
  anchorAy?: number;
  anchorAz?: number;
  anchorBx?: number;
  anchorBy?: number;
  anchorBz?: number;
  axisX?: number;
  axisY?: number;
  axisZ?: number;
  restLength?: number;
  stiffness?: number;
  damping?: number;
  wakeUp?: boolean;
}

export type ColliderShape =
  | { readonly kind: 'cuboid'; readonly hx: number; readonly hy: number; readonly hz: number }
  | { readonly kind: 'ball'; readonly radius: number }
  | { readonly kind: 'capsuleY'; readonly halfHeight: number; readonly radius: number }
  | { readonly kind: 'cylinder'; readonly halfHeight: number; readonly radius: number }
  | { readonly kind: 'halfSpace'; readonly nx: number; readonly ny: number; readonly nz: number };

export interface ColliderOptions {
  readonly shape: ColliderShape;
  readonly parentBody?: BodySlot;
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
  readonly friction?: number;
  readonly restitution?: number;
  readonly density?: number;
  readonly isSensor?: boolean;
  readonly activeEvents?: number;
}

export interface RaycastHit {
  readonly colliderSlot: number;
  readonly bodySlot?: number;
  readonly toi: number;
  readonly pointX: number;
  readonly pointY: number;
  readonly pointZ: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
}

export interface NativeRapierWorld {
  readonly maxBodies: number;
  readonly maxCommands: number;
  readonly maxEvents: number;
  getTransformBuffer(): Float32Array;
  getCommandBuffer(): ArrayBuffer;
  getEventBuffer(): Uint32Array;
  createRigidBody(desc: NativeRigidBodyDesc): number;
  removeRigidBody(bodySlot: number): boolean;
  createCollider(desc: NativeColliderDesc): number;
  removeCollider(colliderSlot: number): boolean;
  createJoint(desc: NativeJointDesc): number;
  removeJoint(jointSlot: number): boolean;
  step(dt?: number, commandCount?: number): number;
  stepInto(
    dt: number,
    transformsOut: Float32Array,
    commandsIn: Uint32Array | Float32Array,
    commandCount: number,
    eventsOut: Uint32Array
  ): number;
  syncTransformsInto(transformsOut: Float32Array): void;
  castRay(
    originX: number,
    originY: number,
    originZ: number,
    dirX: number,
    dirY: number,
    dirZ: number,
    maxToi: number,
    solid?: boolean
  ): RaycastHit | null;
  setGravity(x: number, y: number, z: number): void;
  activeBodyCount(): number;
  bodyCount(): number;
  colliderCount(): number;
  jointCount(): number;
  clear(): void;
  dispose(): void;
}

export interface NativeRapierAddon {
  RapierWorld: new (config?: WorldConfig) => NativeRapierWorld;
  rapierVersion(): string;
  isParallelEnabled(): boolean;
  isDeterministicEnabled(): boolean;
  hasRapier2D(): boolean;
}

export function colliderOptionsToNative(options: ColliderOptions): NativeColliderDesc {
  const s = options.shape;
  let shapeType: ShapeType;
  let arg0: number;
  let arg1: number | undefined;
  let arg2: number | undefined;

  switch (s.kind) {
    case 'cuboid':
      shapeType = ShapeType.Cuboid;
      arg0 = s.hx;
      arg1 = s.hy;
      arg2 = s.hz;
      break;
    case 'ball':
      shapeType = ShapeType.Ball;
      arg0 = s.radius;
      break;
    case 'capsuleY':
      shapeType = ShapeType.CapsuleY;
      arg0 = s.halfHeight;
      arg1 = s.radius;
      break;
    case 'cylinder':
      shapeType = ShapeType.Cylinder;
      arg0 = s.halfHeight;
      arg1 = s.radius;
      break;
    case 'halfSpace':
      shapeType = ShapeType.HalfSpace;
      arg0 = s.nx;
      arg1 = s.ny;
      arg2 = s.nz;
      break;
    default: {
      const _exhaustive: never = s;
      throw new Error(`Unsupported collider shape: ${String(_exhaustive)}`);
    }
  }

  return {
    shapeType,
    arg0,
    arg1,
    arg2,
    parentBody: options.parentBody,
    x: options.x,
    y: options.y,
    z: options.z,
    friction: options.friction,
    restitution: options.restitution,
    density: options.density,
    isSensor: options.isSensor,
    activeEvents: options.activeEvents,
  };
}

const SCRATCH_F32 = new Float32Array(1);
const SCRATCH_U32 = new Uint32Array(SCRATCH_F32.buffer);

export function floatToBits(value: number): number {
  SCRATCH_F32[0] = value;
  return SCRATCH_U32[0];
}

export function bitsToFloat(bits: number): number {
  SCRATCH_U32[0] = bits;
  return SCRATCH_F32[0];
}

/**
 * Zero-allocation command batch packer writing directly into the shared
 * command `ArrayBuffer` via aliased `Uint32Array` and `Float32Array` views.
 */
export class CommandBatchEncoder {
  readonly u32: Uint32Array;
  readonly f32: Float32Array;
  readonly capacity: number;
  private count = 0;

  constructor(buffer: ArrayBuffer | SharedArrayBuffer, byteOffset = 0, wordLength?: number) {
    const words = wordLength ?? Math.floor((buffer.byteLength - byteOffset) / 4);
    this.u32 = new Uint32Array(buffer, byteOffset, words);
    this.f32 = new Float32Array(buffer, byteOffset, words);
    this.capacity = Math.floor(words / COMMAND_STRIDE);
  }

  get pendingCount(): number {
    return this.count;
  }

  reset(): void {
    this.count = 0;
  }

  pushRaw(
    cmdType: CommandType,
    slotOrParam: number,
    arg0: number,
    arg1: number,
    arg2: number,
    arg3: number
  ): boolean {
    if (this.count >= this.capacity) {
      return false;
    }
    const base = this.count * COMMAND_STRIDE;
    this.u32[base] = cmdType;
    this.u32[base + 1] = slotOrParam >>> 0;
    this.f32[base + 2] = arg0;
    this.f32[base + 3] = arg1;
    this.f32[base + 4] = arg2;
    this.f32[base + 5] = arg3;
    this.count += 1;
    return true;
  }

  addForce(body: BodySlot, fx: number, fy: number, fz: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.AddForce, body, fx, fy, fz, wakeUp ? 1 : 0);
  }

  addTorque(body: BodySlot, tx: number, ty: number, tz: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.AddTorque, body, tx, ty, tz, wakeUp ? 1 : 0);
  }

  applyImpulse(body: BodySlot, ix: number, iy: number, iz: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.ApplyImpulse, body, ix, iy, iz, wakeUp ? 1 : 0);
  }

  applyTorqueImpulse(body: BodySlot, tx: number, ty: number, tz: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.ApplyTorqueImpulse, body, tx, ty, tz, wakeUp ? 1 : 0);
  }

  setLinvel(body: BodySlot, vx: number, vy: number, vz: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.SetLinvel, body, vx, vy, vz, wakeUp ? 1 : 0);
  }

  setAngvel(body: BodySlot, wx: number, wy: number, wz: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.SetAngvel, body, wx, wy, wz, wakeUp ? 1 : 0);
  }

  setNextKinematicTranslation(body: BodySlot, x: number, y: number, z: number): boolean {
    return this.pushRaw(CommandType.SetNextKinematicTranslation, body, x, y, z, 0);
  }

  setNextKinematicRotation(body: BodySlot, qx: number, qy: number, qz: number, qw: number): boolean {
    return this.pushRaw(CommandType.SetNextKinematicRotation, body, qx, qy, qz, qw);
  }

  setTranslation(body: BodySlot, x: number, y: number, z: number, wakeUp = true): boolean {
    return this.pushRaw(CommandType.SetTranslation, body, x, y, z, wakeUp ? 1 : 0);
  }

  setRotation(body: BodySlot, qx: number, qy: number, qz: number, qw: number): boolean {
    return this.pushRaw(CommandType.SetRotation, body, qx, qy, qz, qw);
  }

  wakeUp(body: BodySlot, strong = true): boolean {
    return this.pushRaw(CommandType.WakeUp, body, strong ? 1 : 0, 0, 0, 0);
  }

  sleep(body: BodySlot): boolean {
    return this.pushRaw(CommandType.Sleep, body, 0, 0, 0, 0);
  }

  applyRadialImpulse(
    originX: number,
    originY: number,
    originZ: number,
    radius: number,
    strength: number
  ): boolean {
    return this.pushRaw(
      CommandType.RadialImpulse,
      floatToBits(radius),
      originX,
      originY,
      originZ,
      strength
    );
  }
}

export type CollisionEventCallback = (
  eventType: CollisionEventType,
  colliderA: ColliderSlot,
  colliderB: ColliderSlot,
  flagsOrForceBits: number
) => void;

export function forEachCollisionEvent(
  eventBuffer: Uint32Array,
  eventCount: number,
  visitor: CollisionEventCallback
): void {
  const maxEvents = Math.floor(eventBuffer.length / EVENT_STRIDE);
  const count = eventCount < maxEvents ? eventCount : maxEvents;
  for (let i = 0; i < count; i++) {
    const base = i * EVENT_STRIDE;
    visitor(
      eventBuffer[base] as CollisionEventType,
      eventBuffer[base + 1] as ColliderSlot,
      eventBuffer[base + 2] as ColliderSlot,
      eventBuffer[base + 3]
    );
  }
}

/**
 * High-level zero-allocation TypeScript wrapper around a single `NativeRapierWorld`.
 * Use this directly on the main thread or inside a custom worker; for built-in
 * double-buffered off-thread stepping, use `OffThreadPhysicsClient`.
 */
export class RapierPhysicsWorld {
  readonly native: NativeRapierWorld;
  readonly transforms: Float32Array;
  readonly commands: CommandBatchEncoder;
  readonly events: Uint32Array;
  private lastEventCount = 0;

  constructor(addon: NativeRapierAddon, config?: WorldConfig) {
    this.native = new addon.RapierWorld(config);
    this.transforms = this.native.getTransformBuffer();
    this.commands = new CommandBatchEncoder(this.native.getCommandBuffer());
    this.events = this.native.getEventBuffer();
  }

  get eventCount(): number {
    return this.lastEventCount;
  }

  get maxBodies(): number {
    return this.native.maxBodies;
  }

  createRigidBody(desc: NativeRigidBodyDesc): BodySlot {
    return asBodySlot(this.native.createRigidBody(desc));
  }

  removeRigidBody(slot: BodySlot): boolean {
    return this.native.removeRigidBody(slot);
  }

  createCollider(options: ColliderOptions): ColliderSlot {
    return asColliderSlot(this.native.createCollider(colliderOptionsToNative(options)));
  }

  createRawCollider(desc: NativeColliderDesc): ColliderSlot {
    return asColliderSlot(this.native.createCollider(desc));
  }

  removeCollider(slot: ColliderSlot): boolean {
    return this.native.removeCollider(slot);
  }

  createJoint(desc: NativeJointDesc): JointSlot {
    return asJointSlot(this.native.createJoint(desc));
  }

  removeJoint(slot: JointSlot): boolean {
    return this.native.removeJoint(slot);
  }

  step(dt?: number): number {
    const pending = this.commands.pendingCount;
    this.lastEventCount = this.native.step(dt, pending);
    this.commands.reset();
    return this.lastEventCount;
  }

  forEachEvent(visitor: CollisionEventCallback): void {
    forEachCollisionEvent(this.events, this.lastEventCount, visitor);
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
    return this.native.castRay(originX, originY, originZ, dirX, dirY, dirZ, maxToi, solid);
  }

  setGravity(x: number, y: number, z: number): void {
    this.native.setGravity(x, y, z);
  }

  activeBodyCount(): number {
    return this.native.activeBodyCount();
  }

  bodyCount(): number {
    return this.native.bodyCount();
  }

  colliderCount(): number {
    return this.native.colliderCount();
  }

  jointCount(): number {
    return this.native.jointCount();
  }

  clear(): void {
    this.commands.reset();
    this.lastEventCount = 0;
    this.native.clear();
  }

  dispose(): void {
    this.native.dispose();
  }
}

export function validateNativeAddon(candidate: unknown, sourceLabel: string): NativeRapierAddon {
  if (
    typeof candidate !== 'object' ||
    candidate === null ||
    typeof (candidate as Record<string, unknown>).RapierWorld !== 'function' ||
    typeof (candidate as Record<string, unknown>).rapierVersion !== 'function'
  ) {
    throw new Error(
      `Failed to load native rapier_napi addon from ${sourceLabel}: missing RapierWorld export.`
    );
  }
  return candidate as NativeRapierAddon;
}
