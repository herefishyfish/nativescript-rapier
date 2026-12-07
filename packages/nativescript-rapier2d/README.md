# @herefishyfish/nativescript-rapier2d

Zero-overhead NativeScript 9.1+ N-API v8 binding for upstream [`rapier2d`](https://rapier.rs/) with shared typed-array memory slabs and a dedicated Rust background simulation thread.

## Install

```bash
npm install @herefishyfish/nativescript-rapier2d
```

## Quick Start (Off-Thread Rust Simulation Loop)

```ts
import { BodyType, OffThreadPhysicsClient2D, Shape2DType, TRANSFORM_2D_STRIDE } from '@herefishyfish/nativescript-rapier2d';

const physics = new OffThreadPhysicsClient2D({ targetHz: 60, maxBodies: 1024 });
await physics.init();

await physics.createRigidBody(
  { bodyType: BodyType.Fixed, x: 0, y: -0.5 },
  { shapeType: Shape2DType.Cuboid, arg0: 20, arg1: 0.5 }
);

const { bodySlot } = await physics.createRigidBody(
  { bodyType: BodyType.Dynamic, x: 0, y: 5 },
  { shapeType: Shape2DType.Ball, arg0: 0.5, density: 1.0 }
);

// Inside requestAnimationFrame: lock-free, zero-allocation transform read
// Layout per body: [x, y, angle, 0] (4 floats)
const transforms = physics.getActiveTransforms();
const base = bodySlot * TRANSFORM_2D_STRIDE;
const x = transforms[base];
const y = transforms[base + 1];
const angle = transforms[base + 2];
```

## Platforms

Prebuilt native binaries are packaged under `platforms/` for:
- **Android** (`arm64-v8a`, `armeabi-v7a`, `x86_64`)
- **iOS** (`Rapier2dNapi.xcframework`: device + simulator arm64)
- **Windows & Xbox GDK** (`x64`, `arm64`)
- **Linux** (`x64`, `arm64`)

For 3D physics, see [`@herefishyfish/nativescript-rapier3d`](https://www.npmjs.com/package/@herefishyfish/nativescript-rapier3d).
