import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Gauge } from 'lucide-react';
import clsx from 'clsx';

interface ContainerMetric {
  name: string;
  cpuPct: number;
  memUsage: string;
  memPct: number;
}

function barColor(pct: number): string {
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 70) return 'bg-amber-500';
  return 'bg-accent-600';
}

export function ServiceMetricsPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();

  const { data, isLoading, isError } = useQuery({
    queryKey: ['service-metrics', serviceId],
    queryFn: async () => {
      const res = await api.get<{ containers: ContainerMetric[] }>(
        `/services/${serviceId}/metrics`
      );
      return res.containers;
    },
    refetchInterval: 30_000,
    retry: false,
  });

  // Hide the panel entirely when the VM has no docker containers
  if (!isLoading && (isError || !data || data.length === 0)) {
    return null;
  }

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white mb-4">
        <Gauge className="w-5 h-5" /> {t('serviceMetrics.title')}
      </h2>

      {isLoading ? (
        <p className="text-sm text-gray-400">{t('common.loading')}</p>
      ) : (
        <div className="space-y-3">
          {data!.map((c) => (
            <div key={c.name} className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="text-sm font-medium text-gray-900 dark:text-white mb-2 font-mono">
                {c.name}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 mb-1">
                    <span>CPU</span>
                    <span>{c.cpuPct.toFixed(1)}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className={clsx('h-full rounded-full', barColor(c.cpuPct))}
                      style={{ width: `${Math.min(c.cpuPct, 100)}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-xs text-gray-500 dark:text-gray-400 mb-1">
                    <span>MEM</span>
                    <span title={c.memUsage}>{c.memPct.toFixed(1)}%</span>
                  </div>
                  <div className="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className={clsx('h-full rounded-full', barColor(c.memPct))}
                      style={{ width: `${Math.min(c.memPct, 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
