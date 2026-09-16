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
      // Ratchet baseline (measured 2026-09-13: stmts 44.9 / branch 39.9 /
      // funcs 33.5 / lines 46.7). Raise gradually — never lower.
      thresholds: {
        statements: 44,
        branches: 39,
        functions: 33,
        lines: 46,
      },
    },
  },
});
