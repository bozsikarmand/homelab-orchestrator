import { Command } from 'commander';
import { api, getCurrentOrgId } from '../lib/client.js';

export const serviceCommand = new Command('service').description('Manage orchestrator services');

serviceCommand
  .command('list')
  .description('List services')
  .option('-l, --limit <n>', 'Number of services to show', '50')
  .action(async (options) => {
    const orgId = await getCurrentOrgId();
    const limit = parseInt(options.limit, 10);
    const data = await api.get<{
      services: Array<{
        id: string;
        name: string;
        catalogSlug: string;
        status: string;
        ipAddress: string | null;
        server?: { name: string } | null;
        createdAt: string;
      }>;
    }>(`/services/org/${orgId}?limit=${limit}`);

    if (data.services.length === 0) {
      console.log('No services found.');
      return;
    }

    console.table(
      data.services.map((s) => ({
        id: s.id.slice(0, 8),
        name: s.name,
        catalog: s.catalogSlug,
        status: s.status,
        ip: s.ipAddress || '-',
        server: s.server?.name || '-',
        createdAt: s.createdAt,
      }))
    );
  });

serviceCommand
  .command('deploy <id>')
  .description('Trigger a deploy job for a service')
  .action(async (id: string) => {
    const data = await api.post<{ job: { id: string } }>(`/services/${id}/deploy`);
    console.log(`Deploy job queued: ${data.job.id}`);
    console.log(`Service: ${id}`);
  });

serviceCommand
  .command('destroy <id>')
  .description('Trigger a destroy job for a service')
  .action(async (id: string) => {
    const data = await api.post<{
      results?: Array<{ id: string; success: boolean; error?: string }>;
    }>('/services/bulk-action', {
      orgId: await getCurrentOrgId(),
      ids: [id],
      action: 'destroy',
    });
    const result = data.results?.[0];
    if (!result?.success) {
      console.error(`Destroy failed: ${result?.error || 'unknown error'}`);
      process.exit(1);
    }
    console.log(`Destroy job queued for service: ${id}`);
  });

serviceCommand
  .command('restart <id>')
  .description('Trigger a restart job for a service')
  .action(async (id: string) => {
    const data = await api.post<{ job: { id: string } }>(`/services/${id}/restart`);
    console.log(`Restart job queued: ${data.job.id}`);
    console.log(`Service: ${id}`);
  });

serviceCommand
  .command('start <id>')
  .description('Trigger a start job for a service')
  .action(async (id: string) => {
    const data = await api.post<{ job: { id: string } }>(`/services/${id}/start`);
    console.log(`Start job queued: ${data.job.id}`);
    console.log(`Service: ${id}`);
  });

serviceCommand
  .command('stop <id>')
  .description('Trigger a stop job for a service')
  .action(async (id: string) => {
    const data = await api.post<{ job: { id: string } }>(`/services/${id}/stop`);
    console.log(`Stop job queued: ${data.job.id}`);
    console.log(`Service: ${id}`);
  });

serviceCommand
  .command('status <id>')
  .description('Show detailed status for a service')
  .action(async (id: string) => {
    const data = await api.get<{
      service: {
        id: string;
        name: string;
        catalogSlug: string;
        status: string;
        ipAddress: string | null;
        vmId: string | null;
        server?: { name: string } | null;
        createdAt: string;
        updatedAt: string;
        jobs?: Array<{ id: string; type: string; status: string; createdAt: string }>;
      };
    }>(`/services/${id}`);
    const service = data.service;

    console.log(`ID:        ${service.id}`);
    console.log(`Name:      ${service.name}`);
    console.log(`Catalog:   ${service.catalogSlug}`);
    console.log(`Status:    ${service.status}`);
    console.log(`IP:        ${service.ipAddress || '-'}`);
    console.log(`VM ID:     ${service.vmId || '-'}`);
    console.log(`Server:    ${service.server?.name || '-'}`);
    console.log(`Created:   ${service.createdAt}`);
    console.log(`Updated:   ${service.updatedAt}`);
    const latestJob = service.jobs?.[0];
    if (latestJob) {
      console.log(`Last job:  ${latestJob.type} (${latestJob.status}) at ${latestJob.createdAt}`);
    }
  });
