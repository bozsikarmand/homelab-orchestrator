import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { hashPassword, verifyPassword } from '../utils/password.js';
import {
  generateAccessToken,
  generateRefreshToken,
  getRefreshTokenExpiry,
} from '../utils/jwt.js';
import { authenticate } from '../middleware/auth.js';
import { audit, getAuditContext } from '../services/audit.js';
import { hasMfaEnabled } from '../services/mfa.js';
import { setAuthCookies, clearAuthCookies } from '../utils/cookies.js';
import { exchangeRateLimit } from '../middleware/rateLimit.js';

export const authRouter: Router = Router();

// Get current auth mode (public — needed by frontend to decide login flow)
authRouter.get('/mode', async (_req, res) => {
  try {
    const { ConfigService } = await import('../services/config.js');
    const configService = new ConfigService();
    const keycloakConfig = await configService.getConfig('auth.keycloak');

    if (keycloakConfig) {
      const parsed = typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
      if (parsed.enabled && parsed.issuerUrl && parsed.clientId) {
        return res.json({
          mode: 'keycloak',
          issuerUrl: parsed.issuerUrl,
          clientId: parsed.clientId,
          realm: parsed.realm || 'homelab',
        });
      }
    }

    res.json({ mode: 'bootstrap' });
  } catch {
    res.json({ mode: 'bootstrap' });
  }
});

// Keycloak token exchange — frontend sends Keycloak access token, gets user info + org context
authRouter.post('/keycloak/exchange', exchangeRateLimit, async (req, res) => {
  try {
    const { token, idToken, nonce } = req.body;
    if (!token) {
      return res.status(400).json({ error: 'Keycloak token required' });
    }

    const { ConfigService } = await import('../services/config.js');
    const configService = new ConfigService();
    const keycloakConfig = await configService.getConfig('auth.keycloak');
    if (!keycloakConfig) {
      return res.status(400).json({ error: 'Keycloak not configured' });
    }

    const parsed = typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
    if (!parsed.clientId) {
      return res.status(500).json({ error: 'Keycloak clientId not configured' });
    }

    const { verifyKeycloakToken, extractKeycloakProfile } = await import('../utils/jwt.js');
    const payload = await verifyKeycloakToken(token, parsed.issuerUrl, parsed.clientId);
    const profile = extractKeycloakProfile(payload);

    // Require verified email to prevent account takeover via email matching
    if (!profile.emailVerified) {
      return res.status(403).json({ error: 'Email not verified in identity provider' });
    }

    // Validate nonce from id_token if provided (replay protection)
    if (idToken && nonce) {
      try {
        const idPayload = await verifyKeycloakToken(idToken, parsed.issuerUrl, parsed.clientId);
        if (idPayload.nonce !== nonce) {
          return res.status(400).json({ error: 'Nonce mismatch — possible token replay' });
        }
      } catch (err) {
        console.warn('Nonce validation failed (id_token verification error):', err instanceof Error ? err.message : err);
      }
    }

    // Find or create user
    let provisioningAction: 'returning' | 'linked_existing' | 'new_user' = 'returning';

    let user = await prisma.user.findFirst({
      where: { OR: [{ oidcSubject: profile.sub }, { email: profile.email }] },
      include: {
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });

    if (user && !user.oidcSubject) {
      provisioningAction = 'linked_existing';
      await prisma.user.update({
        where: { id: user.id },
        data: { oidcSubject: profile.sub, name: profile.name },
      });
    }

    if (!user) {
      provisioningAction = 'new_user';
      const newUser = await prisma.user.create({
        data: {
          email: profile.email,
          name: profile.name,
          oidcSubject: profile.sub,
          isActive: true,
          isPlatformAdmin: false,
        },
      });

      const defaultOrg = await prisma.organization.findFirst({ where: { slug: 'default' } });
      if (defaultOrg) {
        await prisma.orgMember.create({
          data: { orgId: defaultOrg.id, userId: newUser.id, role: 'MEMBER' },
        }).catch(() => {});
      }

      user = await prisma.user.findUniqueOrThrow({
        where: { id: newUser.id },
        include: {
          orgMemberships: {
            include: { org: { select: { id: true, name: true, slug: true } } },
          },
        },
      });
    }

    if (!user.isActive) {
      return res.status(401).json({ error: 'Account is disabled' });
    }

    const defaultOrg = user.orgMemberships[0];

    // Generate session tokens + set cookies (same as login)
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
        refreshToken,
        expiresAt: getRefreshTokenExpiry(),
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      },
    });

    setAuthCookies(res, accessToken, refreshToken);

    await audit({ ...getAuditContext(req), userId: user.id, orgId: defaultOrg?.org.id }, {
      action: 'LOGIN',
      resource: 'auth',
      resourceId: user.id,
      details: {
        provider: 'keycloak',
        provisioningAction,
        oidcSubject: profile.sub,
        email: profile.email,
      },
    });

    res.json({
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
    console.error('Keycloak exchange failed:', error);
    res.status(401).json({ error: 'Invalid Keycloak token' });
  }
});

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).regex(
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
authRouter.post('/register', async (req, res) => {
  try {
    const data = registerSchema.parse(req.body);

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
        refreshToken,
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
authRouter.post('/login', async (req, res) => {
  try {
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
        refreshToken,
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
authRouter.post('/mfa-verify', authenticate, async (req, res) => {
  try {
    const schema = z.object({
      code: z.string().length(6),
    });

    const { code } = schema.parse(req.body);
    const { validateTotp } = await import('../services/mfa.js');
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
        refreshToken,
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

// Switch org context
authRouter.post('/switch-org', authenticate, async (req, res) => {
  try {
    const { orgId } = req.body;
    if (!orgId) {
      return res.status(400).json({ error: 'orgId is required' });
    }

    const member = await prisma.orgMember.findUnique({
      where: { orgId_userId: { orgId, userId: req.user!.userId } },
      include: { org: { select: { id: true, name: true, slug: true } } },
    });

    if (!member) {
      return res.status(403).json({ error: 'Not a member of this organization' });
    }

    const accessToken = generateAccessToken({
      userId: req.user!.userId,
      email: req.user!.email,
      orgId: member.org.id,
      orgRole: member.role,
    });

    // Set access token cookie (refresh token stays the same)
    res.cookie('accessToken', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 15 * 60 * 1000,
      path: '/',
    });
    res.json({
      accessToken,
      currentOrg: {
        id: member.org.id,
        name: member.org.name,
        slug: member.org.slug,
        role: member.role,
      },
    });
  } catch (error) {
    console.error('Org switch failed:', error);
    res.status(500).json({ error: 'Failed to switch organization' });
  }
});

// Refresh token
authRouter.post('/refresh', async (req, res) => {
  try {
    // Read refresh token from body (legacy) or cookie (httpOnly)
    const refreshToken = req.body.refreshToken || req.cookies?.refreshToken;
    if (!refreshToken) {
      return res.status(400).json({ error: 'Refresh token required' });
    }

    const session = await prisma.session.findUnique({
      where: { refreshToken },
      include: {
        user: {
          include: {
            orgMemberships: {
              include: { org: { select: { id: true, name: true, slug: true } } },
            },
          },
        },
      },
    });

    if (!session) {
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    if (session.expiresAt < new Date()) {
      await prisma.session.delete({ where: { id: session.id } });
      return res.status(401).json({ error: 'Refresh token expired' });
    }

    if (!session.user.isActive) {
      return res.status(401).json({ error: 'Account is disabled' });
    }

    const defaultOrg = session.user.orgMemberships[0];

    const accessToken = generateAccessToken({
      userId: session.user.id,
      email: session.user.email,
      orgId: defaultOrg?.org.id,
      orgRole: defaultOrg?.role,
    });

    const newRefreshToken = generateRefreshToken();
    await prisma.session.update({
      where: { id: session.id },
      data: {
        refreshToken: newRefreshToken,
        expiresAt: getRefreshTokenExpiry(),
      },
    });

    setAuthCookies(res, accessToken, newRefreshToken);
    res.json({ accessToken, refreshToken: newRefreshToken });
  } catch (error) {
    console.error('Token refresh failed:', error);
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// Logout
authRouter.post('/logout', authenticate, async (req, res) => {
  try {
    const refreshToken = req.body.refreshToken || req.cookies?.refreshToken;

    if (refreshToken) {
      await prisma.session.deleteMany({
        where: { refreshToken, userId: req.user!.userId },
      });
    } else {
      await prisma.session.deleteMany({
        where: { userId: req.user!.userId },
      });
    }

    await audit(getAuditContext(req), {
      action: 'LOGOUT',
      resource: 'auth',
      resourceId: req.user!.userId,
    });

    clearAuthCookies(res);
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout failed:', error);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// Get current user
authRouter.get('/me', authenticate, async (req, res) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: {
        id: true,
        email: true,
        name: true,
        isPlatformAdmin: true,
        createdAt: true,
        orgMemberships: {
          include: { org: { select: { id: true, name: true, slug: true } } },
        },
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      ...user,
      orgs: user.orgMemberships.map((m) => ({
        id: m.org.id,
        name: m.org.name,
        slug: m.org.slug,
        role: m.role,
      })),
    });
  } catch (error) {
    console.error('Failed to get user:', error);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

// Change password
authRouter.post('/change-password', authenticate, async (req, res) => {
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
