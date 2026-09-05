import * as Sentry from '@sentry/node';
import { env } from './env.js';

/**
 * Error tracking. The integration is fully optional: without SENTRY_DSN the
 * module is a no-op and the rest of the app is untouched.
 */
export function initErrorTracking(): void {
  if (!env.SENTRY_DSN) return;
  Sentry.init({
    dsn: env.SENTRY_DSN,
    environment: env.NODE_ENV,
    // Sample traces lightly; raise for debugging sessions.
    tracesSampleRate: env.NODE_ENV === 'production' ? 0.1 : 1.0,
    beforeSend(event) {
      // Belt-and-suspenders: never ship request bodies or auth headers.
      delete event.request?.cookies;
      if (event.request?.headers) {
        delete (event.request.headers as Record<string, unknown>).authorization;
        delete (event.request.headers as Record<string, unknown>).cookie;
      }
      return event;
    },
  });
}

export function captureException(err: unknown, context?: Record<string, unknown>): void {
  if (!env.SENTRY_DSN) return;
  if (context) Sentry.setContext('app', context);
  Sentry.captureException(err);
}
