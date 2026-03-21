import crypto from 'crypto';
import fs from 'fs';
import { pipeline } from 'stream/promises';

const ALGORITHM = 'aes-256-cbc';
const KEY_LENGTH = 32;
const IV_LENGTH = 16;

function deriveKey(password: string, salt: Buffer): Buffer {
  return crypto.scryptSync(password, salt, KEY_LENGTH);
}

function getEncryptionKey(): string {
  const key = process.env.CONFIG_ENCRYPTION_KEY;
  if (!key) throw new Error('CONFIG_ENCRYPTION_KEY required for backup encryption');
  return key;
}

/**
 * Encrypt a file using AES-256-CBC with a random salt+IV.
 * Output format: 16-byte salt | 16-byte IV | encrypted data
 */
export async function encryptFile(inputPath: string, outputPath: string): Promise<void> {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = deriveKey(getEncryptionKey(), salt);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const input = fs.createReadStream(inputPath);
  const output = fs.createWriteStream(outputPath);

  // Write salt + IV header
  output.write(salt);
  output.write(iv);

  await pipeline(input, cipher, output);
}

/**
 * Decrypt a file encrypted by encryptFile.
 */
export async function decryptFile(inputPath: string, outputPath: string): Promise<void> {
  const fd = fs.openSync(inputPath, 'r');
  const header = Buffer.alloc(32);
  fs.readSync(fd, header, 0, 32, 0);
  fs.closeSync(fd);

  const salt = header.subarray(0, 16);
  const iv = header.subarray(16, 32);
  const key = deriveKey(getEncryptionKey(), salt);

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  const input = fs.createReadStream(inputPath, { start: 32 });
  const output = fs.createWriteStream(outputPath);

  await pipeline(input, decipher, output);
}

/**
 * Compute SHA-256 checksum of a file (streaming).
 */
export async function computeChecksum(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(filePath);
  await pipeline(stream, hash);
  return hash.digest('hex');
}

/**
 * Get file size in bytes.
 */
export function getFileSize(filePath: string): bigint {
  const stats = fs.statSync(filePath);
  return BigInt(stats.size);
}
