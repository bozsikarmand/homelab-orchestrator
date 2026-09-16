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
      // Ratchet baseline (measured 2026-09-13: stmts 61.5 / branch 55.6 /
      // funcs 49.3 / lines 64.0). Raise gradually — never lower.
      thresholds: {
        statements: 61,
        branches: 55,
        functions: 49,
        lines: 63,
      },
    },
  },
});
