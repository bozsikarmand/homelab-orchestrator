import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { useAuth } from '../lib/auth';
import { StatusBadge } from '../components/StatusBadge';
import { JobLogs } from '../components/JobLogs';
import { CardSkeleton } from '../components/Skeleton';
import {
  ArrowLeft,
  Play,
  Square,
  RotateCcw,
  Trash2,
  Key,
  Eye,
  EyeOff,
  Copy,
  TerminalSquare,
  Upload,
  Wrench,
  Database,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { useState, useRef, Suspense, useEffect } from 'react';
import clsx from 'clsx';
import { Terminal } from '../components/Terminal';
import { ApexGitPanel } from '../components/service-detail/ApexGitPanel';
import { ApexLifecyclePanel } from '../components/service-detail/ApexLifecyclePanel';
import { ApexWorkspacesPanel } from '../components/service-detail/ApexWorkspacesPanel';
import { ApexBackupPanel } from '../components/service-detail/ApexBackupPanel';
import { ApexHealthPanel } from '../components/service-detail/ApexHealthPanel';
import { ApexLogsPanel } from '../components/service-detail/ApexLogsPanel';
import { ApexSecurityPanel } from '../components/service-detail/ApexSecurityPanel';
import { ServiceLogsPanel } from '../components/service-detail/ServiceLogsPanel';
import { ServiceTasksPanel } from '../components/service-detail/ServiceTasksPanel';
import { ServiceMetricsPanel } from '../components/service-detail/ServiceMetricsPanel';
import { AppPanel } from '../components/service-detail/AppPanel';
import {
  isGameServerService,
  isMinecraftService,
  isApexService,
  isAppService,
} from '../components/service-detail/service-guards';
import { ResourceEditor } from '../components/service-detail/ResourceEditor';
import { GamePluginsPanel } from '../components/service-detail/GamePluginsPanel';
import { GameWarpsPanel } from '../components/service-detail/GameWarpsPanel';
import { GameGivePanel } from '../components/service-detail/GameGivePanel';
import { GameWhitelistPanel } from '../components/service-detail/GameWhitelistPanel';
import { ServiceTagsSection } from '../components/service-detail/ServiceTagsSection';
import { ServiceVersionsSection } from '../components/service-detail/ServiceVersionsSection';
import { ServiceBuildsSection } from '../components/service-detail/ServiceBuildsSection';
import { ServiceCredentialVersionsSection } from '../components/service-detail/ServiceCredentialVersionsSection';
import { ServiceDependenciesSection } from '../components/service-detail/ServiceDependenciesSection';
import { ServiceMembersSection } from '../components/service-detail/ServiceMembersSection';

export default function ServiceDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [showCredentials, setShowCredentials] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [confirmDestroyOpen, setConfirmDestroyOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [credentials, setCredentials] = useState<Record<string, any> | null>(null);
  const [credentialsBackend, setCredentialsBackend] = useState<string>('local');
  const [credentialsLoading, setCredentialsLoading] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());

  const { data, isLoading } = useQuery({
    queryKey: ['service', id],
    queryFn: () => api.get<{ service: any }>(`/services/${id}`),
    enabled: !!id,
    refetchInterval: 5000,
  });

  const { currentOrg, user } = useAuth();
  const canRotate =
    currentOrg?.role === 'ADMIN' || currentOrg?.role === 'OWNER' || user?.isPlatformAdmin;

  const { data: meshPolicyData } = useQuery({
    queryKey: ['service-mesh-policy', id],
    queryFn: () => api.get<{ policy: any }>(`/services/${id}/mesh-policy`),
    enabled: !!id,
  });

  const { data: orgServicesData } = useQuery({
    queryKey: ['org-services', currentOrg?.id],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${currentOrg?.id}`),
    enabled: !!currentOrg?.id,
  });

  const { data: tfStateData } = useQuery({
    queryKey: ['service-tf-state', id],
    queryFn: () => api.get<{ snapshots: any[] }>(`/services/${id}/tf-state`),
    enabled: !!id,
  });

  const { data: vulnData } = useQuery({
    queryKey: ['service-vulnerabilities', id],
    queryFn: () => api.get<{ reports: any[] }>(`/services/${id}/vulnerabilities`),
    enabled: !!id,
  });

  const { data: sloData } = useQuery({
    queryKey: ['service-slo', id],
    queryFn: () => api.get<{ slo: any; sli: any }>(`/services/${id}/slo`),
    enabled: !!id,
    refetchInterval: 30000,
  });

  const { data: driftData } = useQuery({
    queryKey: ['service-drift', id],
    queryFn: () => api.get<{ reports: any[] }>(`/services/${id}/drift`),
    enabled: !!id,
  });

  const [rotateModalOpen, setRotateModalOpen] = useState(false);
  const [rotateType, setRotateType] = useState<
    'database-root' | 'kv-secret' | 'openbao-service-token'
  >('database-root');
  const [rotateNewValue, setRotateNewValue] = useState('');

  const actionMutation = useMutation({
    mutationFn: ({ action }: { action: string }) => api.post(`/services/${id}/${action}`),
    onSuccess: (res: any) => {
      toast.success(t('services.actionStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const maintenanceMutation = useMutation({
    mutationFn: (enabled: boolean) => api.patch(`/services/${id}/maintenance`, { enabled }),
    onSuccess: () => {
      toast.success(t('services.maintenanceToggled'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err) => toast.error(err.message),
  });

  const [serviceCostForm, setServiceCostForm] = useState({ monthlyCost: '0', costCurrency: 'EUR' });
  const [autoScaleForm, setAutoScaleForm] = useState({
    autoScaleEnabled: false,
    autoScaleMinReplicas: 1,
    autoScaleMaxReplicas: 3,
    autoScaleCpuThreshold: 70,
    autoScaleMemoryThreshold: 80,
  });
  const [healthCheckForm, setHealthCheckForm] = useState({
    healthCheckPath: '',
    healthCheckPort: '',
  });
  const [portForward, setPortForward] = useState<{ localPort: string; remotePort: string }>({
    localPort: '',
    remotePort: '',
  });
  const [deploymentForm, setDeploymentForm] = useState({
    deploymentMode: 'standard',
    activeColor: '',
    canaryWeight: 0,
  });
  const [meshForm, setMeshForm] = useState({
    mtlsEnabled: false,
    ingressEnabled: true,
    allowedServices: [] as string[],
  });
  const costMutation = useMutation({
    mutationFn: () =>
      api.patch(`/services/${id}/cost`, {
        monthlyCost: parseFloat(serviceCostForm.monthlyCost) || 0,
        costCurrency: serviceCostForm.costCurrency,
      }),
    onSuccess: () => {
      toast.success(t('services.costSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err) => toast.error(err.message),
  });

  const autoScaleMutation = useMutation({
    mutationFn: () => api.patch(`/services/${id}/autoscale`, autoScaleForm),
    onSuccess: () => {
      toast.success(t('services.autoScaleSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const healthCheckMutation = useMutation({
    mutationFn: () =>
      api.patch(`/services/${id}/health-check`, {
        healthCheckPath: healthCheckForm.healthCheckPath || null,
        healthCheckPort: healthCheckForm.healthCheckPort
          ? Number(healthCheckForm.healthCheckPort)
          : null,
      }),
    onSuccess: () => {
      toast.success(t('services.healthCheckSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deploymentMutation = useMutation({
    mutationFn: () =>
      api.patch(`/services/${id}/deployment`, {
        deploymentMode: deploymentForm.deploymentMode,
        activeColor: deploymentForm.activeColor || null,
        canaryWeight:
          deploymentForm.deploymentMode === 'canary' ? deploymentForm.canaryWeight : null,
      }),
    onSuccess: () => {
      toast.success(t('services.deploymentSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const switchColorMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/switch-color`),
    onSuccess: () => {
      toast.success(t('services.colorSwitched'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const meshPolicyMutation = useMutation({
    mutationFn: () => api.put(`/services/${id}/mesh-policy`, meshForm),
    onSuccess: () => {
      toast.success(t('services.meshPolicySaved'));
      queryClient.invalidateQueries({ queryKey: ['service-mesh-policy', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const createTfStateMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/tf-state`),
    onSuccess: () => {
      toast.success(t('services.tfStateSaved'));
      queryClient.invalidateQueries({ queryKey: ['service-tf-state', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const lockTfStateMutation = useMutation({
    mutationFn: (snapshotId: string) => api.post(`/services/${id}/tf-state/${snapshotId}/lock`),
    onSuccess: () => {
      toast.success(t('services.tfStateLocked'));
      queryClient.invalidateQueries({ queryKey: ['service-tf-state', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const unlockTfStateMutation = useMutation({
    mutationFn: (snapshotId: string) => api.post(`/services/${id}/tf-state/${snapshotId}/unlock`),
    onSuccess: () => {
      toast.success(t('services.tfStateUnlocked'));
      queryClient.invalidateQueries({ queryKey: ['service-tf-state', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const vulnerabilityScanMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/vulnerabilities`),
    onSuccess: () => {
      toast.success(t('services.vulnerabilityScanStarted'));
      queryClient.invalidateQueries({ queryKey: ['service-vulnerabilities', id] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const [sloForm, setSloForm] = useState({
    targetAvailability: 99.9,
    targetLatencyMs: 500,
    lookbackDays: 30,
  });
  useEffect(() => {
    if (sloData?.slo) {
      setSloForm({
        targetAvailability: sloData.slo.targetAvailability ?? 99.9,
        targetLatencyMs: sloData.slo.targetLatencyMs ?? 500,
        lookbackDays: sloData.slo.lookbackDays ?? 30,
      });
    }
  }, [sloData?.slo]);

  const sloMutation = useMutation({
    mutationFn: () => api.put(`/services/${id}/slo`, sloForm),
    onSuccess: () => {
      toast.success(t('services.sloSaved'));
      queryClient.invalidateQueries({ queryKey: ['service-slo', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const driftScanMutation = useMutation({
    mutationFn: () => api.post(`/services/${id}/drift`),
    onSuccess: () => {
      toast.success(t('services.driftScanStarted'));
      queryClient.invalidateQueries({ queryKey: ['service-drift', id] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const migrateMutation = useMutation({
    mutationFn: () =>
      api.post<{ jobId: string }>(`/services/${id}/migrate`, { command: 'migrate' }),
    onSuccess: () => {
      toast.success(t('services.migrationStarted'));
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rotateMutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = { rotationType: rotateType };
      if (rotateType === 'kv-secret') {
        body.path = 'playit/minecraft';
        body.key = 'secret_key';
        body.newValue = rotateNewValue;
      }
      if (rotateType === 'openbao-service-token') {
        body.policyName = 'playit-minecraft-read';
        body.displayName = 'playit-minecraft';
        body.tokenFilePath = '/home/deploy/.config/openbao-token';
      }
      return api.post(`/services/${id}/rotate-credentials`, body);
    },
    onSuccess: (res: any) => {
      toast.success(t('services.rotateStarted'));
      setRotateModalOpen(false);
      setRotateNewValue('');
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.del(`/services/${id}`),
    onSuccess: (res: any) => {
      toast.success(t('services.destroyStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const fetchCredentials = async () => {
    if (credentials) {
      setShowCredentials(!showCredentials);
      return;
    }
    setCredentialsLoading(true);
    try {
      const res = await api.get<{ credentials: Record<string, any> | null; backend?: string }>(
        `/services/${id}/credentials`
      );
      setCredentials(res.credentials);
      if (res.backend) setCredentialsBackend(res.backend);
      setShowCredentials(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCredentialsLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success(t('services.copied'));
  };

  const toggleKeyVisibility = (key: string) => {
    setVisibleKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  useEffect(() => {
    const service = data?.service;
    if (!service) return;
    setServiceCostForm({
      monthlyCost: String(service.monthlyCost || 0),
      costCurrency: service.costCurrency || 'EUR',
    });
    setAutoScaleForm({
      autoScaleEnabled: service.autoScaleEnabled ?? false,
      autoScaleMinReplicas: service.autoScaleMinReplicas ?? 1,
      autoScaleMaxReplicas: service.autoScaleMaxReplicas ?? 3,
      autoScaleCpuThreshold: service.autoScaleCpuThreshold ?? 70,
      autoScaleMemoryThreshold: service.autoScaleMemoryThreshold ?? 80,
    });
    setHealthCheckForm({
      healthCheckPath: service.healthCheckPath || '',
      healthCheckPort: service.healthCheckPort ? String(service.healthCheckPort) : '',
    });
    setDeploymentForm({
      deploymentMode: service.deploymentMode || 'standard',
      activeColor: service.activeColor || '',
      canaryWeight: service.canaryWeight ?? 0,
    });
    setMeshForm({
      mtlsEnabled: meshPolicyData?.policy?.mtlsEnabled ?? false,
      ingressEnabled: meshPolicyData?.policy?.ingressEnabled ?? true,
      allowedServices: meshPolicyData?.policy?.allowedServices ?? [],
    });
  }, [data?.service, meshPolicyData?.policy]);

  if (isLoading) return <CardSkeleton />;

  const service = data?.service;
  if (!service) return <p className="text-zinc-500 dark:text-zinc-500">{t('services.notFound')}</p>;

  const outputs = service.outputs as Record<string, any> | null;

  return (
    <div>
      <Link
        to="/"
        className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-500 hover:text-zinc-700 mb-6"
      >
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </Link>

      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{service.name}</h1>
          <p className="text-zinc-500 dark:text-zinc-500">
            {service.catalogSlug} &middot; {service.ipAddress || t('services.noIp')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {service.status === 'STOPPED' && (
            <button
              onClick={() => actionMutation.mutate({ action: 'start' })}
              className="flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-700"
            >
              <Play className="w-4 h-4" /> {t('common.start')}
            </button>
          )}
          {service.status === 'RUNNING' && (
            <>
              <button
                onClick={() => setShowTerminal(!showTerminal)}
                className="flex items-center gap-1 rounded-lg bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600"
              >
                <TerminalSquare className="w-4 h-4" /> {t('services.console')}
              </button>
              {isGameServerService(service) && (
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="flex items-center gap-1 rounded-lg bg-zinc-700 px-3 py-1.5 text-sm text-white hover:bg-zinc-600 disabled:opacity-50"
                >
                  <Upload className="w-4 h-4" />{' '}
                  {uploading ? uploadProgress : t('services.uploadData')}
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,.tar.gz,.tgz"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  setUploading(true);
                  setUploadProgress(t('services.uploading'));
                  try {
                    const formData = new FormData();
                    formData.append('file', file);
                    const res = await fetch(`/api/services/${id}/upload`, {
                      method: 'POST',
                      body: formData,
                      credentials: 'include',
                    });
                    if (!res.ok) {
                      const body = await res.json().catch(() => ({}));
                      throw new Error(
                        body.error?.message || body.error || t('services.uploadFailed')
                      );
                    }
                    toast.success(t('services.uploadedRestarting', { name: file.name }));
                  } catch (err: any) {
                    toast.error(err.message);
                  } finally {
                    setUploading(false);
                    setUploadProgress('');
                    e.target.value = '';
                  }
                }}
              />
              <button
                onClick={() => actionMutation.mutate({ action: 'stop' })}
                className="flex items-center gap-1 rounded-lg bg-yellow-600 px-3 py-1.5 text-sm text-white hover:bg-yellow-700"
              >
                <Square className="w-4 h-4" /> {t('common.stop')}
              </button>
              <button
                onClick={() => actionMutation.mutate({ action: 'restart' })}
                className="flex items-center gap-1 rounded-lg bg-accent-500 px-3 py-1.5 text-sm text-white hover:bg-accent-600"
              >
                <RotateCcw className="w-4 h-4" /> {t('common.restart')}
              </button>
              {canRotate && (
                <button
                  onClick={() => setRotateModalOpen(true)}
                  className="flex items-center gap-1 rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700"
                >
                  <Key className="w-4 h-4" /> {t('services.rotateCredentials')}
                </button>
              )}
            </>
          )}
          {canRotate && (
            <button
              onClick={() => maintenanceMutation.mutate(!service.maintenanceMode)}
              disabled={maintenanceMutation.isPending}
              className={clsx(
                'flex items-center gap-1 rounded-lg px-3 py-1.5 text-sm text-white disabled:opacity-50',
                service.maintenanceMode
                  ? 'bg-amber-600 hover:bg-amber-700'
                  : 'bg-zinc-600 hover:bg-zinc-700'
              )}
              title={
                service.maintenanceMode
                  ? t('services.maintenanceOnDesc')
                  : t('services.maintenanceOffDesc')
              }
            >
              <Wrench className="w-4 h-4" />
              {service.maintenanceMode ? t('services.maintenanceOn') : t('services.maintenanceOff')}
            </button>
          )}
          {canRotate && (
            <button
              onClick={() => migrateMutation.mutate()}
              disabled={migrateMutation.isPending}
              className="flex items-center gap-1 rounded-lg bg-accent-500 px-3 py-1.5 text-sm text-white hover:bg-accent-600 disabled:opacity-50"
            >
              <Database className="w-4 h-4" />{' '}
              {t('services.migrateDatabase', { defaultValue: 'Migrate DB' })}
            </button>
          )}
          {['STOPPED', 'DEPLOYING', 'ERROR'].includes(service.status) && (
            <button
              onClick={() => setConfirmDestroyOpen(true)}
              className="flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700"
            >
              <Trash2 className="w-4 h-4" />
              {service.catalogSlug === 'imported-vm' ? t('services.remove') : t('common.destroy')}
            </button>
          )}
          <StatusBadge status={service.status} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Info */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-white">
            {t('services.info')}
          </h2>
          <dl className="space-y-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-zinc-500 dark:text-zinc-500">{t('services.server')}</dt>
              <dd className="text-zinc-900 dark:text-white">{service.server?.name}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-zinc-500 dark:text-zinc-500">{t('services.vmId')}</dt>
              <dd className="text-zinc-900 dark:text-white">{service.vmId ?? '-'}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-zinc-500 dark:text-zinc-500">{t('services.ip')}</dt>
              <dd className="text-zinc-900 dark:text-white">{service.ipAddress ?? '-'}</dd>
            </div>
          </dl>
        </div>

        {/* Resources */}
        {service.vmId && <ResourceEditor serviceId={service.id} />}

        {/* Outputs */}
        {outputs && Object.keys(outputs).length > 0 && (
          <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-white">
              {t('services.outputs')}
            </h2>
            <dl className="space-y-3 text-sm">
              {Object.entries(outputs).map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <dt className="text-zinc-500 dark:text-zinc-500">{k}</dt>
                  <dd className="text-zinc-900 dark:text-white font-mono text-xs">
                    {typeof v === 'object' ? JSON.stringify((v as any).value ?? v) : String(v)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>

      {/* Credentials */}
      {service.status === 'RUNNING' && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
              <Key className="w-5 h-5" /> {t('services.credentials')}
              {credentialsBackend === 'openbao' && (
                <span className="text-xs font-normal text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30 px-2 py-0.5 rounded-full">
                  OpenBao
                </span>
              )}
            </h2>
            <button
              onClick={fetchCredentials}
              disabled={credentialsLoading}
              className="flex items-center gap-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 px-3 py-1.5 text-sm text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700"
            >
              {showCredentials ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {credentialsLoading
                ? t('common.loading')
                : showCredentials
                  ? t('services.credentialsHide')
                  : t('services.credentialsShow')}
            </button>
          </div>
          {showCredentials &&
            credentials &&
            (() => {
              // Separate _passwords (generated config secrets) from postDeploy credentials
              const passwords = credentials._passwords as Record<string, string> | undefined;
              const postDeployCreds = Object.fromEntries(
                Object.entries(credentials).filter(([k]) => k !== '_passwords')
              );

              const renderCredItem = (key: string, value: any) => (
                <div key={key} className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-4">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      {key.replace(/_/g, ' ')}
                    </span>
                    <div className="flex gap-1">
                      <button
                        onClick={() => toggleKeyVisibility(key)}
                        className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700"
                        title={
                          visibleKeys.has(key)
                            ? t('services.credentialsHide')
                            : t('services.credentialsReveal')
                        }
                      >
                        {visibleKeys.has(key) ? (
                          <EyeOff className="w-3.5 h-3.5 text-zinc-500" />
                        ) : (
                          <Eye className="w-3.5 h-3.5 text-zinc-500" />
                        )}
                      </button>
                      <button
                        onClick={() =>
                          copyToClipboard(
                            typeof value === 'object'
                              ? JSON.stringify(value, null, 2)
                              : String(value)
                          )
                        }
                        className="p-1 rounded hover:bg-zinc-200 dark:hover:bg-zinc-700"
                        title={t('services.copy')}
                      >
                        <Copy className="w-3.5 h-3.5 text-zinc-500" />
                      </button>
                    </div>
                  </div>
                  <pre className="text-xs font-mono text-zinc-600 dark:text-zinc-500 whitespace-pre-wrap break-all">
                    {visibleKeys.has(key)
                      ? typeof value === 'object'
                        ? JSON.stringify(value, null, 2)
                        : String(value)
                      : '••••••••••••••••'}
                  </pre>
                </div>
              );

              return (
                <div className="space-y-4">
                  {passwords && Object.keys(passwords).length > 0 && (
                    <>
                      <h3 className="text-sm font-medium text-zinc-500 dark:text-zinc-500 uppercase tracking-wider">
                        {t('services.passwords')}
                      </h3>
                      {Object.entries(passwords).map(([k, v]) => renderCredItem(k, v))}
                    </>
                  )}
                  {Object.keys(postDeployCreds).length > 0 && (
                    <>
                      {passwords && (
                        <h3 className="text-sm font-medium text-zinc-500 dark:text-zinc-500 uppercase tracking-wider mt-4">
                          {t('services.serviceData')}
                        </h3>
                      )}
                      {Object.entries(postDeployCreds).map(([k, v]) => renderCredItem(k, v))}
                    </>
                  )}
                </div>
              );
            })()}
          {showCredentials && !credentials && (
            <p className="text-sm text-zinc-500 dark:text-zinc-500">
              {t('services.noCredentials')}
            </p>
          )}
        </div>
      )}

      {/* Terminal */}
      {showTerminal && service.status === 'RUNNING' && (
        <div
          className="mt-6 rounded-xl overflow-hidden border border-zinc-200 dark:border-zinc-800"
          style={{ height: '400px' }}
        >
          <Suspense
            fallback={<div className="p-4 text-zinc-500">{t('services.loadingTerminal')}</div>}
          >
            <Terminal serviceId={service.id} onClose={() => setShowTerminal(false)} />
          </Suspense>
        </div>
      )}

      {/* Game-server plugin / mod manager */}
      {isGameServerService(service) && service.status === 'RUNNING' && (
        <GamePluginsPanel serviceId={service.id} />
      )}

      {/* EssentialsX warps */}
      {isGameServerService(service) && service.status === 'RUNNING' && (
        <GameWarpsPanel serviceId={service.id} />
      )}

      {/* Give items */}
      {isGameServerService(service) && service.status === 'RUNNING' && (
        <GameGivePanel serviceId={service.id} />
      )}

      {/* Minecraft whitelist */}
      {isMinecraftService(service) && service.status === 'RUNNING' && (
        <GameWhitelistPanel serviceId={service.id} />
      )}

      {/* APEX Git integration */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexGitPanel serviceId={service.id} />
      )}

      {/* APEX Lifecycle management */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexLifecyclePanel serviceId={service.id} />
      )}

      {/* APEX Workspaces */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexWorkspacesPanel serviceId={service.id} />
      )}

      {/* APEX Backup */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexBackupPanel serviceId={service.id} />
      )}

      {/* APEX Health (deep checks + EM Express) */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexHealthPanel serviceId={service.id} />
      )}

      {/* APEX Logs */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexLogsPanel serviceId={service.id} />
      )}

      {/* APEX Security (SSL / SSO / WAF) */}
      {isApexService(service) && service.status === 'RUNNING' && (
        <ApexSecurityPanel serviceId={service.id} />
      )}

      {/* Service members */}
      {canRotate && <ServiceMembersSection serviceId={service.id} orgId={service.orgId} />}

      {/* Cost tracking */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.cost')}
          </h2>
          <div className="flex gap-2">
            <input
              type="number"
              step="0.01"
              value={serviceCostForm.monthlyCost}
              onChange={(e) => setServiceCostForm((f) => ({ ...f, monthlyCost: e.target.value }))}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              placeholder={t('services.monthlyCost')}
            />
            <input
              type="text"
              value={serviceCostForm.costCurrency}
              onChange={(e) =>
                setServiceCostForm((f) => ({ ...f, costCurrency: e.target.value.toUpperCase() }))
              }
              className="w-20 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              maxLength={3}
            />
            <button
              onClick={() => costMutation.mutate()}
              disabled={costMutation.isPending}
              className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
        </div>
      )}

      {/* Auto-scaling */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.autoScale', { defaultValue: 'Auto-scaling' })}
          </h2>
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300 mb-4">
            <input
              type="checkbox"
              checked={autoScaleForm.autoScaleEnabled}
              onChange={(e) =>
                setAutoScaleForm((f) => ({ ...f, autoScaleEnabled: e.target.checked }))
              }
              className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
            />
            {t('services.autoScaleEnabled', { defaultValue: 'Enable auto-scaling' })}
          </label>
          <div className="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.autoScaleMin', { defaultValue: 'Min replicas' })}
              </label>
              <input
                type="number"
                min={1}
                value={autoScaleForm.autoScaleMinReplicas}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({ ...f, autoScaleMinReplicas: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.autoScaleMax', { defaultValue: 'Max replicas' })}
              </label>
              <input
                type="number"
                min={1}
                value={autoScaleForm.autoScaleMaxReplicas}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({ ...f, autoScaleMaxReplicas: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.autoScaleCpu', { defaultValue: 'CPU %' })}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={autoScaleForm.autoScaleCpuThreshold}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({ ...f, autoScaleCpuThreshold: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.autoScaleMemory', { defaultValue: 'Memory %' })}
              </label>
              <input
                type="number"
                min={0}
                max={100}
                value={autoScaleForm.autoScaleMemoryThreshold}
                onChange={(e) =>
                  setAutoScaleForm((f) => ({
                    ...f,
                    autoScaleMemoryThreshold: Number(e.target.value),
                  }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
          </div>
          <button
            onClick={() => autoScaleMutation.mutate()}
            disabled={autoScaleMutation.isPending}
            className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      )}

      {/* Custom health check */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.healthCheck', { defaultValue: 'Health check endpoint' })}
          </h2>
          <div className="flex gap-2">
            <input
              type="text"
              value={healthCheckForm.healthCheckPath}
              onChange={(e) =>
                setHealthCheckForm((f) => ({ ...f, healthCheckPath: e.target.value }))
              }
              placeholder="/health"
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <input
              type="number"
              value={healthCheckForm.healthCheckPort}
              onChange={(e) =>
                setHealthCheckForm((f) => ({ ...f, healthCheckPort: e.target.value }))
              }
              placeholder="Port"
              className="w-24 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <button
              onClick={() => healthCheckMutation.mutate()}
              disabled={healthCheckMutation.isPending}
              className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
        </div>
      )}

      {/* Port forward helper */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.portForward', { defaultValue: 'Port forward' })}
          </h2>
          <div className="flex gap-2 mb-3">
            <input
              type="number"
              value={portForward.localPort}
              onChange={(e) => setPortForward((p) => ({ ...p, localPort: e.target.value }))}
              placeholder={t('services.localPort', { defaultValue: 'Local port' })}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <input
              type="number"
              value={portForward.remotePort}
              onChange={(e) => setPortForward((p) => ({ ...p, remotePort: e.target.value }))}
              placeholder={t('services.remotePort', { defaultValue: 'Remote port' })}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
          </div>
          {portForward.localPort && portForward.remotePort && (
            <code className="block rounded bg-zinc-100 dark:bg-zinc-800 px-3 py-2 text-xs text-zinc-900 dark:text-white">
              ssh -L {portForward.localPort}:localhost:{portForward.remotePort}{' '}
              {service.server?.sshUser || 'root'}@{service.ipAddress}
            </code>
          )}
        </div>
      )}

      {/* Deployment mode */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.deployment', { defaultValue: 'Deployment strategy' })}
          </h2>
          <div className="flex gap-2 mb-3">
            <select
              value={deploymentForm.deploymentMode}
              onChange={(e) => setDeploymentForm((f) => ({ ...f, deploymentMode: e.target.value }))}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            >
              <option value="standard">{t('common.standard')}</option>
              <option value="blue-green">Blue/Green</option>
              <option value="canary">Canary</option>
            </select>
            {deploymentForm.deploymentMode === 'blue-green' && (
              <select
                value={deploymentForm.activeColor}
                onChange={(e) => setDeploymentForm((f) => ({ ...f, activeColor: e.target.value }))}
                className="w-28 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="">Color</option>
                <option value="blue">Blue</option>
                <option value="green">Green</option>
              </select>
            )}
            {deploymentForm.deploymentMode === 'canary' && (
              <input
                type="number"
                min={0}
                max={100}
                value={deploymentForm.canaryWeight}
                onChange={(e) =>
                  setDeploymentForm((f) => ({ ...f, canaryWeight: Number(e.target.value) }))
                }
                placeholder={t('common.weightPercent')}
                className="w-24 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            )}
            <button
              onClick={() => deploymentMutation.mutate()}
              disabled={deploymentMutation.isPending}
              className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('common.save')}
            </button>
          </div>
          {service.deploymentMode === 'blue-green' && (
            <button
              onClick={() => switchColorMutation.mutate()}
              disabled={switchColorMutation.isPending}
              className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('services.switchColor', { defaultValue: 'Switch color' })} (
              {service.activeColor || 'none'} active)
            </button>
          )}
        </div>
      )}

      {/* Service mesh / mTLS policy */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.meshPolicy', { defaultValue: 'Service mesh policy' })}
          </h2>
          <div className="space-y-3 mb-4">
            <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={meshForm.mtlsEnabled}
                onChange={(e) => setMeshForm((f) => ({ ...f, mtlsEnabled: e.target.checked }))}
                className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
              />
              {t('services.mtlsEnabled', { defaultValue: 'Require mTLS' })}
            </label>
            <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
              <input
                type="checkbox"
                checked={meshForm.ingressEnabled}
                onChange={(e) => setMeshForm((f) => ({ ...f, ingressEnabled: e.target.checked }))}
                className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
              />
              {t('services.ingressEnabled', { defaultValue: 'Allow ingress' })}
            </label>
            <div>
              <label className="block text-sm text-zinc-500 dark:text-zinc-500 mb-1">
                {t('services.allowedServices', { defaultValue: 'Allowed caller services' })}
              </label>
              <div className="grid grid-cols-2 gap-2">
                {(orgServicesData?.services || [])
                  .filter((s: any) => s.id !== id)
                  .map((s: any) => (
                    <label
                      key={s.id}
                      className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
                    >
                      <input
                        type="checkbox"
                        checked={meshForm.allowedServices.includes(s.id)}
                        onChange={(e) =>
                          setMeshForm((f) => ({
                            ...f,
                            allowedServices: e.target.checked
                              ? [...f.allowedServices, s.id]
                              : f.allowedServices.filter((x) => x !== s.id),
                          }))
                        }
                        className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                      />
                      {s.name}
                    </label>
                  ))}
              </div>
            </div>
          </div>
          <button
            onClick={() => meshPolicyMutation.mutate()}
            disabled={meshPolicyMutation.isPending}
            className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      )}

      {/* Terraform state snapshots */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              {t('services.tfStateSnapshots', { defaultValue: 'Terraform state snapshots' })}
            </h2>
            <button
              onClick={() => createTfStateMutation.mutate()}
              disabled={createTfStateMutation.isPending}
              className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('services.saveTfState', { defaultValue: 'Snapshot state' })}
            </button>
          </div>
          <div className="space-y-2">
            {tfStateData?.snapshots && tfStateData.snapshots.length > 0 ? (
              tfStateData.snapshots.map((s: any) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
                >
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {new Date(s.createdAt).toLocaleString()}
                    </span>
                    {s.locked && <span className="ml-2 text-xs text-amber-600">locked</span>}
                  </div>
                  <div className="flex gap-2">
                    {s.locked ? (
                      <button
                        onClick={() => unlockTfStateMutation.mutate(s.id)}
                        disabled={unlockTfStateMutation.isPending}
                        className="text-xs text-accent-600 hover:text-accent-500 disabled:opacity-50"
                      >
                        {t('services.unlockTfState', { defaultValue: 'Unlock' })}
                      </button>
                    ) : (
                      <button
                        onClick={() => lockTfStateMutation.mutate(s.id)}
                        disabled={lockTfStateMutation.isPending}
                        className="text-xs text-accent-600 hover:text-accent-500 disabled:opacity-50"
                      >
                        {t('services.lockTfState', { defaultValue: 'Lock' })}
                      </button>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-500">
                {t('services.noTfStateSnapshots', { defaultValue: 'No state snapshots' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Vulnerability reports */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              {t('services.vulnerabilityReports', { defaultValue: 'Vulnerability reports' })}
            </h2>
            <button
              onClick={() => vulnerabilityScanMutation.mutate()}
              disabled={vulnerabilityScanMutation.isPending}
              className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('services.scanVulnerabilities', { defaultValue: 'Scan now' })}
            </button>
          </div>
          <div className="space-y-2">
            {vulnData?.reports && vulnData.reports.length > 0 ? (
              vulnData.reports.map((r: any) => (
                <div key={r.id} className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    <span className="text-xs text-zinc-500">{r.scanner}</span>
                  </div>
                  <div className="flex gap-2 text-xs">
                    {r.critical > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                        {r.critical} critical
                      </span>
                    )}
                    {r.high > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-700">
                        {r.high} high
                      </span>
                    )}
                    {r.medium > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700">
                        {r.medium} medium
                      </span>
                    )}
                    {r.low > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-accent-100 text-accent-700">
                        {r.low} low
                      </span>
                    )}
                    {r.critical + r.high + r.medium + r.low === 0 && (
                      <span className="text-green-600">No findings</span>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-500">
                {t('services.noVulnerabilityReports', { defaultValue: 'No vulnerability reports' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* SLO / SLI */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('services.slo', { defaultValue: 'SLO / SLI' })}
          </h2>
          {sloData?.sli && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
              <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3">
                <div className="text-xs text-zinc-500">
                  {t('services.availability', { defaultValue: 'Availability' })}
                </div>
                <div
                  className={clsx(
                    'text-lg font-semibold',
                    sloData.sli.availability >= (sloData.slo?.targetAvailability || 99.9)
                      ? 'text-green-600'
                      : 'text-red-600'
                  )}
                >
                  {sloData.sli.availability}%
                </div>
              </div>
              <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3">
                <div className="text-xs text-zinc-500">
                  {t('services.avgLatency', { defaultValue: 'Avg latency' })}
                </div>
                <div className="text-lg font-semibold text-zinc-900 dark:text-white">
                  {sloData.sli.avgLatency}ms
                </div>
              </div>
              <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3">
                <div className="text-xs text-zinc-500">
                  {t('services.p95Latency', { defaultValue: 'P95 latency' })}
                </div>
                <div className="text-lg font-semibold text-zinc-900 dark:text-white">
                  {sloData.sli.p95Latency}ms
                </div>
              </div>
              <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3">
                <div className="text-xs text-zinc-500">
                  {t('services.checks', { defaultValue: 'Checks' })}
                </div>
                <div className="text-lg font-semibold text-zinc-900 dark:text-white">
                  {sloData.sli.up}/{sloData.sli.totalChecks}
                </div>
              </div>
            </div>
          )}
          <div className="grid grid-cols-3 gap-2 mb-3">
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.targetAvailability', { defaultValue: 'Target avail. %' })}
              </label>
              <input
                type="number"
                step="0.1"
                value={sloForm.targetAvailability}
                onChange={(e) =>
                  setSloForm((f) => ({ ...f, targetAvailability: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.targetLatency', { defaultValue: 'Target latency ms' })}
              </label>
              <input
                type="number"
                value={sloForm.targetLatencyMs}
                onChange={(e) =>
                  setSloForm((f) => ({ ...f, targetLatencyMs: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-500 mb-1">
                {t('services.lookbackDays', { defaultValue: 'Lookback days' })}
              </label>
              <input
                type="number"
                value={sloForm.lookbackDays}
                onChange={(e) =>
                  setSloForm((f) => ({ ...f, lookbackDays: Number(e.target.value) }))
                }
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
            </div>
          </div>
          <button
            onClick={() => sloMutation.mutate()}
            disabled={sloMutation.isPending}
            className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
          >
            {t('common.save')}
          </button>
        </div>
      )}

      {/* Configuration drift */}
      {canRotate && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              {t('services.drift', { defaultValue: 'Config drift' })}
            </h2>
            <button
              onClick={() => driftScanMutation.mutate()}
              disabled={driftScanMutation.isPending}
              className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('services.scanDrift', { defaultValue: 'Scan drift' })}
            </button>
          </div>
          <div className="space-y-2">
            {driftData?.reports && driftData.reports.length > 0 ? (
              driftData.reports.map((r: any) => (
                <div key={r.id} className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    {r.driftDetected ? (
                      <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                        {t('services.driftDetected', { defaultValue: 'Drift detected' })}
                      </span>
                    ) : (
                      <span className="text-xs font-medium px-1.5 py-0.5 rounded bg-green-100 text-green-700">
                        {t('services.noDrift', { defaultValue: 'No drift' })}
                      </span>
                    )}
                  </div>
                  {r.driftDetected && r.diffs && (
                    <div className="text-xs text-zinc-600 dark:text-zinc-500">
                      {(r.diffs as any[]).length}{' '}
                      {t('services.diffs', { defaultValue: 'differences' })}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-500">
                {t('services.noDriftReports', { defaultValue: 'No drift reports' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Git app panel (deploy status, redeploy, rollback) */}
      {isAppService(service) && service.status === 'RUNNING' && <AppPanel service={service} />}

      {/* Generic service logs (docker/journald on the service VM) — APEX has its own aggregated panel */}
      {!isApexService(service) && service.status === 'RUNNING' && (
        <ServiceLogsPanel serviceId={service.id} />
      )}

      {/* Per-container resource usage (docker stats) — hidden when no containers */}
      {!isApexService(service) && service.status === 'RUNNING' && (
        <ServiceMetricsPanel serviceId={service.id} />
      )}

      {/* Scheduled tasks (cron-driven SSH commands on the service VM) */}
      {service.status === 'RUNNING' && <ServiceTasksPanel serviceId={service.id} />}

      {/* Recent jobs */}
      {service.jobs?.length > 0 && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-white">
            {t('services.recentJobs')}
          </h2>
          <div className="space-y-2">
            {service.jobs.map((job: any) => (
              <button
                key={job.id}
                onClick={() => setActiveJobId(activeJobId === job.id ? null : job.id)}
                className="w-full flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800 hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors text-left"
              >
                <span className="text-sm text-zinc-700 dark:text-zinc-300">
                  {t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}
                </span>
                <StatusBadge status={job.status} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Dependencies */}
      {canRotate && <ServiceTagsSection serviceId={service.id} />}

      {canRotate && <ServiceVersionsSection serviceId={service.id} />}
      {canRotate && <ServiceBuildsSection serviceId={service.id} />}
      {canRotate && <ServiceCredentialVersionsSection serviceId={service.id} />}

      {canRotate && <ServiceDependenciesSection serviceId={service.id} orgId={service.orgId} />}

      {/* Live logs */}
      {activeJobId && (
        <div className="mt-6">
          <JobLogs jobId={activeJobId} />
        </div>
      )}

      {/* Destroy confirmation modal with password verification */}
      <ConfirmModal
        open={confirmDestroyOpen}
        onClose={() => setConfirmDestroyOpen(false)}
        onConfirm={() => {}}
        onConfirmWithPassword={() => {
          setConfirmDestroyOpen(false);
          deleteMutation.mutate();
        }}
        title={service.catalogSlug === 'imported-vm' ? t('services.remove') : t('common.destroy')}
        message={
          service.catalogSlug === 'imported-vm'
            ? t('services.removeImportedConfirm', {
                defaultValue:
                  'This will only remove the service record from the Orchestrator. The underlying VM will NOT be deleted from Proxmox.',
              })
            : t('services.destroyConfirm', {
                defaultValue:
                  'This will permanently destroy the service and its VM. This action cannot be undone.',
              })
        }
        confirmLabel={
          service.catalogSlug === 'imported-vm' ? t('services.remove') : t('common.destroy')
        }
        requirePassword
        loading={deleteMutation.isPending}
      />

      {rotateModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
          onClick={() => setRotateModalOpen(false)}
        >
          <div
            className="mx-4 w-full max-w-md rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
              {t('services.rotateCredentials')}
            </h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  {t('services.rotateType', { defaultValue: 'Rotation type' })}
                </label>
                <select
                  value={rotateType}
                  onChange={(e) => setRotateType(e.target.value as typeof rotateType)}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                >
                  <option value="database-root">
                    {t('services.rotateDatabaseRoot', { defaultValue: 'Database root password' })}
                  </option>
                  <option value="kv-secret">
                    {t('services.rotatePlayitSecret', { defaultValue: 'playit.gg secret' })}
                  </option>
                  <option value="openbao-service-token">
                    {t('services.rotateOpenBaoToken', { defaultValue: 'OpenBao service token' })}
                  </option>
                </select>
              </div>
              {rotateType === 'kv-secret' && (
                <div>
                  <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                    {t('services.rotateNewValue', { defaultValue: 'New secret value' })}
                  </label>
                  <input
                    type="text"
                    value={rotateNewValue}
                    onChange={(e) => setRotateNewValue(e.target.value)}
                    placeholder={t('services.rotateNewValuePlaceholder', {
                      defaultValue: 'Paste the new playit secret key',
                    })}
                    className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                  />
                </div>
              )}
            </div>
            <div className="flex justify-end gap-3 mt-6">
              <button
                onClick={() => setRotateModalOpen(false)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => rotateMutation.mutate()}
                disabled={
                  rotateMutation.isPending || (rotateType === 'kv-secret' && !rotateNewValue)
                }
                className="rounded-lg px-4 py-2 text-sm font-medium text-white bg-purple-600 hover:bg-purple-700 disabled:opacity-50 transition-colors"
              >
                {rotateMutation.isPending ? t('common.loading') : t('services.rotateCredentials')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
