import { Command } from 'commander';
import { prisma } from '../lib/prisma.js';

export const jobCommand = new Command('job')
  .description('Inspect orchestrator jobs');

jobCommand
  .command('list')
  .description('List recent jobs')
  .option('-l, --limit <n>', 'Number of jobs to show', '20')
  .option('-s, --status <status>', 'Filter by status')
  .action(async (options) => {
    const where = options.status ? { status: options.status } : {};
    const jobs = await prisma.job.findMany({
      where,
      take: parseInt(options.limit, 10),
      orderBy: { createdAt: 'desc' },
      include: {
        service: { select: { name: true, catalogSlug: true } },
        server: { select: { name: true } },
      },
    });

    if (jobs.length === 0) {
      console.log('No jobs found.');
      return;
    }

    console.table(
      jobs.map((j) => ({
        id: j.id.slice(0, 8),
        type: j.type,
        status: j.status,
        progress: `${j.progress}%`,
        service: j.service?.name || '-',
        server: j.server?.name || '-',
        createdAt: j.createdAt.toISOString(),
        error: j.error ? j.error.slice(0, 40) : '-',
      })),
    );
  });

jobCommand
  .command('logs <id>')
  .description('Show logs for a job')
  .option('-l, --limit <n>', 'Number of log lines', '50')
  .option('-f, --follow', 'Follow log output until the job finishes')
  .action(async (id: string, options) => {
    const job = await prisma.job.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!job) {
      console.error(`Job not found: ${id}`);
      process.exit(1);
    }

    let lastSeenId: string | undefined;
    const limit = parseInt(options.limit, 10);

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const logs = await prisma.jobLog.findMany({
        where: {
          jobId: job.id,
          ...(lastSeenId ? { id: { gt: lastSeenId } } : {}),
        },
        take: 1000,
        orderBy: { createdAt: 'asc' },
      });

      for (const log of logs) {
        const ts = log.createdAt.toISOString();
        console.log(`[${ts}] ${log.level}: ${log.message}`);
        lastSeenId = log.id;
      }

      if (!options.follow) break;

      const current = await prisma.job.findUnique({
        where: { id: job.id },
        select: { status: true },
      });
      if (current?.status !== 'RUNNING') {
        console.log(`Job finished with status: ${current?.status}`);
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  });

jobCommand
  .command('watch <id>')
  .description('Watch a job until it finishes (status + progress + logs)')
  .action(async (id: string) => {
    const job = await prisma.job.findFirst({
      where: { id: { startsWith: id } },
      include: {
        service: { select: { name: true } },
        server: { select: { name: true } },
      },
    });

    if (!job) {
      console.error(`Job not found: ${id}`);
      process.exit(1);
    }

    console.log(`Watching job ${job.id.slice(0, 8)} (${job.type})`);
    if (job.service?.name) console.log(`Service: ${job.service.name}`);
    if (job.server?.name) console.log(`Server: ${job.server.name}`);

    let lastSeenId: string | undefined;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const current = await prisma.job.findUnique({
        where: { id: job.id },
      });

      if (!current) {
        console.error('Job disappeared while watching');
        process.exit(1);
      }

      process.stdout.write(`\rStatus: ${current.status} | Progress: ${current.progress}%`);

      const logs = await prisma.jobLog.findMany({
        where: {
          jobId: job.id,
          ...(lastSeenId ? { id: { gt: lastSeenId } } : {}),
        },
        take: 1000,
        orderBy: { createdAt: 'asc' },
      });

      if (logs.length > 0) {
        process.stdout.write('\n');
        for (const log of logs) {
          const ts = log.createdAt.toISOString();
          console.log(`[${ts}] ${log.level}: ${log.message}`);
          lastSeenId = log.id;
        }
      }

      if (current.status !== 'RUNNING' && current.status !== 'PENDING') {
        process.stdout.write('\n');
        console.log(`Job finished: ${current.status}`);
        if (current.error) console.error(`Error: ${current.error}`);
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  });
