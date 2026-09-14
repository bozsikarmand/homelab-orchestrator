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
      // round: stmts 37.3 / branch 33.6 / funcs 33.0 / lines 38.3). Raise
      // gradually — never lower.
      thresholds: {
        statements: 36,
        branches: 32,
        functions: 32,
        lines: 37,
      },
    },
  },
});
