// Filesystem helpers for backup staging and restic output parsing.
import * as fs from 'fs/promises';
import * as path from 'path';

export async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      const linkTarget = await fs.readlink(srcPath);
      await fs.symlink(linkTarget, destPath);
    }
  }
}

/**
 * Calculate total size of a directory tree (recursive).
 */
export async function dirSize(dirPath: string): Promise<bigint> {
  let total = BigInt(0);
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      total += await dirSize(fullPath);
    } else if (entry.isFile()) {
      const stat = await fs.stat(fullPath);
      total += BigInt(stat.size);
    }
  }
  return total;
}

/**
 * Extract snapshot ID from restic JSON output.
 */
export function extractSnapshotId(jsonOutput: string): string {
  // Restic outputs one JSON object per line, the last line with "snapshot_id" is what we need
  const lines = jsonOutput.trim().split('\n');
  for (const line of lines.reverse()) {
    try {
      const obj = JSON.parse(line);
      if (obj.snapshot_id) return obj.snapshot_id;
    } catch {
      /* not json */
    }
  }
  return 'unknown';
}
