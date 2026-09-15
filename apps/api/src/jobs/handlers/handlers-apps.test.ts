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

const appDeployMock = vi.hoisted(() => ({
  rollbackApp: vi.fn(),
  destroyPreview: vi.fn(),
  deployApp: vi.fn(),
  destroyApp: vi.fn(),
  postPreviewStatus: vi.fn(),
}));

vi.mock('../../services/apps/deploy.js', () => appDeployMock);

const configMock = vi.hoisted(() => ({
  getOrgDomain: vi.fn(),
}));
vi.mock('../../services/config.js', () => ({
  getConfigService: () => configMock,
  encryptAsync: vi.fn(),
  decryptAsync: vi.fn(),
  ConfigService: class {},
}));

const engineMock = vi.hoisted(() => ({
  destroy: vi.fn(),
}));
vi.mock('../../services/deploy-engine.js', () => ({
  getDeployEngine: () => engineMock,
}));

const signalMock = vi.hoisted(() => vi.fn());
vi.mock('../signals.js', () => ({
  getJobSignal: signalMock,
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { findUnique: vi.fn() },
}));

import { serviceRepository } from '../../repositories/service.js';
import { handleAppPreview } from './app-preview.js';
import { handleAppRollback } from './app-rollback.js';
import { handleDestroyService } from './destroy-service.js';

const services = serviceRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
  configMock.getOrgDomain.mockResolvedValue('previews.example.com');
});

describe('handleAppRollback', () => {
  it('delegates to the deploy service rollback', async () => {
    appDeployMock.rollbackApp.mockResolvedValue(undefined);
    await handleAppRollback(job({ jobId: 'j1', serviceId: 'svc-1234abcd' }));
    expect(appDeployMock.rollbackApp).toHaveBeenCalledWith(
      'svc-1234abcd',
      expect.objectContaining({ info: loggerMock.info })
    );
  });
});

describe('handleAppPreview', () => {
  it('cleanup action destroys the preview', async () => {
    await handleAppPreview(job({ jobId: 'j1', serviceId: 'svc-1', pr: 7, action: 'cleanup' }));
    expect(appDeployMock.destroyPreview).toHaveBeenCalledWith('svc-1', '7', expect.anything());
    expect(appDeployMock.deployApp).not.toHaveBeenCalled();
  });

  it('deploys with the derived hostname and reports status transitions', async () => {
    services.findUnique.mockResolvedValue({ id: 'svc-1234abcd', orgId: 'org-1' });
    appDeployMock.deployApp.mockResolvedValue(undefined);

    await handleAppPreview(
      job({
        jobId: 'j1',
        serviceId: 'svc-1234abcd',
        pr: 42,
        refspec: 'pull/42/head',
        sha: 'abc',
        action: 'deploy',
        provider: 'github',
      })
    );

    const hostname = 'pr-42-app-1234abcd.previews.example.com';
    expect(appDeployMock.postPreviewStatus).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      'github',
      'abc',
      'pending',
      hostname,
      expect.anything()
    );
    expect(appDeployMock.deployApp).toHaveBeenCalledWith('svc-1234abcd', expect.anything(), {
      refspec: 'pull/42/head',
      refBranch: 'pr-42',
      suffix: '-pr42',
      hostname,
      freshPort: true,
      jobId: 'j1',
    });
    expect(appDeployMock.postPreviewStatus).toHaveBeenLastCalledWith(
      expect.anything(),
      'github',
      'abc',
      'success',
      hostname,
      expect.anything()
    );
  });

  it('reports failure and rethrows when the deploy errors', async () => {
    services.findUnique.mockResolvedValue({ id: 'svc-1234abcd', orgId: 'org-1' });
    appDeployMock.deployApp.mockRejectedValue(new Error('build failed'));

    await expect(
      handleAppPreview(
        job({ jobId: 'j1', serviceId: 'svc-1234abcd', pr: 3, action: 'deploy', provider: null })
      )
    ).rejects.toThrow(/build failed/);

    expect(appDeployMock.postPreviewStatus).toHaveBeenLastCalledWith(
      expect.anything(),
      null,
      undefined,
      'failure',
      'pr-3-app-1234abcd.previews.example.com',
      expect.anything(),
      'build failed'
    );
  });

  it('throws when the service does not exist', async () => {
    services.findUnique.mockResolvedValue(null);
    await expect(
      handleAppPreview(job({ jobId: 'j1', serviceId: 'svc-9', pr: 1, action: 'deploy' }))
    ).rejects.toThrow(/Service not found/);
  });
});

describe('handleDestroyService', () => {
  it('throws for unknown services', async () => {
    services.findUnique.mockResolvedValue(null);
    await expect(handleDestroyService(job({ jobId: 'j1', serviceId: 'svc-9' }))).rejects.toThrow(
      /Service not found/
    );
  });

  it('routes app services to the container destroy path', async () => {
    services.findUnique.mockResolvedValue({ id: 'svc-1', name: 'web', catalogSlug: 'app' });
    appDeployMock.destroyApp.mockResolvedValue(undefined);

    await handleDestroyService(job({ jobId: 'j1', serviceId: 'svc-1' }));

    expect(appDeployMock.destroyApp).toHaveBeenCalledWith('svc-1', expect.anything());
    expect(engineMock.destroy).not.toHaveBeenCalled();
  });

  it('delegates VM services to the deploy engine with the abort signal', async () => {
    const service = {
      id: 'svc-2',
      name: 'db',
      catalogSlug: 'postgres',
      server: { provider: { type: 'PROXMOX' } },
    };
    services.findUnique.mockResolvedValue(service);
    const signal = new AbortController().signal;
    signalMock.mockReturnValue(signal);

    await handleDestroyService(job({ jobId: 'j1', serviceId: 'svc-2' }));

    expect(engineMock.destroy).toHaveBeenCalledWith(
      service,
      service.server.provider,
      expect.anything(),
      signal
    );
  });
});
