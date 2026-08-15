import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/backup.js', () => ({
  backupRepository: {
    findFirst: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../log.js', () => ({
  JobLogger: vi.fn().mockImplementation(function () {
    return {
      info: vi.fn().mockResolvedValue(undefined),
      warn: vi.fn().mockResolvedValue(undefined),
      error: vi.fn().mockResolvedValue(undefined),
      progress: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

import { Job } from 'bullmq';
import { backupRepository } from '../../repositories/backup.js';
import { handleBackupRestoreDrill } from './backup-restore-drill.js';

describe('handleBackupRestoreDrill (F-P6-005)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns early when no completed Postgres dump exists', async () => {
    (backupRepository.findFirst as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);

    await handleBackupRestoreDrill({ data: { jobId: 'drill-1' } } as unknown as Job);

    expect(backupRepository.update).not.toHaveBeenCalled();
  });
});
