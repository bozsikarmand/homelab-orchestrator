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
      // Ratchet baseline (measured 2026-09-13: stmts 51.5 / branch 45.7 /
      // funcs 41.4 / lines 53.5). Raise gradually — never lower.
      thresholds: {
        statements: 51,
        branches: 45,
        functions: 41,
        lines: 53,
      },
    },
  },
});
