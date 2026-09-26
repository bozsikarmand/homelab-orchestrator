import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { TableSkeleton } from '../components/Skeleton';
import { formatDistanceToNow } from '../lib/utils';
import { Download } from 'lucide-react';

export default function Audit() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const [filters, setFilters] = useState<{
    action: string;
    userId: string;
    resource: string;
    startDate: string;
    endDate: string;
  }>({
    action: '',
    userId: '',
    resource: '',
    startDate: '',
    endDate: '',
  });

  const queryParams = new URLSearchParams();
  if (filters.action) queryParams.set('action', filters.action);
  if (filters.userId) queryParams.set('userId', filters.userId);
  if (filters.resource) queryParams.set('resource', filters.resource);
  if (filters.startDate) queryParams.set('startDate', filters.startDate);
  if (filters.endDate) queryParams.set('endDate', filters.endDate);

  const { data, isLoading } = useQuery({
    queryKey: ['audit', orgId, filters],
    queryFn: () =>
      api.get<{ logs: any[]; total: number }>(`/audit/${orgId}?${queryParams.toString()}`),
    enabled: !!orgId,
  });

  const logs = data?.logs || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {t('audit.title')}
        </h1>
        <div className="flex items-center gap-2">
          <a
            href={`/api/audit/${orgId}/export?format=json`}
            download
            className="flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-600 px-3 py-1.5 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
          >
            <Download className="w-4 h-4" /> JSON
          </a>
          <a
            href={`/api/audit/${orgId}/export?format=csv`}
            download
            className="flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-600 px-3 py-1.5 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
          >
            <Download className="w-4 h-4" /> CSV
          </a>
        </div>
      </div>

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <input
          type="text"
          value={filters.action}
          onChange={(e) =>
            setFilters(
              (f: {
                action: string;
                userId: string;
                resource: string;
                startDate: string;
                endDate: string;
              }) => ({ ...f, action: e.target.value })
            )
          }
          placeholder={t('audit.filterAction', { defaultValue: 'Action' })}
          className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        <input
          type="text"
          value={filters.userId}
          onChange={(e) =>
            setFilters(
              (f: {
                action: string;
                userId: string;
                resource: string;
                startDate: string;
                endDate: string;
              }) => ({ ...f, userId: e.target.value })
            )
          }
          placeholder={t('audit.filterUser', { defaultValue: 'User ID' })}
          className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        <input
          type="text"
          value={filters.resource}
          onChange={(e) =>
            setFilters(
              (f: {
                action: string;
                userId: string;
                resource: string;
                startDate: string;
                endDate: string;
              }) => ({ ...f, resource: e.target.value })
            )
          }
          placeholder={t('audit.filterResource', { defaultValue: 'Resource' })}
          className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        <input
          type="date"
          value={filters.startDate}
          onChange={(e) =>
            setFilters(
              (f: {
                action: string;
                userId: string;
                resource: string;
                startDate: string;
                endDate: string;
              }) => ({ ...f, startDate: e.target.value })
            )
          }
          className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        <input
          type="date"
          value={filters.endDate}
          onChange={(e) =>
            setFilters(
              (f: {
                action: string;
                userId: string;
                resource: string;
                startDate: string;
                endDate: string;
              }) => ({ ...f, endDate: e.target.value })
            )
          }
          className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
      </div>

      {isLoading ? (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <TableSkeleton rows={8} />
        </div>
      ) : logs.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-12 text-center border border-zinc-200 dark:border-zinc-800">
          <p className="text-zinc-500 dark:text-zinc-400">{t('common.noResults')}</p>
        </div>
      ) : (
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <table className="min-w-full divide-y divide-zinc-200 dark:divide-zinc-800">
            <thead className="bg-zinc-50 dark:bg-zinc-800/50">
              <tr>
                {[
                  t('audit.action'),
                  t('audit.user'),
                  t('audit.resource'),
                  t('audit.timestamp'),
                ].map((h) => (
                  <th
                    key={h}
                    className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {logs.map((log: any) => (
                <tr key={log.id} className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50">
                  <td className="whitespace-nowrap px-6 py-4">
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {t('auditActions.' + log.action, {
                        defaultValue: log.action.replace(/_/g, ' '),
                      })}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-zinc-500 dark:text-zinc-400">
                    {log.userEmail || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-zinc-500 dark:text-zinc-400">
                    {log.resource}
                    {log.resourceId ? ` (${log.resourceId.slice(0, 8)}...)` : ''}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-zinc-500 dark:text-zinc-400">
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
