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
      // round: stmts 32.3 / branch 28.3 / funcs 29.0 / lines 33.3). Raise
      // gradually — never lower.
      thresholds: {
        statements: 31,
        branches: 27,
        functions: 28,
        lines: 32,
      },
    },
  },
});
