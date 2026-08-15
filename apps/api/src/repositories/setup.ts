import { prisma } from '../lib/prisma.js';
import { userRepository } from './user.js';
import { organizationRepository } from './organization.js';
import { orgMemberRepository } from './orgMember.js';
import { providerRepository } from './provider.js';
import { serverRepository } from './server.js';

export interface ProviderSetupConfig {
  type: string;
  name: string;
  credentials: Record<string, unknown>;
}

export async function createInitialSetup(input: {
  name: string;
  email: string;
  password: string;
  orgName: string;
  orgSlug: string;
  providerConfig?: ProviderSetupConfig | null;
}) {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        name: input.name,
        email: input.email,
        password: input.password,
        isPlatformAdmin: true,
        isActive: true,
      },
    });

    const org = await tx.organization.create({
      data: {
        name: input.orgName,
        slug: input.orgSlug,
        plan: 'FREE',
      },
    });

    await tx.orgMember.create({
      data: {
        orgId: org.id,
        userId: user.id,
        role: 'OWNER',
      },
    });

    if (input.providerConfig) {
      const providerConfig = input.providerConfig;
      const provider = await tx.provider.create({
        data: {
          orgId: org.id,
          type: providerConfig.type as any,
          name: providerConfig.name,
          credentials: providerConfig.credentials as any,
          status: 'CONNECTED',
        },
      });

      const creds = providerConfig.credentials as Record<string, any>;
      const endpoint = (creds.endpoint as string) || '';
      const hostname = endpoint.replace(/^https?:\/\//, '').replace(/:\d+\/?$/, '');

      await tx.server.create({
        data: {
          orgId: org.id,
          providerId: provider.id,
          name: creds.defaultNode || providerConfig.name,
          ipAddress: hostname,
          sshUser: 'root',
          status: 'CONNECTED',
        },
      });
    }

    return { user, org };
  });
}
