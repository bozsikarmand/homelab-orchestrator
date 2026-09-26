import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  CheckCircle,
  Link,
  XCircle,
  PlayCircle,
  PauseCircle,
  MinusCircle,
  Shield,
  Rocket,
  Loader2,
  Clock,
} from 'lucide-react';

const statusColors: Record<string, string> = {
  // Server
  PENDING: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  CONNECTING: 'bg-accent-100 text-accent-700 dark:bg-accent-900/40 dark:text-accent-300',
  CONNECTED: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
  HARDENING: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/40 dark:text-yellow-300',
  READY: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  ERROR: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  // Service
  DEPLOYING: 'bg-accent-100 text-accent-700 dark:bg-accent-900/40 dark:text-accent-300',
  RUNNING: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  STOPPED: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  DESTROYING: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  // Job
  COMPLETED: 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300',
  FAILED: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
  CANCELLED: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
};

const pulsingStatuses = new Set(['CONNECTING', 'HARDENING', 'DEPLOYING', 'DESTROYING', 'RUNNING']);

const statusIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  PENDING: Clock,
  CONNECTING: Loader2,
  CONNECTED: Link,
  HARDENING: Shield,
  READY: CheckCircle,
  ERROR: XCircle,
  DEPLOYING: Rocket,
  RUNNING: PlayCircle,
  STOPPED: PauseCircle,
  DESTROYING: XCircle,
  COMPLETED: CheckCircle,
  FAILED: XCircle,
  CANCELLED: MinusCircle,
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const { t } = useTranslation();
  const Icon = statusIcons[status];

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium',
        statusColors[status] || 'bg-zinc-100 text-zinc-700',
        className
      )}
      title={t(`status.${status}Description`, t(`status.${status}`, status))}
    >
      {pulsingStatuses.has(status) && !Icon && (
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-current opacity-75" />
          <span className="relative inline-flex rounded-full h-2 w-2 bg-current" />
        </span>
      )}
      {Icon && (
        <Icon className={clsx('h-3.5 w-3.5', pulsingStatuses.has(status) && 'animate-spin')} />
      )}
      {t(`status.${status}`, status)}
    </span>
  );
}
