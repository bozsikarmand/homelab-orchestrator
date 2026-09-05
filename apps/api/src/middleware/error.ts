import { logger } from '../lib/logger.js';
import { captureException } from '../lib/error-tracking.js';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';

export class AppError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function errorHandler(err: Error, _req: Request, res: Response, _next: NextFunction) {
  logger.error('Error:', err);
  // Optional error tracking (no-op without SENTRY_DSN).
  captureException(err);

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        message: err.message,
        code: err.code,
      },
    });
  }

  // Zod validation errors (F-P2-003, F-P2-018)
  if (err instanceof z.ZodError) {
    return res.status(400).json({
      error: {
        message: 'Validation failed',
        code: 'VALIDATION_ERROR',
        issues: err.issues,
      },
    });
  }

  // Prisma errors
  if (err.name === 'PrismaClientKnownRequestError') {
    return res.status(400).json({
      error: {
        message: 'Database error',
        code: 'DATABASE_ERROR',
      },
    });
  }

  // Default error
  res.status(500).json({
    error: {
      message: 'Internal server error',
      code: 'INTERNAL_ERROR',
    },
  });
}
