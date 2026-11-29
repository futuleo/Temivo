import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.tsx'],
  framework: '@storybook/react-vite',
  addons: ['@storybook/addon-vitest'],
  core: { disableTelemetry: true },
  viteFinal: (config) => ({ ...config, envDir: false, envPrefix: [], esbuild: { ...config.esbuild, jsx: 'automatic' } }),
};

export default config;
