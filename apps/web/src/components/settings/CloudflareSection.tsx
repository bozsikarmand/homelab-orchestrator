import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { CheckCircle, Cloud, Unlink } from 'lucide-react';

export function CloudflareSection() {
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
      toast.success('Connected to Cloudflare');
    } catch (err: any) {
      toast.error(err.message || 'Failed to connect');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      await api.post('/cloudflare/disconnect');
      invalidateAll();
      toast.success('Disconnected from Cloudflare');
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
      toast.success(`Zone selected: ${zone.name}`);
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
      toast.success(`Tunnel selected: ${tunnel.name}`);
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
        Cloudflare
      </h2>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        Connect to manage tunnels, DNS records, and Access policies.
      </p>

      {!status?.connected ? (
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              API Token
            </label>
            <input
              type="password"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              placeholder="CF API token with Zone + Tunnel + Access permissions"
              className={inputClass}
            />
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Create a token in{' '}
              <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline">
                Cloudflare Dashboard
              </a>
              {' '}with Zone:Read, DNS:Edit, Tunnel:Edit, Access:Edit permissions.
            </p>
          </div>
          <button
            onClick={handleConnect}
            disabled={connecting || !apiToken.trim()}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {connecting ? 'Connecting...' : 'Connect'}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Connection info */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-green-500" />
              <span className="text-sm text-gray-700 dark:text-gray-300">
                Connected{status.accountName && <> to <strong>{status.accountName}</strong></>}
              </span>
            </div>
            <button
              onClick={handleDisconnect}
              className="flex items-center gap-1 text-xs text-red-600 hover:text-red-700"
            >
              <Unlink className="w-3 h-3" />
              Disconnect
            </button>
          </div>

          {/* Zone selector */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Zone (Domain)</label>
            <select
              value={status.zoneId || ''}
              onChange={(e) => handleSelectZone(e.target.value)}
              className={inputClass}
            >
              <option value="">Select a zone...</option>
              {zones?.map((z: any) => (
                <option key={z.id} value={z.id}>{z.name}</option>
              ))}
            </select>
          </div>

          {/* Tunnel selector */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Tunnel</label>
            <select
              value={status.tunnelId || ''}
              onChange={(e) => handleSelectTunnel(e.target.value)}
              className={inputClass}
            >
              <option value="">Select a tunnel...</option>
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
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Tunnel Ingress Rules</label>
              <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-200 dark:divide-gray-700 text-xs">
                {tunnelConfig.ingress.map((rule: any, i: number) => (
                  <div key={i} className="flex items-center justify-between px-3 py-2">
                    <span className="text-gray-900 dark:text-white font-mono">
                      {rule.hostname || <span className="text-gray-400 italic">catch-all</span>}
                    </span>
                    <span className="text-gray-500 dark:text-gray-400">{rule.service}</span>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                Ingress rules are automatically managed when deploying services.
              </p>
            </div>
          )}

          {/* Access Service Token */}
          {status.accessClientId && (
            <div className="flex items-center gap-2 text-sm">
              <CheckCircle className="w-4 h-4 text-green-500 shrink-0" />
              <span className="text-gray-700 dark:text-gray-300">
                Access token: <code className="text-xs bg-gray-100 dark:bg-gray-800 px-1 rounded">{status.accessClientId}</code>
              </span>
            </div>
          )}

          {/* Summary */}
          {status.zoneName && status.tunnelName && (
            <div className="rounded-lg bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 p-3 text-sm text-green-700 dark:text-green-400">
              Services deployed to <strong>*.{status.zoneName}</strong> route through tunnel <strong>{status.tunnelName}</strong>.
              {status.accessClientId && ' Access token configured for service auth.'}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
