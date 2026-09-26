import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { ScrollText, RefreshCw } from 'lucide-react';

interface LogTarget {
  source: 'docker' | 'journald' | 'podman';
  name: string;
}

export function ServiceLogsPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string>(''); // "source:name"
  const [lines, setLines] = useState(200);

  const targetsQuery = useQuery({
    queryKey: ['service-log-targets', serviceId],
    queryFn: async () => {
      const res = await api.get<{ targets: LogTarget[] }>(`/services/${serviceId}/logs/targets`);
      return res.targets;
    },
    retry: false,
  });

  const logsQuery = useQuery({
    queryKey: ['service-logs', serviceId, selected, lines],
    queryFn: async () => {
      const [source, ...rest] = selected.split(':');
      const name = rest.join(':');
      const res = await api.get<{ lines: string[] }>(
        `/services/${serviceId}/logs?source=${source}&target=${encodeURIComponent(name)}&lines=${lines}`
      );
      return res.lines;
    },
    enabled: !!selected,
    refetchInterval: 30_000,
  });

  const selectClass =
    'px-2 py-1 text-xs border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white';

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <ScrollText className="w-5 h-5" /> {t('serviceLogs.title')}
        </h2>
        <button
          onClick={() => queryClient.invalidateQueries({ queryKey: ['service-logs', serviceId] })}
          disabled={logsQuery.isFetching}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`w-4 h-4 text-zinc-500 ${logsQuery.isFetching ? 'animate-spin' : ''}`}
          />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <select
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          className={selectClass}
        >
          <option value="">{t('serviceLogs.selectTarget')}</option>
          {(targetsQuery.data ?? []).map((tgt) => (
            <option key={`${tgt.source}:${tgt.name}`} value={`${tgt.source}:${tgt.name}`}>
              {tgt.source === 'docker' ? '🐳' : tgt.source === 'podman' ? '🦭' : '📋'} {tgt.name}
            </option>
          ))}
        </select>
        <select
          value={lines}
          onChange={(e) => setLines(parseInt(e.target.value, 10))}
          className={selectClass}
        >
          <option value={100}>100</option>
          <option value={200}>200</option>
          <option value={500}>500</option>
          <option value={1000}>1000</option>
        </select>
      </div>

      {targetsQuery.isLoading ? (
        <p className="text-sm text-zinc-400">{t('common.loading')}</p>
      ) : targetsQuery.isError ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('serviceLogs.unavailable')}</p>
      ) : !selected ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('serviceLogs.noTarget')}</p>
      ) : logsQuery.isLoading ? (
        <p className="text-sm text-zinc-400">{t('common.loading')}</p>
      ) : logsQuery.data && logsQuery.data.length > 0 ? (
        <pre className="max-h-96 overflow-y-auto rounded-lg bg-zinc-50 dark:bg-zinc-950 p-3 text-xs font-mono text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-all">
          {logsQuery.data.join('\n')}
        </pre>
      ) : (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('serviceLogs.noLogs')}</p>
      )}
    </div>
  );
}
