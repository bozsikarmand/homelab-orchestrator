import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { logger } from './logger.js';

declare global {
  var prisma: PrismaClient | undefined;
}

const connectionLimit = parseInt(process.env.DATABASE_CONNECTION_LIMIT || '10', 10);
const poolTimeout = parseInt(process.env.DATABASE_POOL_TIMEOUT_MS || '5000', 10);

function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL environment variable is required');
  }

  // Avoid overriding an explicit sslmode set by the operator.
  if (url.includes('sslmode=')) {
    return url;
  }

  const defaultMode =
    process.env.DATABASE_SSL_MODE || (process.env.NODE_ENV === 'production' ? 'require' : 'disable');
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}sslmode=${defaultMode}`;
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
