import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { CheckCircle } from 'lucide-react';

export function PlayitSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [secretKey, setSecretKey] = useState('');
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  // Load current value
  const { data: currentConfig } = useQuery({
    queryKey: ['playit-config'],
    queryFn: () =>
      api
        .get<{ value: string | null }>('/settings/config/playit.secretKey')
        .catch(() => ({ value: null })),
  });

  const save = async () => {
    setLoading(true);
    try {
      await api.put('/settings', { 'playit.secretKey': secretKey });
      toast.success(t('settings.playit.saved'));
      setSaved(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  const configured = !!(currentConfig?.value || saved);

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          {t('settings.playit.title')}
        </h2>
        {configured && (
          <span className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
            <CheckCircle className="w-4 h-4" /> {t('settings.playit.configured')}
          </span>
        )}
      </div>
      <p className="text-sm text-zinc-500 dark:text-zinc-500 mb-4">
        {t('settings.playit.description')} {t('settings.playit.getKey')}{' '}
        <a
          href="https://playit.gg/account/setup/wizard/new-account/docker/docker-name"
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent-600 hover:text-accent-500 underline"
        >
          playit.gg
        </a>
        .
      </p>
      <div className="flex gap-2">
        <input
          type="password"
          value={secretKey}
          onChange={(e) => {
            setSecretKey(e.target.value);
            setSaved(false);
          }}
          placeholder={
            configured
              ? t('settings.playit.placeholderConfigured')
              : t('settings.playit.placeholderNew')
          }
          className="flex-1 px-3 py-2 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
        />
        <button
          onClick={save}
          disabled={!secretKey || loading}
          className="px-4 py-2 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
        >
          {loading ? t('common.saving') : t('common.save')}
        </button>
      </div>
    </div>
  );
}
