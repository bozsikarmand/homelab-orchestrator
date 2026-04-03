import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { StatusBadge } from '../components/StatusBadge';
import { JobLogs } from '../components/JobLogs';
import { CardSkeleton } from '../components/Skeleton';
import { ArrowLeft, Play, Square, RotateCcw, Trash2, Key, Eye, EyeOff, Copy, TerminalSquare, Cpu, HardDrive, MemoryStick, RefreshCw, Save, Upload } from 'lucide-react';
import { useState, useRef, lazy, Suspense, useEffect } from 'react';

const Terminal = lazy(() => import('../components/Terminal').then(m => ({ default: m.Terminal })));

function ResourceEditor({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [vmConfig, setVmConfig] = useState<{ cores: number; memory: number; disks: { id: string; size: number }[]; status: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ cores: 0, memory: 0, diskSize: 0 });
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);

  const syncConfig = async () => {
    setSyncing(true);
    try {
      const res = await api.post<{ vmConfig: any }>(`/services/${serviceId}/sync`);
      setVmConfig(res.vmConfig);
      setForm({
        cores: res.vmConfig.cores,
        memory: res.vmConfig.memory,
        diskSize: Math.round((res.vmConfig.disks?.[0]?.size || 0) / 1073741824),
      });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => { syncConfig(); }, [serviceId]);

  const saveResources = async () => {
    setSaving(true);
    try {
      await api.put(`/services/${serviceId}/resources`, form);
      toast.success(t('services.resourcesUpdated'));
      setEditing(false);
      await syncConfig();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">{t('services.resources')}</h2>
        <div className="flex gap-2">
          <button onClick={syncConfig} disabled={syncing} className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800" title={t('services.syncFromProxmox')}>
            <RefreshCw className={`w-4 h-4 text-gray-500 ${syncing ? 'animate-spin' : ''}`} />
          </button>
          {!editing && vmConfig && (
            <button onClick={() => setEditing(true)} className="text-xs text-brand-600 hover:text-brand-500">{t('services.edit')}</button>
          )}
        </div>
      </div>
      {!vmConfig ? (
        <p className="text-sm text-gray-400">{t('common.loading')}</p>
      ) : editing ? (
        <div className="space-y-3">
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <Cpu className="w-4 h-4" /> {t('services.cpuCores')}
            </label>
            <input type="number" min={1} max={32} value={form.cores} onChange={e => setForm(f => ({ ...f, cores: parseInt(e.target.value) || 1 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white" />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <MemoryStick className="w-4 h-4" /> {t('services.memoryMb')}
            </label>
            <input type="number" min={512} max={65536} step={512} value={form.memory} onChange={e => setForm(f => ({ ...f, memory: parseInt(e.target.value) || 512 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white" />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <HardDrive className="w-4 h-4" /> {t('services.diskGb')}
            </label>
            <input type="number" min={form.diskSize} max={2000} value={form.diskSize} onChange={e => setForm(f => ({ ...f, diskSize: parseInt(e.target.value) || 10 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white" />
          </div>
          <div className="flex gap-2 pt-2">
            <button onClick={saveResources} disabled={saving} className="flex items-center gap-1 px-3 py-1.5 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50">
              <Save className="w-3.5 h-3.5" /> {saving ? t('common.saving') : t('common.save')}
            </button>
            <button onClick={() => setEditing(false)} className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700">{t('common.cancel')}</button>
          </div>
        </div>
      ) : (
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between"><dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400"><Cpu className="w-4 h-4" /> {t('services.cpu')}</dt><dd className="text-gray-900 dark:text-white">{vmConfig.cores} {t('services.cores')}</dd></div>
          <div className="flex justify-between"><dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400"><MemoryStick className="w-4 h-4" /> {t('services.memory')}</dt><dd className="text-gray-900 dark:text-white">{vmConfig.memory} MB</dd></div>
          {vmConfig.disks?.map((d: any) => (
            <div key={d.id} className="flex justify-between"><dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400"><HardDrive className="w-4 h-4" /> {d.id}</dt><dd className="text-gray-900 dark:text-white">{Math.round(d.size / 1073741824)} GB</dd></div>
          ))}
        </dl>
      )}
    </div>
  );
}

export default function ServiceDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [showCredentials, setShowCredentials] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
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

  const actionMutation = useMutation({
    mutationFn: ({ action }: { action: string }) => api.post(`/services/${id}/${action}`),
    onSuccess: (res: any) => {
      toast.success(t('services.actionStarted'));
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
      const res = await api.get<{ credentials: Record<string, any> | null; backend?: string }>(`/services/${id}/credentials`);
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
    setVisibleKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (isLoading) return <CardSkeleton />;

  const service = data?.service;
  if (!service) return <p className="text-gray-500 dark:text-gray-400">{t('services.notFound')}</p>;

  const outputs = service.outputs as Record<string, any> | null;

  return (
    <div>
      <Link to="/" className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 mb-6">
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </Link>

      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{service.name}</h1>
          <p className="text-gray-500 dark:text-gray-400">{service.catalogSlug} &middot; {service.ipAddress || t('services.noIp')}</p>
        </div>
        <div className="flex items-center gap-2">
          {service.status === 'STOPPED' && (
            <button onClick={() => actionMutation.mutate({ action: 'start' })} className="flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-700">
              <Play className="w-4 h-4" /> {t('common.start')}
            </button>
          )}
          {service.status === 'RUNNING' && (
            <>
              <button onClick={() => setShowTerminal(!showTerminal)} className="flex items-center gap-1 rounded-lg bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600">
                <TerminalSquare className="w-4 h-4" /> {t('services.console')}
              </button>
              {service.catalogSlug === 'game-server' && (
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="flex items-center gap-1 rounded-lg bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50"
              >
                <Upload className="w-4 h-4" /> {uploading ? uploadProgress : t('services.uploadData')}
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
                      throw new Error(body.error?.message || body.error || t('services.uploadFailed'));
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
              <button onClick={() => actionMutation.mutate({ action: 'stop' })} className="flex items-center gap-1 rounded-lg bg-yellow-600 px-3 py-1.5 text-sm text-white hover:bg-yellow-700">
                <Square className="w-4 h-4" /> {t('common.stop')}
              </button>
              <button onClick={() => actionMutation.mutate({ action: 'restart' })} className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700">
                <RotateCcw className="w-4 h-4" /> {t('common.restart')}
              </button>
            </>
          )}
          <button
            onClick={() => { if (confirm(t('services.confirmDestroy'))) deleteMutation.mutate(); }}
            className="flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700"
          >
            <Trash2 className="w-4 h-4" /> {t('common.destroy')}
          </button>
          <StatusBadge status={service.status} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Info */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('services.info')}</h2>
          <dl className="space-y-3 text-sm">
            <div className="flex justify-between"><dt className="text-gray-500 dark:text-gray-400">{t('services.server')}</dt><dd className="text-gray-900 dark:text-white">{service.server?.name}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500 dark:text-gray-400">{t('services.vmId')}</dt><dd className="text-gray-900 dark:text-white">{service.vmId ?? '-'}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500 dark:text-gray-400">{t('services.ip')}</dt><dd className="text-gray-900 dark:text-white">{service.ipAddress ?? '-'}</dd></div>
          </dl>
        </div>

        {/* Resources */}
        {service.vmId && <ResourceEditor serviceId={service.id} />}

        {/* Outputs */}
        {outputs && Object.keys(outputs).length > 0 && (
          <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
            <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('services.outputs')}</h2>
            <dl className="space-y-3 text-sm">
              {Object.entries(outputs).map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <dt className="text-gray-500 dark:text-gray-400">{k}</dt>
                  <dd className="text-gray-900 dark:text-white font-mono text-xs">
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
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
              <Key className="w-5 h-5" /> {t('services.credentials')}
              {credentialsBackend === 'openbao' && (
                <span className="text-xs font-normal text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30 px-2 py-0.5 rounded-full">OpenBao</span>
              )}
            </h2>
            <button
              onClick={fetchCredentials}
              disabled={credentialsLoading}
              className="flex items-center gap-1 rounded-lg bg-gray-100 dark:bg-gray-800 px-3 py-1.5 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
            >
              {showCredentials ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {credentialsLoading ? t('common.loading') : showCredentials ? t('services.credentialsHide') : t('services.credentialsShow')}
            </button>
          </div>
          {showCredentials && credentials && (() => {
            // Separate _passwords (generated config secrets) from postDeploy credentials
            const passwords = credentials._passwords as Record<string, string> | undefined;
            const postDeployCreds = Object.fromEntries(
              Object.entries(credentials).filter(([k]) => k !== '_passwords')
            );

            const renderCredItem = (key: string, value: any) => (
              <div key={key} className="rounded-lg bg-gray-50 dark:bg-gray-800 p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-300">{key.replace(/_/g, ' ')}</span>
                  <div className="flex gap-1">
                    <button
                      onClick={() => toggleKeyVisibility(key)}
                      className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                      title={visibleKeys.has(key) ? t('services.credentialsHide') : t('services.credentialsReveal')}
                    >
                      {visibleKeys.has(key) ? <EyeOff className="w-3.5 h-3.5 text-gray-500" /> : <Eye className="w-3.5 h-3.5 text-gray-500" />}
                    </button>
                    <button
                      onClick={() => copyToClipboard(typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value))}
                      className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
                      title={t('services.copy')}
                    >
                      <Copy className="w-3.5 h-3.5 text-gray-500" />
                    </button>
                  </div>
                </div>
                <pre className="text-xs font-mono text-gray-600 dark:text-gray-400 whitespace-pre-wrap break-all">
                  {visibleKeys.has(key)
                    ? (typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value))
                    : '••••••••••••••••'}
                </pre>
              </div>
            );

            return (
              <div className="space-y-4">
                {passwords && Object.keys(passwords).length > 0 && (
                  <>
                    <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">{t('services.passwords')}</h3>
                    {Object.entries(passwords).map(([k, v]) => renderCredItem(k, v))}
                  </>
                )}
                {Object.keys(postDeployCreds).length > 0 && (
                  <>
                    {passwords && <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mt-4">{t('services.serviceData')}</h3>}
                    {Object.entries(postDeployCreds).map(([k, v]) => renderCredItem(k, v))}
                  </>
                )}
              </div>
            );
          })()}
          {showCredentials && !credentials && (
            <p className="text-sm text-gray-500 dark:text-gray-400">{t('services.noCredentials')}</p>
          )}
        </div>
      )}

      {/* Terminal */}
      {showTerminal && service.status === 'RUNNING' && (
        <div className="mt-6 rounded-xl overflow-hidden border border-gray-200 dark:border-gray-800" style={{ height: '400px' }}>
          <Suspense fallback={<div className="p-4 text-gray-400">{t('services.loadingTerminal')}</div>}>
            <Terminal
              serviceId={service.id}
              onClose={() => setShowTerminal(false)}
            />
          </Suspense>
        </div>
      )}

      {/* Recent jobs */}
      {service.jobs?.length > 0 && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('services.recentJobs')}</h2>
          <div className="space-y-2">
            {service.jobs.map((job: any) => (
              <button
                key={job.id}
                onClick={() => setActiveJobId(activeJobId === job.id ? null : job.id)}
                className="w-full flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors text-left"
              >
                <span className="text-sm text-gray-700 dark:text-gray-300">{t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}</span>
                <StatusBadge status={job.status} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Live logs */}
      {activeJobId && (
        <div className="mt-6">
          <JobLogs jobId={activeJobId} />
        </div>
      )}
    </div>
  );
}
