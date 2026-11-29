// @ts-check

export const builderVersion = '26.18.0';
export const asarVersion = '4.3.4';
export const appId = 'io.github.futuleo.temivo';
export const productName = 'Temivo';

/**
 * v26 API, not the unreleased v27 schema or the environment-loading builder CLI.
 * All paths refer to a new, exclusively generated staging directory.
 * @param {{ stage: string, output: string, version: string, electronVersion: string }} input
 */
export function macosBuilderConfig({ stage, output, version, electronVersion }) {
  /** @satisfies {import('electron-builder').Configuration} */
  const config = {
    extends: null,
    appId,
    productName,
    buildVersion: version,
    electronVersion,
    directories: { app: stage, output, buildResources: `${stage}/resources` },
    files: ['package.json', 'out/main/index.js', 'out/preload/index.js', 'out/renderer/index.html', 'out/renderer/assets/*'],
    extraResources: [
      { from: `${stage}/resources`, to: '.', filter: ['LICENSE.react.txt', 'LICENSE.react-dom.txt'] },
    ],
    asar: { smartUnpack: false },
    asarUnpack: [],
    npmRebuild: false,
    nodeGypRebuild: false,
    buildDependenciesFromSource: false,
    forceCodeSigning: false,
    publish: null,
    generateUpdatesFilesForAllChannels: false,
    detectUpdateChannel: false,
    mac: {
      identity: null,
      sign: null,
      notarize: false,
      hardenedRuntime: false,
      gatekeeperAssess: false,
      entitlements: null,
      entitlementsInherit: null,
      provisioningProfile: null,
      category: 'public.app-category.education',
      artifactName: `Temivo-${version}-\${arch}-unsigned.\${ext}`,
    },
    dmg: {
      title: `Temivo ${version} unsigned`,
      sign: false,
      writeUpdateInfo: false,
      internetEnabled: false,
      license: null,
      background: null,
      backgroundColor: '#ffffff',
      filesystem: 'HFS+',
      format: 'UDZO',
      contents: [
        { x: 150, y: 180, type: 'file' },
        { x: 390, y: 180, type: 'link', path: '/Applications' },
      ],
    },
  };
  return config;
}
