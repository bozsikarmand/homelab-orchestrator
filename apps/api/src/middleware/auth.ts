import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken, JwtPayload } from '../utils/jwt.js';
import { validateApiKey, hasScope } from '../services/api-keys.js';
import { AppError } from './error.js';

export interface AuthUser extends JwtPayload {
  isPlatformAdmin?: boolean;
  // API key fields (set when authenticating via API key)
  isApiKey?: boolean;
  apiKeyScopes?: string[];
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

/**
 * Authenticate via JWT Bearer token or API key.
 * API keys use the same Bearer scheme: `Authorization: Bearer ho_live_xxx...`
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      throw new AppError(401, 'No token provided', 'UNAUTHORIZED');
    }

    const token = authHeader.substring(7);

    // API key detection
    if (token.startsWith('ho_live_')) {
      return authenticateApiKey(token, req, next);
    }

    // JWT token
    const payload = verifyAccessToken(token);
    // Fetch isPlatformAdmin from DB (not stored in JWT)
    const { prisma } = await import('../lib/prisma.js');
    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { isPlatformAdmin: true, isActive: true },
    });
    if (!user || !user.isActive) {
      throw new AppError(401, 'User not found or inactive', 'UNAUTHORIZED');
    }
    req.user = { ...payload, isPlatformAdmin: user.isPlatformAdmin };
    next();
  } catch (err) {
    if (err instanceof AppError) return next(err);
    if (err instanceof Error && err.name === 'TokenExpiredError') {
      return next(new AppError(401, 'Token expired', 'TOKEN_EXPIRED'));
    }
    next(new AppError(401, 'Invalid token', 'INVALID_TOKEN'));
  }
}

async function authenticateApiKey(key: string, req: Request, next: NextFunction) {
  const result = await validateApiKey(key);

  if (!result) {
    throw new AppError(401, 'Invalid or expired API key', 'INVALID_API_KEY');
  }

  const { prisma } = await import('../lib/prisma.js');
  const user = await prisma.user.findUnique({
    where: { id: result.userId },
    select: { email: true, isActive: true, isPlatformAdmin: true },
  });

  if (!user || !user.isActive) {
    throw new AppError(401, 'User account disabled', 'ACCOUNT_DISABLED');
  }

  const member = await prisma.orgMember.findUnique({
    where: { orgId_userId: { orgId: result.orgId, userId: result.userId } },
  });

  req.user = {
    userId: result.userId,
    email: user.email,
    orgId: result.orgId,
    orgRole: member?.role,
    isPlatformAdmin: user.isPlatformAdmin,
    isApiKey: true,
    apiKeyScopes: result.scopes,
  };

  next();
}

export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user?.isPlatformAdmin) {
    throw new AppError(403, 'Platform admin access required', 'FORBIDDEN');
  }
  next();
}

/**
 * Require a specific API key scope. JWT users pass through.
 */
export function requireScope(scope: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.user?.isApiKey) {
      if (!req.user.apiKeyScopes || !hasScope(req.user.apiKeyScopes, scope)) {
        throw new AppError(403, `Missing required scope: ${scope}`, 'INSUFFICIENT_SCOPE');
      }
    }
    next();
  };
}
