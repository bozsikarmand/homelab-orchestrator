import { describe, it, expect } from 'vitest';
import { z } from 'zod';

// Validation schemas used across the API
const emailSchema = z.string().email();
const passwordSchema = z.string().min(8);
const orgNameSchema = z.string().min(3).max(100);

describe('Validation schemas', () => {
  describe('email validation', () => {
    it('should accept valid email addresses', () => {
      const validEmails = [
        'test@example.com',
        'user.name@domain.org',
        'admin+tag@company.co.uk',
      ];

      for (const email of validEmails) {
        expect(() => emailSchema.parse(email)).not.toThrow();
      }
    });

    it('should reject invalid email addresses', () => {
      const invalidEmails = [
        'notanemail',
        '@nodomain.com',
        'missing@.com',
        'spaces in@email.com',
      ];

      for (const email of invalidEmails) {
        expect(() => emailSchema.parse(email)).toThrow();
      }
    });
  });

  describe('password validation', () => {
    it('should accept passwords with 8+ characters', () => {
      const validPasswords = [
        '12345678',
        'password123',
        'aVeryLongPasswordThatIsSecure',
      ];

      for (const password of validPasswords) {
        expect(() => passwordSchema.parse(password)).not.toThrow();
      }
    });

    it('should reject passwords with less than 8 characters', () => {
      const invalidPasswords = ['short', '1234567', 'abc'];

      for (const password of invalidPasswords) {
        expect(() => passwordSchema.parse(password)).toThrow();
      }
    });
  });

  describe('organization name validation', () => {
    it('should accept valid organization names', () => {
      const validNames = [
        'Company ABC',
        'My Organization',
        'Test Org 123',
      ];

      for (const name of validNames) {
        expect(() => orgNameSchema.parse(name)).not.toThrow();
      }
    });

    it('should reject names that are too short', () => {
      expect(() => orgNameSchema.parse('AB')).toThrow();
      expect(() => orgNameSchema.parse('')).toThrow();
    });

    it('should reject names that are too long', () => {
      const longName = 'A'.repeat(101);
      expect(() => orgNameSchema.parse(longName)).toThrow();
    });
  });
});

// Job type validation
const jobTypeSchema = z.enum([
  'ADOPT_SERVER',
  'HARDEN_SERVER',
  'DEPLOY_SERVICE',
  'DESTROY_SERVICE',
  'START_SERVICE',
  'STOP_SERVICE',
  'RESTART_SERVICE',
]);

describe('Job type validation', () => {
  it('should accept valid job types', () => {
    const validTypes = [
      'ADOPT_SERVER',
      'DEPLOY_SERVICE',
      'DESTROY_SERVICE',
    ];

    for (const type of validTypes) {
      expect(() => jobTypeSchema.parse(type)).not.toThrow();
    }
  });

  it('should reject invalid job types', () => {
    const invalidTypes = [
      'INVALID',
      'adopt_server',
      '',
    ];

    for (const type of invalidTypes) {
      expect(() => jobTypeSchema.parse(type)).toThrow();
    }
  });
});

// Org member role validation
const roleSchema = z.enum(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER']);

describe('Role validation', () => {
  it('should accept valid roles', () => {
    expect(() => roleSchema.parse('OWNER')).not.toThrow();
    expect(() => roleSchema.parse('ADMIN')).not.toThrow();
    expect(() => roleSchema.parse('MEMBER')).not.toThrow();
    expect(() => roleSchema.parse('VIEWER')).not.toThrow();
  });

  it('should reject invalid roles', () => {
    expect(() => roleSchema.parse('SUPERUSER')).toThrow();
    expect(() => roleSchema.parse('admin')).toThrow();
  });
});
