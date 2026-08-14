import { vi, describe, it, expect, beforeEach } from 'vitest';
import { CloudflareClient } from './cloudflare.js';

const mockFetch = vi.fn();
global.fetch = mockFetch;

beforeEach(() => {
  mockFetch.mockReset();
});

/** Helper: mock a successful CF API response. */
function mockCfResponse(result: unknown) {
  mockFetch.mockResolvedValueOnce({
    status: 200,
    json: async () => ({ success: true, result }),
  });
}

describe('CloudflareClient', () => {
  describe('constructor', () => {
    it('trims whitespace from token', () => {
      const client = new CloudflareClient('  my-token  ');
      // Verify by calling verify() and checking the Authorization header
      mockCfResponse({ id: '1', status: 'active' });
      client.verify();
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/user/tokens/verify'),
        expect.objectContaining({
          headers: { Authorization: 'Bearer my-token' },
        })
      );
    });
  });

  describe('verify', () => {
    it('calls the correct URL with Bearer token', async () => {
      mockCfResponse({ id: 'tok-1', status: 'active' });

      const client = new CloudflareClient('test-token');
      const result = await client.verify();

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.cloudflare.com/client/v4/user/tokens/verify',
        expect.objectContaining({
          headers: { Authorization: 'Bearer test-token' },
        })
      );
      expect(result).toEqual({ id: 'tok-1', status: 'active' });
    });
  });

  describe('listZones', () => {
    it('calls the correct URL', async () => {
      mockCfResponse([{ id: 'z1', name: 'example.com', status: 'active' }]);

      const client = new CloudflareClient('test-token');
      const zones = await client.listZones();

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.cloudflare.com/client/v4/zones?per_page=50&status=active',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer test-token',
          }),
        })
      );
      expect(zones).toHaveLength(1);
      expect(zones[0].name).toBe('example.com');
    });
  });

  describe('addIngressRule', () => {
    const accountId = 'acc-1';
    const tunnelId = 'tun-1';

    it('skips if hostname already exists', async () => {
      // getTunnelConfig response
      mockCfResponse({
        config: {
          ingress: [
            { hostname: 'app.example.com', service: 'http://localhost:8080' },
            { service: 'http_status:404' },
          ],
        },
      });

      const client = new CloudflareClient('test-token');
      const added = await client.addIngressRule(
        accountId,
        tunnelId,
        'app.example.com',
        'http://localhost:9090'
      );

      expect(added).toBe(false);
      // Only getTunnelConfig was called, no updateTunnelConfig
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('inserts before catch-all rule', async () => {
      // getTunnelConfig response
      mockCfResponse({
        config: {
          ingress: [
            { hostname: 'existing.example.com', service: 'http://localhost:3000' },
            { service: 'http_status:404' },
          ],
        },
      });
      // updateTunnelConfig response
      mockCfResponse({});

      const client = new CloudflareClient('test-token');
      const added = await client.addIngressRule(
        accountId,
        tunnelId,
        'new.example.com',
        'http://localhost:8080'
      );

      expect(added).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);

      // Verify the update call body has new rule before catch-all
      const updateCall = mockFetch.mock.calls[1];
      const body = JSON.parse(updateCall[1].body);
      const ingress = body.config.ingress;

      expect(ingress).toHaveLength(3);
      expect(ingress[0].hostname).toBe('existing.example.com');
      expect(ingress[1].hostname).toBe('new.example.com');
      expect(ingress[1].service).toBe('http://localhost:8080');
      expect(ingress[2].hostname).toBeUndefined();
      expect(ingress[2].service).toBe('http_status:404');
    });
  });
});
