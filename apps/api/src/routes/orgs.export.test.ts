import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/job.js', () => ({
  jobRepository: {
    create: vi.fn().mockImplementation(({ data }: { data: { id?: string } }) =>
      Promise.resolve({ ...data, id: data.id || 'job-123' })
    ),
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => next(),
  requireScope: () => (req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

import { jobRepository } from '../repositories/job.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { jobQueue } from '../lib/queue.js';
import request from 'supertest';
import express from 'express';
import { orgsRouter } from './orgs.js';
import { errorHandler } from '../middleware/error.js';

const mockJobRepo = jobRepository as unknown as {
  create: ReturnType<typeof vi.fn>;
  findUnique: ReturnType<typeof vi.fn>;
};
const mockOrgMemberRepo = orgMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};

describe('orgs export routes (F-P8-001)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = {
      userId: 'user-1',
      email: 'admin@example.com',
      isPlatformAdmin: false,
    };
    next();
  });
  app.use('/api/orgs', orgsRouter);
  app.use(errorHandler);

  it('accepts an export request for org admin', async () => {
    mockOrgMemberRepo.findUnique.mockResolvedValue({ orgId: 'org-a', userId: 'user-1', role: 'ADMIN' });
    mockJobRepo.create.mockResolvedValue({ id: 'job-123', orgId: 'org-a', type: 'ORG_DATA_EXPORT' });

    const res = await request(app).post('/api/orgs/org-a/export').send({});
    expect(res.status).toBe(202);
    expect(res.body.jobId).toBe('job-123');
    expect(jobQueue.add).toHaveBeenCalledWith(
      'org-data-export',
      expect.objectContaining({ orgId: 'org-a', jobId: 'job-123' })
    );
  });

  it('rejects export request from org viewer', async () => {
    mockOrgMemberRepo.findUnique.mockResolvedValue({ orgId: 'org-a', userId: 'user-1', role: 'VIEWER' });

    const res = await request(app).post('/api/orgs/org-a/export').send({});
    expect(res.status).toBe(403);
  });
});
