import {
  ActiveEvents,
  BodySlot,
  BodyType,
  ColliderOptions,
  ColliderSlot,
  CollisionEventType,
  JointSlot,
  JointType,
  NativeJointDesc,
  NativeRigidBodyDesc,
  RapierPhysicsWorld,
  TRANSFORM_STRIDE,
  WorldConfig,
  bitsToFloat,
} from './common';
import { loadRapierAddon } from './index';

export interface Vector {
  x: number;
  y: number;
  z: number;
}

export interface Rotation {
  x: number;
  y: number;
  z: number;
  w: number;
}

export class Vector3 implements Vector {
  constructor(
    public x: number,
    public y: number,
    public z: number
  ) {}
}

export class Quaternion implements Rotation {
  constructor(
    public x: number,
    public y: number,
    public z: number,
    public w: number
  ) {}
}

export const RigidBodyType = BodyType;

/**
 * No-op async initializer matching `@dimforge/rapier3d-compat`'s `await RAPIER.init()`.
 * Native N-API loads synchronously; calling `init()` ensures the addon is validated early.
 */
export async function init(): Promise<void> {
  loadRapierAddon();
}

export function version(): string {
  return loadRapierAddon().rapierVersion();
}

export class RigidBodyDesc {
  readonly status: BodyType;
  translation: Vector = { x: 0, y: 0, z: 0 };
  rotation: Rotation = { x: 0, y: 0, z: 0, w: 1 };
  linvel: Vector = { x: 0, y: 0, z: 0 };
  angvel: Vector = { x: 0, y: 0, z: 0 };
  linearDamping = 0;
  angularDamping = 0;
  gravityScale = 1;
  canSleep = true;
  ccdEnabled = false;
  userData: unknown = undefined;
  private hasInitialLinvel = false;
  private hasInitialAngvel = false;

  constructor(status: BodyType) {
    this.status = status;
  }

  static dynamic(): RigidBodyDesc {
    return new RigidBodyDesc(BodyType.Dynamic);
  }

  static fixed(): RigidBodyDesc {
    return new RigidBodyDesc(BodyType.Fixed);
  }

  static kinematicPositionBased(): RigidBodyDesc {
    return new RigidBodyDesc(BodyType.KinematicPositionBased);
  }

  static kinematicVelocityBased(): RigidBodyDesc {
    return new RigidBodyDesc(BodyType.KinematicVelocityBased);
  }

  setTranslation(x: number, y: number, z: number): this {
    this.translation = { x, y, z };
    return this;
  }

  setRotation(rot: Rotation): this {
    this.rotation = { x: rot.x, y: rot.y, z: rot.z, w: rot.w };
    return this;
  }

  setLinvel(x: number, y: number, z: number): this {
    this.linvel = { x, y, z };
    this.hasInitialLinvel = true;
    return this;
  }

  setAngvel(vel: Vector): this {
    this.angvel = { x: vel.x, y: vel.y, z: vel.z };
    this.hasInitialAngvel = true;
    return this;
  }

  setLinearDamping(damping: number): this {
    this.linearDamping = damping;
    return this;
  }

  setAngularDamping(damping: number): this {
    this.angularDamping = damping;
    return this;
  }

  setGravityScale(scale: number): this {
    this.gravityScale = scale;
    return this;
  }

  setCanSleep(canSleep: boolean): this {
    this.canSleep = canSleep;
    return this;
  }

  setCcdEnabled(enabled: boolean): this {
    this.ccdEnabled = enabled;
    return this;
  }

  setUserData(data: unknown): this {
    this.userData = data;
    return this;
  }

  /** @internal */
  toNativeDesc(): NativeRigidBodyDesc {
    return {
      bodyType: this.status,
      x: this.translation.x,
      y: this.translation.y,
      z: this.translation.z,
      qx: this.rotation.x,
      qy: this.rotation.y,
      qz: this.rotation.z,
      qw: this.rotation.w,
      linearDamping: this.linearDamping,
      angularDamping: this.angularDamping,
      gravityScale: this.gravityScale,
      canSleep: this.canSleep,
      ccdEnabled: this.ccdEnabled,
    };
  }

  /** @internal */
  get _hasInitialLinvel(): boolean {
    return this.hasInitialLinvel;
  }

  /** @internal */
  get _hasInitialAngvel(): boolean {
    return this.hasInitialAngvel;
  }
}

export class ColliderDesc {
  readonly shape: ColliderOptions['shape'];
  translation: Vector = { x: 0, y: 0, z: 0 };
  friction = 0.5;
  restitution = 0.0;
  density: number | undefined = undefined;
  isSensor = false;
  activeEvents: number = ActiveEvents.CollisionEvents;

  constructor(shape: ColliderOptions['shape']) {
    this.shape = shape;
  }

  static cuboid(hx: number, hy: number, hz: number): ColliderDesc {
    return new ColliderDesc({ kind: 'cuboid', hx, hy, hz });
  }

  static ball(radius: number): ColliderDesc {
    return new ColliderDesc({ kind: 'ball', radius });
  }

  static capsule(halfHeight: number, radius: number): ColliderDesc {
    return new ColliderDesc({ kind: 'capsuleY', halfHeight, radius });
  }

  static cylinder(halfHeight: number, radius: number): ColliderDesc {
    return new ColliderDesc({ kind: 'cylinder', halfHeight, radius });
  }

  static halfspace(normal: Vector): ColliderDesc {
    return new ColliderDesc({ kind: 'halfSpace', nx: normal.x, ny: normal.y, nz: normal.z });
  }

  setTranslation(x: number, y: number, z: number): this {
    this.translation = { x, y, z };
    return this;
  }

  setFriction(friction: number): this {
    this.friction = friction;
    return this;
  }

  setRestitution(restitution: number): this {
    this.restitution = restitution;
    return this;
  }

  setDensity(density: number): this {
    this.density = density;
    return this;
  }

  setMass(mass: number): this {
    // Approximate unit-volume density fallback when callers use setMass on primitives.
    this.density = Math.max(0.0001, mass);
    return this;
  }

  setSensor(isSensor: boolean): this {
    this.isSensor = isSensor;
    return this;
  }

  setActiveEvents(events: number): this {
    this.activeEvents = events;
    return this;
  }

  /** @internal */
  toColliderOptions(parentBody?: BodySlot): ColliderOptions {
    return {
      shape: this.shape,
      parentBody,
      x: this.translation.x,
      y: this.translation.y,
      z: this.translation.z,
      friction: this.friction,
      restitution: this.restitution,
      density: this.density,
      isSensor: this.isSensor,
      activeEvents: this.activeEvents,
    };
  }
}

export class JointData {
  readonly jointType: JointType;
  readonly anchor1: Vector;
  readonly anchor2: Vector;
  readonly axis?: Vector;
  readonly restLength?: number;
  readonly stiffness?: number;
  readonly damping?: number;

  private constructor(params: {
    jointType: JointType;
    anchor1: Vector;
    anchor2: Vector;
    axis?: Vector;
    restLength?: number;
    stiffness?: number;
    damping?: number;
  }) {
    this.jointType = params.jointType;
    this.anchor1 = params.anchor1;
    this.anchor2 = params.anchor2;
    this.axis = params.axis;
    this.restLength = params.restLength;
    this.stiffness = params.stiffness;
    this.damping = params.damping;
  }

  static fixed(
    anchor1: Vector,
    _frame1: Rotation,
    anchor2: Vector,
    _frame2: Rotation
  ): JointData {
    return new JointData({ jointType: JointType.Fixed, anchor1, anchor2 });
  }

  static revolute(anchor1: Vector, anchor2: Vector, axis: Vector): JointData {
    return new JointData({ jointType: JointType.Revolute, anchor1, anchor2, axis });
  }

  static spherical(anchor1: Vector, anchor2: Vector): JointData {
    return new JointData({ jointType: JointType.Spherical, anchor1, anchor2 });
  }

  static prismatic(anchor1: Vector, anchor2: Vector, axis: Vector): JointData {
    return new JointData({ jointType: JointType.Prismatic, anchor1, anchor2, axis });
  }

  static spring(
    restLength: number,
    stiffness: number,
    damping: number,
    anchor1: Vector,
    anchor2: Vector
  ): JointData {
    return new JointData({
      jointType: JointType.Spring,
      anchor1,
      anchor2,
      restLength,
      stiffness,
      damping,
    });
  }

  /** @internal */
  toNativeDesc(bodyA: BodySlot, bodyB: BodySlot, wakeUp: boolean): NativeJointDesc {
    return {
      jointType: this.jointType,
      bodyA,
      bodyB,
      anchorAx: this.anchor1.x,
      anchorAy: this.anchor1.y,
      anchorAz: this.anchor1.z,
      anchorBx: this.anchor2.x,
      anchorBy: this.anchor2.y,
      anchorBz: this.anchor2.z,
      axisX: this.axis?.x,
      axisY: this.axis?.y,
      axisZ: this.axis?.z,
      restLength: this.restLength,
      stiffness: this.stiffness,
      damping: this.damping,
      wakeUp,
    };
  }
}

export class Ray {
  constructor(
    public origin: Vector,
    public dir: Vector
  ) {}

  pointAt(t: number): Vector3 {
    return new Vector3(
      this.origin.x + this.dir.x * t,
      this.origin.y + this.dir.y * t,
      this.origin.z + this.dir.z * t
    );
  }
}

export interface RayColliderHit {
  readonly collider: Collider;
  readonly timeOfImpact: number;
  readonly toi: number;
}

export interface RayColliderIntersection extends RayColliderHit {
  readonly normal: Vector3;
}

export class RigidBody {
  readonly handle: BodySlot;
  userData: unknown;
  private readonly world: RapierPhysicsWorld;
  private readonly bodyType: BodyType;
  private valid = true;

  /** @internal */
  constructor(
    world: RapierPhysicsWorld,
    slot: BodySlot,
    bodyType: BodyType,
    userData?: unknown
  ) {
    this.world = world;
    this.handle = slot;
    this.bodyType = bodyType;
    this.userData = userData;
  }

  isValid(): boolean {
    return this.valid;
  }

  /** @internal */
  _invalidate(): void {
    this.valid = false;
  }

  bodyTypeValue(): BodyType {
    return this.bodyType;
  }

  isDynamic(): boolean {
    return this.bodyType === BodyType.Dynamic;
  }

  isFixed(): boolean {
    return this.bodyType === BodyType.Fixed;
  }

  isKinematic(): boolean {
    return (
      this.bodyType === BodyType.KinematicPositionBased ||
      this.bodyType === BodyType.KinematicVelocityBased
    );
  }

  translation(): Vector3 {
    const base = this.handle * TRANSFORM_STRIDE;
    const t = this.world.transforms;
    return new Vector3(t[base], t[base + 1], t[base + 2]);
  }

  rotation(): Quaternion {
    const base = this.handle * TRANSFORM_STRIDE;
    const t = this.world.transforms;
    return new Quaternion(t[base + 3], t[base + 4], t[base + 5], t[base + 6]);
  }

  setTranslation(tra: Vector, wakeUp = true): void {
    const base = this.handle * TRANSFORM_STRIDE;
    this.world.transforms[base] = tra.x;
    this.world.transforms[base + 1] = tra.y;
    this.world.transforms[base + 2] = tra.z;
    this.world.commands.setTranslation(this.handle, tra.x, tra.y, tra.z, wakeUp);
  }

  setRotation(rot: Rotation, _wakeUp = true): void {
    const base = this.handle * TRANSFORM_STRIDE;
    this.world.transforms[base + 3] = rot.x;
    this.world.transforms[base + 4] = rot.y;
    this.world.transforms[base + 5] = rot.z;
    this.world.transforms[base + 6] = rot.w;
    this.world.commands.setRotation(this.handle, rot.x, rot.y, rot.z, rot.w);
  }

  setNextKinematicTranslation(tra: Vector): void {
    this.world.commands.setNextKinematicTranslation(this.handle, tra.x, tra.y, tra.z);
  }

  setNextKinematicRotation(rot: Rotation): void {
    this.world.commands.setNextKinematicRotation(this.handle, rot.x, rot.y, rot.z, rot.w);
  }

  addForce(force: Vector, wakeUp = true): void {
    this.world.commands.addForce(this.handle, force.x, force.y, force.z, wakeUp);
  }

  addTorque(torque: Vector, wakeUp = true): void {
    this.world.commands.addTorque(this.handle, torque.x, torque.y, torque.z, wakeUp);
  }

  applyImpulse(impulse: Vector, wakeUp = true): void {
    this.world.commands.applyImpulse(this.handle, impulse.x, impulse.y, impulse.z, wakeUp);
  }

  applyTorqueImpulse(torqueImpulse: Vector, wakeUp = true): void {
    this.world.commands.applyTorqueImpulse(
      this.handle,
      torqueImpulse.x,
      torqueImpulse.y,
      torqueImpulse.z,
      wakeUp
    );
  }

  setLinvel(vel: Vector, wakeUp = true): void {
    this.world.commands.setLinvel(this.handle, vel.x, vel.y, vel.z, wakeUp);
  }

  setAngvel(vel: Vector, wakeUp = true): void {
    this.world.commands.setAngvel(this.handle, vel.x, vel.y, vel.z, wakeUp);
  }

  resetForces(wakeUp = true): void {
    this.world.commands.pushRaw(11, this.handle, wakeUp ? 1 : 0, 0, 0, 0);
  }

  resetTorques(wakeUp = true): void {
    this.world.commands.pushRaw(11, this.handle, wakeUp ? 1 : 0, 0, 0, 0);
  }

  wakeUp(): void {
    this.world.commands.wakeUp(this.handle, true);
  }

  sleep(): void {
    this.world.commands.sleep(this.handle);
  }
}

export class Collider {
  readonly handle: ColliderSlot;
  private readonly parentBody: RigidBody | null;
  private readonly sensor: boolean;
  private valid = true;

  /** @internal */
  constructor(slot: ColliderSlot, parentBody: RigidBody | null, isSensor: boolean) {
    this.handle = slot;
    this.parentBody = parentBody;
    this.sensor = isSensor;
  }

  parent(): RigidBody | null {
    return this.parentBody;
  }

  isSensor(): boolean {
    return this.sensor;
  }

  isValid(): boolean {
    return this.valid;
  }

  /** @internal */
  _invalidate(): void {
    this.valid = false;
  }
}

export class ImpulseJoint {
  readonly handle: JointSlot;
  private readonly a: RigidBody;
  private readonly b: RigidBody;
  private valid = true;

  /** @internal */
  constructor(slot: JointSlot, body1: RigidBody, body2: RigidBody) {
    this.handle = slot;
    this.a = body1;
    this.b = body2;
  }

  body1(): RigidBody {
    return this.a;
  }

  body2(): RigidBody {
    return this.b;
  }

  isValid(): boolean {
    return this.valid;
  }

  /** @internal */
  _invalidate(): void {
    this.valid = false;
  }
}

interface QueuedCollisionEvent {
  readonly handle1: number;
  readonly handle2: number;
  readonly started: boolean;
}

interface QueuedContactForceEvent {
  readonly handle1: number;
  readonly handle2: number;
  readonly totalForceMagnitude: number;
}

export class EventQueue {
  readonly autoDrain: boolean;
  private collisions: QueuedCollisionEvent[] = [];
  private contactForces: QueuedContactForceEvent[] = [];

  constructor(autoDrain: boolean) {
    this.autoDrain = autoDrain;
  }

  /** @internal */
  _collectFromWorld(world: RapierPhysicsWorld): void {
    if (this.autoDrain) {
      this.collisions.length = 0;
      this.contactForces.length = 0;
    }
    world.forEachEvent((type, a, b, flagsOrBits) => {
      if (type === CollisionEventType.Started) {
        this.collisions.push({ handle1: a, handle2: b, started: true });
      } else if (type === CollisionEventType.Stopped) {
        this.collisions.push({ handle1: a, handle2: b, started: false });
      } else if (type === CollisionEventType.ContactForce) {
        this.contactForces.push({
          handle1: a,
          handle2: b,
          totalForceMagnitude: bitsToFloat(flagsOrBits),
        });
      }
    });
  }

  drainCollisionEvents(callback: (handle1: number, handle2: number, started: boolean) => void): void {
    const items = this.collisions;
    this.collisions = [];
    for (let i = 0; i < items.length; i++) {
      const e = items[i];
      callback(e.handle1, e.handle2, e.started);
    }
  }

  drainContactForceEvents(
    callback: (event: {
      collider1: () => number;
      collider2: () => number;
      totalForceMagnitude: () => number;
    }) => void
  ): void {
    const items = this.contactForces;
    this.contactForces = [];
    for (let i = 0; i < items.length; i++) {
      const e = items[i];
      callback({
        collider1: () => e.handle1,
        collider2: () => e.handle2,
        totalForceMagnitude: () => e.totalForceMagnitude,
      });
    }
  }

  clear(): void {
    this.collisions.length = 0;
    this.contactForces.length = 0;
  }

  free(): void {
    this.clear();
  }
}

/**
 * Drop-in `@dimforge/rapier3d`-compatible `World` facade backed directly by
 * native N-API `RapierPhysicsWorld`, Rayon multi-threading, and zero-copy slabs.
 */
export class World {
  /** Direct access to the underlying zero-allocation slab world for hot rendering paths. */
  readonly raw: RapierPhysicsWorld;
  /** Contiguous `Float32Array` transform slab (`maxBodies * 7`: `[x, y, z, qx, qy, qz, qw]`). */
  readonly transforms: Float32Array;

  private _gravity: Vector3;
  private _timestep: number;
  private readonly bodies = new Map<number, RigidBody>();
  private readonly colliders = new Map<number, Collider>();
  private readonly joints = new Map<number, ImpulseJoint>();

  constructor(gravity: Vector, config?: Omit<WorldConfig, 'gravityX' | 'gravityY' | 'gravityZ'>) {
    this._gravity = new Vector3(gravity.x, gravity.y, gravity.z);
    this._timestep = config?.timestep ?? 1 / 60;
    this.raw = new RapierPhysicsWorld(loadRapierAddon(), {
      ...config,
      gravityX: gravity.x,
      gravityY: gravity.y,
      gravityZ: gravity.z,
      timestep: this._timestep,
    });
    this.transforms = this.raw.transforms;
  }

  get gravity(): Vector3 {
    return this._gravity;
  }

  set gravity(g: Vector) {
    this._gravity = new Vector3(g.x, g.y, g.z);
    this.raw.setGravity(g.x, g.y, g.z);
  }

  get timestep(): number {
    return this._timestep;
  }

  set timestep(dt: number) {
    this._timestep = dt;
  }

  createRigidBody(desc: RigidBodyDesc): RigidBody {
    const slot = this.raw.createRigidBody(desc.toNativeDesc());
    const body = new RigidBody(this.raw, slot, desc.status, desc.userData);
    if (desc._hasInitialLinvel) {
      body.setLinvel(desc.linvel, true);
    }
    if (desc._hasInitialAngvel) {
      body.setAngvel(desc.angvel, true);
    }
    this.bodies.set(slot, body);
    return body;
  }

  removeRigidBody(body: RigidBody): void {
    this.raw.removeRigidBody(body.handle);
    body._invalidate();
    this.bodies.delete(body.handle);
    for (const [colHandle, col] of this.colliders) {
      if (col.parent() === body) {
        col._invalidate();
        this.colliders.delete(colHandle);
      }
    }
  }

  getRigidBody(handle: number): RigidBody | null {
    return this.bodies.get(handle) ?? null;
  }

  forEachRigidBody(callback: (body: RigidBody) => void): void {
    for (const body of this.bodies.values()) {
      callback(body);
    }
  }

  createCollider(desc: ColliderDesc, parent?: RigidBody): Collider {
    const slot = this.raw.createCollider(desc.toColliderOptions(parent?.handle));
    const collider = new Collider(slot, parent ?? null, desc.isSensor);
    this.colliders.set(slot, collider);
    return collider;
  }

  removeCollider(collider: Collider, _wakeUpParent = true): void {
    this.raw.removeCollider(collider.handle);
    collider._invalidate();
    this.colliders.delete(collider.handle);
  }

  getCollider(handle: number): Collider | null {
    return this.colliders.get(handle) ?? null;
  }

  createImpulseJoint(
    params: JointData,
    body1: RigidBody,
    body2: RigidBody,
    wakeUp = true
  ): ImpulseJoint {
    const slot = this.raw.createJoint(params.toNativeDesc(body1.handle, body2.handle, wakeUp));
    const joint = new ImpulseJoint(slot, body1, body2);
    this.joints.set(slot, joint);
    return joint;
  }

  removeImpulseJoint(joint: ImpulseJoint, _wakeUp = true): void {
    this.raw.removeJoint(joint.handle);
    joint._invalidate();
    this.joints.delete(joint.handle);
  }

  step(eventQueue?: EventQueue): void {
    this.raw.step(this._timestep);
    if (eventQueue) {
      eventQueue._collectFromWorld(this.raw);
    }
  }

  castRay(ray: Ray, maxToi: number, solid: boolean): RayColliderHit | null {
    const hit = this.raw.castRay(
      ray.origin.x,
      ray.origin.y,
      ray.origin.z,
      ray.dir.x,
      ray.dir.y,
      ray.dir.z,
      maxToi,
      solid
    );
    if (!hit) return null;
    const collider = this.colliders.get(hit.colliderSlot);
    if (!collider) return null;
    return { collider, timeOfImpact: hit.toi, toi: hit.toi };
  }

  castRayAndGetNormal(ray: Ray, maxToi: number, solid: boolean): RayColliderIntersection | null {
    const hit = this.raw.castRay(
      ray.origin.x,
      ray.origin.y,
      ray.origin.z,
      ray.dir.x,
      ray.dir.y,
      ray.dir.z,
      maxToi,
      solid
    );
    if (!hit) return null;
    const collider = this.colliders.get(hit.colliderSlot);
    if (!collider) return null;
    return {
      collider,
      timeOfImpact: hit.toi,
      toi: hit.toi,
      normal: new Vector3(hit.normalX, hit.normalY, hit.normalZ),
    };
  }

  free(): void {
    for (const b of this.bodies.values()) b._invalidate();
    for (const c of this.colliders.values()) c._invalidate();
    for (const j of this.joints.values()) j._invalidate();
    this.bodies.clear();
    this.colliders.clear();
    this.joints.clear();
    this.raw.dispose();
  }
}

const RAPIER = {
  init,
  version,
  ActiveEvents,
  RigidBodyType,
  Vector3,
  Quaternion,
  RigidBodyDesc,
  ColliderDesc,
  JointData,
  Ray,
  RigidBody,
  Collider,
  ImpulseJoint,
  EventQueue,
  World,
};

export default RAPIER;
