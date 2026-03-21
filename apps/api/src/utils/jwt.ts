import jwt from 'jsonwebtoken';
import crypto from 'crypto';

const INSECURE_DEFAULTS = ['change-me-in-production', 'secret', 'jwt-secret', 'changeme'];

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}
if (INSECURE_DEFAULTS.includes(process.env.JWT_SECRET.toLowerCase()) || process.env.JWT_SECRET.length < 32) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET is insecure — use a random string of at least 32 characters in production');
  }
  console.warn('WARNING: JWT_SECRET is weak — use a random string of at least 32 characters');
}
const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '15m';
const REFRESH_TOKEN_EXPIRES_IN = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface JwtPayload {
  userId: string;
  email: string;
  orgId?: string;
  orgRole?: string;
}

export function generateAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'] });
}

export function generateRefreshToken(): string {
  return crypto.randomBytes(64).toString('hex');
}

export function verifyAccessToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}

export function getRefreshTokenExpiry(): Date {
  return new Date(Date.now() + REFRESH_TOKEN_EXPIRES_IN);
}
