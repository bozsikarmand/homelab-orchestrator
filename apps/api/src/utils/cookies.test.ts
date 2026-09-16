import { vi, describe, it, expect, beforeEach } from 'vitest';
import type { Response } from 'express';
import { setAuthCookies, setMfaCookie, clearMfaCookie, clearAuthCookies } from './cookies.js';

function fakeRes() {
  return {
    cookie: vi.fn(),
    clearCookie: vi.fn(),
  } as unknown as Response & {
    cookie: ReturnType<typeof vi.fn>;
    clearCookie: ReturnType<typeof vi.fn>;
  };
}

describe('auth cookies', () => {
  let res: ReturnType<typeof fakeRes>;

  beforeEach(() => {
    res = fakeRes();
  });

  describe('setAuthCookies', () => {
    it('sets an httpOnly access token cookie scoped to /', () => {
      setAuthCookies(res, 'access-1', 'refresh-1');
      expect(res.cookie).toHaveBeenCalledWith(
        'accessToken',
        'access-1',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'lax',
          path: '/',
          maxAge: 15 * 60 * 1000,
        })
      );
    });

    it('sets the refresh token cookie scoped to /api/auth only', () => {
      setAuthCookies(res, 'access-1', 'refresh-1');
      expect(res.cookie).toHaveBeenCalledWith(
        'refreshToken',
        'refresh-1',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'lax',
          path: '/api/auth',
          maxAge: 7 * 24 * 60 * 60 * 1000,
        })
      );
    });

    it('is not secure outside production', () => {
      setAuthCookies(res, 'access-1', 'refresh-1');
      for (const call of res.cookie.mock.calls) {
        expect(call[2]).not.toHaveProperty('secure', true);
      }
    });
  });

  describe('setMfaCookie', () => {
    it('sets a 5-minute cookie scoped to the mfa-verify endpoint', () => {
      setMfaCookie(res, 'mfa-1');
      expect(res.cookie).toHaveBeenCalledWith(
        'mfaToken',
        'mfa-1',
        expect.objectContaining({
          httpOnly: true,
          sameSite: 'lax',
          path: '/api/auth/mfa-verify',
          maxAge: 5 * 60 * 1000,
        })
      );
    });
  });

  describe('clearMfaCookie', () => {
    it('clears the mfa cookie on its scoped path', () => {
      clearMfaCookie(res);
      expect(res.clearCookie).toHaveBeenCalledWith(
        'mfaToken',
        expect.objectContaining({ path: '/api/auth/mfa-verify' })
      );
    });
  });

  describe('clearAuthCookies', () => {
    it('clears access, refresh and mfa cookies', () => {
      clearAuthCookies(res);
      expect(res.clearCookie).toHaveBeenCalledWith(
        'accessToken',
        expect.objectContaining({ path: '/' })
      );
      expect(res.clearCookie).toHaveBeenCalledWith(
        'refreshToken',
        expect.objectContaining({ path: '/api/auth' })
      );
      expect(res.clearCookie).toHaveBeenCalledWith(
        'mfaToken',
        expect.objectContaining({ path: '/api/auth/mfa-verify' })
      );
      expect(res.clearCookie).toHaveBeenCalledTimes(3);
    });
  });
});
