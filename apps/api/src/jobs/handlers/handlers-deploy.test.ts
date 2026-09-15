import { vi, describe, it, expect, beforeEach } from 'vitest';

const loggerMock = vi.hoisted(() => ({
  info: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
  progress: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../log.js', () => ({
  JobLogger: class {
    info = loggerMock.info;
    warn = loggerMock.warn;
    error = loggerMock.error;
    progress = loggerMock.progress;
  },
}));

const repoMockH = vi.hoisted(
  () => (methods: string[]) => Object.fromEntries(methods.map((m) => [m, vi.fn()]))
);

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findUnique', 'findMany', 'update']),
}));

const catalogMock = vi.hoisted(() => ({ getServiceDefinition: vi.fn() }));
vi.mock('../../services/catalog.js', () => catalogMock);

const engineMock = vi.hoisted(() => ({ deploy: vi.fn() }));
vi.mock('../../services/deploy-engine.js', () => ({ getDeployEngine: () => engineMock }));

const appDeployMock = vi.hoisted(() => ({ deployApp: vi.fn() }));
vi.mock('../../services/apps/deploy.js', () => appDeployMock);

const apexLifecycleMock = vi.hoisted(() => ({
  updateComponent: vi.fn(),
  createWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
}));
vi.mock('../../services/apex/lifecycle.js', () => apexLifecycleMock);

const apexGitMock = vi.hoisted(() => ({ exportToGit: vi.fn(), importFromGit: vi.fn() }));
vi.mock('../../services/apex/git.js', () => apexGitMock);

const apexLogsMock = vi.hoisted(() => ({ collectApexLogs: vi.fn() }));
vi.mock('../../services/apex/logs.js', () => apexLogsMock);

const signalMock = vi.hoisted(() => vi.fn());
vi.mock('../signals.js', () => ({ getJobSignal: signalMock }));

import { serviceRepository } from '../../repositories/service.js';
import { getServiceDefinition } from '../../services/catalog.js';
import { handleApexGitSync } from './apex-git-sync.js';
import { handleApexLogsCollect } from './apex-logs-collect.js';
import { handleApexUpdate } from './apex-update.js';
import { handleApexWorkspace } from './apex-workspace.js';
import { handleDeployService } from './deploy-service.js';

const services = serviceRepository as any;
const getDef = getServiceDefinition as unknown as ReturnType<typeof vi.fn>;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('handleDeployService', () => {
  const service = {
    id: 'svc-1',
    name: 'db',
    catalogSlug: 'postgres',
    dependsOn: [],
    server: { name: 'pve', provider: { type: 'PROXMOX' } },
  };

  it('validates the service, catalog slug and definition', async () => {
    services.findUnique.mockResolvedValueOnce(null);
    await expect(handleDeployService(job({ jobId: 'j1', serviceId: 'svc-9' }))).rejects.toThrow(
      /Service not found/
    );

    services.findUnique.mockResolvedValueOnce({ ...service, catalogSlug: null });
    await expect(handleDeployService(job({ jobId: 'j1', serviceId: 'svc-1' }))).rejects.toThrow(
      /Missing catalogSlug/
    );

    services.findUnique.mockResolvedValue(service);
    getDef.mockResolvedValue(null);
    await expect(handleDeployService(job({ jobId: 'j1', serviceId: 'svc-1' }))).rejects.toThrow(
      /definition not found/
    );
  });

  it('refuses to deploy when dependencies are not running', async () => {
    services.findUnique.mockResolvedValue({ ...service, dependsOn: ['svc-db'] });
    services.findMany.mockResolvedValue([{ id: 'svc-db', name: 'db', status: 'STOPPED' }]);
    getDef.mockResolvedValue({ name: 'App' });

    await expect(handleDeployService(job({ jobId: 'j1', serviceId: 'svc-1' }))).rejects.toThrow(
      /dependencies not running: db \(STOPPED\)/
    );
    expect(engineMock.deploy).not.toHaveBeenCalled();
  });

  it('deploys VM services through the engine and marks them running', async () => {
    services.findUnique.mockResolvedValue(service);
    services.findMany.mockResolvedValue([]);
    getDef.mockResolvedValue({ name: 'PostgreSQL' });
    const signal = new AbortController().signal;
    signalMock.mockReturnValue(signal);
    engineMock.deploy.mockResolvedValue(undefined);

    await handleDeployService(job({ jobId: 'j1', serviceId: 'svc-1' }));

    expect(engineMock.deploy).toHaveBeenCalledWith(
      service,
      { name: 'PostgreSQL' },
      service.server.provider,
      expect.anything(),
      signal
    );
    expect(services.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { status: 'RUNNING' },
    });
  });

  it('routes app services to the container deploy path', async () => {
    services.findUnique.mockResolvedValue({ ...service, catalogSlug: 'app' });
    services.findMany.mockResolvedValue([]);
    getDef.mockResolvedValue({ name: 'App' });
    appDeployMock.deployApp.mockResolvedValue(undefined);

    await handleDeployService(job({ jobId: 'j1', serviceId: 'svc-1', catalogSlug: 'app' }));

    expect(appDeployMock.deployApp).toHaveBeenCalledWith('svc-1', expect.anything());
    expect(engineMock.deploy).not.toHaveBeenCalled();
    expect(services.update).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { status: 'RUNNING' },
    });
  });
});

describe('APEX delegating handlers', () => {
  it('handleApexUpdate delegates with preBackup', async () => {
    apexLifecycleMock.updateComponent.mockResolvedValue(undefined);

    await handleApexUpdate(
      job({
        jobId: 'j1',
        serviceId: 'svc-apex',
        component: 'ords',
        targetVersion: '24.1',
        preBackup: true,
      })
    );

    expect(apexLifecycleMock.updateComponent).toHaveBeenCalledWith('svc-apex', 'ords', '24.1', {
      preBackup: true,
    });
    expect(loggerMock.progress).toHaveBeenLastCalledWith(100);
  });

  it('handleApexUpdate logs and rethrows failures', async () => {
    apexLifecycleMock.updateComponent.mockRejectedValue(new Error('version not found'));

    await expect(
      handleApexUpdate(
        job({ jobId: 'j1', serviceId: 'svc-apex', component: 'db', targetVersion: '19c' })
      )
    ).rejects.toThrow(/version not found/);
    expect(loggerMock.error).toHaveBeenCalledWith(expect.stringContaining('APEX update failed'));
  });

  it('handleApexWorkspace routes create/delete', async () => {
    apexLifecycleMock.createWorkspace.mockResolvedValue(undefined);
    apexLifecycleMock.deleteWorkspace.mockResolvedValue(undefined);

    await handleApexWorkspace(
      job({
        jobId: 'j1',
        serviceId: 'svc-apex',
        action: 'create',
        workspaceName: 'DEV',
        devUsername: 'dev1',
      })
    );
    expect(apexLifecycleMock.createWorkspace).toHaveBeenCalledWith('svc-apex', 'DEV', {
      devUsername: 'dev1',
      devPassword: undefined,
      devEmail: undefined,
    });

    await handleApexWorkspace(
      job({ jobId: 'j1', serviceId: 'svc-apex', action: 'delete', workspaceName: 'OLD' })
    );
    expect(apexLifecycleMock.deleteWorkspace).toHaveBeenCalledWith('svc-apex', 'OLD');
  });

  it('handleApexGitSync routes export/import', async () => {
    apexGitMock.exportToGit.mockResolvedValue(undefined);
    apexGitMock.importFromGit.mockResolvedValue(undefined);

    await handleApexGitSync(
      job({
        jobId: 'j1',
        serviceId: 'svc-apex',
        direction: 'export',
        workspace: 'DEV',
        appIds: [100, 101],
        branch: 'main',
        message: 'export',
      })
    );
    expect(apexGitMock.exportToGit).toHaveBeenCalledWith('svc-apex', {
      workspace: 'DEV',
      appIds: [100, 101],
      branch: 'main',
      message: 'export',
      direction: 'export',
    });

    await handleApexGitSync(
      job({ jobId: 'j1', serviceId: 'svc-apex', direction: 'import', branch: 'dev' })
    );
    expect(apexGitMock.importFromGit).toHaveBeenCalledWith(
      'svc-apex',
      expect.objectContaining({ direction: 'import' })
    );
  });

  it('handleApexLogsCollect delegates directly', async () => {
    apexLogsMock.collectApexLogs.mockResolvedValue(undefined);
    await handleApexLogsCollect(job({ jobId: 'j1' }));
    expect(apexLogsMock.collectApexLogs).toHaveBeenCalled();
  });
});
