import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { StatusBadge } from '../components/StatusBadge';
import { JobLogs } from '../components/JobLogs';
import { CardSkeleton } from '../components/Skeleton';
import { ArrowLeft, Play, Square, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';

export default function ServiceDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [activeJobId, setActiveJobId] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['service', id],
    queryFn: () => api.get<{ service: any }>(`/services/${id}`),
    enabled: !!id,
    refetchInterval: 5000,
  });

  const actionMutation = useMutation({
    mutationFn: ({ action }: { action: string }) => api.post(`/services/${id}/${action}`),
    onSuccess: (res: any) => {
      toast.success('Action started');
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.del(`/services/${id}`),
    onSuccess: (res: any) => {
      toast.success('Destroy started');
      queryClient.invalidateQueries({ queryKey: ['service', id] });
      if (res.job?.id) setActiveJobId(res.job.id);
    },
    onError: (err) => toast.error(err.message),
  });

  if (isLoading) return <CardSkeleton />;

  const service = data?.service;
  if (!service) return <p className="text-gray-500 dark:text-gray-400">Service not found</p>;

  const outputs = service.outputs as Record<string, any> | null;

  return (
    <div>
      <Link to="/" className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 mb-6">
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </Link>

      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{service.name}</h1>
          <p className="text-gray-500 dark:text-gray-400">{service.catalogSlug} &middot; {service.ipAddress || 'No IP'}</p>
        </div>
        <div className="flex items-center gap-2">
          {service.status === 'STOPPED' && (
            <button onClick={() => actionMutation.mutate({ action: 'start' })} className="flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-700">
              <Play className="w-4 h-4" /> {t('common.start')}
            </button>
          )}
          {service.status === 'RUNNING' && (
            <>
              <button onClick={() => actionMutation.mutate({ action: 'stop' })} className="flex items-center gap-1 rounded-lg bg-yellow-600 px-3 py-1.5 text-sm text-white hover:bg-yellow-700">
                <Square className="w-4 h-4" /> {t('common.stop')}
              </button>
              <button onClick={() => actionMutation.mutate({ action: 'restart' })} className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700">
                <RotateCcw className="w-4 h-4" /> {t('common.restart')}
              </button>
            </>
          )}
          <button
            onClick={() => { if (confirm('Are you sure?')) deleteMutation.mutate(); }}
            className="flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700"
          >
            <Trash2 className="w-4 h-4" /> {t('common.destroy')}
          </button>
          <StatusBadge status={service.status} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Info */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">Info</h2>
          <dl className="space-y-3 text-sm">
            <div className="flex justify-between"><dt className="text-gray-500 dark:text-gray-400">Server</dt><dd className="text-gray-900 dark:text-white">{service.server?.name}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500 dark:text-gray-400">VM ID</dt><dd className="text-gray-900 dark:text-white">{service.vmId ?? '-'}</dd></div>
            <div className="flex justify-between"><dt className="text-gray-500 dark:text-gray-400">IP</dt><dd className="text-gray-900 dark:text-white">{service.ipAddress ?? '-'}</dd></div>
          </dl>
        </div>

        {/* Outputs */}
        {outputs && Object.keys(outputs).length > 0 && (
          <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
            <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('services.outputs')}</h2>
            <dl className="space-y-3 text-sm">
              {Object.entries(outputs).map(([k, v]) => (
                <div key={k} className="flex justify-between">
                  <dt className="text-gray-500 dark:text-gray-400">{k}</dt>
                  <dd className="text-gray-900 dark:text-white font-mono text-xs">
                    {typeof v === 'object' ? JSON.stringify((v as any).value ?? v) : String(v)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>

      {/* Recent jobs */}
      {service.jobs?.length > 0 && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('services.recentJobs')}</h2>
          <div className="space-y-2">
            {service.jobs.map((job: any) => (
              <button
                key={job.id}
                onClick={() => setActiveJobId(activeJobId === job.id ? null : job.id)}
                className="w-full flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors text-left"
              >
                <span className="text-sm text-gray-700 dark:text-gray-300">{job.type.replace(/_/g, ' ')}</span>
                <StatusBadge status={job.status} />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Live logs */}
      {activeJobId && (
        <div className="mt-6">
          <JobLogs jobId={activeJobId} />
        </div>
      )}
    </div>
  );
}
