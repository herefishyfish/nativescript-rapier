import { NativeRapierAddon, validateNativeAddon } from './common';

export * from './common';
export * from './worker/physics-slab';
export * from './worker/client';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

interface NativeScriptAndroidRuntimeGlobal {
  __nsLoadNapiModule?: (libraryName: string) => unknown;
}

let cachedAddon: NativeRapierAddon | null = null;

/**
 * Loads `librapier_napi.so` packaged in `platforms/android/src/main/jniLibs/<abi>/`
 * through NativeScript 9.1+'s `system_lib://` N-API loader so
 * `napi_register_module_v1` initializes cleanly against the Android V8 runtime.
 */
export function loadRapierAddon(): NativeRapierAddon {
  if (cachedAddon) {
    return cachedAddon;
  }

  const runtimeGlobal = globalThis as unknown as NativeScriptAndroidRuntimeGlobal;
  const attempts: Array<{ label: string; load: () => unknown }> = [
    {
      label: 'system_lib://librapier_napi.so',
      load: () => {
        if (typeof __non_webpack_require__ === 'function') {
          return __non_webpack_require__('system_lib://librapier_napi.so');
        }
        throw new Error('__non_webpack_require__ is unavailable');
      },
    },
    {
      label: 'librapier_napi.so',
      load: () => {
        if (typeof __non_webpack_require__ === 'function') {
          return __non_webpack_require__('librapier_napi.so');
        }
        throw new Error('__non_webpack_require__ is unavailable');
      },
    },
    {
      label: 'rapier_napi',
      load: () => {
        if (typeof __non_webpack_require__ === 'function') {
          return __non_webpack_require__('rapier_napi');
        }
        throw new Error('__non_webpack_require__ is unavailable');
      },
    },
  ];

  if (typeof runtimeGlobal.__nsLoadNapiModule === 'function') {
    const loader = runtimeGlobal.__nsLoadNapiModule;
    attempts.splice(1, 0, {
      label: '__nsLoadNapiModule("librapier_napi.so")',
      load: () => loader('librapier_napi.so'),
    });
  }

  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      const candidate = attempt.load();
      cachedAddon = validateNativeAddon(candidate, attempt.label);
      return cachedAddon;
    } catch (err) {
      errors.push(`${attempt.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(
    `Unable to load Android N-API addon librapier_napi.so.\n${errors.join('\n')}`
  );
}
