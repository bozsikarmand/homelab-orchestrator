import { describe, it, expect, vi, beforeEach } from 'vitest';

type ExecCb = (e: Error | null, r?: unknown) => void;

vi.hoisted(() => {
  process.env.SERVICES_DIR = '/fixtures/services';
});

vi.mock('child_process', () => ({ execFile: vi.fn() }));

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
}));

vi.mock('../../lib/prisma.js', () => ({
  prisma: { $transaction: vi.fn() },
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { update: vi.fn().mockResolvedValue({}) },
}));

vi.mock('../../repositories/containerHostPort.js', () => ({
  containerHostPortRepository: { deleteMany: vi.fn().mockResolvedValue({ count: 1 }) },
}));

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('./ssh.js', () => ({
  buildSshArgs: vi.fn().mockReturnValue(['-o', 'BatchMode=yes']),
  resolveProviderKeyPath: vi.fn().mockResolvedValue('/tmp/provider-key'),
  sshExec: vi.fn(),
  PROVIDER_KEY_PATH: '/run/secrets/ssh_key',
}));

vi.mock('./utils.js', () => ({
  getServicePort: vi.fn().mockReturnValue(3000),
}));

import { execFile } from 'child_process';
import { readFile } from 'fs/promises';
import { prisma } from '../../lib/prisma.js';
import { serviceRepository } from '../../repositories/service.js';
import { containerHostPortRepository } from '../../repositories/containerHostPort.js';
import { getConfigService } from '../config.js';
import { deployContainer, destroyContainer } from './container.js';

const execMock = execFile as unknown as ReturnType<typeof vi.fn>;
const txMock = {
  containerHost: {
    findUnique: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
  },
  containerHostPort: { create: vi.fn().mockResolvedValue({}) },
};
const transactionMock = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;

const COMPOSE = `
services:
  app:
    image: nginx:alpine
`;

const logger = {
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
  log: vi.fn().mockResolvedValue(undefined),
} as any;

const service = { id: 'svc-42', orgId: 'org-1', config: {} } as any;
const definition = {
  slug: 'test-svc',
  name: 'Test',
  variables: [],
  ports: [{ port: 8080 }],
} as any;
const containerHost = {
  id: 'host-1',
  name: 'host-a',
  ipAddress: '10.0.0.30',
  portRangeStart: 20000,
  portRangeEnd: 20010,
} as any;
const provider = { type: 'PROXMOX', credentials: { sshJumpHost: 'root@192.168.1.156' } } as any;

function hostWithPorts(ports: number[]) {
  txMock.containerHost.findUnique.mockResolvedValue({
    ...containerHost,
    ports: ports.map((port) => ({ port })),
  });
}

function sshCommands() {
  return execMock.mock.calls
    .filter((c) => c[0] === 'ssh')
    .map((c) => c[1][c[1].length - 1] as string);
}

beforeEach(() => {
  vi.clearAllMocks();
  execMock.mockImplementation((_c: string, _a: string[], _o: unknown, cb: ExecCb) =>
    cb(null, { stdout: '', stderr: '' })
  );
  readFileMockReset();
  transactionMock.mockImplementation(async (cb: (tx: unknown) => unknown) => cb(txMock));
  (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
    getOrgDomain: vi.fn().mockResolvedValue('armands.dev'),
  });
});

function readFileMockReset() {
  (readFile as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(COMPOSE);
}

describe('deployContainer', () => {
  it('allocates the first free port and uploads the artifacts', async () => {
    hostWithPorts([20000, 20001]);
    const result = await deployContainer(service, definition, containerHost, provider, logger);

    expect(txMock.containerHostPort.create).toHaveBeenCalledWith({
      data: { containerHostId: 'host-1', port: 20002, serviceId: 'svc-42' },
    });
    expect(result.hostPort).toBe(20002);

    const cmds = sshCommands();
    expect(cmds[0]).toBe('mkdir -p /opt/services/svc-42');
    expect(cmds[1]).toContain('podman-compose.yml');
    expect(cmds[2]).toContain('/opt/services/svc-42/.env');
    expect(cmds[3]).toBe('cd /opt/services/svc-42 && podman compose up -d');
  });

  it('records the deployment on the service', async () => {
    hostWithPorts([]);
    await deployContainer(service, definition, containerHost, provider, logger);
    expect(serviceRepository.update).toHaveBeenCalledWith({
      where: { id: 'svc-42' },
      data: expect.objectContaining({
        containerHostId: 'host-1',
        hostPort: 20000,
        ipAddress: '10.0.0.30',
      }),
    });
  });

  it('runs the tcp health check when defined', async () => {
    hostWithPorts([]);
    const def = { ...definition, healthCheck: { type: 'tcp', port: 8080, interval: 30 } };
    await deployContainer(service, def, containerHost, provider, logger);
    expect(sshCommands().some((c) => c.includes('nc -z localhost 8080'))).toBe(true);
  });

  it('throws when the host runs out of free ports', async () => {
    hostWithPorts(Array.from({ length: 11 }, (_, i) => 20000 + i));
    await expect(
      deployContainer(service, definition, containerHost, provider, logger)
    ).rejects.toThrow(/No free port/);
  });

  it('throws when the host record is missing', async () => {
    txMock.containerHost.findUnique.mockResolvedValue(null);
    await expect(
      deployContainer(service, definition, containerHost, provider, logger)
    ).rejects.toThrow(/Container host not found/);
  });
});

describe('destroyContainer', () => {
  it('stops the container, removes the directory and frees the port', async () => {
    await destroyContainer(service, containerHost, provider, logger);
    const cmds = sshCommands();
    expect(cmds[0]).toBe('cd /opt/services/svc-42 && podman compose down');
    expect(cmds[1]).toBe('rm -rf /opt/services/svc-42');
    expect(containerHostPortRepository.deleteMany).toHaveBeenCalledWith({
      where: { containerHostId: 'host-1', serviceId: 'svc-42' },
    });
  });

  it('continues cleanup when compose down or rm fail', async () => {
    execMock.mockImplementation((_c: string, _a: string[], _o: unknown, cb: ExecCb) =>
      cb(new Error('ssh down'))
    );
    await destroyContainer(service, containerHost, provider, logger);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('may be already stopped'));
    expect(containerHostPortRepository.deleteMany).toHaveBeenCalled();
  });
});
