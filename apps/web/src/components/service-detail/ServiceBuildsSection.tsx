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
        return 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300';
      default:
        return 'bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-400';
    }
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
        {t('serviceDetail.builds', { defaultValue: 'Builds' })}
      </h2>
      {isLoading ? (
        <div className="space-y-2">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : builds.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('serviceDetail.noBuilds', { defaultValue: 'No build statuses yet' })}
        </p>
      ) : (
        <div className="space-y-2">
          {builds.map((b: any) => (
            <div
              key={b.id}
              className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
            >
              <div>
                <span className="text-sm font-mono text-gray-900 dark:text-white">
                  {b.commitSha.slice(0, 7)}
                </span>
                {b.branch && <span className="ml-2 text-xs text-gray-500">{b.branch}</span>}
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
