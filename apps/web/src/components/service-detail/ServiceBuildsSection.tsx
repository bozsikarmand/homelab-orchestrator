import { useQuery } from '@tanstack/react-query';
import { CardSkeleton } from '../Skeleton';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { api } from '../../lib/api';

export function ServiceBuildsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const { data, isLoading } = useQuery({
    queryKey: ['service-builds', serviceId],
    queryFn: () => api.get<{ builds: any[] }>(`/services/${serviceId}/builds`),
    refetchInterval: 10000,
  });

  const builds = data?.builds || [];

  const statusClass = (status: string) => {
    switch (status) {
      case 'SUCCESS':
        return 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300';
      case 'FAILURE':
        return 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300';
      case 'RUNNING':
        return 'bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-accent-300';
      default:
        return 'bg-zinc-50 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500';
    }
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
        {t('serviceDetail.builds', { defaultValue: 'Builds' })}
      </h2>
      {isLoading ? (
        <div className="space-y-2">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : builds.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">
          {t('serviceDetail.noBuilds', { defaultValue: 'No build statuses yet' })}
        </p>
      ) : (
        <div className="space-y-2">
          {builds.map((b: any) => (
            <div
              key={b.id}
              className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
            >
              <div>
                <span className="text-sm font-mono text-zinc-900 dark:text-white">
                  {b.commitSha.slice(0, 7)}
                </span>
                {b.branch && <span className="ml-2 text-xs text-zinc-500">{b.branch}</span>}
                {b.logUrl && (
                  <a
                    href={b.logUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-2 text-xs text-accent-600 hover:underline"
                  >
                    {t('serviceDetail.buildLogs', { defaultValue: 'Logs' })}
                  </a>
                )}
              </div>
              <span
                className={clsx(
                  'text-xs font-medium px-2 py-0.5 rounded-full',
                  statusClass(b.status)
                )}
              >
                {b.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
