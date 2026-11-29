import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import * as asar from '@electron/asar';
import { Arch, MacPackager, Packager, Platform } from 'electron-builder';

import { appId, macosBuilderConfig } from './macos-builder.config.mjs';
import { assertArchivePaths, assertBundlePath, auditAsar, auditBundle, auditElectronReference, auditZipBeforeExtraction, bundleInventory, validateManifest, zipEntries } from './macos-audit.mjs';
import { assertArtifacts, assertHost, assertInside, buildInventory, dependencyMetadata, packageMetadata, packagingEnvironment, repository, run } from './macos-package.mjs';
import * as packaging from './macos-package.mjs';
import { buildDistributables, compileDesktop } from './macos-package-worker.mjs';

const hash = (text) => createHash('sha256').update(text).digest('hex');
const metadata = packageMetadata({ version: '0.0.0', main: './out/main/index.js' });

function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'temivo-package-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, path, content = 'fixture') {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function compiledFixture(t) {
  const root = temporary(t);
  for (const path of ['out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html', 'out/renderer/assets/index-fixture.js', 'out/renderer/assets/index-fixture.css']) write(root, path);
  write(root, 'package.json', JSON.stringify(metadata));
  const manifest = {
    format: 'temivo-macos-package', version: 1, head: 'a'.repeat(40), arch: 'arm64',
    appVersion: '0.0.0', compiled: buildInventory(root), metadata,
  };
  return { root, manifest };
}

test('accepts native arm64 and Intel, rejects other OS, unsupported arch and Rosetta', () => {
  assert.equal(assertHost('darwin', 'arm64', 'arm64', { arm64: '1', translated: '0' }), 'arm64');
  assert.equal(assertHost('darwin', 'x64', 'x86_64', { arm64: '0', translated: '0' }), 'x64');
  assert.equal(assertHost('darwin', 'x64', 'x86_64', { arm64: '0', translated: '' }), 'x64');
  for (const host of [['linux', 'x64', 'x86_64'], ['win32', 'x64', 'x86_64'], ['darwin', 'ia32', 'i386'], ['darwin', 'x64', 'arm64'], ['darwin', 'arm64', 'x86_64']]) {
    assert.throws(() => assertHost(...host, { arm64: '1', translated: '0' }), /host|architecture/);
  }
});

test('translated x64 Node is rejected even when uname also reports x86_64', () => {
  assert.throws(() => assertHost('darwin', 'x64', 'x86_64', { arm64: '1', translated: '1' }), /architecture|translated/);
  assert.throws(() => assertHost('darwin', 'x64', 'x86_64', { arm64: '1', translated: '0' }), /architecture|translated/);
  for (const signals of [{ arm64: '', translated: '0' }, { arm64: '1', translated: '' }, { arm64: '0', translated: 'unknown' }]) {
    assert.throws(() => assertHost('darwin', 'arm64', 'arm64', signals), /architecture/);
  }
  assert.throws(() => packaging.hostSignals(() => { throw new Error('Missing sysctl signal'); }), /Missing sysctl/);
});

test('compilation rejects injected live source or HEAD changes, not only different output hashes', async (t) => {
  for (const change of ['source', 'head']) {
    const { root: stage } = compiledFixture(t);
    const source = temporary(t);
    write(source, 'apps/desktop/src/main/index.ts', 'committed fixture');
    const head = 'a'.repeat(40);
    const state = { head, status: '' };
    const command = (_tool, args) => args[0] === 'rev-parse' ? state.head : state.status;
    const verify = () => packaging.assertSourceRevision(head, source, command);
    await assert.rejects(compileDesktop(async () => {
      if (change === 'head') state.head = 'b'.repeat(40);
      else {
        write(source, 'apps/desktop/src/main/index.ts', 'edited while compiling');
        state.status = ' M apps/desktop/src/main/index.ts';
      }
    }, stage, source, verify), /source|HEAD|checkout/);
  }
});

test('packaging rejects late source edits or commits during the packager and ZIP stages', async (t) => {
  for (const phase of ['packager', 'zip']) {
    for (const change of ['source', 'head']) {
      const root = temporary(t);
      const paths = ['dmg', 'zip'].map((ext) => join(root, `Temivo-0.0.0-arm64-unsigned.${ext}`));
      for (const path of paths) writeFileSync(path, Buffer.alloc(2048));
      const head = 'a'.repeat(40);
      const state = { head, status: '' };
      const source = temporary(t);
      const mutate = () => {
        if (change === 'head') state.head = 'b'.repeat(40);
        else {
          write(source, 'apps/desktop/src/main/index.ts', 'edited during packaging');
          state.status = ' M apps/desktop/src/main/index.ts';
        }
      };
      await assert.rejects(buildDistributables({
        targets: Platform.MAC.createTarget(['dmg'], Arch.arm64), output: root, stage: root,
        metadata, versions: { electron: '45.2.1' }, arch: 'arm64',
        verifySource: () => packaging.assertSourceRevision(head, source, (_tool, args) => args[0] === 'rev-parse' ? state.head : state.status),
        build: async () => { if (phase === 'packager') mutate(); return [paths[0]]; },
        zip: () => { if (phase === 'zip') mutate(); },
      }), /source|HEAD|checkout/);
    }
  }
});

test('uses a constructed credential-free environment and generated HOME/cache/tmp', () => {
  const env = packagingEnvironment('/generated/work', '/native/node/bin/node');
  assert.deepEqual(env, {
    PATH: '/native/node/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: '/generated/work/home', TMPDIR: '/generated/work/tmp/', CI: 'true', NODE_ENV: 'production',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false', ELECTRON_BUILDER_CACHE: '/generated/work/cache/builder',
    ELECTRON_CACHE: '/generated/work/cache/electron', LANG: 'en_US.UTF-8',
  });
  assert.equal(Object.keys(env).some((key) => /APPLE|TOKEN|PASSWORD|CSC_LINK|KEYCHAIN|VITE_|NODE_OPTIONS/.test(key)), false);
});

test('typed installed-v26 config has explicit signing, notarization, publish and build isolation', () => {
  const config = macosBuilderConfig({ stage: '/fixture/app', output: '/fixture/artifacts', version: '0.0.0', electronVersion: '45.2.1' });
  assert.deepEqual(config.directories, { app: '/fixture/app', output: '/fixture/artifacts', buildResources: '/fixture/app/resources' });
  assert.equal(config.extends, null);
  assert.equal(config.mac.identity, null);
  assert.equal(config.mac.sign, null);
  assert.equal(config.mac.notarize, false);
  assert.equal(config.mac.hardenedRuntime, false);
  assert.equal(config.forceCodeSigning, false);
  assert.equal(config.dmg.sign, false);
  assert.equal(config.dmg.writeUpdateInfo, false);
  assert.equal(config.publish, null);
  assert.equal(config.npmRebuild, false);
  assert.deepEqual(config.asar, { smartUnpack: false });
  assert.deepEqual(config.asarUnpack, []);
  assert.deepEqual(config.files, ['package.json', 'out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html', 'out/renderer/assets/*']);
  assert.equal(config.dmg.contents[1].path, '/Applications');
  for (const key of ['afterSign', 'beforeBuild', 'afterPack', 'electronDist', 'extraFiles']) assert.equal(Object.hasOwn(config, key), false);
});

test('installed schema validates the typed API config in an isolated minimal project', async (t) => {
  const root = temporary(t);
  write(root, 'package.json', JSON.stringify(metadata));
  mkdirSync(join(root, 'resources'));
  const config = macosBuilderConfig({ stage: root, output: join(root, 'artifacts'), version: '0.0.0', electronVersion: '45.2.1' });
  const packager = new Packager({ projectDir: root, config, publish: 'never', targets: Platform.MAC.createTarget(['dmg', 'zip'], Arch.arm64) });
  await packager.validateConfig();
  assert.equal(packager.config.mac.identity, null);
  assert.equal(packager.config.extends, null);
});

test('installed signing method returns before any certificate/Keychain discovery for null identity', async () => {
  let disabled = false;
  const config = { identity: null };
  const fake = {
    platformSpecificBuildOptions: config,
    helper: { handleNullIdentity: () => { disabled = true; return false; } },
    get codeSigningInfo() { throw new Error('Forbidden certificate/Keychain access'); },
  };
  const signed = await MacPackager.prototype.sign.call(fake, '/fixture/Temivo.app', config, Arch.arm64);
  assert.equal(signed, false);
  assert.equal(disabled, true);
});

test('minimal packaged metadata cannot inherit scripts, config, dependencies or private values', () => {
  assert.deepEqual(packageMetadata({
    version: '0.0.0', main: './out/main/index.js', scripts: { postinstall: 'fixture' },
    dependencies: { '@temivo/core': 'workspace:*' }, build: { sign: 'fixture' }, fixturePrivate: 'synthetic',
  }), metadata);
  for (const value of ['next', '../0.0.0', '1.0.0-dev', null]) assert.throws(() => packageMetadata({ version: value, main: './out/main/index.js' }));
  assert.throws(() => packageMetadata({ version: '0.0.0', main: './src/main.ts' }));
});

test('installed dependencies match pinned API/ASAR and Electron 45; missing dependencies fail explicitly', (t) => {
  const versions = dependencyMetadata();
  assert.equal(versions.builder, '26.18.0');
  assert.equal(versions.asar, '4.3.4');
  assert.match(versions.electron, /^45\./);
  assert.throws(() => dependencyMetadata(temporary(t)), /Cannot find module/);
});

test('missing tools and failed commands do not become successful skips', () => {
  assert.throws(() => run('/fixture/missing-tool', []), /Required command failed/);
  assert.throws(() => run(process.execPath, ['-e', 'process.exit(7)']), /exit 7/);
  assert.equal(run(process.execPath, ['-e', 'process.stdout.write("fixture")']), 'fixture');
});

test('missing/incomplete build is rejected before packaging stale outputs', (t) => {
  assert.throws(() => buildInventory(temporary(t)));
  const { root } = compiledFixture(t);
  rmSync(join(root, 'out/preload/index.js'));
  assert.throws(() => buildInventory(root), /Complete compiled/);
});

test('compiled paths are an allowlist, not a blacklist of known secret filenames', (t) => {
  const { root } = compiledFixture(t);
  for (const path of ['out/main/not-approved.js', 'out/renderer/assets/unexpected.json', 'out/renderer/assets/source.js.map', 'out/renderer/stories/fixture.js', 'out/renderer/assets/.env']) {
    write(root, path);
    assert.throws(() => buildInventory(root), /whitelist/);
    rmSync(join(root, path));
  }
});

test('build inputs reject symlinks, empty files, source maps and unbundled runtime dependencies', (t) => {
  const { root } = compiledFixture(t);
  const path = 'out/main/index.js';
  for (const text of ['', '//# sourceMappingURL=fixture', 'require("@temivo/core")', 'import React from "react";', 'require("react-dom")']) {
    write(root, path, text);
    assert.throws(() => buildInventory(root), /input|dependency|source map/);
  }
  rmSync(join(root, path));
  symlinkSync(join(root, 'package.json'), join(root, path));
  assert.throws(() => buildInventory(root), /Symlinks/);
});

test('generated-path confinement rejects external files and symlink escapes', (t) => {
  const root = temporary(t);
  const outside = temporary(t);
  write(outside, 'fixture');
  symlinkSync(join(outside, 'fixture'), join(root, 'link'));
  assert.throws(() => assertInside(root, join(root, 'link')), /escapes/);
  assert.throws(() => assertInside(root, outside), /escapes/);
  assert.doesNotThrow(() => assertInside(root, root));
});

test('packager output requires both exact-named nonempty files and no unexpected artifacts', (t) => {
  const root = temporary(t);
  const paths = ['dmg', 'zip'].map((ext) => join(root, `Temivo-0.0.0-arm64-unsigned.${ext}`));
  for (const path of paths) writeFileSync(path, Buffer.alloc(2048));
  assert.deepEqual(assertArtifacts(paths, root, '0.0.0', 'arm64'), paths);
  assert.throws(() => assertArtifacts(paths.slice(0, 1), root, '0.0.0', 'arm64'), /exactly/);
  assert.throws(() => assertArtifacts([...paths, join(root, 'release.yml')], root, '0.0.0', 'arm64'), /exactly/);
  assert.throws(() => assertArtifacts(paths, root, '0.0.0', 'x64'), /exactly/);
  writeFileSync(paths[0], '');
  assert.throws(() => assertArtifacts(paths, root, '0.0.0', 'arm64'), /invalid/);
});

test('mock packager gets only the explicit API options and failure propagates', async (t) => {
  const { root } = compiledFixture(t);
  const paths = ['dmg', 'zip'].map((ext) => join(root, `Temivo-0.0.0-arm64-unsigned.${ext}`));
  for (const path of paths) writeFileSync(path, Buffer.alloc(2048));
  const targets = Platform.MAC.createTarget(['dmg'], Arch.arm64);
  const input = { targets, output: root, stage: root, metadata, versions: { electron: '45.2.1' }, arch: 'arm64', verifySource: () => {}, zip: (tool, args) => {
    assert.equal(tool, '/usr/bin/ditto');
    assert.deepEqual(args, ['-c', '-k', '--keepParent', '--norsrc', '--noextattr', '--noacl', join(root, 'mac-arm64/Temivo.app'), paths[1]]);
  } };
  let calls = 0;
  const result = await buildDistributables({ ...input, build: async (options) => {
    calls++;
    assert.equal(options.publish, 'never');
    assert.equal(options.projectDir, root);
    assert.equal(options.targets, targets);
    assert.equal(options.config.mac.identity, null);
    assert.equal(options.config.dmg.sign, false);
    return [paths[0]];
  } });
  assert.deepEqual(result, paths);
  assert.equal(calls, 1);
  await assert.rejects(buildDistributables({ ...input, build: async () => { throw new Error('Injected packager failure'); } }), /Injected packager failure/);
  await assert.rejects(buildDistributables({ ...input, build: async () => [] }), /only/);
  await assert.rejects(buildDistributables({ ...input, build: async () => paths }), /only/);
  await assert.rejects(buildDistributables({ ...input, build: async () => [paths[0]], zip: () => { throw new Error('Injected ZIP failure'); } }), /Injected ZIP failure/);
});

test('archive path audit rejects traversal, duplicates, foreign roots and forbidden data', () => {
  assert.doesNotThrow(() => assertArchivePaths(['Temivo.app/', 'Temivo.app/Contents/Info.plist']));
  for (const path of ['../Temivo.app/Contents/Info.plist', '/Temivo.app', 'Temivo.app/../outside', 'Temivo.app/Contents/.env', 'Temivo.app/Contents/node-drafts.sqlite', 'Temivo.app/Contents/source.ts', 'Temivo.app/Contents\\outside', 'Other.app/Contents/Info.plist']) {
    assert.throws(() => assertArchivePaths([path]));
  }
  assert.throws(() => assertArchivePaths(['Temivo.app/', 'Temivo.app/']));
});

test('native bundle resource audit permits supplied licenses but no arbitrary resources', () => {
  for (const path of ['Contents/MacOS/Temivo', 'Contents/Resources/app.asar', 'Contents/Resources/LICENSE.electron.txt', 'Contents/Resources/en.lproj/locale.pak', 'Contents/Resources/es_419.lproj']) assert.doesNotThrow(() => assertBundlePath(path));
  for (const path of ['Contents/Resources/private.json', 'Contents/Resources/app.asar.unpacked', 'Contents/Resources/default_app.asar', 'Contents/Resources/ai-settings.json', 'Contents/Frameworks/private.pem', 'Contents/Resources/fixture.map', 'Contents/_CodeSignature/CodeResources', 'Other/Contents/Info.plist']) assert.throws(() => assertBundlePath(path));
});

test('ASAR positive audit matches exact fresh contents and minimal metadata', async (t) => {
  const { root, manifest } = compiledFixture(t);
  const archive = join(temporary(t), 'app.asar');
  await asar.createPackage(root, archive);
  const result = auditAsar(archive, manifest, asar);
  assert.equal(result.files, Object.keys(manifest.compiled).length + 1);
  assert.equal(result.entries['out/main/index.js'], hash('fixture'));
});

test('ASAR negative injected fixtures reject arbitrary data and altered compiled bytes', async (t) => {
  for (const file of ['.env', 'provider-config.json', 'out/main/index.js.map', 'node_modules/fixture/index.js', 'stories/fixture.js', 'temivo.sqlite']) {
    const { root, manifest } = compiledFixture(t);
    write(root, file);
    const archive = join(temporary(t), 'app.asar');
    await asar.createPackage(root, archive);
    assert.throws(() => auditAsar(archive, manifest, asar));
  }
  const { root, manifest } = compiledFixture(t);
  write(root, 'out/main/index.js', 'changed fixture');
  const archive = join(temporary(t), 'app.asar');
  await asar.createPackage(root, archive);
  assert.throws(() => auditAsar(archive, manifest, asar), /fresh compiled/);
});

test('ASAR metadata must not contain dynamic signing or arbitrary package fields', async (t) => {
  const { root, manifest } = compiledFixture(t);
  write(root, 'package.json', JSON.stringify({ ...metadata, build: { identity: 'synthetic fixture' } }));
  const archive = join(temporary(t), 'app.asar');
  await asar.createPackage(root, archive);
  assert.throws(() => auditAsar(archive, manifest, asar));
});

test('ASAR linked, unpacked and malformed entries fail before extraction', (t) => {
  const { manifest } = compiledFixture(t);
  for (const stat of [{ link: 'fixture' }, { unpacked: true }, { size: 0 }, { size: Number.MAX_SAFE_INTEGER }, { files: {} }]) {
    assert.throws(() => auditAsar('/fixture/app.asar', manifest, {
      listPackage: () => ['/package.json'], statFile: () => stat,
      extractFile: () => { throw new Error('Extraction should not occur'); },
    }));
  }
  for (const entry of ['/../package.json', '/out//main/index.js', 'package.json', '/package.json\0']) {
    assert.throws(() => auditAsar('/fixture/app.asar', manifest, { listPackage: () => [entry] }), /Unsafe/);
  }
});

test('manifest cannot insert arbitrary paths, versions or untrusted metadata', (t) => {
  const { manifest } = compiledFixture(t);
  assert.doesNotThrow(() => validateManifest(manifest));
  for (const change of [{ head: 'invalid' }, { arch: 'universal' }, { appVersion: '../1' }, { version: 2 }, { compiled: { '../private': 'a'.repeat(64) } }, { metadata: { ...metadata, scripts: {} } }]) {
    assert.throws(() => validateManifest({ ...manifest, ...change }));
  }
});

test('bundle audit checks identity, permissions and architecture without invoking the app', async (t) => {
  const { root, manifest } = compiledFixture(t);
  const app = join(temporary(t), 'Temivo.app');
  write(app, 'Contents/MacOS/Temivo');
  chmodSync(join(app, 'Contents/MacOS/Temivo'), 0o755);
  write(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework');
  chmodSync(join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'), 0o755);
  for (const license of ['LICENSE.electron.txt', 'LICENSES.chromium.html', 'LICENSE.react.txt', 'LICENSE.react-dom.txt']) write(app, `Contents/Resources/${license}`);
  write(app, 'Contents/Info.plist');
  await asar.createPackage(root, join(app, 'Contents/Resources/app.asar'));
  const commands = [];
  const plist = { CFBundleIdentifier: appId, CFBundleName: 'Temivo', CFBundleExecutable: 'Temivo', CFBundleShortVersionString: '0.0.0', CFBundleVersion: '0.0.0' };
  const command = (tool, args) => {
    commands.push([tool, args]);
    return tool.endsWith('plutil') ? JSON.stringify(plist) : tool.endsWith('file') ? 'Mach-O 64-bit arm64 fixture' : 'arm64';
  };
  const result = auditBundle(app, manifest, asar, command);
  assert.equal(result.summary.application.files, 6);
  assert.equal(commands.every(([tool]) => ['/usr/bin/plutil', '/usr/bin/lipo', '/usr/bin/file'].includes(tool)), true);
  assert.throws(() => auditBundle(app, manifest, asar, () => JSON.stringify({ ...plist, CFBundleIdentifier: 'wrong' })), /identity/);
  assert.throws(() => auditBundle(app, manifest, asar, (tool) => tool.endsWith('plutil') ? JSON.stringify(plist) : 'x86_64'), /architecture/);
  chmodSync(join(app, 'Contents/MacOS/Temivo'), 0o655);
  assert.throws(() => auditBundle(app, manifest, asar, command), /executable/);
  chmodSync(join(app, 'Contents/MacOS/Temivo'), 0o755);
  chmodSync(join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'), 0o655);
  assert.throws(() => auditBundle(app, manifest, asar, command), /executable/);
  chmodSync(join(app, 'Contents/MacOS/Temivo'), 0o644);
  assert.throws(() => auditBundle(app, manifest, asar, command), /executable/);
});

test('filesystem and ZIP inventories reject 0755 to 0655 instead of collapsing executable bits', (t) => {
  const app = temporary(t);
  const path = join(app, 'Contents/MacOS/Temivo');
  write(app, 'Contents/MacOS/Temivo');
  chmodSync(path, 0o755);
  const expected = bundleInventory(app);
  chmodSync(path, 0o655);
  assert.notDeepEqual(bundleInventory(app), expected);
  const archive = join(temporary(t), 'fixture.zip');
  writeFileSync(archive, zipFixture([{ name: 'Temivo.app/Contents/MacOS/Temivo', content: 'fixture', mode: 0o100655 }]));
  assert.throws(() => auditZipBeforeExtraction(archive, expected), /permission/);
});

test('bundle inventory rejects external symlinks and reflects executable permission changes', (t) => {
  const app = temporary(t);
  write(app, 'Contents/MacOS/Temivo');
  const before = bundleInventory(app);
  chmodSync(join(app, 'Contents/MacOS/Temivo'), 0o755);
  assert.notDeepEqual(bundleInventory(app), before);
  symlinkSync('/usr/bin/true', join(app, 'Contents/Resources'));
  assert.throws(() => bundleInventory(app), /escapes/);
  assert.equal(lstatSync(join(app, 'Contents/Resources')).isSymbolicLink(), true);
});

test('installed electron-vite/Vite resolves all production targets without .env loading or exposed variables', async () => {
  const require = createRequire(join(repository, 'apps/desktop/package.json'));
  const electronVite = await import(pathToFileURL(require.resolve('electron-vite')).href);
  const vite = await import(pathToFileURL(require.resolve('vite')).href);
  const previous = process.cwd();
  try {
    process.chdir(join(repository, 'apps/desktop'));
    const config = await electronVite.resolveConfig({
      root: join(repository, 'apps/desktop'),
      configFile: join(repository, 'apps/desktop/electron.vite.config.ts'),
    }, 'build', 'production');
    for (const target of ['main', 'preload', 'renderer']) {
      const resolved = await vite.resolveConfig(config.config[target], 'build', 'production');
      assert.equal(resolved.envDir, false);
      assert.deepEqual(resolved.envPrefix, []);
      if (target === 'renderer') assert.equal(resolved.root, join(repository, 'apps/desktop/src/renderer'));
    }
  } finally {
    process.chdir(previous);
  }
});

test('real production compilation uses renderer cwd and a new stage, never stale desktop out', async (t) => {
  const stage = temporary(t);
  const require = createRequire(join(repository, 'apps/desktop/package.json'));
  const { build } = await import(pathToFileURL(require.resolve('electron-vite')).href);
  const previous = process.cwd();
  const inventory = await compileDesktop(build, stage, repository, () => {});
  assert.equal(process.cwd(), previous);
  assert.equal(Object.keys(inventory).length, 5);
  assert.ok(inventory['out/main/index.js']);
  assert.ok(inventory['out/preload/index.js']);
  assert.ok(inventory['out/renderer/index.html']);
  const missing = temporary(t);
  await assert.rejects(compileDesktop(async () => {}, missing, repository, () => {}));
  assert.equal(process.cwd(), previous);
  await assert.rejects(compileDesktop(async () => { throw new Error('Injected build failure'); }, missing, repository, () => {}), /Injected build failure/);
  assert.equal(process.cwd(), previous);
});

function zipFixture(entries) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const { name, content = '', mode = 0o100644 } of entries) {
    const encoded = Buffer.from(name);
    const data = Buffer.from(content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(encoded.length, 26);
    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50);
    directory.writeUInt16LE(0x0314, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(encoded.length, 28);
    directory.writeUInt32LE((mode << 16) >>> 0, 38);
    directory.writeUInt32LE(offset, 42);
    local.push(header, encoded, data);
    central.push(directory, encoded);
    offset += header.length + encoded.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(central).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

test('ZIP parser bounds central/local entries and rejects traversal, encryption and malformed offsets', () => {
  const data = zipFixture([{ name: 'Temivo.app/Contents/MacOS/Temivo', content: 'fixture', mode: 0o100755 }]);
  assert.deepEqual(zipEntries(data), [{ name: 'Temivo.app/Contents/MacOS/Temivo', bytes: 7, type: 0x8000, mode: 0o755 }]);
  for (const name of ['Temivo.app/../../outside', 'Temivo.app/Contents/.env', '/Temivo.app/Contents/Info.plist']) assert.throws(() => zipEntries(zipFixture([{ name }])));
  assert.throws(() => zipEntries(Buffer.from('fixture')));
  const malformed = Buffer.from(data);
  malformed.writeUInt32LE(0xffffffff, malformed.length - 6);
  assert.throws(() => zipEntries(malformed));
  const encrypted = Buffer.from(data);
  encrypted.writeUInt16LE(1, 6);
  assert.throws(() => zipEntries(encrypted));
  const duplicate = zipFixture([{ name: 'Temivo.app/fixture' }, { name: 'Temivo.app/fixture' }]);
  assert.throws(() => zipEntries(duplicate));
});

test('ZIP symlinks and file types are verified against the audited app before any extraction', (t) => {
  const root = temporary(t);
  const path = join(root, 'fixture.zip');
  const entry = { name: 'Temivo.app/Contents/Frameworks/Link', content: 'Versions/Current', mode: 0o120777 };
  const inventory = { 'Contents/Frameworks/Link': { link: 'Versions/Current' } };
  writeFileSync(path, zipFixture([entry]));
  assert.equal(auditZipBeforeExtraction(path, inventory, () => 'Versions/Current'), 1);
  assert.throws(() => auditZipBeforeExtraction(path, inventory, () => '/outside'), /symlink/);
  writeFileSync(path, zipFixture([{ ...entry, mode: 0o100644 }]));
  assert.throws(() => auditZipBeforeExtraction(path, inventory, () => 'Versions/Current'), /symlink/);
  assert.throws(() => auditZipBeforeExtraction(path, {}), /absent/);
  writeFileSync(path, zipFixture([{ name: 'Temivo.app/Contents/MacOS/Temivo', content: 'fixture', mode: 0o120777 }]));
  assert.throws(() => auditZipBeforeExtraction(path, { 'Contents/MacOS/Temivo': { bytes: 7, mode: 0o755 } }), /type/);
});

test('source revision guards reject edits, commits and races while reading the starting revision', () => {
  const head = 'a'.repeat(40);
  assert.throws(() => packaging.assertSourceRevision(head, '/fixture', (_tool, args) => args[0] === 'status' ? ' M source.ts' : head), /source checkout/);
  assert.throws(() => packaging.assertSourceRevision(head, '/fixture', (_tool, args) => args[0] === 'status' ? '' : 'b'.repeat(40)), /HEAD changed/);
  let reads = 0;
  assert.throws(() => packaging.sourceRevision('/fixture', (_tool, args) => args[0] === 'status' ? '' : (++reads === 1 ? head : 'b'.repeat(40))), /stable clean/);
});

test('committed source snapshots exclude local files/tests and remain independent of live edits', async (t) => {
  const work = temporary(t);
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: repository }).trim();
  // The real Git objects are used; only checkout state is injected for this isolated tooling test.
  const command = (tool, args, options) => tool === 'git' && args[0] === 'status' ? '' : run(tool, args, options);
  const { source, snapshot } = packaging.createSourceSnapshot(head, work, repository, command);
  assert.equal(snapshot.head, head);
  assert.equal(Object.keys(snapshot.files).every(packaging.isSourceInput), true);
  for (const path of ['.env', 'apps/desktop/src/main/index.test.ts', 'scripts/macos-package.test.mjs', 'node_modules/react/index.js']) {
    assert.equal(Object.hasOwn(snapshot.files, path), false);
  }
  const core = join(source, 'packages/core/src/index.ts');
  const committed = run('git', ['show', `${head}:packages/core/src/index.ts`], { cwd: repository });
  assert.equal(readFileSync(core, 'utf8'), committed);
  assert.equal(lstatSync(core).mode & 0o777, 0o444);
  const liveFixture = temporary(t);
  write(liveFixture, 'packages/core/src/index.ts', 'edited after capture');
  assert.equal(readFileSync(core, 'utf8'), committed);
  const require = createRequire(join(repository, 'apps/desktop/package.json'));
  const { build } = await import(pathToFileURL(require.resolve('electron-vite')).href);
  const stage = temporary(t);
  await compileDesktop(async (options) => {
    assert.equal(options.resolve.alias['@temivo/core'], join(source, 'packages/core/src/index.ts'));
    assert.equal(options.configFile, join(source, 'apps/desktop/electron.vite.config.ts'));
    await build(options);
  }, stage, source, () => packaging.assertSourceSnapshot(source, snapshot));
  assert.equal(Object.keys(buildInventory(stage)).length, 5);
  chmodSync(core, 0o644);
  writeFileSync(core, 'tampered frozen fixture');
  assert.throws(() => packaging.assertSourceSnapshot(source, snapshot), /snapshot changed/);
});

test('source or HEAD changes while capturing the committed snapshot prevent successful handoff', (t) => {
  const head = run('git', ['rev-parse', 'HEAD'], { cwd: repository }).trim();
  for (const changed of ['source', 'head']) {
    let captured = false;
    const command = (tool, args, options) => {
      if (tool === 'git' && args[0] === 'rev-parse') return captured && changed === 'head' ? 'b'.repeat(40) : head;
      if (tool === 'git' && args[0] === 'status') return captured && changed === 'source' ? ' M fixture.ts' : '';
      const result = run(tool, args, options);
      if (tool === 'git' && args[0] === 'archive') captured = true;
      return result;
    };
    assert.throws(() => packaging.createSourceSnapshot(head, temporary(t), repository, command), /source|HEAD|checkout/);
  }
});

test('public Electron reference audit rejects foreign native files, changed binaries/licenses and missing cache', (t) => {
  const root = temporary(t);
  const paths = [
    ['Contents/MacOS/Temivo', 'Electron.app/Contents/MacOS/Electron'],
    ['Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'],
    ['Contents/Resources/LICENSE.electron.txt', 'LICENSE'],
    ['Contents/Resources/LICENSES.chromium.html', 'LICENSES.chromium.html'],
  ];
  const inventory = Object.fromEntries(paths.map(([path]) => [path, { sha256: hash('fixture') }]));
  const manifest = { versions: { electron: '45.2.1' }, arch: 'arm64' };
  const cache = join(root, 'work/home/Library/Caches/electron', 'a'.repeat(64));
  mkdirSync(cache, { recursive: true });
  const archive = join(cache, 'electron-v45.2.1-darwin-arm64.zip');
  writeFileSync(archive, zipFixture(paths.map(([, name]) => ({ name, content: 'fixture' }))));
  const commands = [];
  const command = (tool, args, options) => {
    commands.push([tool, args, options]);
    return Buffer.from('fixture');
  };
  assert.equal(auditElectronReference(root, manifest, inventory, command).preserved.length, 4);
  assert.equal(commands.every(([tool, args, options]) => tool === '/usr/bin/unzip' && args[0] === '-p' && options.encoding === null), true);
  assert.throws(() => auditElectronReference(root, manifest, inventory, () => Buffer.from('changed')), /differs/);
  assert.throws(() => auditElectronReference(root, manifest, { ...inventory, 'Contents/Frameworks/private.json': {} }, command), /absent/);
  rmSync(archive);
  assert.throws(() => auditElectronReference(root, manifest, inventory, command), /Expected one/);
});
