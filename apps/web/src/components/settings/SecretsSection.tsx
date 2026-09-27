import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Key, RefreshCw, Loader2, AlertTriangle, Shield } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { useAuth } from '../../lib/auth';
import { RestartApiButton } from './RestartApiButton';
import { Modal } from '../ui/Modal';

interface AffectedService {
  id: string;
  name: string;
  ipAddress?: string;
}

interface UnifiedSecretTarget {
  id: string;
  name: string;
  type: 'platform' | 'external-api' | 'openbao-root' | 'kv-secret' | 'manual';
  description: string;
  restartRequired: boolean;
  manualInputRequired: boolean;
  irreversible?: boolean;
  configured: boolean;
  currentPrefix: string | null;
  affectedServices?: AffectedService[];
}

interface Job {
  id: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  progress: number;
  error: string | null;
  result?: {
    completedSteps?: Array<{ id: string; success: boolean; newPrefix?: string }>;
    failedStep?: { id: string; name: string };
    error?: string;
    restartRequired?: boolean;
  };
}

export function SecretsSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [selectedSteps, setSelectedSteps] = useState<Set<string>>(new Set());
  const [initialized, setInitialized] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['unified-secrets'],
    queryFn: () =>
      api.get<{ targets: UnifiedSecretTarget[]; restartRequired: boolean }>(
        '/settings/unified-secrets'
      ),
    enabled: !!user?.isPlatformAdmin,
  });

  const targets = data?.targets ?? [];

  // Initialize selected steps to all active targets once loaded.
  useEffect(() => {
    if (targets.length > 0 && !initialized) {
      setSelectedSteps(new Set(targets.map((t) => t.id)));
      setInitialized(true);
    }
  }, [targets, initialized]);

  const rotateMutation = useMutation({
    mutationFn: (payload: { steps: string[]; manualValues: Record<string, string> }) =>
      api.post<{ jobId: string }>('/settings/unified-secrets/rotate-all', payload),
    onSuccess: (res) => {
      setActiveJobId(res.jobId);
      setConfirmOpen(false);
      toast.success(t('settings.rotationStarted', { defaultValue: 'Rotation started' }));
    },
    onError: (err: any) => toast.error(err.message),
  });

  const { data: jobData } = useQuery({
    queryKey: ['job', activeJobId],
    queryFn: () => api.get<{ job: Job }>(`/jobs/${activeJobId}`),
    enabled: !!activeJobId,
    refetchInterval: (query) => {
      const status = query.state.data?.job?.status;
      return status === 'PENDING' || status === 'RUNNING' ? 2000 : false;
    },
  });

  const activeJob = jobData?.job;

  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.status === 'COMPLETED') {
      toast.success(t('settings.rotationCompleted', { defaultValue: 'Rotation completed' }));
      queryClient.invalidateQueries({ queryKey: ['unified-secrets'] });
      setActiveJobId(null);
    } else if (activeJob.status === 'FAILED') {
      toast.error(
        activeJob.error ||
          activeJob.result?.error ||
          t('settings.rotationFailed', { defaultValue: 'Rotation failed' })
      );
      queryClient.invalidateQueries({ queryKey: ['unified-secrets'] });
      setActiveJobId(null);
    }
  }, [activeJob, toast, queryClient, t]);

  if (!user?.isPlatformAdmin) {
    return null;
  }

  const handleRotateOne = (target: UnifiedSecretTarget) => {
    const values: Record<string, string> = {};
    if (target.manualInputRequired) {
      const value = manualValues[target.id];
      if (!value) {
        toast.error(t('settings.manualValueRequired', { defaultValue: 'Please enter a value' }));
        return;
      }
      values[target.id] = value;
    }
    rotateMutation.mutate({ steps: [target.id], manualValues: values });
  };

  const handleRotateAll = () => {
    const values: Record<string, string> = {};
    for (const target of targets) {
      if (target.manualInputRequired && selectedSteps.has(target.id)) {
        const value = manualValues[target.id];
        if (!value) {
          toast.error(
            t('settings.manualValueRequiredFor', {
              name: target.name,
              defaultValue: `Please enter a value for ${target.name}`,
            })
          );
          return;
        }
        values[target.id] = value;
      }
    }
    const steps = targets.filter((t) => selectedSteps.has(t.id)).map((t) => t.id);
    rotateMutation.mutate({ steps, manualValues: values });
  };

  const toggleStep = (id: string) => {
    setSelectedSteps((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedTargetList = useMemo(
    () => targets.filter((t) => selectedSteps.has(t.id)),
    [targets, selectedSteps]
  );

  const irreversibleSteps = selectedTargetList.filter(
    (t) => t.irreversible || t.type === 'openbao-root'
  );
  const externalSteps = selectedTargetList.filter((t) => t.type === 'external-api');
  const restartRequired = selectedTargetList.some((t) => t.restartRequired);

  const getTypeLabel = (type: UnifiedSecretTarget['type']) => {
    switch (type) {
      case 'platform':
        return t('settings.typePlatform', { defaultValue: 'Platform' });
      case 'external-api':
        return t('settings.typeExternalApi', { defaultValue: 'External API' });
      case 'openbao-root':
        return t('settings.typeOpenBaoRoot', { defaultValue: 'OpenBao root' });
      case 'kv-secret':
        return t('settings.typeKvSecret', { defaultValue: 'KV secret' });
      case 'manual':
        return t('settings.typeManual', { defaultValue: 'Manual' });
    }
  };

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
          <Shield className="w-5 h-5" />
          {t('settings.secretsTitle', { defaultValue: 'Secrets' })}
        </h2>
        <div className="flex items-center gap-2">
          <RestartApiButton />
          <button
            onClick={() => setConfirmOpen(true)}
            disabled={rotateMutation.isPending || targets.length === 0 || activeJobId != null}
            className="flex items-center gap-1 rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${rotateMutation.isPending ? 'animate-spin' : ''}`} />
            {t('settings.rotateAll', { defaultValue: 'Rotate all' })}
          </button>
        </div>
      </div>

      <p className="text-sm text-zinc-500 dark:text-zinc-500 mb-4">
        {t('settings.secretsDescription', {
          defaultValue:
            'Rotate platform secrets, external provider keys, OpenBao tokens and playit.gg secrets from one place.',
        })}
      </p>

      {activeJob && (activeJob.status === 'PENDING' || activeJob.status === 'RUNNING') && (
        <div className="mb-4 rounded-lg border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-900/20 p-4">
          <div className="flex items-center gap-2 mb-2">
            <Loader2 className="w-4 h-4 animate-spin text-purple-600" />
            <span className="text-sm font-medium text-purple-900 dark:text-purple-100">
              {t('settings.rotationInProgress', { defaultValue: 'Rotation in progress...' })}
            </span>
          </div>
          <div className="w-full bg-purple-200 dark:bg-purple-800 rounded-full h-2">
            <div
              className="bg-purple-600 h-2 rounded-full transition-colors"
              style={{ width: `${activeJob.progress}%` }}
            />
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('common.loading')}</p>
      ) : targets.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">
          {t('settings.noSecrets', { defaultValue: 'No rotatable secrets found.' })}
        </p>
      ) : (
        <div className="space-y-3">
          {targets.map((target) => (
            <div
              key={target.id}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-zinc-200 dark:border-zinc-800 p-4"
            >
              <div className="flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Key className="w-4 h-4 text-zinc-500" />
                  <h3 className="text-sm font-medium text-zinc-900 dark:text-white">
                    {target.name}
                  </h3>
                  <span className="text-xs rounded-full bg-zinc-100 text-zinc-700 px-2 py-0.5 dark:bg-zinc-800 dark:text-zinc-300">
                    {getTypeLabel(target.type)}
                  </span>
                  {!target.configured && (
                    <span className="text-xs rounded-full bg-red-100 text-red-700 px-2 py-0.5 dark:bg-red-900/30 dark:text-red-300">
                      {t('settings.notConfigured', { defaultValue: 'Not configured' })}
                    </span>
                  )}
                  {target.restartRequired && (
                    <span className="text-xs rounded-full bg-yellow-100 text-yellow-700 px-2 py-0.5 dark:bg-yellow-900/30 dark:text-yellow-300">
                      {t('settings.restartRequired', { defaultValue: 'Restart required' })}
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-500 dark:text-zinc-500 mt-1">
                  {target.description}
                </p>
                {target.currentPrefix && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-500 mt-1 font-mono">
                    {t('settings.currentValue', { defaultValue: 'Current' })}:{' '}
                    {target.currentPrefix}
                  </p>
                )}
                {target.affectedServices && target.affectedServices.length > 0 && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-500 mt-1">
                    {t('settings.affectedServices', { defaultValue: 'Affected services:' })}{' '}
                    {target.affectedServices.map((s) => s.name).join(', ')}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-2 sm:items-end">
                {target.manualInputRequired && (
                  <input
                    type="text"
                    value={manualValues[target.id] ?? ''}
                    onChange={(e) =>
                      setManualValues((prev) => ({ ...prev, [target.id]: e.target.value }))
                    }
                    placeholder={t('settings.newValuePlaceholder', {
                      defaultValue: 'Enter new value',
                    })}
                    className="w-full sm:w-64 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-1.5 text-sm text-zinc-900 dark:text-white font-mono"
                  />
                )}
                <button
                  onClick={() => handleRotateOne(target)}
                  disabled={rotateMutation.isPending || activeJobId != null}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw
                    className={`w-4 h-4 ${rotateMutation.isPending ? 'animate-spin' : ''}`}
                  />
                  {t('settings.rotate', { defaultValue: 'Rotate' })}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-yellow-600" />
            <span>
              {t('settings.rotateAllConfirmTitle', { defaultValue: 'Rotate all secrets?' })}
            </span>
          </div>
        }
        maxWidth="lg"
        footer={
          <>
            <button
              onClick={() => setConfirmOpen(false)}
              disabled={rotateMutation.isPending}
              className="rounded-lg border border-zinc-300 dark:border-zinc-700 px-4 py-2 text-sm text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleRotateAll}
              disabled={rotateMutation.isPending}
              className="flex items-center gap-1.5 rounded-lg bg-purple-600 px-4 py-2 text-sm text-white hover:bg-purple-700 disabled:opacity-50"
            >
              {rotateMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              {t('settings.startRotation', { defaultValue: 'Start rotation' })}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          {(irreversibleSteps.length > 0 || externalSteps.length > 0 || restartRequired) && (
            <div className="rounded-lg border border-yellow-200 dark:border-yellow-800 bg-yellow-50 dark:bg-yellow-900/20 p-3 text-sm text-yellow-800 dark:text-yellow-200">
              <ul className="list-disc list-inside space-y-1">
                {irreversibleSteps.length > 0 && (
                  <li>
                    {t('settings.rotateAllIrreversibleWarning', {
                      defaultValue:
                        'The following steps cannot be rolled back automatically: {steps}.',
                      steps: irreversibleSteps.map((s) => s.name).join(', '),
                    })}
                  </li>
                )}
                {externalSteps.length > 0 && (
                  <li>
                    {t('settings.rotateAllExternalWarning', {
                      defaultValue:
                        'External APIs will be called and old credentials revoked: {{steps}}.',
                      steps: externalSteps.map((s) => s.name).join(', '),
                    })}
                  </li>
                )}
                {restartRequired && (
                  <li>
                    {t('settings.rotateAllRestartWarning', {
                      defaultValue:
                        'At least one rotated secret requires an API container restart to take effect.',
                    })}
                  </li>
                )}
              </ul>
            </div>
          )}

          <div>
            <h4 className="text-sm font-medium text-zinc-900 dark:text-white mb-2">
              {t('settings.selectSteps', { defaultValue: 'Steps to rotate' })}
            </h4>
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {targets.map((target) => (
                <label
                  key={target.id}
                  className="flex items-start gap-3 rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800"
                >
                  <input
                    type="checkbox"
                    checked={selectedSteps.has(target.id)}
                    onChange={() => toggleStep(target.id)}
                    className="mt-1 h-4 w-4 rounded border-zinc-300 text-purple-600 focus:ring-purple-500"
                  />
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-zinc-900 dark:text-white">
                        {target.name}
                      </span>
                      {target.irreversible && (
                        <span className="text-xs rounded-full bg-red-100 text-red-700 px-1.5 py-0.5 dark:bg-red-900/30 dark:text-red-300">
                          {t('settings.irreversible', { defaultValue: 'Irreversible' })}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-500">{target.description}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
