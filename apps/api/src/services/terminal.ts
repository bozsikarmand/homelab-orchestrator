import { serviceRepository } from '../repositories/service.js';
import { Client as SSHClient } from 'ssh2';
import { readFileSync } from 'fs';
import type { WebSocket } from 'ws';

const SSH_KEY_PATH = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';

interface TerminalSession {
  ssh: SSHClient;
  ws: WebSocket;
  serviceId: string;
}

const activeSessions = new Map<WebSocket, TerminalSession>();

/**
 * Start an interactive SSH terminal session to a service VM.
 * Bridges WebSocket ↔ SSH shell (or specific command like rcon-cli).
 */
interface TerminalUser {
  userId: string;
  orgId?: string;
  orgRole?: string;
  isPlatformAdmin: boolean;
}

export async function createTerminalSession(
  ws: WebSocket,
  serviceId: string,
  user: TerminalUser,
  command?: string
): Promise<void> {
  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });

  if (!service) {
    ws.send(JSON.stringify({ type: 'error', message: 'Service not found' }));
    ws.close();
    return;
  }

  const memberRoles = ['MEMBER', 'ADMIN', 'OWNER'];
  if (
    !user.isPlatformAdmin &&
    (service.orgId !== user.orgId || !memberRoles.includes(user.orgRole || ''))
  ) {
    ws.send(JSON.stringify({ type: 'error', message: 'Forbidden' }));
    ws.close();
    return;
  }

  if (!service.ipAddress) {
    ws.send(JSON.stringify({ type: 'error', message: 'Service has no IP address' }));
    ws.close();
    return;
  }

  const creds = service.server.provider.credentials as Record<string, unknown>;
  const jumpHost = creds.sshJumpHost as string | undefined;

  let privateKey: Buffer;
  try {
    privateKey = readFileSync(SSH_KEY_PATH);
  } catch {
    ws.send(JSON.stringify({ type: 'error', message: 'SSH key not available' }));
    ws.close();
    return;
  }

  const ssh = new SSHClient();
  activeSessions.set(ws, { ssh, ws, serviceId });

  const connectOpts: any = {
    host: service.ipAddress,
    port: 22,
    username: 'deploy',
    privateKey,
    readyTimeout: 15000,
    keepaliveInterval: 10000,
  };

  // If jump host is configured, connect through it
  if (jumpHost) {
    const bastion = new SSHClient();

    bastion.on('ready', () => {
      bastion.forwardOut('127.0.0.1', 0, service.ipAddress!, 22, (err, stream) => {
        if (err) {
          ws.send(
            JSON.stringify({ type: 'error', message: `Bastion forward failed: ${err.message}` })
          );
          ws.close();
          bastion.end();
          return;
        }

        ssh.connect({ ...connectOpts, host: undefined, port: undefined, sock: stream });
      });
    });

    bastion.on('error', (err) => {
      ws.send(
        JSON.stringify({ type: 'error', message: `Bastion connection failed: ${err.message}` })
      );
      ws.close();
    });

    const bastionUser = (creds.sshUsername as string) || 'root';
    bastion.connect({
      host: jumpHost.replace(/.*@/, ''),
      port: 22,
      username: bastionUser,
      privateKey,
      readyTimeout: 15000,
    });

    // Clean up bastion when SSH closes
    ssh.on('close', () => bastion.end());
  } else {
    ssh.connect(connectOpts);
  }

  ssh.on('ready', () => {
    ws.send(JSON.stringify({ type: 'connected' }));

    // Determine shell command — only whitelisted commands allowed
    let shellCmd = getDefaultCommand(service.catalogSlug);
    if (command && isCommandAllowed(service.catalogSlug, command)) {
      shellCmd = command;
    } else if (command) {
      // Custom command not in whitelist — fall back to interactive shell
      shellCmd = null;
    }

    if (shellCmd) {
      // Run specific command (e.g., rcon-cli)
      ssh.exec(shellCmd, { pty: true }, (err, stream) => {
        if (err) {
          ws.send(JSON.stringify({ type: 'error', message: err.message }));
          ws.close();
          return;
        }

        bridgeStream(ws, stream);
      });
    } else {
      // Open interactive shell
      ssh.shell({ term: 'xterm-256color', cols: 120, rows: 30 }, (err, stream) => {
        if (err) {
          ws.send(JSON.stringify({ type: 'error', message: err.message }));
          ws.close();
          return;
        }

        bridgeStream(ws, stream);
      });
    }
  });

  ssh.on('error', (err) => {
    ws.send(JSON.stringify({ type: 'error', message: `SSH connection failed: ${err.message}` }));
    ws.close();
  });

  ws.on('close', () => {
    ssh.end();
    activeSessions.delete(ws);
  });
}

const TERMINAL_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes inactivity

function bridgeStream(ws: WebSocket, stream: any) {
  // Inactivity timeout
  let lastActivity = Date.now();
  const timeoutCheck = setInterval(() => {
    if (Date.now() - lastActivity > TERMINAL_TIMEOUT_MS) {
      clearInterval(timeoutCheck);
      ws.send(JSON.stringify({ type: 'error', message: 'Session timed out due to inactivity' }));
      ws.close();
      stream.close?.();
    }
  }, 60000);

  ws.on('close', () => clearInterval(timeoutCheck));

  // SSH → WebSocket
  stream.on('data', (data: Buffer) => {
    lastActivity = Date.now();
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data: data.toString('base64') }));
    }
  });

  stream.stderr?.on('data', (data: Buffer) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'data', data: data.toString('base64') }));
    }
  });

  stream.on('close', () => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: 'disconnected' }));
      ws.close();
    }
  });

  // WebSocket → SSH
  ws.on('message', (msg: Buffer | string) => {
    try {
      const parsed = JSON.parse(msg.toString());
      if (parsed.type === 'input') {
        lastActivity = Date.now();
        stream.write(Buffer.from(parsed.data, 'base64'));
      } else if (parsed.type === 'resize') {
        stream.setWindow(parsed.rows, parsed.cols, 0, 0);
      }
    } catch {
      // Raw text input fallback
      stream.write(msg);
    }
  });
}

/**
 * Allowed commands per service type.
 * Only whitelisted commands can be executed via WebSocket terminal.
 * Returns null for a plain interactive shell.
 */
const ALLOWED_COMMANDS: Record<string, string[]> = {
  'game-server': ['podman exec -it game-server rcon-cli 2>/dev/null || podman attach game-server'],
};

function getDefaultCommand(catalogSlug: string): string | null {
  const commands = ALLOWED_COMMANDS[catalogSlug];
  return commands?.[0] ?? null;
}

function isCommandAllowed(catalogSlug: string, command: string): boolean {
  const commands = ALLOWED_COMMANDS[catalogSlug];
  return commands?.includes(command) ?? false;
}

export function closeAllSessions() {
  for (const session of activeSessions.values()) {
    session.ssh.end();
    session.ws.close();
  }
  activeSessions.clear();
}
