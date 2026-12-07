import { NativeRapierAddon, validateNativeAddon } from './common';

export * from './common';
export * from './worker/physics-slab';
export * from './worker/client';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

let cachedAddon: NativeRapierAddon | null = null;

/**
 * Resolves the statically linked `rapier_napi` N-API module registered at launch
 * by `platforms/ios/src/rapier_napi_register.c` via `napi_module_register`.
 */
export function loadRapierAddon(): NativeRapierAddon {
  if (cachedAddon) {
    return cachedAddon;
  }
  const raw: unknown =
    typeof __non_webpack_require__ === 'function'
      ? __non_webpack_require__('rapier_napi')
      : undefined;
  cachedAddon = validateNativeAddon(raw, 'iOS static module "rapier_napi"');
  return cachedAddon;
}
