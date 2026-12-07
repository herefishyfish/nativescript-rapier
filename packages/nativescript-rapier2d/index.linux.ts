import { NativeRapier2DAddon, validateNative2DAddon } from './common';

export * from './common';
export * from './physics-slab';
export * from './client';
export * from './compat';
export { default } from './compat';

declare const __non_webpack_require__: ((id: string) => unknown) | undefined;

interface NodeLikeGlobal {
  process?: { arch?: string };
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

function resolveLinuxBinaryCandidates(): string[] {
  const g = globalThis as unknown as NodeLikeGlobal;
  const arch = g.process?.arch ?? 'x64';
  const pathMod = runtimeRequire('path') as PathLike;
  const baseDirs = [
    pathMod.resolve(__dirname, 'platforms', 'linux'),
    pathMod.resolve(__dirname, '..', 'platforms', 'linux'),
  ];
  const fileNames: string[] = [];

  if (arch === 'arm64') {
    fileNames.push('rapier2d_napi.linux-arm64-gnu.node', 'librapier2d_napi.arm64.so');
  } else {
    fileNames.push('rapier2d_napi.linux-x64-gnu.node', 'librapier2d_napi.x64.so');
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

  const candidates = resolveLinuxBinaryCandidates();
  const errors: string[] = [];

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
    `Unable to load Linux N-API addon rapier2d_napi from platforms/linux/.\n${errors.join('\n')}`
  );
}
