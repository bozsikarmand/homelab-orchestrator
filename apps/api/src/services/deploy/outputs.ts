/**
 * Terraform output handling for the deploy engine.
 *
 * Parses `terraform output` after a successful apply, extracts the VM IP
 * address and VM ID, persists them on the service record, and registers a
 * shared Container Host record when the deployed service is the platform
 * container host.
 */

import type { Service } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { containerHostRepository } from '../../repositories/containerHost.js';
import { serviceRepository } from '../../repositories/service.js';
import { JobLogger } from '../../jobs/log.js';

export interface ParsedDeployOutputs {
  ipAddress: string | null;
  vmId: number | null;
}

export async function recordDeployOutputs(
  service: Service,
  definition: ServiceDefinition,
  outputs: Record<string, unknown>,
  tfvars: Record<string, unknown>,
  serviceConfig: Record<string, unknown>,
  logger: JobLogger
): Promise<ParsedDeployOutputs> {
  // Extract IP address from outputs
  // APEX services emit web_vm_ip/db_vm_ip instead of vm_ip — the web VM is
  // the public face, so fall back to web_vm_ip (fixes CF DNS + Traefik
  // routing never running for apex).
  let ipAddress: string | null = null;
  const ipOutput =
    outputs['vm_ip'] ?? outputs['ip_address'] ?? outputs['public_ip'] ?? outputs['web_vm_ip'];
  if (ipOutput) {
    ipAddress =
      typeof ipOutput === 'object' && ipOutput !== null
        ? ((ipOutput as Record<string, unknown>).value as string)
        : String(ipOutput);
    if (ipAddress?.includes('/')) {
      ipAddress = ipAddress.split('/')[0];
    }
  }

  // Save VM ID and outputs early
  const vmIdOutput = outputs['vm_id'];
  const vmId = vmIdOutput
    ? typeof vmIdOutput === 'object' && vmIdOutput !== null
      ? Number((vmIdOutput as Record<string, unknown>).value)
      : Number(vmIdOutput)
    : null;

  await serviceRepository.update({
    where: { id: service.id },
    data: {
      outputs: outputs as object,
      ipAddress,
      ...(vmId && !isNaN(vmId) ? { vmId } : {}),
    },
  });

  // Register a shared Container Host record when this service is the platform
  // container host. Container-mode deployments look this up by serverId.
  if (definition.slug === 'container-host' && ipAddress) {
    const portRangeStart = Number(
      tfvars['port_range_start'] ?? serviceConfig.port_range_start ?? 20000
    );
    const portRangeEnd = Number(tfvars['port_range_end'] ?? serviceConfig.port_range_end ?? 29999);
    await containerHostRepository.upsert({
      where: { serverId: service.serverId },
      update: {
        name: service.name,
        ipAddress,
        portRangeStart,
        portRangeEnd,
        status: 'READY',
      },
      create: {
        orgId: service.orgId,
        serverId: service.serverId,
        name: service.name,
        ipAddress,
        portRangeStart,
        portRangeEnd,
        status: 'READY',
      },
    });
    await logger.info(`Container host ${service.name} registered and ready`);
  }

  return { ipAddress, vmId };
}
