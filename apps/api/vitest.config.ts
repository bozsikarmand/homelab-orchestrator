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
      // round: stmts 36.0 / branch 32.1 / funcs 31.2 / lines 37.0). Raise
      // gradually — never lower.
      thresholds: {
        statements: 35,
        branches: 31,
        functions: 31,
        lines: 36,
      },
    },
  },
});
