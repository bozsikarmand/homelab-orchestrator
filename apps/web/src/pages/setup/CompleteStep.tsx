import { useState } from 'react';
import { CheckCircle, Loader2, Server, Mail, UserCircle, ArrowRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSetup } from '../../lib/setup';

interface CompleteStepProps {
  onComplete: () => void;
}

export function CompleteStep({ onComplete }: CompleteStepProps) {
  const { t } = useTranslation();
  const { status, completeSetup } = useSetup();
  const [completing, setCompleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleComplete = async () => {
    setCompleting(true);
    setError(null);

    try {
      await completeSetup();
      onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete setup');
    }

    setCompleting(false);
  };

  const configuredItems = [
    {
      icon: Server,
      label: t('setup.summaryProvider'),
      configured: status?.providers.provider,
    },
    {
      icon: Mail,
      label: t('setup.summaryEmail'),
      configured: status?.providers.email,
      optional: true,
    },
    {
      icon: UserCircle,
      label: t('setup.summaryAdmin'),
      configured: status?.hasAdmin,
    },
  ];

  return (
    <div className="space-y-8">
      <div className="text-center">
        <div className="inline-flex items-center justify-center w-16 h-16 bg-green-100 dark:bg-green-900/30 rounded-full mb-4">
          <CheckCircle className="h-10 w-10 text-green-600 dark:text-green-400" />
        </div>
        <h2 className="text-2xl font-bold text-gray-900 dark:text-white">
          {t('setup.completeTitle')}
        </h2>
        <p className="mt-2 text-gray-600 dark:text-gray-400">{t('setup.completeDesc')}</p>
      </div>

      <div className="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg p-6">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
          {t('setup.configSummary')}
        </h3>
        <ul className="space-y-3">
          {configuredItems.map((item) => (
            <li key={item.label} className="flex items-center gap-3">
              <div
                className={`p-1.5 rounded-lg ${item.configured ? 'bg-accent-100 dark:bg-accent-900/30' : 'bg-gray-100 dark:bg-gray-800'}`}
              >
                <item.icon
                  className={`h-5 w-5 ${item.configured ? 'text-accent-600 dark:text-accent-400' : 'text-gray-400'}`}
                />
              </div>
              <span
                className={
                  item.configured
                    ? 'text-gray-900 dark:text-white'
                    : 'text-gray-500 dark:text-gray-400'
                }
              >
                {item.label}
              </span>
              {item.configured ? (
                <CheckCircle className="h-5 w-5 text-green-500 ml-auto" />
              ) : item.optional ? (
                <span className="text-sm text-gray-400 ml-auto">{t('setup.skipped')}</span>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      <div className="bg-accent-50 dark:bg-accent-900/20 border border-accent-200 dark:border-accent-800 rounded-lg p-6">
        <h3 className="text-lg font-semibold text-accent-900 dark:text-accent-200 mb-2">
          {t('setup.whatsNext')}
        </h3>
        <ul className="space-y-2 text-accent-800 dark:text-accent-300">
          <li className="flex items-start gap-2">
            <span className="font-medium">1.</span>
            {t('setup.next1')}
          </li>
          <li className="flex items-start gap-2">
            <span className="font-medium">2.</span>
            {t('setup.next2')}
          </li>
          <li className="flex items-start gap-2">
            <span className="font-medium">3.</span>
            {t('setup.next3')}
          </li>
          <li className="flex items-start gap-2">
            <span className="font-medium">4.</span>
            {t('setup.next4')}
          </li>
        </ul>
      </div>

      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="flex justify-center pt-4">
        <button
          onClick={handleComplete}
          disabled={completing}
          className="px-8 py-3 bg-accent-600 text-white rounded-lg font-medium hover:bg-accent-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2 text-lg"
        >
          {completing ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              {t('setup.finishing')}
            </>
          ) : (
            <>
              {t('setup.goToLogin')}
              <ArrowRight className="h-5 w-5" />
            </>
          )}
        </button>
      </div>
    </div>
  );
}
