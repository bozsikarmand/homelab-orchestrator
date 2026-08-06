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
