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
      // Ratchet baseline (raised 2026-09-17 after the auth-utils test round:
      // jwt JWKS/azp paths, cookie scoping, HIBP k-anonymity check —
      // measured 77.4 / 67.0 / 73.9 / 78.7). Thresholds keep ~0.5pp margin.
      // Raise gradually — never lower.
      thresholds: {
        statements: 77,
        branches: 66,
        functions: 73,
        lines: 78,
      },
    },
  },
});
