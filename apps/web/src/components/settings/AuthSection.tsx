import { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { CheckCircle } from 'lucide-react';

export function AuthSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    issuerUrl: '',
    clientId: 'homelab-orchestrator',
    realm: 'homelab',
  });
  const [saving, setSaving] = useState(false);

  const { data: authConfig } = useQuery({
    queryKey: ['auth-config'],
    queryFn: () =>
      api.get<{
        configured: boolean;
        enabled: boolean;
        mode: string;
        issuerUrl?: string;
        clientId?: string;
        realm?: string;
      }>('/settings/auth'),
  });

  // Pre-fill form from existing config
  useEffect(() => {
    if (authConfig?.issuerUrl) {
      setForm({
        issuerUrl: authConfig.issuerUrl,
        clientId: authConfig.clientId || 'homelab-orchestrator',
        realm: authConfig.realm || 'homelab',
      });
    }
  }, [authConfig]);

  const enableKeycloak = async () => {
    setSaving(true);
    try {
      const res = await api.put<{ success: boolean; error?: string }>('/settings/auth', {
        ...form,
        enabled: true,
      });
      if (res.success) {
        toast.success(t('settings.auth.keycloakEnabled'));
        queryClient.invalidateQueries({ queryKey: ['auth-config'] });
      } else {
        toast.error(res.error || t('settings.auth.keycloakEnableFailed'));
      }
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const disableKeycloak = async () => {
    try {
      await api.del('/settings/auth');
      toast.success(t('settings.auth.keycloakDisabled'));
      queryClient.invalidateQueries({ queryKey: ['auth-config'] });
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('settings.auth.title')}
        </h2>
        {authConfig?.enabled && (
          <span className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
            <CheckCircle className="w-4 h-4" /> {t('settings.auth.keycloakActive')}
          </span>
        )}
        {authConfig && !authConfig.enabled && authConfig.configured && (
          <span className="text-sm text-yellow-600 dark:text-yellow-400">
            {t('settings.auth.configuredDisabled')}
          </span>
        )}
        {authConfig && !authConfig.configured && (
          <span className="text-sm text-gray-500 dark:text-gray-400">
            {t('settings.auth.bootstrapMode')}
          </span>
        )}
      </div>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        {t('settings.auth.description')}
      </p>
      <div className="space-y-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('settings.auth.issuerUrl')}
          </label>
          <input
            type="url"
            value={form.issuerUrl}
            onChange={(e) => setForm((f) => ({ ...f, issuerUrl: e.target.value }))}
            placeholder="https://auth.example.com/realms/homelab"
            className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.auth.clientId')}
            </label>
            <input
              type="text"
              value={form.clientId}
              onChange={(e) => setForm((f) => ({ ...f, clientId: e.target.value }))}
              className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.auth.realm')}
            </label>
            <input
              type="text"
              value={form.realm}
              onChange={(e) => setForm((f) => ({ ...f, realm: e.target.value }))}
              className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          {!authConfig?.enabled ? (
            <button
              onClick={enableKeycloak}
              disabled={saving || !form.issuerUrl}
              className="px-4 py-2 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
            >
              {saving ? t('settings.auth.connectingKeycloak') : t('settings.auth.enableKeycloak')}
            </button>
          ) : (
            <button
              onClick={disableKeycloak}
              className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700"
            >
              {t('settings.auth.disableKeycloak')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
