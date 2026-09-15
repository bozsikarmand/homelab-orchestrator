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
      // Ratchet baseline (measured 2026-09-13: stmts 33.7 / branch 33.4 /
      // funcs 25.6 / lines 35.3). Raise gradually — never lower.
      thresholds: {
        statements: 33,
        branches: 33,
        functions: 25,
        lines: 35,
      },
    },
  },
});
