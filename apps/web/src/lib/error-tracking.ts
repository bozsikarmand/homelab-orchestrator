import * as Sentry from '@sentry/react';

/**
 * Browser-side error tracking. Fully optional: without VITE_SENTRY_DSN the
 * module is a no-op and nothing else in the app changes.
 */
export function initErrorTracking(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: import.meta.env.MODE,
    tracesSampleRate: import.meta.env.PROD ? 0.1 : 1.0,
  });
}

export function captureException(err: unknown, context?: Record<string, unknown>): void {
  if (!import.meta.env.VITE_SENTRY_DSN) return;
  if (context) Sentry.setContext('app', context);
  Sentry.captureException(err);
}
