import { userRepository } from '../repositories/user.js';
import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { AppError } from '../middleware/error.js';
import { auditRequest } from '../services/audit.js';
import { anonymizeUserAccount } from '../services/user-deletion.js';

export const usersRouter: Router = Router();

// Delete / anonymize the current user's account (GDPR right to erasure).
usersRouter.delete('/me', authenticate, async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const { previousEmailDomain } = await anonymizeUserAccount(userId);

    await auditRequest(req, {
      action: 'USER_DELETED',
      resource: 'user',
      resourceId: userId,
      details: { anonymized: true, previousEmailDomain },
    });

    res.json({ message: 'User account deleted', userId });
  } catch (err) {
    next(err);
  }
});
