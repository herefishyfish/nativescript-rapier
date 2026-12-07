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
} from '@herefishyfish/nativescript-rapier3d';
import { OffThreadPhysicsClient2D } from '@herefishyfish/nativescript-rapier2d';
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
import {
  Pixi2DPhysicsScene,
  TrackedBody2D,
  createArena2DFloorAndRamps,
  spawnDynamicBurst2D,
} from './scenes/pixi2d-physics.scene';

const INITIAL_BODY_COUNT = 220;
const INITIAL_2D_BODY_COUNT = 160;
const MAX_DEMO_BODIES = 1024;

class DemoViewModel extends Observable {
  activeScene: SceneKind = 'three';
  activeSceneLabel = 'Rapier3D N-API · Three.js Instanced 3D';
  fpsLabel = 'FPS: --';
  bodyCountLabel = 'Bodies: 0';
  awakeCountLabel = 'Awake: 0';
  collisionCountLabel = 'Collisions: 0';
  stepTimeLabel = 'Step: -- ms';

  setSceneKind(kind: SceneKind): void {
    this.set('activeScene', kind);
    const label =
      kind === 'three'
        ? 'Rapier3D N-API · Three.js Instanced 3D'
        : kind === 'pixi'
          ? 'Rapier3D N-API · PixiJS + Pixi3D'
          : 'Rapier2D N-API · PixiJS 2D';
    this.set('activeSceneLabel', label);
  }
}

let viewModel: DemoViewModel | null = null;
let threeCanvasSurface: CanvasSurface | null = null;
let pixiCanvasSurface: CanvasSurface | null = null;
let pixi2dCanvasSurface: CanvasSurface | null = null;

let physics3d: OffThreadPhysicsClient | null = null;
let physics3dInitPromise: Promise<void> | null = null;
let physics2d: OffThreadPhysicsClient2D | null = null;
let physics2dInitPromise: Promise<void> | null = null;

let current3dScene: PhysicsDemoScene | null = null;
let current2dScene: Pixi2DPhysicsScene | null = null;
let trackedBodies3d: TrackedBody[] = [];
let trackedBodies2d: TrackedBody2D[] = [];
let spawnSeed3d = 0;
let spawnSeed2d = 0;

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

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getActiveCanvas(kind: SceneKind): CanvasSurface | null {
  if (kind === 'three') return threeCanvasSurface;
  if (kind === 'pixi') return pixiCanvasSurface;
  return pixi2dCanvasSurface;
}

function disposeMountedScenes(): void {
  if (current3dScene) {
    current3dScene.dispose();
    current3dScene = null;
  }
  if (current2dScene) {
    current2dScene.dispose();
    current2dScene = null;
  }
}

function mountScene(kind: SceneKind): void {
  const surface = getActiveCanvas(kind);
  viewModel?.setSceneKind(kind);

  // Pause inactive background physics engine so only the visible world steps
  if (kind === 'pixi2d') {
    if (physics3d?.isReady) void physics3d.pause();
    if (physics2d?.isReady) void physics2d.resume();
  } else {
    if (physics2d?.isReady) void physics2d.pause();
    if (physics3d?.isReady) void physics3d.resume();
  }

  if (!surface || surface.width <= 0 || surface.height <= 0) {
    return;
  }

  disposeMountedScenes();

  if (kind === 'pixi2d') {
    const scene2d = new Pixi2DPhysicsScene();
    scene2d.attach(surface, surface.width, surface.height);
    scene2d.syncVisualBodies(trackedBodies2d);
    current2dScene = scene2d;
    return;
  }

  const scene3d: PhysicsDemoScene =
    kind === 'three' ? new ThreePhysicsScene() : new PixiPhysicsScene();
  scene3d.attach(surface, surface.width, surface.height);
  scene3d.syncVisualBodies(trackedBodies3d);
  current3dScene = scene3d;
}

async function seedWorld3D(): Promise<void> {
  if (!physics3d) {
    return;
  }
  trackedBodies3d = [];
  spawnSeed3d = 0;
  await physics3d.reset();
  await createArenaFloorAndWalls(physics3d);
  const initial = await spawnDynamicBurst(physics3d, INITIAL_BODY_COUNT, 0, 2.5, 0, spawnSeed3d);
  spawnSeed3d += initial.length;
  trackedBodies3d = initial;
  current3dScene?.syncVisualBodies(trackedBodies3d);
}

async function seedWorld2D(): Promise<void> {
  if (!physics2d) {
    return;
  }
  trackedBodies2d = [];
  spawnSeed2d = 0;
  await physics2d.reset();
  await createArena2DFloorAndRamps(physics2d);
  const initial = await spawnDynamicBurst2D(physics2d, INITIAL_2D_BODY_COUNT, 0, 12.2, spawnSeed2d);
  spawnSeed2d += initial.length;
  trackedBodies2d = initial;
  current2dScene?.syncVisualBodies(trackedBodies2d);
}

function ensureRenderLoopRunning(): void {
  if (rafHandle === 0) {
    startTimeMs = nowMs();
    fpsWindowStartMs = startTimeMs;
    fpsFrames = 0;
    rafHandle = requestAnimationFrame(renderLoop);
  }
}

function renderLoop(): void {
  rafHandle = requestAnimationFrame(renderLoop);
  const activeKind = viewModel?.activeScene ?? 'three';
  const now = nowMs();
  const elapsedSec = (now - startTimeMs) * 0.001;

  if (activeKind === 'pixi2d') {
    if (!physics2d || !physics2d.isReady || !current2dScene) {
      return;
    }
    const transforms = physics2d.getActiveTransforms();
    current2dScene.render(transforms);
    updateHud(physics2d, now);
    return;
  }

  if (!physics3d || !physics3d.isReady || !current3dScene) {
    return;
  }
  const transforms = physics3d.getActiveTransforms();
  current3dScene.render(transforms, trackedBodies3d, elapsedSec);
  updateHud(physics3d, now);
}

function updateHud(
  source: Pick<OffThreadPhysicsClient, 'readTelemetry'>,
  now: number
): void {
  fpsFrames += 1;
  const dtWindow = now - fpsWindowStartMs;
  if (dtWindow >= 400 && viewModel) {
    const fps = Math.round((fpsFrames * 1000) / dtWindow);
    source.readTelemetry(telemetryScratch);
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

async function ensurePhysics3DStarted(): Promise<void> {
  if (physics3d && physics3d.isReady) {
    return;
  }
  if (!physics3dInitPromise) {
    physics3dInitPromise = (async () => {
      physics3d = new OffThreadPhysicsClient({
        gravityX: 0,
        gravityY: -9.81,
        gravityZ: 0,
        maxBodies: MAX_DEMO_BODIES,
        maxCommands: 1024,
        maxEvents: 4096,
        targetHz: 60,
      });
      await physics3d.init();
      await seedWorld3D();
      ensureRenderLoopRunning();
    })();
  }
  await physics3dInitPromise;
}

async function ensurePhysics2DStarted(): Promise<void> {
  if (physics2d && physics2d.isReady) {
    return;
  }
  if (!physics2dInitPromise) {
    physics2dInitPromise = (async () => {
      physics2d = new OffThreadPhysicsClient2D({
        gravityX: 0,
        gravityY: -9.81,
        maxBodies: MAX_DEMO_BODIES,
        maxCommands: 1024,
        maxEvents: 4096,
        targetHz: 60,
      });
      await physics2d.init();
      if ((viewModel?.activeScene ?? 'three') !== 'pixi2d') {
        await physics2d.pause();
      }
      await seedWorld2D();
      ensureRenderLoopRunning();
    })();
  }
  await physics2dInitPromise;
}

export async function onThreeCanvasReady(args: EventData): Promise<void> {
  threeCanvasSurface = args.object as unknown as CanvasSurface;
  await ensurePhysics3DStarted();
  if ((viewModel?.activeScene ?? 'three') === 'three' && current3dScene?.kind !== 'three') {
    mountScene('three');
  }
}

export async function onPixiCanvasReady(args: EventData): Promise<void> {
  pixiCanvasSurface = args.object as unknown as CanvasSurface;
  await ensurePhysics3DStarted();
  if (viewModel?.activeScene === 'pixi' && current3dScene?.kind !== 'pixi') {
    mountScene('pixi');
  }
}

export async function onPixi2dCanvasReady(args: EventData): Promise<void> {
  pixi2dCanvasSurface = args.object as unknown as CanvasSurface;
  await ensurePhysics2DStarted();
  if (viewModel?.activeScene === 'pixi2d' && !current2dScene) {
    mountScene('pixi2d');
  }
}

export function onCanvasTap(args: TapGestureEventData): void {
  const kind = viewModel?.activeScene ?? 'three';
  const activeSurface = getActiveCanvas(kind);
  if (!activeSurface) {
    return;
  }
  const tapX = typeof args.getX === 'function' ? args.getX() : activeSurface.width * 0.5;
  const tapY = typeof args.getY === 'function' ? args.getY() : activeSurface.height * 0.5;
  const normX = Math.max(0, Math.min(1, tapX / Math.max(1, activeSurface.width)));
  const normY = Math.max(0, Math.min(1, tapY / Math.max(1, activeSurface.height)));

  if (kind === 'pixi2d') {
    if (!physics2d || !current2dScene) return;
    const hit = current2dScene.handleCanvasTap(normX, normY);
    physics2d.applyRadialImpulse(hit.worldX, hit.worldY, 7.5, 18.0);
    return;
  }

  if (!physics3d || !current3dScene) return;
  const hit = current3dScene.handleCanvasTap(normX, normY);
  physics3d.applyRadialImpulse(hit.worldX, hit.worldY, hit.worldZ, 8.5, 22.0);
}

export async function onSelectThree(): Promise<void> {
  if (viewModel?.activeScene !== 'three') {
    await ensurePhysics3DStarted();
    mountScene('three');
  }
}

export async function onSelectPixi(): Promise<void> {
  if (viewModel?.activeScene !== 'pixi') {
    await ensurePhysics3DStarted();
    mountScene('pixi');
  }
}

export async function onSelectPixi2D(): Promise<void> {
  if (viewModel?.activeScene !== 'pixi2d') {
    viewModel?.setSceneKind('pixi2d');
    await ensurePhysics2DStarted();
    mountScene('pixi2d');
  }
}

export async function onSpawnBurst(): Promise<void> {
  const kind = viewModel?.activeScene ?? 'three';
  if (kind === 'pixi2d') {
    if (!physics2d || !physics2d.isReady) return;
    const remaining = Math.max(0, MAX_DEMO_BODIES - 16 - trackedBodies2d.length);
    const toSpawn = Math.min(50, remaining);
    if (toSpawn <= 0) return;
    const added = await spawnDynamicBurst2D(physics2d, toSpawn, 0, 12.0, spawnSeed2d);
    spawnSeed2d += added.length;
    trackedBodies2d = trackedBodies2d.concat(added);
    current2dScene?.syncVisualBodies(trackedBodies2d);
    return;
  }

  if (!physics3d || !physics3d.isReady) return;
  const remaining = Math.max(0, MAX_DEMO_BODIES - 16 - trackedBodies3d.length);
  const toSpawn = Math.min(50, remaining);
  if (toSpawn <= 0) return;
  const added = await spawnDynamicBurst(physics3d, toSpawn, 0, 9.5, 0, spawnSeed3d);
  spawnSeed3d += added.length;
  trackedBodies3d = trackedBodies3d.concat(added);
  current3dScene?.syncVisualBodies(trackedBodies3d);
}

export function onTriggerWave(): void {
  const kind = viewModel?.activeScene ?? 'three';
  if (kind === 'pixi2d') {
    if (!physics2d || !physics2d.isReady) return;
    physics2d.applyRadialImpulse(0, 1.0, 14.0, 24.0);
    return;
  }
  if (!physics3d || !physics3d.isReady) return;
  physics3d.applyRadialImpulse(0, 0.5, 0, 14.0, 28.0);
}

export async function onReset(): Promise<void> {
  if ((viewModel?.activeScene ?? 'three') === 'pixi2d') {
    await seedWorld2D();
    return;
  }
  await seedWorld3D();
}

export async function onUnloaded(): Promise<void> {
  if (rafHandle !== 0) {
    cancelAnimationFrame(rafHandle);
    rafHandle = 0;
  }
  disposeMountedScenes();
  if (physics3d) {
    await physics3d.dispose();
    physics3d = null;
  }
  if (physics2d) {
    await physics2d.dispose();
    physics2d = null;
  }
  trackedBodies3d = [];
  trackedBodies2d = [];
  threeCanvasSurface = null;
  pixiCanvasSurface = null;
  pixi2dCanvasSurface = null;
  physics3dInitPromise = null;
  physics2dInitPromise = null;
}
