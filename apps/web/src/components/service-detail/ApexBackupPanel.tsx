import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Archive, RefreshCw, Play, AlertTriangle, FlaskConical } from 'lucide-react';

interface Backup {
  id: string;
  type: string;
  status: string;
  createdAt: string;
  sizeBytes: string | null;
  storagePath: string | null;
}

export function ApexBackupPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [method, setMethod] = useState<'expdp' | 'rman'>('expdp');
  const [includeApexExport, setIncludeApexExport] = useState(true);

  const { data: backups, isLoading } = useQuery({
    queryKey: ['apex-backups', serviceId],
    queryFn: async () => {
      const res = await api.get<{ backups: Backup[] }>(`/services/${serviceId}/apex/backups`);
      return res.backups;
    },
  });

  const drillMutation = useMutation({
    mutationFn: async () => {
      await api.post(`/services/${serviceId}/apex/backup/drill`, {});
    },
    onSuccess: () => {
      toast.success(t('apex.backup.drillStarted'));
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const backupMutation = useMutation({
    mutationFn: async () => {
      await api.post('/backups', {
        type: 'ORACLE_EXPDB',
        config: { serviceId, method, includeApexExport },
      });
    },
    onSuccess: () => {
      toast.success(t('apex.backup.started'));
      queryClient.invalidateQueries({ queryKey: ['apex-backups', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const restoreMutation = useMutation({
    mutationFn: async (backupId: string) => {
      await api.post(`/backups/${backupId}/restore`, {
        confirmServiceId: serviceId,
        overwrite: true,
      });
    },
    onSuccess: () => {
      toast.success(t('apex.backup.restoreStarted'));
      queryClient.invalidateQueries({ queryKey: ['apex-backups', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
          <Archive className="w-5 h-5" /> {t('apex.backup.title')}
        </h2>
        <button
          onClick={() => queryClient.invalidateQueries({ queryKey: ['apex-backups', serviceId] })}
          disabled={isLoading}
          className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
        >
          <RefreshCw className={`w-4 h-4 text-gray-500 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="space-y-4">
        <div className="space-y-3">
          <div>
            <label className="block text-xs text-gray-500 dark:text-gray-400 mb-1">
              {t('apex.backup.method')}
            </label>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as 'expdp' | 'rman')}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            >
              <option value="expdp">Data Pump (expdp)</option>
              <option value="rman">RMAN (requires ARCHIVELOG)</option>
            </select>
          </div>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={includeApexExport}
              onChange={(e) => setIncludeApexExport(e.target.checked)}
              className="rounded border-gray-300"
            />
            {t('apex.backup.includeApexExport')}
          </label>
          <button
            onClick={() => backupMutation.mutate()}
            disabled={backupMutation.isPending}
            className="flex items-center gap-1 px-3 py-1.5 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" />
            {backupMutation.isPending ? t('common.loading') : t('apex.backup.startBackup')}
          </button>
          <button
            onClick={() => {
              if (confirm(t('apex.backup.confirmDrill'))) drillMutation.mutate();
            }}
            disabled={drillMutation.isPending}
            className="flex items-center gap-1 px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            {drillMutation.isPending ? t('common.loading') : t('apex.backup.drill')}
          </button>
          {method === 'rman' && (
            <p className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" /> {t('apex.backup.rmanWarning')}
            </p>
          )}
        </div>

        <div className="border-t border-gray-200 dark:border-gray-700 pt-4">
          <h3 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
            {t('apex.backup.recentBackups')}
          </h3>
          {isLoading ? (
            <p className="text-sm text-gray-400">{t('common.loading')}</p>
          ) : backups && backups.length > 0 ? (
            <ul className="space-y-2">
              {backups.map((b) => (
                <li
                  key={b.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
                >
                  <div>
                    <div className="text-sm font-medium text-gray-900 dark:text-white">
                      {b.type}
                    </div>
                    <div className="text-xs text-gray-500">
                      {new Date(b.createdAt).toLocaleString()} — {b.status}
                    </div>
                  </div>
                  {b.status === 'COMPLETED' && (
                    <button
                      onClick={() => {
                        if (confirm(t('apex.backup.confirmRestore'))) {
                          restoreMutation.mutate(b.id);
                        }
                      }}
                      disabled={restoreMutation.isPending}
                      className="text-sm text-accent-600 hover:text-accent-500"
                    >
                      {t('apex.backup.restore')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-gray-500 dark:text-gray-400">{t('apex.backup.noBackups')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
