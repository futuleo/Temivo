import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// Workspace packages ship TypeScript sources, so they must be bundled rather than externalized.
const bundledWorkspaceDeps = ['@temivo/core'];

export default defineConfig({
  main: {
    envDir: false,
    envPrefix: [],
    build: {
      externalizeDeps: { exclude: bundledWorkspaceDeps },
    },
  },
  preload: {
    envDir: false,
    envPrefix: [],
    build: {
      externalizeDeps: { exclude: bundledWorkspaceDeps },
    },
  },
  renderer: {
    envDir: false,
    envPrefix: [],
    plugins: [
      react(),
      // electron-vite 5's renderer preset replaces false envDir; restore it after the preset.
      { name: 'temivo-no-build-env', enforce: 'post', config: () => ({ envDir: false, envPrefix: [] }) },
    ],
  },
});
