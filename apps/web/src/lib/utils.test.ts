import { describe, it, expect, vi, afterEach } from 'vitest';
import { formatDistanceToNow } from './utils';

describe('formatDistanceToNow', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function dateSecondsAgo(secs: number): Date {
    return new Date(Date.now() - secs * 1000);
  }

  it('formats without a translation function', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    expect(formatDistanceToNow(dateSecondsAgo(30))).toBe('just now');
    expect(formatDistanceToNow(dateSecondsAgo(5 * 60))).toBe('5m ago');
    expect(formatDistanceToNow(dateSecondsAgo(3 * 3600))).toBe('3h ago');
    expect(formatDistanceToNow(dateSecondsAgo(2 * 86400))).toBe('2d ago');
  });

  it('uses the translation function when provided', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    const t = vi.fn((key: string, params?: { count?: number }) =>
      params?.count !== undefined ? `${key}:${params.count}` : key
    );

    expect(formatDistanceToNow(dateSecondsAgo(10), t as any)).toBe('common.timeAgo.justNow');
    expect(formatDistanceToNow(dateSecondsAgo(90), t as any)).toBe('common.timeAgo.minutesAgo:1');
    expect(formatDistanceToNow(dateSecondsAgo(7200), t as any)).toBe('common.timeAgo.hoursAgo:2');
    expect(formatDistanceToNow(dateSecondsAgo(3 * 86400), t as any)).toBe(
      'common.timeAgo.daysAgo:3'
    );
  });

  it('prefers larger units and floors partial amounts', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    // 25 hours -> 1 day (not "25h")
    expect(formatDistanceToNow(dateSecondsAgo(25 * 3600))).toBe('1d ago');
    // 61 minutes -> 1 hour
    expect(formatDistanceToNow(dateSecondsAgo(61 * 60))).toBe('1h ago');
  });
});
