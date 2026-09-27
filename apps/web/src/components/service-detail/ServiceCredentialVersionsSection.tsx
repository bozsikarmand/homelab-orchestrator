import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CardSkeleton } from '../Skeleton';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

export function ServiceCredentialVersionsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['service-credential-versions', serviceId],
    queryFn: () => api.get<{ versions: any[] }>(`/services/${serviceId}/credentials/versions`),
  });

  const saveMutation = useMutation({
    mutationFn: () => api.post(`/services/${serviceId}/credentials/versions`),
    onSuccess: () => {
      toast.success(
        t('serviceDetail.credentialVersionSaved', { defaultValue: 'Credential snapshot saved' })
      );
      queryClient.invalidateQueries({ queryKey: ['service-credential-versions', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const restoreMutation = useMutation({
    mutationFn: (versionId: string) =>
      api.post(`/services/${serviceId}/credentials/versions/${versionId}/restore`),
    onSuccess: () => {
      toast.success(
        t('serviceDetail.credentialVersionRestored', {
          defaultValue: 'Credential version restored',
        })
      );
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const versions = data?.versions || [];

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          {t('serviceDetail.credentialVersions', { defaultValue: 'Credential versions' })}
        </h2>
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
        >
          {t('serviceDetail.saveCredentialVersion', { defaultValue: 'Save current' })}
        </button>
      </div>
      {isLoading ? (
        <div className="space-y-2">
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : versions.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">
          {t('serviceDetail.noCredentialVersions', {
            defaultValue: 'No saved credential versions',
          })}
        </p>
      ) : (
        <div className="space-y-2">
          {versions.map((v: any) => (
            <div
              key={v.id}
              className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
            >
              <span className="text-sm text-zinc-700 dark:text-zinc-300">
                {new Date(v.createdAt).toLocaleString()}
              </span>
              <button
                onClick={() => restoreMutation.mutate(v.id)}
                disabled={restoreMutation.isPending}
                className="text-xs text-accent-600 hover:text-accent-500 disabled:opacity-50"
              >
                {t('serviceDetail.restoreCredentialVersion', { defaultValue: 'Restore' })}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
