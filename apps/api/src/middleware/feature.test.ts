import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Request, Response, NextFunction } from 'express';
import { requireFeature } from './feature.js';
import { organizationRepository } from '../repositories/organization.js';
import { isBillingEnabled } from '../services/billing.js';

vi.mock('../repositories/organization.js', () => ({
  organizationRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../services/billing.js', () => ({
  isBillingEnabled: vi.fn(),
  PLAN_LIMITS: {
    FREE: { features: ['basic_deploy'] },
    PRO: { features: ['basic_deploy', 'api_keys', 'mfa'] },
    ENTERPRISE: { features: ['basic_deploy', 'sso', 'saml', 'audit_export', 'custom_providers'] },
  },
}));

function mockReq(overrides: Partial<Request> = {}): Request {
  return {
    params: {},
    body: {},
    ...overrides,
  } as unknown as Request;
}

function mockRes(): Response {
  const res = {
    statusCode: 200,
    jsonBody: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.jsonBody = body;
      return this;
    },
  };
  return res as unknown as Response;
}

describe('requireFeature middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('allows the request when billing is not enabled', async () => {
    vi.mocked(isBillingEnabled).mockReturnValue(false);
    const next = vi.fn() as NextFunction;
    const middleware = requireFeature('audit_export');
    await middleware(mockReq(), mockRes(), next);
    expect(next).toHaveBeenCalled();
  });

  it('returns 400 when no orgId can be resolved', async () => {
    vi.mocked(isBillingEnabled).mockReturnValue(true);
    const res = mockRes();
    const next = vi.fn() as NextFunction;
    const middleware = requireFeature('audit_export');
    await middleware(mockReq(), res, next);
    expect(res.statusCode).toBe(400);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 404 when the organization does not exist', async () => {
    vi.mocked(isBillingEnabled).mockReturnValue(true);
    vi.mocked(organizationRepository.findUnique).mockResolvedValue(null);
    const res = mockRes();
    const next = vi.fn() as NextFunction;
    const middleware = requireFeature('audit_export');
    await middleware(mockReq({ params: { orgId: 'org-1' } }), res, next);
    expect(organizationRepository.findUnique).toHaveBeenCalledWith({
      where: { id: 'org-1' },
      select: { plan: true },
    });
    expect(res.statusCode).toBe(404);
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 403 when the plan does not include the feature', async () => {
    vi.mocked(isBillingEnabled).mockReturnValue(true);
    vi.mocked(organizationRepository.findUnique).mockResolvedValue({ plan: 'PRO' });
    const res = mockRes();
    const next = vi.fn() as NextFunction;
    const middleware = requireFeature('audit_export');
    await middleware(mockReq({ params: { orgId: 'org-1' } }), res, next);
    expect(res.statusCode).toBe(403);
    expect(res.jsonBody).toMatchObject({ feature: 'audit_export' });
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next when the plan includes the feature', async () => {
    vi.mocked(isBillingEnabled).mockReturnValue(true);
    vi.mocked(organizationRepository.findUnique).mockResolvedValue({ plan: 'ENTERPRISE' });
    const next = vi.fn() as NextFunction;
    const middleware = requireFeature('saml');
    await middleware(mockReq({ params: { orgId: 'org-1' } }), mockRes(), next);
    expect(next).toHaveBeenCalled();
  });

  it('resolves orgId from the request body when params are missing', async () => {
    vi.mocked(isBillingEnabled).mockReturnValue(true);
    vi.mocked(organizationRepository.findUnique).mockResolvedValue({ plan: 'ENTERPRISE' });
    const next = vi.fn() as NextFunction;
    const middleware = requireFeature('sso');
    await middleware(mockReq({ body: { orgId: 'org-body' } }), mockRes(), next);
    expect(organizationRepository.findUnique).toHaveBeenCalledWith({
      where: { id: 'org-body' },
      select: { plan: true },
    });
    expect(next).toHaveBeenCalled();
  });
});
