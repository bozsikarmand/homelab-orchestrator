import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

describe('docker-secrets', () => {
  let tempDir: string;
  let originalDir: string | undefined;

  beforeEach(() => {
    originalDir = process.env.DOCKER_SECRET_DIR;
    tempDir = mkdtempSync(join(tmpdir(), 'docker-secrets-test-'));
    process.env.DOCKER_SECRET_DIR = tempDir;
    vi.resetModules();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalDir) {
      process.env.DOCKER_SECRET_DIR = originalDir;
    } else {
      delete process.env.DOCKER_SECRET_DIR;
    }
    vi.resetModules();
  });

  async function importHelpers() {
    const mod = await import('./docker-secrets.js');
    return mod as unknown as {
      DOCKER_SECRET_DIR: string;
      readDockerSecret: (name: string) => string | undefined;
      writeDockerSecret: (name: string, value: string) => boolean;
      readPlatformDockerSecret: (key: string) => string | undefined;
      writePlatformDockerSecret: (key: string, value: string) => boolean;
      DOCKER_SECRET_FILE_NAMES: Partial<Record<string, string>>;
    };
  }

  it('reads an existing secret file', async () => {
    const { readDockerSecret } = await importHelpers();
    const file = join(tempDir, 'my_secret');
    writeFileSync(file, 'super-secret', { mode: 0o600 });
    expect(readDockerSecret('my_secret')).toBe('super-secret');
  });

  it('returns undefined for missing secret files', async () => {
    const { readDockerSecret } = await importHelpers();
    expect(readDockerSecret('does_not_exist')).toBeUndefined();
  });

  it('writes a secret file and returns true', async () => {
    const { writeDockerSecret } = await importHelpers();
    expect(writeDockerSecret('new_secret', 'value')).toBe(true);
    const content = readFileSync(join(tempDir, 'new_secret'), 'utf8');
    expect(content).toBe('value');
  });

  it('returns false when writing to a read-only/missing directory', async () => {
    const { writeDockerSecret } = await importHelpers();
    process.env.DOCKER_SECRET_DIR = '/nonexistent/read-only-dir';
    vi.resetModules();
    const { writeDockerSecret: write } = await importHelpers();
    expect(write('new_secret', 'value')).toBe(false);
  });

  it('maps platform keys to Docker secret file names', async () => {
    const { DOCKER_SECRET_FILE_NAMES } = await importHelpers();
    expect(DOCKER_SECRET_FILE_NAMES.PVE_API_TOKEN).toBe('proxmox_token_secret');
    expect(DOCKER_SECRET_FILE_NAMES.MAXMIND_LICENSE_KEY).toBe('maxmind_license_key');
    expect(DOCKER_SECRET_FILE_NAMES.SMTP_PASS).toBe('smtp_pass');
    expect(DOCKER_SECRET_FILE_NAMES.API_KEY_HASH_SECRET).toBe('api_key_hash_secret');
  });

  it('reads platform secrets by key', async () => {
    const { readPlatformDockerSecret } = await importHelpers();
    const file = join(tempDir, 'maxmind_license_key');
    writeFileSync(file, 'license-123', { mode: 0o600 });
    expect(readPlatformDockerSecret('MAXMIND_LICENSE_KEY')).toBe('license-123');
  });

  it('writes platform secrets by key', async () => {
    const { writePlatformDockerSecret } = await importHelpers();
    expect(writePlatformDockerSecret('SMTP_PASS', 'smtp-123')).toBe(true);
    const content = readFileSync(join(tempDir, 'smtp_pass'), 'utf8');
    expect(content).toBe('smtp-123');
  });

  it('returns undefined/false for unmapped platform keys', async () => {
    const { readPlatformDockerSecret, writePlatformDockerSecret } = await importHelpers();
    expect(readPlatformDockerSecret('UNKNOWN_KEY')).toBeUndefined();
    expect(writePlatformDockerSecret('UNKNOWN_KEY', 'x')).toBe(false);
  });
});
