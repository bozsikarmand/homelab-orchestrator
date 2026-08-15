import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { logger } from './logger.js';

declare global {
  var prisma: PrismaClient | undefined;
}

const connectionLimit = parseInt(process.env.DATABASE_CONNECTION_LIMIT || '10', 10);
const poolTimeout = parseInt(process.env.DATABASE_POOL_TIMEOUT_MS || '5000', 10);

export function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  const params = new URLSearchParams();

  // Avoid overriding an explicit sslmode set by the operator.
  if (!url.includes('sslmode=')) {
    const defaultMode =
      process.env.DATABASE_SSL_MODE ||
      (process.env.NODE_ENV === 'production' ? 'require' : 'disable');
    params.set('sslmode', defaultMode);
  }

  // F-P7-004: set a per-query statement timeout to prevent runaway queries
  // from holding connections indefinitely. Operators can override via
  // DATABASE_STATEMENT_TIMEOUT_MS.
  if (!url.includes('statement_timeout=')) {
    const timeoutMs = parseInt(process.env.DATABASE_STATEMENT_TIMEOUT_MS || '30000', 10);
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      params.set('statement_timeout', String(timeoutMs));
    }
  }

  if (params.size === 0) {
    return url;
  }

  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}${params.toString()}`;
}

const adapter = new PrismaPg({
  connectionString: getDatabaseUrl(),
  max: connectionLimit,
  connectionTimeoutMillis: poolTimeout,
  idleTimeoutMillis: 30000,
});

function createPrismaClient(): PrismaClient {
  const client = new PrismaClient({
    adapter,
    log: [
      { emit: 'event', level: 'query' },
      { emit: 'stdout', level: 'warn' },
      { emit: 'stdout', level: 'error' },
    ],
  });

  const slowQueryThresholdMs = parseInt(process.env.DATABASE_SLOW_QUERY_MS || '500', 10);
  client.$on('query', (event) => {
    if (event.duration > slowQueryThresholdMs) {
      logger.warn(
        {
          query: event.query,
          durationMs: event.duration,
          params: event.params,
        },
        'Slow database query detected'
      );
    }
  });

  return client;
}

export const prisma = globalThis.prisma || createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalThis.prisma = prisma;
}
