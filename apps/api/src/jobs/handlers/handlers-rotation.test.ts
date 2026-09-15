import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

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

vi.mock('../../repositories/backupTarget.js', () => ({
  backupTargetRepository: repoMockH(['findUnique']),
}));
vi.mock('../../repositories/job.js', () => ({ jobRepository: repoMockH(['update']) }));
vi.mock('../../repositories/service.js', () => ({
  serviceRepository: repoMockH(['findUnique']),
}));

const rotationMock = vi.hoisted(() => ({
  rotateOpenBaoRootToken: vi.fn(),
  rotateKvSecret: vi.fn(),
  rotateOpenBaoServiceToken: vi.fn(),
  rotateDatabaseRoot: vi.fn(),
}));

vi.mock('../../services/secret-rotation.js', () => ({
  getSecretRotationService: () => rotationMock,
}));

const execFileMock = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ execFile: execFileMock }));

import { backupTargetRepository } from '../../repositories/backupTarget.js';
import { jobRepository } from '../../repositories/job.js';
import { serviceRepository } from '../../repositories/service.js';
import { handleBackupReplication } from './backup-replication.js';
import { handleDbMigration } from './db-migration.js';
import { handleRotateCredentials } from './rotate-credentials.js';

const targets = backupTargetRepository as any;
const jobs = jobRepository as any;
const services = serviceRepository as any;

const job = (data: Record<string, unknown>): any => ({ data });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.RESTIC_PASSWORD = 'pw';
});

afterEach(() => {
  delete process.env.RESTIC_PASSWORD;
});

describe('handleBackupReplication', () => {
  it('copies between local and S3 repos with the right env', async () => {
    targets.findUnique
      .mockResolvedValueOnce({ type: 'LOCAL', config: { path: '/data/backups/local' } })
      .mockResolvedValueOnce({
        type: 'S3',
        config: {
          endpoint: 'https://s3.example',
          bucket: 'backups',
          accessKeyId: 'AK',
          secretAccessKey: 'SK',
        },
      });
    execFileMock.mockImplementation(
      (_c: string, _a: string[], _o: unknown, cb: (e: Error | null, v?: unknown) => void) =>
        cb(null, { stdout: 'snapshot copied', stderr: '' })
    );

    await handleBackupReplication(
      job({ jobId: 'j1', sourceTargetId: 't-src', destinationTargetId: 't-dst' })
    );

    const [, args, opts] = execFileMock.mock.calls[0];
    expect(args).toEqual(['copy']);
    expect(opts.env.RESTIC_REPOSITORY).toBe('s3:https://s3.example/backups');
    expect(opts.env.RESTIC_REPOSITORY2).toBe('/data/backups/local');
    expect(opts.env.AWS_ACCESS_KEY_ID).toBe('AK');
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });

  it('fails the job for missing targets or password without throwing', async () => {
    targets.findUnique.mockResolvedValue(null);
    await handleBackupReplication(
      job({ jobId: 'j1', sourceTargetId: 'x', destinationTargetId: 'y' })
    );
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    );

    delete process.env.RESTIC_PASSWORD;
    targets.findUnique
      .mockResolvedValueOnce({ type: 'LOCAL', config: {} })
      .mockResolvedValueOnce({ type: 'LOCAL', config: {} });
    await handleBackupReplication(
      job({ jobId: 'j1', sourceTargetId: 'a', destinationTargetId: 'b' })
    );
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          error: expect.stringContaining('RESTIC_PASSWORD'),
        }),
      })
    );
  });
});

describe('handleDbMigration', () => {
  function primeExec(stdout = '') {
    execFileMock.mockImplementation(
      (
        _c: string,
        _a: string[],
        oOrCb: unknown,
        maybeCb?: (e: Error | null, v?: unknown) => void
      ) => {
        const cb = (typeof oOrCb === 'function' ? oOrCb : maybeCb) as (
          e: Error | null,
          v?: unknown
        ) => void;
        cb(null, { stdout, stderr: '' });
      }
    );
  }

  it('fails when the service or server IP is missing', async () => {
    services.findUnique.mockResolvedValueOnce(null);
    await handleDbMigration(job({ jobId: 'j1', serviceId: 'svc-9', command: 'migrate' }));
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) })
    );

    services.findUnique.mockResolvedValueOnce({ id: 'svc-1', server: null });
    await handleDbMigration(job({ jobId: 'j1', serviceId: 'svc-1', command: 'migrate' }));
    expect(jobs.update.mock.calls.filter((c: any[]) => c[0].data.status === 'FAILED')).toHaveLength(
      2
    );
  });

  it('runs the migration over SSH and completes', async () => {
    services.findUnique.mockResolvedValue({
      id: 'svc-1',
      catalogSlug: 'nexus',
      server: { ipAddress: '10.0.0.5' },
    });
    primeExec('migration output');

    await handleDbMigration(job({ jobId: 'j1', serviceId: 'svc-1', command: 'migrate deploy' }));

    const [cmd, args] = execFileMock.mock.calls[0];
    expect(cmd).toBe('ssh');
    expect(args[args.length - 1]).toContain('cd /opt/nexus');
    expect(args[args.length - 1]).toContain('npx prisma migrate deploy');
    expect(loggerMock.info).toHaveBeenCalledWith('migration output');
    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'COMPLETED', progress: 100 }),
      })
    );
  });

  it('marks the job failed on SSH errors', async () => {
    services.findUnique.mockResolvedValue({
      id: 'svc-1',
      catalogSlug: 'nexus',
      server: { ipAddress: '10.0.0.5' },
    });
    execFileMock.mockImplementation(
      (
        _c: string,
        _a: string[],
        oOrCb: unknown,
        maybeCb?: (e: Error | null, v?: unknown) => void
      ) => {
        const cb = (typeof oOrCb === 'function' ? oOrCb : maybeCb) as (
          e: Error | null,
          v?: unknown
        ) => void;
        cb(new Error('host unreachable'));
      }
    );

    await handleDbMigration(job({ jobId: 'j1', serviceId: 'svc-1', command: 'migrate' }));

    expect(jobs.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED', error: 'host unreachable' }),
      })
    );
  });
});

describe('handleRotateCredentials', () => {
  it('rotates the OpenBao root token directly', async () => {
    rotationMock.rotateOpenBaoRootToken.mockResolvedValue({ newTokenPrefix: 'hvb.****' });

    await handleRotateCredentials(job({ jobId: 'j1', rotationType: 'openbao-root' }));

    expect(rotationMock.rotateOpenBaoRootToken).toHaveBeenCalled();
    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringContaining('hvb.****'));
  });

  it('validates kv-secret payloads', async () => {
    await expect(
      handleRotateCredentials(job({ jobId: 'j1', rotationType: 'kv-secret', path: 'a' }))
    ).rejects.toThrow(/requires "path" and "key"/);

    await expect(
      handleRotateCredentials(job({ jobId: 'j1', rotationType: 'kv-secret', path: 'a', key: 'b' }))
    ).rejects.toThrow(/requires "newValue"/);
  });

  it('rotates kv secrets with VM targets', async () => {
    rotationMock.rotateKvSecret.mockResolvedValue(undefined);
    const vmTargets = [{ ipAddress: '10.0.0.9', refreshScript: '/x.sh', serviceName: 'playit' }];

    await handleRotateCredentials(
      job({
        jobId: 'j1',
        rotationType: 'kv-secret',
        path: 'playit/minecraft',
        key: 'secret_key',
        newValue: 'new',
        jumpHost: 'jump',
        vmTargets,
      })
    );

    expect(rotationMock.rotateKvSecret).toHaveBeenCalledWith({
      path: 'playit/minecraft',
      key: 'secret_key',
      newValue: 'new',
      jumpHost: 'jump',
      vmTargets,
    });
  });

  it('validates service-token payloads and fills default token paths', async () => {
    await expect(
      handleRotateCredentials(
        job({ jobId: 'j1', rotationType: 'openbao-service-token', policyName: 'p' })
      )
    ).rejects.toThrow(/policyName.*displayName/);

    await expect(
      handleRotateCredentials(
        job({
          jobId: 'j1',
          rotationType: 'openbao-service-token',
          policyName: 'p',
          displayName: 'd',
          vmTargets: [],
        })
      )
    ).rejects.toThrow(/at least one VM target/);

    rotationMock.rotateOpenBaoServiceToken.mockResolvedValue({ newTokenPrefix: 'tok****' });
    await handleRotateCredentials(
      job({
        jobId: 'j1',
        rotationType: 'openbao-service-token',
        policyName: 'p',
        displayName: 'd',
        ttl: '1h',
        tokenFilePath: '/etc/token',
        vmTargets: [{ ipAddress: '10.0.0.9', refreshScript: '/x.sh', serviceName: 'svc' }],
      })
    );

    expect(rotationMock.rotateOpenBaoServiceToken).toHaveBeenCalledWith(
      expect.objectContaining({
        policyName: 'p',
        ttl: '1h',
        vmTargets: [
          expect.objectContaining({ ipAddress: '10.0.0.9', tokenFilePath: '/etc/token' }),
        ],
      })
    );
  });

  it('rotates database root credentials for a service', async () => {
    await expect(handleRotateCredentials(job({ jobId: 'j1' }))).rejects.toThrow(/serviceId/);

    services.findUnique.mockResolvedValueOnce(null);
    await expect(handleRotateCredentials(job({ jobId: 'j1', serviceId: 'svc-9' }))).rejects.toThrow(
      /Service not found/
    );

    services.findUnique.mockResolvedValue({ id: 'svc-1', name: 'db' });
    rotationMock.rotateDatabaseRoot.mockResolvedValue(undefined);
    await handleRotateCredentials(job({ jobId: 'j1', serviceId: 'svc-1' }));

    expect(rotationMock.rotateDatabaseRoot).toHaveBeenCalledWith('svc-1');
    expect(loggerMock.progress).toHaveBeenLastCalledWith(100);
  });
});
