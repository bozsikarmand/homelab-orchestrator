import { orgMemberRepository } from '../repositories/orgMember.js';
import { serverRepository } from '../repositories/server.js';
import { serviceRepository } from '../repositories/service.js';
import { serviceMemberRepository } from '../repositories/serviceMember.js';
import { Request, Response, NextFunction } from 'express';
import { OrgRole, ServiceRole } from '../generated/prisma/client.js';
import { AppError } from './error.js';

const SERVICE_ROLE_HIERARCHY: Record<ServiceRole, number> = {
  ADMIN: 3,
  MEMBER: 2,
  VIEWER: 1,
};

const ROLE_HIERARCHY: Record<OrgRole, number> = {
  OWNER: 4,
  ADMIN: 3,
  MEMBER: 2,
  VIEWER: 1,
};

declare global {
  namespace Express {
    interface Request {
      orgMember?: {
        orgId: string;
        role: OrgRole;
      };
    }
  }
}

interface AccessUser {
  userId: string;
  isPlatformAdmin: boolean;
}

/**
 * Require platform admin privileges.
 */
export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user?.isPlatformAdmin) {
    return next(new AppError(403, 'Platform admin access required', 'FORBIDDEN'));
  }
  next();
}

/**
 * Require org membership for the org currently selected by the caller
 * (req.user.orgId). Use this for resources that are not addressed by a
 * path parameter but are scoped to the user's active organization.
 */
export function requireCurrentOrg(minRole: OrgRole = 'VIEWER') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      const orgId = req.user?.orgId;
      if (!userId || !orgId) {
        return next(new AppError(400, 'Organization context required', 'ORG_REQUIRED'));
      }

      if (req.user?.isPlatformAdmin) {
        req.orgMember = { orgId, role: 'OWNER' };
        return next();
      }

      const member = await orgMemberRepository.findUnique({
        where: { orgId_userId: { orgId, userId } },
      });

      if (!member) {
        return next(new AppError(403, 'Not a member of this organization', 'FORBIDDEN'));
      }

      if (ROLE_HIERARCHY[member.role] < ROLE_HIERARCHY[minRole]) {
        return next(new AppError(403, `Requires ${minRole} role or higher`, 'FORBIDDEN'));
      }

      req.orgMember = { orgId, role: member.role };
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Require org membership with minimum role.
 * Reads orgId only from req.params.orgId. Never falls back to req.user.orgId,
 * because the JWT org claim is the user's default/current org and can be
 * different from the organization owning the resource being accessed.
 */
export function requireOrg(minRole: OrgRole = 'VIEWER') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
      }

      const orgId = (req.params as Record<string, string>).orgId;
      if (!orgId) {
        return next(new AppError(400, 'Organization context required', 'ORG_REQUIRED'));
      }

      // Platform admins bypass org checks
      if (req.user?.isPlatformAdmin) {
        req.orgMember = { orgId, role: 'OWNER' };
        return next();
      }

      const member = await orgMemberRepository.findUnique({
        where: { orgId_userId: { orgId, userId } },
      });

      if (!member) {
        return next(new AppError(403, 'Not a member of this organization', 'FORBIDDEN'));
      }

      if (ROLE_HIERARCHY[member.role] < ROLE_HIERARCHY[minRole]) {
        return next(new AppError(403, `Requires ${minRole} role or higher`, 'FORBIDDEN'));
      }

      req.orgMember = { orgId, role: member.role };
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Require access to a specific server (via org membership).
 * Reads serverId from req.params.serverId or req.params.id.
 */
export function requireServerAccess(minRole: OrgRole = 'VIEWER') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
      }

      const serverId =
        (req.params as Record<string, string>).serverId ||
        (req.params as Record<string, string>).id;
      if (!serverId) {
        return next(new AppError(400, 'Server ID required', 'MISSING_PARAM'));
      }

      const server = await serverRepository.findUnique({
        where: { id: serverId },
        select: { orgId: true },
      });

      if (!server) {
        return next(new AppError(404, 'Server not found', 'NOT_FOUND'));
      }

      // Platform admins bypass
      if (req.user?.isPlatformAdmin) {
        req.orgMember = { orgId: server.orgId, role: 'OWNER' };
        return next();
      }

      const member = await orgMemberRepository.findUnique({
        where: { orgId_userId: { orgId: server.orgId, userId } },
      });

      if (!member) {
        return next(new AppError(403, 'No access to this server', 'FORBIDDEN'));
      }

      if (ROLE_HIERARCHY[member.role] < ROLE_HIERARCHY[minRole]) {
        return next(new AppError(403, `Requires ${minRole} role or higher`, 'FORBIDDEN'));
      }

      req.orgMember = { orgId: server.orgId, role: member.role };
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Require access to a specific service (via org membership).
 */
export function requireServiceAccess(minRole: OrgRole = 'VIEWER') {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) {
        return next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
      }

      const serviceId =
        (req.params as Record<string, string>).serviceId ||
        (req.params as Record<string, string>).id;
      if (!serviceId) {
        return next(new AppError(400, 'Service ID required', 'MISSING_PARAM'));
      }

      const service = await serviceRepository.findUnique({
        where: { id: serviceId },
        select: { orgId: true },
      });

      if (!service) {
        return next(new AppError(404, 'Service not found', 'NOT_FOUND'));
      }

      // Platform admins bypass
      if (req.user?.isPlatformAdmin) {
        req.orgMember = { orgId: service.orgId, role: 'OWNER' };
        return next();
      }

      const member = await orgMemberRepository.findUnique({
        where: { orgId_userId: { orgId: service.orgId, userId } },
      });

      if (!member) {
        return next(new AppError(403, 'No access to this service', 'FORBIDDEN'));
      }

      // Org OWNER/ADMIN bypass per-service restrictions
      if (['OWNER', 'ADMIN'].includes(member.role)) {
        req.orgMember = { orgId: service.orgId, role: member.role };
        return next();
      }

      // For MEMBER/VIEWER org roles, check per-service membership
      if (member.role === 'MEMBER' || member.role === 'VIEWER') {
        const serviceMember = await serviceMemberRepository.findUnique({
          where: { serviceId_userId: { serviceId, userId } },
        });

        if (!serviceMember) {
          return next(new AppError(403, 'No access to this service', 'FORBIDDEN'));
        }

        if (
          SERVICE_ROLE_HIERARCHY[serviceMember.role] <
          SERVICE_ROLE_HIERARCHY[minRole as ServiceRole]
        ) {
          return next(new AppError(403, `Requires ${minRole} service role or higher`, 'FORBIDDEN'));
        }
      }

      req.orgMember = { orgId: service.orgId, role: member.role };
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Standalone service access check for non-Express contexts (e.g. WebSocket
 * terminal upgrade). Mirrors the logic in requireServiceAccess.
 */
export async function canAccessService(
  user: AccessUser,
  serviceId: string,
  minRole: OrgRole = 'VIEWER'
): Promise<boolean> {
  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    select: { orgId: true },
  });

  if (!service) return false;

  if (user.isPlatformAdmin) return true;

  const member = await orgMemberRepository.findUnique({
    where: { orgId_userId: { orgId: service.orgId, userId: user.userId } },
  });

  if (!member) return false;

  if (ROLE_HIERARCHY[member.role] < ROLE_HIERARCHY[minRole]) return false;

  // Org OWNER/ADMIN bypass per-service restrictions
  if (['OWNER', 'ADMIN'].includes(member.role)) return true;

  // For MEMBER/VIEWER org roles, check per-service membership
  const serviceMember = await serviceMemberRepository.findUnique({
    where: { serviceId_userId: { serviceId, userId: user.userId } },
  });

  if (!serviceMember) return false;

  return (
    SERVICE_ROLE_HIERARCHY[serviceMember.role] >= SERVICE_ROLE_HIERARCHY[minRole as ServiceRole]
  );
}
