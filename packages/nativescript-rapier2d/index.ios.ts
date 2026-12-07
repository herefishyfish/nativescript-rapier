import { NativeRapier2DAddon, validateNative2DAddon } from './common';

export * from './common';
export * from './physics-slab';
export * from './client';
export * from './compat';
export { default } from './compat';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

let cachedAddon: NativeRapier2DAddon | null = null;

export function loadRapier2DAddon(): NativeRapier2DAddon {
  if (cachedAddon) {
    return cachedAddon;
  }
  const raw: unknown =
    typeof __non_webpack_require__ === 'function'
      ? __non_webpack_require__('rapier2d_napi')
      : undefined;
  cachedAddon = validateNative2DAddon(raw, 'iOS static module "rapier2d_napi"');
  return cachedAddon;
}
