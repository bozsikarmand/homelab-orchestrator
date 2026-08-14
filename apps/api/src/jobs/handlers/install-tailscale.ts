import { serviceRepository } from '../../repositories/service.js';
import { Job } from 'bullmq';
import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { JobLogger } from '../log.js';
import { sshExecOnService } from '../../services/service-logs.js';

const execFileAsync = promisify(execFile);

const SCRIPT_PATH =
  '/homelab-core/infrastructure/terraform/modules/provisioner-tailscale-client/scripts/install-tailscale.sh';
const REMOTE_SCRIPT_PATH = '/tmp/install-tailscale.sh';

/**
 * Install and register Tailscale on a service VM.
 *
 * Job data:
 *   - serviceId: target service ID
 *   - headscaleUrl: Headscale server URL
 *   - authKey: Headscale pre-auth key
 *   - tags: comma-separated Tailscale tags (default: tag:homelab)
 */
export async function handleInstallTailscale(job: Job): Promise<void> {
  const { jobId, serviceId, headscaleUrl, authKey, tags = 'tag:homelab' } = job.data;
  const logger = new JobLogger(jobId);

  if (!serviceId || !headscaleUrl || !authKey) {
    throw new Error('Missing required job data: serviceId, headscaleUrl, authKey');
  }

  const service = await serviceRepository.findUnique({
    where: { id: serviceId },
    include: { server: { include: { provider: true } } },
  });
  if (!service) throw new Error('Service not found');
  if (!service.ipAddress) throw new Error('Service has no IP address');

  await logger.info(`Installing Tailscale on ${service.name} (${service.ipAddress})...`);

  // Read the install script from the mounted homelab-core path
  let scriptContent: string;
  try {
    scriptContent = await fs.readFile(SCRIPT_PATH, 'utf-8');
  } catch (err: any) {
    throw new Error(`Failed to read Tailscale install script: ${err.message}`);
  }

  // Upload script to the VM via SSH (base64-encoded to avoid quoting issues)
  const encoded = Buffer.from(scriptContent).toString('base64');
  await logger.info('Uploading Tailscale install script...');
  await sshExecOnService(
    serviceId,
    `echo '${encoded}' | base64 -d > ${REMOTE_SCRIPT_PATH} && chmod +x ${REMOTE_SCRIPT_PATH}`,
    { timeout: 30000 }
  );

  // Run the install script
  await logger.info('Running Tailscale installer...');
  const result = await sshExecOnService(
    serviceId,
    `sudo ${REMOTE_SCRIPT_PATH} --headscale-url '${headscaleUrl}' --auth-key '${authKey}' --operator root --tags '${tags}' --accept-routes`,
    { timeout: 300000 }
  );

  const out = result.stdout.trim();
  if (out) await logger.info(out.slice(0, 4000));
  const errOut = result.stderr.trim();
  if (errOut) await logger.warn(errOut.slice(0, 2000));

  await logger.info(`Tailscale installation completed on ${service.name}`);
}
