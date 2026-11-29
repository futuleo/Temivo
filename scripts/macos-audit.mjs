import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { appId, productName } from './macos-builder.config.mjs';
import { assertArtifacts, assertHost, assertInside, assertSourceSnapshot, buildInventory, compiledPath, packageMetadata, repository, run, sha256 } from './macos-package.mjs';

const forbidden = /(^|\/)(?:\.env(?:[./]|$)|node_modules|src|stories|tests?|coverage|node-drafts|ai-settings|provider-config|electron-builder|builder-effective|embedded\.provisionprofile)(?:[./-]|$)|\.(?:map|sqlite(?:-shm|-wal)?|db|pem|key|p12|pfx|mobileprovision|ts|tsx)$/i;
const bundleRoots = /^(?:Contents|Contents\/(?:Info\.plist|PkgInfo|MacOS|MacOS\/Temivo|Frameworks(?:\/.*)?|Resources(?:\/.*)?))$/;
const resourcePaths = /^(?:Contents\/Resources|Contents\/Resources\/(?:app\.asar|electron\.icns|LICENSE\.electron\.txt|LICENSES\.chromium\.html|LICENSE\.react\.txt|LICENSE\.react-dom\.txt|[a-zA-Z0-9_@-]+\.lproj(?:\/locale\.pak)?))$/;
const digest = (data) => createHash('sha256').update(data).digest('hex');

export function assertArchivePaths(paths, root = `${productName}.app`) {
  if (paths.length === 0 || paths.length > 10_000 || new Set(paths).size !== paths.length) throw new Error('Invalid archive entry count or duplicate paths.');
  for (const entry of paths) {
    const path = entry.replace(/\/$/, '');
    if (path !== root && !path.startsWith(`${root}/`)) throw new Error('Archive has unexpected top-level content.');
    if (path.split('/').some((part) => !part || part === '.' || part === '..') ||
        path.includes('\\') || [...path].some((char) => char.charCodeAt(0) < 32) || forbidden.test(path)) {
      throw new Error('Archive contains an unsafe or forbidden path.');
    }
  }
}

export function zipEntries(data, validate = assertArchivePaths) {
  if (data.length < 22 || data.length > 2 * 1024 ** 3) throw new Error('ZIP audit size bounds exceeded.');
  let end = data.length - 22;
  const limit = Math.max(0, data.length - 65557);
  while (end >= limit && data.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < limit || end + 22 + data.readUInt16LE(end + 20) !== data.length ||
      data.readUInt16LE(end + 4) !== 0 || data.readUInt16LE(end + 6) !== 0 ||
      data.readUInt16LE(end + 8) !== data.readUInt16LE(end + 10)) throw new Error('Unsupported or malformed ZIP directory.');
  const count = data.readUInt16LE(end + 10);
  const size = data.readUInt32LE(end + 12);
  let cursor = data.readUInt32LE(end + 16);
  if (count === 0 || count > 10_000 || size > 16 * 1024 ** 2 || cursor + size !== end) throw new Error('ZIP directory bounds exceeded.');
  const entries = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || data.readUInt32LE(cursor) !== 0x02014b50) throw new Error('Malformed ZIP entry.');
    const flags = data.readUInt16LE(cursor + 8);
    const method = data.readUInt16LE(cursor + 10);
    const nameSize = data.readUInt16LE(cursor + 28);
    const entrySize = 46 + nameSize + data.readUInt16LE(cursor + 30) + data.readUInt16LE(cursor + 32);
    const local = data.readUInt32LE(cursor + 42);
    const compressed = data.readUInt32LE(cursor + 20);
    const bytes = data.readUInt32LE(cursor + 24);
    const mode = data.readUInt32LE(cursor + 38) >>> 16;
    if ((flags & 1) || ![0, 8].includes(method) || data.readUInt16LE(cursor + 34) !== 0 ||
        cursor + entrySize > end || local + 30 > cursor || data.readUInt32LE(local) !== 0x04034b50 ||
        data.readUInt16LE(local + 6) !== flags || data.readUInt16LE(local + 8) !== method ||
        bytes > 512 * 1024 ** 2) throw new Error('Unsupported ZIP entry or compression.');
    const name = data.subarray(cursor + 46, cursor + 46 + nameSize).toString('utf8');
    const localNameSize = data.readUInt16LE(local + 26);
    if (data.subarray(local + 30, local + 30 + localNameSize).toString('utf8') !== name ||
        local + 30 + localNameSize + data.readUInt16LE(local + 28) + compressed > cursor) throw new Error('ZIP local/central entry mismatch.');
    total += bytes;
    if (total > 2 * 1024 ** 3) throw new Error('ZIP expands beyond audit size bounds.');
    entries.push({ name, bytes, type: mode & 0xf000, mode: mode & 0o7777 });
    cursor += entrySize;
  }
  if (cursor !== end) throw new Error('Unexpected ZIP directory data.');
  validate(entries.map((entry) => entry.name));
  return entries;
}

export function auditElectronReference(output, manifest, inventory, command = run) {
  const cache = join(output, 'work/home/Library/Caches/electron');
  const name = `electron-v${manifest.versions.electron}-darwin-${manifest.arch}.zip`;
  const candidates = readdirSync(cache).filter((directory) => /^[a-f0-9]{64}$/.test(directory))
    .map((directory) => join(cache, directory, name)).filter((path) => {
      try { return lstatSync(path).isFile(); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    });
  if (candidates.length !== 1) throw new Error('Expected one public Electron reference ZIP in the generated download cache.');
  const archive = candidates[0];
  assertInside(cache, archive);
  const entries = zipEntries(readFileSync(archive), (paths) => {
    const appPaths = paths.filter((path) => path.startsWith('Electron.app/'));
    assertArchivePaths(appPaths, 'Electron.app');
    if (paths.some((path) => !path.startsWith('Electron.app/') && !['LICENSE', 'LICENSES.chromium.html', 'version'].includes(path))) {
      throw new Error('Unexpected public Electron archive content.');
    }
  });
  const allowed = new Set(entries.map((entry) => entry.name.replace(/\/$/, '')));
  const sourcePath = (path) => `Electron.app/${path.replaceAll('Temivo Helper', 'Electron Helper').replace('Contents/MacOS/Temivo', 'Contents/MacOS/Electron')}`;
  for (const path of Object.keys(inventory).filter((path) => path.startsWith('Contents/Frameworks'))) {
    if (!allowed.has(sourcePath(path))) throw new Error('Native framework contains a file absent from the public Electron distribution.');
  }
  const checks = [
    ['Contents/MacOS/Temivo', 'Electron.app/Contents/MacOS/Electron'],
    ['Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework', 'Electron.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'],
    ['Contents/Resources/LICENSE.electron.txt', 'LICENSE'],
    ['Contents/Resources/LICENSES.chromium.html', 'LICENSES.chromium.html'],
  ];
  for (const [path, entry] of checks) {
    if (!allowed.has(entry) || digest(command('/usr/bin/unzip', ['-p', archive, entry], { encoding: null, maxBuffer: 512 * 1024 ** 2 })) !== inventory[path]?.sha256) {
      throw new Error('Electron executable, framework or supplied license differs from the public distribution.');
    }
  }
  return { sha256: sha256(archive), bytes: lstatSync(archive).size, preserved: checks.map(([path]) => path) };
}

export function auditZipBeforeExtraction(path, inventory, command = run) {
  const entries = zipEntries(readFileSync(path));
  const root = `${productName}.app`;
  const observed = new Set();
  for (const entry of entries) {
    const name = entry.name.replace(/\/$/, '');
    if (name === root) {
      if (entry.type !== 0x4000) throw new Error('ZIP app root must be a directory.');
      continue;
    }
    const rel = name.slice(root.length + 1);
    const expected = inventory[rel];
    if (!expected) throw new Error('ZIP has content absent from the audited bundle.');
    observed.add(rel);
    if (expected.link) {
      if (entry.type !== 0xa000 || entry.bytes > 1024 ||
          command('/usr/bin/unzip', ['-p', path, entry.name]) !== expected.link) throw new Error('Unsafe or altered ZIP symlink.');
    } else if (expected.directory) {
      if (entry.type !== 0x4000 || entry.mode !== expected.mode) throw new Error('ZIP directory type or permission mismatch.');
    } else if (entry.type !== 0x8000 || entry.bytes !== expected.bytes || entry.mode !== expected.mode) {
      throw new Error('ZIP file type, size or executable permission mismatch.');
    }
  }
  if (!Object.keys(inventory).filter((path) => !inventory[path].directory).every((path) => observed.has(path))) {
    throw new Error('ZIP omits audited bundle files.');
  }
  return entries.length;
}

export function assertBundlePath(path) {
  if (!bundleRoots.test(path) || forbidden.test(path) ||
      (path.startsWith('Contents/Resources') && !resourcePaths.test(path))) {
    throw new Error('Bundle contains a non-whitelisted resource or source/configuration file.');
  }
}

export function bundleInventory(app) {
  const inventory = {};
  let bytes = 0;
  function visit(directory, prefix = '') {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      assertBundlePath(rel);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        assertInside(app, path);
        inventory[rel] = { link: readlinkSync(path) };
      } else if (stat.isDirectory()) {
        inventory[rel] = { directory: true, mode: stat.mode & 0o7777 };
        visit(path, rel);
      } else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > 2 * 1024 ** 3 || stat.size > 512 * 1024 ** 2) throw new Error('Bundle exceeds audit size bounds.');
        inventory[rel] = { bytes: stat.size, mode: stat.mode & 0o7777, sha256: sha256(path) };
      } else throw new Error('Special file in app bundle.');
      if (Object.keys(inventory).length > 10_000) throw new Error('Bundle exceeds audit entry bounds.');
    }
  }
  visit(app);
  return inventory;
}

export function validateManifest(manifest) {
  if (manifest.format !== 'temivo-macos-package' || manifest.version !== 1 || !/^[a-f0-9]{40}$/.test(manifest.head) ||
      !['arm64', 'x64'].includes(manifest.arch) || !/^\d+\.\d+\.\d+$/.test(manifest.appVersion)) {
    throw new Error('Invalid build provenance manifest.');
  }
  assert.deepEqual(packageMetadata(manifest.metadata), manifest.metadata);
  if (manifest.metadata.version !== manifest.appVersion || !manifest.compiled || typeof manifest.compiled !== 'object') {
    throw new Error('Invalid build metadata.');
  }
  for (const [path, hash] of Object.entries(manifest.compiled)) {
    if (!compiledPath.test(path) || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid compiled-file manifest.');
  }
  if (manifest.source && manifest.source.head !== manifest.head) throw new Error('Committed source snapshot HEAD differs from build provenance.');
}

export function auditAsar(path, manifest, api) {
  validateManifest(manifest);
  const paths = api.listPackage(path);
  if (paths.length > 1000 || new Set(paths).size !== paths.length) throw new Error('ASAR audit entry bounds exceeded.');
  const expected = { 'package.json': null, ...manifest.compiled };
  const actual = {};
  const directories = new Set(Object.keys(expected).flatMap((file) => {
    const parts = file.split('/');
    return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
  }));
  for (const entry of paths) {
    if (!/^\/[A-Za-z0-9_./-]+$/.test(entry) || entry.split('/').slice(1).some((part) => !part || part === '.' || part === '..')) {
      throw new Error('Unsafe ASAR entry.');
    }
    const file = entry.slice(1);
    const stat = api.statFile(path, file, false);
    if (stat.link || stat.unpacked) throw new Error('Linked/unpacked ASAR files are forbidden.');
    if (stat.files) {
      if (!directories.has(file)) throw new Error('Unexpected ASAR directory.');
    } else {
      if (!Object.hasOwn(expected, file) || !Number.isSafeInteger(stat.size) || stat.size <= 0 || stat.size > 32 * 1024 ** 2) {
        throw new Error('Non-whitelisted ASAR file.');
      }
      const data = api.extractFile(path, file);
      if (file === 'package.json') assert.deepEqual(JSON.parse(data.toString('utf8')), manifest.metadata);
      else if (digest(data) !== expected[file]) throw new Error('ASAR does not match the fresh compiled output.');
      actual[file] = digest(data);
    }
  }
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), 'Incomplete ASAR application.');
  return { files: Object.keys(actual).length, sha256: sha256(path), entries: actual };
}

export function auditBundle(app, manifest, asar, command = run) {
  const inventory = bundleInventory(app);
  const executable = join(app, 'Contents/MacOS/Temivo');
  const framework = join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework');
  const modes = [executable, framework].map((path) => inventory[relative(app, path)]?.mode);
  if (modes.some((mode) => !Number.isInteger(mode) || (mode & 0o100) === 0) || !inventory['Contents/Resources/LICENSE.electron.txt']?.bytes ||
      !inventory['Contents/Resources/LICENSES.chromium.html']?.bytes || !inventory['Contents/Resources/LICENSE.react.txt']?.bytes ||
      !inventory['Contents/Resources/LICENSE.react-dom.txt']?.bytes) throw new Error('Missing executable or supplied third-party licenses.');
  if (Object.keys(inventory).some((path) => path.startsWith('Contents/_CodeSignature') || path.includes('app.asar.unpacked'))) {
    throw new Error('Unexpected outer signing or unpacked application resources.');
  }
  const plist = JSON.parse(command('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')]));
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: appId, CFBundleName: productName, CFBundleExecutable: productName,
    CFBundleShortVersionString: manifest.appVersion, CFBundleVersion: manifest.appVersion,
  })) {
    if (plist[key] !== value) throw new Error(`Unexpected bundle identity: ${key}.`);
  }
  const expected = manifest.arch === 'x64' ? 'x86_64' : 'arm64';
  const binaries = [executable, framework];
  const architectures = binaries.map((path) => command('/usr/bin/lipo', ['-archs', path]).trim());
  if (architectures.some((arch) => arch !== expected)) throw new Error('Native executable/framework architecture mismatch.');
  const descriptions = binaries.map((path) => command('/usr/bin/file', ['-b', path]).trim());
  if (descriptions.some((description) => !description.startsWith('Mach-O '))) throw new Error('Expected native Mach-O executable/framework.');
  const application = auditAsar(join(app, 'Contents/Resources/app.asar'), manifest, asar);
  return {
    inventory,
    summary: { entries: Object.keys(inventory).length, sha256: digest(JSON.stringify(inventory)), architectures, modes, descriptions, minimumSystemVersion: plist.LSMinimumSystemVersion, application },
  };
}

export async function auditMacos(directory, root = repository) {
  const arch = assertHost();
  const output = resolve(directory);
  const outputRoot = join(root, 'apps/desktop/dist/macos');
  assertInside(outputRoot, output);
  if (output === outputRoot || lstatSync(output).isSymbolicLink()) throw new Error('Audit requires one generated packaging run.');
  const manifest = JSON.parse(readFileSync(join(output, 'build-manifest.json'), 'utf8'));
  validateManifest(manifest);
  if (manifest.source) assertSourceSnapshot(join(output, 'work/source'), manifest.source);
  if (manifest.arch !== arch) throw new Error('Audit host architecture differs from the artifact.');
  assert.deepEqual(buildInventory(join(output, 'work/app')), manifest.compiled);
  const paths = ['dmg', 'zip'].map((ext) => join(output, `Temivo-${manifest.appVersion}-${arch}-unsigned.${ext}`));
  assertArtifacts(paths, output, manifest.appVersion, arch);
  const appDirectory = arch === 'arm64' ? 'mac-arm64' : 'mac';
  const allowedOutputs = new Set(['work', 'build-manifest.json', 'audit.json', 'builder-debug.yml', appDirectory, ...paths.map((path) => basename(path))]);
  if (readdirSync(output).some((path) => !allowedOutputs.has(path))) throw new Error('Unexpected packaging output, updater metadata or signing configuration.');
  const app = join(output, appDirectory, `${productName}.app`);
  assertInside(output, app);
  const asar = await import('@electron/asar');
  const { inventory, summary } = auditBundle(app, manifest, asar);
  const electronReference = auditElectronReference(output, manifest, inventory);
  const scratch = mkdtempSync(join(output, 'work/audit-'));
  const zipDirectory = join(scratch, 'zip');
  const mountpoint = join(scratch, 'dmg');
  mkdirSync(zipDirectory);
  mkdirSync(mountpoint);
  let mounted = false;
  try {
    auditZipBeforeExtraction(paths[1], inventory);
    run('/usr/bin/unzip', ['-tq', paths[1]]);
    run('/usr/bin/ditto', ['-x', '-k', paths[1], zipDirectory]);
    assert.deepEqual(bundleInventory(join(zipDirectory, `${productName}.app`)), inventory, 'ZIP changes app contents or executable permissions.');
    run('/usr/bin/hdiutil', ['verify', paths[0]]);
    run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mountpoint, paths[0]]);
    mounted = true;
    const roots = readdirSync(mountpoint).sort();
    if (!roots.includes(`${productName}.app`) || !roots.includes('Applications') ||
        roots.some((path) => ![`${productName}.app`, 'Applications', '.DS_Store', '.VolumeIcon.icns', '.fseventsd'].includes(path))) {
      throw new Error('Unexpected DMG root content.');
    }
    if (!lstatSync(join(mountpoint, 'Applications')).isSymbolicLink() || readlinkSync(join(mountpoint, 'Applications')) !== '/Applications') {
      throw new Error('DMG must have the explicit drag-install Applications link.');
    }
    assert.deepEqual(bundleInventory(join(mountpoint, `${productName}.app`)), inventory, 'DMG changes app contents or executable permissions.');
  } finally {
    if (mounted) run('/usr/bin/hdiutil', ['detach', mountpoint]);
    rmSync(scratch, { recursive: true, force: true });
  }
  return {
    head: manifest.head, version: manifest.appVersion, arch, unsigned: true, launched: false,
    versions: manifest.versions, electronReference, bundle: summary,
    artifacts: paths.map((path) => ({ path: relative(root, path), bytes: lstatSync(path).size, sha256: sha256(path) })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Usage: pnpm package:macos:audit <generated-run-directory>');
  const output = resolve(process.argv[2]);
  if (basename(output).startsWith('.')) throw new Error('Expected a generated packaging run.');
  console.log(JSON.stringify(await auditMacos(output), null, 2));
}
