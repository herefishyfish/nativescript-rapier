import { NativeRapier2DAddon, validateNative2DAddon } from './common';

export * from './common';
export * from './physics-slab';
export * from './client';
export * from './compat';
export { default } from './compat';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

interface NativeScriptAndroidRuntimeGlobal {
  __nsLoadNapiModule?: (libraryName: string) => unknown;
}

let cachedAddon: NativeRapier2DAddon | null = null;

export function loadRapier2DAddon(): NativeRapier2DAddon {
  if (cachedAddon) {
    return cachedAddon;
  }

  const runtimeGlobal = globalThis as unknown as NativeScriptAndroidRuntimeGlobal;
  const attempts: Array<{ label: string; load: () => unknown }> = [
    {
      label: 'system_lib://librapier2d_napi.so',
      load: () => {
        if (typeof __non_webpack_require__ === 'function') {
          return __non_webpack_require__('system_lib://librapier2d_napi.so');
        }
        throw new Error('__non_webpack_require__ is unavailable');
      },
    },
    {
      label: 'librapier2d_napi.so',
      load: () => {
        if (typeof __non_webpack_require__ === 'function') {
          return __non_webpack_require__('librapier2d_napi.so');
        }
        throw new Error('__non_webpack_require__ is unavailable');
      },
    },
    {
      label: 'rapier2d_napi',
      load: () => {
        if (typeof __non_webpack_require__ === 'function') {
          return __non_webpack_require__('rapier2d_napi');
        }
        throw new Error('__non_webpack_require__ is unavailable');
      },
    },
  ];

  if (typeof runtimeGlobal.__nsLoadNapiModule === 'function') {
    const loader = runtimeGlobal.__nsLoadNapiModule;
    attempts.splice(1, 0, {
      label: '__nsLoadNapiModule("librapier2d_napi.so")',
      load: () => loader('librapier2d_napi.so'),
    });
  }

  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      const candidate = attempt.load();
      cachedAddon = validateNative2DAddon(candidate, attempt.label);
      return cachedAddon;
    } catch (err) {
      errors.push(`${attempt.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(
    `Unable to load Android N-API addon librapier2d_napi.so.\n${errors.join('\n')}`
  );
}
