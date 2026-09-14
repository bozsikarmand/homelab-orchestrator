import { describe, it, expect, vi, beforeEach } from 'vitest';

type ExecCb = (e: Error | null, r?: unknown) => void;
const execFileMock = vi.hoisted(() =>
  // promisify appends the callback after the options argument
  vi.fn((_cmd: string, _args: string[], _opts: unknown, cb: ExecCb) =>
    cb(null, { stdout: '', stderr: '' })
  )
);

vi.mock('child_process', () => ({ execFile: execFileMock }));

vi.mock('fs/promises', () => ({
  access: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn(),
}));

vi.mock('../../repositories/service.js', () => ({
  serviceRepository: { update: vi.fn().mockResolvedValue({}), findMany: vi.fn() },
}));

vi.mock('../deploy/ssh.js', () => ({
  buildSshArgs: vi.fn().mockReturnValue(['-o', 'BatchMode=yes']),
  resolveProviderKeyPath: vi.fn().mockResolvedValue('/tmp/provider-key'),
  sshExec: vi.fn().mockResolvedValue({ stdout: 'ok', stderr: '' }),
}));

import { serviceRepository } from '../../repositories/service.js';
import { sshExec } from '../deploy/ssh.js';
import {
  unwrapOutput,
  getApexPdbName,
  resolveApexTargets,
  runOnDb,
  runOnWeb,
  scpToDb,
  uploadRuntimeScript,
  backfillApexIpAddresses,
  type ApexTargets,
} from './common.js';

const updateMock = serviceRepository.update as unknown as ReturnType<typeof vi.fn>;
const findManyMock = serviceRepository.findMany as unknown as ReturnType<typeof vi.fn>;
const sshExecMock = sshExec as unknown as ReturnType<typeof vi.fn>;

const targets: ApexTargets = {
  dbIp: '10.0.0.11',
  webIp: '10.0.0.12',
  isSingle: false,
  sshArgs: ['-o', 'BatchMode=yes'],
  scpArgs: ['-o', 'BatchMode=yes'],
};

function service(overrides: Record<string, unknown> = {}) {
  return {
    id: 'svc-1',
    ipAddress: null,
    outputs: {},
    config: {},
    ...overrides,
  } as any;
}

describe('unwrapOutput', () => {
  it('unwraps terraform { value } objects', () => {
    expect(unwrapOutput<string>({ value: 'x', type: 'string' })).toBe('x');
  });

  it('passes through plain values', () => {
    expect(unwrapOutput<string>('plain')).toBe('plain');
    expect(unwrapOutput<number>(42)).toBe(42);
  });

  it('returns null for nullish input', () => {
    expect(unwrapOutput(null)).toBeNull();
    expect(unwrapOutput(undefined)).toBeNull();
  });
});

describe('getApexPdbName', () => {
  it('prefers an explicit config pdb_name', () => {
    expect(getApexPdbName(service({ config: { pdb_name: 'MYPDB' } }))).toBe('MYPDB');
  });

  it('maps XE-based versions to XEPDB1', () => {
    expect(getApexPdbName(service({ config: { oracle_version: '19c' } }))).toBe('XEPDB1');
    expect(getApexPdbName(service({ config: { oracle_version: '21c' } }))).toBe('XEPDB1');
  });

  it('defaults modern versions to FREEPDB1', () => {
    expect(getApexPdbName(service({}))).toBe('FREEPDB1');
    expect(getApexPdbName(service({ config: { oracle_version: '26ai' } }))).toBe('FREEPDB1');
  });
});

describe('resolveApexTargets', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves db and web IPs from outputs, stripping CIDR suffixes', async () => {
    const t = await resolveApexTargets(
      service({ outputs: { db_vm_ip: { value: '10.0.0.11/24' }, web_vm_ip: '10.0.0.12' } })
    );
    expect(t.dbIp).toBe('10.0.0.11');
    expect(t.webIp).toBe('10.0.0.12');
    // lazy backfill persists the web IP when service.ipAddress is null
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { ipAddress: '10.0.0.12' },
    });
  });

  it('backfills the web IP as service.ipAddress when missing', async () => {
    const t = await resolveApexTargets(service({ outputs: { web_vm_ip: '10.0.0.12' } }));
    expect(t.dbIp).toBe('10.0.0.12');
    expect(t.webIp).toBe('10.0.0.12');
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'svc-1' },
      data: { ipAddress: '10.0.0.12' },
    });
  });

  it('uses service.ipAddress as the web fallback', async () => {
    const t = await resolveApexTargets(service({ ipAddress: '10.0.0.20', outputs: {} }));
    expect(t.webIp).toBe('10.0.0.20');
    expect(t.dbIp).toBe('10.0.0.20');
  });

  it('marks single-deployment services', async () => {
    const t = await resolveApexTargets(
      service({ config: { deployment_mode: 'single' }, outputs: { db_vm_ip: '10.0.0.30' } })
    );
    expect(t.isSingle).toBe(true);
    expect(t.webIp).toBe('10.0.0.30');
  });

  it('throws when no IP can be resolved', async () => {
    await expect(resolveApexTargets(service())).rejects.toThrow(/Unable to resolve APEX VM IPs/);
  });
});

describe('runOnDb / runOnWeb / scpToDb', () => {
  beforeEach(() => vi.clearAllMocks());

  it('runOnDb runs the command on the DB VM via sshExec', async () => {
    await runOnDb(targets, 'ls /tmp', { timeout: 5000 });
    expect(sshExecMock).toHaveBeenCalledWith(targets.sshArgs, 'deploy@10.0.0.11', 'ls /tmp', {
      timeout: 5000,
    });
  });

  it('runOnWeb targets the web VM', async () => {
    await runOnWeb(targets, 'ls /tmp');
    expect(sshExecMock).toHaveBeenCalledWith(
      targets.sshArgs,
      'deploy@10.0.0.12',
      'ls /tmp',
      undefined
    );
  });

  it('scpToDb copies to the DB VM with a 60s timeout', async () => {
    await scpToDb(targets, '/tmp/f.sql', '/opt/f.sql');
    const [cmd, args, opts] = execFileMock.mock.calls[0];
    expect(cmd).toBe('scp');
    expect(args[args.length - 1]).toBe('deploy@10.0.0.11:/opt/f.sql');
    expect(opts).toEqual({ timeout: 60000 });
  });
});

describe('uploadRuntimeScript', () => {
  beforeEach(() => vi.clearAllMocks());

  it('copies to the DB VM and marks it executable by default', async () => {
    await uploadRuntimeScript(targets, 'export.sql', '/opt/export.sql');
    const [cmd, args] = execFileMock.mock.calls[0];
    expect(cmd).toBe('scp');
    expect(args[args.length - 1]).toBe('deploy@10.0.0.11:/opt/export.sql');
    expect(sshExecMock).toHaveBeenCalledWith(
      targets.sshArgs,
      'deploy@10.0.0.11',
      'chmod +x /opt/export.sql',
      undefined
    );
  });

  it('targets the web VM when asked', async () => {
    await uploadRuntimeScript(targets, 'app.sql', '/opt/app.sql', 'web');
    const [, args] = execFileMock.mock.calls[0];
    expect(args[args.length - 1]).toBe('deploy@10.0.0.12:/opt/app.sql');
    expect(sshExecMock).toHaveBeenCalledWith(
      targets.sshArgs,
      'deploy@10.0.0.12',
      'chmod +x /opt/app.sql',
      undefined
    );
  });
});

describe('backfillApexIpAddresses', () => {
  beforeEach(() => vi.clearAllMocks());

  it('backfills null-ipAddress APEX services from web_vm_ip', async () => {
    findManyMock.mockResolvedValue([
      service({ id: 'a', outputs: { web_vm_ip: { value: '10.0.0.40' } } }),
      service({ id: 'b', outputs: {} }), // no web ip -> skipped
      service({ id: 'c', outputs: { web_vm_ip: '10.0.0.41/24' } }),
    ]);
    const updated = await backfillApexIpAddresses();
    expect(updated).toBe(2);
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'a' },
      data: { ipAddress: '10.0.0.40' },
    });
    expect(updateMock).toHaveBeenCalledWith({
      where: { id: 'c' },
      data: { ipAddress: '10.0.0.41' },
    });
  });

  it('returns zero when nothing needs backfill', async () => {
    findManyMock.mockResolvedValue([]);
    expect(await backfillApexIpAddresses()).toBe(0);
    expect(updateMock).not.toHaveBeenCalled();
  });
});
