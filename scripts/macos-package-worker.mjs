import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { macosBuilderConfig } from './macos-builder.config.mjs';
import { assertArtifacts, assertHost, assertInside, buildInventory, dependencyMetadata, outputRoot, packageMetadata, repository } from './macos-package.mjs';

export async function buildDistributables({ build, targets, output, stage, metadata, versions, arch }) {
  const config = macosBuilderConfig({ stage, output, version: metadata.version, electronVersion: versions.electron });
  const paths = await build({ projectDir: stage, targets, config, publish: 'never' });
  return assertArtifacts(paths, output, metadata.version, arch);
}

export async function compileDesktop(compile, stage) {
  const previous = process.cwd();
  try {
    // The renderer preset's relative root resolves against cwd, even with an inline root.
    process.chdir(join(repository, 'apps/desktop'));
    await compile({
      root: join(repository, 'apps/desktop'),
      configFile: join(repository, 'apps/desktop/electron.vite.config.ts'),
      build: { outDir: join(stage, 'out'), sourcemap: false, emptyOutDir: true },
    });
    return buildInventory(stage);
  } finally {
    process.chdir(previous);
  }
}

export async function worker(output) {
  assertInside(outputRoot, output);
  const arch = assertHost();
  const versions = dependencyMetadata();
  const stage = join(output, 'work/app');
  const require = createRequire(join(stage, 'package.json'));
  const metadata = packageMetadata(require('./package.json'));
  const desktopRequire = createRequire(join(repository, 'apps/desktop/package.json'));
  const { build: compile } = await import(pathToFileURL(desktopRequire.resolve('electron-vite')).href);
  // Fresh output in this run's stage, never a pre-existing apps/desktop/out.
  await compileDesktop(compile, stage);
  mkdirSync(join(output, 'work/tmp'), { recursive: true });
  const { build, Platform, Arch } = await import('electron-builder');
  const targets = Platform.MAC.createTarget(['dmg', 'zip'], arch === 'arm64' ? Arch.arm64 : Arch.x64);
  const paths = await buildDistributables({ build, targets, output, stage, metadata, versions, arch });
  writeFileSync(join(output, 'work/artifacts.json'), `${JSON.stringify(paths)}\n`, { flag: 'wx' });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Internal worker requires one generated output directory.');
  await worker(resolve(process.argv[2]));
}
