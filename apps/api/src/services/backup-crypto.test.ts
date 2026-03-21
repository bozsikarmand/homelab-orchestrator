import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { encryptFile, decryptFile, computeChecksum, getFileSize } from './backup-crypto.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

describe('backup-crypto', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-crypto-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const writeTestFile = (name: string, content: string): string => {
    const p = path.join(tmpDir, name);
    fs.writeFileSync(p, content);
    return p;
  };

  describe('encrypt/decrypt roundtrip', () => {
    it('produces identical content after roundtrip', async () => {
      const original = 'Hello, this is sensitive backup data! 🔐';
      const inputPath = writeTestFile('input.txt', original);
      const encPath = path.join(tmpDir, 'encrypted.enc');
      const decPath = path.join(tmpDir, 'decrypted.txt');

      await encryptFile(inputPath, encPath);
      await decryptFile(encPath, decPath);

      expect(fs.readFileSync(decPath, 'utf-8')).toBe(original);
    });

    it('encrypted file differs from plaintext', async () => {
      const content = 'plaintext data';
      const inputPath = writeTestFile('plain.txt', content);
      const encPath = path.join(tmpDir, 'encrypted.enc');

      await encryptFile(inputPath, encPath);

      const encData = fs.readFileSync(encPath);
      const plainData = fs.readFileSync(inputPath);
      expect(encData.equals(plainData)).toBe(false);
    });

    it('encrypted file has salt+IV header (32 bytes)', async () => {
      const inputPath = writeTestFile('data.txt', 'test');
      const encPath = path.join(tmpDir, 'enc.enc');

      await encryptFile(inputPath, encPath);

      const encData = fs.readFileSync(encPath);
      // 16 salt + 16 IV + at least some ciphertext
      expect(encData.length).toBeGreaterThan(32);
    });

    it('works with large files', async () => {
      const largeContent = 'x'.repeat(1024 * 1024); // 1MB
      const inputPath = writeTestFile('large.txt', largeContent);
      const encPath = path.join(tmpDir, 'large.enc');
      const decPath = path.join(tmpDir, 'large.dec');

      await encryptFile(inputPath, encPath);
      await decryptFile(encPath, decPath);

      expect(fs.readFileSync(decPath, 'utf-8')).toBe(largeContent);
    });

    it('works with empty files', async () => {
      const inputPath = writeTestFile('empty.txt', '');
      const encPath = path.join(tmpDir, 'empty.enc');
      const decPath = path.join(tmpDir, 'empty.dec');

      await encryptFile(inputPath, encPath);
      await decryptFile(encPath, decPath);

      expect(fs.readFileSync(decPath, 'utf-8')).toBe('');
    });
  });

  describe('computeChecksum', () => {
    it('returns consistent SHA-256 for same content', async () => {
      const p = writeTestFile('check.txt', 'hello world');
      const c1 = await computeChecksum(p);
      const c2 = await computeChecksum(p);
      expect(c1).toBe(c2);
      expect(c1).toMatch(/^[a-f0-9]{64}$/);
    });

    it('returns different checksums for different content', async () => {
      const p1 = writeTestFile('a.txt', 'content A');
      const p2 = writeTestFile('b.txt', 'content B');
      const c1 = await computeChecksum(p1);
      const c2 = await computeChecksum(p2);
      expect(c1).not.toBe(c2);
    });
  });

  describe('getFileSize', () => {
    it('returns correct byte count', () => {
      const p = writeTestFile('size.txt', 'hello'); // 5 bytes
      expect(getFileSize(p)).toBe(5n);
    });
  });
});
