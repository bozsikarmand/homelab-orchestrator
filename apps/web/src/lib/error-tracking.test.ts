import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Sentry from '@sentry/react';

vi.mock('@sentry/react', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  setContext: vi.fn(),
}));

describe('error-tracking', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (import.meta.env as Record<string, unknown>).VITE_SENTRY_DSN;
  });

  it('is a no-op without a DSN', async () => {
    const { initErrorTracking, captureException } = await import('./error-tracking');

    initErrorTracking();
    captureException(new Error('boom'), { page: 'dashboard' });

    expect(Sentry.init).not.toHaveBeenCalled();
    expect(Sentry.captureException).not.toHaveBeenCalled();
    expect(Sentry.setContext).not.toHaveBeenCalled();
  });

  it('initializes Sentry once a DSN is configured', async () => {
    (import.meta.env as Record<string, unknown>).VITE_SENTRY_DSN = 'https://dsn.example/1';
    const { initErrorTracking, captureException } = await import('./error-tracking');

    initErrorTracking();
    expect(Sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({ dsn: 'https://dsn.example/1' })
    );

    const err = new Error('kaboom');
    captureException(err, { action: 'deploy' });
    expect(Sentry.setContext).toHaveBeenCalledWith('app', { action: 'deploy' });
    expect(Sentry.captureException).toHaveBeenCalledWith(err);

    // context is optional
    captureException(err);
    expect(Sentry.captureException).toHaveBeenCalledTimes(2);
  });
});
