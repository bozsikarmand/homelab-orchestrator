import { passwordResetTokenRepository } from '../../repositories/passwordResetToken.js';
import { sessionRepository } from '../../repositories/session.js';
import { userRepository } from '../../repositories/user.js';
import { logger } from '../../lib/logger.js';
import { Router } from 'express';
import { z } from 'zod';
import { randomBytes, createHash, createHmac, timingSafeEqual } from 'crypto';
import { prisma } from '../../lib/prisma.js';
import { hashPassword, verifyPassword } from '../../utils/password.js';
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
  hashRefreshToken,
} from '../../utils/jwt.js';
import { authenticate } from '../../middleware/auth.js';
import { audit, getAuditContext } from '../../services/audit.js';
import { hasMfaEnabled } from '../../services/mfa.js';
import { sendPasswordResetEmail } from '../../services/email.js';
import { setAuthCookies, setMfaCookie, clearMfaCookie } from '../../utils/cookies.js';
import { AppError } from '../../middleware/error.js';

export const bootstrapRouter: Router = Router();

const RESET_TOKEN_SECRET = process.env.RESET_TOKEN_SECRET || process.env.JWT_SECRET;

function signResetToken(token: string): string {
  if (!RESET_TOKEN_SECRET) throw new Error('RESET_TOKEN_SECRET or JWT_SECRET is required');
  return createHmac('sha256', RESET_TOKEN_SECRET).update(token).digest('hex');
}

function verifyResetTokenSignature(token: string, signature: string): boolean {
  if (!RESET_TOKEN_SECRET) return false;
  try {
    const expected = signResetToken(token);
    const expectedBuf = Buffer.from(expected, 'hex');
    const actualBuf = Buffer.from(signature, 'hex');
    return expectedBuf.length === actualBuf.length && timingSafeEqual(expectedBuf, actualBuf);
  } catch {
    return false;
  }
}

// Rate limiting is applied at the /api/auth mount point in index.ts so all
// bootstrap endpoints (register, login, mfa-verify, forgot-password,
// reset-password) share a single per-IP limit without double-counting.

import { checkPwnedPassword } from '../../utils/password-check.js';

const registerSchema = z.object({
  email: z.string().email(),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters')
    .regex(
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/,
      'Password must contain at least one uppercase letter, one lowercase letter, and one digit'
    ),
  name: z.string().min(1),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string(),
});

// Register — first user becomes platform admin + creates default org
bootstrapRouter.post('/register', async (req, res) => {
  try {
    // When Keycloak is the auth provider, users are provisioned
    // automatically on first OIDC login — direct registration is disabled
    // to prevent creating accounts that bypass the identity provider.
    const { getAuthMode } = await import('../../middleware/auth.js');
    const { mode } = await getAuthMode();
    if (mode === 'keycloak') {
      return res.status(403).json({
        error:
          'Registration is disabled. Users are provisioned automatically through the identity provider.',
        code: 'BOOTSTRAP_REGISTER_DISABLED',
      });
    }

    const data = registerSchema.parse(req.body);

    // Check password against Have I Been Pwned database
    const breachCount = await checkPwnedPassword(data.password);
    if (breachCount > 0) {
      return res.status(400).json({
        error: `This password has appeared in ${breachCount.toLocaleString()} data breaches. Please choose a different password.`,
      });
    }

    const userCount = await userRepository.count();
    const isFirstUser = userCount === 0;

    if (!isFirstUser) {
      return res
        .status(403)
        .json({ error: 'Registration is disabled. Ask an admin for an invite.' });
    }

    const existingUser = await userRepository.findUnique({
      where: { email: data.email },
    });

    if (existingUser) {
      // Return generic success to prevent user enumeration via registration.
      return res.status(200).json({ message: 'Registration processed' });
    }

    const hashedPassword = await hashPassword(data.password);

    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: data.email,
          password: hashedPassword,
          name: data.name,
          isPlatformAdmin: true,
        },
      });

      const org = await tx.organization.create({
        data: {
          name: 'My Homelab',
          slug: 'default',
        },
      });

      await tx.orgMember.create({
        data: {
          orgId: org.id,
          userId: user.id,
          role: 'OWNER',
        },
      });

      return { user, org };
    });

    // Auto-login after registration
    const accessToken = generateAccessToken({
      userId: result.user.id,
      email: result.user.email,
      orgId: result.org.id,
      orgRole: 'OWNER',
    });

    const refreshToken = generateRefreshToken();

    await sessionRepository.create({
      data: {
        userId: result.user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      },
    });

    setAuthCookies(res, accessToken, refreshToken);
    clearMfaCookie(res);
    res.json({
      accessToken,
      refreshToken,
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.name,
        isPlatformAdmin: true,
      },
      orgs: [
        {
          id: result.org.id,
          name: result.org.name,
          slug: result.org.slug,
          role: 'OWNER',
        },
      ],
      currentOrg: {
        id: result.org.id,
        name: result.org.name,
        slug: result.org.slug,
        role: 'OWNER',
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Registration failed:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// Login
bootstrapRouter.post('/login', async (req, res) => {
  try {
    // When Keycloak is active, direct email+password login is disabled.
    // Users must authenticate through the identity provider — this prevents
    // bypassing SSO policies, MFA requirements, and session management
    // that Keycloak enforces. The bootstrap login endpoint only exists for
    // initial setup before Keycloak is deployed.
    const { getAuthMode } = await import('../../middleware/auth.js');
    const { mode } = await getAuthMode();
    if (mode === 'keycloak') {
      return res.status(403).json({
        error: 'Direct login is disabled. Use your identity provider to sign in.',
        code: 'BOOTSTRAP_LOGIN_DISABLED',
      });
    }

    const data = loginSchema.parse(req.body);

    const user = await userRepository.findUnique({
      where: { email: data.email },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });

    const auditContext = { ...getAuditContext(req), userEmail: data.email };

    // Always run password verification to prevent timing-based user enumeration
    const dummyHash = '$argon2id$v=19$m=65536,t=3,p=4$dummy$dummy';
    const passwordToVerify = user?.password || dummyHash;
    const isValid = await verifyPassword(passwordToVerify, data.password);

    if (!user) {
      await audit(auditContext, {
        action: 'LOGIN_FAILED',
        resource: 'auth',
        details: { reason: 'User not found' },
        success: false,
      });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (!user.isActive) {
      await audit(
        { ...auditContext, userId: user.id },
        {
          action: 'LOGIN_FAILED',
          resource: 'auth',
          details: { reason: 'Account disabled' },
          success: false,
        }
      );
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (!user.password) {
      await audit(
        { ...auditContext, userId: user.id },
        {
          action: 'LOGIN_FAILED',
          resource: 'auth',
          details: { reason: 'No local password' },
          success: false,
        }
      );
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (!isValid) {
      await audit(
        { ...auditContext, userId: user.id },
        {
          action: 'LOGIN_FAILED',
          resource: 'auth',
          details: { reason: 'Invalid password' },
          success: false,
        }
      );
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Check if MFA is required
    const mfaEnabled = await hasMfaEnabled(user.id);
    if (mfaEnabled) {
      // Set a short-lived, MFA-scoped cookie. The token is not exposed in the
      // response body, and it can only be exchanged at /api/auth/mfa-verify.
      const mfaToken = generateAccessToken({
        userId: user.id,
        email: user.email,
        mfaVerified: false,
      });
      setMfaCookie(res, mfaToken);

      return res.json({ mfaRequired: true });
    }

    const defaultOrg = user.orgMemberships[0];

    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      orgId: defaultOrg?.org.id,
      orgRole: defaultOrg?.role,
      mfaVerified: false,
    });

    const refreshToken = generateRefreshToken();

    await sessionRepository.create({
      data: {
        userId: user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
        mfaVerified: false,
      },
    });

    await audit(
      { ...auditContext, userId: user.id, orgId: defaultOrg?.org.id },
      {
        action: 'LOGIN',
        resource: 'auth',
        resourceId: user.id,
      }
    );

    setAuthCookies(res, accessToken, refreshToken);
    res.json({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      orgs: user.orgMemberships.map((m) => ({
        id: m.org.id,
        name: m.org.name,
        slug: m.org.slug,
        role: m.role,
      })),
      currentOrg: defaultOrg
        ? {
            id: defaultOrg.org.id,
            name: defaultOrg.org.name,
            slug: defaultOrg.org.slug,
            role: defaultOrg.role,
          }
        : null,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Login failed:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// MFA verify (complete login after MFA challenge)
bootstrapRouter.post('/mfa-verify', authenticate, async (req, res) => {
  try {
    const schema = z.object({
      code: z.string().length(6),
    });

    const { code } = schema.parse(req.body);
    const { validateTotp } = await import('../../services/mfa.js');
    const valid = await validateTotp(req.user!.userId, code);

    if (!valid) {
      return res.status(400).json({ error: 'Invalid MFA code' });
    }

    // MFA verified — issue full session
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: req.user!.userId },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });

    const defaultOrg = user.orgMemberships[0];

    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      orgId: defaultOrg?.org.id,
      orgRole: defaultOrg?.role,
      mfaVerified: true,
    });

    const refreshToken = generateRefreshToken();

    await sessionRepository.create({
      data: {
        userId: user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
        mfaVerified: true,
      },
    });

    await audit(getAuditContext(req), {
      action: 'LOGIN',
      resource: 'auth',
      resourceId: user.id,
      details: { mfa: true },
    });

    setAuthCookies(res, accessToken, refreshToken);
    res.json({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      orgs: user.orgMemberships.map((m) => ({
        id: m.org.id,
        name: m.org.name,
        slug: m.org.slug,
        role: m.role,
      })),
      currentOrg: defaultOrg
        ? {
            id: defaultOrg.org.id,
            name: defaultOrg.org.name,
            slug: defaultOrg.org.slug,
            role: defaultOrg.role,
          }
        : null,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('MFA verification failed:', error);
    res.status(500).json({ error: 'MFA verification failed' });
  }
});

// Verify current password — used by the frontend's ConfirmModal before
// destructive operations (destroy VM, delete backups, etc.). Returns 200
// if the password matches, 401 if not. Does NOT issue a new token.
//
// The active auth mode determines the verification order:
//   - Keycloak active: try Keycloak ROPC first, local argon2 as fallback
//   - Bootstrap mode:  try local argon2 only
bootstrapRouter.post('/verify-password', authenticate, async (req, res) => {
  try {
    const { password } = z.object({ password: z.string().min(1) }).parse(req.body);

    const user = await userRepository.findUnique({
      where: { id: req.user!.userId },
      select: { password: true, email: true },
    });

    if (!user) {
      return res.status(401).json({ error: 'User not found', code: 'USER_NOT_FOUND' });
    }

    const { getAuthMode } = await import('../../middleware/auth.js');
    const { mode, issuerUrl, clientId } = await getAuthMode();

    // Helper: verify against local argon2 hash
    const tryLocal = async (): Promise<boolean> => {
      if (!user.password) return false;
      return verifyPassword(user.password, password);
    };

    // Helper: verify against Keycloak token endpoint (ROPC grant)
    const tryKeycloak = async (): Promise<boolean> => {
      if (mode !== 'keycloak' || !issuerUrl || !clientId) return false;
      try {
        const tokenUrl = `${issuerUrl}/protocol/openid-connect/token`;
        const tokenRes = await fetch(tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'password',
            client_id: clientId,
            username: user.email,
            password: password,
          }),
        });
        return tokenRes.ok;
      } catch (err: any) {
        logger.warn('Keycloak ROPC verify error:', err.message);
        return false;
      }
    };

    // Try in order based on active auth mode
    let verified = false;
    if (mode === 'keycloak') {
      verified = (await tryKeycloak()) || (await tryLocal());
    } else {
      verified = await tryLocal();
    }

    if (verified) {
      return res.json({ valid: true });
    }

    return res.status(401).json({ error: 'Incorrect password', code: 'INVALID_PASSWORD' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Password is required' });
    }
    res.status(500).json({ error: 'Password verification failed' });
  }
});

// Change password
bootstrapRouter.post('/change-password', authenticate, async (req, res) => {
  try {
    const schema = z.object({
      currentPassword: z.string(),
      newPassword: z.string().min(8),
    });

    const { currentPassword, newPassword } = schema.parse(req.body);

    const user = await userRepository.findUnique({
      where: { id: req.user!.userId },
    });

    if (!user || !user.password) {
      return res.status(400).json({ error: 'Cannot change password for SSO accounts' });
    }

    const isValid = await verifyPassword(user.password, currentPassword);
    if (!isValid) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    // Check new password against Have I Been Pwned database
    const breachCount = await checkPwnedPassword(newPassword);
    if (breachCount > 0) {
      return res.status(400).json({
        error: `This password has appeared in ${breachCount.toLocaleString()} data breaches. Please choose a different password.`,
      });
    }

    const hashedPassword = await hashPassword(newPassword);
    await userRepository.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    await sessionRepository.deleteMany({ where: { userId: user.id } });

    await audit(getAuditContext(req), {
      action: 'PASSWORD_CHANGED',
      resource: 'user',
      resourceId: user.id,
    });

    res.json({ message: 'Password changed successfully' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Password change failed:', error);
    res.status(500).json({ error: 'Password change failed' });
  }
});

// Request password reset
bootstrapRouter.post('/forgot-password', async (req, res) => {
  try {
    const { email } = z.object({ email: z.string().email() }).parse(req.body);
    const user = await userRepository.findUnique({ where: { email } });

    if (!user || !user.password) {
      // Don't reveal whether email exists
      return res.json({ message: 'If the email exists, a reset link has been sent' });
    }

    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');

    await passwordResetTokenRepository.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt: new Date(Date.now() + 1000 * 60 * 15), // 15 minutes
      },
    });

    const appUrl = (process.env.ORCHESTRATOR_PUBLIC_URL || process.env.APP_URL || '').replace(
      /\/$/,
      ''
    );
    const signature = signResetToken(token);
    const resetLink = appUrl
      ? `${appUrl}/reset-password?token=${token}&signature=${signature}`
      : '';

    if (!resetLink || !resetLink.startsWith('https://')) {
      logger.error('Password reset email skipped: ORCHESTRATOR_PUBLIC_URL must be an HTTPS URL');
    } else {
      await sendPasswordResetEmail(user.email, resetLink);
    }

    res.json({ message: 'If the email exists, a reset link has been sent' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Forgot password failed:', error);
    res.status(500).json({ error: 'Failed to send password reset email' });
  }
});

// Reset password with token
bootstrapRouter.post('/reset-password', async (req, res) => {
  try {
    const data = z
      .object({
        email: z.string().email().optional(),
        token: z.string().min(1),
        signature: z.string().min(1),
        password: z.string().min(8).max(128),
      })
      .parse(req.body);

    if (!verifyResetTokenSignature(data.token, data.signature)) {
      return res.status(400).json({ error: 'Invalid reset token signature' });
    }

    const tokenHash = createHash('sha256').update(data.token).digest('hex');
    const where: Record<string, unknown> = {
      tokenHash,
      usedAt: null,
      expiresAt: { gt: new Date() },
    };
    if (data.email) {
      const user = await userRepository.findUnique({ where: { email: data.email } });
      if (!user) return res.status(400).json({ error: 'Invalid email or token' });
      where.userId = user.id;
    }

    const resetToken = await passwordResetTokenRepository.findFirst({
      where,
      include: { user: true },
    });

    if (!resetToken || !resetToken.user)
      return res.status(400).json({ error: 'Invalid or expired token' });

    const hashedPassword = await hashPassword(data.password);
    await prisma.$transaction([
      userRepository.update({
        where: { id: resetToken.user.id },
        data: { password: hashedPassword },
      }),
      passwordResetTokenRepository.update({
        where: { id: resetToken.id },
        data: { usedAt: new Date() },
      }),
    ]);

    await audit(getAuditContext(req), {
      action: 'PASSWORD_CHANGED',
      resource: 'user',
      resourceId: resetToken.user.id,
      details: { reset: true },
    });

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    logger.error('Reset password failed:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Current user/org context — used by the CLI and other API consumers.
bootstrapRouter.get('/me', authenticate, async (req, res, next) => {
  try {
    const user = await userRepository.findUnique({
      where: { id: req.user!.userId },
      select: {
        id: true,
        email: true,
        name: true,
        isPlatformAdmin: true,
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });

    if (!user) {
      throw new AppError(404, 'User not found', 'NOT_FOUND');
    }

    const currentOrg =
      user.orgMemberships.find((m) => m.orgId === req.user!.orgId)?.org ||
      user.orgMemberships[0]?.org;

    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        isPlatformAdmin: user.isPlatformAdmin,
      },
      orgs: user.orgMemberships.map((m) => m.org),
      currentOrg,
    });
  } catch (error) {
    next(error);
  }
});
