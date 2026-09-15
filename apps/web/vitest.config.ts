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
      // Ratchet baseline (measured 2026-09-13: stmts 37.5 / branch 35.8 /
      // funcs 27.8 / lines 39.2). Raise gradually — never lower.
      thresholds: {
        statements: 37,
        branches: 35,
        functions: 27,
        lines: 39,
      },
    },
  },
});
