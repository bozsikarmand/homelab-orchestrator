import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { JobLogs } from '../components/JobLogs';
import { Archive, Server, Boxes, Play, RotateCcw, CheckCircle } from 'lucide-react';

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
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t('dr.title')}</h1>
        <p className="text-gray-500 dark:text-gray-400">{t('dr.subtitle')}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Step 1: Select backup */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-100 dark:bg-brand-900/40 text-xs font-bold text-brand-700 dark:text-brand-300">1</div>
            <h2 className="font-semibold text-gray-900 dark:text-white">{t('dr.selectBackup')}</h2>
          </div>
          {backupsLoading ? (
            <p className="text-sm text-gray-500">{t('common.loading')}</p>
          ) : backups.length === 0 ? (
            <p className="text-sm text-gray-500">{t('dr.noBackups')}</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-auto">
              {backups.map((b: any) => {
                const Icon = TYPE_ICONS[b.type] || Archive;
                return (
                  <button
                    key={b.id}
                    onClick={() => { setSelectedBackupId(b.id); setActiveJobId(null); }}
                    className={`w-full text-left rounded-lg border p-3 transition-colors ${
                      selectedBackupId === b.id
                        ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/20'
                        : 'border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <Icon className="w-4 h-4 text-gray-400" />
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{b.type}</span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">{new Date(b.createdAt).toLocaleString()}</p>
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
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-100 dark:bg-brand-900/40 text-xs font-bold text-brand-700 dark:text-brand-300">2</div>
            <h2 className="font-semibold text-gray-900 dark:text-white">{t('dr.selectTarget')}</h2>
          </div>
          {services.length === 0 ? (
            <p className="text-sm text-gray-500">{t('dr.noTargets')}</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-auto">
              {services.map((s: any) => (
                <button
                  key={s.id}
                  onClick={() => setSelectedTargetId(s.id)}
                  className={`w-full text-left rounded-lg border p-3 transition-colors ${
                    selectedTargetId === s.id
                      ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/20'
                      : 'border-gray-200 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800'
                  }`}
                >
                  <p className="text-sm font-medium text-gray-900 dark:text-white">{s.name}</p>
                  <p className="text-xs text-gray-500">{s.catalogSlug} · {s.status}</p>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Step 3: Actions */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <div className="flex items-center gap-2 mb-4">
            <div className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-100 dark:bg-brand-900/40 text-xs font-bold text-brand-700 dark:text-brand-300">3</div>
            <h2 className="font-semibold text-gray-900 dark:text-white">{t('dr.actions')}</h2>
          </div>

          {selectedBackup ? (
            <div className="space-y-4">
              <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-3 text-sm">
                <p className="text-gray-500 dark:text-gray-400">{t('dr.selectedBackup')}</p>
                <p className="font-medium text-gray-900 dark:text-white">{selectedBackup.type}</p>
                <p className="text-xs text-gray-500">{new Date(selectedBackup.createdAt).toLocaleString()}</p>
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
                  disabled={restoreMutation.isPending || drillMutation.isPending || !selectedTargetId}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <Play className="w-4 h-4" />
                  {t('dr.restore')}
                </button>
              </div>

              {!selectedTargetId && (
                <p className="text-xs text-amber-600 dark:text-amber-400">{t('dr.targetRequired')}</p>
              )}
            </div>
          ) : (
            <p className="text-sm text-gray-500">{t('dr.selectBackupFirst')}</p>
          )}
        </div>
      </div>

      {activeJobId && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="font-semibold text-gray-900 dark:text-white mb-4">{t('dr.jobLog')}</h2>
          <JobLogs jobId={activeJobId} />
        </div>
      )}
    </div>
  );
}
