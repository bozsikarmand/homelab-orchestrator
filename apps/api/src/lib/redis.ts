import { logger } from './/logger.js';
import Redis from 'ioredis';

const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
const redisPassword = process.env.REDIS_PASSWORD || undefined;

function parseClusterNodes(): { host: string; port: number }[] | undefined {
  const raw = process.env.REDIS_CLUSTER_NODES;
  if (!raw) return undefined;
  return raw.split(',').map((entry) => {
    const [host, portStr] = entry.trim().split(':');
    return { host, port: parseInt(portStr || '6379', 10) };
  });
}

function createRedisClient(name: string) {
  const clusterNodes = parseClusterNodes();
  const options: any = {
    maxRetriesPerRequest: null,
    retryStrategy: (times: number) => Math.min(times * 50, 2000),
  };

  if (redisPassword) {
    options.password = redisPassword;
  }

  let client: any;
  if (clusterNodes && clusterNodes.length > 0) {
    client = new (Redis as any).Cluster(clusterNodes, {
      redisOptions: options,
    });
  } else {
    client = new (Redis as any).default(redisUrl, options);
  }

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
