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
      // Ratchet baseline (raised 2026-09-14 after the destroy/prepare test
      // round: stmts 38.8 / branch 35.0 / funcs 34.3 / lines 39.7). Raise
      // gradually — never lower.
      thresholds: {
        statements: 38,
        branches: 34,
        functions: 34,
        lines: 39,
      },
    },
  },
});
