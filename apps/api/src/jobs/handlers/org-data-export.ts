import { Job } from 'bullmq';
import { writeFile, mkdir, chmod } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import crypto from 'crypto';
import { organizationRepository } from '../../repositories/organization.js';
import { serviceRepository } from '../../repositories/service.js';
import { serverRepository } from '../../repositories/server.js';
import { providerRepository } from '../../repositories/provider.js';
import { orgMemberRepository } from '../../repositories/orgMember.js';
import { auditLogRepository } from '../../repositories/auditLog.js';
import { jobRepository } from '../../repositories/job.js';
import { logger } from '../../lib/logger.js';

const EXPORTS_DIR = process.env.DATA_EXPORTS_DIR || '/data/exports';
const EXPORT_RETENTION_DAYS = Number(process.env.EXPORT_RETENTION_DAYS) || 7;

interface ExportData {
  exportedAt: string;
  organization: unknown;
  members: unknown[];
  servers: unknown[];
  providers: unknown[];
  services: unknown[];
  auditLogs: unknown[];
}

const SENSITIVE_KEYS = new Set([
  'credentials',
  'password',
  'passwordhash',
  'bindpassword',
  'apitoken',
  'apikey',
  'accesskeyid',
  'secretaccesskey',
  'privatekey',
  'token',
  'secret',
  'clientsecret',
  'webhooksecret',
  'gitdeploykey',
  'gitstatustoken',
  'sshkey',
  'otpsecret',
]);

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_KEYS.has(lower) || lower.endsWith('password') || lower.endsWith('secret') || lower.endsWith('token') || lower.endsWith('key');
}

export function redactSensitive(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSensitive);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (isSensitiveKey(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitive(v);
      }
    }
    return out;
  }
  return value;
}

function generateExportKey(): Buffer {
  return crypto.randomBytes(32);
}

function encryptExport(plaintext: Buffer, key: Buffer): Buffer {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Format: iv (16) + authTag (16) + ciphertext
  return Buffer.concat([iv, authTag, ciphertext]);
}

export async function handleOrgDataExport(job: Job): Promise<void> {
  const { orgId, jobId } = job.data as { orgId: string; jobId: string };
  if (!orgId || !jobId) {
    throw new Error('Missing orgId or jobId in export job payload');
  }

  await jobRepository.update({
    where: { id: jobId },
    data: { status: 'RUNNING', startedAt: new Date() },
  });

  try {
    const [
      organization,
      members,
      servers,
      providers,
      services,
      auditLogs,
    ] = await Promise.all([
      organizationRepository.findUnique({ where: { id: orgId } }),
      orgMemberRepository.findMany({ where: { orgId }, include: { user: true } }),
      serverRepository.findMany({ where: { orgId } }),
      providerRepository.findMany({ where: { orgId } }),
      serviceRepository.findMany({ where: { orgId }, include: { server: true } }),
      auditLogRepository.findMany({ where: { orgId }, orderBy: { createdAt: 'desc' }, take: 10000 }),
    ]);

    const exportData: ExportData = {
      exportedAt: new Date().toISOString(),
      organization,
      members,
      servers,
      providers,
      services,
      auditLogs,
    };

    const redacted = redactSensitive(exportData) as ExportData;
    const plaintext = Buffer.from(JSON.stringify(redacted, null, 2), 'utf-8');
    const key = generateExportKey();
    const encrypted = encryptExport(plaintext, key);

    const orgDir = path.join(EXPORTS_DIR, orgId);
    if (!existsSync(orgDir)) {
      await mkdir(orgDir, { recursive: true });
    }

    const archivePath = path.join(orgDir, `${jobId}.json.enc`);
    await writeFile(archivePath, encrypted, { mode: 0o600 });
    await chmod(archivePath, 0o600);

    const completedAt = new Date();
    const expiresAt = new Date(completedAt.getTime() + EXPORT_RETENTION_DAYS * 24 * 60 * 60 * 1000);

    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        completedAt,
        progress: 100,
        result: {
          archivePath,
          encrypted: true,
          encryptionKey: key.toString('base64'),
          expiresAt: expiresAt.toISOString(),
        },
      },
    });

    logger.info(`Org data export completed: ${archivePath}`);
  } catch (err) {
    logger.error('Org data export failed:', err);
    await jobRepository.update({
      where: { id: jobId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        error: err instanceof Error ? err.message : String(err),
      },
    });
    throw err;
  }
}
