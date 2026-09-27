import { Fragment, memo, useMemo, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { useJobLogs } from '../hooks/useJobLogs';
import clsx from 'clsx';

const levelColors: Record<string, string> = {
  DEBUG: 'text-zinc-500',
  INFO: 'text-zinc-600 dark:text-zinc-300',
  WARN: 'text-yellow-600 dark:text-yellow-400',
  ERROR: 'text-red-600 dark:text-red-400',
};

// Map bash ANSI SGR codes (the ones we emit from install scripts) to Tailwind classes.
// Format we receive: ESC[<n>m or ESC[<n>;<n>m. ESC = \u001b = octal \033.
// eslint-disable-next-line no-control-regex
const ANSI_REGEX = /\u001b\[((?:\d+;?)*)m/g;
const ANSI_TO_TW: Record<string, string> = {
  '0;30': 'text-zinc-700',
  '0;31': 'text-red-500',
  '0;32': 'text-green-500',
  '0;33': 'text-yellow-500',
  '0;34': 'text-blue-400',
  '0;35': 'text-fuchsia-500',
  '0;36': 'text-cyan-400',
  '0;37': 'text-zinc-200',
  '1;30': 'text-zinc-500 font-bold',
  '1;31': 'text-red-400 font-bold',
  '1;32': 'text-green-400 font-bold',
  '1;33': 'text-yellow-400 font-bold',
  '1;34': 'text-blue-300 font-bold',
  '1;35': 'text-fuchsia-400 font-bold',
  '1;36': 'text-cyan-300 font-bold',
  '1;37': 'text-white font-bold',
  '1': 'font-bold',
};

function renderAnsi(text: string): ReactNode {
  // Quick exit if no escape codes — most lines don't have them.
  if (!text.includes('\u001b[')) return text;

  const parts: ReactNode[] = [];
  let lastIdx = 0;
  let currentClass = '';
  let key = 0;
  let m: RegExpExecArray | null;
  ANSI_REGEX.lastIndex = 0;

  while ((m = ANSI_REGEX.exec(text)) !== null) {
    if (m.index > lastIdx) {
      const seg = text.slice(lastIdx, m.index);
      parts.push(
        currentClass ? (
          <span key={key++} className={currentClass}>
            {seg}
          </span>
        ) : (
          <Fragment key={key++}>{seg}</Fragment>
        )
      );
    }
    const code = m[1] || '';
    currentClass = code === '0' || code === '' ? '' : ANSI_TO_TW[code] || '';
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) {
    const seg = text.slice(lastIdx);
    parts.push(
      currentClass ? (
        <span key={key++} className={currentClass}>
          {seg}
        </span>
      ) : (
        <Fragment key={key++}>{seg}</Fragment>
      )
    );
  }
  return parts;
}

// Per-row component, memoised on (id, message). New incoming logs do NOT
// cause already-rendered rows to re-parse their ANSI / re-format the
// timestamp — the bottleneck that made scrolling stutter when thousands
// of lines streamed in during a long install.
type LogRow = {
  id: string;
  level: string;
  message: string;
  createdAt: string | Date;
};

const Row = memo(
  function Row({ log }: { log: LogRow }) {
    const time = useMemo(() => new Date(log.createdAt).toLocaleTimeString(), [log.createdAt]);
    const rendered = useMemo(() => renderAnsi(log.message), [log.message]);
    return (
      <div className="flex gap-2">
        <span className="text-zinc-500 shrink-0 text-xs mt-0.5">{time}</span>
        <span className={clsx('text-xs font-bold w-12 shrink-0', levelColors[log.level])}>
          [{log.level}]
        </span>
        <span className="text-zinc-200 whitespace-pre-wrap break-all">{rendered}</span>
      </div>
    );
  },
  (a, b) => a.log.id === b.log.id && a.log.message === b.log.message
);

export function JobLogs({ jobId }: { jobId: string | null }) {
  const { t } = useTranslation();
  const { logs, status, progress, isComplete, error } = useJobLogs(jobId);
  // Virtuoso handle so we can ask it to follow the bottom on each update.
  // We pass `followOutput="auto"` which auto-scrolls only when the user is
  // already near the bottom — exactly the UX we want: scroll up to read /
  // copy and the view stops chasing new lines, scroll back to bottom and
  // streaming resumes.
  const virtuosoRef = useRef<VirtuosoHandle>(null);

  if (!jobId) return null;

  const handleDownload = () => {
    const text = logs
      .map((log) => {
        const time = new Date(log.createdAt).toLocaleString('sv-SE');
        return `${time} [${log.level}] ${log.message}`;
      })
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `job-${jobId}.log`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-2">
      {/* Progress bar */}
      {!isComplete && (
        <div className="w-full bg-zinc-200 dark:bg-zinc-700 rounded-full h-2">
          <div
            className="bg-accent-500 h-2 rounded-full transition-colors duration-150"
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {/* Log toolbar */}
      {logs.length > 0 && (
        <div className="flex justify-end">
          <button
            onClick={handleDownload}
            className="text-sm text-accent-600 hover:text-accent-700 dark:text-accent-400 dark:hover:text-accent-300 font-medium"
          >
            {t('jobs.downloadLogs')}
          </button>
        </div>
      )}

      {/* Log output */}
      <div className="bg-zinc-900 rounded-lg p-4 font-mono text-sm">
        {logs.length === 0 && !isComplete ? (
          <p className="text-zinc-500">{t('jobs.waitingForLogs')}</p>
        ) : (
          <Virtuoso
            ref={virtuosoRef}
            style={{ height: 384 }}
            data={logs}
            followOutput="auto"
            itemContent={(_index, log) => <Row log={log} />}
            computeItemKey={(_index, log) => log.id}
            increaseViewportBy={{ top: 200, bottom: 600 }}
          />
        )}
      </div>

      {/* Status */}
      {isComplete && (
        <div
          className={clsx(
            'text-sm font-medium',
            status === 'COMPLETED' ? 'text-green-600' : 'text-red-600'
          )}
        >
          {status === 'COMPLETED'
            ? t('jobs.completedSuccessfully')
            : t('jobs.failedWithError', { error: error || t('jobs.unknownError') })}
        </div>
      )}
    </div>
  );
}
