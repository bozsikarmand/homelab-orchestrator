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
      // Ratchet baseline (measured 2026-09-13: stmts 46.4 / branch 41.5 /
      // funcs 35.4 / lines 48.3). Raise gradually — never lower.
      thresholds: {
        statements: 46,
        branches: 41,
        functions: 35,
        lines: 48,
      },
    },
  },
});
