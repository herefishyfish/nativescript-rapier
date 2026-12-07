import { NativeRapierAddon, validateNativeAddon } from './common';

export * from './common';
export * from './physics-slab';
export * from './client';
export * from './compat';
export { default } from './compat';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

let cachedAddon: NativeRapierAddon | null = null;

export function loadRapierAddon(): NativeRapierAddon {
  if (cachedAddon) {
    return cachedAddon;
  }
  const raw: unknown =
    typeof __non_webpack_require__ === 'function'
      ? __non_webpack_require__('rapier3d_napi')
      : undefined;
  cachedAddon = validateNativeAddon(raw, 'iOS static module "rapier3d_napi"');
  return cachedAddon;
}
