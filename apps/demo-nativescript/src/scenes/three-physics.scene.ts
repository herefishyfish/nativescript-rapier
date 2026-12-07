import * as THREE from 'three';
import { TRANSFORM_STRIDE } from '@herefishyfish/nativescript-rapier3d';
import { CanvasSurface, PhysicsDemoScene, TrackedBody } from './scene.types';

const MAX_INSTANCES_PER_SHAPE = 1024;

/**
 * Scene 1: Three.js 3D physics stress test.
 *
 * Renders 200+ rigid bodies through two `THREE.InstancedMesh` batches (boxes and
 * spheres) so all transform matrices upload in two draw calls per frame with
 * zero per-body JavaScript allocations.
 */
export class ThreePhysicsScene implements PhysicsDemoScene {
  readonly kind = 'three' as const;

  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private boxMesh: THREE.InstancedMesh | null = null;
  private sphereMesh: THREE.InstancedMesh | null = null;

  // Scratch math objects reused across every body and frame (zero allocations).
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchScale = new THREE.Vector3(1, 1, 1);
  private readonly scratchMat = new THREE.Matrix4();
  private readonly scratchColor = new THREE.Color();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly rayHitPoint = new THREE.Vector3();

  // Cached compact index tables mapping instance index -> physics body slot.
  private readonly boxSlots = new Uint32Array(MAX_INSTANCES_PER_SHAPE);
  private readonly sphereSlots = new Uint32Array(MAX_INSTANCES_PER_SHAPE);
  private boxCount = 0;
  private sphereCount = 0;

  attach(canvas: CanvasSurface, width: number, height: number): void {
    const context =
      canvas.getContext('webgl2', { antialias: true, alpha: false }) ??
      canvas.getContext('webgl', { antialias: true, alpha: false });

    if (!context) {
      throw new Error('Unable to acquire WebGL context from @nativescript/canvas for Three.js.');
    }

    const renderer = new THREE.WebGLRenderer({
      context,
      canvas: canvas as unknown as HTMLCanvasElement,
      antialias: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(1);
    renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    renderer.shadowMap.enabled = false;
    renderer.setClearColor(0x0b101b, 1);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x0b101b, 26, 60);

    const camera = new THREE.PerspectiveCamera(
      52,
      Math.max(1, width) / Math.max(1, height),
      0.1,
      120
    );
    camera.position.set(0, 13.5, 20.5);
    camera.lookAt(0, 2.0, 0);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.9);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xffffff, 1.35);
    sun.position.set(12, 24, 14);
    scene.add(sun);

    const rim = new THREE.DirectionalLight(0x38bdf8, 0.45);
    rim.position.set(-14, 10, -12);
    scene.add(rim);

    // Arena floor mesh
    const floorGeom = new THREE.BoxGeometry(28, 1, 28);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x172033,
      roughness: 0.85,
      metalness: 0.1,
    });
    const floorMesh = new THREE.Mesh(floorGeom, floorMat);
    floorMesh.position.set(0, -0.5, 0);
    scene.add(floorMesh);

    const grid = new THREE.GridHelper(24, 24, 0x334155, 0x1e293b);
    grid.position.y = 0.01;
    scene.add(grid);

    // Instanced boxes (unit cube scaled by 0.8 -> halfExtent 0.4)
    const boxGeom = new THREE.BoxGeometry(0.8, 0.8, 0.8);
    const boxMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.4,
      metalness: 0.15,
    });
    const boxMesh = new THREE.InstancedMesh(boxGeom, boxMat, MAX_INSTANCES_PER_SHAPE);
    boxMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    boxMesh.count = 0;
    boxMesh.frustumCulled = false;
    scene.add(boxMesh);

    // Instanced spheres (radius 0.42)
    const sphereGeom = new THREE.SphereGeometry(0.42, 16, 12);
    const sphereMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.25,
    });
    const sphereMesh = new THREE.InstancedMesh(sphereGeom, sphereMat, MAX_INSTANCES_PER_SHAPE);
    sphereMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    sphereMesh.count = 0;
    sphereMesh.frustumCulled = false;
    scene.add(sphereMesh);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.boxMesh = boxMesh;
    this.sphereMesh = sphereMesh;
  }

  resize(width: number, height: number): void {
    if (!this.renderer || !this.camera) {
      return;
    }
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    this.camera.aspect = safeW / safeH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(safeW, safeH, false);
  }

  syncVisualBodies(bodies: ReadonlyArray<TrackedBody>): void {
    if (!this.boxMesh || !this.sphereMesh) {
      return;
    }
    let boxes = 0;
    let spheres = 0;

    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i];
      this.scratchColor.setHex(body.colorHex);
      if (body.shape === 'box') {
        if (boxes < MAX_INSTANCES_PER_SHAPE) {
          this.boxSlots[boxes] = body.slot;
          this.boxMesh.setColorAt(boxes, this.scratchColor);
          boxes += 1;
        }
      } else if (spheres < MAX_INSTANCES_PER_SHAPE) {
        this.sphereSlots[spheres] = body.slot;
        this.sphereMesh.setColorAt(spheres, this.scratchColor);
        spheres += 1;
      }
    }

    this.boxCount = boxes;
    this.sphereCount = spheres;
    this.boxMesh.count = boxes;
    this.sphereMesh.count = spheres;
    if (this.boxMesh.instanceColor) {
      this.boxMesh.instanceColor.needsUpdate = true;
    }
    if (this.sphereMesh.instanceColor) {
      this.sphereMesh.instanceColor.needsUpdate = true;
    }
  }

  render(transforms: Float32Array, _bodies: ReadonlyArray<TrackedBody>, elapsedSec: number): void {
    const renderer = this.renderer;
    const scene = this.scene;
    const camera = this.camera;
    const boxMesh = this.boxMesh;
    const sphereMesh = this.sphereMesh;
    if (!renderer || !scene || !camera || !boxMesh || !sphereMesh) {
      return;
    }

    // Gentle orbital camera motion so 3D depth reads immediately.
    const orbitAngle = elapsedSec * 0.18;
    camera.position.set(Math.sin(orbitAngle) * 20.5, 13.0, Math.cos(orbitAngle) * 20.5);
    camera.lookAt(0, 2.2, 0);

    const pos = this.scratchPos;
    const quat = this.scratchQuat;
    const scale = this.scratchScale;
    const mat = this.scratchMat;

    for (let i = 0; i < this.boxCount; i++) {
      const base = this.boxSlots[i] * TRANSFORM_STRIDE;
      pos.set(transforms[base], transforms[base + 1], transforms[base + 2]);
      quat.set(transforms[base + 3], transforms[base + 4], transforms[base + 5], transforms[base + 6]);
      mat.compose(pos, quat, scale);
      boxMesh.setMatrixAt(i, mat);
    }
    if (this.boxCount > 0) {
      boxMesh.instanceMatrix.needsUpdate = true;
    }

    for (let i = 0; i < this.sphereCount; i++) {
      const base = this.sphereSlots[i] * TRANSFORM_STRIDE;
      pos.set(transforms[base], transforms[base + 1], transforms[base + 2]);
      quat.set(transforms[base + 3], transforms[base + 4], transforms[base + 5], transforms[base + 6]);
      mat.compose(pos, quat, scale);
      sphereMesh.setMatrixAt(i, mat);
    }
    if (this.sphereCount > 0) {
      sphereMesh.instanceMatrix.needsUpdate = true;
    }

    renderer.render(scene, camera);
  }

  handleCanvasTap(
    normalizedX: number,
    normalizedY: number
  ): { worldX: number; worldY: number; worldZ: number } {
    if (!this.camera) {
      return { worldX: 0, worldY: 1, worldZ: 0 };
    }
    this.pointerNdc.set(normalizedX * 2 - 1, -(normalizedY * 2 - 1));
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.groundPlane, this.rayHitPoint);
    if (!hit) {
      return { worldX: 0, worldY: 1, worldZ: 0 };
    }
    return {
      worldX: Math.max(-8, Math.min(8, hit.x)),
      worldY: 0.8,
      worldZ: Math.max(-8, Math.min(8, hit.z)),
    };
  }

  dispose(): void {
    if (this.boxMesh) {
      this.boxMesh.geometry.dispose();
      (this.boxMesh.material as THREE.Material).dispose();
      this.boxMesh = null;
    }
    if (this.sphereMesh) {
      this.sphereMesh.geometry.dispose();
      (this.sphereMesh.material as THREE.Material).dispose();
      this.sphereMesh = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this.scene = null;
    this.camera = null;
    this.boxCount = 0;
    this.sphereCount = 0;
  }
}
