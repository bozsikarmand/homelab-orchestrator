import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['node_modules', 'dist', 'e2e', '**/*.e2e.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      // Ratchet baseline (raised 2026-09-19 after the deps-fix + remaining-
      // components round — measured 86.2 / 79.8 / 78.7 / 87.8).
      // Raise gradually — never lower.
      thresholds: {
        statements: 85,
        branches: 78,
        functions: 77,
        lines: 86,
      },
    },
  },
});
