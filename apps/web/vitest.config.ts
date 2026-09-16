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
      // Ratchet baseline (measured 2026-09-13: stmts 45.3 / branch 40.4 /
      // funcs 33.9 / lines 47.1). Raise gradually — never lower.
      thresholds: {
        statements: 45,
        branches: 40,
        functions: 33,
        lines: 47,
      },
    },
  },
});
