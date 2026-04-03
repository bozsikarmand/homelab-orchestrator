import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../lib/theme';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { Sun, Moon, Monitor, Globe, Server, Plus, Trash2, CheckCircle, XCircle, Loader2, Pencil, Lock, RefreshCw, Cloud, Unlink } from 'lucide-react';
import clsx from 'clsx';

export default function Settings() {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const { currentOrg } = useAuth();

  const changeLanguage = (lng: string) => {
    i18n.changeLanguage(lng);
    localStorage.setItem('language', lng);
  };

  const themeOptions = [
    { value: 'light' as const, icon: Sun, label: t('settings.themeLight') },
    { value: 'dark' as const, icon: Moon, label: t('settings.themeDark') },
    { value: 'system' as const, icon: Monitor, label: t('settings.themeSystem') },
  ];

  const languages = [
    { code: 'en', label: 'English' },
    { code: 'hu', label: 'Magyar' },
  ];

  return (
    <div>
      <h1 className="mb-8 text-2xl font-bold text-gray-900 dark:text-white">{t('settings.title')}</h1>

      <div className="space-y-6 max-w-2xl">
        {/* Organization */}
        {currentOrg && (
          <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">{t('settings.general')}</h2>
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-gray-400">Organization</dt>
                <dd className="text-gray-900 dark:text-white font-medium">{currentOrg.name}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-gray-400">Slug</dt>
                <dd className="text-gray-900 dark:text-white font-mono">{currentOrg.slug}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-gray-400">Plan</dt>
                <dd className="text-gray-900 dark:text-white">{currentOrg.plan}</dd>
              </div>
            </dl>
          </div>
        )}

        {/* Network */}
        {currentOrg && <NetworkSection orgId={currentOrg.id} />}

        {/* Providers */}
        {currentOrg && <ProvidersSection orgId={currentOrg.id} />}

        {/* Secrets Backend */}
        <SecretsBackendSection />

        {/* Authentication */}
        <AuthSection />

        {/* Cloudflare */}
        <CloudflareSection />

        {/* Playit.gg */}
        <PlayitSection />

        {/* Theme */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">{t('settings.theme')}</h2>
          <div className="flex gap-3">
            {themeOptions.map(({ value, icon: Icon, label }) => (
              <button
                key={value}
                onClick={() => setTheme(value)}
                className={clsx(
                  'flex items-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium transition-colors',
                  theme === value
                    ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/30 text-brand-700 dark:text-brand-300'
                    : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800',
                )}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Language */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center gap-2">
            <Globe className="w-5 h-5" />
            {t('settings.language')}
          </h2>
          <div className="flex gap-3">
            {languages.map(({ code, label }) => (
              <button
                key={code}
                onClick={() => changeLanguage(code)}
                className={clsx(
                  'px-4 py-2 rounded-lg border text-sm font-medium transition-colors',
                  i18n.language === code
                    ? 'border-brand-500 bg-brand-50 dark:bg-brand-900/30 text-brand-700 dark:text-brand-300'
                    : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// Secrets Backend Section
// =============================================================================

function AuthSection() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ issuerUrl: '', clientId: 'homelab-orchestrator', realm: 'homelab' });
  const [saving, setSaving] = useState(false);

  const { data: authConfig } = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => api.get<{ configured: boolean; enabled: boolean; mode: string; issuerUrl?: string; clientId?: string; realm?: string }>('/settings/auth'),
  });

  // Pre-fill form from existing config
  useEffect(() => {
    if (authConfig?.issuerUrl) {
      setForm({ issuerUrl: authConfig.issuerUrl, clientId: authConfig.clientId || 'homelab-orchestrator', realm: authConfig.realm || 'homelab' });
    }
  }, [authConfig]);

  const enableKeycloak = async () => {
    setSaving(true);
    try {
      const res = await api.put<{ success: boolean; error?: string }>('/settings/auth', { ...form, enabled: true });
      if (res.success) {
        toast.success('Keycloak enabled — login page will now use OIDC');
        queryClient.invalidateQueries({ queryKey: ['auth-config'] });
      } else {
        toast.error(res.error || 'Failed to enable Keycloak');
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
      toast.success('Keycloak disabled — reverted to bootstrap auth');
      queryClient.invalidateQueries({ queryKey: ['auth-config'] });
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Authentication</h2>
        {authConfig?.enabled && (
          <span className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
            <CheckCircle className="w-4 h-4" /> Keycloak Active
          </span>
        )}
        {authConfig && !authConfig.enabled && authConfig.configured && (
          <span className="text-sm text-yellow-600 dark:text-yellow-400">Configured (disabled)</span>
        )}
        {authConfig && !authConfig.configured && (
          <span className="text-sm text-gray-500 dark:text-gray-400">Bootstrap Mode</span>
        )}
      </div>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        Switch from bootstrap JWT to Keycloak OIDC for production authentication.
        Deploy Keycloak first, then enable it here.
      </p>
      <div className="space-y-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Issuer URL</label>
          <input
            type="url"
            value={form.issuerUrl}
            onChange={(e) => setForm(f => ({ ...f, issuerUrl: e.target.value }))}
            placeholder="https://auth.example.com/realms/homelab"
            className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Client ID</label>
            <input
              type="text"
              value={form.clientId}
              onChange={(e) => setForm(f => ({ ...f, clientId: e.target.value }))}
              className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Realm</label>
            <input
              type="text"
              value={form.realm}
              onChange={(e) => setForm(f => ({ ...f, realm: e.target.value }))}
              className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          {!authConfig?.enabled ? (
            <button
              onClick={enableKeycloak}
              disabled={saving || !form.issuerUrl}
              className="px-4 py-2 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50"
            >
              {saving ? 'Connecting...' : 'Enable Keycloak'}
            </button>
          ) : (
            <button
              onClick={disableKeycloak}
              className="px-4 py-2 text-sm bg-red-600 text-white rounded-lg hover:bg-red-700"
            >
              Disable (Revert to Bootstrap)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function PlayitSection() {
  const toast = useToast();
  const [secretKey, setSecretKey] = useState('');
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(false);

  // Load current value
  const { data: currentConfig } = useQuery({
    queryKey: ['playit-config'],
    queryFn: () => api.get<{ value: string | null }>('/settings/config/playit.secretKey').catch(() => ({ value: null })),
  });

  const save = async () => {
    setLoading(true);
    try {
      await api.put('/settings', { 'playit.secretKey': secretKey });
      toast.success('Playit.gg secret key saved');
      setSaved(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setLoading(false);
    }
  };

  const configured = !!(currentConfig?.value || saved);

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Playit.gg</h2>
        {configured && (
          <span className="flex items-center gap-1 text-sm text-green-600 dark:text-green-400">
            <CheckCircle className="w-4 h-4" /> Configured
          </span>
        )}
      </div>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        Enables remote access to game servers without port forwarding.
        Get your secret key from <a href="https://playit.gg/account/setup/wizard/new-account/docker/docker-name" target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:text-brand-500 underline">playit.gg</a>.
      </p>
      <div className="flex gap-2">
        <input
          type="password"
          value={secretKey}
          onChange={(e) => { setSecretKey(e.target.value); setSaved(false); }}
          placeholder={configured ? '••••••••••••' : 'Paste secret key'}
          className="flex-1 px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
        />
        <button
          onClick={save}
          disabled={!secretKey || loading}
          className="px-4 py-2 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50"
        >
          {loading ? 'Saving...' : 'Save'}
        </button>
      </div>
    </div>
  );
}

function SecretsBackendSection() {
  const toast = useToast();
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [cfAccessClientId, setCfAccessClientId] = useState('');
  const [cfAccessClientSecret, setCfAccessClientSecret] = useState('');
  const [editing, setEditing] = useState(false);

  const { data: status, refetch } = useQuery({
    queryKey: ['secrets-backend'],
    queryFn: () => api.get<{
      configured: boolean;
      healthy: boolean;
      version?: string;
      url?: string;
      error?: string;
    }>('/settings/secrets'),
  });

  const saveMutation = useMutation({
    mutationFn: (data: { url: string; token: string; cfAccessClientId?: string; cfAccessClientSecret?: string }) =>
      api.put<{ success: boolean; version?: string; error?: string }>('/settings/secrets', data),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(`OpenBao connected (v${res.version})`);
        setEditing(false);
        setToken('');
        refetch();
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const autoDetectMutation = useMutation({
    mutationFn: () => api.post<{ success: boolean; version?: string; error?: string }>('/settings/secrets/auto-detect'),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(`OpenBao auto-detected (v${res.version})`);
        refetch();
      } else {
        toast.error(res.error || 'No running OpenBao service found');
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const inputClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:ring-1 focus:ring-brand-500';

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Lock className="w-5 h-5" />
          Secrets Backend
        </h2>
        <div className="flex items-center gap-2">
          {status?.configured && (
            <span className={clsx(
              'flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full',
              status.healthy
                ? 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                : 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300',
            )}>
              {status.healthy ? <CheckCircle className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              {status.healthy ? `OpenBao v${status.version}` : 'Disconnected'}
            </span>
          )}
          {!status?.configured && (
            <span className="text-xs text-gray-500 dark:text-gray-400">Local encryption only</span>
          )}
        </div>
      </div>

      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        When OpenBao is configured, all service passwords and secrets are stored centrally instead of in the local database.
        Deploy OpenBao first, then configure or auto-detect it here.
      </p>

      {!editing && status?.configured && (
        <div className="text-sm space-y-2">
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">URL</span>
            <span className="font-mono text-gray-900 dark:text-white">{status.url}</span>
          </div>
          <div className="flex justify-end gap-2 mt-3">
            <button
              onClick={() => { setUrl(status.url || ''); setEditing(true); }}
              className="text-xs text-brand-600 hover:text-brand-500"
            >
              Edit
            </button>
          </div>
        </div>
      )}

      {!editing && !status?.configured && (
        <div className="flex gap-3">
          <button
            onClick={() => autoDetectMutation.mutate()}
            disabled={autoDetectMutation.isPending}
            className="flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {autoDetectMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            Auto-detect from deployed OpenBao
          </button>
          <button
            onClick={() => setEditing(true)}
            className="rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            Configure manually
          </button>
        </div>
      )}

      {editing && (
        <div className="space-y-3 border-t border-gray-200 dark:border-gray-700 pt-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">OpenBao URL</label>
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
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Root Token</label>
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
              Cloudflare Access (optional)
            </summary>
            <div className="mt-2 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">CF Access Client ID</label>
                <input
                  type="text"
                  value={cfAccessClientId}
                  onChange={(e) => setCfAccessClientId(e.target.value)}
                  className={inputClass}
                  placeholder="xxxxxxxx.access"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">CF Access Client Secret</label>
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
              Cancel
            </button>
            <button
              onClick={() => saveMutation.mutate({
                url,
                token,
                ...(cfAccessClientId && cfAccessClientSecret ? { cfAccessClientId, cfAccessClientSecret } : {}),
              })}
              disabled={saveMutation.isPending || !url || !token}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? 'Connecting...' : 'Save & Test'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// =============================================================================
// Network Section (org-level domain, gateway, subnet)
// =============================================================================

function NetworkSection({ orgId }: { orgId: string }) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data: settings, isLoading } = useQuery({
    queryKey: ['org-settings', orgId],
    queryFn: () => api.get<Record<string, any>>(`/orgs/${orgId}/settings`),
  });

  const [domain, setDomain] = useState('');
  const [gateway, setGateway] = useState('');
  const [subnetMask, setSubnetMask] = useState('/24');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (settings && !loaded) {
      setDomain(settings.domain || '');
      setGateway(settings.defaultGateway || '');
      setSubnetMask(settings.subnetMask || '/24');
      setLoaded(true);
    }
  }, [settings, loaded]);

  const saveMutation = useMutation({
    mutationFn: () => api.put(`/orgs/${orgId}/settings`, {
      domain: domain || undefined,
      defaultGateway: gateway || undefined,
      subnetMask: subnetMask || '/24',
    }),
    onSuccess: () => {
      toast.success('Network settings saved');
      queryClient.invalidateQueries({ queryKey: ['org-settings', orgId] });
    },
    onError: (err: any) => toast.error(err.message),
  });

  const inputClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:ring-1 focus:ring-brand-500';

  if (isLoading) return null;

  const hasChanges = domain !== (settings?.domain || '') ||
    gateway !== (settings?.defaultGateway || '') ||
    subnetMask !== (settings?.subnetMask || '/24');

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-1 flex items-center gap-2">
        <Globe className="w-5 h-5" />
        Network
      </h2>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
        Default network settings for service deployments.
      </p>

      <div className="space-y-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Domain</label>
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder="e.g. example.com"
            className={inputClass}
          />
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            Used for Traefik routing, DNS records, and service URLs.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Default Gateway</label>
            <input
              type="text"
              value={gateway}
              onChange={(e) => setGateway(e.target.value)}
              placeholder="e.g. 192.168.1.1"
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Subnet</label>
            <select
              value={subnetMask}
              onChange={(e) => setSubnetMask(e.target.value)}
              className={inputClass}
            >
              <option value="/24">/24</option>
              <option value="/23">/23</option>
              <option value="/22">/22</option>
              <option value="/16">/16</option>
            </select>
          </div>
        </div>

        {hasChanges && (
          <div className="flex justify-end">
            <button
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? 'Saving...' : 'Save'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// =============================================================================
// Cloudflare Section
// =============================================================================

function CloudflareSection() {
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

// =============================================================================
// Providers Section
// =============================================================================

const PROVIDER_TYPES = ['PROXMOX', 'HETZNER', 'DIGITALOCEAN', 'AWS', 'BARE_METAL'] as const;

const PROVIDER_LABELS: Record<string, string> = {
  PROXMOX: 'Proxmox VE',
  HETZNER: 'Hetzner Cloud',
  DIGITALOCEAN: 'DigitalOcean',
  AWS: 'AWS EC2',
  BARE_METAL: 'Bare Metal (SSH)',
};

function ProvidersSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [providerType, setProviderType] = useState<string>('PROXMOX');
  const [name, setName] = useState('');
  const [credentials, setCredentials] = useState<Record<string, string>>({});

  const { data: providers = [] } = useQuery({
    queryKey: ['providers', orgId],
    queryFn: () => api.get<any[]>(`/providers/${orgId}`),
  });

  const createMutation = useMutation({
    mutationFn: (data: { orgId: string; type: string; name: string; credentials: Record<string, string> }) =>
      api.post('/providers', data),
    onSuccess: () => {
      toast.success(t('settings.providerCreated'));
      queryClient.invalidateQueries({ queryKey: ['providers'] });
      resetForm();
    },
    onError: (err) => toast.error(err.message),
  });

  const testMutation = useMutation({
    mutationFn: (providerId: string) =>
      api.post<{ success: boolean; message: string }>(`/providers/${orgId}/${providerId}/test`),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
      queryClient.invalidateQueries({ queryKey: ['providers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (providerId: string) => api.delete(`/providers/${orgId}/${providerId}`),
    onSuccess: () => {
      toast.success(t('settings.providerDeleted'));
      queryClient.invalidateQueries({ queryKey: ['providers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMutation = useMutation({
    mutationFn: (data: { providerId: string; name: string; credentials: Record<string, string> }) =>
      api.put(`/providers/${orgId}/${data.providerId}`, { name: data.name, credentials: data.credentials }),
    onSuccess: () => {
      toast.success(t('settings.providerUpdated'));
      queryClient.invalidateQueries({ queryKey: ['providers'] });
      resetForm();
    },
    onError: (err) => toast.error(err.message),
  });

  const resetForm = () => {
    setShowForm(false);
    setEditingId(null);
    setName('');
    setCredentials({});
    setProviderType('PROXMOX');
  };

  const startEdit = (p: any) => {
    setEditingId(p.id);
    setShowForm(true);
    setName(p.name);
    setProviderType(p.type);
    setCredentials(p.credentials || {});
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (editingId) {
      updateMutation.mutate({ providerId: editingId, name, credentials });
    } else {
      createMutation.mutate({ orgId, type: providerType, name, credentials });
    }
  };

  const updateCred = (key: string, value: any) => {
    setCredentials((prev) => ({ ...prev, [key]: value }));
  };

  const inputClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:ring-1 focus:ring-brand-500';

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Server className="w-5 h-5" />
          {t('settings.providers')}
        </h2>
        {!showForm && (
          <button
            onClick={() => setShowForm(true)}
            className="flex items-center gap-1.5 text-sm font-medium text-brand-600 hover:text-brand-500"
          >
            <Plus className="w-4 h-4" />
            {t('settings.addProvider')}
          </button>
        )}
      </div>

      {/* Provider list */}
      {providers.length === 0 && !showForm && (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('settings.noProviders')}</p>
      )}

      {providers.length > 0 && (
        <div className="space-y-3 mb-4">
          {providers.map((p: any) => (
            <div
              key={p.id}
              className="flex items-center justify-between rounded-lg border border-gray-200 dark:border-gray-700 p-3"
            >
              <div className="flex items-center gap-3">
                <div>
                  <div className="text-sm font-medium text-gray-900 dark:text-white">{p.name}</div>
                  <div className="text-xs text-gray-500 dark:text-gray-400">
                    {PROVIDER_LABELS[p.type] || p.type}
                    {p._count?.servers > 0 && ` — ${p._count.servers} server(s)`}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {p.status === 'CONNECTED' && <CheckCircle className="w-4 h-4 text-green-500" />}
                {p.status === 'ERROR' && <XCircle className="w-4 h-4 text-red-500" />}
                <button
                  onClick={() => testMutation.mutate(p.id)}
                  disabled={testMutation.isPending}
                  className="text-xs text-brand-600 hover:text-brand-500 disabled:opacity-50"
                >
                  {testMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t('settings.providerTestConnection')}
                </button>
                <button
                  onClick={() => startEdit(p)}
                  className="text-gray-400 hover:text-brand-500"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={() => deleteMutation.mutate(p.id)}
                  disabled={deleteMutation.isPending}
                  className="text-gray-400 hover:text-red-500 disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add/Edit provider form */}
      {showForm && (
        <form onSubmit={handleSubmit} className="space-y-4 border-t border-gray-200 dark:border-gray-700 pt-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerName')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
                placeholder="my-proxmox"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerType')}
              </label>
              <select
                value={providerType}
                onChange={(e) => {
                  setProviderType(e.target.value);
                  setCredentials({});
                }}
                className={inputClass}
                disabled={!!editingId}
              >
                {PROVIDER_TYPES.map((type) => (
                  <option key={type} value={type}>{PROVIDER_LABELS[type]}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Type-specific credential fields */}
          <CredentialFields
            type={providerType}
            credentials={credentials}
            onChange={updateCred}
            inputClass={inputClass}
          />

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={resetForm}
              className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending || updateMutation.isPending || !name}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {(createMutation.isPending || updateMutation.isPending)
                ? t('common.loading')
                : editingId ? t('common.save') : t('settings.addProvider')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function CredentialFields({
  type,
  credentials,
  onChange,
  inputClass,
}: {
  type: string;
  credentials: Record<string, any>;
  onChange: (key: string, value: any) => void;
  inputClass: string;
}) {
  const { t } = useTranslation();

  switch (type) {
    case 'PROXMOX':
      return (
        <>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerEndpoint')}
            </label>
            <input
              type="url"
              value={credentials.endpoint || ''}
              onChange={(e) => onChange('endpoint', e.target.value)}
              className={inputClass}
              placeholder="https://proxmox.local:8006"
              required
            />
            <label className="flex items-center gap-2 mt-2">
              <input
                type="checkbox"
                checked={credentials.insecureTls === true}
                onChange={(e) => onChange('insecureTls', e.target.checked)}
                className="rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm text-gray-600 dark:text-gray-400">
                {t('settings.skipTlsVerify', 'Skip TLS verification (self-signed certificates)')}
              </span>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Token ID
              </label>
              <input
                type="text"
                value={credentials.tokenId || ''}
                onChange={(e) => onChange('tokenId', e.target.value)}
                className={inputClass}
                placeholder="user@pam!tokenname"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Token Secret
              </label>
              <input
                type="password"
                value={credentials.tokenSecret || ''}
                onChange={(e) => onChange('tokenSecret', e.target.value)}
                className={inputClass}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                required
              />
            </div>
          </div>

          <div className="border-t border-gray-200 dark:border-gray-700 pt-4 mt-2">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">{t('settings.infraSettings')}</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Proxmox Node
                </label>
                <input
                  type="text"
                  value={credentials.defaultNode || ''}
                  onChange={(e) => onChange('defaultNode', e.target.value)}
                  className={inputClass}
                  placeholder="pve"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  SSH Jump Host
                </label>
                <input
                  type="text"
                  value={credentials.sshJumpHost || ''}
                  onChange={(e) => onChange('sshJumpHost', e.target.value)}
                  className={inputClass}
                  placeholder="root@proxmox.local"
                />
              </div>
            </div>

            <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mt-3 mb-2">{t('settings.hostSsh')}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mb-3">{t('settings.hostSshDesc')}</p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.providerUsername')}
                </label>
                <input
                  type="text"
                  value={credentials.sshUsername || 'root'}
                  onChange={(e) => onChange('sshUsername', e.target.value)}
                  className={inputClass}
                  placeholder="root"
                />
              </div>
            </div>
            <div className="mt-3">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerPrivateKey')}
              </label>
              <textarea
                value={credentials.sshPrivateKey || ''}
                onChange={(e) => onChange('sshPrivateKey', e.target.value)}
                className={inputClass + ' font-mono text-xs'}
                rows={4}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              />
            </div>
            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              {t('settings.sshKeysAutoGenerated')}
            </p>
          </div>
        </>
      );

    case 'HETZNER':
    case 'DIGITALOCEAN':
      return (
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('settings.providerApiToken')}
          </label>
          <input
            type="password"
            value={credentials.apiToken || ''}
            onChange={(e) => onChange('apiToken', e.target.value)}
            className={inputClass}
            required
          />
        </div>
      );

    case 'AWS':
      return (
        <>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerAccessKey')}
            </label>
            <input
              type="text"
              value={credentials.accessKeyId || ''}
              onChange={(e) => onChange('accessKeyId', e.target.value)}
              className={inputClass}
              placeholder="AKIA..."
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerSecretKey')}
            </label>
            <input
              type="password"
              value={credentials.secretAccessKey || ''}
              onChange={(e) => onChange('secretAccessKey', e.target.value)}
              className={inputClass}
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerRegion')}
            </label>
            <select
              value={credentials.region || 'eu-central-1'}
              onChange={(e) => onChange('region', e.target.value)}
              className={inputClass}
            >
              {AWS_REGIONS.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
          </div>
        </>
      );

    case 'BARE_METAL':
      return (
        <>
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerHost')}
              </label>
              <input
                type="text"
                value={credentials.host || ''}
                onChange={(e) => onChange('host', e.target.value)}
                className={inputClass}
                placeholder="192.168.1.100"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerPort')}
              </label>
              <input
                type="number"
                value={credentials.port || '22'}
                onChange={(e) => onChange('port', e.target.value)}
                className={inputClass}
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerUsername')}
            </label>
            <input
              type="text"
              value={credentials.username || ''}
              onChange={(e) => onChange('username', e.target.value)}
              className={inputClass}
              placeholder="root"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerPrivateKey')}
            </label>
            <textarea
              value={credentials.privateKey || ''}
              onChange={(e) => onChange('privateKey', e.target.value)}
              className={inputClass + ' font-mono text-xs'}
              rows={4}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerPassword')}
              <span className="ml-1 text-xs text-gray-400">(alt.)</span>
            </label>
            <input
              type="password"
              value={credentials.password || ''}
              onChange={(e) => onChange('password', e.target.value)}
              className={inputClass}
            />
          </div>
        </>
      );

    default:
      return null;
  }
}

const AWS_REGIONS = [
  { value: 'us-east-1', label: 'US East (N. Virginia)' },
  { value: 'us-east-2', label: 'US East (Ohio)' },
  { value: 'us-west-1', label: 'US West (N. California)' },
  { value: 'us-west-2', label: 'US West (Oregon)' },
  { value: 'eu-west-1', label: 'EU (Ireland)' },
  { value: 'eu-west-2', label: 'EU (London)' },
  { value: 'eu-west-3', label: 'EU (Paris)' },
  { value: 'eu-central-1', label: 'EU (Frankfurt)' },
  { value: 'eu-north-1', label: 'EU (Stockholm)' },
  { value: 'ap-southeast-1', label: 'Asia Pacific (Singapore)' },
  { value: 'ap-southeast-2', label: 'Asia Pacific (Sydney)' },
  { value: 'ap-northeast-1', label: 'Asia Pacific (Tokyo)' },
];
