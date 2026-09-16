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
      // Ratchet baseline (measured 2026-09-13: stmts 47.2 / branch 42.2 /
      // funcs 36.5 / lines 49.2). Raise gradually — never lower.
      thresholds: {
        statements: 47,
        branches: 42,
        functions: 36,
        lines: 49,
      },
    },
  },
});
