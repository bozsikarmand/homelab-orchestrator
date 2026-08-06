#!/usr/bin/env node
import { Command } from 'commander';
import { backupCommand } from './commands/backup.js';
import { completionCommand } from './commands/completion.js';
import { jobCommand } from './commands/job.js';
import { serviceCommand } from './commands/service.js';

const program = new Command();

program
  .name('homelab-cli')
  .description('Local ops CLI for the homelab orchestrator')
  .version('0.1.0')
  .option('-d, --database-url <url>', 'PostgreSQL connection string (defaults to DATABASE_URL env)')
  .option('-r, --redis-url <url>', 'Redis connection string (defaults to REDIS_URL env)')
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    if (opts.databaseUrl) process.env.DATABASE_URL = opts.databaseUrl;
    if (opts.redisUrl) process.env.REDIS_URL = opts.redisUrl;
  });

program.addCommand(backupCommand);
program.addCommand(jobCommand);
program.addCommand(serviceCommand);
program.addCommand(completionCommand);

program.parse();
