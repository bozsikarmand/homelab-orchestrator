import { Router } from 'express';
import { z } from 'zod';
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
import { setAuthCookies } from '../../utils/cookies.js';

export const bootstrapRouter: Router = Router();

import { checkPwnedPassword } from '../../utils/password-check.js';

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters')
    .regex(
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/,
      'Password must contain at least one uppercase letter, one lowercase letter, and one digit',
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
        error: 'Registration is disabled. Users are provisioned automatically through the identity provider.',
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

    const userCount = await prisma.user.count();
    const isFirstUser = userCount === 0;

    if (!isFirstUser) {
      return res.status(403).json({ error: 'Registration is disabled. Ask an admin for an invite.' });
    }

    const existingUser = await prisma.user.findUnique({
      where: { email: data.email },
    });

    if (existingUser) {
      return res.status(400).json({ error: 'Email already registered' });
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

    await prisma.session.create({
      data: {
        userId: result.user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      },
    });

    setAuthCookies(res, accessToken, refreshToken);
    res.status(201).json({
      accessToken,
      refreshToken,
      user: {
        id: result.user.id,
        email: result.user.email,
        name: result.user.name,
        isPlatformAdmin: true,
      },
      orgs: [{
        id: result.org.id,
        name: result.org.name,
        slug: result.org.slug,
        role: 'OWNER',
      }],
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
    console.error('Registration failed:', error);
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

    const user = await prisma.user.findUnique({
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
      await audit({ ...auditContext, userId: user.id }, {
        action: 'LOGIN_FAILED',
        resource: 'auth',
        details: { reason: 'Account disabled' },
        success: false,
      });
      return res.status(401).json({ error: 'Account is disabled' });
    }

    if (!user.password) {
      return res.status(401).json({ error: 'Please use SSO to sign in' });
    }

    if (!isValid) {
      await audit({ ...auditContext, userId: user.id }, {
        action: 'LOGIN_FAILED',
        resource: 'auth',
        details: { reason: 'Invalid password' },
        success: false,
      });
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Check if MFA is required
    const mfaEnabled = await hasMfaEnabled(user.id);
    if (mfaEnabled) {
      // Return a temporary token that requires MFA verification
      const mfaToken = generateAccessToken({
        userId: user.id,
        email: user.email,
      });

      return res.json({
        mfaRequired: true,
        mfaToken,
      });
    }

    const defaultOrg = user.orgMemberships[0];

    const accessToken = generateAccessToken({
      userId: user.id,
      email: user.email,
      orgId: defaultOrg?.org.id,
      orgRole: defaultOrg?.role,
    });

    const refreshToken = generateRefreshToken();

    await prisma.session.create({
      data: {
        userId: user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      },
    });

    await audit({ ...auditContext, userId: user.id, orgId: defaultOrg?.org.id }, {
      action: 'LOGIN',
      resource: 'auth',
      resourceId: user.id,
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
      currentOrg: defaultOrg ? {
        id: defaultOrg.org.id,
        name: defaultOrg.org.name,
        slug: defaultOrg.org.slug,
        role: defaultOrg.role,
      } : null,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    console.error('Login failed:', error);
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
    });

    const refreshToken = generateRefreshToken();

    await prisma.session.create({
      data: {
        userId: user.id,
        refreshToken: hashRefreshToken(refreshToken),
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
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
      currentOrg: defaultOrg ? {
        id: defaultOrg.org.id,
        name: defaultOrg.org.name,
        slug: defaultOrg.org.slug,
        role: defaultOrg.role,
      } : null,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', details: error.issues });
    }
    console.error('MFA verification failed:', error);
    res.status(500).json({ error: 'MFA verification failed' });
  }
});

// Verify current password — used by the frontend's ConfirmModal before
// destructive operations (destroy VM, delete backups, etc.). Returns 200
// if the password matches, 401 if not. Does NOT issue a new token.
//
// Unified for both auth modes:
//   - Bootstrap users: verify against local argon2 hash
//   - SSO users (Keycloak): verify against Keycloak's token endpoint
//     via Resource Owner Password Credentials (ROPC) grant. The client
//     must have "Direct Access Grants" enabled in Keycloak for this.
bootstrapRouter.post('/verify-password', authenticate, async (req, res) => {
  try {
    const { password } = z.object({ password: z.string().min(1) }).parse(req.body);

    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { password: true, email: true },
    });

    if (!user) {
      return res.status(401).json({ error: 'User not found', code: 'USER_NOT_FOUND' });
    }

    // Local password exists → verify against argon2 hash
    if (user.password) {
      const isValid = await verifyPassword(user.password, password);
      if (!isValid) {
        return res.status(401).json({ error: 'Incorrect password', code: 'INVALID_PASSWORD' });
      }
      return res.json({ valid: true });
    }

    // No local password (SSO user) → verify against Keycloak token endpoint
    const { getAuthMode } = await import('../../middleware/auth.js');
    const { mode, issuerUrl, clientId } = await getAuthMode();
    if (mode !== 'keycloak' || !issuerUrl || !clientId) {
      return res.status(400).json({ error: 'No local password and no identity provider configured.' });
    }

    // ROPC grant: POST to Keycloak's token endpoint with the user's credentials
    const tokenUrl = `${issuerUrl}/protocol/openid-connect/token`;
    try {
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

      if (tokenRes.ok) {
        return res.json({ valid: true });
      }

      // 401 = wrong password, anything else = config issue
      if (tokenRes.status === 401 || tokenRes.status === 400) {
        return res.status(401).json({ error: 'Incorrect password', code: 'INVALID_PASSWORD' });
      }

      const errorBody = await tokenRes.text().catch(() => '');
      console.warn(`Keycloak ROPC verify failed (${tokenRes.status}):`, errorBody.slice(0, 200));
      return res.status(502).json({ error: 'Identity provider verification failed. Check Keycloak configuration.' });
    } catch (err: any) {
      console.error('Keycloak ROPC verify error:', err.message);
      return res.status(502).json({ error: 'Could not reach identity provider.' });
    }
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

    const user = await prisma.user.findUnique({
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
    await prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    await prisma.session.deleteMany({ where: { userId: user.id } });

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
    console.error('Password change failed:', error);
    res.status(500).json({ error: 'Password change failed' });
  }
});
