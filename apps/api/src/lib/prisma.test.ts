import { describe, it, expect, afterEach } from 'vitest';
import { getDatabaseUrl } from './prisma.js';

describe('getDatabaseUrl (F-P7-004)', () => {
  const originalUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalUrl;
    }
    delete process.env.DATABASE_STATEMENT_TIMEOUT_MS;
    delete process.env.DATABASE_SSL_MODE;
  });

  it('appends statement_timeout when not present', () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/db';
    const url = getDatabaseUrl();
    expect(url).toContain('statement_timeout=30000');
  });

  it('honors DATABASE_STATEMENT_TIMEOUT_MS override', () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/db';
    process.env.DATABASE_STATEMENT_TIMEOUT_MS = '60000';
    const url = getDatabaseUrl();
    expect(url).toContain('statement_timeout=60000');
  });

  it('does not override an explicit statement_timeout', () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/db?statement_timeout=10000';
    const url = getDatabaseUrl();
    expect(url).not.toContain('statement_timeout=30000');
    expect(url).toContain('statement_timeout=10000');
  });
});
