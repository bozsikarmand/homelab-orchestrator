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
      // Ratchet baseline (measured 2026-09-13: stmts 54.4 / branch 48.0 /
      // funcs 44.2 / lines 56.5). Raise gradually — never lower.
      thresholds: {
        statements: 54,
        branches: 47,
        functions: 44,
        lines: 56,
      },
    },
  },
});
