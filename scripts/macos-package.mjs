import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { asarVersion, builderVersion, productName } from './macos-builder.config.mjs';

export const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const outputRoot = join(repository, 'apps/desktop/dist/macos');
export const compiledPath = /^(out\/main\/index\.js|out\/preload\/index\.js|out\/renderer\/index\.html|out\/renderer\/assets\/[A-Za-z0-9_-]+\.(js|css))$/;
export const requiredCompiled = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html'];
export const tools = ['/usr/bin/uname', '/usr/bin/lipo', '/usr/bin/file', '/usr/bin/plutil', '/usr/bin/hdiutil', '/usr/bin/ditto', '/usr/bin/unzip'];

export function assertHost(platform = process.platform, arch = process.arch, machine) {
  if (platform !== 'darwin') throw new Error('macOS packaging/audit requires a macOS host; no other OS artifact is produced.');
  machine ??= run('/usr/bin/uname', ['-m']).trim();
  if (!['arm64', 'x64'].includes(arch) || machine !== (arch === 'arm64' ? 'arm64' : 'x86_64')) {
    throw new Error('Host/Node architecture mismatch: use native arm64 or x64 Node, not Rosetta or a cross target.');
  }
  return arch;
}

// Construct rather than filter an inherited environment: never read credential variables.
export function packagingEnvironment(work, executable = process.execPath) {
  return {
    PATH: `${dirname(executable)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: join(work, 'home'),
    TMPDIR: `${join(work, 'tmp')}/`,
    CI: 'true',
    NODE_ENV: 'production',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    ELECTRON_BUILDER_CACHE: join(work, 'cache/builder'),
    ELECTRON_CACHE: join(work, 'cache/electron'),
    LANG: 'en_US.UTF-8',
  };
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' },
    ...options,
  });
  if (result.error || result.status !== 0) {
    // Do not forward arbitrary subprocess errors or environment-sensitive logs.
    throw new Error(`Required command failed: ${command} (exit ${result.status ?? 'unavailable'}).`);
  }
  return result.stdout ?? '';
}

export function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function assertInside(root, path) {
  const rel = relative(realpathSync(root), realpathSync(path));
  if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) throw new Error('Path escapes the generated directory.');
}

export function regularFiles(root, prefix = '') {
  const files = [];
  const directory = join(root, prefix);
  if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new Error('Expected a real generated directory.');
  for (const name of readdirSync(directory).sort()) {
    if (!/^[A-Za-z0-9._ -]+$/.test(name)) throw new Error('Unexpected generated filename.');
    const path = join(directory, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) throw new Error('Symlinks are not permitted in application build input.');
    if (stat.isDirectory()) files.push(...regularFiles(root, rel));
    else if (stat.isFile() && stat.size > 0 && stat.size <= 32 * 1024 * 1024) files.push(rel);
    else throw new Error('Empty, oversized or special build input.');
    if (files.length > 1000) throw new Error('Too many build input files.');
  }
  return files;
}

export function buildInventory(stage) {
  const paths = regularFiles(join(stage, 'out')).map((path) => `out/${path}`);
  if (!requiredCompiled.every((path) => paths.includes(path)) || !paths.some((path) => path.endsWith('.css')) ||
      !paths.some((path) => path.startsWith('out/renderer/assets/') && path.endsWith('.js'))) {
    throw new Error('Complete compiled main, preload and renderer outputs are required.');
  }
  for (const path of paths) {
    if (!compiledPath.test(path)) throw new Error('Build output violates the compiled-file whitelist.');
    const text = readFileSync(join(stage, path), 'utf8');
    if (/sourceMappingURL|@temivo\/core|from\s*['"](?:react|react-dom)['"]|require\(['"](?:react|react-dom)['"]\)/.test(text)) {
      throw new Error('Unbundled dependency or source map in compiled output.');
    }
  }
  return Object.fromEntries(paths.map((path) => [path, sha256(join(stage, path))]));
}

export function packageMetadata(metadata) {
  if (!/^\d+\.\d+\.\d+$/.test(metadata.version)) throw new Error('A plain numeric desktop version is required.');
  if (metadata.main !== './out/main/index.js') throw new Error('Desktop main entry changed; review the packaging whitelist.');
  return {
    name: 'temivo', productName, version: metadata.version,
    description: 'Temivo desktop app (Electron + React).', main: './out/main/index.js', private: true,
  };
}

export function dependencyMetadata(root = repository) {
  const require = createRequire(join(root, 'package.json'));
  const desktopRequire = createRequire(join(root, 'apps/desktop/package.json'));
  const builder = require('electron-builder/package.json');
  const asar = JSON.parse(readFileSync(join(dirname(require.resolve('@electron/asar')), '../package.json'), 'utf8'));
  const electron = desktopRequire('electron/package.json');
  if (builder.version !== builderVersion || asar.version !== asarVersion || !/^45\.\d+\.\d+$/.test(electron.version)) {
    throw new Error('Installed packager/ASAR/Electron version mismatch; install the pinned lockfile.');
  }
  return { builder: builder.version, asar: asar.version, electron: electron.version, node: process.versions.node };
}

export function assertArtifacts(paths, output, version, arch) {
  const expected = ['dmg', 'zip'].map((ext) => join(output, `Temivo-${version}-${arch}-unsigned.${ext}`));
  if (paths.length !== 2 || !expected.every((path) => paths.includes(path))) throw new Error('Packager did not return exactly the expected DMG and ZIP.');
  for (const path of paths) {
    assertInside(output, path);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1024 || stat.size > 2 * 1024 ** 3) throw new Error('Missing or invalid package artifact.');
  }
  return expected;
}

export async function packageMacos() {
  const arch = assertHost();
  const versions = dependencyMetadata();
  for (const tool of tools) if (!lstatSync(tool).isFile()) throw new Error(`Required macOS tool is missing: ${tool}`);
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: repository }).trim();
  if (!/^[a-f0-9]{40}$/.test(head) || run('git', ['status', '--porcelain'], { cwd: repository }).trim()) {
    throw new Error('Package a clean committed checkout; artifacts must identify their exact source SHA.');
  }
  const metadata = packageMetadata(JSON.parse(readFileSync(join(repository, 'apps/desktop/package.json'), 'utf8')));
  mkdirSync(outputRoot, { recursive: true });
  assertInside(repository, outputRoot);
  const output = mkdtempSync(join(outputRoot, `${metadata.version}-${arch}-${head.slice(0, 12)}-`));
  const work = join(output, 'work');
  const stage = join(work, 'app');
  for (const dir of [stage, join(stage, 'resources'), join(work, 'home'), join(work, 'tmp')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx' });
  const desktopRequire = createRequire(join(repository, 'apps/desktop/package.json'));
  for (const name of ['react', 'react-dom']) {
    copyFileSync(join(dirname(desktopRequire.resolve(`${name}/package.json`)), 'LICENSE'), join(stage, 'resources', `LICENSE.${name}.txt`));
  }
  const env = packagingEnvironment(work);
  // This is the only packager/build process. It receives no inherited credentials or config paths.
  run(process.execPath, [join(repository, 'scripts/macos-package-worker.mjs'), output], { cwd: stage, env, stdio: 'inherit' });
  const compiled = buildInventory(stage);
  const paths = JSON.parse(readFileSync(join(work, 'artifacts.json'), 'utf8'));
  assertArtifacts(paths, output, metadata.version, arch);
  const manifest = { format: 'temivo-macos-package', version: 1, head, arch, appVersion: metadata.version, versions, compiled, metadata };
  writeFileSync(join(output, 'build-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  const { auditMacos } = await import('./macos-audit.mjs');
  const report = await auditMacos(output);
  writeFileSync(join(output, 'audit.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ output: relative(repository, output), ...report }, null, 2));
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) throw new Error('Usage: pnpm package:macos (current host only; no overrides).');
  packageMacos().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
