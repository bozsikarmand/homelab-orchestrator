/**
 * Effective service config resolution for the deploy engine.
 *
 * Builds the service config used to render tfvars: applies global/org-level
 * fallbacks (global SSH key, global playit secret) and auto-resolves
 * dependencies between services (apex DB credentials from the secrets
 * backend, GitLab CE Keycloak OIDC client, GitLab Runner token).
 */

import type { Service } from '../../generated/prisma/client.js';
import type { ServiceDefinition } from '../catalog.js';
import { serviceRepository } from '../../repositories/service.js';
import { getConfigService } from '../config.js';
import { getSecretsManager } from '../secrets-manager.js';
import { JobLogger } from '../../jobs/log.js';
import { configureKeycloakOidcForGitlab, fetchGitlabRunnerToken } from './gitlab-ce.js';

export interface ResolvedServiceConfig {
  serviceConfig: Record<string, unknown>;
  orgSettings: Record<string, unknown>;
}

export async function resolveServiceConfig(
  service: Service,
  definition: ServiceDefinition,
  logger: JobLogger
): Promise<ResolvedServiceConfig> {
  const config = (service.config as Record<string, unknown>) || {};
  const serviceConfig = { ...config };

  // Load global SSH key if configured
  try {
    const globalKey = await getConfigService().getConfig<string>('deploy.globalSshKey');
    if (globalKey) serviceConfig._globalSshKey = globalKey;
  } catch {
    /* not configured */
  }

  // Game-server: fall back to global playit secret key if no per-deploy override
  if (service.catalogSlug === 'game-server' && !serviceConfig.playit_secret) {
    try {
      const globalPlayitKey = await getConfigService().getConfig<string>('playit.secretKey');
      if (globalPlayitKey) serviceConfig.playit_secret = globalPlayitKey;
    } catch {
      /* not configured */
    }
  }

  // Load org-level settings (domain, default gateway, subnet)
  const orgSettings = await getConfigService().getOrgSettings(service.orgId);

  // Auto-resolve apex dependency: if the service depends on 'apex', find the
  // deployed apex service automatically and fill in apex_db_ip / db_password.
  const hasApexDep = (definition.dependencies ?? []).includes('apex');
  if (hasApexDep) {
    let apexServiceId = serviceConfig.apex_service_id as string | undefined;
    if (!apexServiceId) {
      const apexService = await serviceRepository.findFirst({
        where: { orgId: service.orgId, catalogSlug: 'apex', status: 'RUNNING' },
        orderBy: { createdAt: 'desc' },
      });
      if (apexService) {
        apexServiceId = apexService.id;
        serviceConfig.apex_service_id = apexServiceId;
        // Auto-fill apex_db_ip from the apex service
        const apexIp =
          apexService.ipAddress ||
          ((apexService.outputs as Record<string, unknown>)?.db_vm_ip as string | undefined);
        if (apexIp && !serviceConfig.apex_db_ip) {
          serviceConfig.apex_db_ip = apexIp;
          await logger.info(`Auto-resolved apex_db_ip: ${apexIp}`);
        }
        await logger.info(`Auto-resolved apex service: ${apexService.name} (${apexServiceId})`);
      } else {
        await logger.warn('No running apex service found for dependency resolution');
      }
    }

    // Fetch workspace_password from the secrets manager if we have an apex service
    if (apexServiceId && !serviceConfig.db_password) {
      try {
        const secretsMgr = await getSecretsManager();
        if (secretsMgr) {
          const secrets = await secretsMgr.readServiceSecrets('apex', apexServiceId);
          if (secrets && secrets.workspace_password) {
            serviceConfig.db_password = secrets.workspace_password;
            await logger.info(
              `Fetched CENTRAL schema password (workspace_password) from ${secretsMgr.backend}`
            );
          } else if (secrets && secrets.db_password) {
            serviceConfig.db_password = secrets.db_password;
            await logger.info(
              `Fetched CENTRAL schema password (db_password) from ${secretsMgr.backend}`
            );
          } else {
            await logger.warn(
              'No workspace_password or db_password found for the selected APEX service'
            );
          }
        }
      } catch (err: any) {
        await logger.warn(`Failed to fetch password from secrets manager: ${err.message}`);
      }
    }
  }

  // GitLab CE: auto-create Keycloak OIDC client and store the secret in OpenBao.
  if (service.catalogSlug === 'gitlab-ce') {
    try {
      const oidcSecret = await configureKeycloakOidcForGitlab({
        orgId: service.orgId,
        serviceId: service.id,
        keycloakServiceId: serviceConfig.keycloak_service_id as string | undefined,
        keycloakRealm: serviceConfig.keycloak_realm as string | undefined,
        keycloakClientId: serviceConfig.keycloak_client_id as string | undefined,
        gitlabDomain: (serviceConfig.hostname as string | undefined) ?? 'gitlab.armands.dev',
        logger,
      });
      if (oidcSecret) {
        await logger.info('Stored Keycloak OIDC client secret for GitLab CE in secrets backend');
      }
    } catch (err: any) {
      await logger.warn(`GitLab CE Keycloak OIDC setup failed: ${err.message}`);
    }
  }

  // GitLab Runner: either connect to an explicitly configured GitLab
  // instance (e.g. https://gitlab.com with a project runner token from the
  // deploy form), or auto-resolve a GitLab CE service in the same org.
  if (service.catalogSlug === 'gitlab-runner') {
    if (serviceConfig.gitlab_url) {
      if (!serviceConfig.runner_token) {
        await logger.warn(
          'gitlab_url is set but runner_token is missing — the runner will not be able to register. ' +
            'Create a runner authentication token (GitLab: Settings → CI/CD → Runners) and set it as runner_token.'
        );
      } else {
        await logger.info(`Using configured GitLab instance: ${serviceConfig.gitlab_url}`);
      }
    } else if (!serviceConfig.runner_token) {
      try {
        const runnerConfig = await fetchGitlabRunnerToken({
          orgId: service.orgId,
          gitlabCeServiceId: serviceConfig.gitlab_ce_service_id as string | undefined,
          logger,
        });
        if (runnerConfig) {
          serviceConfig.runner_token = runnerConfig.token;
          serviceConfig.gitlab_url = runnerConfig.gitlabUrl;
          await logger.info('Injected GitLab Runner token and URL into config');
        }
      } catch (err: any) {
        await logger.warn(`GitLab Runner token fetch failed: ${err.message}`);
      }
    }
  }

  return { serviceConfig, orgSettings };
}
