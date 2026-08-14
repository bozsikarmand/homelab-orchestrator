import { Command } from 'commander';
import { api } from '../lib/client.js';

export const jobCommand = new Command('job').description('Inspect orchestrator jobs');

jobCommand
  .command('list')
  .description('List recent jobs')
  .option('-l, --limit <n>', 'Number of jobs to show', '20')
  .option('-s, --status <status>', 'Filter by status')
  .action(async (options) => {
    const params = new URLSearchParams();
    params.set('limit', String(parseInt(options.limit, 10)));
    if (options.status) params.set('status', options.status);

    const data = await api.get<{
      jobs: Array<{
        id: string;
        type: string;
        status: string;
        progress: number;
        service?: { name: string; catalogSlug: string } | null;
        server?: { name: string } | null;
        createdAt: string;
        error: string | null;
      }>;
    }>(`/jobs?${params.toString()}`);

    if (data.jobs.length === 0) {
      console.log('No jobs found.');
      return;
    }

    console.table(
      data.jobs.map((j) => ({
        id: j.id.slice(0, 8),
        type: j.type,
        status: j.status,
        progress: `${j.progress}%`,
        service: j.service?.name || '-',
        server: j.server?.name || '-',
        createdAt: j.createdAt,
        error: j.error ? j.error.slice(0, 40) : '-',
      }))
    );
  });

jobCommand
  .command('logs <id>')
  .description('Show logs for a job')
  .option('-l, --limit <n>', 'Number of log lines', '50')
  .option('-f, --follow', 'Follow log output until the job finishes')
  .action(async (id: string, options) => {
    const follow = Boolean(options.follow);
    const displayLimit = parseInt(options.limit, 10);
    let printed = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const data = await api.get<{
        logs: Array<{
          createdAt: string;
          level: string;
          message: string;
        }>;
      }>(`/jobs/${id}/logs`);

      for (const log of data.logs.slice(printed)) {
        console.log(`[${log.createdAt}] ${log.level}: ${log.message}`);
        printed++;
        if (!follow && printed >= displayLimit) break;
      }

      if (!follow) break;

      const jobData = await api.get<{ job: { status: string } }>(`/jobs/${id}`);
      if (jobData.job.status !== 'RUNNING' && jobData.job.status !== 'PENDING') {
        console.log(`Job finished with status: ${jobData.job.status}`);
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  });

jobCommand
  .command('watch <id>')
  .description('Watch a job until it finishes (status + progress + logs)')
  .action(async (id: string) => {
    const jobData = await api.get<{
      job: {
        id: string;
        type: string;
        status: string;
        progress: number;
        service?: { name: string } | null;
        server?: { name: string } | null;
      };
    }>(`/jobs/${id}`);
    const job = jobData.job;

    console.log(`Watching job ${job.id.slice(0, 8)} (${job.type})`);
    if (job.service?.name) console.log(`Service: ${job.service.name}`);
    if (job.server?.name) console.log(`Server: ${job.server.name}`);

    let printed = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const currentData = await api.get<{ job: { status: string; progress: number } }>(
        `/jobs/${id}`
      );
      const current = currentData.job;
      process.stdout.write(`\rStatus: ${current.status} | Progress: ${current.progress}%`);

      const logsData = await api.get<{
        logs: Array<{ createdAt: string; level: string; message: string }>;
      }>(`/jobs/${id}/logs`);
      if (logsData.logs.length > printed) {
        process.stdout.write('\n');
        for (const log of logsData.logs.slice(printed)) {
          console.log(`[${log.createdAt}] ${log.level}: ${log.message}`);
          printed++;
        }
      }

      if (current.status !== 'RUNNING' && current.status !== 'PENDING') {
        process.stdout.write('\n');
        console.log(`Job finished: ${current.status}`);
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  });
