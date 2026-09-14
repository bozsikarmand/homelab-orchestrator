import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => {
  process.env.SERVICES_DIR = '/fixtures/services';
});

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
}));

vi.mock('../config.js', () => ({
  getConfigService: vi.fn(),
}));

vi.mock('./utils.js', () => ({
  getServicePort: vi.fn().mockReturnValue(8080),
}));

import { readFile } from 'fs/promises';
import { parse as parseYaml } from 'yaml';
import { getConfigService } from '../config.js';
import { getServicePort } from './utils.js';
import { buildContainerArtifacts } from './container.js';

const readFileMock = readFile as unknown as ReturnType<typeof vi.fn>;
const getConfigServiceMock = getConfigService as unknown as ReturnType<typeof vi.fn>;

const COMPOSE = `
services:
  app:
    image: nginx:alpine
    volumes:
      - /app-data:/data
      - ./local-dir:/local
      - named_volume:/named
      - source: /obj-src
        target: /obj-tgt
    environment:
      - APP_MODE=prod
      - SERVICE_PASSWORD_ADMIN
      - SERVICE_USER_DBA
    ports:
      - "80:80"
`;

const definition = {
  slug: 'test-svc',
  name: 'Test',
  variables: [{ name: 'app_mode' }, { name: 'empty_var' }, { name: 'unset_var' }],
  ports: [{ port: 3000 }],
} as any;

const service = { id: 'svc-42', orgId: 'org-1' } as any;

beforeEach(() => {
  vi.clearAllMocks();
  readFileMock.mockResolvedValue(COMPOSE);
  getConfigServiceMock.mockReturnValue({
    getOrgDomain: vi.fn().mockResolvedValue('armands.dev'),
  });
});

describe('buildContainerArtifacts', () => {
  it('throws when the service has no compose.yaml', async () => {
    readFileMock.mockRejectedValue(new Error('ENOENT'));
    await expect(buildContainerArtifacts(definition, {}, service, 21000)).rejects.toThrow(
      /compose.yaml not found/
    );
  });

  it('throws when compose.yaml defines no services', async () => {
    readFileMock.mockResolvedValue('services: {}\n');
    await expect(buildContainerArtifacts(definition, {}, service, 21000)).rejects.toThrow(
      /No services defined/
    );
  });

  it('rewrites host paths into the per-service work dir, keeping named volumes', async () => {
    const { composeYaml } = await buildContainerArtifacts(definition, {}, service, 21000);
    const rendered = parseYaml(composeYaml) as {
      services: { app: { volumes: Array<string | { source: string; target: string }> } };
    };
    const volumes = rendered.services.app.volumes;
    expect(volumes[0]).toBe('/opt/services/svc-42/app-data:/data');
    expect(volumes[1]).toBe('/opt/services/svc-42/local-dir:/local');
    expect(volumes[2]).toBe('named_volume:/named');
    expect(volumes[3]).toEqual({ source: '/opt/services/svc-42/obj-src', target: '/obj-tgt' });
  });

  it('exposes the main service on the allocated host port', async () => {
    const { composeYaml } = await buildContainerArtifacts(definition, {}, service, 21000);
    expect(composeYaml).toContain('21000:3000');
    expect(getServicePort).not.toHaveBeenCalled(); // definition.ports wins
  });

  it('falls back to the catalog port when the definition has none', async () => {
    const def = { ...definition, ports: [] };
    await buildContainerArtifacts(def, {}, service, 21000);
    expect(getServicePort).toHaveBeenCalledWith('test-svc');
  });

  it('builds the env from config, skipping empty values', async () => {
    const { envContent } = await buildContainerArtifacts(
      definition,
      { app_mode: 'prod', empty_var: '', unset_var: null },
      service,
      21000
    );
    expect(envContent).toContain('HOST_PORT=21000');
    expect(envContent).toContain('app_mode=prod');
    expect(envContent).not.toContain('empty_var=');
    expect(envContent).not.toContain('unset_var=');
  });

  it('derives the SERVICE_FQDN from the org domain', async () => {
    const { envContent } = await buildContainerArtifacts(definition, {}, service, 21000);
    expect(envContent).toContain('SERVICE_FQDN_APP=https://test-svc.armands.dev');
  });

  it('prefers a custom hostname and tolerates a missing org domain', async () => {
    const { envContent } = await buildContainerArtifacts(
      definition,
      { hostname: 'custom.x.dev' },
      service,
      21000
    );
    expect(envContent).toContain('SERVICE_FQDN_APP=https://custom.x.dev');

    getConfigServiceMock.mockReturnValue({ getOrgDomain: vi.fn().mockResolvedValue(null) });
    const fallback = await buildContainerArtifacts(definition, {}, service, 21000);
    expect(fallback.envContent).toContain('SERVICE_FQDN_APP=https://test-svc.localhost');
  });

  it('generates SERVICE_PASSWORD_* placeholders referenced by the compose', async () => {
    const { envContent } = await buildContainerArtifacts(definition, {}, service, 21000);
    const line = envContent.split('\n').find((l) => l.startsWith('SERVICE_PASSWORD_ADMIN='));
    expect(line).toBeDefined();
    expect(line!.split('=')[1]).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });

  it('derives SERVICE_USER_* names and always generates passwords for compose references', async () => {
    const { envContent } = await buildContainerArtifacts(definition, {}, service, 21000);
    expect(envContent).toContain('SERVICE_USER_DBA=dba');
    expect(envContent).toMatch(/SERVICE_PASSWORD_ADMIN=[A-Za-z0-9_-]{32}/);
  });
});
