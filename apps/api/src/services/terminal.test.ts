import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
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
import { terminalSessionRepository } from '../repositories/terminalSession.js';
import { createTerminalSession, closeAllSessions } from './terminal.js';

const mockServiceRepo = serviceRepository as unknown as {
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
