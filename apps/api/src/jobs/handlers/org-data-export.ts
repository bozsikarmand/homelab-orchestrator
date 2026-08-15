import { Job } from 'bullmq';
import { writeFile, mkdir, chmod, unlink, readFile, appendFile } from 'fs/promises';
import { existsSync, createWriteStream } from 'fs';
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
const AUDIT_LOG_CHUNK_SIZE = Number(process.env.EXPORT_AUDIT_LOG_CHUNK_SIZE) || 500;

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
  return (
    SENSITIVE_KEYS.has(lower) ||
    lower.endsWith('password') ||
    lower.endsWith('secret') ||
    lower.endsWith('token') ||
    lower.endsWith('key')
  );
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

async function writeStreamedExport(
  filePath: string,
  header: Record<string, unknown>,
  orgId: string
): Promise<void> {
  await writeFile(filePath, '{', { mode: 0o600 });

  const headerEntries = Object.entries(header);
  for (let i = 0; i < headerEntries.length; i++) {
    const [key, value] = headerEntries[i];
    const comma = i < headerEntries.length - 1 ? ',' : '';
    await appendFile(filePath, `${JSON.stringify(key)}:${JSON.stringify(value)}${comma}`);
  }

  await appendFile(filePath, ',"auditLogs":[');

  let cursor: string | undefined;
  let first = true;
  let total = 0;

  while (true) {
    const where: { orgId: string; id?: { gt: string } } = { orgId };
    if (cursor) {
      where.id = { gt: cursor };
    }

    const chunk = (await auditLogRepository.findMany({
      where,
      orderBy: { id: 'asc' },
      take: AUDIT_LOG_CHUNK_SIZE,
    })) as Array<{ id: string; [key: string]: unknown }>;

    if (chunk.length === 0) {
      break;
    }

    for (const log of chunk) {
      await appendFile(filePath, `${first ? '' : ','}${JSON.stringify(redactSensitive(log))}`);
      first = false;
      total++;
    }

    cursor = chunk[chunk.length - 1].id;
  }

  await appendFile(filePath, ']}');
  logger.info(`Streamed ${total} audit log(s) into export plaintext`);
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
    const organization = await organizationRepository.findUnique({ where: { id: orgId } });
    const members = await orgMemberRepository.findMany({
      where: { orgId },
      include: { user: true },
    });
    const servers = await serverRepository.findMany({ where: { orgId } });
    const providers = await providerRepository.findMany({ where: { orgId } });
    const services = await serviceRepository.findMany({
      where: { orgId },
      include: { server: true },
    });

    const orgDir = path.join(EXPORTS_DIR, orgId);
    if (!existsSync(orgDir)) {
      await mkdir(orgDir, { recursive: true });
    }

    const plaintextPath = path.join(orgDir, `.tmp-${jobId}.json`);
    await writeStreamedExport(
      plaintextPath,
      {
        exportedAt: new Date().toISOString(),
        organization: redactSensitive(organization),
        members: redactSensitive(members),
        servers: redactSensitive(servers),
        providers: redactSensitive(providers),
        services: redactSensitive(services),
      },
      orgId
    );

    const plaintext = await readFile(plaintextPath);
    const key = generateExportKey();
    const encrypted = encryptExport(plaintext, key);
    await unlink(plaintextPath);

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
