# @herefishyfish/nativescript-rapier3d

Zero-overhead NativeScript 9.1+ N-API v8 binding for upstream [`rapier3d`](https://rapier.rs/) with shared typed-array memory slabs and a dedicated Rust background simulation thread.

## Install

```bash
npm install @herefishyfish/nativescript-rapier3d
```

## Quick Start (Off-Thread Rust Simulation Loop)

```ts
import { BodyType, OffThreadPhysicsClient, ShapeType } from '@herefishyfish/nativescript-rapier3d';

const physics = new OffThreadPhysicsClient({ targetHz: 60, maxBodies: 1024 });
await physics.init();

await physics.createRigidBody(
  { bodyType: BodyType.Fixed, x: 0, y: -0.5, z: 0 },
  { shapeType: ShapeType.Cuboid, arg0: 14, arg1: 0.5, arg2: 14 }
);

const { bodySlot } = await physics.createRigidBody(
  { bodyType: BodyType.Dynamic, x: 0, y: 5, z: 0 },
  { shapeType: ShapeType.Ball, arg0: 0.5, density: 1.0 }
);

// Inside requestAnimationFrame: lock-free, zero-allocation transform read
// Layout per body: [x, y, z, qx, qy, qz, qw] (7 floats)
const transforms = physics.getActiveTransforms();
const base = bodySlot * 7;
const y = transforms[base + 1];
```

## Platforms

Prebuilt native binaries are packaged under `platforms/` for:
- **Android** (`arm64-v8a`, `armeabi-v7a`, `x86_64`)
- **iOS** (`Rapier3dNapi.xcframework`: device + simulator arm64)
- **Windows & Xbox GDK** (`x64`, `arm64`)
- **Linux** (`x64`, `arm64`)

For 2D physics, see [`@herefishyfish/nativescript-rapier2d`](https://www.npmjs.com/package/@herefishyfish/nativescript-rapier2d).
