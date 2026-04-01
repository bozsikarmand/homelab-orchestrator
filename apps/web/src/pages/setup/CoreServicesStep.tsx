import { useState } from 'react';
import { Shield, Globe, Loader2, Check, X } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';

interface CoreServicesStepProps {
  onNext: () => void;
  onBack: () => void;
}

interface ServiceStatus {
  deploying: boolean;
  completed: boolean;
  error: string | null;
  jobId: string | null;
}

export function CoreServicesStep({ onNext, onBack }: CoreServicesStepProps) {
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const [deployOpenBao, setDeployOpenBao] = useState(true);
  const [deployTraefik, setDeployTraefik] = useState(true);
  const [openBaoIp, setOpenBaoIp] = useState('192.168.100.120');
  const [traefikIp, setTraefikIp] = useState('192.168.100.110');
  const [traefikDomain, setTraefikDomain] = useState('armands.dev');
  const [openBaoStatus, setOpenBaoStatus] = useState<ServiceStatus>({ deploying: false, completed: false, error: null, jobId: null });
  const [traefikStatus, setTraefikStatus] = useState<ServiceStatus>({ deploying: false, completed: false, error: null, jobId: null });
  const [deploying, setDeploying] = useState(false);

  const deployService = async (
    slug: string,
    ip: string,
    extraConfig: Record<string, string>,
    setStatus: (s: ServiceStatus) => void,
  ) => {
    setStatus({ deploying: true, completed: false, error: null, jobId: null });

    try {
      // Get server and next VM ID
      const { servers } = await api.get<{ servers: any[] }>(`/servers/org/${orgId}`);
      const server = servers[0];
      if (!server) throw new Error('No server configured');

      const { vmId } = await api.get<{ vmId: number }>(`/providers/${orgId}/${server.providerId}/next-vmid`);

      const res = await api.post<{ service: any; job: any }>('/services', {
        orgId,
        serverId: server.id,
        catalogSlug: slug,
        name: slug === 'openbao' ? 'OpenBao Secrets Manager' : 'Traefik Reverse Proxy',
        config: {
          ip_address: ip.includes('/') ? ip : `${ip}/24`,
          gateway: '192.168.100.1',
          vm_id: String(vmId),
          ...extraConfig,
        },
      });

      // Poll job status
      const jobId = res.job?.id;
      setStatus({ deploying: true, completed: false, error: null, jobId });

      if (jobId) {
        const pollInterval = setInterval(async () => {
          try {
            const { service } = await api.get<{ service: any }>(`/services/${res.service.id}`);
            if (service.status === 'RUNNING') {
              clearInterval(pollInterval);
              setStatus({ deploying: false, completed: true, error: null, jobId });
            } else if (service.status === 'ERROR') {
              clearInterval(pollInterval);
              setStatus({ deploying: false, completed: false, error: 'Deploy failed — check job logs', jobId });
            }
          } catch { /* ignore poll errors */ }
        }, 5000);
      }
    } catch (err: any) {
      setStatus({ deploying: false, completed: false, error: err.message, jobId: null });
    }
  };

  const handleDeploy = async () => {
    setDeploying(true);

    if (deployOpenBao) {
      await deployService('openbao', openBaoIp, {}, setOpenBaoStatus);
      // Wait for OpenBao to finish before Traefik
      await new Promise<void>((resolve) => {
        const check = setInterval(async () => {
          try {
            const { services } = await api.get<{ services: any[] }>(`/services/org/${orgId}`);
            const bao = services.find((s: any) => s.catalogSlug === 'openbao');
            if (bao?.status === 'RUNNING' || bao?.status === 'ERROR') {
              clearInterval(check);
              resolve();
            }
          } catch { /* ignore */ }
        }, 5000);
      });
    }

    if (deployTraefik) {
      await deployService('traefik', traefikIp, { domain: traefikDomain }, setTraefikStatus);
    }
  };

  const allDone = (!deployOpenBao || openBaoStatus.completed) && (!deployTraefik || traefikStatus.completed);
  const hasError = openBaoStatus.error || traefikStatus.error;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Core Services</h2>
        <p className="mt-1 text-gray-600 dark:text-gray-400">
          Deploy essential infrastructure services. These are recommended for a full setup.
        </p>
      </div>

      <div className="space-y-3">
        <label className="flex items-center gap-3 p-4 rounded-lg border border-gray-200 dark:border-gray-700 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800">
          <input
            type="checkbox"
            checked={deployOpenBao}
            onChange={(e) => setDeployOpenBao(e.target.checked)}
            disabled={deploying}
            className="rounded border-gray-300 text-brand-600"
          />
          <Shield className="w-5 h-5 text-brand-600 shrink-0" />
          <div className="flex-1">
            <div className="font-medium text-gray-900 dark:text-white">OpenBao Secrets Manager</div>
            <div className="text-xs text-gray-500 dark:text-gray-400">Secure secrets storage with Transit encryption</div>
          </div>
          {openBaoStatus.deploying && <Loader2 className="w-5 h-5 animate-spin text-brand-500 shrink-0" />}
          {openBaoStatus.completed && <Check className="w-5 h-5 text-green-500 shrink-0" />}
          {openBaoStatus.error && <X className="w-5 h-5 text-red-500 shrink-0" />}
        </label>
        {deployOpenBao && !deploying && (
          <div className="ml-10 -mt-1 mb-2">
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">VM IP Address</label>
            <input
              type="text"
              value={openBaoIp}
              onChange={(e) => setOpenBaoIp(e.target.value)}
              className="w-48 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-xs text-gray-900 dark:text-white"
            />
          </div>
        )}

        <label className="flex items-center gap-3 p-4 rounded-lg border border-gray-200 dark:border-gray-700 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800">
          <input
            type="checkbox"
            checked={deployTraefik}
            onChange={(e) => setDeployTraefik(e.target.checked)}
            disabled={deploying}
            className="rounded border-gray-300 text-brand-600"
          />
          <Globe className="w-5 h-5 text-brand-600 shrink-0" />
          <div className="flex-1">
            <div className="font-medium text-gray-900 dark:text-white">Traefik Reverse Proxy</div>
            <div className="text-xs text-gray-500 dark:text-gray-400">HTTPS routing + Cloudflare tunnel integration</div>
          </div>
          {traefikStatus.deploying && <Loader2 className="w-5 h-5 animate-spin text-brand-500 shrink-0" />}
          {traefikStatus.completed && <Check className="w-5 h-5 text-green-500 shrink-0" />}
          {traefikStatus.error && <X className="w-5 h-5 text-red-500 shrink-0" />}
        </label>
        {deployTraefik && !deploying && (
          <div className="ml-10 -mt-1 mb-2 flex gap-3">
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">VM IP Address</label>
              <input
                type="text"
                value={traefikIp}
                onChange={(e) => setTraefikIp(e.target.value)}
                className="w-48 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-xs text-gray-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">Domain</label>
              <input
                type="text"
                value={traefikDomain}
                onChange={(e) => setTraefikDomain(e.target.value)}
                className="w-48 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-2 py-1 text-xs text-gray-900 dark:text-white"
              />
            </div>
          </div>
        )}
      </div>

      {hasError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3 text-sm text-red-700 dark:text-red-400">
          {openBaoStatus.error || traefikStatus.error}
        </div>
      )}

      <div className="flex justify-between pt-4 border-t border-gray-200 dark:border-gray-700">
        <button onClick={onBack} className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white">
          Back
        </button>
        <div className="flex gap-3">
          {!deploying && !allDone && (
            <button onClick={onNext} className="px-4 py-2 text-gray-500 hover:text-gray-700 text-sm">
              Skip
            </button>
          )}
          {!deploying && !allDone && (deployOpenBao || deployTraefik) && (
            <button
              onClick={handleDeploy}
              className="px-6 py-2 bg-brand-600 text-white rounded-lg font-medium hover:bg-brand-700"
            >
              Deploy Selected
            </button>
          )}
          {allDone && (
            <button
              onClick={onNext}
              className="px-6 py-2 bg-brand-600 text-white rounded-lg font-medium hover:bg-brand-700"
            >
              Continue
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
