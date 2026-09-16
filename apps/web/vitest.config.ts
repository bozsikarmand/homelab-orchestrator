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
      // Ratchet baseline (measured 2026-09-13: stmts 50.4 / branch 45.2 /
      // funcs 41.0 / lines 52.4). Raise gradually — never lower.
      thresholds: {
        statements: 50,
        branches: 44,
        functions: 40,
        lines: 52,
      },
    },
  },
});
