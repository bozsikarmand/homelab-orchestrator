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
      // Ratchet baseline (measured 2026-09-13: stmts 48.7 / branch 43.6 /
      // funcs 38.9 / lines 50.7). Raise gradually — never lower.
      thresholds: {
        statements: 48,
        branches: 43,
        functions: 38,
        lines: 50,
      },
    },
  },
});
