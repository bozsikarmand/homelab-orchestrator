import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../../repositories/serviceTask.js', () => ({
  serviceTaskRepository: {
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../repositories/serviceMember.js', () => ({
  serviceMemberRepository: {
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
  },
}));

vi.mock('../../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findUnique: vi.fn().mockResolvedValue({ orgId: 'org-a', userId: 'user-1', role: 'ADMIN' }),
  },
}));

vi.mock('../../middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => next(),
  requireScope: () => (req: any, _res: any, next: any) => next(),
}));

vi.mock('../../services/audit.js', () => ({
  auditRequest: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../lib/queue.js', () => ({
  jobQueue: { add: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('../../jobs/service-task-registry.js', () => ({
  registerServiceTask: vi.fn().mockResolvedValue(undefined),
  unregisterServiceTask: vi.fn().mockResolvedValue(undefined),
}));

import { serviceTaskRepository } from '../../repositories/serviceTask.js';
import { serviceRepository } from '../../repositories/service.js';
import request from 'supertest';
import express from 'express';
import { coreRouter } from './core.js';
import { errorHandler } from '../../middleware/error.js';

const mockServiceRepo = serviceRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};

describe('core service task sub-router', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockServiceRepo.findUnique.mockResolvedValue({
      id: 'svc-1',
      orgId: 'org-a',
      catalogSlug: 'app',
    });
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { userId: 'user-1', email: 'a@b.com', isPlatformAdmin: false };
    next();
  });
  app.use('/api/services', coreRouter);
  app.use(errorHandler);

  it('lists tasks via the sub-router', async () => {
    const res = await request(app).get('/api/services/svc-1/tasks');
    expect(res.status).toBe(200);
    expect(serviceTaskRepository.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { serviceId: 'svc-1' } })
    );
  });
});
