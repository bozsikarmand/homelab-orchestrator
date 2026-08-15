import { prisma } from '../lib/prisma.js';
import { backupRepository } from './backup.js';
import { backupIntegrityReportRepository } from './backupIntegrityReport.js';

export const organizationRepository = prisma.organization;

export async function createOrganizationWithOwner(
  input: { name: string; slug: string },
  ownerId: string
) {
  return prisma.$transaction(async (tx) => {
    const org = await tx.organization.create({ data: input });
    await tx.orgMember.create({
      data: {
        orgId: org.id,
        userId: ownerId,
        role: 'OWNER',
      },
    });
    return org;
  });
}

export async function deleteOrganizationWithDependencies(orgId: string) {
  return prisma.$transaction([
    backupRepository.deleteMany({ where: { orgId } }),
    backupIntegrityReportRepository.deleteMany({ where: { orgId } }),
    organizationRepository.delete({ where: { id: orgId } }),
  ]);
}

export async function createBootstrapInstance(input: {
  email: string;
  password: string;
  name: string;
}) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: input.email,
        password: input.password,
        name: input.name,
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
}
