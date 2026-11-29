import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { macosBuilderConfig } from './macos-builder.config.mjs';
import { assertArtifacts, assertHost, assertInside, assertSourceRevision, assertSourceSnapshot, buildInventory, dependencyMetadata, packageMetadata, repository, run } from './macos-package.mjs';

export async function buildDistributables({ build, targets, output, stage, metadata, versions, arch, verifySource, zip = run }) {
  verifySource();
  const config = macosBuilderConfig({ stage, output, version: metadata.version, electronVersion: versions.electron });
  const paths = await build({ projectDir: stage, targets, config, publish: 'never' });
  verifySource();
  const dmg = join(output, `Temivo-${metadata.version}-${arch}-unsigned.dmg`);
  if (paths.length !== 1 || paths[0] !== dmg) throw new Error('Packager must return only the expected unsigned DMG.');
  const app = join(output, arch === 'arm64' ? 'mac-arm64' : 'mac', 'Temivo.app');
  const archive = join(output, `Temivo-${metadata.version}-${arch}-unsigned.zip`);
  // v26's mac ZIP target always emits updater blockmaps; use macOS's archive tool instead.
  zip('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', '--noextattr', '--noacl', app, archive]);
  verifySource();
  return assertArtifacts([dmg, archive], output, metadata.version, arch);
}

export async function compileDesktop(compile, stage, source, verifySource) {
  verifySource();
  const previous = process.cwd();
  try {
    // The renderer preset's relative root resolves against cwd, even with an inline root.
    process.chdir(join(source, 'apps/desktop'));
    await compile({
      root: join(source, 'apps/desktop'),
      configFile: join(source, 'apps/desktop/electron.vite.config.ts'),
      resolve: { alias: { '@temivo/core': join(source, 'packages/core/src/index.ts') } },
      build: { outDir: join(stage, 'out'), sourcemap: false, emptyOutDir: true },
    });
    verifySource();
    return buildInventory(stage);
  } finally {
    process.chdir(previous);
  }
}

export async function worker(output, liveRepository) {
  assertInside(join(liveRepository, 'apps/desktop/dist/macos'), output);
  if (repository !== join(output, 'work/source')) throw new Error('Worker must run from the committed source snapshot.');
  const snapshot = JSON.parse(readFileSync(join(output, 'work/source-manifest.json'), 'utf8'));
  const verifySource = () => {
    assertSourceRevision(snapshot.head, liveRepository);
    assertSourceSnapshot(repository, snapshot);
  };
  verifySource();
  const arch = assertHost();
  const versions = dependencyMetadata();
  const stage = join(output, 'work/app');
  const require = createRequire(join(stage, 'package.json'));
  const metadata = packageMetadata(require('./package.json'));
  const desktopRequire = createRequire(join(repository, 'apps/desktop/package.json'));
  const { build: compile } = await import(pathToFileURL(desktopRequire.resolve('electron-vite')).href);
  // Fresh output in this run's stage, never a pre-existing apps/desktop/out.
  await compileDesktop(compile, stage, repository, verifySource);
  mkdirSync(join(output, 'work/tmp'), { recursive: true });
  const { build, Platform, Arch } = await import('electron-builder');
  const targets = Platform.MAC.createTarget(['dmg'], arch === 'arm64' ? Arch.arm64 : Arch.x64);
  const paths = await buildDistributables({ build, targets, output, stage, metadata, versions, arch, verifySource });
  verifySource();
  writeFileSync(join(output, 'work/artifacts.json'), `${JSON.stringify(paths)}\n`, { flag: 'wx' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw new Error('Internal worker requires the generated output and original source checkout.');
  await worker(resolve(process.argv[2]), resolve(process.argv[3]));
}
