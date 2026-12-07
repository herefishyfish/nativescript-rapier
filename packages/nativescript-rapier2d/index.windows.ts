import { NativeRapier2DAddon, validateNative2DAddon } from './common';

export * from './common';
export * from './physics-slab';
export * from './client';
export * from './compat';
export { default } from './compat';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

interface NodeLikeGlobal {
  __XBOX_GDK__?: boolean;
  process?: { env?: Record<string, string | undefined>; arch?: string };
}

interface PathLike {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
}

let cachedAddon: NativeRapier2DAddon | null = null;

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
    fileNames.push('rapier2d_napi.xbox-x64.node');
  }

  if (arch === 'arm64') {
    fileNames.push(pathMod.join('arm64', 'rapier2d_napi.node'), 'rapier2d_napi.win32-arm64-msvc.node');
  } else {
    fileNames.push(pathMod.join('x64', 'rapier2d_napi.node'), 'rapier2d_napi.win32-x64-msvc.node');
  }

  fileNames.push('rapier2d_napi.node');

  const candidates: string[] = [];
  for (const dir of baseDirs) {
    for (const fileName of fileNames) {
      candidates.push(pathMod.join(dir, fileName));
    }
  }
  return candidates;
}

export function loadRapier2DAddon(): NativeRapier2DAddon {
  if (cachedAddon) {
    return cachedAddon;
  }

  const errors: string[] = [];

  if (typeof __non_webpack_require__ === 'function') {
    const nsCandidates = isXboxGdkRuntime()
      ? ['system_lib://rapier2d_napi.xbox-x64.node', 'system_lib://rapier2d_napi.node']
      : ['system_lib://rapier2d_napi.node'];
    for (const specifier of nsCandidates) {
      try {
        const raw: unknown = __non_webpack_require__(specifier);
        cachedAddon = validateNative2DAddon(raw, specifier);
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
      cachedAddon = validateNative2DAddon(raw, candidatePath);
      return cachedAddon;
    } catch (err) {
      errors.push(`${candidatePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(
    `Unable to load Windows/Xbox N-API addon rapier2d_napi. Build with "pnpm run build:rust && pnpm run stage:windows".\n${errors.join('\n')}`
  );
}
