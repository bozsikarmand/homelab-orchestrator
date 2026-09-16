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
      // Ratchet baseline (measured 2026-09-13: stmts 52.6 / branch 46.5 /
      // funcs 42.3 / lines 54.6). Raise gradually — never lower.
      thresholds: {
        statements: 52,
        branches: 46,
        functions: 42,
        lines: 54,
      },
    },
  },
});
