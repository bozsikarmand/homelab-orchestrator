import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useJobLogs } from '../hooks/useJobLogs';
import clsx from 'clsx';

const levelColors: Record<string, string> = {
  DEBUG: 'text-gray-400',
  INFO: 'text-gray-600 dark:text-gray-300',
  WARN: 'text-yellow-600 dark:text-yellow-400',
  ERROR: 'text-red-600 dark:text-red-400',
};

export function JobLogs({ jobId }: { jobId: string | null }) {
  const { t } = useTranslation();
  const { logs, status, progress, isComplete, error } = useJobLogs(jobId);
  const containerRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to bottom
  useEffect(() => {
    if (containerRef.current) {
      containerRef.current.scrollTop = containerRef.current.scrollHeight;
    }
  }, [logs]);

  if (!jobId) return null;

  return (
    <div className="flex flex-col gap-2">
      {/* Progress bar */}
      {!isComplete && (
        <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
          <div
            className="bg-brand-500 h-2 rounded-full transition-all duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {/* Log output */}
      <div
        ref={containerRef}
        className="bg-gray-900 rounded-lg p-4 font-mono text-sm max-h-96 overflow-y-auto"
      >
        {logs.length === 0 && !isComplete && (
          <p className="text-gray-500">{t('jobs.waitingForLogs')}</p>
        )}
        {logs.map((log) => (
          <div key={log.id} className="flex gap-2">
            <span className="text-gray-500 shrink-0 text-xs mt-0.5">
              {new Date(log.createdAt).toLocaleTimeString()}
            </span>
            <span className={clsx('text-xs font-bold w-12 shrink-0', levelColors[log.level])}>
              [{log.level}]
            </span>
            <span className="text-gray-200 whitespace-pre-wrap break-all">{log.message}</span>
          </div>
        ))}
      </div>

      {/* Status */}
      {isComplete && (
        <div className={clsx(
          'text-sm font-medium',
          status === 'COMPLETED' ? 'text-green-600' : 'text-red-600',
        )}>
          {status === 'COMPLETED' ? t('jobs.completedSuccessfully') : t('jobs.failedWithError', { error: error || t('jobs.unknownError') })}
        </div>
      )}
    </div>
  );
}
