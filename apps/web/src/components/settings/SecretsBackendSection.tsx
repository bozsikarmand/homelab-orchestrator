import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { CheckCircle, XCircle, Loader2, Lock, RefreshCw } from 'lucide-react';
import clsx from 'clsx';

export function SecretsBackendSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [cfAccessClientId, setCfAccessClientId] = useState('');
  const [cfAccessClientSecret, setCfAccessClientSecret] = useState('');
  const [editing, setEditing] = useState(false);

  const { data: status, refetch } = useQuery({
    queryKey: ['secrets-backend'],
    queryFn: () =>
      api.get<{
        configured: boolean;
        healthy: boolean;
        version?: string;
        url?: string;
        error?: string;
      }>('/settings/secrets'),
  });

  const saveMutation = useMutation({
    mutationFn: (data: {
      url: string;
      token: string;
      cfAccessClientId?: string;
      cfAccessClientSecret?: string;
    }) =>
      api.put<{ success: boolean; version?: string; error?: string }>('/settings/secrets', data),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(t('settings.secrets.connected', { version: res.version }));
        setEditing(false);
        setToken('');
        refetch();
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const autoDetectMutation = useMutation({
    mutationFn: () =>
      api.post<{ success: boolean; version?: string; error?: string }>(
        '/settings/secrets/auto-detect'
      ),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(t('settings.secrets.autoDetected', { version: res.version }));
        refetch();
      } else {
        toast.error(res.error || t('settings.secrets.noOpenBaoFound'));
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const inputClass =
    'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500';

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Lock className="w-5 h-5" />
          {t('settings.secrets.title')}
        </h2>
        <div className="flex items-center gap-2">
          {status?.configured && (
            <span
              className={clsx(
                'flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full',
                status.healthy
                  ? 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                  : 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300'
              )}
            >
              {status.healthy ? (
                <CheckCircle className="w-3.5 h-3.5" />
              ) : (
                <XCircle className="w-3.5 h-3.5" />
              )}
              {status.healthy ? `OpenBao v${status.version}` : t('settings.secrets.disconnected')}
            </span>
          )}
          {!status?.configured && (
            <span className="text-xs text-gray-500 dark:text-gray-400">
              {t('settings.secrets.localOnly')}
            </span>
          )}
        </div>
      </div>

      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        {t('settings.secrets.description')}
      </p>

      {!editing && status?.configured && (
        <div className="text-sm space-y-2">
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('settings.secrets.url')}</span>
            <span className="font-mono text-gray-900 dark:text-white">{status.url}</span>
          </div>
          <div className="flex justify-end gap-2 mt-3">
            <button
              onClick={() => {
                setUrl(status.url || '');
                setEditing(true);
              }}
              className="text-xs text-accent-600 hover:text-accent-500"
            >
              {t('settings.secrets.edit')}
            </button>
          </div>
        </div>
      )}

      {!editing && !status?.configured && (
        <div className="flex gap-3">
          <button
            onClick={() => autoDetectMutation.mutate()}
            disabled={autoDetectMutation.isPending}
            className="flex items-center gap-1.5 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {autoDetectMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4" />
            )}
            {t('settings.secrets.autoDetect')}
          </button>
          <button
            onClick={() => setEditing(true)}
            className="rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            {t('settings.secrets.configureManually')}
          </button>
        </div>
      )}

      {editing && (
        <div className="space-y-3 border-t border-gray-200 dark:border-gray-700 pt-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.secrets.openBaoUrl')}
            </label>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className={inputClass}
              placeholder="http://10.0.0.20:8200"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.secrets.rootToken')}
            </label>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className={inputClass}
              placeholder="hvs.xxxxxxxxxxxxx"
              required
            />
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300">
              {t('settings.secrets.cfAccessOptional')}
            </summary>
            <div className="mt-2 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.secrets.cfAccessClientId')}
                </label>
                <input
                  type="text"
                  value={cfAccessClientId}
                  onChange={(e) => setCfAccessClientId(e.target.value)}
                  className={inputClass}
                  placeholder="xxxxxxxx.access"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.secrets.cfAccessClientSecret')}
                </label>
                <input
                  type="password"
                  value={cfAccessClientSecret}
                  onChange={(e) => setCfAccessClientSecret(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </details>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() =>
                saveMutation.mutate({
                  url,
                  token,
                  ...(cfAccessClientId && cfAccessClientSecret
                    ? { cfAccessClientId, cfAccessClientSecret }
                    : {}),
                })
              }
              disabled={saveMutation.isPending || !url || !token}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {saveMutation.isPending
                ? t('settings.secrets.connecting')
                : t('settings.secrets.saveAndTest')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
