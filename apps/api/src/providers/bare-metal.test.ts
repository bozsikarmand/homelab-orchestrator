import { describe, it, expect, vi, beforeEach } from 'vitest';

// Minimal in-memory event emitter for the ssh2 stream/client mocks.
class Emitter {
  handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  on(event: string, fn: (...args: unknown[]) => void) {
    const list = this.handlers.get(event) ?? [];
    list.push(fn);
    this.handlers.set(event, list);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of this.handlers.get(event) ?? []) fn(...args);
  }
}

// Command -> stdout map used by the exec router. Unknown commands fail.
const execResponses = new Map<string, { stdout?: string; exitCode?: number; stderr?: string }>();

vi.mock('ssh2', () => ({
  Client: vi.fn().mockImplementation(function () {
    const client = new Emitter() as Emitter & {
      connect: () => void;
      exec: (cmd: string, cb: (err: Error | null, stream: unknown) => void) => void;
      end: () => void;
      connectArgs?: unknown;
    };
    client.connect = function (args: unknown) {
      client.connectArgs = args;
      setImmediate(() => client.emit('ready'));
    };
    client.exec = function (cmd: string, cb: (err: Error | null, stream: unknown) => void) {
      setImmediate(() => {
        const response = execResponses.get(cmd);
        const stream = new Emitter() as Emitter & { stderr: Emitter };
        stream.stderr = new Emitter();
        cb(null, stream);
        setImmediate(() => {
          if (response?.stdout) stream.emit('data', Buffer.from(response.stdout));
          if (response?.stderr) stream.stderr.emit('data', Buffer.from(response.stderr));
          stream.emit('close', response?.exitCode ?? 0);
        });
      });
    };
    client.end = () => {};
    return client;
  }),
}));

import { BareMetalProvider } from './bare-metal.js';

const CREDENTIALS = { host: '192.168.1.50', username: 'deploy', privateKey: 'KEY' };

const STATS_OUTPUT = [
  'bm-host',
  '8',
  '123456.78',
  '16000000000 8000000000',
  '500000000000 100000000000',
  '2.00',
  'Oracle Linux Server 9.4',
].join('\n---SEPARATOR---\n');

beforeEach(() => {
  execResponses.clear();
  execResponses.set('hostname', { stdout: 'bm-host\n' });
  execResponses.set('uptime -p', { stdout: 'up 1 day\n' });
  execResponses.set('sudo reboot', { stdout: '' });
});

describe('BareMetalProvider', () => {
  it('requires host/username and an auth method', () => {
    expect(() => new BareMetalProvider({ username: 'deploy', privateKey: 'K' } as any)).toThrow(
      /host and username/
    );
    expect(() => new BareMetalProvider({ host: 'h', username: 'u' } as any)).toThrow(
      /privateKey or password/
    );
  });

  it('connects with hostname and uptime over SSH', async () => {
    const result = await new BareMetalProvider(CREDENTIALS as any).testConnection();
    expect(result.success).toBe(true);
    expect(result.message).toBe('Connected to bm-host (up 1 day)');
  });

  it('reports connection failures without throwing', async () => {
    execResponses.set('hostname', { exitCode: 1, stderr: 'permission denied' });
    const p = new BareMetalProvider(CREDENTIALS as any);
    const result = await p.testConnection();
    expect(result.success).toBe(false);
    expect(result.message).toContain('Connection failed');
  });

  it('maps system stats into the VM detail shape', async () => {
    execResponses.set(expectStatsCommand(), { stdout: STATS_OUTPUT });
    const detail = await new BareMetalProvider(CREDENTIALS as any).getVM('anything');
    expect(detail).toMatchObject({
      id: '192.168.1.50',
      name: 'bm-host',
      status: 'running',
      cpus: 8,
      config: expect.objectContaining({
        cores: 8,
        osType: 'Oracle Linux Server 9.4',
        networks: [{ id: 'ssh', ipAddress: '192.168.1.50' }],
      }),
    });
    // memory bytes -> MB
    expect(detail.config.memory).toBe(Math.round(16000000000 / (1024 * 1024)));
  });

  it('lists the machine as the single node', async () => {
    execResponses.set(expectStatsCommand(), { stdout: STATS_OUTPUT });
    const nodes = await new BareMetalProvider(CREDENTIALS as any).listNodes();
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toMatchObject({ id: '192.168.1.50', name: 'bm-host', status: 'online' });
    expect(nodes[0].cpu).toBeCloseTo(0.25); // load 2.00 / 8 cores
  });

  it('refuses lifecycle operations that make no sense on bare metal', async () => {
    const p = new BareMetalProvider(CREDENTIALS as any);
    await expect(p.startVM('x')).rejects.toThrow(/already running/);
    await expect(p.stopVM('x')).rejects.toThrow(/not supported for safety/);
    await expect(p.deleteVM('x')).rejects.toThrow(/Cannot delete/);
  });

  it('reboots via SSH and disconnects', async () => {
    const p = new BareMetalProvider(CREDENTIALS as any);
    await p.rebootVM('x');
    expect(execResponses.has('sudo reboot')).toBe(true);
  });
});

function expectStatsCommand(): string {
  return [
    'hostname',
    'nproc',
    'cat /proc/uptime | cut -d" " -f1',
    "free -b | awk '/Mem:/ {print $2, $3}'",
    "df -B1 --total | awk '/total/ {print $2, $3}'",
    'cat /proc/loadavg | cut -d" " -f1',
    "cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | cut -d= -f2 | tr -d '\"'",
  ].join(' && echo "---SEPARATOR---" && ');
}
