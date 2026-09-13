/**
 * Credential collection and storage for the deploy engine.
 *
 * Runs after a successful apply: collects credentials from the VM via the
 * postDeploy SSH steps (while the ephemeral key still exists), gathers
 * generated passwords and user-provided secrets, and stores everything in
 * the configured secrets backend (falling back to local encrypted storage).
 */

import type { Service, Provider } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import type { EphemeralKeyPair } from '../ssh-keygen.js';
import { serviceRepository } from '../../repositories/service.js';
import { JobLogger } from '../../jobs/log.js';
import { runPostDeploy } from './ssh.js';
import { encryptAsync } from '../config.js';
import { getSecretsManager } from '../secrets-manager.js';

export interface DeployCredentials {
  collected: Record<string, string>;
  generated: Record<string, string>;
}

export async function collectAndStoreCredentials(
  service: Service,
  definition: ServiceDefinition,
  provider: Provider,
  tfvars: Record<string, unknown>,
  serviceConfig: Record<string, unknown>,
  ipAddress: string | null,
  ephemeralKeys: Map<string, EphemeralKeyPair>,
  logger: JobLogger
): Promise<DeployCredentials> {
  // Collect credentials via SSH before the ephemeral key is destroyed
  let collected: Record<string, string> = {};
  if (definition.postDeploy?.length && ipAddress) {
    await logger.info('Collecting deployment credentials...');
    await logger.progress(80);

    const ephemeralKey = ephemeralKeys.has('')
      ? ephemeralKeys.get('')!
      : ephemeralKeys.values().next().value;
    if (ephemeralKey) {
      collected = await runPostDeploy(
        definition.postDeploy,
        ipAddress,
        ephemeralKey,
        provider,
        logger
      );
    }
  }

  // Gather generated passwords + user-provided secrets
  const generated: Record<string, string> = {};
  const varMapping = definition.terraform?.variableMapping ?? {};
  for (const variable of definition.variables ?? []) {
    if (variable.generate) {
      // Auto-generated: check both the original name and the mapped TF variable name
      const tfName = varMapping[variable.name] ?? variable.name;
      const value = tfvars[tfName] ?? tfvars[variable.name];
      if (value) {
        generated[variable.name] = String(value);
      }
    } else if (variable.type === 'password' && !variable.generate) {
      // User-provided secrets (e.g. gemini_api_key): not auto-generated,
      // not passed to terraform, but still need to end up in OpenBao so
      // the agent can render them into local files on VMs. The user typed
      // them into the deploy form, so they live in effectiveConfig.
      const value = serviceConfig[variable.name];
      if (value) {
        generated[variable.name] = String(value);
      }
    }
  }

  if (Object.keys(collected).length > 0 || Object.keys(generated).length > 0) {
    // Store generated/config secrets flat so OpenBao Agent templates can read
    // them directly as `.Data.data.<field>`. The UI still wraps them in
    // `_passwords` on read for display purposes.
    const allCreds = {
      ...collected,
      ...generated,
    };

    // Try the configured secrets manager first, fall back to local encrypted storage
    let secretsBackend = 'local';
    try {
      const secretsMgr = await getSecretsManager();
      if (secretsMgr) {
        await secretsMgr.writeServiceSecrets(
          service.catalogSlug,
          service.id,
          allCreds as Record<string, string>
        );
        secretsBackend = secretsMgr.backend;
        await logger.info(`Credentials stored in ${secretsMgr.backend}`);
      }
    } catch {
      // Fall back to local
    }

    if (secretsBackend === 'local') {
      const encrypted = await encryptAsync(JSON.stringify(allCreds));
      await serviceRepository.update({
        where: { id: service.id },
        data: { credentials: encrypted },
      });
      await logger.info('Credentials stored (encrypted)');
    }

    await serviceRepository.update({
      where: { id: service.id },
      data: { secretsBackend },
    });
  }

  return { collected, generated };
}
