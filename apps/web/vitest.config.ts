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
      // Ratchet baseline (measured 2026-09-13: stmts 47.6 / branch 42.6 /
      // funcs 37.0 / lines 49.6). Raise gradually — never lower.
      thresholds: {
        statements: 47,
        branches: 42,
        functions: 37,
        lines: 49,
      },
    },
  },
});
