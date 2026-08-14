import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

const CONSENT_KEY = 'homelab-cookie-consent';

export function useCookieConsent() {
  const [decision, setDecision] = useState<'accepted' | 'declined' | null>(null);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(CONSENT_KEY);
      if (stored === 'accepted' || stored === 'declined') {
        setDecision(stored);
      }
    } catch {
      // localStorage may be unavailable; ignore.
    }
  }, []);

  const choose = (value: 'accepted' | 'declined') => {
    try {
      localStorage.setItem(CONSENT_KEY, value);
    } catch {
      // ignore storage errors.
    }
    setDecision(value);
  };

  return { decision, accept: () => choose('accepted'), decline: () => choose('declined') };
}

export function CookieConsent() {
  const { t } = useTranslation();
  const { decision, accept, decline } = useCookieConsent();

  if (decision) return null;

  return (
    <div
      role="region"
      aria-label={t('cookieConsent.title')}
      className="fixed bottom-0 left-0 right-0 z-50 border-t border-gray-200 bg-white p-4 shadow-lg dark:border-gray-800 dark:bg-gray-950"
    >
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-4 sm:flex-row">
        <p className="text-sm text-gray-700 dark:text-gray-300">
          {t('cookieConsent.message')}{' '}
          <Link to="/privacy" className="text-brand-600 hover:text-brand-500 underline">
            {t('cookieConsent.privacyLink', { defaultValue: 'Learn more' })}
          </Link>
        </p>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={decline}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:text-gray-300 dark:hover:bg-gray-900"
          >
            {t('cookieConsent.decline')}
          </button>
          <button
            type="button"
            onClick={accept}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
          >
            {t('cookieConsent.accept')}
          </button>
        </div>
      </div>
    </div>
  );
}
