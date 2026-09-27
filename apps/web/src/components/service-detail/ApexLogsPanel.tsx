import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { ScrollText, RefreshCw } from 'lucide-react';

interface ServiceLogEntry {
  id: string;
  source: string;
  level: string;
  message: string;
  loggedAt: string;
}

const LEVEL_COLORS: Record<string, string> = {
  ERROR: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-400',
  WARN: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400',
  INFO: 'bg-accent-100 text-accent-700 dark:bg-accent-900/40 dark:text-accent-400',
  DEBUG: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-500',
};

export function ApexLogsPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'aggregated' | 'live'>('aggregated');
  const [source, setSource] = useState<string>('all');
  const [level, setLevel] = useState<string>('all');
  const [liveSource, setLiveSource] = useState<'tomcat' | 'ords' | 'oracle-alert'>('tomcat');

  const logsQuery = useQuery({
    queryKey: ['apex-logs', serviceId, source, level],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (source !== 'all') params.set('source', source);
      if (level !== 'all') params.set('level', level);
      params.set('limit', '200');
      const res = await api.get<{ logs: ServiceLogEntry[] }>(
        `/services/${serviceId}/apex/logs?${params.toString()}`
      );
      return res.logs;
    },
    enabled: mode === 'aggregated',
    refetchInterval: 60_000,
  });

  const liveQuery = useQuery({
    queryKey: ['apex-logs-live', serviceId, liveSource],
    queryFn: async () => {
      const res = await api.get<{ lines: string[] }>(
        `/services/${serviceId}/apex/logs/live?source=${liveSource}&lines=100`
      );
      return res.lines;
    },
    enabled: mode === 'live',
  });

  const activeQuery = mode === 'aggregated' ? logsQuery : liveQuery;

  const refresh = () => {
    if (mode === 'aggregated') {
      queryClient.invalidateQueries({ queryKey: ['apex-logs', serviceId] });
    } else {
      queryClient.invalidateQueries({ queryKey: ['apex-logs-live', serviceId] });
    }
  };

  const selectClass =
    'px-2 py-1 text-xs border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white';

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <ScrollText className="w-5 h-5" /> {t('apex.logs.title')}
        </h2>
        <button
          onClick={refresh}
          disabled={activeQuery.isFetching}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw
            className={`w-4 h-4 text-zinc-500 ${activeQuery.isFetching ? 'animate-spin' : ''}`}
          />
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-4">
        <div className="flex rounded-lg border border-zinc-300 dark:border-zinc-600 overflow-hidden">
          <button
            onClick={() => setMode('aggregated')}
            className={`px-3 py-1 text-xs ${mode === 'aggregated' ? 'bg-accent-600 text-white' : 'bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'}`}
          >
            {t('apex.logs.aggregated')}
          </button>
          <button
            onClick={() => setMode('live')}
            className={`px-3 py-1 text-xs ${mode === 'live' ? 'bg-accent-600 text-white' : 'bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300'}`}
          >
            {t('apex.logs.live')}
          </button>
        </div>

        {mode === 'aggregated' ? (
          <>
            <select
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className={selectClass}
            >
              <option value="all">{t('apex.logs.allSources')}</option>
              <option value="tomcat">Tomcat</option>
              <option value="ords">ORDS</option>
              <option value="oracle-alert">Oracle alert</option>
            </select>
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value)}
              className={selectClass}
            >
              <option value="all">{t('apex.logs.allLevels')}</option>
              <option value="ERROR">ERROR</option>
              <option value="WARN">WARN</option>
              <option value="INFO">INFO</option>
              <option value="DEBUG">DEBUG</option>
            </select>
          </>
        ) : (
          <select
            value={liveSource}
            onChange={(e) => setLiveSource(e.target.value as 'tomcat' | 'ords' | 'oracle-alert')}
            className={selectClass}
          >
            <option value="tomcat">Tomcat</option>
            <option value="ords">ORDS</option>
            <option value="oracle-alert">Oracle alert</option>
          </select>
        )}
      </div>

      {activeQuery.isLoading ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : mode === 'aggregated' ? (
        logsQuery.data && logsQuery.data.length > 0 ? (
          <div className="max-h-96 overflow-y-auto space-y-1">
            {logsQuery.data.map((log) => (
              <div key={log.id} className="flex items-start gap-2 text-xs font-mono">
                <span className="shrink-0 text-zinc-500">
                  {new Date(log.loggedAt).toLocaleString()}
                </span>
                <span className="shrink-0 px-1.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500">
                  {log.source}
                </span>
                <span
                  className={`shrink-0 px-1.5 rounded ${LEVEL_COLORS[log.level] ?? LEVEL_COLORS.INFO}`}
                >
                  {log.level}
                </span>
                <span className="text-zinc-800 dark:text-zinc-200 break-all">{log.message}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('apex.logs.noLogs')}</p>
        )
      ) : liveQuery.data && liveQuery.data.length > 0 ? (
        <pre className="max-h-96 overflow-y-auto rounded-lg bg-zinc-50 dark:bg-zinc-950 p-3 text-xs font-mono text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-all">
          {liveQuery.data.join('\n')}
        </pre>
      ) : (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('apex.logs.noLogs')}</p>
      )}
    </div>
  );
}
