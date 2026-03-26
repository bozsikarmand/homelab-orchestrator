import { describe, it, expect } from 'vitest';
import { MonitorService } from './monitor.js';
import type { HealthCheckResult } from '../generated/prisma/client.js';

// Test the pure logic methods via (service as any) accessor
const service = new MonitorService();

const makeResult = (overrides: Partial<HealthCheckResult> = {}): HealthCheckResult => ({
  id: 'test',
  targetType: 'SERVICE',
  targetId: 'svc-1',
  targetName: 'Test Service',
  status: 'UP',
  latencyMs: 42,
  statusCode: 200,
  error: null,
  metadata: null,
  checkedAt: new Date(),
  ...overrides,
});

describe('MonitorService.extractMetric', () => {
  const extract = (result: HealthCheckResult, metric: string) =>
    (service as any).extractMetric(result, metric);

  it('status: DOWN=0, DEGRADED=1, UP=2', () => {
    expect(extract(makeResult({ status: 'DOWN' }), 'status')).toBe(0);
    expect(extract(makeResult({ status: 'DEGRADED' }), 'status')).toBe(1);
    expect(extract(makeResult({ status: 'UP' }), 'status')).toBe(2);
  });

  it('cpu reads from metadata.cpuUsage', () => {
    expect(extract(makeResult({ metadata: { cpuUsage: 0.85 } as any }), 'cpu')).toBe(0.85);
  });

  it('memory reads from metadata.memoryUsage', () => {
    expect(extract(makeResult({ metadata: { memoryUsage: 0.72 } as any }), 'memory')).toBe(0.72);
  });

  it('disk reads from metadata.diskUsage', () => {
    expect(extract(makeResult({ metadata: { diskUsage: 0.91 } as any }), 'disk')).toBe(0.91);
  });

  it('queue_depth reads from metadata.depth', () => {
    expect(extract(makeResult({ metadata: { depth: 55 } as any }), 'queue_depth')).toBe(55);
  });

  it('backup_age reads from metadata.ageHours', () => {
    expect(extract(makeResult({ metadata: { ageHours: 49.2 } as any }), 'backup_age')).toBe(49.2);
  });

  it('cert_expiry reads from metadata.daysUntilExpiry', () => {
    expect(extract(makeResult({ metadata: { daysUntilExpiry: 10 } as any }), 'cert_expiry')).toBe(10);
  });

  it('latency reads from result.latencyMs', () => {
    expect(extract(makeResult({ latencyMs: 150 }), 'latency')).toBe(150);
  });

  it('unknown metric returns null', () => {
    expect(extract(makeResult(), 'nonexistent')).toBeNull();
  });

  it('null metadata returns null for metadata-based metrics', () => {
    expect(extract(makeResult({ metadata: null }), 'cpu')).toBeNull();
  });
});

describe('MonitorService.evaluateCondition', () => {
  const evaluate = (value: number, op: string, threshold: number) =>
    (service as any).evaluateCondition(value, op, threshold);

  it('GT: 91 > 90 = true', () => expect(evaluate(91, 'GT', 90)).toBe(true));
  it('GT: 90 > 90 = false', () => expect(evaluate(90, 'GT', 90)).toBe(false));
  it('LT: 5 < 14 = true', () => expect(evaluate(5, 'LT', 14)).toBe(true));
  it('LT: 14 < 14 = false', () => expect(evaluate(14, 'LT', 14)).toBe(false));
  it('EQ: 0 === 0 = true', () => expect(evaluate(0, 'EQ', 0)).toBe(true));
  it('EQ: 1 === 0 = false', () => expect(evaluate(1, 'EQ', 0)).toBe(false));
  it('NEQ: 1 !== 0 = true', () => expect(evaluate(1, 'NEQ', 0)).toBe(true));
  it('NEQ: 0 !== 0 = false', () => expect(evaluate(0, 'NEQ', 0)).toBe(false));
  it('unknown operator returns false', () => expect(evaluate(1, 'UNKNOWN', 0)).toBe(false));
});
