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
      // Ratchet baseline (raised 2026-09-19 after the ops-sections round —
      // measured 85.7 / 78.7 / 77.8 / 87.5). Raise gradually — never lower.
      thresholds: {
        statements: 83,
        branches: 77,
        functions: 76,
        lines: 86,
      },
    },
  },
});
