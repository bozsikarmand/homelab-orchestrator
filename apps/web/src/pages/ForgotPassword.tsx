import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { Server, Mail, ArrowLeft } from 'lucide-react';

export default function ForgotPassword() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [step, setStep] = useState<'request' | 'reset' | 'done'>('request');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const [signature, setSignature] = useState('');

  useEffect(() => {
    const tokenFromUrl = searchParams.get('token');
    const signatureFromUrl = searchParams.get('signature');
    if (tokenFromUrl) {
      setToken(tokenFromUrl);
      if (signatureFromUrl) setSignature(signatureFromUrl);
      setStep('reset');
    }
  }, [searchParams]);

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await api.post('/auth/forgot-password', { email });
      setStep('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.resetRequestFailed'));
    } finally {
      setLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const payload: { email?: string; token: string; signature: string; password: string } = {
        token,
        signature,
        password,
      };
      if (email) payload.email = email;
      await api.post('/auth/reset-password', payload);
      setStep('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.resetFailed'));
    } finally {
      setLoading(false);
    }
  };

  const inputClass =
    'block w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-zinc-900 dark:text-white focus:border-accent-500 focus:outline-none focus:ring-1 focus:ring-accent-500';

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950">
      <div className="w-full max-w-md">
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-8 shadow-2xl border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-center gap-3 mb-8">
            <div className="rounded-lg bg-accent-600 p-2">
              <Server className="h-6 w-6 text-white" />
            </div>
            <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">Homelab</h1>
          </div>

          {error && (
            <div className="mb-4 rounded-lg bg-red-50 dark:bg-red-900/30 p-3 text-sm text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800">
              {error}
            </div>
          )}

          {step === 'done' ? (
            <div className="text-center space-y-4">
              <p className="text-green-600 dark:text-green-400">{t('auth.resetSuccess')}</p>
              <Link
                to="/login"
                className="inline-flex items-center gap-1 text-sm text-accent-600 hover:text-accent-500"
              >
                <ArrowLeft className="w-4 h-4" /> {t('auth.backToLogin')}
              </Link>
            </div>
          ) : step === 'request' ? (
            <form onSubmit={handleRequest} className="space-y-4">
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                {t('auth.resetInstructions')}
              </p>
              <div>
                <label
                  htmlFor="forgot-email"
                  className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  {t('auth.email')}
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                  required
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-accent-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
              >
                {loading ? t('common.loading') : t('auth.sendResetToken')}
              </button>
              <div className="text-center">
                <Link
                  to="/login"
                  className="inline-flex items-center gap-1 text-sm text-accent-600 hover:text-accent-500"
                >
                  <ArrowLeft className="w-4 h-4" /> {t('auth.backToLogin')}
                </Link>
              </div>
            </form>
          ) : (
            <form onSubmit={handleReset} className="space-y-4">
              {!searchParams.get('token') && (
                <>
                  <div className="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
                    <Mail className="w-4 h-4" />
                    {t('auth.resetTokenSent')}
                  </div>
                  <div>
                    <label
                      htmlFor="forgot-token"
                      className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                    >
                      {t('auth.resetToken')}
                    </label>
                    <input
                      id="forgot-token"
                      type="text"
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                      className={inputClass}
                      required
                    />
                  </div>
                </>
              )}
              <div>
                <label
                  htmlFor="forgot-password"
                  className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  {t('auth.newPassword')}
                </label>
                <input
                  id="forgot-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                  required
                  minLength={8}
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full rounded-lg bg-accent-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
              >
                {loading ? t('common.loading') : t('auth.resetPassword')}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
