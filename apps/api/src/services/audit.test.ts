import { describe, it, expect } from 'vitest';
import { Request } from 'express';
import { getAuditContext } from './audit.js';

describe('Audit service', () => {
  describe('getAuditContext', () => {
    it('should extract user info from request', () => {
      const mockReq = {
        user: {
          userId: 'user-123',
          email: 'test@example.com',
          orgId: 'org-456',
        },
        ip: '192.168.1.1',
        headers: {
          'user-agent': 'Mozilla/5.0 Test Browser',
        },
      } as unknown as Partial<Request>;

      const context = getAuditContext(mockReq as Request);

      expect(context.userId).toBe('user-123');
      expect(context.userEmail).toBe('test@example.com');
      expect(context.orgId).toBe('org-456');
      expect(context.ipAddress).toBe('192.168.1.1');
      expect(context.userAgent).toBe('Mozilla/5.0 Test Browser');
    });

    it('should handle missing user', () => {
      const mockReq = {
        ip: '10.0.0.1',
        headers: {},
      } as Partial<Request>;

      const context = getAuditContext(mockReq as Request);

      expect(context.userId).toBeUndefined();
      expect(context.userEmail).toBeUndefined();
      expect(context.ipAddress).toBe('10.0.0.1');
    });

    it('should use socket address when ip is not available', () => {
      const mockReq = {
        socket: {
          remoteAddress: '172.16.0.1',
        },
        headers: {},
      } as Partial<Request>;

      const context = getAuditContext(mockReq as Request);

      expect(context.ipAddress).toBe('172.16.0.1');
    });

    it('should handle missing headers gracefully', () => {
      const mockReq = {
        ip: '127.0.0.1',
        headers: {},
      } as Partial<Request>;

      const context = getAuditContext(mockReq as Request);

      expect(context.userAgent).toBeUndefined();
    });
  });
});
