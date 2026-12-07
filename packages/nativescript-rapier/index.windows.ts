import { NativeRapierAddon, validateNativeAddon } from './common';

export * from './common';
export * from './worker/physics-slab';
export * from './worker/client';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

interface NodeLikeGlobal {
  __XBOX_GDK__?: boolean;
  process?: { env?: Record<string, string | undefined>; arch?: string };
}

interface PathLike {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
}

let cachedAddon: NativeRapierAddon | null = null;

function runtimeRequire(id: string): unknown {
  if (typeof __non_webpack_require__ === 'function') {
    return __non_webpack_require__(id);
  }
  return require(id);
}

function isXboxGdkRuntime(): boolean {
  const g = globalThis as unknown as NodeLikeGlobal;
  if (g.__XBOX_GDK__ === true) {
    return true;
  }
  const env = g.process?.env;
  return Boolean(env && (env.XBOX_GDK === '1' || env.NATIVESCRIPT_TARGET === 'xbox'));
}

function resolveWindowsBinaryCandidates(): string[] {
  const g = globalThis as unknown as NodeLikeGlobal;
  const arch = g.process?.arch ?? 'x64';
  const pathMod = runtimeRequire('path') as PathLike;
  const baseDirs = [
    pathMod.resolve(__dirname, 'platforms', 'windows'),
    pathMod.resolve(__dirname, '..', 'platforms', 'windows'),
  ];
  const fileNames: string[] = [];

  if (isXboxGdkRuntime()) {
    fileNames.push('rapier_napi.xbox-x64.node');
  }

  if (arch === 'arm64') {
    fileNames.push('rapier_napi.win32-arm64-msvc.node');
  } else {
    fileNames.push('rapier_napi.win32-x64-msvc.node');
  }

  fileNames.push('rapier_napi.node');

  const candidates: string[] = [];
  for (const dir of baseDirs) {
    for (const fileName of fileNames) {
      candidates.push(pathMod.join(dir, fileName));
    }
  }
  return candidates;
}

/**
 * Loads the prebuilt Windows or Xbox GDK N-API addon from `platforms/windows/`.
 */
export function loadRapierAddon(): NativeRapierAddon {
  if (cachedAddon) {
    return cachedAddon;
  }

  const errors: string[] = [];

  // NativeScript Windows runtime resolves `system_lib://rapier_napi.node` next to the app executable.
  if (typeof __non_webpack_require__ === 'function') {
    const nsCandidates = isXboxGdkRuntime()
      ? ['system_lib://rapier_napi.xbox-x64.node', 'system_lib://rapier_napi.node']
      : ['system_lib://rapier_napi.node'];
    for (const specifier of nsCandidates) {
      try {
        const raw: unknown = __non_webpack_require__(specifier);
        cachedAddon = validateNativeAddon(raw, specifier);
        return cachedAddon;
      } catch (err) {
        errors.push(`${specifier}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  const candidates = resolveWindowsBinaryCandidates();
  for (const candidatePath of candidates) {
    try {
      const raw: unknown = runtimeRequire(candidatePath);
      cachedAddon = validateNativeAddon(raw, candidatePath);
      return cachedAddon;
    } catch (err) {
      errors.push(`${candidatePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(
    `Unable to load Windows/Xbox N-API addon. Build with "pnpm run build:rust && pnpm run stage:windows".\n${errors.join('\n')}`
  );
}
