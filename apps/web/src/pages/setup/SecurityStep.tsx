import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Shield, AlertTriangle, Key, Info, Cloud, CheckCircle } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

interface Props {
  onNext: () => void;
  onBack: () => void;
}

export function SecurityStep({ onNext, onBack }: Props) {
  useTranslation();
  const toast = useToast();

  const [cfApiToken, setCfApiToken] = useState('');
  const [cfConnected, setCfConnected] = useState(false);
  const [cfConnecting, setCfConnecting] = useState(false);
  const [cfEmail, setCfEmail] = useState('');
  const [cfAccessCreated, setCfAccessCreated] = useState(false);
  const [cfAccessCreating, setCfAccessCreating] = useState(false);
  const [globalSshKey, setGlobalSshKey] = useState('');
  const [saving, setSaving] = useState(false);

  const handleCfConnect = async () => {
    if (!cfApiToken.trim()) return;
    setCfConnecting(true);
    try {
      const res = await api.post<{ connected: boolean; email: string }>('/cloudflare/connect', { apiToken: cfApiToken });
      setCfConnected(true);
      setCfEmail(res.email);
      setCfApiToken('');
      toast.success('Connected to Cloudflare');
    } catch (err: any) {
      toast.error(err.message || 'Invalid token');
    } finally {
      setCfConnecting(false);
    }
  };

  const handleCreateAccessToken = async () => {
    setCfAccessCreating(true);
    try {
      await api.post('/cloudflare/access-tokens', { name: 'homelab-orchestrator' });
      setCfAccessCreated(true);
      toast.success('Access service token created and saved');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCfAccessCreating(false);
    }
  };

  const inputClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:ring-1 focus:ring-brand-500';

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.post('/setup/security', {
        globalSshKey: globalSshKey || undefined,
      });
      toast.success('Security settings saved');
      onNext();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="text-center">
        <Shield className="mx-auto h-12 w-12 text-brand-600 dark:text-brand-400" />
        <h2 className="mt-4 text-xl font-semibold text-gray-900 dark:text-white">Security Settings</h2>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          Optional security configurations. You can skip this and configure later in Settings.
        </p>
      </div>

      {/* Cloudflare API */}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-3">
        <h3 className="font-medium text-gray-900 dark:text-white flex items-center gap-2">
          <Cloud className="w-4 h-4" />
          Cloudflare Integration
        </h3>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          Connect to Cloudflare to manage tunnels, DNS records, and Access policies.
          You can configure this later in Settings.
        </p>
        {cfConnected ? (
          <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle className="w-4 h-4" />
            Connected as <strong>{cfEmail}</strong>
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              type="password"
              value={cfApiToken}
              onChange={(e) => setCfApiToken(e.target.value)}
              className={inputClass + ' flex-1'}
              placeholder="CF API token"
            />
            <button
              onClick={handleCfConnect}
              disabled={cfConnecting || !cfApiToken.trim()}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50 shrink-0"
            >
              {cfConnecting ? 'Connecting...' : 'Connect'}
            </button>
          </div>
        )}
      </div>

      {/* Cloudflare Access Service Token — only show if CF is connected */}
      {cfConnected && (
        <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-3">
          <h3 className="font-medium text-gray-900 dark:text-white flex items-center gap-2">
            <Key className="w-4 h-4" />
            Access Service Token
          </h3>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Machine-to-machine auth for services behind Cloudflare Access (e.g., OpenBao).
          </p>
          {cfAccessCreated ? (
            <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
              <CheckCircle className="w-4 h-4" />
              Service token created and saved automatically.
            </div>
          ) : (
            <button
              onClick={handleCreateAccessToken}
              disabled={cfAccessCreating}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {cfAccessCreating ? 'Creating...' : 'Create Access Token'}
            </button>
          )}
        </div>
      )}

      {/* Global SSH Key */}
      <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-3">
        <h3 className="font-medium text-gray-900 dark:text-white flex items-center gap-2">
          <Key className="w-4 h-4" />
          Global SSH Public Key
        </h3>

        <div className="flex items-start gap-2 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 px-3 py-2">
          <AlertTriangle className="w-4 h-4 text-yellow-600 dark:text-yellow-400 mt-0.5 shrink-0" />
          <p className="text-xs text-yellow-700 dark:text-yellow-300">
            Adding a global SSH key grants permanent access to <strong>all deployed VMs</strong>.
            This is convenient for debugging but reduces security — if the key is compromised,
            all VMs are exposed. Without this, VMs are only accessible via ephemeral keys during deployment.
          </p>
        </div>

        <div className="flex items-start gap-2 rounded-lg bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 px-3 py-2">
          <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 shrink-0" />
          <p className="text-xs text-blue-700 dark:text-blue-300">
            You can also add an SSH key per-service during deployment — that's the recommended approach for production.
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            SSH Public Key (optional)
          </label>
          <textarea
            value={globalSshKey}
            onChange={(e) => setGlobalSshKey(e.target.value)}
            className={inputClass}
            rows={2}
            placeholder="ssh-ed25519 AAAA... (leave empty for maximum security)"
          />
        </div>
      </div>

      {/* Actions */}
      <div className="flex justify-between">
        <button
          onClick={onBack}
          className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800"
        >
          Back
        </button>
        <div className="flex gap-3">
          <button
            onClick={onNext}
            className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800"
          >
            Skip
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="rounded-lg bg-brand-600 px-6 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {saving ? 'Saving...' : 'Save & Continue'}
          </button>
        </div>
      </div>
    </div>
  );
}
