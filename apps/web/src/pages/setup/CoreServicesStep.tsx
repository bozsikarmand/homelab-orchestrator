import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Shield, Globe, Loader2, Check, X, Network, ChevronDown, ChevronUp } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { JobLogs } from '../../components/JobLogs';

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
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const [orgId, setOrgId] = useState(currentOrg?.id);

  // Org-level network config
  const [domain, setDomain] = useState('');
  const [gateway, setGateway] = useState('');
  const [subnetMask, setSubnetMask] = useState('/24');

  // Fetch orgId directly if not available from auth context (admin step just set cookies)
  useEffect(() => {
    if (currentOrg?.id) {
      setOrgId(currentOrg.id);
    } else {
      api
        .get<any>('/auth/me')
        .then((user) => {
          const org = user?.orgs?.[0];
          if (org?.id) setOrgId(org.id);
        })
        .catch(() => {});
    }
  }, [currentOrg?.id]);

  // Pre-fill domain from env if available
  useEffect(() => {
    api
      .get<Record<string, any>>('/setup/prefill')
      .then((data) => {
        if (data.domain && !domain) setDomain(data.domain);
      })
      .catch(() => {});
  }, []);

  // Storage pools
  const [storagePools, setStoragePools] = useState<
    { id: string; type: string; availableGB: number; totalGB: number }[]
  >([]);
  const [storagePool, setStoragePool] = useState('');

  // Fetch storage pools when orgId is available
  useEffect(() => {
    if (!orgId) return;
    api
      .get<{ servers: any[] }>(`/servers/org/${orgId}`)
      .then(({ servers }) => {
        const server = servers?.[0];
        if (!server) return;
        api
          .get<{ pools: typeof storagePools }>(
            `/providers/${orgId}/${server.providerId}/storage-pools`
          )
          .then((res) => {
            const pools = res.pools || [];
            setStoragePools(pools);
            if (pools.length > 0 && !storagePool) setStoragePool(pools[0].id);
          })
          .catch(() => {});
      })
      .catch(() => {});
  }, [orgId]);

  // Service deploy options
  const [deployOpenBao, setDeployOpenBao] = useState(true);
  const [deployTraefik, setDeployTraefik] = useState(true);
  const [openBaoIp, setOpenBaoIp] = useState('');
  const [traefikIp, setTraefikIp] = useState('');
  const [openBaoStatus, setOpenBaoStatus] = useState<ServiceStatus>({
    deploying: false,
    completed: false,
    error: null,
    jobId: null,
  });
  const [traefikStatus, setTraefikStatus] = useState<ServiceStatus>({
    deploying: false,
    completed: false,
    error: null,
    jobId: null,
  });
  const [deploying, setDeploying] = useState(false);
  const [openBaoLogsOpen, setOpenBaoLogsOpen] = useState(false);
  const [traefikLogsOpen, setTraefikLogsOpen] = useState(false);

  const saveOrgSettings = async () => {
    if (!orgId) return;
    await api.put(`/orgs/${orgId}/settings`, {
      domain: domain || undefined,
      defaultGateway: gateway || undefined,
      subnetMask: subnetMask || '/24',
    });
  };

  const deployService = async (
    slug: string,
    ip: string,
    extraConfig: Record<string, string>,
    setStatus: (s: ServiceStatus) => void,
    onJobStarted?: () => void
  ) => {
    setStatus({ deploying: true, completed: false, error: null, jobId: null });

    try {
      const { servers } = await api.get<{ servers: any[] }>(`/servers/org/${orgId}`);
      const server = servers[0];
      if (!server) throw new Error('No server configured');

      const res = await api.post<{ service: any; job: any }>(`/services/org/${orgId}`, {
        serverId: server.id,
        catalogSlug: slug,
        name:
          slug === 'openbao' ? t('setup.services.openBaoName') : t('setup.services.traefikName'),
        config: {
          ip_address: ip.includes('/') ? ip : `${ip}${subnetMask}`,
          gateway: gateway || undefined,
          ...(storagePool ? { storage_pool: storagePool } : {}),
          ...extraConfig,
        },
      });

      const jobId = res.job?.id;
      setStatus({ deploying: true, completed: false, error: null, jobId });
      if (jobId) onJobStarted?.();

      if (jobId) {
        const pollInterval = setInterval(async () => {
          try {
            const { service } = await api.get<{ service: any }>(`/services/${res.service.id}`);
            if (service.status === 'RUNNING') {
              clearInterval(pollInterval);
              setStatus({ deploying: false, completed: true, error: null, jobId });
            } else if (service.status === 'ERROR') {
              clearInterval(pollInterval);
              setStatus({
                deploying: false,
                completed: false,
                error: t('setup.services.deployFailed'),
                jobId,
              });
            }
          } catch {
            /* ignore poll errors */
          }
        }, 5000);
      }
    } catch (err: any) {
      setStatus({ deploying: false, completed: false, error: err.message, jobId: null });
    }
  };

  const handleDeploy = async () => {
    setDeploying(true);

    // Save org-level settings first
    await saveOrgSettings();

    if (deployOpenBao) {
      await deployService('openbao', openBaoIp, {}, setOpenBaoStatus, () =>
        setOpenBaoLogsOpen(true)
      );
      await new Promise<void>((resolve) => {
        const check = setInterval(async () => {
          try {
            const { services } = await api.get<{ services: any[] }>(`/services/org/${orgId}`);
            const bao = services.find((s: any) => s.catalogSlug === 'openbao');
            if (bao?.status === 'RUNNING' || bao?.status === 'ERROR') {
              clearInterval(check);
              resolve();
            }
          } catch {
            /* ignore */
          }
        }, 5000);
      });
    }

    if (deployTraefik) {
      await deployService('traefik', traefikIp, { domain }, setTraefikStatus, () =>
        setTraefikLogsOpen(true)
      );
    }
  };

  const handleSkip = async () => {
    // Save org settings even if skipping service deploy
    await saveOrgSettings();
    onNext();
  };

  const allDone =
    (!deployOpenBao || openBaoStatus.completed) && (!deployTraefik || traefikStatus.completed);
  const hasError = openBaoStatus.error || traefikStatus.error;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-zinc-900 dark:text-white">
          {t('setup.services.title')}
        </h2>
        <p className="mt-1 text-zinc-600 dark:text-zinc-500">{t('setup.services.description')}</p>
      </div>

      {/* Org-level network config */}
      {!deploying && (
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-4 space-y-3">
          <h3 className="font-medium text-zinc-900 dark:text-white flex items-center gap-2">
            <Network className="w-4 h-4" />
            {t('setup.services.networkConfig')}
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-500">
            {t('setup.services.networkConfigDesc')}
          </p>
          <div className="flex gap-3 flex-wrap">
            <div>
              <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                {t('setup.services.domain')}
              </label>
              <input
                type="text"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder={t('common.eg', { example: 'example.com' })}
                className="w-48 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                {t('setup.services.defaultGateway')}
              </label>
              <input
                type="text"
                value={gateway}
                onChange={(e) => setGateway(e.target.value)}
                placeholder={t('common.eg', { example: '192.168.1.1' })}
                className="w-48 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                {t('setup.services.subnet')}
              </label>
              <select
                value={subnetMask}
                onChange={(e) => setSubnetMask(e.target.value)}
                className="w-24 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs text-zinc-900 dark:text-white"
              >
                <option value="/24">/24</option>
                <option value="/23">/23</option>
                <option value="/22">/22</option>
                <option value="/16">/16</option>
              </select>
            </div>
          </div>
          {storagePools.length > 0 && (
            <div>
              <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                {t('marketplace.storagePool')}
              </label>
              <select
                value={storagePool}
                onChange={(e) => setStoragePool(e.target.value)}
                className="w-full rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs text-zinc-900 dark:text-white"
              >
                {storagePools.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.id} ({p.type} — {p.availableGB}GB / {p.totalGB}GB)
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {/* Service checkboxes */}
      <div className="space-y-3">
        {/* OpenBao card */}
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 overflow-hidden">
          <label className="flex items-center gap-3 p-4 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800">
            <input
              type="checkbox"
              checked={deployOpenBao}
              onChange={(e) => setDeployOpenBao(e.target.checked)}
              disabled={deploying}
              className="rounded border-zinc-300 text-accent-600"
            />
            <Shield className="w-5 h-5 text-accent-600 shrink-0" />
            <div className="flex-1">
              <div className="font-medium text-zinc-900 dark:text-white">
                {t('setup.services.openBaoName')}
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-500">
                {t('setup.services.openBaoDesc')}
              </div>
            </div>
            {openBaoStatus.deploying && (
              <Loader2 className="w-5 h-5 animate-spin text-accent-500 shrink-0" />
            )}
            {openBaoStatus.completed && <Check className="w-5 h-5 text-green-500 shrink-0" />}
            {openBaoStatus.error && <X className="w-5 h-5 text-red-500 shrink-0" />}
            {openBaoStatus.jobId && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  setOpenBaoLogsOpen((v) => !v);
                }}
                className="p-1 rounded-md text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
                title={t('services.logs')}
              >
                {openBaoLogsOpen ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>
            )}
          </label>
          {deployOpenBao && !deploying && (
            <div className="px-4 pb-3 ml-8">
              <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                {t('setup.services.vmIpAddress')}
              </label>
              <input
                type="text"
                value={openBaoIp}
                onChange={(e) => setOpenBaoIp(e.target.value)}
                placeholder={t('common.eg', { example: '10.0.0.20' })}
                className="w-48 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs text-zinc-900 dark:text-white"
              />
            </div>
          )}
          {openBaoStatus.jobId && openBaoLogsOpen && (
            <div className="px-4 pb-4 border-t border-zinc-100 dark:border-zinc-800">
              <div className="mt-3">
                <JobLogs jobId={openBaoStatus.jobId} />
              </div>
            </div>
          )}
        </div>

        {/* Traefik card */}
        <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 overflow-hidden">
          <label className="flex items-center gap-3 p-4 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800">
            <input
              type="checkbox"
              checked={deployTraefik}
              onChange={(e) => setDeployTraefik(e.target.checked)}
              disabled={deploying}
              className="rounded border-zinc-300 text-accent-600"
            />
            <Globe className="w-5 h-5 text-accent-600 shrink-0" />
            <div className="flex-1">
              <div className="font-medium text-zinc-900 dark:text-white">
                {t('setup.services.traefikName')}
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-500">
                {t('setup.services.traefikDesc')}
              </div>
            </div>
            {traefikStatus.deploying && (
              <Loader2 className="w-5 h-5 animate-spin text-accent-500 shrink-0" />
            )}
            {traefikStatus.completed && <Check className="w-5 h-5 text-green-500 shrink-0" />}
            {traefikStatus.error && <X className="w-5 h-5 text-red-500 shrink-0" />}
            {traefikStatus.jobId && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  setTraefikLogsOpen((v) => !v);
                }}
                className="p-1 rounded-md text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
                title={t('services.logs')}
              >
                {traefikLogsOpen ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>
            )}
          </label>
          {deployTraefik && !deploying && (
            <div className="px-4 pb-3 ml-8">
              <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                {t('setup.services.vmIpAddress')}
              </label>
              <input
                type="text"
                value={traefikIp}
                onChange={(e) => setTraefikIp(e.target.value)}
                placeholder={t('common.eg', { example: '10.0.0.21' })}
                className="w-48 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-xs text-zinc-900 dark:text-white"
              />
            </div>
          )}
          {traefikStatus.jobId && traefikLogsOpen && (
            <div className="px-4 pb-4 border-t border-zinc-100 dark:border-zinc-800">
              <div className="mt-3">
                <JobLogs jobId={traefikStatus.jobId} />
              </div>
            </div>
          )}
        </div>
      </div>

      {hasError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3 text-sm text-red-700 dark:text-red-400">
          {openBaoStatus.error || traefikStatus.error}
        </div>
      )}

      <div className="flex justify-between pt-4 border-t border-zinc-200 dark:border-zinc-700">
        <button
          onClick={onBack}
          className="px-4 py-2 text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white"
        >
          {t('common.back')}
        </button>
        <div className="flex gap-3">
          {!deploying && !allDone && (
            <button
              onClick={handleSkip}
              className="px-4 py-2 text-zinc-500 hover:text-zinc-700 dark:hover:text-white text-sm"
            >
              {t('setup.skip')}
            </button>
          )}
          {!deploying && !allDone && (deployOpenBao || deployTraefik) && (
            <button
              onClick={handleDeploy}
              className="px-6 py-2 bg-accent-600 text-white rounded-lg font-medium hover:bg-accent-700"
            >
              {t('setup.services.deploySelected')}
            </button>
          )}
          {allDone && (
            <button
              onClick={onNext}
              className="px-6 py-2 bg-accent-600 text-white rounded-lg font-medium hover:bg-accent-700"
            >
              {t('setup.services.continue')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
