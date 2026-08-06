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

serviceCommand
  .command('start <id>')
  .description('Trigger a start job for a service')
  .action(async (id: string) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    const bullJob = await jobQueue.add('start-service', {
      jobId: `cli-start-${Date.now()}`,
      serviceId: service.id,
      orgId: service.orgId,
    });

    console.log(`Start job queued: ${bullJob.id}`);
    console.log(`Service: ${service.name} (${service.id})`);
    process.exit(0);
  });

serviceCommand
  .command('stop <id>')
  .description('Trigger a stop job for a service')
  .action(async (id: string) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    const bullJob = await jobQueue.add('stop-service', {
      jobId: `cli-stop-${Date.now()}`,
      serviceId: service.id,
      orgId: service.orgId,
    });

    console.log(`Stop job queued: ${bullJob.id}`);
    console.log(`Service: ${service.name} (${service.id})`);
    process.exit(0);
  });

serviceCommand
  .command('status <id>')
  .description('Show detailed status for a service')
  .action(async (id: string) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
      include: { server: { select: { name: true } } },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    const latestJob = await prisma.job.findFirst({
      where: { serviceId: service.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, type: true, status: true, createdAt: true },
    });

    console.log(`ID:        ${service.id}`);
    console.log(`Name:      ${service.name}`);
    console.log(`Catalog:   ${service.catalogSlug}`);
    console.log(`Status:    ${service.status}`);
    console.log(`IP:        ${service.ipAddress || '-'}`);
    console.log(`VM ID:     ${service.vmId || '-'}`);
    console.log(`Server:    ${service.server?.name || '-'}`);
    console.log(`Created:   ${service.createdAt.toISOString()}`);
    console.log(`Updated:   ${service.updatedAt.toISOString()}`);
    if (latestJob) {
      console.log(`Last job:  ${latestJob.type} (${latestJob.status}) at ${latestJob.createdAt.toISOString()}`);
    }
    process.exit(0);
  });

function bulkActionCommand(action: 'start' | 'stop' | 'restart' | 'destroy') {
  const descriptions: Record<string, string> = {
    start: 'Start multiple services by ID (comma-separated)',
    stop: 'Stop multiple services by ID (comma-separated)',
    restart: 'Restart multiple services by ID (comma-separated)',
    destroy: 'Destroy multiple services by ID (comma-separated)',
  };
  const jobTypes: Record<string, string> = {
    start: 'start-service',
    stop: 'stop-service',
    restart: 'restart-service',
    destroy: 'destroy-service',
  };

  return serviceCommand
    .command(`${action}-bulk <ids>`)
    .description(descriptions[action])
    .action(async (ids: string) => {
      const idList = ids.split(',').map((s) => s.trim()).filter(Boolean);
      if (idList.length === 0) {
        console.error('No service IDs provided');
        process.exit(1);
      }

      const services = await prisma.service.findMany({
        where: { id: { in: idList } },
      });

      if (services.length === 0) {
        console.error('No matching services found');
        process.exit(1);
      }

      if (services.length !== idList.length) {
        const foundIds = new Set(services.map((s) => s.id));
        const missing = idList.filter((id) => !foundIds.has(id));
        console.warn(`Some IDs were not found: ${missing.join(', ')}`);
      }

      const results: { serviceId: string; jobId: string | number | undefined }[] = [];
      for (const service of services) {
        const bullJob = await jobQueue.add(jobTypes[action], {
          jobId: `cli-${action}-bulk-${Date.now()}-${service.id.slice(0, 8)}`,
          serviceId: service.id,
          orgId: service.orgId,
        });
        results.push({ serviceId: service.id, jobId: bullJob.id });
        console.log(`Queued ${action} for ${service.name} (${service.id.slice(0, 8)}): job ${bullJob.id}`);
      }

      console.log(`\nTotal queued: ${results.length}`);
      process.exit(0);
    });
}

bulkActionCommand('start');
bulkActionCommand('stop');
bulkActionCommand('restart');
bulkActionCommand('destroy');

serviceCommand
  .command('tags <id>')
  .description('Show or update tags for a service')
  .option('--set <tags>', 'Comma-separated tags to set')
  .action(async (id: string, options) => {
    const service = await prisma.service.findFirst({
      where: { id: { startsWith: id } },
      select: { id: true, name: true, tags: true },
    });

    if (!service) {
      console.error(`Service not found: ${id}`);
      process.exit(1);
    }

    if (options.set) {
      const tags = options.set.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
      await prisma.service.update({
        where: { id: service.id },
        data: { tags },
      });
      console.log(`Tags updated for ${service.name}`);
      console.log(tags.join(', ') || '(none)');
    } else {
      console.log(`Tags for ${service.name}:`);
      console.log(service.tags.length > 0 ? service.tags.join(', ') : '(none)');
    }
    process.exit(0);
  });
