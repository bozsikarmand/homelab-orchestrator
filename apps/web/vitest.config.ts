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
      // Ratchet baseline (measured 2026-09-13: stmts 27.8 / branch 30.3 /
      // funcs 19.6 / lines 29.7). Raise gradually — never lower.
      thresholds: {
        statements: 26,
        branches: 28,
        functions: 18,
        lines: 28,
      },
    },
  },
});
