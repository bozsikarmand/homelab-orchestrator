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
      // Ratchet baseline (measured 2026-09-13: stmts 42.9 / branch 38.5 /
      // funcs 30.1 / lines 44.7). Raise gradually — never lower.
      thresholds: {
        statements: 42,
        branches: 38,
        functions: 29,
        lines: 44,
      },
    },
  },
});
