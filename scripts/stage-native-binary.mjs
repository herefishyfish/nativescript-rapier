import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const profile = process.argv.includes('--debug') ? 'debug' : 'release';
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

let srcName;
let destDir;
let destName;

if (process.platform === 'win32') {
  srcName = 'rapier_napi.dll';
  destDir = path.join(rootDir, 'packages', 'nativescript-rapier', 'platforms', 'windows');
  destName = arch === 'arm64' ? 'rapier_napi.win32-arm64-msvc.node' : 'rapier_napi.win32-x64-msvc.node';
} else if (process.platform === 'linux') {
  srcName = 'librapier_napi.so';
  destDir = path.join(rootDir, 'packages', 'nativescript-rapier', 'platforms', 'linux');
  destName = arch === 'arm64' ? 'rapier_napi.linux-arm64-gnu.node' : 'rapier_napi.linux-x64-gnu.node';
} else {
  console.error(`Host staging helper supports Windows and Linux. Found: ${process.platform}`);
  process.exit(1);
}

const srcPath = path.join(rootDir, 'target', profile, srcName);
if (!fs.existsSync(srcPath)) {
  console.error(`Built native artifact not found at ${srcPath}. Run "cargo build ${profile === 'release' ? '--release ' : ''}-p rapier-napi" first.`);
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });
const destPath = path.join(destDir, destName);
fs.copyFileSync(srcPath, destPath);
console.log(`Staged ${srcPath} -> ${destPath}`);

if (process.platform === 'win32') {
  const archDir = path.join(destDir, arch);
  fs.mkdirSync(archDir, { recursive: true });
  const nsWinDest = path.join(archDir, 'rapier_napi.node');
  fs.copyFileSync(srcPath, nsWinDest);
  console.log(`Staged ${srcPath} -> ${nsWinDest}`);
}
