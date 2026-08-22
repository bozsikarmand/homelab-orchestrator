import { serviceRepository } from '../repositories/service.js';
import { systemConfigRepository } from '../repositories/systemConfig.js';
import { decryptAsync, getConfigService } from './config.js';
import { OpenBaoClient } from './openbao.js';

interface OpenBaoConfig {
  url: string;
  token: string;
  cfAccessClientId?: string;
  cfAccessClientSecret?: string;
}

/**
 * Get OpenBao client configured from system settings.
 * Returns null if OpenBao is not configured or not available.
 *
 * This factory lives in its own module so openbao.ts (the client class) does not
 * need to import config.ts. That breaks the config.ts ↔ openbao.ts circular
 * dependency: config.ts dynamically imports this factory only when it needs a
 * Transit client.
 */
export async function getOpenBaoClient(): Promise<OpenBaoClient | null> {
  const configService = getConfigService();

  // Read the raw row to avoid recursive Transit decryption: decrypting the
  // OpenBao config through OpenBao itself creates a deadlock because the config
  // stores the token. With local AES removed, secrets.openbao MUST be stored
  // plaintext (encrypted=false) or Transit-encrypted. If it is Transit-encrypted
  // we cannot decrypt it without a client, so we fall back to auto-detection.
  const raw = await systemConfigRepository.findUnique({ where: { key: 'secrets.openbao' } });
  if (raw?.value) {
    let value = raw.value;
    if (value.startsWith('transit:')) {
      return autoDetectOpenBao();
    }
    if (raw.encrypted) {
      try {
        value = await decryptAsync(value);
      } catch {
        return autoDetectOpenBao();
      }
    }
    try {
      const config = JSON.parse(value) as OpenBaoConfig;
      if (config?.url && config?.token) {
        const client = new OpenBaoClient(config);
        let scopedToken: string | null = null;
        try {
          scopedToken = await client.ensureOrchestratorToken();
        } catch {
          // F-P2-004: the panel must never run with the root token. If we
          // cannot mint a scoped token, delete the cached root config and
          // fail closed.
          await configService.deleteConfig('secrets.openbao');
          return null;
        }
        if (scopedToken) {
          // F-P2d-008: never persist the root token. Persist only the
          // orchestrator-scoped token, encrypted via Transit when available.
          const scopedConfig: OpenBaoConfig = { url: config.url, token: scopedToken };
          await configService.setConfig('secrets.openbao', scopedConfig, true);
          return new OpenBaoClient(scopedConfig);
        }
        // The existing token is already non-root (e.g. a previously scoped
        // token). It is safe to keep using it.
        return client;
      }
    } catch {}
  }

  // Auto-detect from deployed OpenBao service instance
  return autoDetectOpenBao();
}

/**
 * Try to detect OpenBao from a deployed service instance.
 * Looks for a running service with catalogSlug 'openbao' and extracts
 * the API address and root token from its outputs/credentials.
 *
 * Tries internal IP first, then falls back to public domain URL with
 * CF Access service token if configured.
 */
async function autoDetectOpenBao(): Promise<OpenBaoClient | null> {
  const service = await serviceRepository.findFirst({
    where: {
      catalogSlug: 'openbao',
      status: 'RUNNING',
    },
    select: {
      orgId: true,
      ipAddress: true,
      outputs: true,
      credentials: true,
    },
  });

  if (!service) return null;

  // Get root token from collected credentials. The OpenBao service credentials
  // are kept plaintext (or decrypted via Transit) because decrypting them with
  // the same client we are trying to create would deadlock.
  if (!service.credentials) return null;

  let rootToken: string | undefined;
  try {
    let credsText = service.credentials;
    if (credsText.startsWith('transit:')) {
      credsText = await decryptAsync(credsText);
    }
    const creds = JSON.parse(credsText);
    const initOutput = creds.init_output;

    if (typeof initOutput === 'string') {
      try {
        const parsed = JSON.parse(initOutput);
        rootToken = parsed.root_token;
      } catch {
        rootToken = initOutput;
      }
    } else if (initOutput?.root_token) {
      rootToken = initOutput.root_token;
    }
  } catch {
    return null;
  }

  if (!rootToken) return null;

  // Load CF Access credentials if available
  const configService = getConfigService();
  const cfConfig = await configService.getConfig<{
    cfAccessClientId?: string;
    cfAccessClientSecret?: string;
  }>('secrets.cfaccess');

  // Build candidate URLs: internal first, then public domain
  const outputs = service.outputs as Record<string, any> | null;
  const internalUrl =
    outputs?.api_addr?.value ??
    outputs?.api_addr ??
    (service.ipAddress ? `http://${service.ipAddress}:8200` : null);

  const domain = await configService.getOrgDomain(service.orgId);
  const publicUrl = `https://openbao.${domain}`;

  const candidates: Array<{ url: string; cfAccess: boolean }> = [];
  if (internalUrl) candidates.push({ url: internalUrl, cfAccess: false });
  candidates.push({ url: publicUrl, cfAccess: true });

  for (const candidate of candidates) {
    const config: OpenBaoConfig = {
      url: candidate.url,
      token: rootToken,
      ...(candidate.cfAccess && cfConfig?.cfAccessClientId && cfConfig?.cfAccessClientSecret
        ? {
            cfAccessClientId: cfConfig.cfAccessClientId,
            cfAccessClientSecret: cfConfig.cfAccessClientSecret,
          }
        : {}),
    };

    const client = new OpenBaoClient(config);
    const health = await client.healthCheck();

    if (health.healthy) {
      try {
        const scopedToken = await client.ensureOrchestratorToken();
        if (scopedToken) {
          config.token = scopedToken;
          // Cache only the scoped token config, never the root token.
          await configService.setConfig('secrets.openbao', config, true);
          return new OpenBaoClient(config);
        }
      } catch {
        // F-P2-004: root token cannot be narrowed. Do not fall back to using
        // the root token; fail closed so the operator must provision a scoped
        // token manually.
        return null;
      }
      // If ensureOrchestratorToken returned null, the token was not root.
      // That should not happen here because auto-detection started from the
      // root token, but fail closed rather than silently using an unknown
      // token.
      return null;
    }
  }

  return null;
}

/**
 * Check if OpenBao secrets backend is available.
 */
export async function isOpenBaoAvailable(): Promise<boolean> {
  const client = await getOpenBaoClient();
  if (!client) return false;
  const health = await client.healthCheck();
  return health.healthy;
}

/**
 * Extract password-type variables from service definition + effective config.
 * Returns a flat map of variable names to their generated/provided values.
 */
export function extractSecrets(
  definition: { variables?: Array<{ name: string; type: string }> },
  effectiveConfig: Record<string, unknown>
): Record<string, string> {
  const secrets: Record<string, string> = {};

  for (const variable of definition.variables ?? []) {
    if (variable.type === 'password' && effectiveConfig[variable.name]) {
      secrets[variable.name] = String(effectiveConfig[variable.name]);
    }
  }

  return secrets;
}
