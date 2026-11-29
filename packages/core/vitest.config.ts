import { defineConfig } from 'vitest/config';

export default defineConfig({
  envDir: false,
  envPrefix: [],
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text', 'json', 'json-summary', 'html'],
      thresholds: {
        statements: 95, branches: 92, functions: 99, lines: 99,
        'src/map-history.ts': { statements: 100, branches: 97, functions: 100, lines: 100 },
      },
    },
  },
});
