import { vi, describe, it, expect, beforeEach } from 'vitest';

/**
 * Stateful ssh2 mock: captures the event handlers registerTerminalSession
 * attaches so tests can drive 'ready' / 'error' / streams deterministically.
 */
class MockSshClient {
  static instances: MockSshClient[] = [];
  handlers: Record<string, (...args: any[]) => void> = {};
  connectOpts: any = null;
  execCalls: any[] = [];
  shellCalls: any[] = [];
  connect = vi.fn((opts: any) => {
    this.connectOpts = opts;
  });
  end = vi.fn();
  on = vi.fn((event: string, cb: (...args: any[]) => void) => {
    this.handlers[event] = cb;
    return this;
  });
  exec = vi.fn((cmd: string, _opts: unknown, cb: (err: Error | null, stream: unknown) => void) => {
    this.execCalls.push({ cmd, cb });
  });
  shell = vi.fn((_opts: unknown, cb: (err: Error | null, stream: unknown) => void) => {
    this.shellCalls.push({ cb });
  });
  forwardOut = vi.fn(
    (
      _src: string,
      _srcPort: number,
      _dst: string,
      _dstPort: number,
      cb: (err: Error | null, stream: unknown) => void
    ) => {
      this.forwardOutCb = cb;
    }
  );
  forwardOutCb: ((err: Error | null, stream: unknown) => void) | null = null;

  constructor() {
    MockSshClient.instances.push(this);
  }

  emit(event: string, ...args: any[]) {
    this.handlers[event]?.(...args);
  }
}

vi.mock('ssh2', () => ({
  // Regular function (not arrow) so `new SSHClient()` works; the returned
  // object overrides `this` in a constructor.
  Client: vi.fn(function () {
    return new MockSshClient();
  }),
}));

vi.mock('fs', () => ({
  readFileSync: vi.fn().mockReturnValue(Buffer.from('fake-key')),
}));

vi.mock('../repositories/service.js', () => ({
  serviceRepository: {
    findUnique: vi.fn(),
  },
}));

vi.mock('../repositories/orgMember.js', () => ({
  orgMemberRepository: { findUnique: vi.fn() },
}));

vi.mock('../repositories/serviceMember.js', () => ({
  serviceMemberRepository: { findUnique: vi.fn() },
}));

vi.mock('../repositories/terminalSession.js', () => ({
  terminalSessionRepository: {
    create: vi.fn().mockResolvedValue({ id: 'session-1' }),
    update: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../lib/logger.js', () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { serviceRepository } from '../repositories/service.js';
import { terminalSessionRepository } from '../repositories/terminalSession.js';
import { orgMemberRepository } from '../repositories/orgMember.js';
import { serviceMemberRepository } from '../repositories/serviceMember.js';
import { createTerminalSession, closeAllSessions } from './terminal.js';

const findService = serviceRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const updateSession = terminalSessionRepository.update as unknown as ReturnType<typeof vi.fn>;
const findOrgMember = orgMemberRepository.findUnique as unknown as ReturnType<typeof vi.fn>;
const findServiceMember = serviceMemberRepository.findUnique as unknown as ReturnType<typeof vi.fn>;

const RCOMMAND = 'podman exec -it game-server rcon-cli 2>/dev/null || podman attach game-server';

function makeWs() {
  const handlers: Record<string, (...args: any[]) => void> = {};
  const ws = {
    OPEN: 1,
    readyState: 1,
    sent: [] as any[],
    closed: 0,
    send(data: string) {
      ws.sent.push(JSON.parse(data));
    },
    close: vi.fn(),
    on: (event: string, cb: (...args: any[]) => void) => {
      handlers[event] = cb;
    },
    emit(event: string, ...args: any[]) {
      handlers[event]?.(...args);
    },
  };
  return ws;
}

function makeStream() {
  const handlers: Record<string, (data: Buffer) => void> = {};
  const stream: any = {
    handlers,
    written: [] as Buffer[],
    setWindow: vi.fn(),
    write: vi.fn((data: Buffer) => {
      stream.written.push(data);
    }),
    stderr: { on: vi.fn() },
    close: vi.fn(),
    on: (event: string, cb: (data: Buffer) => void) => {
      handlers[event] = cb;
    },
  };
  return stream;
}

describe('terminal connection flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeAllSessions();
    findOrgMember.mockResolvedValue(null);
    findServiceMember.mockResolvedValue(null);
    MockSshClient.instances = [];
    findService.mockResolvedValue({
      id: 'svc-1',
      ipAddress: '10.0.0.5',
      catalogSlug: 'game-server',
      server: { provider: { credentials: {} } },
    });
  });

  const admin = { userId: 'user-1', isPlatformAdmin: true };

  it('connects directly and runs the default command for game-server', async () => {
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);
    const ssh = MockSshClient.instances[0];

    expect(ssh.connect).toHaveBeenCalledWith(
      expect.objectContaining({ host: '10.0.0.5', username: 'deploy', port: 22 })
    );

    ssh.emit('ready');
    expect(ws.sent).toContainEqual({ type: 'connected' });
    expect(ssh.exec).toHaveBeenCalledWith(RCOMMAND, { pty: true }, expect.any(Function));
  });

  it('bridges stream output to the websocket as base64 data', async () => {
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);
    const ssh = MockSshClient.instances[0];
    ssh.emit('ready');

    const stream = makeStream();
    ssh.execCalls[0].cb(null, stream);
    stream.handlers['data']?.(Buffer.from('hello'));
    expect(ws.sent).toContainEqual({ type: 'data', data: Buffer.from('hello').toString('base64') });
    expect(updateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'session-1' },
        data: { transcript: { push: expect.objectContaining({ dir: 'out' }) } },
      })
    );
  });

  it('writes base64 input from the websocket into the stream', async () => {
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);
    const ssh = MockSshClient.instances[0];
    ssh.emit('ready');
    const stream = makeStream();
    ssh.execCalls[0].cb(null, stream);

    ws.emit(
      'message',
      JSON.stringify({ type: 'input', data: Buffer.from('ls').toString('base64') })
    );
    expect(stream.write).toHaveBeenCalledWith(Buffer.from('ls'));

    ws.emit('message', JSON.stringify({ type: 'resize', rows: 40, cols: 100 }));
    expect(stream.setWindow).toHaveBeenCalledWith(40, 100, 0, 0);
  });

  it('falls back to the interactive shell for a non-whitelisted command', async () => {
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin, 'rm -rf /');
    const ssh = MockSshClient.instances[0];
    ssh.emit('ready');

    expect(ssh.exec).not.toHaveBeenCalled();
    expect(ssh.shell).toHaveBeenCalledWith(
      { term: 'xterm-256color', cols: 120, rows: 30 },
      expect.any(Function)
    );
  });

  it('reports SSH errors and closes the socket', async () => {
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);
    const ssh = MockSshClient.instances[0];

    ssh.emit('error', new Error('handshake failed'));
    expect(ws.sent).toContainEqual({
      type: 'error',
      message: 'SSH connection failed: handshake failed',
    });
    expect(ws.close).toHaveBeenCalled();
  });

  it('tunnels through the bastion when a jump host is configured', async () => {
    findService.mockResolvedValue({
      id: 'svc-1',
      ipAddress: '10.0.0.5',
      catalogSlug: 'game-server',
      server: {
        provider: { credentials: { sshJumpHost: 'root@jump.example.com', sshUsername: 'ops' } },
      },
    });
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);

    const [ssh, bastion] = MockSshClient.instances;
    expect(bastion.connect).toHaveBeenCalledWith(
      expect.objectContaining({ host: 'jump.example.com', username: 'ops' })
    );

    bastion.emit('ready');
    const sock = { fake: 'stream' };
    bastion.forwardOutCb?.(null, sock);
    expect(ssh.connect).toHaveBeenCalledWith(
      expect.objectContaining({ sock, host: undefined, port: undefined })
    );

    // closing the inner ssh tears the bastion down too
    ssh.emit('close');
    expect(bastion.end).toHaveBeenCalled();
  });

  it('reports bastion forward failures', async () => {
    findService.mockResolvedValue({
      id: 'svc-1',
      ipAddress: '10.0.0.5',
      catalogSlug: 'game-server',
      server: { provider: { credentials: { sshJumpHost: 'jump.example.com' } } },
    });
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);
    const [, bastion] = MockSshClient.instances;

    bastion.emit('ready');
    bastion.forwardOutCb?.(new Error('no route'), null);
    expect(ws.sent).toContainEqual({ type: 'error', message: 'Bastion forward failed: no route' });
    expect(ws.close).toHaveBeenCalled();
  });

  it('marks the session record ended when the websocket closes', async () => {
    const ws = makeWs();
    await createTerminalSession(ws as any, 'svc-1', admin);
    ws.emit('close');
    expect(updateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'session-1' },
        data: { endedAt: expect.any(Date) },
      })
    );
  });
});

describe('terminal RBAC and transcript paths', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closeAllSessions();
    findOrgMember.mockResolvedValue(null);
    findServiceMember.mockResolvedValue(null);
    MockSshClient.instances = [];
    findService.mockResolvedValue({
      id: 'svc-1',
      ipAddress: '10.0.0.5',
      catalogSlug: 'game-server',
      server: { provider: { credentials: {} } },
    });
  });

  function makeWs() {
    const handlers: Record<string, (...args: any[]) => void> = {};
    const ws: any = {
      OPEN: 1,
      readyState: 1,
      sent: [],
      send(data: string) {
        ws.sent.push(JSON.parse(data));
      },
      close: vi.fn(),
      on: (event: string, cb: (...args: any[]) => void) => {
        handlers[event] = cb;
      },
      emit(event: string, ...args: any[]) {
        handlers[event]?.(...args);
      },
    };
    return ws;
  }

  it('denies non-admin org members without service membership', async () => {
    findOrgMember.mockResolvedValue({ role: 'MEMBER' });
    findServiceMember.mockResolvedValue(null);

    const before = MockSshClient.instances.length;
    const ws = makeWs();
    await createTerminalSession(
      ws,
      'svc-1',
      { userId: 'user-1', isPlatformAdmin: false },
      undefined
    );
    const after = MockSshClient.instances.length;

    expect(ws.sent).toContainEqual({ type: 'error', message: 'Forbidden' });
    expect(ws.close).toHaveBeenCalled();
    // no new SSH client may be constructed for a denied session
    expect(after).toBe(before);
  });

  it('allows org admins without per-service membership', async () => {
    findOrgMember.mockResolvedValue({ role: 'ADMIN' });

    const before = MockSshClient.instances.length;
    const ws = makeWs();
    await createTerminalSession(
      ws,
      'svc-1',
      { userId: 'user-1', isPlatformAdmin: false },
      undefined
    );

    expect(ws.sent).not.toContainEqual({ type: 'error', message: 'Forbidden' });
    expect(MockSshClient.instances).toHaveLength(before + 1);
  });

  it('records stream and input transcripts for the session', async () => {
    const before = MockSshClient.instances.length;
    const ws = makeWs();
    await createTerminalSession(ws, 'svc-1', { userId: 'user-1', isPlatformAdmin: true });
    const ssh = MockSshClient.instances[before];
    ssh.emit('ready');
    const stream = makeStream();
    ssh.execCalls[0].cb(null, stream);

    stream.handlers['data']?.(Buffer.from('out'));
    ws.emit('message', JSON.stringify({ type: 'input', data: 'aW4=' }));

    expect(updateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'session-1' },
        data: { transcript: { push: expect.objectContaining({ dir: 'out' }) } },
      })
    );
    expect(updateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'session-1' },
        data: { transcript: { push: expect.objectContaining({ dir: 'in', data: 'aW4=' }) } },
      })
    );
  });

  it('closeAllSessions ends ssh clients and closes sockets', async () => {
    const before = MockSshClient.instances.length;
    const ws = makeWs();
    await createTerminalSession(ws, 'svc-1', { userId: 'user-1', isPlatformAdmin: true });
    const ssh = MockSshClient.instances[before];

    closeAllSessions();

    expect(ssh.end).toHaveBeenCalled();
    expect(ws.close).toHaveBeenCalled();

    // sessions map is empty afterwards — a new session is allowed immediately
    const ws2 = makeWs();
    await createTerminalSession(ws2, 'svc-1', { userId: 'user-1', isPlatformAdmin: true });
    expect(MockSshClient.instances.length).toBeGreaterThanOrEqual(2);
  });
});
