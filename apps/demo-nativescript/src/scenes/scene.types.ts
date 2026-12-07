import {
  ActiveEvents,
  BodySlot,
  BodySpawnItem,
  BodyType,
  OffThreadPhysicsClient,
  ShapeType,
} from '@herefishyfish/nativescript-rapier3d';

export type SceneKind = 'three' | 'pixi' | 'pixi2d';

export type VisualShapeKind = 'box' | 'sphere';

export interface TrackedBody {
  readonly slot: BodySlot;
  readonly shape: VisualShapeKind;
  readonly halfExtent: number;
  readonly colorHex: number;
}

export interface CanvasSurface {
  width: number;
  height: number;
  getContext(type: 'webgl2' | 'webgl', attrs?: Record<string, unknown>): WebGLRenderingContext | WebGL2RenderingContext | null;
}

export interface PhysicsDemoScene {
  readonly kind: SceneKind;
  attach(canvas: CanvasSurface, width: number, height: number): void;
  resize(width: number, height: number): void;
  syncVisualBodies(bodies: ReadonlyArray<TrackedBody>): void;
  render(transforms: Float32Array, bodies: ReadonlyArray<TrackedBody>, elapsedSec: number): void;
  handleCanvasTap(normalizedX: number, normalizedY: number): { worldX: number; worldY: number; worldZ: number };
  dispose(): void;
}

const PALETTE_HEX = [
  0x38bdf8,
  0xf97316,
  0x22c55e,
  0xeab308,
  0xa855f7,
  0xf43f5e,
  0x14b8a6,
];

export async function createArenaFloorAndWalls(physics: OffThreadPhysicsClient): Promise<void> {
  // Ground slab centered at y = -0.5 so top surface sits at y = 0.
  await physics.createRigidBody(
    { bodyType: BodyType.Fixed, x: 0, y: -0.5, z: 0 },
    {
      shapeType: ShapeType.Cuboid,
      arg0: 14,
      arg1: 0.5,
      arg2: 14,
      friction: 0.7,
      restitution: 0.25,
      activeEvents: ActiveEvents.CollisionEvents,
    }
  );

  // Subtle low arena curbs so bursts stay visible inside the camera frustum.
  const wallSpecs: ReadonlyArray<{ x: number; z: number; hx: number; hz: number }> = [
    { x: 0, z: -10, hx: 10.5, hz: 0.4 },
    { x: 0, z: 10, hx: 10.5, hz: 0.4 },
    { x: -10, z: 0, hx: 0.4, hz: 10.5 },
    { x: 10, z: 0, hx: 0.4, hz: 10.5 },
  ];

  for (const wall of wallSpecs) {
    await physics.createRigidBody(
      { bodyType: BodyType.Fixed, x: wall.x, y: 1.0, z: wall.z },
      {
        shapeType: ShapeType.Cuboid,
        arg0: wall.hx,
        arg1: 1.5,
        arg2: wall.hz,
        friction: 0.5,
        restitution: 0.4,
      }
    );
  }
}

export async function spawnDynamicBurst(
  physics: OffThreadPhysicsClient,
  count: number,
  originX: number,
  originY: number,
  originZ: number,
  seedOffset: number
): Promise<TrackedBody[]> {
  const items: BodySpawnItem[] = new Array(count);
  const meta: Array<{ shape: VisualShapeKind; halfExtent: number; colorHex: number }> = new Array(count);

  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  for (let i = 0; i < count; i++) {
    const idx = seedOffset + i;
    const isSphere = (idx & 1) === 1;
    const halfExtent = isSphere ? 0.42 : 0.4;
    const col = i % cols;
    const layer = Math.floor(i / cols);
    const jitterX = (((idx * 73) % 100) / 100 - 0.5) * 0.35;
    const jitterZ = (((idx * 41) % 100) / 100 - 0.5) * 0.35;

    const x = originX + (col - (cols - 1) * 0.5) * 0.95 + jitterX;
    const y = originY + layer * 0.95 + (i % 3) * 0.15;
    const z = originZ + ((layer % cols) - (cols - 1) * 0.5) * 0.85 + jitterZ;

    items[i] = {
      body: {
        bodyType: BodyType.Dynamic,
        x,
        y,
        z,
        linearDamping: 0.08,
        angularDamping: 0.1,
        canSleep: true,
      },
      collider: isSphere
        ? {
            shapeType: ShapeType.Ball,
            arg0: halfExtent,
            friction: 0.45,
            restitution: 0.45,
            density: 1.0,
            activeEvents: ActiveEvents.CollisionEvents,
          }
        : {
            shapeType: ShapeType.Cuboid,
            arg0: halfExtent,
            arg1: halfExtent,
            arg2: halfExtent,
            friction: 0.55,
            restitution: 0.25,
            density: 1.2,
            activeEvents: ActiveEvents.CollisionEvents,
          },
    };

    meta[i] = {
      shape: isSphere ? 'sphere' : 'box',
      halfExtent,
      colorHex: PALETTE_HEX[idx % PALETTE_HEX.length],
    };
  }

  const spawned = await physics.spawnBodiesBatch(items);
  const tracked: TrackedBody[] = new Array(spawned.bodySlots.length);
  for (let i = 0; i < spawned.bodySlots.length; i++) {
    tracked[i] = {
      slot: spawned.bodySlots[i],
      shape: meta[i].shape,
      halfExtent: meta[i].halfExtent,
      colorHex: meta[i].colorHex,
    };
  }
  return tracked;
}
