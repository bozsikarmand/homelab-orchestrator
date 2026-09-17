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
      // Ratchet baseline (raised 2026-09-19 after the ServiceDetail main-page
      // round — measured 75.4 / 68.6 / 66.4 / 77.2). Raise gradually —
      // never lower.
      thresholds: {
        statements: 74,
        branches: 67,
        functions: 65,
        lines: 76,
      },
    },
  },
});
