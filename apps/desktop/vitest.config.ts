import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { browserCommands } from './.storybook/browser-commands';

process.env['STORYBOOK_DISABLE_TELEMETRY'] = '1';

const browser = () => ({
  enabled: true as const,
  headless: true,
  provider: playwright({ persistentContext: false }),
  instances: [{ browser: 'chromium' as const }],
  viewport: { width: 1280, height: 900 },
  commands: browserCommands,
});

export default defineConfig({
  envDir: false,
  envPrefix: [],
  test: {
    projects: [
      {
        envDir: false,
        envPrefix: [],
        esbuild: { jsx: 'automatic' },
        test: { name: 'unit', include: ['src/**/*.test.ts'] },
      },
      {
        envDir: false,
        envPrefix: [],
        esbuild: { jsx: 'automatic' },
        optimizeDeps: { include: ['react/jsx-dev-runtime'] },
        plugins: [storybookTest({ configDir: './.storybook' })],
        test: {
          name: 'storybook',
          browser: browser(),
          setupFiles: ['./.storybook/browser.setup.ts'],
          fileParallelism: false,
        },
      },
      {
        envDir: false,
        envPrefix: [],
        plugins: [react()],
        test: {
          name: 'browser-input',
          include: ['stories/**/*.browser.test.tsx'],
          browser: browser(),
          setupFiles: ['./.storybook/browser.setup.ts'],
          fileParallelism: false,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.ts', 'src/**/*.d.ts'],
      reporter: ['text', 'json', 'json-summary', 'html'],
      thresholds: {
        statements: 95, branches: 90, functions: 96, lines: 97,
        'src/renderer/src/app/draft-recovery.ts': { statements: 98, branches: 93, functions: 100, lines: 100 },
        'src/renderer/src/app/history-shortcuts.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/app/settings.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/app/workspace.ts': { statements: 92, branches: 86, functions: 99, lines: 95 },
        'src/renderer/src/app/WorkspaceView.tsx': { statements: 92, branches: 86, functions: 92, lines: 96 },
        'src/renderer/src/app/workspace-close.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/entities/map/canvas-interaction.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/entities/map/canvas-node-drag.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/entities/map/canvas-presentation.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/entities/map/canvas-viewport.ts': { statements: 100, branches: 99, functions: 100, lines: 100 },
        'src/renderer/src/entities/map/NodeCanvas.tsx': { statements: 95, branches: 85, functions: 95, lines: 96 },
        'src/renderer/src/features/node-editor/index.tsx': { statements: 100, branches: 94, functions: 100, lines: 100 },
        'src/renderer/src/features/node-editor/NodeInlineEditor.tsx': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/renderer/src/features/generation-review/index.tsx': { statements: 100, branches: 85, functions: 100, lines: 100 },
        'src/main/draft-recovery-store.ts': { statements: 94, branches: 91, functions: 100, lines: 95 },
        'src/main/draft-recovery-ipc.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
        'src/main/library-files-ipc.ts': { statements: 98, branches: 98, functions: 100, lines: 100 },
        'src/main/library-file-io.ts': { statements: 97, branches: 95, functions: 100, lines: 100 },
        'src/main/export-png.ts': { statements: 95, branches: 95, functions: 100, lines: 100 },
        'src/renderer/src/app/export-png.ts': { statements: 100, branches: 100, functions: 100, lines: 100 },
      },
    },
  },
});
