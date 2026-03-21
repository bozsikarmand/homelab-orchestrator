import fs from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import path from 'path';
import { prisma } from '../lib/prisma.js';
import type { BackupTarget } from '@prisma/client';

export interface BackupStorage {
  write(key: string, sourcePath: string): Promise<{ path: string; sizeBytes: bigint }>;
  read(key: string, destPath: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

// ---------------------------------------------------------------------------
// Local filesystem storage
// ---------------------------------------------------------------------------

export class LocalBackupStorage implements BackupStorage {
  constructor(private basePath: string) {}

  async write(key: string, sourcePath: string): Promise<{ path: string; sizeBytes: bigint }> {
    const destPath = path.join(this.basePath, key);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    await fs.copyFile(sourcePath, destPath);
    const stats = await fs.stat(destPath);
    return { path: key, sizeBytes: BigInt(stats.size) };
  }

  async read(key: string, destPath: string): Promise<void> {
    const srcPath = path.join(this.basePath, key);
    await fs.copyFile(srcPath, destPath);
  }

  async delete(key: string): Promise<void> {
    const filePath = path.join(this.basePath, key);
    await fs.unlink(filePath).catch(() => {});
  }

  async list(prefix: string): Promise<string[]> {
    const dirPath = path.join(this.basePath, prefix);
    try {
      const entries = await fs.readdir(dirPath);
      return entries.map((e) => path.join(prefix, e));
    } catch {
      return [];
    }
  }
}

// ---------------------------------------------------------------------------
// S3-compatible storage (Backblaze B2, Cloudflare R2, AWS S3)
// ---------------------------------------------------------------------------

export class S3BackupStorage implements BackupStorage {
  private bucket: string;
  private endpoint: string;
  private region: string;
  private accessKeyId: string;
  private secretAccessKey: string;

  constructor(config: {
    bucket: string;
    endpoint: string;
    region?: string;
    accessKeyId: string;
    secretAccessKey: string;
  }) {
    this.bucket = config.bucket;
    this.endpoint = config.endpoint;
    this.region = config.region || 'auto';
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
  }

  private async getClient(): Promise<any> {
    // Lazy-load S3 client to avoid hard dependency
    let s3: any;
    try {
      // @ts-ignore — optional dependency, may not be installed
      s3 = await import('@aws-sdk/client-s3');
    } catch {
      throw new Error('S3 backup storage requires @aws-sdk/client-s3 — install it with: pnpm add @aws-sdk/client-s3');
    }
    return {
      client: new s3.S3Client({
        endpoint: this.endpoint,
        region: this.region,
        credentials: { accessKeyId: this.accessKeyId, secretAccessKey: this.secretAccessKey },
        forcePathStyle: true,
      }),
      PutObjectCommand: s3.PutObjectCommand,
      GetObjectCommand: s3.GetObjectCommand,
      DeleteObjectCommand: s3.DeleteObjectCommand,
      ListObjectsV2Command: s3.ListObjectsV2Command,
    };
  }

  async write(key: string, sourcePath: string): Promise<{ path: string; sizeBytes: bigint }> {
    const { client, PutObjectCommand } = await this.getClient();
    const stats = await fs.stat(sourcePath);
    const body = createReadStream(sourcePath);
    await client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body }));
    return { path: `s3://${this.bucket}/${key}`, sizeBytes: BigInt(stats.size) };
  }

  async read(key: string, destPath: string): Promise<void> {
    const { client, GetObjectCommand } = await this.getClient();
    const response = await client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const body = response.Body as NodeJS.ReadableStream;
    const output = createWriteStream(destPath);
    await new Promise<void>((resolve, reject) => {
      body.pipe(output).on('finish', resolve).on('error', reject);
    });
  }

  async delete(key: string): Promise<void> {
    const { client, DeleteObjectCommand } = await this.getClient();
    await client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string): Promise<string[]> {
    const { client, ListObjectsV2Command } = await this.getClient();
    const response = await client.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix }));
    return (response.Contents ?? []).map((obj: any) => obj.Key!).filter(Boolean);
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

const DEFAULT_LOCAL_PATH = path.join(
  process.env.HOME || '/var/lib/homelab-orchestrator',
  '.homelab-orchestrator/backups',
);

export function createStorageFromTarget(target: BackupTarget): BackupStorage {
  const config = target.config as Record<string, string>;

  if (target.type === 'S3') {
    return new S3BackupStorage({
      bucket: config.bucket,
      endpoint: config.endpoint,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    });
  }

  return new LocalBackupStorage(config.path || DEFAULT_LOCAL_PATH);
}

/**
 * Get the default backup storage. Creates local target in DB if none exists.
 */
export async function getDefaultStorage(): Promise<{ storage: BackupStorage; target: BackupTarget }> {
  let target = await prisma.backupTarget.findFirst({ where: { isDefault: true } });

  if (!target) {
    target = await prisma.backupTarget.create({
      data: {
        name: 'Local',
        type: 'LOCAL',
        config: { path: DEFAULT_LOCAL_PATH },
        isDefault: true,
      },
    });
  }

  return { storage: createStorageFromTarget(target), target };
}
