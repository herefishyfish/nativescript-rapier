# @herefishyfish/nativescript-rapier3d

Zero-overhead NativeScript 9.1+ N-API v8 native replacement for `@dimforge/rapier3d` / `@dimforge/rapier3d-compat`, backed by upstream [`rapier3d`](https://rapier.rs/), Rayon multi-threading, zero-copy `Float32Array` slabs, and an optional dedicated Rust background simulation thread.

## Install

```bash
npm install @herefishyfish/nativescript-rapier3d
```

## Drop-In `@dimforge/rapier3d` Polyfill

Use the standard Dimforge API directly (or alias `@dimforge/rapier3d` and `@dimforge/rapier3d-compat` in `webpack.config.js` to swap WASM for native N-API with zero app changes):

```ts
import RAPIER from '@herefishyfish/nativescript-rapier3d';

await RAPIER.init();

const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0));
world.createCollider(RAPIER.ColliderDesc.cuboid(14, 0.5, 14), ground);

const ball = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0));
world.createCollider(RAPIER.ColliderDesc.ball(0.5).setRestitution(0.4), ball);

// Synchronous main-thread step (Rayon multi-threaded inside Rust), matching WASM Rapier semantics:
world.step();
const pos = ball.translation(); // reads directly from the zero-copy Float32Array slab
```

To redirect existing `@dimforge/rapier3d` imports in NativeScript `webpack.config.js`:

```js
config.resolve.alias.set('@dimforge/rapier3d', '@herefishyfish/nativescript-rapier3d');
config.resolve.alias.set('@dimforge/rapier3d-compat', '@herefishyfish/nativescript-rapier3d');
```

## Zero-Allocation Slab & Off-Thread Rust Loop

For high body counts (200–2,000+ instanced meshes), read `world.transforms` (`[x, y, z, qx, qy, qz, qw]` per slot) directly or use `OffThreadPhysicsClient` to run Rapier on a dedicated Rust `std::thread` over a lock-free double-buffered `SharedArrayBuffer`:

```ts
import { BodyType, OffThreadPhysicsClient, ShapeType } from '@herefishyfish/nativescript-rapier3d';

const physics = new OffThreadPhysicsClient({ targetHz: 60, maxBodies: 1024 });
await physics.init();
const transforms = physics.getActiveTransforms(); // lock-free, zero allocations
```

## Platforms

Prebuilt native binaries are packaged under `platforms/` for:
- **Android** (`arm64-v8a`, `armeabi-v7a`, `x86_64`)
- **iOS** (`Rapier3dNapi.xcframework`: device + simulator arm64)
- **Windows & Xbox GDK** (`x64`, `arm64`)
- **Linux** (`x64`, `arm64`)

For 2D physics, see [`@herefishyfish/nativescript-rapier2d`](https://www.npmjs.com/package/@herefishyfish/nativescript-rapier2d).
