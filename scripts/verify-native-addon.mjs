import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(10);
  }
  return predicate();
}

async function verify3D() {
  const pkg3d = require(path.join(rootDir, 'packages', 'nativescript-rapier3d', 'dist', 'index.js'));
  const addon = pkg3d.loadRapierAddon();
  console.log('Loaded rapier3d_napi addon:', {
    version: addon.rapierVersion(),
    parallel: addon.isParallelEnabled(),
    deterministic: addon.isDeterministicEnabled(),
  });

  // 1. Direct pinned-slab path
  const world = new pkg3d.RapierPhysicsWorld(addon, {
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
  assert.equal(sawCollision, true, '3D: Expected collision event in pinned event slab');
  assert.ok(restingY >= 0.4 && restingY <= 0.85, `3D: Expected ball near y=0.5, got ${restingY}`);

  assert.equal(world.commands.applyImpulse(ball, 0, 12, 0, true), true);
  world.step(1 / 60);
  assert.ok(world.transforms[ball * 7 + 1] > restingY, '3D: Expected impulse to lift ball');

  const hit = world.castRay(0, 10, 0, 0, -1, 0, 20, true);
  assert.ok(hit !== null && hit.colliderSlot === ballCol, '3D: Expected raycast hit on ball');
  world.dispose();

  // 2. OffThreadPhysicsClient (dedicated Rust std::thread + SharedArrayBuffer)
  const client = new pkg3d.OffThreadPhysicsClient({ targetHz: 60, maxBodies: 64 });
  await client.init();

  await client.createRigidBody(
    { bodyType: 0, x: 0, y: -0.5, z: 0 },
    { shapeType: 0, arg0: 10, arg1: 0.5, arg2: 10, activeEvents: 1 }
  );
  const { bodySlot } = await client.createRigidBody(
    { bodyType: 1, x: 0, y: 2.5, z: 0, canSleep: false },
    { shapeType: 1, arg0: 0.5, density: 1.0, activeEvents: 1 }
  );

  const telemetry = {
    frameSeq: 0,
    activeBodyCount: 0,
    totalBodyCount: 0,
    lastEventCount: 0,
    totalCollisionEvents: 0,
    lastStepUs: 0,
    state: 0,
  };

  const stepped = await waitFor(() => {
    client.readTelemetry(telemetry);
    return telemetry.frameSeq >= 20 && telemetry.totalCollisionEvents > 0;
  }, 2000);
  assert.equal(stepped, true, `3D Rust thread did not advance/collide: ${JSON.stringify(telemetry)}`);

  const beforeWaveY = client.getActiveTransforms()[bodySlot * 7 + 1];
  assert.ok(beforeWaveY < 2.5, `3D Rust thread expected falling body < 2.5, got ${beforeWaveY}`);

  // Radial impulse over lock-free SAB command ring
  assert.equal(client.applyRadialImpulse(0, 0, 0, 10, 25), true);
  const seqBefore = telemetry.frameSeq;
  await waitFor(() => {
    client.readTelemetry(telemetry);
    return telemetry.frameSeq >= seqBefore + 6;
  }, 1000);

  // Pause & resume check
  await client.pause();
  await sleep(40);
  client.readTelemetry(telemetry);
  const pausedSeq = telemetry.frameSeq;
  await sleep(60);
  client.readTelemetry(telemetry);
  assert.equal(telemetry.frameSeq, pausedSeq, '3D Rust thread should stay paused');
  await client.resume();
  const resumed = await waitFor(() => {
    client.readTelemetry(telemetry);
    return telemetry.frameSeq > pausedSeq;
  }, 1000);
  assert.equal(resumed, true, '3D Rust thread should resume stepping');

  // Reset check
  await client.reset();
  client.readTelemetry(telemetry);
  assert.equal(telemetry.totalBodyCount, 0, '3D reset should clear totalBodyCount');

  await client.dispose();
  console.log('PASS: nativescript-rapier3d (pinned slabs + Rust background thread + SAB command ring + pause/resume/reset).');
}

async function verify2D() {
  const pkg2d = require(path.join(rootDir, 'packages', 'nativescript-rapier2d', 'dist', 'index.js'));
  const addon = pkg2d.loadRapier2DAddon();
  console.log('Loaded rapier2d_napi addon:', {
    version: addon.rapierVersion(),
    parallel: addon.isParallelEnabled(),
    deterministic: addon.isDeterministicEnabled(),
  });

  // 1. Direct pinned-slab path
  const world = new pkg2d.RapierPhysicsWorld2D(addon, {
    gravityX: 0,
    gravityY: -9.81,
    maxBodies: 64,
    maxCommands: 64,
    maxEvents: 128,
    timestep: 1 / 60,
  });

  const ground = world.createRigidBody({ bodyType: 0, x: 0, y: -0.5 });
  const groundCol = world.createCollider({
    shape: { kind: 'cuboid', hx: 10, hy: 0.5 },
    parentBody: ground,
    activeEvents: 1,
  });
  const ball = world.createRigidBody({ bodyType: 1, x: 0, y: 2.0, canSleep: false });
  const ballCol = world.createCollider({
    shape: { kind: 'ball', radius: 0.5 },
    parentBody: ball,
    restitution: 0.3,
    density: 1.0,
    activeEvents: 1,
  });

  assert.equal(world.transforms.length, 64 * 4);
  assert.equal(world.transforms[ball * 4 + 1], 2.0);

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
  const restingY = world.transforms[ball * 4 + 1];
  assert.equal(sawCollision, true, '2D: Expected collision event in pinned event slab');
  assert.ok(restingY >= 0.4 && restingY <= 0.85, `2D: Expected ball near y=0.5, got ${restingY}`);

  assert.equal(world.commands.applyImpulse(ball, 0, 12, true), true);
  world.step(1 / 60);
  assert.ok(world.transforms[ball * 4 + 1] > restingY, '2D: Expected impulse to lift ball');

  const hit = world.castRay(0, 10, 0, -1, 20, true);
  assert.ok(hit !== null && hit.colliderSlot === ballCol, '2D: Expected 2D raycast hit on ball');
  world.dispose();

  // 2. OffThreadPhysicsClient2D (dedicated Rust std::thread + SharedArrayBuffer)
  const client = new pkg2d.OffThreadPhysicsClient2D({ targetHz: 60, maxBodies: 64 });
  await client.init();

  await client.createRigidBody(
    { bodyType: 0, x: 0, y: -0.5 },
    { shapeType: 0, arg0: 10, arg1: 0.5, activeEvents: 1 }
  );
  const { bodySlot } = await client.createRigidBody(
    { bodyType: 1, x: 0, y: 2.5, canSleep: false },
    { shapeType: 1, arg0: 0.5, density: 1.0, activeEvents: 1 }
  );

  const telemetry = {
    frameSeq: 0,
    activeBodyCount: 0,
    totalBodyCount: 0,
    lastEventCount: 0,
    totalCollisionEvents: 0,
    lastStepUs: 0,
    state: 0,
  };

  const stepped = await waitFor(() => {
    client.readTelemetry(telemetry);
    return telemetry.frameSeq >= 20 && telemetry.totalCollisionEvents > 0;
  }, 2000);
  assert.equal(stepped, true, `2D Rust thread did not advance/collide: ${JSON.stringify(telemetry)}`);

  const y2d = client.getActiveTransforms()[bodySlot * 4 + 1];
  assert.ok(y2d < 2.5, `2D Rust thread expected falling body < 2.5, got ${y2d}`);

  assert.equal(client.applyRadialImpulse(0, 0, 10, 20), true);
  await client.pause();
  await sleep(40);
  client.readTelemetry(telemetry);
  const pausedSeq = telemetry.frameSeq;
  await sleep(60);
  client.readTelemetry(telemetry);
  assert.equal(telemetry.frameSeq, pausedSeq, '2D Rust thread should stay paused');
  await client.resume();

  await client.reset();
  client.readTelemetry(telemetry);
  assert.equal(telemetry.totalBodyCount, 0, '2D reset should clear totalBodyCount');

  await client.dispose();
  console.log('PASS: nativescript-rapier2d (pinned slabs + Rust background thread + SAB command ring + pause/resume/reset).');
}

async function verifyDimforgeCompat3D() {
  const mod = require(path.join(rootDir, 'packages', 'nativescript-rapier3d', 'dist', 'index.js'));
  const RAPIER = mod.default;
  await RAPIER.init();
  assert.ok(typeof RAPIER.version() === 'string');

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
  const groundCol = world.createCollider(RAPIER.ColliderDesc.cuboid(10, 0.5, 10), ground);

  const ball = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 2.0, 0).setCanSleep(false).setUserData('ball3d')
  );
  const ballCol = world.createCollider(
    RAPIER.ColliderDesc.ball(0.5).setRestitution(0.3).setDensity(1.0),
    ball
  );
  assert.equal(ball.userData, 'ball3d');
  assert.equal(ballCol.parent(), ball);

  const queue = new RAPIER.EventQueue(true);
  let sawStart = false;
  for (let i = 0; i < 90; i++) {
    world.step(queue);
    queue.drainCollisionEvents((h1, h2, started) => {
      if (started && ((h1 === groundCol.handle && h2 === ballCol.handle) || (h1 === ballCol.handle && h2 === groundCol.handle))) {
        sawStart = true;
      }
    });
  }
  const pos = ball.translation();
  assert.equal(sawStart, true, 'Compat 3D: expected collision start event in EventQueue');
  assert.ok(pos.y >= 0.4 && pos.y <= 0.85, `Compat 3D: expected resting ball near y=0.5, got ${pos.y}`);

  ball.applyImpulse({ x: 0, y: 12, z: 0 }, true);
  world.step();
  assert.ok(ball.translation().y > pos.y, 'Compat 3D: expected applyImpulse to lift ball');

  const hit = world.castRayAndGetNormal(new RAPIER.Ray({ x: 0, y: 10, z: 0 }, { x: 0, y: -1, z: 0 }), 20, true);
  assert.ok(hit !== null && hit.collider === ballCol && hit.normal.y > 0.5, 'Compat 3D: expected raycast normal hit');

  const joint = world.createImpulseJoint(
    RAPIER.JointData.spherical({ x: 0, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }),
    ground,
    ball,
    true
  );
  assert.equal(joint.isValid(), true);
  world.removeImpulseJoint(joint, true);
  assert.equal(joint.isValid(), false);

  queue.free();
  world.free();
  console.log('PASS: @herefishyfish/nativescript-rapier3d Dimforge compat API (World, Descs, EventQueue, Joints, Raycast).');
}

async function verifyDimforgeCompat2D() {
  const mod = require(path.join(rootDir, 'packages', 'nativescript-rapier2d', 'dist', 'index.js'));
  const RAPIER = mod.default;
  await RAPIER.init();
  assert.ok(typeof RAPIER.version() === 'string');

  const world = new RAPIER.World({ x: 0, y: -9.81 });
  const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5));
  const groundCol = world.createCollider(RAPIER.ColliderDesc.cuboid(10, 0.5), ground);

  const ball = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 2.0).setRotation(0.25).setCanSleep(false).setUserData('ball2d')
  );
  const ballCol = world.createCollider(
    RAPIER.ColliderDesc.ball(0.5).setRestitution(0.3).setDensity(1.0),
    ball
  );
  assert.equal(ball.userData, 'ball2d');
  assert.equal(typeof ball.rotation(), 'number');

  const queue = new RAPIER.EventQueue(true);
  let sawStart = false;
  for (let i = 0; i < 90; i++) {
    world.step(queue);
    queue.drainCollisionEvents((h1, h2, started) => {
      if (started && ((h1 === groundCol.handle && h2 === ballCol.handle) || (h1 === ballCol.handle && h2 === groundCol.handle))) {
        sawStart = true;
      }
    });
  }
  const pos = ball.translation();
  assert.equal(sawStart, true, 'Compat 2D: expected collision start event in EventQueue');
  assert.ok(pos.y >= 0.4 && pos.y <= 0.85, `Compat 2D: expected resting ball near y=0.5, got ${pos.y}`);

  ball.applyImpulse({ x: 0, y: 12 }, true);
  world.step();
  assert.ok(ball.translation().y > pos.y, 'Compat 2D: expected applyImpulse to lift ball');

  const hit = world.castRayAndGetNormal(new RAPIER.Ray({ x: 0, y: 10 }, { x: 0, y: -1 }), 20, true);
  assert.ok(hit !== null && hit.collider === ballCol && hit.normal.y > 0.5, 'Compat 2D: expected 2D raycast normal hit');

  const joint = world.createImpulseJoint(
    RAPIER.JointData.revolute({ x: 0, y: 0 }, { x: 0, y: 1 }),
    ground,
    ball,
    true
  );
  assert.equal(joint.isValid(), true);
  world.removeImpulseJoint(joint, true);
  assert.equal(joint.isValid(), false);

  queue.free();
  world.free();
  console.log('PASS: @herefishyfish/nativescript-rapier2d Dimforge compat API (World, Descs, EventQueue, Joints, Raycast).');
}

async function main() {
  await verify3D();
  await verify2D();
  await verifyDimforgeCompat3D();
  await verifyDimforgeCompat2D();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
