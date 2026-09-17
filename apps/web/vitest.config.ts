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
      // Ratchet baseline (raised 2026-09-19 after the ServerDetail round —
      // measured 72.9 / 67.4 / 62.0 / 74.6). Raise gradually — never lower.
      thresholds: {
        statements: 71,
        branches: 66,
        functions: 60,
        lines: 73,
      },
    },
  },
});
