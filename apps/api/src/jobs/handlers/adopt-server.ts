import { serverRepository } from '../../repositories/server.js';
import { Job } from 'bullmq';
import { createProvider } from '../../providers/registry.js';
import { JobLogger } from '../log.js';

export async function handleAdoptServer(job: Job): Promise<void> {
  const { jobId, serverId } = job.data;
  const logger = new JobLogger(jobId);

  const server = await serverRepository.findUnique({
    where: { id: serverId },
    include: { provider: true },
  });

  if (!server) throw new Error('Server not found');

  await logger.info(`Adopting server: ${server.name} (${server.ipAddress})`);
  await logger.progress(10);

  await serverRepository.update({
    where: { id: serverId },
    data: { status: 'CONNECTING' },
  });

  // Test provider connection
  await logger.info(`Testing ${server.provider.type} provider connection...`);
  await logger.progress(30);

  const infra = createProvider(
    server.provider.type,
    server.provider.credentials as Record<string, unknown>
  );

  const connResult = await infra.testConnection();
  if (!connResult.success) {
    await serverRepository.update({
      where: { id: serverId },
      data: { status: 'ERROR' },
    });
    throw new Error(`Provider connection failed: ${connResult.message}`);
  }

  await logger.info(`Provider connected: ${connResult.message}`);
  await logger.progress(50);

  // Get node stats
  try {
    const nodes = await infra.listNodes();
    await logger.info(`Found ${nodes.length} node(s) in cluster`);

    const node = nodes.find((n) => n.name === server.name) ?? nodes[0];
    if (node) {
      await logger.info(`Fetching stats for node: ${node.name}`);
      const stats = await infra.getNodeStats(node.id);

      await serverRepository.update({
        where: { id: serverId },
        data: {
          cpuCores: stats.maxCpu,
          memoryMB: Math.round(stats.maxMem / 1024 / 1024),
          diskGB: Math.round(stats.maxDisk / 1024 / 1024 / 1024),
          cpuUsage: stats.cpu,
          memoryUsage: stats.maxMem > 0 ? stats.mem / stats.maxMem : 0,
          diskUsage: stats.maxDisk > 0 ? stats.disk / stats.maxDisk : 0,
          lastSyncAt: new Date(),
        },
      });
      await logger.progress(80);
    }
  } catch (err) {
    await logger.warn(
      `Could not fetch node stats: ${err instanceof Error ? err.message : 'Unknown error'}`
    );
  }

  infra.disconnect();

  await serverRepository.update({
    where: { id: serverId },
    data: { status: 'READY' },
  });

  await logger.info('Server adopted successfully');
  await logger.progress(100);
}
