import { prisma } from '../lib/prisma.js';
import { passwordResetTokenRepository } from './passwordResetToken.js';

export const userRepository = prisma.user;

export async function resetPassword(userId: string, tokenId: string, hashedPassword: string) {
  return prisma.$transaction([
    userRepository.update({
      where: { id: userId },
      data: { password: hashedPassword },
    }),
    passwordResetTokenRepository.update({
      where: { id: tokenId },
      data: { usedAt: new Date() },
    }),
  ]);
}
