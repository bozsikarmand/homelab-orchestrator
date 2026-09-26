import { Server, Mail, Database } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface WelcomeStepProps {
  onNext: () => void;
}

export function WelcomeStep({ onNext }: WelcomeStepProps) {
  const { t } = useTranslation();

  return (
    <div className="space-y-8">
      <div className="text-center">
        <h1 className="text-3xl font-bold text-gray-900 dark:text-white">
          {t('setup.welcomeTitle')}
        </h1>
        <p className="mt-3 text-lg text-gray-600 dark:text-gray-400">{t('setup.welcomeDesc')}</p>
      </div>

      <div className="bg-accent-50 dark:bg-accent-900/20 border border-accent-200 dark:border-accent-800 rounded-lg p-6">
        <h2 className="text-lg font-semibold text-accent-900 dark:text-accent-200 mb-4">
          {t('setup.beforeYouBegin')}
        </h2>
        <p className="text-accent-800 dark:text-accent-300 mb-4">{t('setup.haveReady')}</p>
        <ul className="space-y-3">
          <li className="flex items-start gap-3">
            <Server className="h-5 w-5 text-accent-600 dark:text-accent-400 mt-0.5 flex-shrink-0" />
            <div>
              <span className="font-medium text-accent-900 dark:text-accent-200">
                {t('setup.providerAccess')}
              </span>
              <p className="text-sm text-accent-700 dark:text-accent-400">
                {t('setup.providerAccessDesc')}
              </p>
            </div>
          </li>
          <li className="flex items-start gap-3">
            <Mail className="h-5 w-5 text-accent-600 dark:text-accent-400 mt-0.5 flex-shrink-0" />
            <div>
              <span className="font-medium text-accent-900 dark:text-accent-200">
                {t('setup.emailOptional')}
              </span>
              <p className="text-sm text-accent-700 dark:text-accent-400">
                {t('setup.emailOptionalDesc')}
              </p>
            </div>
          </li>
          <li className="flex items-start gap-3">
            <Database className="h-5 w-5 text-accent-600 dark:text-accent-400 mt-0.5 flex-shrink-0" />
            <div>
              <span className="font-medium text-accent-900 dark:text-accent-200">
                {t('setup.adminAccount')}
              </span>
              <p className="text-sm text-accent-700 dark:text-accent-400">
                {t('setup.adminAccountDesc')}
              </p>
            </div>
          </li>
        </ul>
      </div>

      <div className="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg p-6">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
          {t('setup.whatYouCanDo')}
        </h2>
        <ul className="space-y-2 text-gray-700 dark:text-gray-300">
          <li className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-green-500 rounded-full" />
            {t('setup.capability1')}
          </li>
          <li className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-green-500 rounded-full" />
            {t('setup.capability2')}
          </li>
          <li className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-green-500 rounded-full" />
            {t('setup.capability3')}
          </li>
          <li className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-green-500 rounded-full" />
            {t('setup.capability4')}
          </li>
          <li className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 bg-green-500 rounded-full" />
            {t('setup.capability5')}
          </li>
        </ul>
      </div>

      <div className="flex justify-end pt-4">
        <button
          onClick={onNext}
          className="px-6 py-2 bg-accent-600 text-white rounded-lg font-medium hover:bg-accent-700 transition-colors"
        >
          {t('setup.getStarted')}
        </button>
      </div>
    </div>
  );
}
