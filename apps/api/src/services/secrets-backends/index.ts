import { OpenBaoBackend } from './openbao.js';
import { InfisicalBackend } from './infisical.js';
import { BitwardenBackend } from './bitwarden.js';
import type { SecretsBackend } from './types.js';

export type { SecretsBackend } from './types.js';
export { OpenBaoBackend } from './openbao.js';
export { InfisicalBackend } from './infisical.js';
export { BitwardenBackend } from './bitwarden.js';

/**
 * Create a platform secrets backend based on the SECRETS_BACKEND environment
 * variable. Supported values: openbao, infisical, bitwarden. Defaults to openbao
 * for backwards compatibility.
 */
export function createSecretsBackend(): SecretsBackend | null {
  const backend = (process.env.SECRETS_BACKEND || 'openbao').toLowerCase();
  switch (backend) {
    case 'openbao':
      return new OpenBaoBackend();
    case 'infisical':
      return new InfisicalBackend();
    case 'bitwarden':
      return new BitwardenBackend();
    case 'none':
    case '':
      return null;
    default:
      console.error(`Unknown SECRETS_BACKEND: ${backend}. Falling back to openbao.`);
      return new OpenBaoBackend();
  }
}
