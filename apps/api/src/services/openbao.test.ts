import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { OpenBaoClient } from './openbao.js';

const fetchMock = vi.fn();

function jsonResponse(status: number, body: unknown): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

describe('OpenBaoClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const config = { url: 'http://bao:8200', token: 'tok' };

  it('writes service secrets through the KV v2 data endpoint', async () => {
    fetchMock.mockResolvedValue(jsonResponse(204, undefined));

    await new OpenBaoClient(config).writeServiceSecrets('app', 'svc-1', { key: 'val' });

    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('http://bao:8200/v1/secret/data/services/app/svc-1');
    expect(opts.method).toBe('POST');
    expect(opts.headers['X-Vault-Token']).toBe('tok');
    expect(JSON.parse(opts.body)).toEqual({ data: { key: 'val' } });
  });

  it('reads nested KV data and maps missing secrets to null', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { data: { a: '1' } } }));
    const client = new OpenBaoClient(config);
    await expect(client.readServiceSecrets('app', 'svc-1')).resolves.toEqual({ a: '1' });

    fetchMock.mockResolvedValue(jsonResponse(404, { errors: [] }));
    await expect(client.readServiceSecrets('app', 'missing')).resolves.toBeNull();
  });

  it('deletes service secrets via the metadata endpoint', async () => {
    fetchMock.mockResolvedValue(jsonResponse(204, undefined));

    await new OpenBaoClient(config).deleteServiceSecrets('app', 'svc-1');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://bao:8200/v1/secret/metadata/services/app/svc-1'
    );
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
  });

  it('request() surfaces non-OK responses with status and body', async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { errors: ['permission denied'] }));

    await expect(new OpenBaoClient(config).request('sys/mounts')).rejects.toThrow(
      /OpenBao GET sys\/mounts: 403/
    );
  });

  it('transit encrypts base64 plaintext and decrypts back', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { data: { ciphertext: 'vault:v1:abc' } }))
      .mockResolvedValueOnce(
        jsonResponse(200, { data: { plaintext: Buffer.from('hello', 'utf8').toString('base64') } })
      );

    const client = new OpenBaoClient(config);
    await expect(client.transitEncrypt('hello')).resolves.toBe('vault:v1:abc');
    await expect(client.transitDecrypt('vault:v1:abc')).resolves.toBe('hello');

    const [encUrl, encOpts] = fetchMock.mock.calls[0];
    expect(encUrl).toBe('http://bao:8200/v1/transit/encrypt/config-encryption');
    expect(JSON.parse(encOpts.body)).toEqual({ plaintext: 'aGVsbG8=' });
  });

  it('healthCheck treats standby codes as healthy and errors as unhealthy', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { version: '2.0.0' }));
    await expect(new OpenBaoClient(config).healthCheck()).resolves.toEqual({
      healthy: true,
      version: '2.0.0',
    });

    fetchMock.mockResolvedValue(jsonResponse(429, {}));
    await expect(new OpenBaoClient(config).healthCheck()).resolves.toEqual({ healthy: true });

    fetchMock.mockResolvedValue(jsonResponse(500, {}));
    await expect(new OpenBaoClient(config).healthCheck()).resolves.toEqual({
      healthy: false,
      error: 'HTTP 500',
    });

    fetchMock.mockRejectedValue(new Error('conn refused'));
    await expect(new OpenBaoClient(config).healthCheck()).resolves.toEqual({
      healthy: false,
      error: 'conn refused',
    });
  });

  it('ensureOrchestratorToken only mints scoped tokens for root tokens', async () => {
    // lookup-self fails -> null
    fetchMock.mockRejectedValue(new Error('down'));
    await expect(new OpenBaoClient(config).ensureOrchestratorToken()).resolves.toBeNull();

    // non-root token -> null (already scoped)
    fetchMock.mockResolvedValue(
      jsonResponse(200, { data: { policies: ['homelab-orchestrator'] } })
    );
    await expect(new OpenBaoClient(config).ensureOrchestratorToken()).resolves.toBeNull();

    // root token -> policy PUT + token create
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { data: { policies: ['root'] } }))
      .mockResolvedValueOnce(jsonResponse(204, undefined)) // policy PUT
      .mockResolvedValueOnce(jsonResponse(200, { auth: { client_token: 'scoped-tok' } }));
    await expect(new OpenBaoClient(config).ensureOrchestratorToken()).resolves.toBe('scoped-tok');

    // calls: [lookup#1 fail, lookup#2 non-root, lookup#3 root, policy, token]
    const policyCall = fetchMock.mock.calls[3];
    expect(policyCall[0]).toBe('http://bao:8200/v1/sys/policies/acl/homelab-orchestrator');
    expect(policyCall[1].method).toBe('PUT');
  });

  it('creates a scoped VM AppRole with a single-use secret id', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(204, undefined)) // policy PUT
      .mockResolvedValueOnce(jsonResponse(204, undefined)) // role create
      .mockResolvedValueOnce(jsonResponse(200, { data: { role_id: 'rid-1' } }))
      .mockResolvedValueOnce(jsonResponse(200, { data: { secret_id: 'sid-1' } }));

    const result = await new OpenBaoClient(config).createVmAppRole({
      serviceId: 'svc-1',
      vmRole: 'db',
      vmIp: '10.0.0.5',
    });

    expect(result).toEqual({ roleId: 'rid-1', secretId: 'sid-1' });
    const policyCall = fetchMock.mock.calls[0];
    expect(policyCall[0]).toBe('http://bao:8200/v1/sys/policies/acl/vm-db-svc-1-policy');
    expect(String(JSON.parse(policyCall[1].body).policy)).toContain('secret/data/services/+/svc-1');
  });

  it('attaches CF Access headers when service tokens are configured', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: { data: {} } }));

    // http URL keeps the client on the plain-fetch path (https uses undici)
    await new OpenBaoClient({
      url: 'http://openbao.internal',
      token: 'tok',
      cfAccessClientId: 'cf-id',
      cfAccessClientSecret: 'cf-secret',
    }).readKv('some/path');

    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers['CF-Access-Client-Id']).toBe('cf-id');
    expect(headers['CF-Access-Client-Secret']).toBe('cf-secret');
  });
});
