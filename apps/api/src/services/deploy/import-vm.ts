/**
 * Terraform-less deployment path — used for importing existing VMs.
 *
 * Only queries the provider API and updates the service record; never
 * creates or recreates infrastructure.
 */

import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { serviceRepository } from '../../repositories/service.js';
import { JobLogger } from '../../jobs/log.js';
import { createProvider } from '../../providers/registry.js';

export async function deployImportedVm(
  service: Service,
  definition: ServiceDefinition,
  provider: Provider,
  logger: JobLogger
): Promise<void> {
  const config = (service.config as Record<string, unknown>) || {};
  const vmId = Number(config.vm_id);
  if (!vmId || isNaN(vmId)) {
    throw new Error('Missing or invalid vm_id in service config for imported VM');
  }

  await logger.info(`Deploying ${definition.name} without Terraform (existing VM import)...`);
  await logger.info(`Importing existing VM ${vmId} from ${provider.type}...`);
  await logger.progress(30);

  const infra = createProvider(provider.type, provider.credentials as Record<string, unknown>);
  try {
    const vm = await infra.getVM(String(vmId));
    await logger.progress(60);

    let ipAddress = (config.ip_address as string) || null;
    if (!ipAddress) {
      ipAddress = await infra.getVMIP(String(vmId));
    }
    await logger.progress(80);

    const outputs: Record<string, unknown> = {
      vm_id: vmId,
      _vmConfig: {
        cores: vm.config.cores,
        memory: vm.config.memory,
        sockets: vm.config.sockets,
        disks: vm.config.disks,
        status: vm.status,
        node: vm.node,
        type: vm.type,
      },
    };

    await serviceRepository.update({
      where: { id: service.id },
      data: {
        vmId,
        ipAddress,
        status: vm.status === 'running' ? 'RUNNING' : 'STOPPED',
        outputs: outputs as object,
      },
    });

    await logger.info(`Imported VM ${vmId} (${vm.name}) with IP ${ipAddress ?? 'unknown'}`);
    await logger.progress(100);
  } finally {
    infra.disconnect();
  }
}
