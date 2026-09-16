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
      // Ratchet baseline (measured 2026-09-13: stmts 60.7 / branch 54.7 /
      // funcs 48.3 / lines 63.2). Raise gradually — never lower.
      thresholds: {
        statements: 60,
        branches: 54,
        functions: 44,
        lines: 56,
      },
    },
  },
});
