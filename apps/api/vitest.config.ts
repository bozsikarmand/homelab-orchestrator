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
      // round: stmts 39.5 / branch 35.7 / funcs 35.1 / lines 40.4). Raise
      // gradually — never lower.
      thresholds: {
        statements: 39,
        branches: 35,
        functions: 34,
        lines: 40,
      },
    },
  },
});
