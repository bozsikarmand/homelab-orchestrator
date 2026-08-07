import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';

function createRedisClient(name: string) {
  const client = new (Redis as any).default(redisUrl, {
    maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(times * 50, 2000),
  });

  client.on('error', (err: Error) => {
    console.error(`Redis ${name} error:`, err.message);
  });

  client.on('reconnecting', () => {
    console.warn(`Redis ${name} reconnecting...`);
  });

  client.on('connect', () => {
    console.log(`Redis ${name} connected`);
  });

  return client;
}

export const redis = createRedisClient('default');
export const redisSubscriber = createRedisClient('subscriber');
