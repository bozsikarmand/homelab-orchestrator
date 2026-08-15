import { prisma } from '../lib/prisma.js';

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
