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
      // Ratchet baseline (measured 2026-09-13: stmts 53.4 / branch 47.4 /
      // funcs 43.0 / lines 55.5). Raise gradually — never lower.
      thresholds: {
        statements: 53,
        branches: 47,
        functions: 42,
        lines: 55,
      },
    },
  },
});
