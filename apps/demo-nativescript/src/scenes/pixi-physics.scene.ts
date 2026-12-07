import * as PIXI from 'pixi.js';
import {
  Camera,
  Color,
  InstancedMesh3D,
  InstancedStandardMaterial,
  Light,
  LightingEnvironment,
  LightType,
  Mesh3D,
  Point3D,
  StandardMaterial,
} from 'pixi3d/pixi7';
import { TRANSFORM_STRIDE } from '@herefishyfish/nativescript-rapier3d';
import { CanvasSurface, PhysicsDemoScene, TrackedBody } from './scene.types';

interface PixiBodyBinding {
  readonly slot: number;
  readonly instance: InstancedMesh3D;
}

/**
 * Scene 2: PixiJS + Pixi3D instanced physics demo.
 *
 * Uses two GPU-instanced `Mesh3D` templates (cubes and spheres with 16x12
 * tessellation matching the Three.js scene) so all dynamic rigid bodies render
 * in two instanced WebGL draw calls with per-instance `InstancedStandardMaterial`
 * base colors, synced directly from the shared `[x, y, z, qx, qy, qz, qw]` slab.
 */
export class PixiPhysicsScene implements PhysicsDemoScene {
  readonly kind = 'pixi' as const;

  private app: PIXI.Application | null = null;
  private stage3d: PIXI.Container | null = null;
  private boxTemplate: Mesh3D | null = null;
  private sphereTemplate: Mesh3D | null = null;
  private readonly bindings: PixiBodyBinding[] = [];
  private readonly slotToBinding = new Map<number, PixiBodyBinding>();
  private keyLight: Light | null = null;
  private fillLight: Light | null = null;
  private readonly lookTarget = new Point3D(0, 2.0, 0);
  private readonly worldUp = new Point3D(0, 1, 0);

  attach(canvas: CanvasSurface, width: number, height: number): void {
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);

    const app = new PIXI.Application({
      view: canvas as unknown as PIXI.ICanvas,
      width: safeW,
      height: safeH,
      backgroundColor: 0x0b101b,
      antialias: true,
      autoStart: false,
      resolution: 1,
    });

    const stage3d = new PIXI.Container();
    app.stage.addChild(stage3d);

    Camera.main.position.set(0, 13.5, 20.5);
    Camera.main.transform.lookAt(this.lookTarget, this.worldUp);
    Camera.main.fieldOfView = 52;
    Camera.main.near = 0.1;
    Camera.main.far = 120;

    LightingEnvironment.main.lights.length = 0;

    const keyLight = new Light();
    keyLight.type = LightType.directional;
    keyLight.intensity = 2.6;
    keyLight.color = new Color(1, 0.98, 0.94);
    keyLight.rotationQuaternion.setEulerAngles(45, 32, 0);
    LightingEnvironment.main.lights.push(keyLight);

    const fillLight = new Light();
    fillLight.type = LightType.directional;
    fillLight.intensity = 1.1;
    fillLight.color = new Color(0.35, 0.72, 1.0);
    fillLight.rotationQuaternion.setEulerAngles(25, -135, 0);
    LightingEnvironment.main.lights.push(fillLight);

    // Ground platform mesh synced with static floor at y = -0.5
    const groundMat = new StandardMaterial();
    groundMat.baseColor = Color.fromHex('#172033');
    groundMat.roughness = 0.85;
    groundMat.metallic = 0.1;
    const ground = Mesh3D.createCube(groundMat);
    ground.scale.set(14, 0.5, 14);
    ground.position.set(0, -0.5, 0);
    stage3d.addChild(ground);

    // Two shared GPU-instanced templates (1 draw call for all boxes, 1 for all spheres).
    const boxMat = new StandardMaterial();
    boxMat.roughness = 0.45;
    boxMat.metallic = 0.12;
    const boxTemplate = Mesh3D.createCube(boxMat);
    boxTemplate.visible = false;
    stage3d.addChild(boxTemplate);

    const sphereMat = new StandardMaterial();
    sphereMat.roughness = 0.3;
    sphereMat.metallic = 0.25;
    const sphereTemplate = Mesh3D.createSphere(sphereMat, {
      radius: 1,
      segments: 16,
      rings: 12,
    });
    sphereTemplate.visible = false;
    stage3d.addChild(sphereTemplate);

    this.app = app;
    this.stage3d = stage3d;
    this.boxTemplate = boxTemplate;
    this.sphereTemplate = sphereTemplate;
    this.keyLight = keyLight;
    this.fillLight = fillLight;
  }

  resize(width: number, height: number): void {
    if (!this.app) {
      return;
    }
    this.app.renderer.resize(Math.max(1, width), Math.max(1, height));
  }

  syncVisualBodies(bodies: ReadonlyArray<TrackedBody>): void {
    const stage = this.stage3d;
    const boxTemplate = this.boxTemplate;
    const sphereTemplate = this.sphereTemplate;
    if (!stage || !boxTemplate || !sphereTemplate) {
      return;
    }

    const activeSlots = new Set<number>();
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      activeSlots.add(b.slot);
      if (this.slotToBinding.has(b.slot)) {
        continue;
      }

      const template = b.shape === 'sphere' ? sphereTemplate : boxTemplate;
      const instance = template.createInstance();
      const instMat = instance.material as InstancedStandardMaterial | undefined;
      if (instMat) {
        instMat.baseColor = Color.fromBytes(
          (b.colorHex >> 16) & 0xff,
          (b.colorHex >> 8) & 0xff,
          b.colorHex & 0xff
        );
      }
      instance.scale.set(b.halfExtent, b.halfExtent, b.halfExtent);
      stage.addChild(instance);

      const binding: PixiBodyBinding = { slot: b.slot, instance };
      this.bindings.push(binding);
      this.slotToBinding.set(b.slot, binding);
    }

    // Remove instances for despawned/reset bodies.
    for (let i = this.bindings.length - 1; i >= 0; i--) {
      const binding = this.bindings[i];
      if (!activeSlots.has(binding.slot)) {
        stage.removeChild(binding.instance);
        binding.instance.destroy(undefined);
        this.slotToBinding.delete(binding.slot);
        this.bindings.splice(i, 1);
      }
    }

    boxTemplate.visible = boxTemplate.instances.length > 0;
    sphereTemplate.visible = sphereTemplate.instances.length > 0;
  }

  render(transforms: Float32Array, _bodies: ReadonlyArray<TrackedBody>, elapsedSec: number): void {
    const app = this.app;
    if (!app) {
      return;
    }

    const orbitAngle = elapsedSec * 0.18;
    Camera.main.position.set(Math.sin(orbitAngle) * 20.5, 13.0, Math.cos(orbitAngle) * 20.5);
    Camera.main.transform.lookAt(this.lookTarget, this.worldUp);

    // Direct zero-allocation sync from the shared Float32Array physics transform slab.
    const count = this.bindings.length;
    for (let i = 0; i < count; i++) {
      const binding = this.bindings[i];
      const base = binding.slot * TRANSFORM_STRIDE;
      const inst = binding.instance;
      inst.position.set(transforms[base], transforms[base + 1], transforms[base + 2]);
      inst.rotationQuaternion.set(
        transforms[base + 3],
        transforms[base + 4],
        transforms[base + 5],
        transforms[base + 6]
      );
    }

    app.renderer.render(app.stage);
  }

  handleCanvasTap(
    normalizedX: number,
    normalizedY: number
  ): { worldX: number; worldY: number; worldZ: number } {
    const worldX = (normalizedX - 0.5) * 16;
    const worldZ = (normalizedY - 0.5) * 16;
    return {
      worldX: Math.max(-8, Math.min(8, worldX)),
      worldY: 0.8,
      worldZ: Math.max(-8, Math.min(8, worldZ)),
    };
  }

  dispose(): void {
    for (let i = 0; i < this.bindings.length; i++) {
      this.bindings[i].instance.destroy(undefined);
    }
    this.bindings.length = 0;
    this.slotToBinding.clear();

    if (this.boxTemplate) {
      this.boxTemplate.destroy();
      this.boxTemplate = null;
    }
    if (this.sphereTemplate) {
      this.sphereTemplate.destroy();
      this.sphereTemplate = null;
    }
    if (this.keyLight) {
      const idx = LightingEnvironment.main.lights.indexOf(this.keyLight);
      if (idx >= 0) LightingEnvironment.main.lights.splice(idx, 1);
      this.keyLight = null;
    }
    if (this.fillLight) {
      const idx = LightingEnvironment.main.lights.indexOf(this.fillLight);
      if (idx >= 0) LightingEnvironment.main.lights.splice(idx, 1);
      this.fillLight = null;
    }
    if (this.app) {
      this.app.destroy(false, { children: true });
      this.app = null;
    }
    this.stage3d = null;
  }
}
