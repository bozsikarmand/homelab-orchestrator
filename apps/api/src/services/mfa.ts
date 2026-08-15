import { mfaMethodRepository } from '../repositories/mfaMethod.js';
import { TOTP, Secret } from 'otpauth';
import QRCode from 'qrcode';
import { prisma } from '../lib/prisma.js';
import { encryptAsync, decryptAsync } from './config.js';
import { logger } from '../lib/logger.js';

/**
 * Decrypt a stored TOTP secret. Falls back to the raw value for legacy plaintext
 * secrets so existing rows remain usable during migration (F-P2-006).
 */
async function decryptTotpSecret(encryptedSecret: string): Promise<string> {
  try {
    return await decryptAsync(encryptedSecret);
  } catch {
    // Legacy plaintext secret; treat as-is.
    logger.warn('MFA secret appears to be stored as plaintext; re-enrollment will encrypt it');
    return encryptedSecret;
  }
}

const ISSUER = process.env.MFA_ISSUER || 'Homelab Orchestrator';

interface MfaEnrollResult {
  methodId: string;
  secret: string;
  uri: string;
  qrCode: string; // data URI (base64 PNG)
}

/**
 * Start MFA TOTP enrollment — generate secret + QR code.
 * The method is created as unverified until the user confirms with a valid code.
 */
export async function enrollTotp(userId: string, name?: string): Promise<MfaEnrollResult> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true },
  });

  const secret = new Secret();

  const totp = new TOTP({
    issuer: ISSUER,
    label: `${ISSUER}:${user.email}`,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret,
  });

  const uri = totp.toString();
  const qrCode = await QRCode.toDataURL(uri);

  // F-P2-006: encrypt the TOTP seed before persisting it.
  const encryptedSecret = await encryptAsync(secret.base32);

  const method = await mfaMethodRepository.create({
    data: {
      userId,
      type: 'TOTP',
      secret: encryptedSecret,
      verified: false,
      name: name || 'Authenticator',
    },
  });

  return {
    methodId: method.id,
    secret: secret.base32,
    uri,
    qrCode,
  };
}

/**
 * Verify a TOTP code to confirm enrollment.
 */
export async function verifyEnrollment(
  methodId: string,
  userId: string,
  code: string
): Promise<boolean> {
  const method = await mfaMethodRepository.findFirst({
    where: { id: methodId, userId, type: 'TOTP', verified: false },
  });

  if (!method) {
    throw new Error('MFA method not found or already verified');
  }

  // F-P2-006: decrypt the stored TOTP seed before validating a code.
  const plaintextSecret = await decryptTotpSecret(method.secret);

  const totp = new TOTP({
    secret: Secret.fromBase32(plaintextSecret),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
  });

  const delta = totp.validate({ token: code, window: 1 });
  if (delta === null) {
    return false;
  }

  await mfaMethodRepository.update({
    where: { id: methodId },
    data: { verified: true },
  });

  return true;
}

/**
 * Validate a TOTP code during login.
 * Checks all verified TOTP methods for the user and rejects replayed codes.
 */
export async function validateTotp(userId: string, code: string): Promise<boolean> {
  const methods = await mfaMethodRepository.findMany({
    where: { userId, type: 'TOTP', verified: true },
  });

  if (methods.length === 0) {
    return false;
  }

  for (const method of methods) {
    // F-P2-006: decrypt the stored TOTP seed before validating a code.
    const plaintextSecret = await decryptTotpSecret(method.secret);

    const totp = new TOTP({
      secret: Secret.fromBase32(plaintextSecret),
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });

    const delta = totp.validate({ token: code, window: 1 });
    if (delta === null) {
      continue;
    }

    // Replay protection: reject the same code within the same 30-second window.
    const now = Date.now();
    if (
      method.lastUsedCode === code &&
      method.lastUsedAt &&
      now - method.lastUsedAt.getTime() < 30_000
    ) {
      return false;
    }

    await mfaMethodRepository.update({
      where: { id: method.id },
      data: { lastUsedAt: new Date(now), lastUsedCode: code },
    });

    return true;
  }

  return false;
}

/**
 * Check if user has MFA enabled (at least one verified method).
 */
export async function hasMfaEnabled(userId: string): Promise<boolean> {
  const count = await mfaMethodRepository.count({
    where: { userId, verified: true },
  });
  return count > 0;
}

/**
 * List user's MFA methods (without secrets).
 */
export async function listMfaMethods(userId: string) {
  return mfaMethodRepository.findMany({
    where: { userId },
    select: {
      id: true,
      type: true,
      verified: true,
      name: true,
      createdAt: true,
    },
  });
}

/**
 * Remove an MFA method.
 */
export async function removeMfaMethod(methodId: string, userId: string): Promise<void> {
  const method = await mfaMethodRepository.findFirst({
    where: { id: methodId, userId },
  });

  if (!method) {
    throw new Error('MFA method not found');
  }

  await mfaMethodRepository.delete({ where: { id: methodId } });
}
