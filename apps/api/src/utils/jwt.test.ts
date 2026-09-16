import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const joseMock = vi.hoisted(() => ({
  createRemoteJWKSet: vi.fn(() => ({ __mockJwks: true })),
  jwtVerify: vi.fn(),
}));

vi.mock('jose', () => joseMock);

import {
  generateAccessToken,
  verifyBootstrapToken,
  verifyKeycloakToken,
  generateRefreshToken,
  hashRefreshToken,
  getRefreshTokenExpiry,
  isJwtSecretSecure,
  extractKeycloakProfile,
} from './jwt.js';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';

describe('JWT utilities', () => {
  const payload = { userId: 'user-1', email: 'test@example.com' };

  describe('generateAccessToken', () => {
    it('returns a valid JWT string', () => {
      const token = generateAccessToken(payload);
      expect(token).toBeTypeOf('string');
      expect(token.split('.')).toHaveLength(3);
    });

    it('encodes the payload correctly', () => {
      const token = generateAccessToken(payload);
      const decoded = jwt.decode(token) as any;
      expect(decoded.userId).toBe('user-1');
      expect(decoded.email).toBe('test@example.com');
    });
  });

  describe('verifyBootstrapToken', () => {
    it('roundtrips with generateAccessToken', () => {
      const token = generateAccessToken(payload);
      const verified = verifyBootstrapToken(token);
      expect(verified.userId).toBe('user-1');
      expect(verified.email).toBe('test@example.com');
    });

    it('throws on tampered token', () => {
      const token = generateAccessToken(payload);
      const tampered = token.slice(0, -5) + 'XXXXX';
      expect(() => verifyBootstrapToken(tampered)).toThrow();
    });

    it('throws on expired token', () => {
      const token = jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: '-1s' });
      expect(() => verifyBootstrapToken(token)).toThrow(/expired/i);
    });

    it('throws on wrong secret', () => {
      const token = jwt.sign(payload, 'wrong-secret');
      expect(() => verifyBootstrapToken(token)).toThrow();
    });
  });

  describe('generateRefreshToken', () => {
    it('returns a 128-char hex string', () => {
      const token = generateRefreshToken();
      expect(token).toMatch(/^[a-f0-9]{128}$/);
    });

    it('generates unique tokens', () => {
      const t1 = generateRefreshToken();
      const t2 = generateRefreshToken();
      expect(t1).not.toBe(t2);
    });
  });

  describe('hashRefreshToken', () => {
    it('returns the SHA-256 hex digest', () => {
      const token = generateRefreshToken();
      const expected = crypto.createHash('sha256').update(token).digest('hex');
      expect(hashRefreshToken(token)).toBe(expected);
    });

    it('differs between tokens', () => {
      expect(hashRefreshToken('token-a')).not.toBe(hashRefreshToken('token-b'));
    });
  });

  describe('getRefreshTokenExpiry', () => {
    it('returns a date ~7 days from now', () => {
      const expiry = getRefreshTokenExpiry();
      const diff = expiry.getTime() - Date.now();
      const days = diff / (1000 * 60 * 60 * 24);
      expect(days).toBeGreaterThan(6.9);
      expect(days).toBeLessThan(7.1);
    });
  });

  describe('isJwtSecretSecure (F-P2-015)', () => {
    it('rejects short secrets', () => {
      expect(isJwtSecretSecure('short')).toBe(false);
    });

    it('rejects insecure defaults', () => {
      expect(isJwtSecretSecure('change-me-in-production')).toBe(false);
    });

    it('rejects insecure defaults case-insensitively', () => {
      expect(isJwtSecretSecure('Change-Me-In-Production')).toBe(false);
    });

    it('rejects low-entropy repeated-character secrets', () => {
      expect(isJwtSecretSecure('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(false);
    });

    it('rejects empty secrets', () => {
      expect(isJwtSecretSecure('')).toBe(false);
    });

    it('accepts a high-entropy random secret', () => {
      expect(isJwtSecretSecure('Rw7pK9mQx2vL4nTbYc6gHj8fAe3uZi5s')).toBe(true);
    });
  });

  describe('extractKeycloakProfile (F-P2-019)', () => {
    it('returns verified email when present', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        email: 'user@example.com',
        email_verified: true,
        preferred_username: 'user',
      } as any);
      expect(profile.email).toBe('user@example.com');
      expect(profile.emailVerified).toBe(true);
    });

    it('does not fall back to preferred_username for email', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        preferred_username: 'user',
        email_verified: true,
      } as any);
      expect(profile.email).toBe('');
      expect(profile.emailVerified).toBe(false);
    });

    it('treats unverified email as not verified', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        email: 'user@example.com',
        email_verified: false,
      } as any);
      expect(profile.emailVerified).toBe(false);
    });

    it('prefers the name claim', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        name: 'Full Name',
        given_name: 'Given',
        family_name: 'Family',
        preferred_username: 'user',
      } as any);
      expect(profile.name).toBe('Full Name');
    });

    it('falls back to given + family name', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        given_name: 'Given',
        family_name: 'Family',
        preferred_username: 'user',
      } as any);
      expect(profile.name).toBe('Given Family');
    });

    it('falls back to preferred_username', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        preferred_username: 'user',
      } as any);
      expect(profile.name).toBe('user');
    });

    it('falls back to Unknown', () => {
      const profile = extractKeycloakProfile({ sub: 'sub-1' } as any);
      expect(profile.name).toBe('Unknown');
    });

    it('trims a given + family name that only has a space', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        given_name: '',
        family_name: '',
      } as any);
      expect(profile.name).toBe('Unknown');
    });

    it('extracts realm roles', () => {
      const profile = extractKeycloakProfile({
        sub: 'sub-1',
        realm_access: { roles: ['admin', 'user'] },
      } as any);
      expect(profile.roles).toEqual(['admin', 'user']);
    });

    it('defaults roles to empty', () => {
      const profile = extractKeycloakProfile({ sub: 'sub-1' } as any);
      expect(profile.roles).toEqual([]);
    });
  });

  describe('verifyKeycloakToken', () => {
    const discoveryUrl = (issuer: string) => `${issuer}/.well-known/openid-configuration`;
    const jwksUri = 'https://keycloak.example.com/realms/master/protocol/openid-connect/certs';

    const discoveryResponse = (uri = jwksUri) => ({
      ok: true,
      status: 200,
      json: async () => ({ jwks_uri: uri }),
    });

    const fetchMock = vi.fn();

    beforeEach(() => {
      vi.stubGlobal('fetch', fetchMock);
      fetchMock.mockResolvedValue(discoveryResponse());
      joseMock.jwtVerify.mockResolvedValue({ payload: { sub: 'sub-1', azp: 'orchestrator' } });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
      fetchMock.mockReset();
      joseMock.jwtVerify.mockReset();
      joseMock.createRemoteJWKSet.mockClear();
    });

    it('verifies a token and returns the payload', async () => {
      const result = await verifyKeycloakToken(
        'token-1',
        'https://kc.example.com/realms/master',
        'orchestrator'
      );
      expect(result.sub).toBe('sub-1');
      expect(joseMock.jwtVerify).toHaveBeenCalledWith(
        'token-1',
        { __mockJwks: true },
        { issuer: 'https://kc.example.com/realms/master', algorithms: ['RS256'] }
      );
    });

    it('strips a trailing slash from the issuer', async () => {
      await verifyKeycloakToken(
        'token-1',
        'https://kc2.example.com/realms/master/',
        'orchestrator'
      );
      expect(fetchMock).toHaveBeenCalledWith(discoveryUrl('https://kc2.example.com/realms/master'));
      expect(joseMock.jwtVerify).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ issuer: 'https://kc2.example.com/realms/master' })
      );
    });

    it('builds the JWKS from the discovered jwks_uri', async () => {
      await verifyKeycloakToken('token-1', 'https://kc3.example.com/realms/master', 'orchestrator');
      expect(joseMock.createRemoteJWKSet).toHaveBeenCalledWith(new URL(jwksUri));
    });

    it('throws when OIDC discovery fails', async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 503 });
      await expect(
        verifyKeycloakToken('token-1', 'https://kc4.example.com/realms/master', 'orchestrator')
      ).rejects.toThrow(/OIDC discovery failed: 503/);
    });

    it('throws when the token is missing the azp claim', async () => {
      joseMock.jwtVerify.mockResolvedValue({ payload: { sub: 'sub-1' } });
      await expect(
        verifyKeycloakToken('token-1', 'https://kc5.example.com/realms/master', 'orchestrator')
      ).rejects.toThrow(/missing authorized party/);
    });

    it('throws when azp does not match the client id', async () => {
      joseMock.jwtVerify.mockResolvedValue({ payload: { sub: 'sub-1', azp: 'other-client' } });
      await expect(
        verifyKeycloakToken('token-1', 'https://kc6.example.com/realms/master', 'orchestrator')
      ).rejects.toThrow(/mismatch: expected orchestrator, got other-client/);
    });

    it('caches discovery and JWKS per issuer', async () => {
      const issuer = 'https://kc7.example.com/realms/master';
      await verifyKeycloakToken('t1', issuer, 'orchestrator');
      await verifyKeycloakToken('t2', issuer, 'orchestrator');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(joseMock.createRemoteJWKSet).toHaveBeenCalledTimes(1);
      expect(joseMock.jwtVerify).toHaveBeenCalledTimes(2);
    });

    it('reuses the discovery cache when JWKS construction fails within the TTL', async () => {
      const issuer = 'https://kc8.example.com/realms/master';
      joseMock.createRemoteJWKSet.mockImplementationOnce(() => {
        throw new Error('jwks boom');
      });
      await expect(verifyKeycloakToken('t1', issuer, 'orchestrator')).rejects.toThrow('jwks boom');
      // JWKS never cached → retry reuses the fresh discovery entry, no second fetch.
      await verifyKeycloakToken('t2', issuer, 'orchestrator');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('re-fetches discovery after the TTL when JWKS construction failed', async () => {
      const issuer = 'https://kc9.example.com/realms/master';
      const nowSpy = vi.spyOn(Date, 'now');
      const t0 = Date.now();
      nowSpy.mockReturnValue(t0);
      joseMock.createRemoteJWKSet.mockImplementationOnce(() => {
        throw new Error('jwks boom');
      });
      await expect(verifyKeycloakToken('t1', issuer, 'orchestrator')).rejects.toThrow('jwks boom');
      nowSpy.mockReturnValue(t0 + 61 * 60 * 1000); // 61 minutes later
      await verifyKeycloakToken('t2', issuer, 'orchestrator');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });
});
