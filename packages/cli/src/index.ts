#!/usr/bin/env node
import { Command } from 'commander';
import { backupCommand } from './commands/backup.js';
import { completionCommand } from './commands/completion.js';
import { jobCommand } from './commands/job.js';
import { serviceCommand } from './commands/service.js';
import { configureClient } from './lib/client.js';

const program = new Command();

program
  .name('homelab-cli')
  .description('CLI for the homelab orchestrator')
  .version('0.1.0')
  .option('-u, --api-url <url>', 'Orchestrator API base URL (defaults to HOMELAB_API_URL env)')
  .option('-k, --api-key <key>', 'API key for authentication (defaults to HOMELAB_API_KEY env)')
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    const url = opts.apiUrl || process.env.HOMELAB_API_URL;
    const key = opts.apiKey || process.env.HOMELAB_API_KEY;
    if (!url || !key) {
      console.error('Error: --api-url/--api-key or HOMELAB_API_URL/HOMELAB_API_KEY are required.');
      process.exit(1);
    }
    configureClient(url, key);
  });

program.addCommand(backupCommand);
program.addCommand(jobCommand);
program.addCommand(serviceCommand);
program.addCommand(completionCommand);

program.parse();
