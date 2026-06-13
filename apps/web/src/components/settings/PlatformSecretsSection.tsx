import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Key, RefreshCw, Loader2, AlertTriangle, Shield } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { useAuth } from '../../lib/auth';
import { RestartApiButton } from './RestartApiButton';
import { Modal } from '../ui/Modal';

interface PlatformSecret {
  key: string;
  name: string;
  description: string;
  restartRequired: boolean;
  configured: boolean;
  currentPrefix: string | null;
}

export function PlatformSecretsSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [selected, setSelected] = useState<PlatformSecret | null>(null);
  const [newValue, setNewValue] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['platform-secrets'],
    queryFn: () => api.get<{ secrets: PlatformSecret[] }>('/settings/platform-secrets'),
    enabled: !!user?.isPlatformAdmin,
  });

  const rotateMutation = useMutation({
    mutationFn: ({ key, value }: { key: string; value?: string }) =>
      api.post<{ success: boolean; key: string; newPrefix: string; restartRequired: boolean; message: string }>(
        `/settings/platform-secrets/${encodeURIComponent(key)}/rotate`,
        { newValue: value },
      ),
    onSuccess: (res) => {
      toast.success(res.message);
      setSelected(null);
      setNewValue('');
      queryClient.invalidateQueries({ queryKey: ['platform-secrets'] });
    },
    onError: (err: any) => toast.error(err.message),
  });

  if (!user?.isPlatformAdmin) {
    return null;
  }

  const secrets = data?.secrets ?? [];

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Shield className="w-5 h-5" />
          {t('settings.platformSecretsTitle', { defaultValue: 'Platform secrets' })}
        </h2>
        <RestartApiButton />
      </div>

      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        {t('settings.platformSecretsDescription', {
          defaultValue:
            'Rotate bootstrap secrets stored in .env. Most changes require an API container restart to take effect.',
        })}
      </p>

      {isLoading ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('common.loading')}</p>
      ) : secrets.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('settings.noPlatformSecrets', { defaultValue: 'No platform secrets found.' })}
        </p>
      ) : (
        <div className="space-y-3">
          {secrets.map((secret) => (
            <div
              key={secret.key}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-gray-200 dark:border-gray-800 p-4"
            >
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <Key className="w-4 h-4 text-gray-400" />
                  <h3 className="text-sm font-medium text-gray-900 dark:text-white">{secret.name}</h3>
                  {!secret.configured && (
                    <span className="text-xs rounded-full bg-red-100 text-red-700 px-2 py-0.5 dark:bg-red-900/30 dark:text-red-300">
                      {t('settings.notConfigured', { defaultValue: 'Not configured' })}
                    </span>
                  )}
                  {secret.restartRequired && (
                    <span className="text-xs rounded-full bg-yellow-100 text-yellow-700 px-2 py-0.5 dark:bg-yellow-900/30 dark:text-yellow-300">
                      {t('settings.restartRequired', { defaultValue: 'Restart required' })}
                    </span>
                  )}
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">{secret.description}</p>
                {secret.currentPrefix && (
                  <p className="text-xs text-gray-400 dark:text-gray-500 mt-1 font-mono">
                    {t('settings.currentValue', { defaultValue: 'Current' })}: {secret.currentPrefix}
                  </p>
                )}
              </div>
              <button
                onClick={() => {
                  setSelected(secret);
                  setNewValue('');
                }}
                disabled={rotateMutation.isPending}
                className="flex items-center justify-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`w-4 h-4 ${rotateMutation.isPending ? 'animate-spin' : ''}`} />
                {t('settings.rotate', { defaultValue: 'Rotate' })}
              </button>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={!!selected}
        onClose={() => {
          if (rotateMutation.isPending) return;
          setSelected(null);
          setNewValue('');
        }}
        title={
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-yellow-600" />
            <span>
              {t('settings.rotateSecret', { defaultValue: 'Rotate secret' })}: {selected?.name}
            </span>
          </div>
        }
        maxWidth="md"
        footer={
          <>
            <button
              onClick={() => {
                setSelected(null);
                setNewValue('');
              }}
              disabled={rotateMutation.isPending}
              className="rounded-lg border border-gray-300 dark:border-gray-700 px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => selected && rotateMutation.mutate({ key: selected.key, value: newValue || undefined })}
              disabled={rotateMutation.isPending}
              className="flex items-center gap-1.5 rounded-lg bg-purple-600 px-4 py-2 text-sm text-white hover:bg-purple-700 disabled:opacity-50"
            >
              {rotateMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              {t('settings.rotate', { defaultValue: 'Rotate' })}
            </button>
          </>
        }
      >
        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
          {selected?.restartRequired
            ? t('settings.rotateSecretRestartWarning', {
                defaultValue:
                  'After rotation you must restart the API container for the new value to take effect.',
              })
            : t('settings.rotateSecretWarning', {
                defaultValue: 'This will overwrite the existing value in .env.',
              })}
        </p>

        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
          {t('settings.newValue', { defaultValue: 'New value (leave empty to auto-generate)' })}
        </label>
        <input
          type="text"
          value={newValue}
          onChange={(e) => setNewValue(e.target.value)}
          placeholder={t('settings.newValuePlaceholder', { defaultValue: 'Auto-generate secure value' })}
          className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white font-mono"
        />
      </Modal>
    </div>
  );
}
