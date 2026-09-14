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
      // round: stmts 33.8 / branch 30.2 / funcs 29.7 / lines 34.8). Raise
      // gradually — never lower.
      thresholds: {
        statements: 32,
        branches: 28,
        functions: 29,
        lines: 33,
      },
    },
  },
});
