import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { Loader2 } from 'lucide-react';

export default function KeycloakCallback() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { handleKeycloakCallback, authMode } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);

  useEffect(() => {
    // Wait for authMode to load (it's fetched async from /api/auth/mode)
    if (!authMode || authMode.mode !== 'keycloak' || attempted) return;
    setAttempted(true);
    handleKeycloakCallback()
      .then(() => navigate('/'))
      .catch((err) => setError(err.message || t('auth.authFailedGeneric')));
  }, [authMode, handleKeycloakCallback, navigate, attempted]);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gray-950">
        <div className="rounded-xl bg-white dark:bg-gray-900 p-8 shadow-2xl border border-gray-200 dark:border-gray-800 max-w-md w-full text-center">
          <h2 className="text-xl font-bold text-red-600 mb-2">{t('auth.authFailed')}</h2>
          <p className="text-gray-500 dark:text-gray-400 mb-4">{error}</p>
          <button
            onClick={() => navigate('/login')}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
          >
            {t('common.backToLogin')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-950">
      <div className="text-center">
        <Loader2 className="h-8 w-8 animate-spin text-accent-500 mx-auto mb-4" />
        <p className="text-gray-400">{t('common.completingAuth')}</p>
      </div>
    </div>
  );
}
