import { Command } from 'commander';
import { prisma } from '../lib/prisma.js';
import { jobQueue } from '../lib/queue.js';

export const serviceCommand = new Command('service')
  .description('Manage orchestrator services');

serviceCommand
  .command('list')
  .description('List services')
  .option('-l, --limit <n>', 'Number of services to show', '50')
  .action(async (options) => {
    const services = await prisma.service.findMany({
      take: parseInt(options.limit, 10),
      orderBy: { createdAt: 'desc' },
      include: { server: { select: { name: true } } },
    });

    if (services.length === 0) {
      console.log('No services found.');
      return;
    }

    console.table(
      services.map((s) => ({
        id: s.id.slice(0, 8),
        name: s.name,
        catalog: s.catalogSlug,
        status: s.status,
        ip: s.ipAddress || '-',
        server: s.server?.name || '-',
        createdAt: s.createdAt.toISOString(),
      })),
    );
  });

serviceCommand
  .command('deploy <id>')
  .description('Trigger a deploy job for a service')
  .action(async (id: string) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    const bullJob = await jobQueue.add('deploy-service', {
      jobId: `cli-deploy-${Date.now()}`,
      serviceId: service.id,
      orgId: service.orgId,
    });

    console.log(`Deploy job queued: ${bullJob.id}`);
    console.log(`Service: ${service.name} (${service.id})`);
    process.exit(0);
  });

serviceCommand
  .command('destroy <id>')
  .description('Trigger a destroy job for a service')
  .action(async (id: string) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    const bullJob = await jobQueue.add('destroy-service', {
      jobId: `cli-destroy-${Date.now()}`,
      serviceId: service.id,
      orgId: service.orgId,
    });

    console.log(`Destroy job queued: ${bullJob.id}`);
    console.log(`Service: ${service.name} (${service.id})`);
    process.exit(0);
  });

serviceCommand
  .command('restart <id>')
  .description('Trigger a restart job for a service')
  .action(async (id: string) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    const bullJob = await jobQueue.add('restart-service', {
      jobId: `cli-restart-${Date.now()}`,
      serviceId: service.id,
      orgId: service.orgId,
    });

    console.log(`Restart job queued: ${bullJob.id}`);
    console.log(`Service: ${service.name} (${service.id})`);
    process.exit(0);
  });
