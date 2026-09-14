import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../repositories/alert.js', () => ({
  alertRepository: {
    findFirst: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue({ id: 'alert-1' }),
    update: vi.fn().mockResolvedValue({}),
    deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
  },
}));

vi.mock('../repositories/alertRule.js', () => ({
  alertRuleRepository: {
    findMany: vi.fn().mockResolvedValue([]),
    count: vi.fn().mockResolvedValue(0),
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../repositories/backup.js', () => ({ backupRepository: {} }));
vi.mock('../repositories/healthCheckResult.js', () => ({
  healthCheckResultRepository: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
}));
vi.mock('../repositories/server.js', () => ({ serverRepository: {} }));
vi.mock('../repositories/service.js', () => ({ serviceRepository: {} }));
vi.mock('../repositories/serviceLog.js', () => ({
  serviceLogRepository: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
}));

vi.mock('./alert-notifier.js', () => ({
  notifyAlert: vi.fn().mockResolvedValue(undefined),
  notifyAlertResolved: vi.fn().mockResolvedValue(undefined),
}));

import { alertRepository } from '../repositories/alert.js';
import { alertRuleRepository } from '../repositories/alertRule.js';
import { healthCheckResultRepository } from '../repositories/healthCheckResult.js';
import { serviceLogRepository } from '../repositories/serviceLog.js';
import { notifyAlert, notifyAlertResolved } from './alert-notifier.js';
import { MonitorService } from './monitor.js';

const findFirstAlert = alertRepository.findFirst as unknown as ReturnType<typeof vi.fn>;
const createAlert = alertRepository.create as unknown as ReturnType<typeof vi.fn>;
const updateAlert = alertRepository.update as unknown as ReturnType<typeof vi.fn>;
const findRules = alertRuleRepository.findMany as unknown as ReturnType<typeof vi.fn>;

const monitor = new MonitorService();

function result(overrides: Record<string, unknown> = {}) {
  return {
    targetType: 'SERVER',
    targetId: 'srv-1',
    targetName: 'node-1',
    status: 'UP',
    latencyMs: 10,
    statusCode: 200,
    error: null,
    metadata: null,
    checkedAt: new Date(),
    ...overrides,
  } as any;
}

function rule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rule-1',
    name: 'CPU high',
    targetType: 'SERVER',
    targetId: null,
    metric: 'cpu',
    operator: 'GT',
    threshold: 0.9,
    severity: 'WARNING',
    cooldownMinutes: 15,
    channels: ['in_app'],
    enabled: true,
    ...overrides,
  } as any;
}

beforeEach(() => {
  vi.clearAllMocks();
  findFirstAlert.mockResolvedValue(null);
});

describe('evaluateAlerts', () => {
  it('fires a new alert with a descriptive message when the condition holds', async () => {
    findRules.mockResolvedValue([rule()]);
    await monitor.evaluateAlerts([result({ metadata: { cpuUsage: 0.95 } })]);

    expect(createAlert).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ruleId: 'rule-1',
        severity: 'WARNING',
        title: 'CPU high: node-1',
        message: 'cpu is 0.95 (threshold: GT 0.9)',
      }),
    });
    expect(notifyAlert).toHaveBeenCalled();
  });

  it('skips firing while an existing alert is within its cooldown', async () => {
    findRules.mockResolvedValue([rule()]);
    findFirstAlert.mockResolvedValue({ id: 'a-old', firedAt: new Date() });
    await monitor.evaluateAlerts([result({ metadata: { cpuUsage: 0.99 } })]);

    expect(createAlert).not.toHaveBeenCalled();
    expect(notifyAlert).not.toHaveBeenCalled();
  });

  it('does not create a duplicate after the cooldown window passes', async () => {
    findRules.mockResolvedValue([rule({ cooldownMinutes: 0 })]);
    findFirstAlert.mockResolvedValue({ id: 'a-old', firedAt: new Date(Date.now() - 60_000) });
    await monitor.evaluateAlerts([result({ metadata: { cpuUsage: 0.99 } })]);
    expect(createAlert).not.toHaveBeenCalled();
  });

  it('resolves a firing alert when the condition clears', async () => {
    findRules.mockResolvedValue([rule()]);
    findFirstAlert.mockResolvedValue({ id: 'a-1' });
    await monitor.evaluateAlerts([result({ metadata: { cpuUsage: 0.2 } })]);

    expect(updateAlert).toHaveBeenCalledWith({
      where: { id: 'a-1' },
      data: expect.objectContaining({ status: 'RESOLVED' }),
    });
    expect(notifyAlertResolved).toHaveBeenCalledWith({ id: 'a-1' });
    expect(createAlert).not.toHaveBeenCalled();
  });

  it('ignores rules whose metric no result carries', async () => {
    findRules.mockResolvedValue([rule({ metric: 'disk' })]);
    await monitor.evaluateAlerts([result({ metadata: { cpuUsage: 1 } })]);
    expect(createAlert).not.toHaveBeenCalled();
  });

  it('scopes rules with a targetId to that target only', async () => {
    findRules.mockResolvedValue([rule({ targetId: 'srv-2' })]);
    await monitor.evaluateAlerts([result({ metadata: { cpuUsage: 1 } })]);
    expect(createAlert).not.toHaveBeenCalled();
  });

  it('evaluates status metrics (DOWN=0, DEGRADED=1, UP=2)', async () => {
    findRules.mockResolvedValue([rule({ metric: 'status', operator: 'LT', threshold: 1 })]);

    await monitor.evaluateAlerts([result({ status: 'UP' })]);
    expect(createAlert).not.toHaveBeenCalled();

    findFirstAlert.mockResolvedValue(null);
    await monitor.evaluateAlerts([result({ status: 'DOWN' })]);
    expect(createAlert).toHaveBeenCalled();
  });
});

describe('seedDefaultRules', () => {
  it('does nothing when rules already exist', async () => {
    (alertRuleRepository.count as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(5);
    await monitor.seedDefaultRules();
    expect(alertRuleRepository.create).not.toHaveBeenCalled();
  });

  it('seeds the default rule set on first run', async () => {
    (alertRuleRepository.count as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(0);
    await monitor.seedDefaultRules();
    const created = (
      alertRuleRepository.create as unknown as ReturnType<typeof vi.fn>
    ).mock.calls.map((c) => c[0].data);
    expect(created.length).toBeGreaterThanOrEqual(3);
    expect(created).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Service Down', severity: 'CRITICAL', threshold: 0 }),
        expect.objectContaining({ name: 'Server CPU > 90%', operator: 'GT', threshold: 0.9 }),
      ])
    );
  });
});

describe('cleanup', () => {
  it('prunes old check results, logs and resolved alerts', async () => {
    (
      healthCheckResultRepository.deleteMany as unknown as ReturnType<typeof vi.fn>
    ).mockResolvedValue({ count: 12 });
    (serviceLogRepository.deleteMany as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      count: 3,
    });

    const removed = await monitor.cleanup();
    expect(removed).toBe(12);
    expect(healthCheckResultRepository.deleteMany).toHaveBeenCalledWith({
      where: { checkedAt: { lt: expect.any(Date) } },
    });
    expect(serviceLogRepository.deleteMany).toHaveBeenCalled();
    expect(alertRepository.deleteMany).toHaveBeenCalledWith({
      where: { status: 'RESOLVED', resolvedAt: { lt: expect.any(Date) } },
    });
  });
});
