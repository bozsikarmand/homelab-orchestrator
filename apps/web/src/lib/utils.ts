import type { TFunction } from 'i18next';

export function formatDistanceToNow(date: Date, t?: TFunction): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSecs = Math.floor(diffMs / 1000);
  const diffMins = Math.floor(diffSecs / 60);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);

  if (t) {
    if (diffDays > 0) return t('common.timeAgo.daysAgo', { count: diffDays });
    if (diffHours > 0) return t('common.timeAgo.hoursAgo', { count: diffHours });
    if (diffMins > 0) return t('common.timeAgo.minutesAgo', { count: diffMins });
    return t('common.timeAgo.justNow');
  }

  if (diffDays > 0) return `${diffDays}d ago`;
  if (diffHours > 0) return `${diffHours}h ago`;
  if (diffMins > 0) return `${diffMins}m ago`;
  return 'just now';
}
