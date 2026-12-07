import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.argv.includes('--debug') ? 'debug' : 'release';
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

const targets = [
  { crate: 'rapier3d-napi', lib: 'rapier3d_napi', pkg: 'nativescript-rapier3d' },
  { crate: 'rapier2d-napi', lib: 'rapier2d_napi', pkg: 'nativescript-rapier2d' },
];

for (const { crate, lib, pkg } of targets) {
  let srcName;
  let destDir;
  let destName;

  if (process.platform === 'win32') {
    srcName = `${lib}.dll`;
    destDir = path.join(rootDir, 'packages', pkg, 'platforms', 'windows', arch);
    destName = `${lib}.node`;
  } else if (process.platform === 'linux') {
    srcName = `lib${lib}.so`;
    destDir = path.join(rootDir, 'packages', pkg, 'platforms', 'linux');
    destName = arch === 'arm64' ? `${lib}.linux-arm64-gnu.node` : `${lib}.linux-x64-gnu.node`;
  } else {
    console.error(`Host staging helper supports Windows and Linux. Found: ${process.platform}`);
    process.exit(1);
  }

  const srcPath = path.join(rootDir, 'target', profile, srcName);
  if (!fs.existsSync(srcPath)) {
    console.error(
      `Built native artifact not found at ${srcPath}. Run "cargo build ${profile === 'release' ? '--release ' : ''}-p ${crate}" first.`
    );
    process.exit(1);
  }

  fs.mkdirSync(destDir, { recursive: true });
  const destPath = path.join(destDir, destName);
  fs.copyFileSync(srcPath, destPath);
  console.log(`Staged ${srcPath} -> ${destPath}`);
}
