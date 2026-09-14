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
      // Ratchet baseline (raised 2026-09-14 after the deploy-phase test round:
      // stmts 30.8 / branch 26.9 / funcs 28.3 / lines 31.7). Raise gradually —
      // never lower.
      thresholds: {
        statements: 29,
        branches: 25,
        functions: 27,
        lines: 30,
      },
    },
  },
});
