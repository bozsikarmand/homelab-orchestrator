import { PrismaClient } from '../generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { logger } from './logger.js';

declare global {
  var prisma: PrismaClient | undefined;
}

const connectionLimit = parseInt(process.env.DATABASE_CONNECTION_LIMIT || '10', 10);
const poolTimeout = parseInt(process.env.DATABASE_POOL_TIMEOUT_MS || '5000', 10);

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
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
        'Slow database query detected',
      );
    }
  });

  return client;
}

export const prisma = globalThis.prisma || createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalThis.prisma = prisma;
}
