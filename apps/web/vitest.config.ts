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
      // Ratchet baseline (measured 2026-09-13: stmts 31.2 / branch 32.7 /
      // funcs 22.0 / lines 33.0). Raise gradually — never lower.
      thresholds: {
        statements: 30,
        branches: 31,
        functions: 21,
        lines: 32,
      },
    },
  },
});
