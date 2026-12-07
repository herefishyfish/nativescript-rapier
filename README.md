# nativescript-rapier

Monorepo containing zero-overhead Rust N-API v8 bindings for upstream [Rapier](https://rapier.rs/) physics, two Dimforge-style NativeScript 9.1+ multi-platform npm packages (`@herefishyfish/nativescript-rapier3d` and `@herefishyfish/nativescript-rapier2d`) powered by a dedicated Rust background simulation thread over a lock-free `SharedArrayBuffer`, and a `@nativescript/canvas` demo app running GPU-instanced Three.js 3D, Pixi3D, and PixiJS 2D scenes.

## Packages

| Package | Rust Crate | Native Binary | Transform Layout |
| :--- | :--- | :--- | :--- |
| [`@herefishyfish/nativescript-rapier3d`](packages/nativescript-rapier3d) | `crates/rapier3d-napi` | `rapier3d_napi` (~2.65 MB) | 7 floats/body `[x, y, z, qx, qy, qz, qw]` |
| [`@herefishyfish/nativescript-rapier2d`](packages/nativescript-rapier2d) | `crates/rapier2d-napi` | `rapier2d_napi` (~2.11 MB) | 4 floats/body `[x, y, angle, 0]` |

## Repository layout

- `crates/rapier-napi-common`: Shared N-API pinned slabs, slot table, lock-free command ring protocol, Rayon thread-pool initialization, and generic Rust `std::thread` background stepper.
- `crates/rapier3d-napi`: Rust `cdylib` and `staticlib` crate wrapping `rapier3d` over N-API v8.
- `crates/rapier2d-napi`: Rust `cdylib` and `staticlib` crate wrapping `rapier2d` over N-API v8 with full feature parity (joints, raycasting, command batching, collision/trigger events, and Rust background loop).
- `packages/nativescript-rapier3d`: NativeScript 9.1+ 3D plugin with iOS, Android, Windows, Xbox GDK, and Linux loaders and `OffThreadPhysicsClient`.
- `packages/nativescript-rapier2d`: NativeScript 9.1+ 2D plugin with iOS, Android, Windows, Xbox GDK, and Linux loaders and `OffThreadPhysicsClient2D`.
- `apps/demo-nativescript`: NativeScript Canvas app with switchable GPU-instanced Three.js and Pixi3D scenes plus a live HUD.
- `.github/workflows/build.yml`: Multi-platform CI building both 3D and 2D native artifacts for Linux, Windows, Xbox GDK, Android, and iOS and packing release tarballs.
- `renovate.json`: Automated dependency tracking for `rapier3d`, `rapier2d`, `napi`, `napi-derive`, and `napi-build`.

## Architecture

Each binding splits work into three layers:

1. **Drop-in `@dimforge/rapier3d` / `@dimforge/rapier2d` TypeScript polyfill (`compat.ts`):** Exposes `RAPIER.init()`, `World`, `RigidBodyDesc`, `ColliderDesc`, `JointData`, `EventQueue`, `Ray`, and body/collider handles over the zero-copy slab so existing WASM Rapier code runs natively on the main thread (Rayon-parallelized inside Rust) via a simple webpack alias.
2. **Cold path:** Thin `#[napi]` methods handle world setup, rigid body creation and removal, collider attachment, joints, and raycasting. Entities use compact `u32` slot indices instead of per-entity JavaScript class wrappers.
3. **Hot path (zero-copy `SharedArrayBuffer` + optional dedicated Rust thread):**
   - `OffThreadPhysicsClient` (3D) and `OffThreadPhysicsClient2D` (2D) allocate a single `SharedArrayBuffer` partitioned into a 64-byte `Int32Array` atomic header, two double-buffered transform pages, two double-buffered collision event pages, and a lock-free `Atomics.compareExchange` command ring.
   - `startBackgroundLoop` pins those TypedArray views via `napi_ref` and runs a dedicated Rust `std::thread` (`rapier-sim-loop`) at 60 or 120 Hz, stepping Rapier (parallelized internally via Rayon) directly into the inactive page and flipping `ActivePage` with an atomic release store.
   - Because there is no JS `Worker` or `postMessage`, off-thread physics works identically on Android, iOS, Windows, Xbox GDK, and Linux, keeps main-thread physics overhead down to ~5 µs per frame (just reading the float array), and avoids booting a second JS engine.

## Prerequisites

- Rust 1.88 or newer (`rustup`)
- Node.js 22 or newer and `pnpm` 10
- NativeScript CLI (`npm i -g nativescript`) for mobile builds
- Optional cross-compilation targets:
  - Android: `cargo-ndk` and Android NDK 24+
  - iOS: macOS with Xcode and targets `aarch64-apple-ios` and `aarch64-apple-ios-sim`

## Build and test locally

1. Install workspace dependencies:

   ```bash
   pnpm install
   ```

2. Run Rust unit tests across both parallel and deterministic feature sets:

   ```bash
   pnpm run test:rust
   pnpm run test:rust:deterministic
   ```

3. Build both native N-API binaries for your host OS, stage them into `packages/nativescript-rapier{3d,2d}/platforms/`, compile both TypeScript plugins, and run the end-to-end verification suite:

   ```bash
   pnpm run build:rust
   pnpm run stage:native
   pnpm run build:plugins
   pnpm run test:native
   pnpm run typecheck
   ```

## Publishing to npm

CI automatically builds all 5 platforms for both packages and uploads `herefishyfish-nativescript-rapier3d-0.1.0.tgz` and `herefishyfish-nativescript-rapier2d-0.1.0.tgz` in the `nativescript-rapier-tarballs` workflow artifact. Download the tarballs from a green `main` workflow run and publish them directly:

```bash
npm publish herefishyfish-nativescript-rapier3d-0.1.0.tgz --access public
npm publish herefishyfish-nativescript-rapier2d-0.1.0.tgz --access public
```

## Run the NativeScript demo app

The demo app in `apps/demo-nativescript` links both `@herefishyfish/nativescript-rapier3d` and `@herefishyfish/nativescript-rapier2d` through the pnpm workspace (`workspace:*`) and webpack aliases.

```bash
pnpm run build:plugins
cd apps/demo-nativescript
ns run android
ns run ios
..\..\node_modules\.bin\ns.cmd run windows --no-hmr
```
