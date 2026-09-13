import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, mkdir, stat } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { handleExportCleanup } from './export-cleanup.js';

vi.mock('../../lib/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe('handleExportCleanup (F-P3-003)', () => {
  let originalDir: string;
  let tempDir: string;

  beforeEach(async () => {
    originalDir = process.env.DATA_EXPORTS_DIR || '';
    tempDir = await mkdtemp(path.join(tmpdir(), 'export-cleanup-'));
    process.env.DATA_EXPORTS_DIR = tempDir;
  });

  afterEach(async () => {
    if (originalDir) {
      process.env.DATA_EXPORTS_DIR = originalDir;
    } else {
      delete process.env.DATA_EXPORTS_DIR;
    }
  });

  it('deletes export archives older than the retention window', async () => {
    const orgDir = path.join(tempDir, 'org-1');
    await mkdir(orgDir);
    const oldFile = path.join(orgDir, 'job-old.json.enc');
    const newFile = path.join(orgDir, 'job-new.json.enc');
    await writeFile(oldFile, 'old');
    await writeFile(newFile, 'new');

    // Back-date the old file by 10 days.
    const tenDaysAgo = Date.now() - 10 * 24 * 60 * 60 * 1000;
    await new Promise<void>((resolve, reject) => {
      import('fs').then(({ utimes }) => {
        utimes(oldFile, tenDaysAgo / 1000, tenDaysAgo / 1000, (err) =>
          err ? reject(err) : resolve()
        );
      });
    });

    await handleExportCleanup({} as any);

    await expect(stat(oldFile)).rejects.toThrow();
    await expect(stat(newFile)).resolves.toBeDefined();
  });
});
