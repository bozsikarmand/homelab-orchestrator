import { logger } from './/logger.js';
import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

function createRedisClient(name: string) {
  const client = new (Redis as any).default(redisUrl, {
    maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(times * 50, 2000),
  });

  client.on('error', (err: Error) => {
    logger.error(`Redis ${name} error:`, err.message);
  });

  client.on('reconnecting', () => {
    logger.warn(`Redis ${name} reconnecting...`);
  });

  client.on('connect', () => {
    logger.log(`Redis ${name} connected`);
  });

  return client;
}

export const redis = createRedisClient('default');
export const redisSubscriber = createRedisClient('subscriber');
