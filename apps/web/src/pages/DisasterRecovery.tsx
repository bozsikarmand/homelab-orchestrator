import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { JobLogs } from '../components/JobLogs';
import { Archive, Server, Boxes, Play, RotateCcw, CheckCircle } from 'lucide-react';
import clsx from 'clsx';

const TYPE_ICONS: Record<string, typeof Archive> = {
  POSTGRES_DUMP: Archive,
  POSTGRES_BASEBACKUP: Archive,
  TF_STATE: Archive,
  OPENBAO_SNAPSHOT: Archive,
  VM_SNAPSHOT: Server,
  SERVICE_DATA: Boxes,
  ORACLE_EXPDB: Archive,
  APEX_EXPORT: Archive,
};

export default function DisasterRecovery() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const [selectedBackupId, setSelectedBackupId] = useState<string | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [newRunbookName, setNewRunbookName] = useState('');

  const { data: executionsData } = useQuery({
    queryKey: ['dr-executions', orgId],
    queryFn: () => api.get<{ executions: any[] }>(`/dr/executions/${orgId}`),
    enabled: !!orgId,
  });

  const createExecutionMutation = useMutation({
    mutationFn: (name: string) => api.post(`/dr/executions/${orgId}`, { name, steps: [] }),
    onSuccess: () => {
      toast.success(t('dr.executionStarted'));
      setNewRunbookName('');
      queryClient.invalidateQueries({ queryKey: ['dr-executions', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const { data: backupsData, isLoading: backupsLoading } = useQuery({
    queryKey: ['backups'],
    queryFn: () => api.get<{ backups: any[] }>('/backups'),
  });

  const { data: servicesData } = useQuery({
    queryKey: ['services', orgId],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${orgId}`),
    enabled: !!orgId,
  });

  const restoreMutation = useMutation({
    mutationFn: () => api.post<{ jobId: string }>(`/backups/${selectedBackupId}/restore`),
    onSuccess: (res) => {
      toast.success(t('dr.restoreStarted'));
      setActiveJobId(res.jobId);
      queryClient.invalidateQueries({ queryKey: ['jobs-recent'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const drillMutation = useMutation({
    mutationFn: () => api.post<{ jobId: string }>(`/backups/${selectedBackupId}/drill`),
    onSuccess: (res) => {
      toast.success(t('dr.drillStarted'));
      setActiveJobId(res.jobId);
      queryClient.invalidateQueries({ queryKey: ['backups'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const backups = backupsData?.backups?.filter((b: any) => b.status === 'COMPLETED') || [];
  const services = servicesData?.services || [];
  const selectedBackup = backups.find((b: any) => b.id === selectedBackupId);

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{t('dr.title')}</h1>
        <p className="text-zinc-500 dark:text-zinc-500">{t('dr.subtitle')}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Step 1: Select backup */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-100 dark:bg-accent-900/40 text-xs font-bold text-accent-700 dark:text-accent-300">
              1
            </div>
            <h2 className="font-semibold text-zinc-900 dark:text-white">{t('dr.selectBackup')}</h2>
          </div>
          {backupsLoading ? (
            <p className="text-sm text-zinc-500">{t('common.loading')}</p>
          ) : backups.length === 0 ? (
            <p className="text-sm text-zinc-500">{t('dr.noBackups')}</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-auto">
              {backups.map((b: any) => {
                const Icon = TYPE_ICONS[b.type] || Archive;
                return (
                  <button
                    key={b.id}
                    onClick={() => {
                      setSelectedBackupId(b.id);
                      setActiveJobId(null);
                    }}
                    className={`w-full text-left rounded-lg border p-3 transition-colors ${
                      selectedBackupId === b.id
                        ? 'border-accent-500 bg-accent-50 dark:bg-accent-900/20'
                        : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Icon className="w-4 h-4 text-zinc-500" />
                      <span className="text-sm font-medium text-zinc-900 dark:text-white">
                        {b.type}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-500 mt-1">
                      {new Date(b.createdAt).toLocaleString()}
                    </p>
                    {b.verificationStatus === 'OK' && (
                      <span className="inline-flex items-center gap-1 text-xs text-green-600 mt-1">
                        <CheckCircle className="w-3 h-3" /> {t('dr.verified')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Step 2: Select target */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-100 dark:bg-accent-900/40 text-xs font-bold text-accent-700 dark:text-accent-300">
              2
            </div>
            <h2 className="font-semibold text-zinc-900 dark:text-white">{t('dr.selectTarget')}</h2>
          </div>
          {services.length === 0 ? (
            <p className="text-sm text-zinc-500">{t('dr.noTargets')}</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-auto">
              {services.map((s: any) => (
                <button
                  key={s.id}
                  onClick={() => setSelectedTargetId(s.id)}
                  className={`w-full text-left rounded-lg border p-3 transition-colors ${
                    selectedTargetId === s.id
                      ? 'border-accent-500 bg-accent-50 dark:bg-accent-900/20'
                      : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                  }`}
                >
                  <p className="text-sm font-medium text-zinc-900 dark:text-white">{s.name}</p>
                  <p className="text-xs text-zinc-500">
                    {s.catalogSlug} · {s.status}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Step 3: Actions */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-accent-100 dark:bg-accent-900/40 text-xs font-bold text-accent-700 dark:text-accent-300">
              3
            </div>
            <h2 className="font-semibold text-zinc-900 dark:text-white">{t('dr.actions')}</h2>
          </div>

          {selectedBackup ? (
            <div className="space-y-4">
              <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3 text-sm">
                <p className="text-zinc-500 dark:text-zinc-500">{t('dr.selectedBackup')}</p>
                <p className="font-medium text-zinc-900 dark:text-white">{selectedBackup.type}</p>
                <p className="text-xs text-zinc-500">
                  {new Date(selectedBackup.createdAt).toLocaleString()}
                </p>
              </div>

              <div className="space-y-2">
                <button
                  onClick={() => drillMutation.mutate()}
                  disabled={drillMutation.isPending || restoreMutation.isPending}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  <RotateCcw className="w-4 h-4" />
                  {t('dr.runDrill')}
                </button>
                <button
                  onClick={() => restoreMutation.mutate()}
                  disabled={
                    restoreMutation.isPending || drillMutation.isPending || !selectedTargetId
                  }
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
                >
                  <Play className="w-4 h-4" />
                  {t('dr.restore')}
                </button>
              </div>

              {!selectedTargetId && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {t('dr.targetRequired')}
                </p>
              )}
            </div>
          ) : (
            <p className="text-sm text-zinc-500">{t('dr.selectBackupFirst')}</p>
          )}
        </div>
      </div>

      {/* Runbook execution history */}
      {orgId && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="font-semibold text-zinc-900 dark:text-white mb-4">
            {t('dr.runbookExecutions', { defaultValue: 'Runbook Executions' })}
          </h2>
          <div className="flex gap-2 mb-4">
            <input
              type="text"
              value={newRunbookName}
              onChange={(e) => setNewRunbookName(e.target.value)}
              placeholder={t('dr.runbookName', { defaultValue: 'Runbook name' })}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <button
              onClick={() => createExecutionMutation.mutate(newRunbookName)}
              disabled={!newRunbookName.trim() || createExecutionMutation.isPending}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {t('dr.startExecution', { defaultValue: 'Start' })}
            </button>
          </div>
          <div className="space-y-2">
            {executionsData?.executions && executionsData.executions.length > 0 ? (
              executionsData.executions.map((e: any) => (
                <div
                  key={e.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
                >
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {e.name}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">
                      {new Date(e.startedAt).toLocaleString()}
                    </span>
                  </div>
                  <span
                    className={clsx(
                      'text-xs font-medium px-2 py-0.5 rounded-full',
                      e.status === 'COMPLETED'
                        ? 'bg-green-50 text-green-700'
                        : e.status === 'FAILED'
                          ? 'bg-red-50 text-red-700'
                          : 'bg-accent-50 text-accent-700'
                    )}
                  >
                    {e.status}
                  </span>
                </div>
              ))
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-500">
                {t('dr.noExecutions', { defaultValue: 'No runbook executions yet' })}
              </p>
            )}
          </div>
        </div>
      )}

      {activeJobId && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="font-semibold text-zinc-900 dark:text-white mb-4">{t('dr.jobLog')}</h2>
          <JobLogs jobId={activeJobId} />
        </div>
      )}
    </div>
  );
}
