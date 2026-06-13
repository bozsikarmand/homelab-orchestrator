import { useTranslation } from 'react-i18next';
import { useTheme } from '../lib/theme';
import { useAuth } from '../lib/auth';
import { LANGUAGES } from '../lib/i18n';
import { Sun, Moon, Monitor, Globe } from 'lucide-react';
import clsx from 'clsx';
import { AuthSection } from '../components/settings/AuthSection';
import { PasswordSection } from '../components/settings/PasswordSection';
import { PlayitSection } from '../components/settings/PlayitSection';
import { SecretsBackendSection } from '../components/settings/SecretsBackendSection';
import { SecretsRotationSection } from '../components/settings/SecretsRotationSection';
import { PlatformSecretsSection } from '../components/settings/PlatformSecretsSection';
import { NetworkSection } from '../components/settings/NetworkSection';
import { CloudflareSection } from '../components/settings/CloudflareSection';
import { ProvidersSection } from '../components/settings/ProvidersSection';
import { SmtpSection } from '../components/settings/SmtpSection';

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
                <dt className="text-gray-500 dark:text-gray-400">{t('common.organization')}</dt>
                <dd className="text-gray-900 dark:text-white font-medium">{currentOrg.name}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-gray-400">{t('common.slug')}</dt>
                <dd className="text-gray-900 dark:text-white font-mono">{currentOrg.slug}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-gray-500 dark:text-gray-400">{t('common.plan')}</dt>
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

        {/* Secret Rotation */}
        <SecretsRotationSection />

        {/* Platform Secrets */}
        <PlatformSecretsSection />

        {/* Authentication */}
        <AuthSection />

        {/* Password */}
        <PasswordSection />

        {/* Cloudflare */}
        <CloudflareSection />

        {/* SMTP / Email */}
        <SmtpSection />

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
          <div>
            <select
              value={i18n.language}
              onChange={(e) => changeLanguage(e.target.value)}
              className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            >
              {LANGUAGES.map(({ code, label }) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
