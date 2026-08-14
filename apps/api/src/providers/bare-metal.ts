import type { ProviderType } from '../generated/prisma/client.js';
import { Client as SSHClient } from 'ssh2';
import type {
  InfraProvider,
  ProviderCredentials,
  BareMetalCredentials,
  NodeInfo,
  NodeStats,
  VMInfo,
  VMDetail,
  SnapshotInfo,
} from './types.js';

// =============================================================================
// Bare Metal SSH Provider
//
// Manages a single server via SSH. No cloud API — just direct SSH access.
// Limited functionality: no VM creation/deletion, no snapshots.
// The machine itself is represented as both the "node" and the "VM".
// =============================================================================

export class BareMetalProvider implements InfraProvider {
  readonly type: ProviderType = 'BARE_METAL';

  private host: string;
  private port: number;
  private username: string;
  private privateKey?: string;
  private password?: string;
  private sshClient: SSHClient | null = null;

  constructor(credentials: ProviderCredentials) {
    const creds = credentials as BareMetalCredentials;
    if (!creds.host || !creds.username) {
      throw new Error('Bare metal provider requires host and username');
    }
    if (!creds.privateKey && !creds.password) {
      throw new Error('Bare metal provider requires either privateKey or password');
    }

    this.host = creds.host;
    this.port = creds.port || 22;
    this.username = creds.username;
    this.privateKey = creds.privateKey;
    this.password = creds.password;
  }

  disconnect(): void {
    if (this.sshClient) {
      this.sshClient.end();
      this.sshClient = null;
    }
  }

  // ---------------------------------------------------------------------------
  // SSH execution
  // ---------------------------------------------------------------------------

  private connect(): Promise<SSHClient> {
    return new Promise((resolve, reject) => {
      if (this.sshClient) {
        resolve(this.sshClient);
        return;
      }

      const client = new SSHClient();

      client.on('ready', () => {
        this.sshClient = client;
        resolve(client);
      });

      client.on('error', (err) => {
        reject(new Error(`SSH connection failed: ${err.message}`));
      });

      client.connect({
        host: this.host,
        port: this.port,
        username: this.username,
        privateKey: this.privateKey,
        password: this.password,
        readyTimeout: 10_000,
        keepaliveInterval: 30_000,
      });
    });
  }

  private exec(command: string): Promise<string> {
    return new Promise(async (resolve, reject) => {
      try {
        const client = await this.connect();

        client.exec(command, (err, stream) => {
          if (err) return reject(err);

          let stdout = '';
          let stderr = '';

          stream.on('data', (data: Buffer) => {
            stdout += data.toString();
          });

          stream.stderr.on('data', (data: Buffer) => {
            stderr += data.toString();
          });

          stream.on('close', (code: number) => {
            if (code !== 0 && code !== null) {
              reject(new Error(`Command failed (exit ${code}): ${stderr || stdout}`));
            } else {
              resolve(stdout.trim());
            }
          });
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const hostname = await this.exec('hostname');
      const uptime = await this.exec('uptime -p');
      return {
        success: true,
        message: `Connected to ${hostname} (${uptime})`,
      };
    } catch (err: any) {
      this.disconnect();
      return { success: false, message: `Connection failed: ${err.message}` };
    }
  }

  // ---------------------------------------------------------------------------
  // Nodes — The bare metal machine is the single "node"
  // ---------------------------------------------------------------------------

  async listNodes(): Promise<NodeInfo[]> {
    const stats = await this.getSystemStats();

    return [
      {
        id: this.host,
        name: stats.hostname,
        status: 'online',
        cpu: stats.cpuUsage,
        maxCpu: stats.cpuCores,
        mem: stats.memUsed,
        maxMem: stats.memTotal,
        disk: stats.diskUsed,
        maxDisk: stats.diskTotal,
        uptime: stats.uptime,
      },
    ];
  }

  async getNodeStats(_nodeId: string): Promise<NodeStats> {
    const stats = await this.getSystemStats();

    return {
      cpu: stats.cpuUsage,
      maxCpu: stats.cpuCores,
      mem: stats.memUsed,
      maxMem: stats.memTotal,
      disk: stats.diskUsed,
      maxDisk: stats.diskTotal,
      uptime: stats.uptime,
    };
  }

  // ---------------------------------------------------------------------------
  // VM management — The machine itself is represented as a single "VM"
  // ---------------------------------------------------------------------------

  async listVMs(_nodeId?: string): Promise<VMInfo[]> {
    const stats = await this.getSystemStats();

    return [
      {
        id: this.host,
        name: stats.hostname,
        type: 'vm',
        status: 'running',
        cpu: stats.cpuUsage,
        cpus: stats.cpuCores,
        mem: stats.memUsed,
        maxMem: stats.memTotal,
        disk: stats.diskUsed,
        maxDisk: stats.diskTotal,
        uptime: stats.uptime,
        ipAddress: this.host,
      },
    ];
  }

  async getVM(_vmId: string): Promise<VMDetail> {
    const stats = await this.getSystemStats();

    return {
      id: this.host,
      name: stats.hostname,
      type: 'vm',
      status: 'running',
      cpu: stats.cpuUsage,
      cpus: stats.cpuCores,
      mem: stats.memUsed,
      maxMem: stats.memTotal,
      disk: stats.diskUsed,
      maxDisk: stats.diskTotal,
      uptime: stats.uptime,
      ipAddress: this.host,
      config: {
        cores: stats.cpuCores,
        memory: Math.round(stats.memTotal / (1024 * 1024)), // bytes → MB
        networks: [
          {
            id: 'ssh',
            ipAddress: this.host,
          },
        ],
        disks: [
          {
            id: 'root',
            storage: 'local',
            size: stats.diskTotal,
          },
        ],
        osType: stats.os,
      },
    };
  }

  async startVM(_vmId: string): Promise<void> {
    throw new Error('Cannot start a bare metal machine via SSH (it is already running)');
  }

  async stopVM(_vmId: string): Promise<void> {
    throw new Error(
      'Stopping a bare metal machine via SSH is not supported for safety. Use the physical/IPMI console.'
    );
  }

  async rebootVM(_vmId: string): Promise<void> {
    await this.exec('sudo reboot');
    this.disconnect();
  }

  async deleteVM(_vmId: string): Promise<void> {
    throw new Error('Cannot delete a bare metal machine');
  }

  async updateVM(
    _vmId: string,
    _config: { cores?: number; memory?: number; diskSize?: number }
  ): Promise<void> {
    throw new Error('VM resource update not supported for this provider');
  }

  async getVMIP(_vmId: string): Promise<string | null> {
    return this.host;
  }

  // ---------------------------------------------------------------------------
  // Snapshots — Not supported on bare metal
  // ---------------------------------------------------------------------------

  async listSnapshots(_vmId: string): Promise<SnapshotInfo[]> {
    return [];
  }

  async createSnapshot(_vmId: string, _name: string): Promise<void> {
    throw new Error('Snapshots are not supported on bare metal machines');
  }

  async restoreSnapshot(_vmId: string, _snapshotId: string): Promise<void> {
    throw new Error('Snapshots are not supported on bare metal machines');
  }

  async deleteSnapshot(_vmId: string, _snapshotId: string): Promise<void> {
    throw new Error('Snapshots are not supported on bare metal machines');
  }

  // ---------------------------------------------------------------------------
  // System stats via SSH commands
  // ---------------------------------------------------------------------------

  private async getSystemStats(): Promise<SystemStats> {
    // Run multiple commands in one SSH session for efficiency
    const output = await this.exec(
      [
        'hostname',
        'nproc',
        'cat /proc/uptime | cut -d" " -f1',
        "free -b | awk '/Mem:/ {print $2, $3}'",
        "df -B1 --total | awk '/total/ {print $2, $3}'",
        'cat /proc/loadavg | cut -d" " -f1',
        "cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | cut -d= -f2 | tr -d '\"'",
      ].join(' && echo "---SEPARATOR---" && ')
    );

    const parts = output.split('---SEPARATOR---').map((s) => s.trim());

    const hostname = parts[0] || 'unknown';
    const cpuCores = parseInt(parts[1]) || 1;
    const uptime = Math.floor(parseFloat(parts[2]) || 0);
    const [memTotal, memUsed] = (parts[3] || '0 0').split(' ').map(Number);
    const [diskTotal, diskUsed] = (parts[4] || '0 0').split(' ').map(Number);
    const loadAvg = parseFloat(parts[5]) || 0;
    const os = parts[6] || 'Linux';

    return {
      hostname,
      cpuCores,
      cpuUsage: loadAvg / cpuCores, // Normalized 0-1
      memTotal: memTotal || 0,
      memUsed: memUsed || 0,
      diskTotal: diskTotal || 0,
      diskUsed: diskUsed || 0,
      uptime,
      os,
    };
  }
}

interface SystemStats {
  hostname: string;
  cpuCores: number;
  cpuUsage: number;
  memTotal: number;
  memUsed: number;
  diskTotal: number;
  diskUsed: number;
  uptime: number;
  os: string;
}
