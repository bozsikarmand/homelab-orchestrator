import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getBootstrapDbConfig,
  buildDatabaseUrl,
  buildRedisUrl,
  printShellExports,
  PLATFORM_SECRET_KEYS,
} from './secrets.js';

describe('secrets bootstrap helpers', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.POSTGRES_USER = 'orchestrator';
    process.env.POSTGRES_PASSWORD = 'p@ssw0rd!';
    process.env.POSTGRES_HOST = 'postgres';
    process.env.POSTGRES_PORT = '5432';
    process.env.POSTGRES_DB = 'homelab_orchestrator';
    process.env.DATABASE_SSL_MODE = 'require';
    process.env.REDIS_PASSWORD = 'redis!secret';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('builds DATABASE_URL from bootstrap config', () => {
    const config = getBootstrapDbConfig();
    const url = buildDatabaseUrl(config);
    expect(url).toBe(
      'postgresql://orchestrator:p%40ssw0rd!@postgres:5432/homelab_orchestrator?sslmode=require'
    );
  });

  it('preserves existing sslmode in DATABASE_URL', () => {
    const url = buildDatabaseUrl({
      user: 'orchestrator',
      password: 'pass',
      host: 'postgres',
      port: 5432,
      db: 'homelab_orchestrator',
      sslMode: 'require',
    });
    expect(url).toContain('sslmode=require');
    expect((url.match(/sslmode=/g) || []).length).toBe(1);
  });

  it('builds REDIS_URL with encoded password', () => {
    const url = buildRedisUrl('redis!secret', 'redis', 6379);
    expect(url).toBe('redis://:redis!secret@redis:6379');
  });

  it('prints shell exports for configured keys only', () => {
    process.env.JWT_SECRET = 'jwt-value';
    process.env.RESTIC_PASSWORD = "restic'value";

    let output = '';
    const originalLog = console.log;
    console.log = (msg: string) => {
      output += msg + '\n';
    };

    printShellExports(['JWT_SECRET', 'RESTIC_PASSWORD', 'AWS_ACCESS_KEY_ID']);

    console.log = originalLog;

    expect(output).toContain("export JWT_SECRET='jwt-value'");
    expect(output).toContain("export RESTIC_PASSWORD='restic'\\''value'");
    expect(output).not.toContain('AWS_ACCESS_KEY_ID');
  });

  it('registers all expected platform secret keys', () => {
    expect(PLATFORM_SECRET_KEYS).toContain('JWT_SECRET');
    expect(PLATFORM_SECRET_KEYS).toContain('POSTGRES_PASSWORD');
    expect(PLATFORM_SECRET_KEYS).toContain('REDIS_PASSWORD');
    expect(PLATFORM_SECRET_KEYS).toContain('RESTIC_PASSWORD');
    expect(PLATFORM_SECRET_KEYS).toContain('AWS_ACCESS_KEY_ID');
    expect(PLATFORM_SECRET_KEYS).toContain('AWS_SECRET_ACCESS_KEY');
    expect(PLATFORM_SECRET_KEYS).toContain('STRIPE_SECRET_KEY');
    expect(PLATFORM_SECRET_KEYS).toContain('STRIPE_WEBHOOK_SECRET');
    expect(PLATFORM_SECRET_KEYS).toContain('LICENSE_SECRET');
  });
});
