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
      // Ratchet baseline (raised 2026-09-19 after the game-panel extraction
      // round — measured 82.0 / 76.0 / 72.9 / 83.7). Raise gradually —
      // never lower.
      thresholds: {
        statements: 80,
        branches: 74,
        functions: 71,
        lines: 82,
      },
    },
  },
});
