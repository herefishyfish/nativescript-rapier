# nativescript-rapier

Monorepo containing a Rust N-API v8 binding for upstream Rapier physics, a NativeScript 9.1+ multi-platform plugin with a lock-free `SharedArrayBuffer` worker, and a `@nativescript/canvas` demo app running Three.js and Pixi3D scenes against the shared transform slab.

## Repository layout

- `crates/rapier-napi`: Rust `cdylib` and `staticlib` crate wrapping `rapier3d` (and feature-gated `rapier2d`) over N-API v8.
- `packages/nativescript-rapier`: NativeScript 9.1+ plugin with iOS, Android, Windows, Xbox GDK, and Linux loaders, zero-allocation TypeScript wrappers, and an off-thread `SharedArrayBuffer` worker.
- `apps/demo-nativescript`: NativeScript Canvas app with switchable Three.js `InstancedMesh` and Pixi3D scenes plus a live HUD.
- `.github/workflows/build.yml`: Multi-platform CI building native artifacts for Linux, Windows, Xbox GDK, Android, and iOS.
- `renovate.json`: Automated dependency tracking for `rapier3d`, `rapier2d`, `napi`, `napi-derive`, and `napi-build`.

## Architecture

`rapier-napi` splits work into two paths.

1. Cold path: ~20 `#[napi]` methods handle world setup, rigid body creation and removal, collider attachment, joints, and raycasting. Bodies, colliders, and joints use compact `u32` slot indices instead of per-entity JavaScript class wrappers.
2. Hot path: Three contiguous typed-array memory slabs eliminate per-frame FFI calls and JavaScript heap allocations.
   - Transform output slab (`Float32Array`, `maxBodies * 7` floats): `[x, y, z, qx, qy, qz, qw]`.
   - Command input batch slab (`ArrayBuffer` aliased as `Uint32Array` and `Float32Array`, `maxCommands * 6` words): `[cmdType, bodySlotOrParam, arg0, arg1, arg2, arg3]`.
   - Collision and trigger event slab (`Uint32Array`, `maxEvents * 4` words): `[eventType, colliderA, colliderB, flags]`.

In off-thread worker mode (`OffThreadPhysicsClient`), `worker/physics-slab.ts` partitions a single `SharedArrayBuffer` into a 64-byte `Int32Array` atomic header, two double-buffered transform pages, two double-buffered event pages, and a lock-free `Atomics.compareExchange` command ring. The worker calls `RapierWorld.stepInto(...)` to write directly into the inactive `SharedArrayBuffer` page with zero copies, then flips the active page index with `Atomics.store`.

## Prerequisites

- Rust 1.88 or newer (`rustup`)
- Node.js 22 or newer and `pnpm` 10
- NativeScript CLI (`npm i -g nativescript`) for mobile builds
- Optional cross-compilation targets:
  - Android: `cargo-ndk` and Android NDK 24+
  - iOS: macOS with Xcode and targets `aarch64-apple-ios` and `aarch64-apple-ios-sim`

## Build and test locally

1. Install workspace dependencies.

	pnpm install

2. Run the Rust physics unit tests across all feature configurations.

	pnpm run test:rust
	pnpm run test:rust:deterministic
	pnpm run test:rust:2d

3. Build the native N-API binary for your host OS, stage it into `packages/nativescript-rapier/platforms/`, compile the TypeScript plugin, and run the end-to-end native slab verification script.

	pnpm run build:rust
	pnpm run stage:windows
	pnpm run build:plugin
	pnpm run test:native

4. Typecheck both the plugin package and the NativeScript demo app.

	pnpm run typecheck

## Build native artifacts for mobile targets

### Android

Build `librapier_napi.so` for `arm64-v8a`, `armeabi-v7a`, and `x86_64` into `packages/nativescript-rapier/platforms/android/src/main/jniLibs/`:

	cargo ndk --platform 24 -t arm64-v8a -t armeabi-v7a -t x86_64 -o packages/nativescript-rapier/platforms/android/src/main/jniLibs build --release -p rapier-napi

### iOS

Build the device and simulator static libraries and bundle `RapierNapi.xcframework`:

	cargo build --release -p rapier-napi --target aarch64-apple-ios
	cargo build --release -p rapier-napi --target aarch64-apple-ios-sim
	mkdir -p target/ios-headers
	cp packages/nativescript-rapier/platforms/ios/src/rapier_napi.h target/ios-headers/
	cp packages/nativescript-rapier/platforms/ios/src/module.modulemap target/ios-headers/
	xcodebuild -create-xcframework \
		-library target/aarch64-apple-ios/release/librapier_napi.a \
		-headers target/ios-headers \
		-library target/aarch64-apple-ios-sim/release/librapier_napi.a \
		-headers target/ios-headers \
		-output packages/nativescript-rapier/platforms/ios/RapierNapi.xcframework

`packages/nativescript-rapier/platforms/ios/src/rapier_napi_register.c` registers the statically linked `rapier_napi` N-API module at launch via `__attribute__((constructor))` so `require('rapier_napi')` resolves without dynamic loading.

## Run the NativeScript demo app

The demo app in `apps/demo-nativescript` links `packages/nativescript-rapier` directly through the pnpm workspace (`"nativescript-rapier": "workspace:*"`) and webpack alias.

1. Build the plugin JavaScript output and native artifacts for your target platform.

	pnpm run build:plugin

2. Run the demo on Android, iOS, or Windows.

	cd apps/demo-nativescript
	ns run android
	ns run ios
	..\..\node_modules\.bin\ns.cmd run windows --no-hmr

Both scenes use GPU instancing (`THREE.InstancedMesh` in Three.js and `Mesh3D.createInstance()` with `InstancedStandardMaterial` in Pixi3D) so hundreds of rigid bodies draw in two instanced WebGL calls per frame. Use the top HUD overlay to switch between **Three.js 3D** and **Pixi3D**, spawn 50-body bursts, fire a radial impulse wave, reset the arena, or tap anywhere on the canvas to apply a localized impulse through the shared command ring.
