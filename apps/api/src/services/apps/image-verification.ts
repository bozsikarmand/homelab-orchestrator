/**
 * Optional container image signature verification (F-P4-003).
 *
 * The GitLab pipeline signs orchestrator-owned images with Cosign keyless
 * signing. At deploy time we can optionally verify those signatures before
 * running the container. Verification is gated by environment variables so it
 * can be enabled once the runtime has the cosign binary and the correct
 * certificate identity/issuer configured.
 */

import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface VerifyImageOptions {
  imageRef: string;
  cosignBinary?: string;
}

/**
 * Verify an image signature with cosign when COSIGN_VERIFY is enabled.
 *
 * Required environment variables when enabled:
 *   COSIGN_VERIFY=true
 *   COSIGN_CERTIFICATE_IDENTITY (or COSIGN_CERTIFICATE_IDENTITY_REGEXP)
 *   COSIGN_CERTIFICATE_OIDC_ISSUER (or COSIGN_CERTIFICATE_OIDC_ISSUER_REGEXP)
 *
 * Returns without error if verification succeeds or if verification is not
 * configured. Throws if verification is enabled and fails.
 */
export async function verifyImageSignature(options: VerifyImageOptions): Promise<void> {
  if (process.env.COSIGN_VERIFY !== 'true') {
    return;
  }

  const cosign = options.cosignBinary || process.env.COSIGN_BINARY || 'cosign';
  const identity = process.env.COSIGN_CERTIFICATE_IDENTITY;
  const identityRegexp = process.env.COSIGN_CERTIFICATE_IDENTITY_REGEXP;
  const issuer = process.env.COSIGN_CERTIFICATE_OIDC_ISSUER;
  const issuerRegexp = process.env.COSIGN_CERTIFICATE_OIDC_ISSUER_REGEXP;

  if (!identity && !identityRegexp) {
    throw new Error('Cosign verification is enabled but COSIGN_CERTIFICATE_IDENTITY is not set');
  }
  if (!issuer && !issuerRegexp) {
    throw new Error('Cosign verification is enabled but COSIGN_CERTIFICATE_OIDC_ISSUER is not set');
  }

  const args = ['verify'];
  if (identity) {
    args.push('--certificate-identity', identity);
  } else if (identityRegexp) {
    args.push('--certificate-identity-regexp', identityRegexp);
  }
  if (issuer) {
    args.push('--certificate-oidc-issuer', issuer);
  } else if (issuerRegexp) {
    args.push('--certificate-oidc-issuer-regexp', issuerRegexp);
  }
  args.push(options.imageRef);

  try {
    await execFileAsync(cosign, args, { timeout: 120000 });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Image signature verification failed for ${options.imageRef}: ${message}`);
  }
}
