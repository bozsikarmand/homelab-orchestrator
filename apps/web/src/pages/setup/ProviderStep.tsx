import { useState, useEffect } from 'react';
import { Server, Check, X, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSetup, type ProviderConfig } from '../../lib/setup';
import { api } from '../../lib/api';

interface ProviderStepProps {
  onNext: () => void;
  onBack: () => void;
}

const PROVIDER_TYPES = [
  { value: 'PROXMOX', label: 'Proxmox VE' },
  { value: 'HETZNER', label: 'Hetzner Cloud' },
  { value: 'DIGITALOCEAN', label: 'DigitalOcean' },
  { value: 'AWS', label: 'Amazon Web Services' },
  { value: 'BARE_METAL', label: 'Bare Metal (SSH)' },
] as const;

export function ProviderStep({ onNext, onBack }: ProviderStepProps) {
  const { t } = useTranslation();
  const { testProvider, saveProvider } = useSetup();

  const [config, setConfig] = useState<ProviderConfig>({
    type: 'PROXMOX',
    name: '',
    credentials: {},
  });
  // Load pre-fill data from environment (e.g. PVE_API_TOKEN set by migrate script)
  useEffect(() => {
    api.get<Record<string, any>>('/setup/prefill').then((data) => {
      if (data.provider) {
        setConfig(data.provider);
      }
    }).catch(() => {});
  }, []);

  const [rootPassword, setRootPassword] = useState('');
  const [generating, setGenerating] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<boolean | null>(null);
  const [testMessage, setTestMessage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [showInfra, setShowInfra] = useState(false);

  // Connection credentials that require re-testing when changed
  const connectionKeys = new Set(['endpoint', 'tokenId', 'tokenSecret', 'apiToken', 'accessKeyId', 'secretAccessKey', 'region', 'host', 'port', 'username', 'privateKey', 'insecureTls']);

  const updateCredential = (key: string, value: string | number | boolean) => {
    setConfig((prev) => ({
      ...prev,
      credentials: { ...prev.credentials, [key]: value },
    }));
    // Only reset test result when connection-critical fields change
    if (connectionKeys.has(key)) {
      setTestResult(null);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setError(null);
    setTestResult(null);

    try {
      const result = await testProvider(config);
      setTestResult(result.success);
      setTestMessage(result.message);
      if (result.success) setShowInfra(true);
      if (!result.success) {
        setError(result.message);
      }
      // Auto-fill defaultNode from test response (Proxmox returns node names)
      if (result.success && result.nodes?.length && !config.credentials.defaultNode) {
        setConfig((prev) => ({
          ...prev,
          credentials: { ...prev.credentials, defaultNode: result.nodes![0] },
        }));
      }
    } catch (err) {
      setTestResult(false);
      setError(err instanceof Error ? err.message : 'Connection test failed');
    }

    setTesting(false);
  };

  const handleSubmit = async () => {
    if (!testResult) {
      setError(t('setup.testFirst'));
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await saveProvider(config);
      onNext();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save provider');
    }

    setSaving(false);
  };

  const renderCredentialFields = () => {
    switch (config.type) {
      case 'PROXMOX':
        return (
          <>
            <div>
              <label htmlFor="endpoint" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerEndpoint')}
              </label>
              <input
                id="endpoint"
                type="url"
                value={(config.credentials.endpoint as string) || ''}
                onChange={(e) => updateCredential('endpoint', e.target.value)}
                placeholder="https://proxmox.local:8006"

                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
              <label className="flex items-center gap-2 mt-2">
                <input
                  type="checkbox"
                  checked={config.credentials.insecureTls === true}
                  onChange={(e) => updateCredential('insecureTls', e.target.checked)}
                  className="rounded border-gray-300 dark:border-gray-600 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-sm text-gray-600 dark:text-gray-400">
                  {t('settings.skipTlsVerify', 'Skip TLS verification (self-signed certificates)')}
                </span>
              </label>
            </div>
            <div>
              <label htmlFor="tokenId" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Token ID
              </label>
              <input
                id="tokenId"
                type="text"
                value={(config.credentials.tokenId as string) || ''}
                onChange={(e) => updateCredential('tokenId', e.target.value)}
                placeholder="user@pve!token-name"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </div>
            <div>
              <label htmlFor="tokenSecret" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                Token Secret
              </label>
              <input
                id="tokenSecret"
                type="password"
                value={(config.credentials.tokenSecret as string) || ''}
                onChange={(e) => updateCredential('tokenSecret', e.target.value)}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </div>
            <details className="text-sm">
              <summary className="cursor-pointer text-brand-600 dark:text-brand-400 hover:underline">
                No token yet? Generate one with root password
              </summary>
              <div className="mt-3 space-y-2">
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={rootPassword}
                    onChange={(e) => setRootPassword(e.target.value)}
                    placeholder="Proxmox root password"
                    className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!config.credentials.endpoint || !rootPassword) return;
                      setGenerating(true);
                      setError(null);
                      try {
                        const res = await api.post<{ tokenId: string; tokenSecret: string; defaultNode: string }>('/setup/provider/generate-token', {
                          endpoint: config.credentials.endpoint,
                          password: rootPassword,
                        });
                        updateCredential('tokenId', res.tokenId);
                        updateCredential('tokenSecret', res.tokenSecret);
                        if (res.defaultNode) updateCredential('defaultNode', res.defaultNode);
                        updateCredential('insecureTls', true);
                        setRootPassword('');
                      } catch (err: any) {
                        setError(err.message || 'Failed to generate token');
                      } finally {
                        setGenerating(false);
                      }
                    }}
                    disabled={generating || !config.credentials.endpoint || !rootPassword}
                    className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50 shrink-0"
                  >
                    {generating ? 'Generating...' : 'Generate'}
                  </button>
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  Creates a dedicated API token on Proxmox. The password is not stored.
                </p>
              </div>
            </details>

            {/* Infrastructure settings (shown after first successful test, persists across re-tests) */}
            {showInfra && (
              <>
                <div className="border-t border-gray-200 dark:border-gray-700 pt-4 mt-2">
                  <p className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
                    Infrastructure Settings
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="defaultNode" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      Proxmox Node
                    </label>
                    <input
                      id="defaultNode"
                      type="text"
                      value={(config.credentials.defaultNode as string) || ''}
                      onChange={(e) => updateCredential('defaultNode', e.target.value)}
                      placeholder="pve"
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="sshJumpHost" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      SSH Jump Host
                    </label>
                    <input
                      id="sshJumpHost"
                      type="text"
                      value={(config.credentials.sshJumpHost as string) || ''}
                      onChange={(e) => updateCredential('sshJumpHost', e.target.value)}
                      placeholder="root@192.168.1.100"
                      className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                    />
                  </div>
                </div>
                <p className="mt-3 text-xs text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-800 p-3 rounded-lg">
                  SSH keys are automatically managed — the orchestrator uses its own deploy key mounted at startup.
                </p>
              </>
            )}
          </>
        );

      case 'HETZNER':
      case 'DIGITALOCEAN':
        return (
          <div>
            <label htmlFor="apiToken" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('settings.providerApiToken')}
            </label>
            <input
              id="apiToken"
              type="password"
              value={(config.credentials.apiToken as string) || ''}
              onChange={(e) => updateCredential('apiToken', e.target.value)}
              placeholder="API token"
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
            />
          </div>
        );

      case 'AWS':
        return (
          <>
            <div>
              <label htmlFor="accessKeyId" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerAccessKey')}
              </label>
              <input
                id="accessKeyId"
                type="text"
                value={(config.credentials.accessKeyId as string) || ''}
                onChange={(e) => updateCredential('accessKeyId', e.target.value)}
                placeholder="AKIA..."
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </div>
            <div>
              <label htmlFor="secretAccessKey" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerSecretKey')}
              </label>
              <input
                id="secretAccessKey"
                type="password"
                value={(config.credentials.secretAccessKey as string) || ''}
                onChange={(e) => updateCredential('secretAccessKey', e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </div>
            <div>
              <label htmlFor="region" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerRegion')}
              </label>
              <select
                id="region"
                value={(config.credentials.region as string) || 'eu-central-1'}
                onChange={(e) => updateCredential('region', e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              >
                <option value="us-east-1">US East (N. Virginia)</option>
                <option value="us-west-2">US West (Oregon)</option>
                <option value="eu-west-1">EU (Ireland)</option>
                <option value="eu-central-1">EU (Frankfurt)</option>
                <option value="ap-southeast-1">Asia Pacific (Singapore)</option>
              </select>
            </div>
          </>
        );

      case 'BARE_METAL':
        return (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="host" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.providerHost')}
                </label>
                <input
                  id="host"
                  type="text"
                  value={(config.credentials.host as string) || ''}
                  onChange={(e) => updateCredential('host', e.target.value)}
                  placeholder="192.168.1.100"
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                />
              </div>
              <div>
                <label htmlFor="port" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('settings.providerPort')}
                </label>
                <input
                  id="port"
                  type="number"
                  value={(config.credentials.port as number) || 22}
                  onChange={(e) => updateCredential('port', parseInt(e.target.value) || 22)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
                />
              </div>
            </div>
            <div>
              <label htmlFor="username" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerUsername')}
              </label>
              <input
                id="username"
                type="text"
                value={(config.credentials.username as string) || ''}
                onChange={(e) => updateCredential('username', e.target.value)}
                placeholder="root"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
              />
            </div>
            <div>
              <label htmlFor="privateKey" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {t('settings.providerPrivateKey')}
              </label>
              <textarea
                id="privateKey"
                rows={4}
                value={(config.credentials.privateKey as string) || ''}
                onChange={(e) => updateCredential('privateKey', e.target.value)}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500 font-mono text-xs"
              />
            </div>
          </>
        );

      default:
        return null;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="p-2 bg-brand-100 dark:bg-brand-900/30 rounded-lg">
          <Server className="h-6 w-6 text-brand-600 dark:text-brand-400" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
            {t('setup.providerTitle')}
          </h2>
          <p className="text-gray-600 dark:text-gray-400">
            {t('setup.providerDesc')}
          </p>
        </div>
      </div>

      <div className="space-y-4">
        <div>
          <label htmlFor="providerName" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('settings.providerName')}
          </label>
          <input
            id="providerName"
            type="text"
            value={config.name}
            onChange={(e) => {
              setConfig((prev) => ({ ...prev, name: e.target.value }));
            }}
            placeholder="My Server"
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          />
        </div>

        <div>
          <label htmlFor="providerType" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {t('settings.providerType')}
          </label>
          <select
            id="providerType"
            value={config.type}
            onChange={(e) => {
              setConfig({ type: e.target.value, name: config.name, credentials: {} });
              setTestResult(null);
              setShowInfra(false);
            }}
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-brand-500 focus:border-brand-500"
          >
            {PROVIDER_TYPES.map((pt) => (
              <option key={pt.value} value={pt.value}>
                {pt.label}
              </option>
            ))}
          </select>
        </div>

        {renderCredentialFields()}
      </div>

      <div className="flex items-center gap-4">
        <button
          onClick={handleTest}
          disabled={testing || !config.name}
          className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
        >
          {testing ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('setup.testing')}
            </>
          ) : (
            t('settings.providerTestConnection')
          )}
        </button>

        {testResult === true && (
          <span className="flex items-center gap-1 text-green-600 dark:text-green-400">
            <Check className="h-5 w-5" />
            {testMessage}
          </span>
        )}

        {testResult === false && (
          <span className="flex items-center gap-1 text-red-600 dark:text-red-400">
            <X className="h-5 w-5" />
            {t('setup.connectionFailed')}
          </span>
        )}
      </div>

      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="flex justify-between pt-4 border-t border-gray-200 dark:border-gray-700">
        <button
          onClick={onBack}
          className="px-4 py-2 text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white"
        >
          {t('common.back')}
        </button>
        <button
          onClick={handleSubmit}
          disabled={!testResult || saving}
          className="px-6 py-2 bg-brand-600 text-white rounded-lg font-medium hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
        >
          {saving ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('common.saving')}
            </>
          ) : (
            t('common.next')
          )}
        </button>
      </div>
    </div>
  );
}
