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
      // Ratchet baseline (raised 2026-09-27 — measured 86.7 / 79.8 / 78.6 / 88.3
      // after the de-vibe-coding rounds; thresholds keep ~0.5pp margin).
      // Raise gradually — never lower.
      thresholds: {
        statements: 86,
        branches: 79,
        functions: 78,
        lines: 87,
      },
    },
  },
});
