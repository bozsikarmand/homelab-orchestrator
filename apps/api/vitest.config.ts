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
      // round: stmts 40.2 / branch 36.6 / funcs 35.4 / lines 41.1). The next step
      // (40/36/35/41) leaves sub-0.5pp margins, so the ratchet holds this
      // round — raise when the next test batch lands. Raise gradually —
      // never lower.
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
