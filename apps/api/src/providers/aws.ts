import type { ProviderType } from '@prisma/client';
import {
  EC2Client,
  DescribeRegionsCommand,
  DescribeInstancesCommand,
  DescribeAvailabilityZonesCommand,
  StartInstancesCommand,
  StopInstancesCommand,
  RebootInstancesCommand,
  TerminateInstancesCommand,
  DescribeSnapshotsCommand,
  CreateSnapshotCommand,
  DeleteSnapshotCommand,
  CreateImageCommand,
  DeregisterImageCommand,
  DescribeImagesCommand,
  type Instance,
  type Reservation,
} from '@aws-sdk/client-ec2';
import type {
  InfraProvider,
  ProviderCredentials,
  AWSCredentials,
  NodeInfo,
  NodeStats,
  VMInfo,
  VMDetail,
  SnapshotInfo,
} from './types.js';

// =============================================================================
// AWS EC2 Provider
// =============================================================================

export class AWSProvider implements InfraProvider {
  readonly type: ProviderType = 'AWS';

  private client: EC2Client;
  private region: string;

  constructor(credentials: ProviderCredentials) {
    const creds = credentials as AWSCredentials;
    if (!creds.accessKeyId || !creds.secretAccessKey || !creds.region) {
      throw new Error('AWS provider requires accessKeyId, secretAccessKey, and region');
    }

    this.region = creds.region;
    this.client = new EC2Client({
      region: creds.region,
      credentials: {
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
      },
    });
  }

  disconnect(): void {
    this.client.destroy();
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const result = await this.client.send(new DescribeRegionsCommand({}));
      const regionCount = result.Regions?.length || 0;
      return {
        success: true,
        message: `Connected to AWS EC2 (${this.region}, ${regionCount} regions available)`,
      };
    } catch (err: any) {
      return { success: false, message: `Connection failed: ${err.message}` };
    }
  }

  // ---------------------------------------------------------------------------
  // Nodes — AWS availability zones serve as logical "nodes"
  // ---------------------------------------------------------------------------

  async listNodes(): Promise<NodeInfo[]> {
    const result = await this.client.send(
      new DescribeAvailabilityZonesCommand({ Filters: [{ Name: 'state', Values: ['available'] }] }),
    );

    return (result.AvailabilityZones || []).map((az) => ({
      id: az.ZoneId || az.ZoneName || 'unknown',
      name: az.ZoneName || 'unknown',
      status: az.State === 'available' ? 'online' as const : 'offline' as const,
      cpu: 0,
      maxCpu: 0,
      mem: 0,
      maxMem: 0,
      disk: 0,
      maxDisk: 0,
      uptime: 0,
    }));
  }

  async getNodeStats(nodeId: string): Promise<NodeStats> {
    // Aggregate from instances in this AZ
    const instances = await this.getAllInstances();
    const azInstances = instances.filter(
      (i) => i.Placement?.AvailabilityZone === nodeId,
    );

    let totalCpu = 0;
    let totalMem = 0;

    for (const inst of azInstances) {
      const spec = INSTANCE_SPECS[inst.InstanceType || ''];
      if (spec) {
        totalCpu += spec.vcpus;
        totalMem += spec.memoryGb * 1024 * 1024 * 1024;
      }
    }

    return {
      cpu: 0,
      maxCpu: totalCpu,
      mem: 0,
      maxMem: totalMem,
      disk: 0,
      maxDisk: 0,
      uptime: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // VM management — EC2 instances are the "VMs"
  // ---------------------------------------------------------------------------

  async listVMs(nodeId?: string): Promise<VMInfo[]> {
    const instances = await this.getAllInstances();

    let filtered = instances;
    if (nodeId) {
      filtered = instances.filter(
        (i) => i.Placement?.AvailabilityZone === nodeId,
      );
    }

    return filtered.map(mapEC2Instance);
  }

  async getVM(vmId: string): Promise<VMDetail> {
    const result = await this.client.send(
      new DescribeInstancesCommand({ InstanceIds: [vmId] }),
    );

    const instance = result.Reservations?.[0]?.Instances?.[0];
    if (!instance) throw new Error(`EC2 instance ${vmId} not found`);

    const base = mapEC2Instance(instance);
    const spec = INSTANCE_SPECS[instance.InstanceType || ''];

    return {
      ...base,
      config: {
        cores: spec?.vcpus || 0,
        memory: (spec?.memoryGb || 0) * 1024, // GB → MB
        networks: [
          ...(instance.PublicIpAddress
            ? [{ id: 'public', ipAddress: instance.PublicIpAddress }]
            : []),
          ...(instance.PrivateIpAddress
            ? [{ id: 'private', ipAddress: instance.PrivateIpAddress }]
            : []),
        ],
        disks: (instance.BlockDeviceMappings || []).map((bd, i) => ({
          id: bd.DeviceName || `disk-${i}`,
          storage: 'ebs',
          size: 0, // Would need DescribeVolumes for actual size
        })),
        osType: instance.PlatformDetails || undefined,
      },
    };
  }

  async startVM(vmId: string): Promise<void> {
    await this.client.send(new StartInstancesCommand({ InstanceIds: [vmId] }));
    await this.waitForState(vmId, 'running');
  }

  async stopVM(vmId: string): Promise<void> {
    await this.client.send(new StopInstancesCommand({ InstanceIds: [vmId] }));
    await this.waitForState(vmId, 'stopped');
  }

  async rebootVM(vmId: string): Promise<void> {
    await this.client.send(new RebootInstancesCommand({ InstanceIds: [vmId] }));
  }

  async deleteVM(vmId: string): Promise<void> {
    await this.client.send(new TerminateInstancesCommand({ InstanceIds: [vmId] }));
  }

  async getVMIP(vmId: string): Promise<string | null> {
    const result = await this.client.send(
      new DescribeInstancesCommand({ InstanceIds: [vmId] }),
    );

    const instance = result.Reservations?.[0]?.Instances?.[0];
    return instance?.PublicIpAddress || instance?.PrivateIpAddress || null;
  }

  // ---------------------------------------------------------------------------
  // Snapshots — AMI-based snapshots for EC2
  // ---------------------------------------------------------------------------

  async listSnapshots(vmId: string): Promise<SnapshotInfo[]> {
    // List AMIs created from this instance
    const result = await this.client.send(
      new DescribeImagesCommand({
        Owners: ['self'],
        Filters: [{ Name: 'tag:SourceInstanceId', Values: [vmId] }],
      }),
    );

    return (result.Images || []).map((img) => ({
      id: img.ImageId || '',
      name: img.Name || img.ImageId || '',
      description: img.Description,
      createdAt: img.CreationDate ? new Date(img.CreationDate) : undefined,
    }));
  }

  async createSnapshot(vmId: string, name: string, description?: string): Promise<void> {
    await this.client.send(
      new CreateImageCommand({
        InstanceId: vmId,
        Name: name,
        Description: description || name,
        NoReboot: true,
        TagSpecifications: [{
          ResourceType: 'image',
          Tags: [{ Key: 'SourceInstanceId', Value: vmId }],
        }],
      }),
    );
  }

  async restoreSnapshot(_vmId: string, _snapshotId: string): Promise<void> {
    // Restoring an AMI requires launching a new instance — not a simple in-place operation.
    throw new Error('AWS does not support in-place snapshot restore. Launch a new instance from the AMI instead.');
  }

  async deleteSnapshot(_vmId: string, snapshotId: string): Promise<void> {
    // Deregister the AMI and delete associated EBS snapshots
    const imageResult = await this.client.send(
      new DescribeImagesCommand({ ImageIds: [snapshotId] }),
    );

    const image = imageResult.Images?.[0];
    if (image) {
      await this.client.send(new DeregisterImageCommand({ ImageId: snapshotId }));

      // Delete associated EBS snapshots
      for (const bd of image.BlockDeviceMappings || []) {
        if (bd.Ebs?.SnapshotId) {
          await this.client.send(
            new DeleteSnapshotCommand({ SnapshotId: bd.Ebs.SnapshotId }),
          );
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private async getAllInstances(): Promise<Instance[]> {
    const result = await this.client.send(
      new DescribeInstancesCommand({
        Filters: [
          {
            Name: 'instance-state-name',
            Values: ['running', 'stopped', 'pending', 'stopping'],
          },
        ],
      }),
    );

    const instances: Instance[] = [];
    for (const reservation of result.Reservations || []) {
      for (const instance of reservation.Instances || []) {
        instances.push(instance);
      }
    }
    return instances;
  }

  private async waitForState(
    instanceId: string,
    targetState: string,
    timeoutMs = 300_000,
  ): Promise<void> {
    const startTime = Date.now();
    const pollInterval = 5000;

    while (Date.now() - startTime < timeoutMs) {
      const result = await this.client.send(
        new DescribeInstancesCommand({ InstanceIds: [instanceId] }),
      );

      const state = result.Reservations?.[0]?.Instances?.[0]?.State?.Name;
      if (state === targetState) return;

      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    throw new Error(`EC2 instance ${instanceId} did not reach state ${targetState} within ${timeoutMs}ms`);
  }
}

// =============================================================================
// Mapping helpers
// =============================================================================

function mapEC2State(state?: string): VMInfo['status'] {
  switch (state) {
    case 'running': return 'running';
    case 'stopped': return 'stopped';
    case 'pending':
    case 'stopping':
    case 'shutting-down':
      return 'unknown';
    default: return 'unknown';
  }
}

function mapEC2Instance(inst: Instance): VMInfo {
  const spec = INSTANCE_SPECS[inst.InstanceType || ''];
  const nameTag = inst.Tags?.find((t) => t.Key === 'Name');

  return {
    id: inst.InstanceId || '',
    name: nameTag?.Value || inst.InstanceId || '',
    node: inst.Placement?.AvailabilityZone,
    type: 'vm',
    status: mapEC2State(inst.State?.Name),
    cpu: 0,
    cpus: spec?.vcpus || 0,
    mem: 0,
    maxMem: (spec?.memoryGb || 0) * 1024 * 1024 * 1024,
    disk: 0,
    maxDisk: 0,
    uptime: inst.LaunchTime
      ? Math.floor((Date.now() - inst.LaunchTime.getTime()) / 1000)
      : 0,
    ipAddress: inst.PublicIpAddress || inst.PrivateIpAddress,
  };
}

// Common instance type specs (subset — used for CPU/memory display)
const INSTANCE_SPECS: Record<string, { vcpus: number; memoryGb: number }> = {
  't2.nano': { vcpus: 1, memoryGb: 0.5 },
  't2.micro': { vcpus: 1, memoryGb: 1 },
  't2.small': { vcpus: 1, memoryGb: 2 },
  't2.medium': { vcpus: 2, memoryGb: 4 },
  't2.large': { vcpus: 2, memoryGb: 8 },
  't3.nano': { vcpus: 2, memoryGb: 0.5 },
  't3.micro': { vcpus: 2, memoryGb: 1 },
  't3.small': { vcpus: 2, memoryGb: 2 },
  't3.medium': { vcpus: 2, memoryGb: 4 },
  't3.large': { vcpus: 2, memoryGb: 8 },
  'm5.large': { vcpus: 2, memoryGb: 8 },
  'm5.xlarge': { vcpus: 4, memoryGb: 16 },
  'm5.2xlarge': { vcpus: 8, memoryGb: 32 },
  'm5.4xlarge': { vcpus: 16, memoryGb: 64 },
  'c5.large': { vcpus: 2, memoryGb: 4 },
  'c5.xlarge': { vcpus: 4, memoryGb: 8 },
  'c5.2xlarge': { vcpus: 8, memoryGb: 16 },
  'r5.large': { vcpus: 2, memoryGb: 16 },
  'r5.xlarge': { vcpus: 4, memoryGb: 32 },
  'r5.2xlarge': { vcpus: 8, memoryGb: 64 },
};
