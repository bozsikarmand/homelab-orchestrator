import { describe, it, expect } from 'vitest';
import {
  generateAccessToken,
  verifyBootstrapToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
  isJwtSecretSecure,
  extractKeycloakProfile,
} from './jwt.js';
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

    it('rejects low-entropy repeated-character secrets', () => {
      expect(isJwtSecretSecure('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(false);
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
  });
});
