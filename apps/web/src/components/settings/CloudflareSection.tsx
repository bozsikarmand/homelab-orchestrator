import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { CheckCircle, Cloud, Unlink } from 'lucide-react';

export function CloudflareSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [apiToken, setApiToken] = useState('');
  const [connecting, setConnecting] = useState(false);

  const { data: status, isLoading } = useQuery({
    queryKey: ['cf-status'],
    queryFn: () => api.get<Record<string, any>>('/cloudflare/status'),
  });

  const { data: zones } = useQuery({
    queryKey: ['cf-zones'],
    queryFn: () => api.get<any[]>('/cloudflare/zones'),
    enabled: !!status?.connected,
  });

  const { data: tunnels } = useQuery({
    queryKey: ['cf-tunnels'],
    queryFn: () => api.get<any[]>('/cloudflare/tunnels'),
    enabled: !!status?.connected && !!status?.accountId,
  });

  const { data: tunnelConfig } = useQuery({
    queryKey: ['cf-tunnel-config'],
    queryFn: () => api.get<{ ingress: any[] }>('/cloudflare/tunnel-config'),
    enabled: !!status?.connected && !!status?.tunnelId,
  });

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['cf-status'] });
    queryClient.invalidateQueries({ queryKey: ['cf-zones'] });
    queryClient.invalidateQueries({ queryKey: ['cf-tunnels'] });
    queryClient.invalidateQueries({ queryKey: ['cf-tunnel-config'] });
    queryClient.invalidateQueries({ queryKey: ['cf-access-tokens'] });
  };

  const handleConnect = async () => {
    if (!apiToken.trim()) return;
    setConnecting(true);
    try {
      await api.post('/cloudflare/connect', { apiToken });
      setApiToken('');
      invalidateAll();
      toast.success(t('settings.cloudflare.connected'));
    } catch (err: any) {
      toast.error(err.message || t('settings.cloudflare.failedToConnect'));
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await api.post('/cloudflare/disconnect');
      invalidateAll();
      toast.success(t('settings.cloudflare.disconnected'));
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const handleSelectZone = async (zoneId: string) => {
    const zone = zones?.find((z: any) => z.id === zoneId);
    if (!zone) return;
    try {
      await api.post('/cloudflare/zones/select', { zoneId: zone.id, zoneName: zone.name });
      invalidateAll();
      toast.success(t('settings.cloudflare.zoneSelected', { name: zone.name }));
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const handleSelectTunnel = async (tunnelId: string) => {
    const tunnel = tunnels?.find((t: any) => t.id === tunnelId);
    if (!tunnel) return;
    try {
      await api.post('/cloudflare/tunnels/select', { tunnelId: tunnel.id, tunnelName: tunnel.name });
      invalidateAll();
      toast.success(t('settings.cloudflare.tunnelSelected', { name: tunnel.name }));
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const inputClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:ring-1 focus:ring-brand-500';

  if (isLoading) return null;

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-1 flex items-center gap-2">
        <Cloud className="w-5 h-5" />
        {t('settings.cloudflare.title')}
      </h2>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        {t('settings.cloudflare.description')}
      </p>

      {!status?.connected ? (
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.cloudflare.apiToken')}
            </label>
            <input
              type="password"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              placeholder={t('settings.cloudflare.apiTokenPlaceholder')}
              className={inputClass}
            />
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {t('settings.cloudflare.apiTokenHelp')}{' '}
              <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline">
                {t('settings.cloudflare.apiTokenHelpLink')}
              </a>
              {' '}{t('settings.cloudflare.apiTokenPermissions')}
            </p>
          </div>
          <button
            onClick={handleConnect}
            disabled={connecting || !apiToken.trim()}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {connecting ? t('settings.cloudflare.connecting') : t('settings.cloudflare.connect')}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Connection info */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-green-500" />
              <span className="text-sm text-gray-700 dark:text-gray-300">
                {status.accountName ? t('settings.cloudflare.connectedTo', { name: status.accountName.replace(/'s Account$/i, '') }) : t('settings.cloudflare.connectedNoName')}
              </span>
            </div>
            <button
              onClick={handleDisconnect}
              className="flex items-center gap-1 text-xs text-red-600 hover:text-red-700"
            >
              <Unlink className="w-3 h-3" />
              {t('settings.cloudflare.disconnect')}
            </button>
          </div>

          {/* Zone selector */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.cloudflare.zoneLabel')}</label>
            <select
              value={status.zoneId || ''}
              onChange={(e) => handleSelectZone(e.target.value)}
              className={inputClass}
            >
              <option value="">{t('settings.cloudflare.zonePlaceholder')}</option>
              {zones?.map((z: any) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </select>
          </div>

          {/* Tunnel selector */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.cloudflare.tunnelLabel')}</label>
            <select
              value={status.tunnelId || ''}
              onChange={(e) => handleSelectTunnel(e.target.value)}
              className={inputClass}
            >
              <option value="">{t('settings.cloudflare.tunnelPlaceholder')}</option>
              {tunnels?.map((t: any) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.status})
                </option>
              ))}
            </select>
          </div>

          {/* Tunnel ingress rules */}
          {tunnelConfig?.ingress && tunnelConfig.ingress.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.cloudflare.ingressRules')}</label>
              <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-200 dark:divide-gray-700 text-xs">
                {tunnelConfig.ingress.map((rule: any, i: number) => (
                  <div key={i} className="flex items-center justify-between px-3 py-2">
                    <span className="text-gray-900 dark:text-white font-mono">
                      {rule.hostname || <span className="text-gray-400 italic">{t('settings.cloudflare.catchAll')}</span>}
                    </span>
                    <span className="text-gray-500 dark:text-gray-400">{rule.service}</span>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {t('settings.cloudflare.ingressManaged')}
              </p>
            </div>
          )}

          {/* Access Service Token */}
          {status.accessClientId && (
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle className="w-4 h-4 text-green-500 shrink-0" />
              <span className="text-gray-700 dark:text-gray-300">
                {t('settings.cloudflare.accessToken')} <code className="text-xs bg-gray-100 dark:bg-gray-800 px-1 rounded">{status.accessClientId}</code>
              </span>
            </div>
          )}

          {/* Summary */}
          {status.zoneName && status.tunnelName && (
            <div className="rounded-lg bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 p-3 text-sm text-green-700 dark:text-green-400">
              <span dangerouslySetInnerHTML={{ __html: t('settings.cloudflare.routeSummary', { zone: status.zoneName, tunnel: status.tunnelName }) }} />
              {status.accessClientId && t('settings.cloudflare.accessConfigured')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
