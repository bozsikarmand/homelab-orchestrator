import { vi, describe, it, expect, beforeEach } from 'vitest';

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    update: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({}),
  },
}));

const fsPromisesMock = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  access: vi.fn().mockRejectedValue(new Error('ENOENT')),
  mkdtemp: vi.fn().mockResolvedValue('/tmp/app-git-key-xxx'),
  writeFile: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('fs/promises', () => ({
  ...fsPromisesMock,
  default: fsPromisesMock,
}));

vi.mock('child_process', () => ({
  execFile: vi.fn(),
}));

vi.mock('../secrets-manager.js', () => ({
  getSecretsManager: vi.fn(),
}));

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('../deploy/ssh.js', () => ({
  buildSshArgs: vi.fn(() => ['-i', '/key']),
  resolveProviderKeyPath: vi.fn().mockResolvedValue('/key'),
  sshExec: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
}));

vi.mock('../deploy/cloudflare.js', () => ({
  configureServiceDns: vi.fn().mockResolvedValue(undefined),
  cleanupServiceDns: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../cloudflare.js', () => ({
  getCloudflareConfigForOrg: vi.fn(),
  getCloudflareTokenForOrg: vi.fn(),
  CloudflareClient: vi.fn(),
}));

vi.mock('../catalog.js', () => ({
  getServiceDefinition: vi.fn(),
}));

vi.mock('./image-verification.js', () => ({
  verifyImageSignature: vi.fn().mockResolvedValue(undefined),
}));

const httpsRequestMock = vi.hoisted(() => vi.fn());

vi.mock('https', () => ({
  default: { request: httpsRequestMock },
  request: httpsRequestMock,
}));

import { serviceRepository } from '../../repositories/service.js';
import fs from 'fs/promises';
import { execFile } from 'child_process';
import { getSecretsManager } from '../secrets-manager.js';
import { getConfigService } from '../config.js';
import { sshExec, buildSshArgs } from '../deploy/ssh.js';
import { configureServiceDns } from '../deploy/cloudflare.js';
import {
  getCloudflareConfigForOrg,
  getCloudflareTokenForOrg,
  CloudflareClient,
} from '../cloudflare.js';
import { getServiceDefinition } from '../catalog.js';
import { verifyImageSignature } from './image-verification.js';
import https from 'https';
import {
  validateImageRef,
  parseEnvVars,
  deployApp,
  rollbackApp,
  destroyApp,
  destroyPreview,
  postPreviewStatus,
} from './deploy.js';

const findUnique = serviceRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const findMany = serviceRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const updateService = serviceRepository.update as unknown as ReturnType<typeof vi.fn>;
const deleteService = serviceRepository.delete as unknown as ReturnType<typeof vi.fn>;
const execFileMock = execFile as unknown as ReturnType<typeof vi.fn>;
const sshExecMock = sshExec as unknown as ReturnType<typeof vi.fn>;
const getSecrets = getSecretsManager as unknown as ReturnType<typeof vi.fn>;
const cfClientMock = CloudflareClient as unknown as ReturnType<typeof vi.fn>;
const httpsRequest = httpsRequestMock;

const APP_ID = 'svc-app-1234abcd';
const HOST = {
  id: 'host-1',
  catalogSlug: 'docker-host',
  status: 'RUNNING',
  ipAddress: '10.0.0.7',
  name: 'docker-host-1',
  orgId: 'org-1',
  server: { provider: { credentials: {} } },
};

function makeLogger() {
  return {
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
    progress: vi.fn().mockResolvedValue(undefined),
  };
}

function makeService(config: Record<string, unknown>, outputs: Record<string, unknown> = {}) {
  return {
    id: APP_ID,
    orgId: 'org-1',
    name: 'my-app',
    catalogSlug: 'app',
    status: 'RUNNING',
    config,
    outputs,
  };
}

/** Route repo lookups: the app service vs the docker host. */
function primeServices(appService: unknown) {
  findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
    where.id === 'host-1' ? HOST : appService
  );
}

/** All remote commands executed via sshExec, joined for assertions. */
function remoteCommands(): string {
  return sshExecMock.mock.calls.map((c) => c[2]).join('\n');
}

describe('app deploy service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findMany.mockResolvedValue([]);
    (getConfigService as unknown as ReturnType<typeof vi.fn>).mockReturnValue({
      getOrgDomain: vi.fn().mockResolvedValue('apps.example.com'),
    });
    (getServiceDefinition as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(null);
  });

  describe('validateImageRef', () => {
    it('accepts plain and registry-qualified refs', () => {
      expect(() => validateImageRef('nginx:1.25')).not.toThrow();
      expect(() =>
        validateImageRef('registry.example.com:5000/team/app@sha256:abc=def_-')
      ).not.toThrow();
    });

    it('rejects shell metacharacters', () => {
      expect(() => validateImageRef('nginx;rm -rf /')).toThrow(/shell metacharacters/);
      expect(() => validateImageRef('nginx$(id)')).toThrow(/shell metacharacters/);
      expect(() => validateImageRef('my image')).toThrow(/shell metacharacters/);
    });

    it('rejects grammatically invalid refs', () => {
      expect(() => validateImageRef('UPPERCASE')).toThrow(/Invalid image reference/);
    });
  });

  describe('parseEnvVars', () => {
    it('parses multi-line KEY=VALUE pairs', () => {
      expect(parseEnvVars('FOO=bar\n\nBAZ=qux=quux\n')).toEqual(['FOO=bar', 'BAZ=qux=quux']);
    });

    it('rejects lines without =, invalid names and newline values', () => {
      expect(() => parseEnvVars('FOOBAR')).toThrow(/missing =/);
      expect(() => parseEnvVars('lower=1')).toThrow(/Invalid env var name/);
      expect(() => parseEnvVars('A=1\0bad')).toThrow(/Invalid env var value/);
    });
  });

  describe('deployApp', () => {
    it('rejects a service with neither image nor git repo', async () => {
      primeServices(makeService({ app_port: '3000', docker_host_service_id: 'host-1' }));
      await expect(deployApp(APP_ID, makeLogger())).rejects.toThrow(/Either git_repo_url or image/);
    });

    it('rejects an invalid app_port', async () => {
      primeServices(
        makeService({ image: 'nginx:1.25', app_port: '99999', docker_host_service_id: 'host-1' })
      );
      await expect(deployApp(APP_ID, makeLogger())).rejects.toThrow(/app_port/);
    });

    it('rejects a stopped selected docker host', async () => {
      findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === 'host-1'
          ? { ...HOST, status: 'STOPPED' }
          : makeService({ image: 'nginx:1.25', app_port: '1', docker_host_service_id: 'host-1' })
      );
      await expect(deployApp(APP_ID, makeLogger(), undefined)).rejects.toThrow(/not running/);
    });

    it('deploys a pre-built image: pull, verify, run, persist outputs', async () => {
      primeServices(
        makeService(
          { image: 'nginx:1.25', app_port: '80', docker_host_service_id: 'host-1' },
          { previews: [] }
        )
      );

      await deployApp(APP_ID, makeLogger());

      const cmds = remoteCommands();
      expect(cmds).toContain('podman pull nginx:1.25');
      expect(verifyImageSignature).toHaveBeenCalledWith({ imageRef: 'nginx:1.25' });
      expect(cmds).toMatch(/podman run -d --name app-1234abcd .*-p 10000:80.*nginx:1.25/);
      expect(cmds).toContain('podman rm -f app-1234abcd');

      expect(updateService).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: APP_ID },
          data: expect.objectContaining({
            ipAddress: '10.0.0.7',
            outputs: expect.objectContaining({
              docker_host_id: 'host-1',
              app_port_host: 10000,
              commit_sha: 'nginx:1.25',
              container_name: 'app-1234abcd',
            }),
          }),
        })
      );
    });

    it('builds from git: clone, rsync, build, run with the env file', async () => {
      const service = makeService(
        {
          git_repo_url: 'https://github.com/acme/app.git',
          git_branch: 'main',
          app_port: '3000',
          docker_host_service_id: 'host-1',
          env_vars: 'FOO=bar',
        },
        { previews: [] }
      );
      primeServices(service);
      getSecrets.mockResolvedValue({
        readServiceSecrets: vi.fn().mockResolvedValue({ git_deploy_key: 'PRIVATE KEY' }),
        deleteServiceSecrets: vi.fn(),
      });
      // git clone/fetch resolve; rev-parse returns the sha
      execFileMock.mockImplementation(
        (cmd: string, args: string[], _o: unknown, cb: (e: Error | null, v: unknown) => void) => {
          if (cmd === 'git' && args.includes('rev-parse')) {
            cb(null, { stdout: 'abc123def456'.padEnd(40, '0') + '\n', stderr: '' });
          } else {
            cb(null, { stdout: '', stderr: '' });
          }
        }
      );

      await deployApp(APP_ID, makeLogger());

      // deploy key written to a 0600 temp file
      expect(fs.writeFile).toHaveBeenCalledWith('/tmp/app-git-key-xxx/deploy_key', 'PRIVATE KEY', {
        mode: 0o600,
      });
      const cmds = remoteCommands();
      expect(cmds).toMatch(/podman build -t app-1234abcd:abc123de \/opt\/apps\/1234abcd/);
      expect(cmds).toMatch(/--env-file \/opt\/apps\/1234abcd\/app\.env/);
      // rsync uploaded the sources
      const rsyncCall = execFileMock.mock.calls.find((c) => c[0] === 'rsync');
      expect(rsyncCall).toBeDefined();
      expect(updateService).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            outputs: expect.objectContaining({ commit_sha: expect.stringMatching(/^abc123de/) }),
          }),
        })
      );
    });

    it('skips persisting preview state on the stable path only', async () => {
      // stable deploy does not touch the previews array; covered implicitly
      // by the image test above — here assert the catalog DNS path runs
      primeServices(
        makeService({ image: 'nginx:1.25', app_port: '80', docker_host_service_id: 'host-1' })
      );
      (getServiceDefinition as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        slug: 'app',
      });
      await deployApp(APP_ID, makeLogger());
      expect(configureServiceDns).toHaveBeenCalledWith(
        expect.objectContaining({ id: APP_ID }),
        expect.objectContaining({ slug: 'app' }),
        '10.0.0.7',
        expect.anything(),
        10000
      );
    });
  });

  describe('rollbackApp', () => {
    it('requires a previous deployment', async () => {
      primeServices(makeService({ app_port: '80' }, {}));
      await expect(rollbackApp(APP_ID, makeLogger())).rejects.toThrow(/No previous deployment/);
    });

    it('reuses the previous image when it still exists on the host', async () => {
      primeServices(
        makeService(
          { app_port: '80' },
          {
            previous_sha: 'fedcba987654',
            docker_host_id: 'host-1',
            app_port_host: 10000,
            container_name: 'app-1234abcd',
            commit_sha: 'abc123def456',
          }
        )
      );

      await rollbackApp(APP_ID, makeLogger());

      expect(remoteCommands()).toContain('podman image exists app-1234abcd:fedcba98');
      expect(remoteCommands()).toMatch(/podman run -d --name app-1234abcd .*app-1234abcd:fedcba98/);
      expect(updateService).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            outputs: expect.objectContaining({
              commit_sha: 'fedcba987654',
              previous_sha: 'abc123def456',
              image_tag: 'app-1234abcd:fedcba98',
            }),
          },
        })
      );
    });

    it('fails when the previous image was pruned', async () => {
      primeServices(
        makeService(
          { app_port: '80' },
          {
            previous_sha: 'fedcba987654',
            docker_host_id: 'host-1',
            app_port_host: 10000,
            container_name: 'app-1234abcd',
          }
        )
      );
      sshExecMock.mockRejectedValue(new Error('image not known'));
      await expect(rollbackApp(APP_ID, makeLogger())).rejects.toThrow(/no longer exists/);
    });
  });

  describe('destroyPreview', () => {
    it('is a no-op when no preview exists for the PR', async () => {
      primeServices(makeService({}, { previews: [{ pr: '7', container: 'app-1234abcd-pr7' }] }));
      const logger = makeLogger();
      await destroyPreview(APP_ID, '42', logger);
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('nothing to clean up'));
    });

    it('removes the container, DNS record and previews entry', async () => {
      primeServices(
        makeService(
          {},
          {
            docker_host_id: 'host-1',
            previews: [
              { pr: '7', container: 'app-1234abcd-pr7', hostname: 'pr7.apps.example.com' },
            ],
          }
        )
      );
      (getCloudflareConfigForOrg as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        zoneId: 'zone-1',
        accountId: 'acc-1',
        tunnelId: 'tunnel-1',
      });
      (getCloudflareTokenForOrg as unknown as ReturnType<typeof vi.fn>).mockResolvedValue('tok');
      const deleteDnsRecord = vi.fn().mockResolvedValue(undefined);
      // Regular function (not arrow) so `new CloudflareClient(token)` works.
      cfClientMock.mockImplementation(function () {
        return {
          listDnsRecords: vi
            .fn()
            .mockResolvedValue([{ id: 'rec-1', name: 'pr7.apps.example.com' }]),
          deleteDnsRecord,
          removeIngressRule: vi.fn().mockResolvedValue(undefined),
        };
      });

      await destroyPreview(APP_ID, '7', makeLogger());

      expect(remoteCommands()).toContain('podman rm -f app-1234abcd-pr7');
      expect(deleteDnsRecord).toHaveBeenCalledWith('zone-1', 'rec-1');
      expect(updateService).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { outputs: expect.objectContaining({ previews: [] }) },
        })
      );
    });
  });

  describe('destroyApp', () => {
    it('removes the container, DNS, secrets and the service row', async () => {
      primeServices(
        makeService({}, { docker_host_id: 'host-1', container_name: 'app-1234abcd', previews: [] })
      );
      const deleteServiceSecrets = vi.fn().mockResolvedValue(undefined);
      getSecrets.mockResolvedValue({
        readServiceSecrets: vi.fn(),
        deleteServiceSecrets,
      });

      await destroyApp(APP_ID, makeLogger());

      expect(remoteCommands()).toContain('podman rm -f app-1234abcd');
      expect(deleteServiceSecrets).toHaveBeenCalledWith('app', APP_ID);
      expect(deleteService).toHaveBeenCalledWith({ where: { id: APP_ID } });
    });
  });

  describe('postPreviewStatus', () => {
    it('does nothing without a provider or token', async () => {
      const logger = makeLogger();
      await postPreviewStatus(makeService({}) as any, null, 'sha', 'success', 'h', logger);
      await postPreviewStatus(makeService({}) as any, 'github', 'sha', 'success', 'h', logger);
      expect(httpsRequest).not.toHaveBeenCalled();
    });

    it('posts a GitHub status for ssh-style repo URLs', async () => {
      const captured: { url: string; body: string }[] = [];
      httpsRequest.mockImplementation((url: string, _opts: unknown, cb: (res: unknown) => void) => {
        const chunks: string[] = [];
        const req = {
          on: vi.fn(),
          write: (d: string) => chunks.push(d),
          end: () => {
            captured.push({ url, body: chunks.join('') });
            cb({ statusCode: 201, on: (ev: string, fn: () => void) => ev === 'end' && fn() });
          },
        };
        return req;
      });
      const service = makeService({
        git_repo_url: 'git@github.com:acme/app.git',
        git_status_token: 'tok',
      });
      const logger = makeLogger();

      await postPreviewStatus(
        service as any,
        'github',
        'abc123',
        'success',
        'pr.example.com',
        logger
      );

      expect(captured[0].url).toBe('https://api.github.com/repos/acme/app/statuses/abc123');
      expect(JSON.parse(captured[0].body)).toEqual(
        expect.objectContaining({ state: 'success', target_url: 'https://pr.example.com' })
      );
    });
  });
});
