import { configDriftReportRepository } from '../../../repositories/configDriftReport.js';
import { gitBuildStatusRepository } from '../../../repositories/gitBuildStatus.js';
import { healthCheckResultRepository } from '../../../repositories/healthCheckResult.js';
import { jobRepository } from '../../../repositories/job.js';
import { orgMemberRepository } from '../../../repositories/orgMember.js';
import { serverRepository } from '../../../repositories/server.js';
import { serviceRepository } from '../../../repositories/service.js';
import { serviceCredentialVersionRepository } from '../../../repositories/serviceCredentialVersion.js';
import { serviceMeshPolicyRepository } from '../../../repositories/serviceMeshPolicy.js';
import { serviceSloRepository } from '../../../repositories/serviceSlo.js';
import { serviceVersionRepository } from '../../../repositories/serviceVersion.js';
import { tfStateSnapshotRepository } from '../../../repositories/tfStateSnapshot.js';
import { vulnerabilityReportRepository } from '../../../repositories/vulnerabilityReport.js';
import { Router } from 'express';
import { z } from 'zod';
import { jobQueue } from '../../../lib/queue.js';
import { parsePagination } from '../../../lib/pagination.js';
import { requireOrg, requireServiceAccess } from '../../../middleware/rbac.js';
import { AppError } from '../../../middleware/error.js';
import { auditRequest } from '../../../services/audit.js';
import { decryptAsync } from '../../../services/config.js';
import { getSecretsManager } from '../../../services/secrets-manager.js';
import { createProvider } from '../../../providers/registry.js';
import { checkPlanLimit } from '../../../services/license.js';
import multer from 'multer';
import { readFileSync, unlinkSync } from 'fs';
import { Client as SSHClient } from 'ssh2';
const upload = multer({ dest: '/tmp/uploads/', limits: { fileSize: 100 * 1024 * 1024 } }); // 100MB max

export function registerOpsRoutes(coreRouter: Router): void {
  coreRouter.patch('/:id/cost', requireServiceAccess('ADMIN'), async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;

      const schema = z.object({
        monthlyCost: z.number().min(0),

        costCurrency: z.string().min(1).max(3),
      });

      const { monthlyCost, costCurrency } = schema.parse(req.body);

      const service = await serviceRepository.update({
        where: { id: serviceId },

        data: { monthlyCost, costCurrency },
      });

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',

        resource: 'service',

        resourceId: service.id,

        details: { monthlyCost, costCurrency },
      });

      res.json({
        id: service.id,

        monthlyCost: service.monthlyCost,

        costCurrency: service.costCurrency,
      });
    } catch (err) {
      next(err);
    }
  });

  // Update service dependencies

  coreRouter.patch('/:id/dependencies', requireServiceAccess('ADMIN'), async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;

      const schema = z.object({ dependsOn: z.array(z.string()) });

      const { dependsOn } = schema.parse(req.body);

      // Prevent self-dependency and ensure all IDs exist in the same org

      const service = await serviceRepository.findUnique({
        where: { id: serviceId },

        select: { orgId: true },
      });

      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

      const ids = [...new Set(dependsOn)].filter((id) => id !== serviceId);

      if (ids.length > 0) {
        const existing = await serviceRepository.count({
          where: { id: { in: ids }, orgId: service.orgId },
        });

        if (existing !== ids.length)
          throw new AppError(400, 'One or more dependency IDs are invalid', 'INVALID_DEPENDENCIES');
      }

      const updated = await serviceRepository.update({
        where: { id: serviceId },

        data: { dependsOn: ids },
      });

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',

        resource: 'service',

        resourceId: serviceId,

        details: { dependsOn: ids },
      });

      res.json({ id: updated.id, dependsOn: updated.dependsOn });
    } catch (err) {
      next(err);
    }
  });

  // Toggle maintenance mode for a service

  coreRouter.patch('/:id/maintenance', requireServiceAccess('ADMIN'), async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;

      const schema = z.object({ enabled: z.boolean() });

      const { enabled } = schema.parse(req.body);

      const service = await serviceRepository.update({
        where: { id: serviceId },

        data: { maintenanceMode: enabled },
      });

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',

        resource: 'service',

        resourceId: service.id,

        details: { maintenanceMode: enabled },
      });

      res.json({ id: service.id, maintenanceMode: service.maintenanceMode });
    } catch (err) {
      next(err);
    }
  });

  // Update VM resources (CPU, RAM, disk)

  coreRouter.put('/:id/resources', requireServiceAccess('ADMIN'), async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;

      const schema = z.object({
        cores: z.number().min(1).max(32).optional(),

        memory: z.number().min(512).max(65536).optional(),

        diskSize: z.number().min(10).max(2000).optional(),
      });

      const config = schema.parse(req.body);

      const service = await serviceRepository.findUnique({
        where: { id: serviceId },

        include: { server: { include: { provider: true } } },
      });

      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

      if (!service.vmId) throw new AppError(400, 'Service has no VM', 'NO_VM');

      const infra = createProvider(
        service.server.provider.type,

        service.server.provider.credentials as Record<string, unknown>
      );

      await infra.updateVM(String(service.vmId), config);

      infra.disconnect();

      await auditRequest(req, {
        action: 'SERVICE_UPDATED',

        resource: 'service',

        resourceId: service.id,

        details: config,
      });

      res.json({ success: true, updated: config });
    } catch (err) {
      next(err);
    }
  });

  // Sync VM config from Proxmox

  coreRouter.post('/:id/sync', requireServiceAccess('MEMBER'), async (req, res, next) => {
    try {
      const serviceId = (req.params as Record<string, string>).id;

      const service = await serviceRepository.findUnique({
        where: { id: serviceId },

        include: { server: { include: { provider: true } } },
      });

      if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

      if (!service.vmId) throw new AppError(400, 'Service has no VM', 'NO_VM');

      const infra = createProvider(
        service.server.provider.type,

        service.server.provider.credentials as Record<string, unknown>
      );

      const vm = await infra.getVM(String(service.vmId));

      const ip = await infra.getVMIP(String(service.vmId));

      infra.disconnect();

      const updateData: Record<string, unknown> = {};

      if (ip && ip !== service.ipAddress) updateData.ipAddress = ip;

      const currentOutputs = (service.outputs as Record<string, unknown>) || {};

      updateData.outputs = {
        ...currentOutputs,

        _vmConfig: {
          cores: vm.config.cores,

          memory: vm.config.memory,

          disks: vm.config.disks.map((d) => ({ id: d.id, size: d.size })),

          status: vm.status,
        },
      };

      await serviceRepository.update({ where: { id: serviceId }, data: updateData });

      res.json({
        vmConfig: {
          cores: vm.config.cores,

          sockets: vm.config.sockets,

          memory: vm.config.memory,

          disks: vm.config.disks,

          status: vm.status,

          ipAddress: ip,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Upload file to service VM

  coreRouter.post(
    '/:id/upload',

    requireServiceAccess('ADMIN'),

    upload.single('file'),

    async (req, res, next) => {
      try {
        const serviceId = (req.params as Record<string, string>).id;

        const file = req.file;

        if (!file) throw new AppError(400, 'No file uploaded', 'NO_FILE');

        const service = await serviceRepository.findUnique({
          where: { id: serviceId },

          include: { server: { include: { provider: true } } },
        });

        if (!service) throw new AppError(404, 'Service not found', 'NOT_FOUND');

        if (!service.ipAddress) throw new AppError(400, 'Service has no IP address', 'NO_IP');

        const creds = service.server.provider.credentials as Record<string, unknown>;

        const jumpHost = creds.sshJumpHost as string | undefined;

        const sshKeyPath = process.env.SSH_KEY_PATH || '/run/secrets/ssh_key';

        const privateKey = readFileSync(sshKeyPath);

        const dataPath =
          service.catalogSlug === 'game-server' ? '/opt/game-server/data' : '/opt/service-data';

        const isZip = file.originalname.endsWith('.zip');

        const isTarGz = file.originalname.endsWith('.tar.gz') || file.originalname.endsWith('.tgz');

        if (!isZip && !isTarGz) {
          try {
            unlinkSync(file.path);
          } catch {
            /* cleanup */
          }

          throw new AppError(400, 'Only .zip and .tar.gz files are supported', 'INVALID_FORMAT');
        }

        const fileData = readFileSync(file.path);

        const magic = fileData.subarray(0, 4);

        const isValidZip = isZip && magic[0] === 0x50 && magic[1] === 0x4b;

        const isValidGzip = isTarGz && magic[0] === 0x1f && magic[1] === 0x8b;

        if (!isValidZip && !isValidGzip) {
          try {
            unlinkSync(file.path);
          } catch {
            /* cleanup */
          }

          throw new AppError(
            400,

            'Invalid file format — file header does not match extension',

            'INVALID_FORMAT'
          );
        }

        await new Promise<void>((resolve, reject) => {
          const doUpload = (client: SSHClient) => {
            client.sftp((err, sftp) => {
              if (err) {
                client.end();

                reject(err);

                return;
              }

              const remotePath = `/tmp/upload-${Date.now()}${isZip ? '.zip' : '.tar.gz'}`;

              const ws = sftp.createWriteStream(remotePath);

              ws.on('close', () => {
                const extractCmd = isZip
                  ? `cd ${dataPath} && sudo unzip -o -j ${remotePath} -d ${dataPath} && sudo rm ${remotePath}`
                  : `cd ${dataPath} && sudo tar xzf ${remotePath} --no-absolute-filenames && sudo rm ${remotePath}`;

                client.exec(extractCmd, (err2, stream) => {
                  if (err2) {
                    client.end();

                    reject(err2);

                    return;
                  }

                  stream.on('close', (code: number) => {
                    client.exec('systemctl --user restart game-server', (err3, stream2) => {
                      if (err3) {
                        client.end();

                        reject(err3);

                        return;
                      }

                      stream2.on('close', () => {
                        client.end();

                        resolve();
                      });
                    });
                  });

                  stream.stderr.on('data', () => {});
                });
              });

              ws.on('error', (e: Error) => {
                client.end();

                reject(e);
              });

              ws.end(fileData);
            });
          };

          const targetClient = new SSHClient();

          const connectOpts: any = {
            host: service.ipAddress,

            port: 22,

            username: 'deploy',

            privateKey,

            readyTimeout: 30000,
          };

          if (jumpHost) {
            const bastion = new SSHClient();

            bastion.on('ready', () => {
              bastion.forwardOut('127.0.0.1', 0, service.ipAddress!, 22, (err, stream) => {
                if (err) {
                  bastion.end();

                  reject(err);

                  return;
                }

                targetClient.on('ready', () => doUpload(targetClient));

                targetClient.on('error', (e) => {
                  bastion.end();

                  reject(e);
                });

                targetClient.connect({
                  ...connectOpts,

                  host: undefined,

                  port: undefined,

                  sock: stream,
                });
              });
            });

            bastion.on('error', reject);

            const bastionUser = (creds.sshUsername as string) || 'root';

            bastion.connect({
              host: jumpHost.replace(/.*@/, ''),

              port: 22,

              username: bastionUser,

              privateKey,

              readyTimeout: 15000,
            });

            targetClient.on('close', () => bastion.end());
          } else {
            targetClient.on('ready', () => doUpload(targetClient));

            targetClient.on('error', reject);

            targetClient.connect(connectOpts);
          }
        });

        try {
          unlinkSync(file.path);
        } catch {}

        await auditRequest(req, {
          action: 'SERVICE_UPDATED',

          resource: 'service',

          resourceId: service.id,

          details: { upload: file.originalname, size: file.size },
        });

        res.json({ success: true, filename: file.originalname, size: file.size });
      } catch (err) {
        if (req.file?.path)
          try {
            unlinkSync(req.file.path);
          } catch {}

        next(err);
      }
    }
  );

  // --- Generic service logs (docker containers / journald on the service VM) ---

  // GET /:id/logs/targets — list available log targets

  coreRouter.get('/:id/logs/targets', requireServiceAccess('MEMBER'), async (req, res, next) => {
    try {
      const { listLogTargets } = await import('../../../services/service-logs.js');

      const targets = await listLogTargets((req.params as Record<string, string>).id);

      res.json({ targets });
    } catch (err) {
      next(err);
    }
  });

  const logsQuerySchema = z.object({
    source: z.enum(['docker', 'journald', 'podman']),

    target: z.string().min(1).max(200),

    lines: z.coerce.number().int().min(1).max(2000).optional().default(200),
  });

  // GET /:id/logs?source&target&lines — tail a log target

  coreRouter.get('/:id/logs', requireServiceAccess('MEMBER'), async (req, res, next) => {
    try {
      const query = logsQuerySchema.parse(req.query);

      const { getServiceLogs } = await import('../../../services/service-logs.js');

      const lines = await getServiceLogs((req.params as Record<string, string>).id, query);

      res.json({ lines });
    } catch (err) {
      next(err);
    }
  });

  // GET /:id/metrics — live per-container resource usage (docker stats on the

  // service VM). Returns an empty list when the VM has no docker.

  coreRouter.get('/:id/metrics', requireServiceAccess('MEMBER'), async (req, res, next) => {
    try {
      const { sshExecOnService } = await import('../../../services/service-logs.js');

      const serviceId = (req.params as Record<string, string>).id;

      const result = await sshExecOnService(
        serviceId,

        `command -v docker >/dev/null 2>&1 && docker stats --no-stream --format '{{json .}}' 2>/dev/null || true`,

        { timeout: 20000 }
      );

      const containers = result.stdout

        .split('\n')

        .map((line) => line.trim())

        .filter(Boolean)

        .map((line) => {
          try {
            const obj = JSON.parse(line);

            return {
              name: obj.Name as string,

              cpuPct: parseFloat(String(obj.CPUPerc).replace('%', '')) || 0,

              memUsage: String(obj.MemUsage ?? ''),

              memPct: parseFloat(String(obj.MemPerc).replace('%', '')) || 0,
            };
          } catch {
            return null;
          }
        })

        .filter((c) => c !== null);

      res.json({ containers });
    } catch (err) {
      next(err);
    }
  });

  // --- Scheduled per-service tasks (cron-driven SSH commands) ---
}
