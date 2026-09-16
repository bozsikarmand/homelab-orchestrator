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
      // Ratchet baseline (measured 2026-09-13: stmts 50.0 / branch 44.6 /
      // funcs 40.5 / lines 52.0). Raise gradually — never lower.
      thresholds: {
        statements: 49,
        branches: 44,
        functions: 40,
        lines: 51,
      },
    },
  },
});
