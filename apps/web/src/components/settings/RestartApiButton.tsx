import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Loader2, RefreshCw } from 'lucide-react';

export function RestartApiButton({ onRestart }: { onRestart?: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [countdown, setCountdown] = useState(0);

  const restartMutation = useMutation({
    mutationFn: () => api.post<{ success: boolean; message: string }>('/settings/restart-api'),
    onSuccess: (res) => {
      toast.success(res.message || t('settings.smtp.restarting'));
      onRestart?.();
      // Countdown before page refresh
      setCountdown(10);
      const interval = setInterval(() => {
        setCountdown((prev) => {
          if (prev <= 1) {
            clearInterval(interval);
            window.location.reload();
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <button
      onClick={() => restartMutation.mutate()}
      disabled={restartMutation.isPending || countdown > 0}
      className="flex items-center gap-1.5 rounded-lg bg-yellow-600 px-4 py-2 text-sm font-medium text-white hover:bg-yellow-700 disabled:opacity-50"
    >
      {restartMutation.isPending ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : countdown > 0 ? (
        <>{countdown}s...</>
      ) : (
        <>
          <RefreshCw className="w-4 h-4" />
          {t('settings.smtp.restartApi')}
        </>
      )}
    </button>
  );
}
