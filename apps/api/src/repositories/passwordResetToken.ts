import { prisma } from '../lib/prisma.js';

export const passwordResetTokenRepository = prisma.passwordResetToken;
