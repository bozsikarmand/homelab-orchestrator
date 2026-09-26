import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import {
  HeartPulse,
  RefreshCw,
  Database,
  Users,
  HardDrive,
  Radio,
  Globe,
  MemoryStick,
} from 'lucide-react';

interface ApexChecks {
  dbStatus: string;
  sessions: number;
  tablespace: { usedGb: number; maxGb: number };
  listener: string;
  ordsUp: boolean;
  tomcatMemPct: number | null;
}

interface ApexHealth {
  status: string;
  error: string | null;
  checkedAt: string;
  metadata: { checks?: ApexChecks } | null;
}

export function ApexHealthPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data: health, isLoading } = useQuery({
    queryKey: ['apex-health', serviceId],
    queryFn: async () => {
      const res = await api.get<{ health: ApexHealth | null }>(
        `/services/${serviceId}/apex/health`
      );
      return res.health;
    },
    refetchInterval: 60_000,
  });

  const { data: emExpress } = useQuery({
    queryKey: ['apex-em-express', serviceId],
    queryFn: async () => {
      const res = await api.get<{ enabled: boolean; ports: number[] }>(
        `/services/${serviceId}/apex/em-express`
      );
      return res;
    },
    retry: false,
  });

  const emMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      await api.post(`/services/${serviceId}/apex/em-express`, { enabled });
    },
    onSuccess: () => {
      toast.success(t('apex.emExpress.updated'));
      queryClient.invalidateQueries({ queryKey: ['apex-em-express', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const checks = health?.metadata?.checks;

  const badge = (ok: boolean) =>
    ok
      ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400'
      : 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400';

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
          <HeartPulse className="w-5 h-5" /> {t('apex.health.title')}
        </h2>
        <button
          onClick={() => queryClient.invalidateQueries({ queryKey: ['apex-health', serviceId] })}
          disabled={isLoading}
          className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
        >
          <RefreshCw className={`w-4 h-4 text-gray-500 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isLoading ? (
        <p className="text-sm text-gray-400">{t('common.loading')}</p>
      ) : !health || !checks ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('apex.health.noData')}</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mb-1">
                <Database className="w-3.5 h-3.5" /> {t('apex.health.db')}
              </div>
              <span
                className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${badge(checks.dbStatus === 'UP')}`}
              >
                {checks.dbStatus}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mb-1">
                <Users className="w-3.5 h-3.5" /> {t('apex.health.sessions')}
              </div>
              <span className="text-sm font-medium text-gray-900 dark:text-white">
                {checks.sessions}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mb-1">
                <HardDrive className="w-3.5 h-3.5" /> {t('apex.health.tablespace')}
              </div>
              <span className="text-sm font-medium text-gray-900 dark:text-white">
                {checks.tablespace.usedGb} / {checks.tablespace.maxGb} GB
              </span>
            </div>
            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mb-1">
                <Radio className="w-3.5 h-3.5" /> {t('apex.health.listener')}
              </div>
              <span
                className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${badge(checks.listener === 'UP')}`}
              >
                {checks.listener}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mb-1">
                <Globe className="w-3.5 h-3.5" /> {t('apex.health.ords')}
              </div>
              <span
                className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${badge(checks.ordsUp)}`}
              >
                {checks.ordsUp ? 'UP' : 'DOWN'}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
              <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 mb-1">
                <MemoryStick className="w-3.5 h-3.5" /> {t('apex.health.tomcatMem')}
              </div>
              <span className="text-sm font-medium text-gray-900 dark:text-white">
                {checks.tomcatMemPct !== null ? `${checks.tomcatMemPct}%` : '—'}
              </span>
            </div>
          </div>

          <p className="text-xs text-gray-400">
            {t('apex.health.checkedAt')}: {new Date(health.checkedAt).toLocaleString()}
          </p>

          <div className="border-t border-gray-200 dark:border-gray-700 pt-4 flex items-center justify-between">
            <div>
              <div className="text-sm font-medium text-gray-900 dark:text-white">
                {t('apex.emExpress.title')}
              </div>
              <div className="text-xs text-gray-500 dark:text-gray-400">
                {emExpress
                  ? emExpress.enabled
                    ? t('apex.emExpress.enabled')
                    : t('apex.emExpress.disabled')
                  : '—'}
              </div>
            </div>
            <button
              onClick={() => emMutation.mutate(!(emExpress?.enabled ?? false))}
              disabled={emMutation.isPending || !emExpress}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors disabled:opacity-50 ${emExpress?.enabled ? 'bg-accent-600' : 'bg-gray-300 dark:bg-gray-600'}`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${emExpress?.enabled ? 'translate-x-6' : 'translate-x-1'}`}
              />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
