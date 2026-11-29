import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { asarVersion, builderVersion, productName } from './macos-builder.config.mjs';

export const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const outputRoot = join(repository, 'apps/desktop/dist/macos');
export const compiledPath = /^(out\/main\/index\.js|out\/preload\/index\.js|out\/renderer\/index\.html|out\/renderer\/assets\/[A-Za-z0-9_-]+\.(js|css))$/;
export const requiredCompiled = ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html'];
export const tools = ['/usr/bin/uname', '/usr/sbin/sysctl', '/usr/bin/tar', '/usr/bin/lipo', '/usr/bin/file', '/usr/bin/plutil', '/usr/bin/hdiutil', '/usr/bin/ditto', '/usr/bin/unzip'];

export function hostSignals(command = run) {
  return {
    arm64: command('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64']).trim(),
    translated: command('/usr/sbin/sysctl', ['-n', '-i', 'sysctl.proc_translated']).trim(),
  };
}

export function assertHost(platform = process.platform, arch = process.arch, machine, signals) {
  if (platform !== 'darwin') throw new Error('macOS packaging/audit requires a macOS host; no other OS artifact is produced.');
  machine ??= run('/usr/bin/uname', ['-m']).trim();
  signals ??= hostSignals();
  // The translation key may be absent on Intel, but only an explicit Intel hardware signal permits it.
  const nativeHardware = arch === 'arm64' ? signals.arm64 === '1' && signals.translated === '0' :
    arch === 'x64' && signals.arm64 === '0' && ['0', ''].includes(signals.translated);
  if (!nativeHardware || machine !== (arch === 'arm64' ? 'arm64' : 'x86_64')) {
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

export function sourceRevision(root = repository, command = run) {
  const head = command('git', ['rev-parse', 'HEAD'], { cwd: root }).trim();
  const dirty = command('git', ['status', '--porcelain'], { cwd: root }).trim();
  if (!/^[a-f0-9]{40}$/.test(head) || dirty || command('git', ['rev-parse', 'HEAD'], { cwd: root }).trim() !== head) {
    throw new Error('Package a stable clean committed source checkout; artifacts must identify their exact source SHA.');
  }
  return head;
}

export function assertSourceRevision(head, root = repository, command = run) {
  if (sourceRevision(root, command) !== head) throw new Error('Source HEAD changed during packaging; no successful build evidence is emitted.');
}

const fixedSourcePaths = [
  'package.json', 'pnpm-lock.yaml', 'tsconfig.base.json',
  'apps/desktop/package.json', 'apps/desktop/electron.vite.config.ts',
  'apps/desktop/tsconfig.json', 'apps/desktop/tsconfig.node.json', 'apps/desktop/tsconfig.web.json', 'apps/desktop/tsconfig.storybook.json',
  'packages/core/package.json', 'packages/core/tsconfig.json',
  'scripts/macos-package.mjs', 'scripts/macos-package-worker.mjs', 'scripts/macos-builder.config.mjs', 'scripts/macos-audit.mjs',
];

export function isSourceInput(path) {
  return fixedSourcePaths.includes(path) ||
    (/^(apps\/desktop\/src|packages\/core\/src)\/[A-Za-z0-9_./-]+\.(ts|tsx|css|html)$/.test(path) &&
      !path.includes('.test.') && !path.split('/').some((part) => ['..', '.', '__tests__', 'fixtures'].includes(part)));
}

export function assertSourceSnapshot(source, snapshot) {
  if (!/^[a-f0-9]{40}$/.test(snapshot.head) || !snapshot.files || Object.keys(snapshot.files).length > 1000 ||
      !fixedSourcePaths.every((path) => Object.hasOwn(snapshot.files, path))) throw new Error('Incomplete committed source snapshot.');
  for (const [path, hash] of Object.entries(snapshot.files)) {
    if (!isSourceInput(path) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid committed source input.');
    const file = join(source, path);
    assertInside(source, file);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 32 * 1024 ** 2 || sha256(file) !== hash) {
      throw new Error('Committed source snapshot changed during packaging.');
    }
  }
}

export function createSourceSnapshot(head, work, root = repository, command = run) {
  assertSourceRevision(head, root, command);
  const tree = command('git', ['ls-tree', '-r', '-z', head, '--', ...fixedSourcePaths, 'apps/desktop/src', 'packages/core/src'], { cwd: root });
  const paths = tree.split('\0').filter(Boolean).flatMap((entry) => {
    const match = /^([0-9]{6}) blob [a-f0-9]{40}\t(.+)$/.exec(entry);
    if (!match || !isSourceInput(match[2])) return [];
    if (!['100644', '100755'].includes(match[1])) throw new Error('Committed source inputs must be regular files.');
    return [match[2]];
  });
  if (!fixedSourcePaths.every((path) => paths.includes(path)) || paths.length > 1000) throw new Error('Required committed build inputs are missing.');
  const source = join(work, 'source');
  const archive = join(work, 'source.tar');
  mkdirSync(source);
  command('git', ['archive', '--format=tar', `--output=${archive}`, head, '--', ...paths], { cwd: root });
  command('/usr/bin/tar', ['-xf', archive, '-C', source]);
  const snapshot = { head, files: Object.fromEntries(paths.map((path) => [path, sha256(join(source, path))])) };
  assertSourceSnapshot(source, snapshot);
  for (const path of paths) chmodSync(join(source, path), 0o444);
  symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
  symlinkSync(join(root, 'apps/desktop/node_modules'), join(source, 'apps/desktop/node_modules'), 'dir');
  assertSourceRevision(head, root, command);
  writeFileSync(join(work, 'source-manifest.json'), `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' });
  return { source, snapshot };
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
  for (const tool of tools) if (!statSync(tool).isFile()) throw new Error(`Required macOS tool is missing: ${tool}`);
  const head = sourceRevision();
  const metadata = packageMetadata(JSON.parse(run('git', ['show', `${head}:apps/desktop/package.json`], { cwd: repository })));
  mkdirSync(outputRoot, { recursive: true });
  assertInside(repository, outputRoot);
  const output = mkdtempSync(join(outputRoot, `${metadata.version}-${arch}-${head.slice(0, 12)}-`));
  const work = join(output, 'work');
  const stage = join(work, 'app');
  for (const dir of [stage, join(stage, 'resources'), join(work, 'home'), join(work, 'tmp')]) mkdirSync(dir, { recursive: true });
  const { source, snapshot } = createSourceSnapshot(head, work);
  writeFileSync(join(stage, 'package.json'), `${JSON.stringify(metadata, null, 2)}\n`, { flag: 'wx' });
  const desktopRequire = createRequire(join(repository, 'apps/desktop/package.json'));
  for (const name of ['react', 'react-dom']) {
    copyFileSync(join(dirname(desktopRequire.resolve(`${name}/package.json`)), 'LICENSE'), join(stage, 'resources', `LICENSE.${name}.txt`));
  }
  const env = packagingEnvironment(work);
  assertSourceRevision(head);
  // This is the only packager/build process. It receives no inherited credentials or config paths.
  run(process.execPath, [join(source, 'scripts/macos-package-worker.mjs'), output, repository], { cwd: stage, env, stdio: 'inherit' });
  assertSourceRevision(head);
  assertSourceSnapshot(source, snapshot);
  const compiled = buildInventory(stage);
  const paths = JSON.parse(readFileSync(join(work, 'artifacts.json'), 'utf8'));
  assertArtifacts(paths, output, metadata.version, arch);
  const manifest = { format: 'temivo-macos-package', version: 1, head, arch, appVersion: metadata.version, versions, compiled, metadata, source: snapshot };
  writeFileSync(join(output, 'build-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' });
  const { auditMacos } = await import(pathToFileURL(join(source, 'scripts/macos-audit.mjs')).href);
  const report = await auditMacos(output, repository);
  assertSourceRevision(head);
  assertSourceSnapshot(source, snapshot);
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
