import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

const CONSENT_KEY = 'homelab-cookie-consent-v2';
const LEGACY_CONSENT_KEY = 'homelab-cookie-consent';
const CONSENT_VERSION = '1';

export interface ConsentRecord {
  version: string;
  timestamp: string;
  essential: boolean;
  analytics: boolean;
  marketing: boolean;
}

function createRecord(essential: boolean, analytics: boolean, marketing: boolean): ConsentRecord {
  return {
    version: CONSENT_VERSION,
    timestamp: new Date().toISOString(),
    essential,
    analytics,
    marketing,
  };
}

function readLegacyConsent(): ConsentRecord | null {
  try {
    const legacy = localStorage.getItem(LEGACY_CONSENT_KEY);
    if (legacy === 'accepted') {
      return createRecord(true, true, true);
    }
    if (legacy === 'declined') {
      return createRecord(true, false, false);
    }
  } catch {
    // localStorage may be unavailable; ignore.
  }
  return null;
}

function readConsent(): ConsentRecord | null {
  try {
    const stored = localStorage.getItem(CONSENT_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as Partial<ConsentRecord>;
      if (parsed.version && parsed.timestamp) {
        return createRecord(
          parsed.essential ?? true,
          parsed.analytics ?? false,
          parsed.marketing ?? false
        );
      }
    }
  } catch {
    // ignore parse/storage errors.
  }
  const legacy = readLegacyConsent();
  if (legacy) {
    saveConsent(legacy);
  }
  return legacy;
}

function saveConsent(record: ConsentRecord): void {
  try {
    localStorage.setItem(CONSENT_KEY, JSON.stringify(record));
    localStorage.removeItem(LEGACY_CONSENT_KEY);
  } catch {
    // ignore storage errors.
  }
}

export function useCookieConsent() {
  const [consent, setConsent] = useState<ConsentRecord | null>(null);

  useEffect(() => {
    setConsent(readConsent());
  }, []);

  const update = (record: ConsentRecord) => {
    saveConsent(record);
    setConsent(record);
  };

  return {
    consent,
    acceptAll: () => update(createRecord(true, true, true)),
    declineAll: () => update(createRecord(true, false, false)),
    updateCategories: (categories: { analytics: boolean; marketing: boolean }) =>
      update(createRecord(true, categories.analytics, categories.marketing)),
  };
}

export function CookieConsent() {
  const { t } = useTranslation();
  const { consent, acceptAll, declineAll, updateCategories } = useCookieConsent();
  const [showPreferences, setShowPreferences] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [marketing, setMarketing] = useState(false);

  if (consent) return null;

  return (
    <div
      role="region"
      aria-label={t('cookieConsent.title')}
      className="fixed bottom-0 left-0 right-0 z-50 border-t border-gray-200 bg-white p-4 shadow-lg dark:border-gray-800 dark:bg-gray-950"
    >
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 sm:flex-row">
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {t('cookieConsent.message')}{' '}
          <Link to="/privacy" className="text-accent-600 hover:text-accent-500 underline">
            {t('cookieConsent.privacyLink', { defaultValue: 'Learn more' })}
          </Link>
        </p>
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setShowPreferences((s) => !s)}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-900"
          >
            {t('cookieConsent.manage', { defaultValue: 'Manage preferences' })}
          </button>
          <button
            type="button"
            onClick={declineAll}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-900"
          >
            {t('cookieConsent.decline')}
          </button>
          <button
            type="button"
            onClick={acceptAll}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
          >
            {t('cookieConsent.accept')}
          </button>
        </div>
      </div>

      {showPreferences && (
        <fieldset className="mx-auto mt-4 max-w-7xl rounded-lg border border-gray-200 p-4 dark:border-gray-800">
          <legend className="text-sm font-medium text-gray-900 dark:text-gray-100">
            {t('cookieConsent.preferencesTitle', { defaultValue: 'Cookie preferences' })}
          </legend>
          <div className="mt-2 space-y-3">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked
                disabled
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-accent-600"
              />
              <div>
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  {t('cookieConsent.essentialLabel', { defaultValue: 'Essential' })}
                </p>
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  {t('cookieConsent.essentialDescription', {
                    defaultValue: 'Required for login, language, and theme.',
                  })}
                </p>
              </div>
            </label>
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={analytics}
                onChange={(e) => setAnalytics(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-accent-600"
              />
              <div>
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  {t('cookieConsent.analyticsLabel', { defaultValue: 'Analytics' })}
                </p>
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  {t('cookieConsent.analyticsDescription', {
                    defaultValue: 'Helps us improve the platform.',
                  })}
                </p>
              </div>
            </label>
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={marketing}
                onChange={(e) => setMarketing(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-gray-300 text-accent-600"
              />
              <div>
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  {t('cookieConsent.marketingLabel', { defaultValue: 'Marketing' })}
                </p>
                <p className="text-xs text-gray-600 dark:text-gray-400">
                  {t('cookieConsent.marketingDescription', {
                    defaultValue: 'Used for relevant updates and offers.',
                  })}
                </p>
              </div>
            </label>
          </div>
          <button
            type="button"
            onClick={() => updateCategories({ analytics, marketing })}
            className="mt-4 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
          >
            {t('cookieConsent.savePreferences', { defaultValue: 'Save preferences' })}
          </button>
        </fieldset>
      )}
    </div>
  );
}
