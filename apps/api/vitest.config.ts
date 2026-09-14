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
      // round: stmts 37.8 / branch 33.9 / funcs 33.5 / lines 38.7). Raise
      // gradually — never lower.
      thresholds: {
        statements: 37,
        branches: 33,
        functions: 33,
        lines: 38,
      },
    },
  },
});
