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
  .action(async (id: string, options) => {
    const job = await prisma.job.findFirst({
      where: { id: { startsWith: id } },
    });

    if (!job) {
      console.error(`Job not found: ${id}`);
      process.exit(1);
    }

    const logs = await prisma.jobLog.findMany({
      where: { jobId: job.id },
      take: parseInt(options.limit, 10),
      orderBy: { createdAt: 'desc' },
    });

    if (logs.length === 0) {
      console.log('No logs for this job.');
      return;
    }

    for (const log of logs.reverse()) {
      const ts = log.createdAt.toISOString();
      console.log(`[${ts}] ${log.level}: ${log.message}`);
    }
  });
