import type { Response } from 'express';

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const COOKIE_DOMAIN = process.env.COOKIE_DOMAIN || undefined;

// Access token: short-lived, httpOnly, secure
const ACCESS_TOKEN_MAX_AGE = 15 * 60 * 1000; // 15 minutes

// Refresh token: long-lived, httpOnly, secure, strict path
const REFRESH_TOKEN_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

export function setAuthCookies(
  res: Response,
  accessToken: string,
  refreshToken: string,
): void {
  res.cookie('accessToken', accessToken, {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: 'strict',
    maxAge: ACCESS_TOKEN_MAX_AGE,
    path: '/',
    domain: COOKIE_DOMAIN,
  });

  res.cookie('refreshToken', refreshToken, {
    httpOnly: true,
    secure: IS_PRODUCTION,
    sameSite: 'strict',
    maxAge: REFRESH_TOKEN_MAX_AGE,
    path: '/api/auth', // Only sent to auth endpoints
    domain: COOKIE_DOMAIN,
  });
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie('accessToken', { path: '/', domain: COOKIE_DOMAIN });
  res.clearCookie('refreshToken', { path: '/api/auth', domain: COOKIE_DOMAIN });
}
