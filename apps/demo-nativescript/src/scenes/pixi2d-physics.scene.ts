import * as PIXI from 'pixi.js';
import {
  ActiveEvents,
  BodySlot,
  BodySpawn2DItem,
  BodyType,
  OffThreadPhysicsClient2D,
  Shape2DType,
  TRANSFORM_2D_STRIDE,
} from '@herefishyfish/nativescript-rapier2d';
import { CanvasSurface, VisualShapeKind } from './scene.types';

export interface TrackedBody2D {
  readonly slot: BodySlot;
  readonly shape: VisualShapeKind;
  readonly halfExtent: number;
  readonly colorHex: number;
}

interface StaticRamp {
  readonly x: number;
  readonly y: number;
  readonly hx: number;
  readonly hy: number;
  readonly angle: number;
}

const ARENA_HALF_WIDTH = 10;
const ARENA_WALL_HEIGHT = 24;
const STATIC_RAMPS: ReadonlyArray<StaticRamp> = [
  { x: -4.2, y: 11.2, hx: 3.5, hy: 0.28, angle: -0.25 },
  { x: 4.2, y: 7.4, hx: 3.5, hy: 0.28, angle: 0.25 },
  { x: -3.2, y: 3.6, hx: 2.8, hy: 0.26, angle: -0.2 },
];

const PALETTE_2D = [
  0x38bdf8,
  0x34d399,
  0xfbbf24,
  0xf472b6,
  0xa78bfa,
  0xfb7185,
  0x2dd4bf,
  0xf97316,
] as const;

export async function createArena2DFloorAndRamps(
  physics: OffThreadPhysicsClient2D
): Promise<void> {
  // Floor
  await physics.createRigidBody(
    { bodyType: BodyType.Fixed, x: 0, y: -0.5 },
    {
      shapeType: Shape2DType.Cuboid,
      arg0: ARENA_HALF_WIDTH + 1,
      arg1: 0.5,
      friction: 0.7,
      restitution: 0.35,
      activeEvents: ActiveEvents.CollisionEvents,
    }
  );

  // Left & Right walls
  for (const side of [-1, 1]) {
    await physics.createRigidBody(
      { bodyType: BodyType.Fixed, x: side * (ARENA_HALF_WIDTH + 0.4), y: ARENA_WALL_HEIGHT * 0.5 },
      {
        shapeType: Shape2DType.Cuboid,
        arg0: 0.4,
        arg1: ARENA_WALL_HEIGHT * 0.5,
        friction: 0.5,
        restitution: 0.4,
      }
    );
  }

  // Angled static ramps for visual cascade
  for (const ramp of STATIC_RAMPS) {
    await physics.createRigidBody(
      { bodyType: BodyType.Fixed, x: ramp.x, y: ramp.y, angle: ramp.angle },
      {
        shapeType: Shape2DType.Cuboid,
        arg0: ramp.hx,
        arg1: ramp.hy,
        friction: 0.45,
        restitution: 0.45,
        activeEvents: ActiveEvents.CollisionEvents,
      }
    );
  }
}

export async function spawnDynamicBurst2D(
  physics: OffThreadPhysicsClient2D,
  count: number,
  originX: number,
  originY: number,
  seedOffset: number
): Promise<TrackedBody2D[]> {
  const items: BodySpawn2DItem[] = new Array(count);
  const shapes: VisualShapeKind[] = new Array(count);
  const extents: number[] = new Array(count);
  const colors: number[] = new Array(count);

  const cols = Math.max(1, Math.min(12, Math.ceil(Math.sqrt(count * 1.4))));
  for (let i = 0; i < count; i++) {
    const idx = seedOffset + i;
    const isSphere = (idx & 1) === 1;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const jitter = ((idx * 37) % 11 - 5) * 0.04;
    const x = originX + (col - (cols - 1) * 0.5) * 1.05 + jitter;
    const y = originY + row * 1.02;
    const halfExtent = isSphere ? 0.42 : 0.4;

    items[i] = {
      body: {
        bodyType: BodyType.Dynamic,
        x,
        y,
        angle: ((idx * 19) % 10) * 0.12,
        linearDamping: 0.04,
        angularDamping: 0.06,
        canSleep: true,
      },
      collider: isSphere
        ? {
            shapeType: Shape2DType.Ball,
            arg0: halfExtent,
            friction: 0.4,
            restitution: 0.52,
            density: 1.0,
            activeEvents: ActiveEvents.CollisionEvents,
          }
        : {
            shapeType: Shape2DType.Cuboid,
            arg0: halfExtent,
            arg1: halfExtent,
            friction: 0.55,
            restitution: 0.3,
            density: 1.2,
            activeEvents: ActiveEvents.CollisionEvents,
          },
    };
    shapes[i] = isSphere ? 'sphere' : 'box';
    extents[i] = halfExtent;
    colors[i] = PALETTE_2D[idx % PALETTE_2D.length];
  }

  const { bodySlots } = await physics.spawnBodiesBatch(items);
  const tracked: TrackedBody2D[] = new Array(bodySlots.length);
  for (let i = 0; i < bodySlots.length; i++) {
    tracked[i] = {
      slot: bodySlots[i],
      shape: shapes[i],
      halfExtent: extents[i],
      colorHex: colors[i],
    };
  }
  return tracked;
}

interface SpriteBinding2D {
  readonly slot: number;
  readonly sprite: PIXI.Sprite;
}

/**
 * Scene 3: PixiJS 2D physics scene driven directly by `nativescript-rapier2d`
 * (`OffThreadPhysicsClient2D` on a dedicated Rust `std::thread`, 4 floats/body `[x, y, angle, 0]`).
 */
export class Pixi2DPhysicsScene {
  readonly kind = 'pixi2d' as const;

  private app: PIXI.Application | null = null;
  private worldLayer: PIXI.Container | null = null;
  private bodyLayer: PIXI.Container | null = null;
  private boxTexture: PIXI.RenderTexture | null = null;
  private circleTexture: PIXI.RenderTexture | null = null;
  private readonly bindings: SpriteBinding2D[] = [];
  private readonly slotToBinding = new Map<number, SpriteBinding2D>();
  private viewportW = 1;
  private viewportH = 1;
  private pixelsPerMeter = 36;
  private originScreenX = 0;
  private floorScreenY = 0;

  attach(canvas: CanvasSurface, width: number, height: number): void {
    this.viewportW = Math.max(1, width);
    this.viewportH = Math.max(1, height);

    const app = new PIXI.Application({
      view: canvas as unknown as PIXI.ICanvas,
      width: this.viewportW,
      height: this.viewportH,
      backgroundColor: 0x0b101b,
      antialias: true,
      autoStart: false,
      resolution: 1,
    });

    this.computeProjection(this.viewportW, this.viewportH);

    // Pre-bake crisp white box & circle textures once (batched into 1 draw call via tinting).
    const boxG = new PIXI.Graphics();
    boxG.beginFill(0xffffff);
    boxG.drawRoundedRect(0, 0, 64, 64, 10);
    boxG.endFill();
    boxG.lineStyle(4, 0x0b101b, 0.32);
    boxG.drawRoundedRect(4, 4, 56, 56, 8);
    boxG.beginFill(0xffffff, 0.25);
    boxG.drawRect(10, 10, 44, 10);
    boxG.endFill();
    this.boxTexture = app.renderer.generateTexture(boxG, {
      resolution: 1,
      region: new PIXI.Rectangle(0, 0, 64, 64),
    });
    boxG.destroy();

    const circleG = new PIXI.Graphics();
    circleG.beginFill(0xffffff);
    circleG.drawCircle(32, 32, 30);
    circleG.endFill();
    circleG.lineStyle(4, 0x0b101b, 0.35);
    circleG.drawCircle(32, 32, 28);
    // Rotation indicator spoke so 2D angular velocity is immediately visible
    circleG.lineStyle(4, 0x0b101b, 0.55);
    circleG.moveTo(32, 32);
    circleG.lineTo(56, 32);
    this.circleTexture = app.renderer.generateTexture(circleG, {
      resolution: 1,
      region: new PIXI.Rectangle(0, 0, 64, 64),
    });
    circleG.destroy();

    const worldLayer = new PIXI.Container();
    app.stage.addChild(worldLayer);

    // Subtle background grid + static arena floor, walls, and angled ramps
    const arenaG = new PIXI.Graphics();
    this.drawArena(arenaG);
    worldLayer.addChild(arenaG);

    const bodyLayer = new PIXI.Container();
    worldLayer.addChild(bodyLayer);

    this.app = app;
    this.worldLayer = worldLayer;
    this.bodyLayer = bodyLayer;
  }

  private computeProjection(width: number, height: number): void {
    const scaleX = (width * 0.9) / (ARENA_HALF_WIDTH * 2);
    const scaleY = (height * 0.72) / 18;
    this.pixelsPerMeter = Math.max(12, Math.min(scaleX, scaleY));
    this.originScreenX = width * 0.5;
    this.floorScreenY = height * 0.82;
  }

  private worldToScreenX(wx: number): number {
    return this.originScreenX + wx * this.pixelsPerMeter;
  }

  private worldToScreenY(wy: number): number {
    return this.floorScreenY - wy * this.pixelsPerMeter;
  }

  private drawArena(g: PIXI.Graphics): void {
    const s = this.pixelsPerMeter;
    const left = this.worldToScreenX(-ARENA_HALF_WIDTH);
    const right = this.worldToScreenX(ARENA_HALF_WIDTH);
    const top = this.worldToScreenY(19);
    const bottom = this.worldToScreenY(0);

    // Subtle grid lines
    g.lineStyle(1, 0x1e293b, 0.55);
    for (let x = -ARENA_HALF_WIDTH; x <= ARENA_HALF_WIDTH; x += 2) {
      const sx = this.worldToScreenX(x);
      g.moveTo(sx, top);
      g.lineTo(sx, bottom);
    }
    for (let y = 0; y <= 18; y += 2) {
      const sy = this.worldToScreenY(y);
      g.moveTo(left, sy);
      g.lineTo(right, sy);
    }

    // Floor & side walls
    g.lineStyle(0);
    g.beginFill(0x1e293b);
    g.drawRoundedRect(left - 0.8 * s, bottom, (ARENA_HALF_WIDTH * 2 + 1.6) * s, 0.9 * s, 6);
    g.drawRect(left - 0.8 * s, top, 0.8 * s, bottom - top);
    g.drawRect(right, top, 0.8 * s, bottom - top);
    g.endFill();

    g.lineStyle(2, 0x38bdf8, 0.7);
    g.moveTo(left, bottom);
    g.lineTo(right, bottom);

    // Static angled ramps
    for (const ramp of STATIC_RAMPS) {
      const cx = this.worldToScreenX(ramp.x);
      const cy = this.worldToScreenY(ramp.y);
      const cos = Math.cos(-ramp.angle);
      const sin = Math.sin(-ramp.angle);
      const hw = ramp.hx * s;
      const hh = ramp.hy * s;
      const corners = [
        [-hw, -hh],
        [hw, -hh],
        [hw, hh],
        [-hw, hh],
      ];
      g.lineStyle(2, 0x38bdf8, 0.85);
      g.beginFill(0x1e293b, 0.95);
      for (let i = 0; i < corners.length; i++) {
        const [lx, ly] = corners[i];
        const px = cx + lx * cos - ly * sin;
        const py = cy + lx * sin + ly * cos;
        if (i === 0) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.closePath();
      g.endFill();
    }
  }

  syncVisualBodies(bodies: ReadonlyArray<TrackedBody2D>): void {
    if (!this.bodyLayer || !this.boxTexture || !this.circleTexture) {
      return;
    }

    const activeSlots = new Set<number>();
    for (let i = 0; i < bodies.length; i++) {
      activeSlots.add(bodies[i].slot);
    }

    for (let i = this.bindings.length - 1; i >= 0; i--) {
      const binding = this.bindings[i];
      if (!activeSlots.has(binding.slot)) {
        this.bodyLayer.removeChild(binding.sprite);
        binding.sprite.destroy();
        this.slotToBinding.delete(binding.slot);
        this.bindings.splice(i, 1);
      }
    }

    const s = this.pixelsPerMeter;
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      if (this.slotToBinding.has(b.slot)) {
        continue;
      }
      const tex = b.shape === 'sphere' ? this.circleTexture : this.boxTexture;
      const sprite = new PIXI.Sprite(tex);
      sprite.anchor.set(0.5);
      sprite.tint = b.colorHex;
      const diameterPx = b.halfExtent * 2 * s;
      sprite.width = diameterPx;
      sprite.height = diameterPx;
      this.bodyLayer.addChild(sprite);

      const binding: SpriteBinding2D = { slot: b.slot, sprite };
      this.bindings.push(binding);
      this.slotToBinding.set(b.slot, binding);
    }
  }

  render(transforms: Float32Array): void {
    if (!this.app) {
      return;
    }
    const s = this.pixelsPerMeter;
    const ox = this.originScreenX;
    const fy = this.floorScreenY;

    for (let i = 0; i < this.bindings.length; i++) {
      const { slot, sprite } = this.bindings[i];
      const base = slot * TRANSFORM_2D_STRIDE;
      sprite.x = ox + transforms[base] * s;
      sprite.y = fy - transforms[base + 1] * s;
      sprite.rotation = -transforms[base + 2];
    }

    this.app.renderer.render(this.app.stage);
  }

  handleCanvasTap(normX: number, normY: number): { worldX: number; worldY: number } {
    const sx = normX * this.viewportW;
    const sy = normY * this.viewportH;
    return {
      worldX: (sx - this.originScreenX) / this.pixelsPerMeter,
      worldY: (this.floorScreenY - sy) / this.pixelsPerMeter,
    };
  }

  dispose(): void {
    for (let i = 0; i < this.bindings.length; i++) {
      this.bindings[i].sprite.destroy();
    }
    this.bindings.length = 0;
    this.slotToBinding.clear();
    if (this.boxTexture) {
      this.boxTexture.destroy(true);
      this.boxTexture = null;
    }
    if (this.circleTexture) {
      this.circleTexture.destroy(true);
      this.circleTexture = null;
    }
    if (this.app) {
      this.app.destroy(false, { children: true, texture: false, baseTexture: false });
      this.app = null;
    }
    this.worldLayer = null;
    this.bodyLayer = null;
  }
}
