import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/serviceMember.js', () => ({
  serviceMemberRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/terminalSession.js', () => ({
  terminalSessionRepository: {
    create: vi.fn().mockResolvedValue({ id: 'session-new' }),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../lib/logger.js', () => ({
  logger: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('fs', () => ({
  readFileSync: vi.fn().mockReturnValue(Buffer.from('fake-key')),
}));

vi.mock('ssh2', () => ({
  Client: vi.fn(function Client() {
    return {
      connect: vi.fn(),
      end: vi.fn(),
      on: vi.fn(),
      shell: vi.fn(),
      exec: vi.fn(),
    };
  }),
}));

import { serviceRepository } from '../repositories/service.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { serviceMemberRepository } from '../repositories/serviceMember.js';
import { terminalSessionRepository } from '../repositories/terminalSession.js';
import { createTerminalSession, closeAllSessions } from './terminal.js';

const mockServiceRepo = serviceRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockOrgMemberRepo = orgMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};
const mockServiceMemberRepo = serviceMemberRepository as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
};

describe('terminal session limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeAllSessions();
  });

  const baseService = {
    id: 'svc-1',
    orgId: 'org-1',
    ipAddress: '10.0.0.1',
    catalogSlug: 'app',
    server: {
      provider: {
        credentials: {},
      },
    },
  };

  const createMockWs = () => {
    const messages: string[] = [];
    const ws: any = {
      readyState: 1,
      send: (msg: string) => messages.push(msg),
      close: vi.fn(),
      on: vi.fn(),
    };
    return { ws, messages };
  };

  it('creates a session record when connecting', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    mockOrgMemberRepo.findUnique.mockResolvedValue({
      orgId: 'org-1',
      userId: 'user-1',
      role: 'ADMIN',
    });
    const { ws } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'user-1',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      isPlatformAdmin: false,
    });

    expect(terminalSessionRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ serviceId: 'svc-1', userId: 'user-1' }),
      })
    );
  });
});

describe('terminal RBAC (F-P6-009)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeAllSessions();
  });

  const baseService = {
    id: 'svc-1',
    orgId: 'org-1',
    ipAddress: '10.0.0.1',
    catalogSlug: 'app',
    server: { provider: { credentials: {} } },
  };

  const createMockWs = () => {
    const messages: string[] = [];
    const ws: any = {
      readyState: 1,
      send: (msg: string) => messages.push(msg),
      close: vi.fn(),
      on: vi.fn(),
    };
    return { ws, messages };
  };

  it('allows platform admin without membership', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    const { ws, messages } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'admin-1',
      orgId: 'org-other',
      orgRole: 'VIEWER',
      isPlatformAdmin: true,
    });

    expect(messages.some((m) => m.includes('Forbidden'))).toBe(false);
    expect(terminalSessionRepository.create).toHaveBeenCalled();
  });

  it('allows org OWNER/ADMIN without per-service membership', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    mockOrgMemberRepo.findUnique.mockResolvedValue({
      orgId: 'org-1',
      userId: 'user-1',
      role: 'ADMIN',
    });
    const { ws, messages } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'user-1',
      orgId: 'org-1',
      orgRole: 'ADMIN',
      isPlatformAdmin: false,
    });

    expect(messages.some((m) => m.includes('Forbidden'))).toBe(false);
    expect(terminalSessionRepository.create).toHaveBeenCalled();
    expect(mockServiceMemberRepo.findUnique).not.toHaveBeenCalled();
  });

  it('denies user from a different organization', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    mockOrgMemberRepo.findUnique.mockResolvedValue(null);
    const { ws, messages } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'user-2',
      orgId: 'org-2',
      orgRole: 'ADMIN',
      isPlatformAdmin: false,
    });

    expect(messages.some((m) => m.includes('Forbidden'))).toBe(true);
    expect(ws.close).toHaveBeenCalled();
    expect(terminalSessionRepository.create).not.toHaveBeenCalled();
  });

  it('denies org VIEWER', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    mockOrgMemberRepo.findUnique.mockResolvedValue({
      orgId: 'org-1',
      userId: 'user-1',
      role: 'VIEWER',
    });
    const { ws, messages } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'user-1',
      orgId: 'org-1',
      orgRole: 'VIEWER',
      isPlatformAdmin: false,
    });

    expect(messages.some((m) => m.includes('Forbidden'))).toBe(true);
    expect(terminalSessionRepository.create).not.toHaveBeenCalled();
  });

  it('allows org MEMBER with MEMBER service membership', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    mockOrgMemberRepo.findUnique.mockResolvedValue({
      orgId: 'org-1',
      userId: 'user-1',
      role: 'MEMBER',
    });
    mockServiceMemberRepo.findUnique.mockResolvedValue({
      serviceId: 'svc-1',
      userId: 'user-1',
      role: 'MEMBER',
    });
    const { ws, messages } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'user-1',
      orgId: 'org-1',
      orgRole: 'MEMBER',
      isPlatformAdmin: false,
    });

    expect(messages.some((m) => m.includes('Forbidden'))).toBe(false);
    expect(terminalSessionRepository.create).toHaveBeenCalled();
  });

  it('denies org MEMBER without per-service membership', async () => {
    mockServiceRepo.findUnique.mockResolvedValue(baseService);
    mockOrgMemberRepo.findUnique.mockResolvedValue({
      orgId: 'org-1',
      userId: 'user-1',
      role: 'MEMBER',
    });
    mockServiceMemberRepo.findUnique.mockResolvedValue(null);
    const { ws, messages } = createMockWs();

    await createTerminalSession(ws, 'svc-1', {
      userId: 'user-1',
      orgId: 'org-1',
      orgRole: 'MEMBER',
      isPlatformAdmin: false,
    });

    expect(messages.some((m) => m.includes('Forbidden'))).toBe(true);
    expect(terminalSessionRepository.create).not.toHaveBeenCalled();
  });
});
