import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { TableSkeleton } from '../components/Skeleton';
import { formatDistanceToNow } from '../lib/utils';

export default function Audit() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const { data, isLoading } = useQuery({
    queryKey: ['audit', orgId],
    queryFn: () => api.get<{ logs: any[]; total: number }>(`/audit/${orgId}`),
    enabled: !!orgId,
  });

  const logs = data?.logs || [];

  return (
    <div>
      <h1 className="mb-8 text-2xl font-bold text-gray-900 dark:text-white">{t('audit.title')}</h1>

      {isLoading ? (
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <TableSkeleton rows={8} />
        </div>
      ) : logs.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-gray-900 p-12 text-center border border-gray-200 dark:border-gray-800">
          <p className="text-gray-500 dark:text-gray-400">{t('common.noResults')}</p>
        </div>
      ) : (
        <div className="rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 overflow-hidden">
          <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
            <thead className="bg-gray-50 dark:bg-gray-800/50">
              <tr>
                {[t('audit.action'), t('audit.user'), t('audit.resource'), t('audit.timestamp')].map((h) => (
                  <th key={h} className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-gray-800">
              {logs.map((log: any) => (
                <tr key={log.id} className="hover:bg-gray-50 dark:hover:bg-gray-800/50">
                  <td className="whitespace-nowrap px-6 py-4">
                    <span className="text-sm font-medium text-gray-900 dark:text-white">
                      {t('auditActions.' + log.action, { defaultValue: log.action.replace(/_/g, ' ') })}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
                    {log.userEmail || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
                    {log.resource}{log.resourceId ? ` (${log.resourceId.slice(0, 8)}...)` : ''}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-gray-500 dark:text-gray-400">
                    {formatDistanceToNow(new Date(log.createdAt), t)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
