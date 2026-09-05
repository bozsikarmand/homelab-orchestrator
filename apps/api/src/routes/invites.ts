import { inviteRepository } from '../repositories/invite.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { userRepository } from '../repositories/user.js';
import { logger } from '../lib/logger.js';
import { Router } from 'express';
import crypto from 'crypto';
import { authenticate } from '../middleware/auth.js';
import { requireOrg } from '../middleware/rbac.js';
import { AppError } from '../middleware/error.js';
import { audit, getAuditContext } from '../services/audit.js';
import { z } from 'zod';

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(['MEMBER', 'ADMIN', 'OWNER']).default('MEMBER'),
});
import { sendInviteEmail } from '../services/email.js';

export const inviteRouter: Router = Router();

const INVITE_EXPIRY_DAYS = 7;

function generateInviteToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function getInviteExpiry(): Date {
  return new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000);
}

function asString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

// ---------------------------------------------------------------------------
// POST /invites/:orgId — Create an invite (org admin/owner only)
// ---------------------------------------------------------------------------
inviteRouter.post('/:orgId', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = asString(req.params.orgId);
    const { email, role } = inviteSchema.parse(req.body);

    if (!orgId) {
      throw new AppError(400, 'Organization ID is required', 'INVALID_INPUT');
    }

    if (!email || typeof email !== 'string') {
      throw new AppError(400, 'Email is required', 'INVALID_INPUT');
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check for existing pending invite to same email
    const existingInvite = await inviteRepository.findFirst({
      where: { orgId, email: normalizedEmail, status: 'PENDING' },
    });
    if (existingInvite) {
      throw new AppError(409, 'A pending invite already exists for this email', 'INVITE_EXISTS');
    }

    const token = generateInviteToken();
    const invite = await inviteRepository.create({
      data: {
        email: normalizedEmail,
        orgId,
        invitedById: req.user!.userId,
        role,
        token,
        status: 'PENDING',
        expiresAt: getInviteExpiry(),
      },
      include: {
        org: { select: { name: true, slug: true } },
      },
    });

    // Fetch inviter separately
    const inviter = await userRepository.findUnique({
      where: { id: req.user!.userId },
      select: { name: true, email: true },
    });

    // Send invite email (non-blocking — don't fail if SMTP is down)
    const appUrl = process.env.ORCHESTRATOR_PUBLIC_URL || process.env.APP_URL || '';
    if (appUrl) {
      const inviteUrl = `${appUrl.replace(/\/$/, '')}/invite/${token}`;
      sendInviteEmail(invite.email, inviteUrl, invite.org.name, inviter?.name).catch((err) => {
        logger.error('Failed to send invite email:', err);
      });
    }

    await audit(
      { ...getAuditContext(req), orgId },
      {
        action: 'INVITE_CREATED',
        resource: 'invite',
        resourceId: invite.id,
        details: { email: normalizedEmail, role },
      }
    );

    res.status(201).json({
      id: invite.id,
      email: invite.email,
      role: invite.role,
      status: invite.status,
      expiresAt: invite.expiresAt,
      invitedBy: inviter,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// GET /invites/:orgId — List invites for an org (admin/owner only)
// ---------------------------------------------------------------------------
inviteRouter.get('/:orgId', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const orgId = asString(req.params.orgId);
    const invites = await inviteRepository.findMany({
      where: { orgId },
      orderBy: { createdAt: 'desc' },
    });

    // Fetch inviters separately
    const inviterIds = [...new Set(invites.map((i) => i.invitedById))];
    const inviters = await userRepository.findMany({
      where: { id: { in: inviterIds } },
      select: { id: true, name: true, email: true },
    });
    const inviterMap = new Map(inviters.map((u) => [u.id, u]));

    res.json(invites.map((i) => ({ ...i, invitedBy: inviterMap.get(i.invitedById) || null })));
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// POST /invites/accept/:token — Accept an invite (public, creates org membership)
// ---------------------------------------------------------------------------
inviteRouter.post('/accept/:token', async (req, res, next) => {
  try {
    const token = asString(req.params.token);
    if (!token) {
      throw new AppError(400, 'Token is required', 'INVALID_INPUT');
    }

    const invite = await inviteRepository.findUnique({
      where: { token },
      include: { org: true },
    });

    if (!invite) {
      throw new AppError(404, 'Invite not found', 'INVITE_NOT_FOUND');
    }

    if (invite.status === 'ACCEPTED') {
      throw new AppError(409, 'Invite already accepted', 'INVITE_ALREADY_ACCEPTED');
    }

    if (invite.status === 'EXPIRED' || invite.expiresAt < new Date()) {
      await inviteRepository.update({ where: { id: invite.id }, data: { status: 'EXPIRED' } });
      throw new AppError(410, 'Invite has expired', 'INVITE_EXPIRED');
    }

    // Find or create user (in Keycloak mode the user logs in first, in bootstrap mode they register)
    // The frontend handles authentication before calling this endpoint.
    // We expect an access token in the Authorization header.
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'Authentication required to accept invite', 'UNAUTHORIZED');
    }

    const accessToken = authHeader.slice(7);

    // Validate token and extract userId (try bootstrap then Keycloak)
    let userId: string | undefined;
    try {
      const { verifyBootstrapToken } = await import('../utils/jwt.js');
      const payload = verifyBootstrapToken(accessToken);
      userId = payload.userId;
    } catch {
      const { verifyKeycloakToken } = await import('../utils/jwt.js');
      const { ConfigService } = await import('../services/config.js');
      const configService = new ConfigService();
      const keycloakConfig = await configService.getConfig('auth.keycloak');
      if (keycloakConfig) {
        const parsed =
          typeof keycloakConfig === 'string' ? JSON.parse(keycloakConfig) : keycloakConfig;
        const payload = await verifyKeycloakToken(accessToken, parsed.issuerUrl, parsed.clientId);
        const profile = await import('../utils/jwt.js').then((m) =>
          m.extractKeycloakProfile(payload)
        );
        const user = await userRepository.findFirst({
          where: { OR: [{ oidcSubject: profile.sub }, { email: profile.email }] },
        });
        userId = user?.id;
      }
    }

    if (!userId) {
      throw new AppError(401, 'Invalid authentication token', 'UNAUTHORIZED');
    }

    // Verify email matches invite
    const user = await userRepository.findUnique({ where: { id: userId } });
    if (!user || user.email.toLowerCase() !== invite.email.toLowerCase()) {
      throw new AppError(403, 'Invite email does not match authenticated user', 'EMAIL_MISMATCH');
    }

    // Add user to org
    await orgMemberRepository.upsert({
      where: { orgId_userId: { orgId: invite.orgId, userId } },
      create: { orgId: invite.orgId, userId, role: invite.role },
      update: { role: invite.role },
    });

    await inviteRepository.update({
      where: { id: invite.id },
      data: { status: 'ACCEPTED', acceptedAt: new Date() },
    });

    await audit(
      { ...getAuditContext(req), orgId: invite.orgId },
      {
        action: 'INVITE_ACCEPTED',
        resource: 'invite',
        resourceId: invite.id,
        details: { email: invite.email, role: invite.role, userId },
      }
    );

    res.json({ status: 'accepted', orgId: invite.orgId, role: invite.role });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// DELETE /invites/:orgId/:id — Revoke an invite (admin/owner only)
// ---------------------------------------------------------------------------
inviteRouter.delete('/:orgId/:id', authenticate, requireOrg('ADMIN'), async (req, res, next) => {
  try {
    const id = asString(req.params.id);
    const orgId = asString(req.params.orgId);

    if (!id) {
      throw new AppError(400, 'Invite ID is required', 'INVALID_INPUT');
    }

    const invite = await inviteRepository.findFirst({
      where: { id, orgId },
    });

    if (!invite) {
      throw new AppError(404, 'Invite not found', 'INVITE_NOT_FOUND');
    }

    if (invite.status !== 'PENDING') {
      throw new AppError(409, 'Only pending invites can be revoked', 'INVITE_NOT_PENDING');
    }

    await inviteRepository.update({
      where: { id },
      data: { status: 'EXPIRED' },
    });

    await audit(
      { ...getAuditContext(req), orgId },
      {
        action: 'INVITE_REVOKED',
        resource: 'invite',
        resourceId: id,
        details: { email: invite.email },
      }
    );

    res.json({ status: 'revoked' });
  } catch (err) {
    next(err);
  }
});
