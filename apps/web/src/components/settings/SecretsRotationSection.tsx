import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Key, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

interface RotationTarget {
  id: string;
  name: string;
  type: string;
  kvPath?: string;
  kvKey?: string;
  affectedServices: Array<{ id: string; name: string; ipAddress: string | null }>;
}

export function SecretsRotationSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [playitValue, setPlayitValue] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['rotation-targets'],
    queryFn: () => api.get<{ targets: RotationTarget[] }>('/settings/secrets/rotation-targets'),
  });

  const rotateMutation = useMutation({
    mutationFn: ({ target, newValue }: { target: string; newValue?: string }) =>
      api.post('/settings/secrets/rotate', { target, newValue }),
    onSuccess: () => {
      toast.success(t('settings.rotationStarted'));
      setPlayitValue('');
      queryClient.invalidateQueries({ queryKey: ['rotation-targets'] });
    },
    onError: (err: any) => toast.error(err.message),
  });

  const targets = data?.targets ?? [];
  const playitTarget = targets.find((t) => t.id === 'playit-global');

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Key className="w-5 h-5" />
          {t('settings.rotationTitle', { defaultValue: 'Secret rotation' })}
        </h2>
        <button
          onClick={() => rotateMutation.mutate({ target: 'all', newValue: playitValue })}
          disabled={rotateMutation.isPending || (playitTarget && !playitValue)}
          className="flex items-center gap-1 rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${rotateMutation.isPending ? 'animate-spin' : ''}`} />
          {t('settings.rotateAll', { defaultValue: 'Rotate all' })}
        </button>
      </div>

      {isLoading ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('common.loading')}</p>
      ) : targets.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('settings.noRotationTargets', { defaultValue: 'No rotatable secrets found.' })}
        </p>
      ) : (
        <div className="space-y-4">
          {targets.map((target) => (
            <div
              key={target.id}
              className="flex flex-col gap-3 rounded-lg border border-gray-200 dark:border-gray-800 p-4"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-medium text-gray-900 dark:text-white">{target.name}</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {target.type === 'kv-secret'
                      ? t('settings.rotationKvPath', { path: target.kvPath, key: target.kvKey, defaultValue: `KV: ${target.kvPath}/${target.kvKey}` })
                      : t('settings.rotationOpenBaoRoot', { defaultValue: 'OpenBao root token' })}
                  </p>
                </div>
                <button
                  onClick={() => rotateMutation.mutate({ target: target.id, newValue: target.id === 'playit-global' ? playitValue : undefined })}
                  disabled={rotateMutation.isPending || (target.id === 'playit-global' && !playitValue)}
                  className="rounded-lg bg-purple-600 px-3 py-1.5 text-sm text-white hover:bg-purple-700 disabled:opacity-50"
                >
                  {t('settings.rotate', { defaultValue: 'Rotate' })}
                </button>
              </div>
              {target.id === 'playit-global' && (
                <div>
                  <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">
                    {t('settings.playitNewSecret', { defaultValue: 'New playit.gg secret' })}
                  </label>
                  <input
                    type="text"
                    value={playitValue}
                    onChange={(e) => setPlayitValue(e.target.value)}
                    placeholder={t('settings.playitNewSecretPlaceholder', { defaultValue: 'Paste the new secret key from playit.gg' })}
                    className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
                  />
                </div>
              )}
              {target.affectedServices.length > 0 && (
                <div className="text-xs text-gray-500 dark:text-gray-400">
                  {t('settings.affectedServices', { defaultValue: 'Affected services:' })}
                  {' '}
                  {target.affectedServices.map((s) => s.name).join(', ')}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
