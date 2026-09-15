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
      // Ratchet baseline (measured 2026-09-13: stmts 37.2 / branch 35.1 /
      // funcs 26.8 / lines 39.0). Raise gradually — never lower.
      thresholds: {
        statements: 36,
        branches: 34,
        functions: 26,
        lines: 38,
      },
    },
  },
});
