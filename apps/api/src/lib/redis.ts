import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

export const redis = new (Redis as any).default(redisUrl, {
  maxRetriesPerRequest: null,
});

export const redisSubscriber = new (Redis as any).default(redisUrl, {
  maxRetriesPerRequest: null,
});
