import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useToast } from '../lib/toast';
import { StatusBadge } from '../components/StatusBadge';
import { JobLogs } from '../components/JobLogs';
import { TableSkeleton } from '../components/Skeleton';
import { formatDistanceToNow } from '../lib/utils';
import { Eye, XCircle, RotateCcw } from 'lucide-react';

export default function Jobs() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const [viewingJobId, setViewingJobId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['jobs', orgId],
    queryFn: () => api.get<{ jobs: any[] }>(`/jobs/${orgId}`),
    enabled: !!orgId,
    refetchInterval: 5000,
  });

  const cancelMutation = useMutation({
    mutationFn: (jobId: string) => api.post(`/jobs/${orgId}/${jobId}/cancel`),
    onSuccess: () => {
      toast.success(t('jobs.cancelled'));
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const retryMutation = useMutation({
    mutationFn: (jobId: string) => api.post<{ jobId: string }>(`/jobs/${orgId}/${jobId}/retry`),
    onSuccess: (res) => {
      toast.success(t('jobs.retried', { defaultValue: 'Job retried' }));
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
      setViewingJobId(res.jobId);
    },
    onError: (err) => toast.error(err.message),
  });

  const jobs = data?.jobs || [];

  return (
    <div>
      <h1 className="mb-8 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        {t('jobs.title')}
      </h1>

      {isLoading ? (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <TableSkeleton rows={5} />
        </div>
      ) : jobs.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-12 text-center border border-zinc-200 dark:border-zinc-800">
          <p className="text-zinc-500 dark:text-zinc-500">{t('jobs.noJobs')}</p>
        </div>
      ) : (
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <table className="min-w-full divide-y divide-zinc-200 dark:divide-zinc-800">
            <thead className="bg-zinc-50 dark:bg-zinc-800/50">
              <tr>
                {[
                  t('common.type'),
                  t('jobs.target'),
                  t('common.status'),
                  t('jobs.progress'),
                  t('common.created'),
                  t('common.actions'),
                ].map((h) => (
                  <th
                    key={h}
                    className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-500"
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {jobs.map((job: any) => (
                <tr
                  key={job.id}
                  className="hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors"
                >
                  <td className="whitespace-nowrap px-6 py-4">
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-zinc-500 dark:text-zinc-500">
                    {job.service?.name || job.server?.name || '-'}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    <StatusBadge status={job.status} />
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    {job.status === 'RUNNING' && (
                      <div className="flex items-center gap-2">
                        <div className="h-2 w-24 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-700">
                          <div
                            className="h-full bg-accent-500 transition-colors"
                            style={{ width: `${job.progress}%` }}
                          />
                        </div>
                        <span className="text-xs text-zinc-500 dark:text-zinc-500">
                          {job.progress}%
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4 text-sm text-zinc-500 dark:text-zinc-500">
                    {formatDistanceToNow(new Date(job.createdAt), t)}
                  </td>
                  <td className="whitespace-nowrap px-6 py-4">
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setViewingJobId(viewingJobId === job.id ? null : job.id)}
                        className="p-1 text-zinc-500 hover:text-accent-600"
                        title={t('jobs.viewLogs')}
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      {(job.status === 'PENDING' || job.status === 'RUNNING') && (
                        <button
                          onClick={() => cancelMutation.mutate(job.id)}
                          className="p-1 text-zinc-500 hover:text-red-500"
                          title={t('jobs.cancel')}
                        >
                          <XCircle className="w-4 h-4" />
                        </button>
                      )}
                      {['COMPLETED', 'FAILED', 'CANCELLED'].includes(job.status) && (
                        <button
                          onClick={() => retryMutation.mutate(job.id)}
                          className="p-1 text-zinc-500 hover:text-accent-600"
                          title={t('jobs.retry', { defaultValue: 'Retry' })}
                        >
                          <RotateCcw className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Log viewer */}
      {viewingJobId && (
        <div className="mt-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              {t('jobs.viewLogs')}
            </h2>
            <button
              onClick={() => setViewingJobId(null)}
              className="text-sm text-zinc-500 hover:text-zinc-600"
            >
              {t('jobs.close')}
            </button>
          </div>
          <JobLogs jobId={viewingJobId} />
        </div>
      )}
    </div>
  );
}
