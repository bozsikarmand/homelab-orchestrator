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
      // Ratchet baseline (raised 2026-09-13 after Tier-1 security tests:
      // stmts 29.3 / branch 24.8 / funcs 27.4 / lines 30.1). Raise gradually —
      // never lower.
      thresholds: {
        statements: 28,
        branches: 23,
        functions: 26,
        lines: 29,
      },
    },
  },
});
