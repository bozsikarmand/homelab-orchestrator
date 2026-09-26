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
  const { t } = useTranslation();
  const toast = useToast();

  const [cfApiToken, setCfApiToken] = useState('');
  const [cfConnected, setCfConnected] = useState(false);
  const [cfConnecting, setCfConnecting] = useState(false);
  const [cfAccountName, setCfAccountName] = useState('');
  const [globalSshKey, setGlobalSshKey] = useState('');
  const [saving, setSaving] = useState(false);

  const handleCfConnect = async () => {
    if (!cfApiToken.trim()) return;
    setCfConnecting(true);
    try {
      const res = await api.post<{ connected: boolean; accountName: string }>(
        '/setup/cloudflare/connect',
        { apiToken: cfApiToken }
      );
      setCfConnected(true);
      setCfAccountName(res.accountName || '');
      setCfApiToken('');
      toast.success(t('setup.security.cfConnected'));
    } catch (err: any) {
      toast.error(err.message || t('settings.cloudflare.failedToConnect'));
    } finally {
      setCfConnecting(false);
    }
  };

  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500';

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.post('/setup/security', {
        globalSshKey: globalSshKey || undefined,
      });
      toast.success(t('setup.security.securitySaved'));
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
        <Shield className="mx-auto h-12 w-12 text-accent-600 dark:text-accent-400" />
        <h2 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-white">
          {t('setup.security.title')}
        </h2>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          {t('setup.security.description')}
        </p>
      </div>

      {/* Cloudflare API */}
      <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-4 space-y-3">
        <h3 className="font-medium text-zinc-900 dark:text-white flex items-center gap-2">
          <Cloud className="w-4 h-4" />
          {t('setup.security.cfIntegration')}
        </h3>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          {t('setup.security.cfDescription')}
        </p>
        {cfConnected ? (
          <div className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle className="w-4 h-4" />
            {cfAccountName
              ? t('settings.cloudflare.connectedTo', {
                  name: cfAccountName.replace(/'s Account$/i, ''),
                })
              : t('settings.cloudflare.connectedNoName')}
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              type="password"
              value={cfApiToken}
              onChange={(e) => setCfApiToken(e.target.value)}
              className={inputClass + ' flex-1'}
              placeholder={t('settings.cloudflare.apiTokenPlaceholder')}
            />
            <button
              onClick={handleCfConnect}
              disabled={cfConnecting || !cfApiToken.trim()}
              className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50 shrink-0"
            >
              {cfConnecting ? t('setup.security.cfConnecting') : t('setup.security.cfConnect')}
            </button>
          </div>
        )}
      </div>

      {/* Global SSH Key */}
      <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-4 space-y-3">
        <h3 className="font-medium text-zinc-900 dark:text-white flex items-center gap-2">
          <Key className="w-4 h-4" />
          {t('setup.security.globalSshKey')}
        </h3>

        <div className="flex items-start gap-2 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 px-3 py-2">
          <AlertTriangle className="w-4 h-4 text-yellow-600 dark:text-yellow-400 mt-0.5 shrink-0" />
          <p className="text-xs text-yellow-700 dark:text-yellow-300">
            {t('setup.security.sshWarning')}
          </p>
        </div>

        <div className="flex items-start gap-2 rounded-lg bg-accent-50 dark:bg-accent-900/20 border border-accent-200 dark:border-accent-800 px-3 py-2">
          <Info className="w-4 h-4 text-accent-600 dark:text-accent-400 mt-0.5 shrink-0" />
          <p className="text-xs text-accent-700 dark:text-accent-300">
            {t('setup.security.sshRecommendation')}
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            {t('setup.security.sshLabel')}
          </label>
          <textarea
            value={globalSshKey}
            onChange={(e) => setGlobalSshKey(e.target.value)}
            className={inputClass}
            rows={2}
            placeholder={t('setup.security.sshPlaceholder')}
          />
        </div>
      </div>

      {/* Actions */}
      <div className="flex justify-between">
        <button
          onClick={onBack}
          className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-white"
        >
          {t('common.back')}
        </button>
        <div className="flex gap-3">
          <button
            onClick={onNext}
            className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-white"
          >
            {t('setup.skip')}
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="rounded-lg bg-accent-500 px-6 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
          >
            {saving ? t('common.saving') : t('setup.security.saveAndContinue')}
          </button>
        </div>
      </div>
    </div>
  );
}
