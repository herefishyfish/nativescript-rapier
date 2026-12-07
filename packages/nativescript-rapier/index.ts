import { NativeRapierAddon } from './common';
import { loadRapierAddon as loadWindows } from './index.windows';
import { loadRapierAddon as loadLinux } from './index.linux';
import { loadRapierAddon as loadAndroid } from './index.android';
import { loadRapierAddon as loadIos } from './index.ios';

export * from './common';
export * from './worker/physics-slab';
export * from './worker/client';

declare const __ANDROID__: boolean | undefined;
declare const __APPLE__: boolean | undefined;
declare const __WINDOWS__: boolean | undefined;
declare const __LINUX__: boolean | undefined;

/**
 * Fallback entry point used by Node.js tooling, unit tests, and bundlers when
 * platform-specific file resolution (`.ios.ts`, `.android.ts`, `.windows.ts`, `.linux.ts`)
 * is not active.
 */
export function loadRapierAddon(): NativeRapierAddon {
  if (typeof __APPLE__ !== 'undefined' && __APPLE__) {
    return loadIos();
  }
  if (typeof __ANDROID__ !== 'undefined' && __ANDROID__) {
    return loadAndroid();
  }
  if (typeof __WINDOWS__ !== 'undefined' && __WINDOWS__) {
    return loadWindows();
  }
  if (typeof __LINUX__ !== 'undefined' && __LINUX__) {
    return loadLinux();
  }

  const g = globalThis as unknown as {
    android?: unknown;
    NSObject?: unknown;
    process?: { platform?: string };
  };

  if (typeof g.NSObject !== 'undefined') {
    return loadIos();
  }
  if (typeof g.android !== 'undefined') {
    return loadAndroid();
  }
  if (g.process?.platform === 'win32') {
    return loadWindows();
  }
  return loadLinux();
}
