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
      // round: stmts 35.3 / branch 31.5 / funcs 30.8 / lines 36.3). Raise
      // gradually — never lower.
      thresholds: {
        statements: 34,
        branches: 30,
        functions: 30,
        lines: 35,
      },
    },
  },
});
