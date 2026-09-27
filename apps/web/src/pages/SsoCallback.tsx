import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';

export default function SsoCallback() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { loginWithTokens } = useAuth();
  const [error, setError] = useState('');

  useEffect(() => {
    // The backend sets HTTP-only cookies before redirecting here.
    // We just need to verify the session with the API.
    loginWithTokens('', '')
      .then(() => navigate('/'))
      .catch((err) => setError(err instanceof Error ? err.message : t('auth.ssoLoginFailed')));
  }, [loginWithTokens, navigate]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950">
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-8 shadow-2xl border border-zinc-200 dark:border-zinc-800 max-w-md w-full text-center">
          <p className="text-red-500 mb-4">{error}</p>
          <button
            onClick={() => navigate('/login')}
            className="text-sm text-accent-600 hover:text-accent-500"
          >
            {t('common.backToLogin')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950">
      <div className="flex flex-col items-center gap-3">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-600 border-t-transparent" />
        <span className="text-sm text-zinc-500">{t('common.completingSsoLogin')}</span>
      </div>
    </div>
  );
}
