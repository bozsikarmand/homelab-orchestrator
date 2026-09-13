import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/__tests__/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      // Ratchet baseline (measured 2026-09-13: stmts 26.3 / branch 21.4 /
      // funcs 25.0 / lines 27.1). Raise these gradually — never lower.
      thresholds: {
        statements: 24,
        branches: 20,
        functions: 23,
        lines: 25,
      },
    },
  },
});
