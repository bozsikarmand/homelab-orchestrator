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
      // Ratchet baseline (raised 2026-09-19 after the dead-code removal +
      // auth-flow branch round — measured 70.2 / 65.5 / 56.8 / 72.0).
      // Raise gradually — never lower.
      thresholds: {
        statements: 69,
        branches: 64,
        functions: 56,
        lines: 71,
      },
    },
  },
});
