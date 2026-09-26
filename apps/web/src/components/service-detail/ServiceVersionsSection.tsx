import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

export function ServiceVersionsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['service-versions', serviceId],
    queryFn: () => api.get<{ versions: any[] }>(`/services/${serviceId}/versions`),
  });

  const snapshotMutation = useMutation({
    mutationFn: () => api.post(`/services/${serviceId}/versions`),
    onSuccess: () => {
      toast.success(t('serviceDetail.versionSaved'));
      queryClient.invalidateQueries({ queryKey: ['service-versions', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: (versionId: string) =>
      api.post<{ jobId: string }>(`/services/${serviceId}/rollback/${versionId}`),
    onSuccess: () => {
      toast.success(t('serviceDetail.rollbackStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const versions = data?.versions || [];

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          {t('serviceDetail.versions')}
        </h2>
        <button
          onClick={() => snapshotMutation.mutate()}
          disabled={snapshotMutation.isPending}
          className="rounded-lg bg-accent-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-700 disabled:opacity-50"
        >
          {snapshotMutation.isPending ? t('common.loading') : t('serviceDetail.saveVersion')}
        </button>
      </div>
      {isLoading ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : versions.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('serviceDetail.noVersions')}</p>
      ) : (
        <ul className="space-y-2">
          {versions.map((v: any) => (
            <li
              key={v.id}
              className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
            >
              <div>
                <p className="text-sm font-medium text-zinc-900 dark:text-white">
                  {new Date(v.createdAt).toLocaleString()}
                </p>
                <p className="text-xs text-zinc-500">{Object.keys(v.config || {}).length} keys</p>
              </div>
              <button
                onClick={() => rollbackMutation.mutate(v.id)}
                disabled={rollbackMutation.isPending}
                className="text-xs text-accent-600 hover:text-accent-500 disabled:opacity-50"
              >
                {t('serviceDetail.rollback')}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
