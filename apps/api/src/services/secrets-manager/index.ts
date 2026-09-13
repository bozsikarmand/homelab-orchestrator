// Secrets backend factory — picks the configured backend and wires the
// matching SecretsManager implementation.
import type { SecretsManager } from './types.js';
import { OpenBaoSecretsManager } from './openbao.js';
import { InfisicalSecretsManager } from './infisical.js';
import { BitwardenSecretsManager } from './bitwarden.js';

export * from './types.js';

export async function getSecretsManager(): Promise<SecretsManager | null> {
  const backend = (process.env.SECRETS_BACKEND || 'openbao').toLowerCase();

  switch (backend) {
    case 'openbao': {
      const { getOpenBaoClient } = await import('../openbao-factory.js');
      const client = await getOpenBaoClient();
      if (!client) return null;
      return new OpenBaoSecretsManager(client);
    }
    case 'infisical': {
      return new InfisicalSecretsManager();
    }
    case 'bitwarden': {
      return new BitwardenSecretsManager();
    }
    default: {
      const { getOpenBaoClient } = await import('../openbao-factory.js');
      const client = await getOpenBaoClient();
      if (!client) return null;
      return new OpenBaoSecretsManager(client);
    }
  }
}
