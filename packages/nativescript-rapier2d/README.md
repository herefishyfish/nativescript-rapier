# @herefishyfish/nativescript-rapier2d

Zero-overhead NativeScript 9.1+ N-API v8 native replacement for `@dimforge/rapier2d` / `@dimforge/rapier2d-compat`, backed by upstream [`rapier2d`](https://rapier.rs/), Rayon multi-threading, zero-copy `Float32Array` slabs, and an optional dedicated Rust background simulation thread.

## Install

```bash
npm install @herefishyfish/nativescript-rapier2d
```

## Drop-In `@dimforge/rapier2d` Polyfill

Use the standard Dimforge API directly (or alias `@dimforge/rapier2d` and `@dimforge/rapier2d-compat` in `webpack.config.js` to swap WASM for native N-API with zero app changes):

```ts
import RAPIER from '@herefishyfish/nativescript-rapier2d';

await RAPIER.init();

const world = new RAPIER.World({ x: 0, y: -9.81 });
const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5));
world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5), ground);

const ball = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5));
world.createCollider(RAPIER.ColliderDesc.ball(0.5).setRestitution(0.4), ball);

// Synchronous main-thread step (Rayon multi-threaded inside Rust), matching WASM Rapier semantics:
world.step();
const pos = ball.translation(); // reads directly from the zero-copy Float32Array slab
const angle = ball.rotation();
```

To redirect existing `@dimforge/rapier2d` imports in NativeScript `webpack.config.js`:

```js
config.resolve.alias.set('@dimforge/rapier2d', '@herefishyfish/nativescript-rapier2d');
config.resolve.alias.set('@dimforge/rapier2d-compat', '@herefishyfish/nativescript-rapier2d');
```

## Zero-Allocation Slab & Off-Thread Rust Loop

For high body counts, read `world.transforms` (`[x, y, angle, 0]` per slot) directly or use `OffThreadPhysicsClient2D` to run Rapier on a dedicated Rust `std::thread` over a lock-free double-buffered `SharedArrayBuffer`:

```ts
import { BodyType, OffThreadPhysicsClient2D, Shape2DType } from '@herefishyfish/nativescript-rapier2d';

const physics = new OffThreadPhysicsClient2D({ targetHz: 60, maxBodies: 1024 });
await physics.init();
const transforms = physics.getActiveTransforms(); // lock-free, zero allocations
```

## Platforms

Prebuilt native binaries are packaged under `platforms/` for:
- **Android** (`arm64-v8a`, `armeabi-v7a`, `x86_64`)
- **iOS** (`Rapier2dNapi.xcframework`: device + simulator arm64)
- **Windows & Xbox GDK** (`x64`, `arm64`)
- **Linux** (`x64`, `arm64`)

For 3D physics, see [`@herefishyfish/nativescript-rapier3d`](https://www.npmjs.com/package/@herefishyfish/nativescript-rapier3d).
