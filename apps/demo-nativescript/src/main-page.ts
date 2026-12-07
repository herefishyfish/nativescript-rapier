import {
  EventData,
  NavigatedData,
  Observable,
  Page,
  TapGestureEventData,
} from '@nativescript/core';
import {
  OffThreadPhysicsClient,
  PhysicsTelemetry,
  WorkerLifecycleState,
  WorkerLike,
} from 'nativescript-rapier';
import {
  CanvasSurface,
  PhysicsDemoScene,
  SceneKind,
  TrackedBody,
  createArenaFloorAndWalls,
  spawnDynamicBurst,
} from './scenes/scene.types';
import { ThreePhysicsScene } from './scenes/three-physics.scene';
import { PixiPhysicsScene } from './scenes/pixi-physics.scene';

const INITIAL_BODY_COUNT = 220;
const MAX_DEMO_BODIES = 1024;

class DemoViewModel extends Observable {
  activeScene: SceneKind = 'three';
  activeSceneLabel = 'Rapier N-API · Three.js Instanced 3D';
  fpsLabel = 'FPS: --';
  bodyCountLabel = 'Bodies: 0';
  awakeCountLabel = 'Awake: 0';
  collisionCountLabel = 'Collisions: 0';
  stepTimeLabel = 'Step: -- ms';

  setSceneKind(kind: SceneKind): void {
    this.set('activeScene', kind);
    this.set(
      'activeSceneLabel',
      kind === 'three'
        ? 'Rapier N-API · Three.js Instanced 3D'
        : 'Rapier N-API · PixiJS + Pixi3D'
    );
  }
}

let viewModel: DemoViewModel | null = null;
let threeCanvasSurface: CanvasSurface | null = null;
let pixiCanvasSurface: CanvasSurface | null = null;
let physics: OffThreadPhysicsClient | null = null;
let physicsInitPromise: Promise<void> | null = null;
let currentScene: PhysicsDemoScene | null = null;
let trackedBodies: TrackedBody[] = [];
let spawnSeed = 0;

let rafHandle = 0;
let startTimeMs = 0;
let fpsFrames = 0;
let fpsWindowStartMs = 0;

const telemetryScratch: PhysicsTelemetry = {
  frameSeq: 0,
  activeBodyCount: 0,
  totalBodyCount: 0,
  lastEventCount: 0,
  totalCollisionEvents: 0,
  lastStepUs: 0,
  state: WorkerLifecycleState.Init,
};

function createNativeScriptPhysicsWorker(): WorkerLike {
  return new Worker('./physics.worker') as unknown as WorkerLike;
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getActiveCanvas(kind: SceneKind): CanvasSurface | null {
  return kind === 'three' ? threeCanvasSurface : pixiCanvasSurface;
}

function mountScene(kind: SceneKind): void {
  const surface = getActiveCanvas(kind);
  viewModel?.setSceneKind(kind);
  if (!surface || surface.width <= 0 || surface.height <= 0) {
    return;
  }
  if (currentScene) {
    currentScene.dispose();
    currentScene = null;
  }
  const scene: PhysicsDemoScene =
    kind === 'three' ? new ThreePhysicsScene() : new PixiPhysicsScene();
  scene.attach(surface, surface.width, surface.height);
  scene.syncVisualBodies(trackedBodies);
  currentScene = scene;
}

async function seedWorldBodies(): Promise<void> {
  if (!physics) {
    return;
  }
  trackedBodies = [];
  spawnSeed = 0;
  await physics.reset();
  await createArenaFloorAndWalls(physics);
  const initial = await spawnDynamicBurst(physics, INITIAL_BODY_COUNT, 0, 2.5, 0, spawnSeed);
  spawnSeed += initial.length;
  trackedBodies = initial;
  currentScene?.syncVisualBodies(trackedBodies);
}

function renderLoop(): void {
  rafHandle = requestAnimationFrame(renderLoop);

  if (!physics || !physics.isReady || !currentScene) {
    return;
  }

  const now = nowMs();
  const elapsedSec = (now - startTimeMs) * 0.001;

  // Zero-allocation read of the currently published double-buffered transform page.
  const transforms = physics.getActiveTransforms();
  currentScene.render(transforms, trackedBodies, elapsedSec);

  fpsFrames += 1;
  const dtWindow = now - fpsWindowStartMs;
  if (dtWindow >= 400 && viewModel) {
    const fps = Math.round((fpsFrames * 1000) / dtWindow);
    physics.readTelemetry(telemetryScratch);
    viewModel.set('fpsLabel', `FPS: ${fps}`);
    viewModel.set('bodyCountLabel', `Bodies: ${telemetryScratch.totalBodyCount}`);
    viewModel.set('awakeCountLabel', `Awake: ${telemetryScratch.activeBodyCount}`);
    viewModel.set('collisionCountLabel', `Collisions: ${telemetryScratch.totalCollisionEvents}`);
    viewModel.set(
      'stepTimeLabel',
      `Step: ${(telemetryScratch.lastStepUs / 1000).toFixed(2)} ms`
    );
    fpsFrames = 0;
    fpsWindowStartMs = now;
  }
}

export function onNavigatingTo(args: NavigatedData): void {
  const page = args.object as Page;
  viewModel = new DemoViewModel();
  page.bindingContext = viewModel;
}

async function ensurePhysicsStarted(): Promise<void> {
  if (physics && physics.isReady) {
    return;
  }
  if (!physicsInitPromise) {
    physicsInitPromise = (async () => {
      physics = new OffThreadPhysicsClient({
        gravityX: 0,
        gravityY: -9.81,
        gravityZ: 0,
        maxBodies: MAX_DEMO_BODIES,
        maxCommands: 1024,
        maxEvents: 4096,
        targetHz: 60,
        createWorker: createNativeScriptPhysicsWorker,
      });
      await physics.init();
      await seedWorldBodies();
      startTimeMs = nowMs();
      fpsWindowStartMs = startTimeMs;
      fpsFrames = 0;
      if (rafHandle === 0) {
        rafHandle = requestAnimationFrame(renderLoop);
      }
    })();
  }
  await physicsInitPromise;
}

export async function onThreeCanvasReady(args: EventData): Promise<void> {
  threeCanvasSurface = args.object as unknown as CanvasSurface;
  await ensurePhysicsStarted();
  if ((viewModel?.activeScene ?? 'three') === 'three' && currentScene?.kind !== 'three') {
    mountScene('three');
  }
}

export async function onPixiCanvasReady(args: EventData): Promise<void> {
  pixiCanvasSurface = args.object as unknown as CanvasSurface;
  await ensurePhysicsStarted();
  if (viewModel?.activeScene === 'pixi' && currentScene?.kind !== 'pixi') {
    mountScene('pixi');
  }
}

export function onCanvasTap(args: TapGestureEventData): void {
  const activeSurface = getActiveCanvas(viewModel?.activeScene ?? 'three');
  if (!physics || !currentScene || !activeSurface) {
    return;
  }
  const tapX = typeof args.getX === 'function' ? args.getX() : activeSurface.width * 0.5;
  const tapY = typeof args.getY === 'function' ? args.getY() : activeSurface.height * 0.5;
  const normX = Math.max(0, Math.min(1, tapX / Math.max(1, activeSurface.width)));
  const normY = Math.max(0, Math.min(1, tapY / Math.max(1, activeSurface.height)));
  const hit = currentScene.handleCanvasTap(normX, normY);

  // Enqueue radial impulse into the lock-free SharedArrayBuffer command ring (zero allocations).
  physics.applyRadialImpulse(hit.worldX, hit.worldY, hit.worldZ, 8.5, 22.0);
}

export function onSelectThree(): void {
  if (viewModel?.activeScene !== 'three') {
    mountScene('three');
  }
}

export function onSelectPixi(): void {
  if (viewModel?.activeScene !== 'pixi') {
    mountScene('pixi');
  }
}

export async function onSpawnBurst(): Promise<void> {
  if (!physics || !physics.isReady) {
    return;
  }
  const remaining = Math.max(0, MAX_DEMO_BODIES - 16 - trackedBodies.length);
  const toSpawn = Math.min(50, remaining);
  if (toSpawn <= 0) {
    return;
  }
  const added = await spawnDynamicBurst(physics, toSpawn, 0, 9.5, 0, spawnSeed);
  spawnSeed += added.length;
  trackedBodies = trackedBodies.concat(added);
  currentScene?.syncVisualBodies(trackedBodies);
}

export function onTriggerWave(): void {
  if (!physics || !physics.isReady) {
    return;
  }
  physics.applyRadialImpulse(0, 0.5, 0, 14.0, 28.0);
}

export async function onReset(): Promise<void> {
  await seedWorldBodies();
}

export async function onUnloaded(): Promise<void> {
  if (rafHandle !== 0) {
    cancelAnimationFrame(rafHandle);
    rafHandle = 0;
  }
  if (currentScene) {
    currentScene.dispose();
    currentScene = null;
  }
  if (physics) {
    await physics.dispose();
    physics = null;
  }
  trackedBodies = [];
  threeCanvasSurface = null;
  pixiCanvasSurface = null;
  physicsInitPromise = null;
}
