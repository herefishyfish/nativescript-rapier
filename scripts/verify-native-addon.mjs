import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// Load the compiled plugin dist bundle so we exercise the real TypeScript output + native .node binary.
const plugin = require(path.join(rootDir, 'packages', 'nativescript-rapier', 'dist', 'index.js'));

const addon = plugin.loadRapierAddon();
console.log('Loaded rapier_napi addon:', {
  version: addon.rapierVersion(),
  parallel: addon.isParallelEnabled(),
  deterministic: addon.isDeterministicEnabled(),
  rapier2d: addon.hasRapier2D(),
});

// 1. Direct zero-copy pinned slab test (single-thread mode)
const world = new plugin.RapierPhysicsWorld(addon, {
  gravityX: 0,
  gravityY: -9.81,
  gravityZ: 0,
  maxBodies: 64,
  maxCommands: 64,
  maxEvents: 128,
  timestep: 1 / 60,
});

const ground = world.createRigidBody({ bodyType: 0, x: 0, y: -0.5, z: 0 });
const groundCol = world.createCollider({
  shape: { kind: 'cuboid', hx: 10, hy: 0.5, hz: 10 },
  parentBody: ground,
  activeEvents: 1,
});

const ball = world.createRigidBody({ bodyType: 1, x: 0, y: 2.0, z: 0, canSleep: false });
const ballCol = world.createCollider({
  shape: { kind: 'ball', radius: 0.5 },
  parentBody: ball,
  restitution: 0.3,
  density: 1.0,
  activeEvents: 1,
});

assert.equal(world.transforms.length, 64 * 7);
assert.equal(world.transforms[ball * 7 + 1], 2.0);

let sawCollision = false;
for (let step = 0; step < 90; step++) {
  const events = world.step(1 / 60);
  if (events > 0) {
    world.forEachEvent((type, a, b) => {
      if (type === 1 && ((a === groundCol && b === ballCol) || (a === ballCol && b === groundCol))) {
        sawCollision = true;
      }
    });
  }
}

const restingY = world.transforms[ball * 7 + 1];
assert.equal(sawCollision, true, 'Expected collision start event in pinned Uint32Array event slab');
assert.ok(restingY >= 0.4 && restingY <= 0.85, `Expected ball resting near y=0.5, got ${restingY}`);

// Apply impulse via zero-copy command slab and verify upward launch
assert.equal(world.commands.applyImpulse(ball, 0, 12, 0, true), true);
world.step(1 / 60);
const launchedY = world.transforms[ball * 7 + 1];
assert.ok(launchedY > restingY, `Expected ball to rise after impulse (${restingY} -> ${launchedY})`);

// Raycast check
const hit = world.castRay(0, 10, 0, 0, -1, 0, 20, true);
assert.ok(hit !== null, 'Expected downward raycast hit');
assert.equal(hit.colliderSlot, ballCol);

// 2. SharedArrayBuffer direct stepInto test (proves worker zero-copy path against real SAB)
const slab = plugin.createPhysicsSlab({
  maxBodies: 64,
  maxCommands: 64,
  maxEvents: 128,
  targetHz: 60,
});
assert.equal(plugin.enqueueRadialImpulseCommand(slab, 0, 0, 0, 10, 15), true);
const cmdScratch = new Uint32Array(64 * 6);
const drained = plugin.drainRingCommands(slab, cmdScratch, 64);
assert.equal(drained, 1, 'Expected 1 drained radial impulse command from lock-free SAB ring');

const prevY = world.transforms[ball * 7 + 1];
const sabEvents = world.native.stepInto(
  1 / 60,
  slab.transformPages[1],
  cmdScratch,
  drained,
  slab.eventPages[1]
);
assert.ok(typeof sabEvents === 'number');
const sabBallY = slab.transformPages[1][ball * 7 + 1];
assert.ok(sabBallY !== 0 && Number.isFinite(sabBallY), `Expected valid SAB transform write, got ${sabBallY}`);
assert.ok(sabBallY > prevY, `Expected radial impulse in SAB stepInto to lift ball (${prevY} -> ${sabBallY})`);

world.dispose();
console.log('PASS: Verified native N-API pinned slabs, collision events, raycast, and SharedArrayBuffer stepInto.');
