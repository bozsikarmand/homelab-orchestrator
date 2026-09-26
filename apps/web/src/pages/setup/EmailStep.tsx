import { useState } from 'react';
import { Mail, Check, X, Loader2, SkipForward } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSetup, type SmtpConfig } from '../../lib/setup';

interface EmailStepProps {
  onNext: () => void;
  onBack: () => void;
}

export function EmailStep({ onNext, onBack }: EmailStepProps) {
  const { t } = useTranslation();
  const { testEmail, saveEmail } = useSetup();

  const [config, setConfig] = useState<SmtpConfig>({
    host: '',
    port: 587,
    user: '',
    password: '',
    from: '',
    secure: false,
  });

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [testResult, setTestResult] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleTest = async () => {
    setTesting(true);
    setError(null);
    setTestResult(null);

    try {
      const result = await testEmail(config);
      setTestResult(result.success);
      if (!result.success) {
        setError(result.error || 'Connection test failed');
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
      await saveEmail(config);
      onNext();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration');
    }

    setSaving(false);
  };

  const handleSkip = async () => {
    setSkipping(true);
    setError(null);

    try {
      await saveEmail(null);
      onNext();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to skip step');
    }

    setSkipping(false);
  };

  const isValid = config.host && config.port && config.from;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="p-2 bg-green-100 dark:bg-green-900/30 rounded-lg">
          <Mail className="h-6 w-6 text-green-600 dark:text-green-400" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
            {t('setup.emailTitle')}
          </h2>
          <p className="text-gray-600 dark:text-gray-400">{t('setup.emailDesc')}</p>
        </div>
      </div>

      <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-4">
        <p className="text-sm text-yellow-800 dark:text-yellow-300">
          {t('setup.emailOptionalNote')}
        </p>
      </div>

      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="host"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              {t('setup.smtpHost')}
            </label>
            <input
              id="host"
              type="text"
              value={config.host}
              onChange={(e) => {
                setConfig({ ...config, host: e.target.value });
                setTestResult(null);
              }}
              placeholder="smtp.example.com"
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-accent-500 focus:border-accent-500"
            />
          </div>
          <div>
            <label
              htmlFor="port"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              {t('setup.smtpPort')}
            </label>
            <input
              id="port"
              type="number"
              value={config.port}
              onChange={(e) => {
                setConfig({ ...config, port: parseInt(e.target.value) || 587 });
                setTestResult(null);
              }}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-accent-500 focus:border-accent-500"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="user"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
          >
            {t('setup.smtpUser')}
          </label>
          <input
            id="user"
            type="text"
            value={config.user}
            onChange={(e) => {
              setConfig({ ...config, user: e.target.value });
              setTestResult(null);
            }}
            placeholder="your-email@example.com"
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-accent-500 focus:border-accent-500"
          />
        </div>

        <div>
          <label
            htmlFor="smtpPassword"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
          >
            {t('settings.providerPassword')}
          </label>
          <input
            id="smtpPassword"
            type="password"
            value={config.password}
            onChange={(e) => {
              setConfig({ ...config, password: e.target.value });
              setTestResult(null);
            }}
            placeholder={t('setup.emailPasswordPlaceholder')}
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-accent-500 focus:border-accent-500"
          />
        </div>

        <div>
          <label
            htmlFor="from"
            className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
          >
            {t('setup.smtpFrom')}
          </label>
          <input
            id="from"
            type="email"
            value={config.from}
            onChange={(e) => {
              setConfig({ ...config, from: e.target.value });
              setTestResult(null);
            }}
            placeholder="noreply@example.com"
            className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-accent-500 focus:border-accent-500"
          />
        </div>

        <div className="flex items-center gap-2">
          <input
            id="secure"
            type="checkbox"
            checked={config.secure}
            onChange={(e) => {
              setConfig({ ...config, secure: e.target.checked });
              setTestResult(null);
            }}
            className="h-4 w-4 text-accent-600 focus:ring-accent-500 border-gray-300 dark:border-gray-600 rounded"
          />
          <label htmlFor="secure" className="text-sm text-gray-700 dark:text-gray-300">
            {t('setup.useSsl')}
          </label>
        </div>
      </div>

      <div className="flex items-center gap-4">
        <button
          onClick={handleTest}
          disabled={testing || !isValid}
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
            {t('setup.connectionSuccess')}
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
        <div className="flex gap-3">
          <button
            onClick={handleSkip}
            disabled={skipping}
            className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 flex items-center gap-2"
          >
            {skipping ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {t('setup.skipping')}
              </>
            ) : (
              <>
                <SkipForward className="h-4 w-4" />
                {t('setup.skip')}
              </>
            )}
          </button>
          <button
            onClick={handleSubmit}
            disabled={!testResult || saving}
            className="px-6 py-2 bg-accent-600 text-white rounded-lg font-medium hover:bg-accent-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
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
    </div>
  );
}
