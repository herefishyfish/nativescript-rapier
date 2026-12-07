import { NativeRapier2DAddon } from './common';
import { loadRapier2DAddon as loadWindows } from './index.windows';
import { loadRapier2DAddon as loadLinux } from './index.linux';
import { loadRapier2DAddon as loadAndroid } from './index.android';
import { loadRapier2DAddon as loadIos } from './index.ios';

export * from './common';
export * from './physics-slab';
export * from './client';
export * from './compat';
export { default } from './compat';

declare const __ANDROID__: boolean | undefined;
declare const __APPLE__: boolean | undefined;
declare const __WINDOWS__: boolean | undefined;
declare const __LINUX__: boolean | undefined;

export function loadRapier2DAddon(): NativeRapier2DAddon {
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
