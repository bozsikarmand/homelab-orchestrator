import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth, type MfaChallenge } from '../lib/auth';
import { Server, ShieldCheck } from 'lucide-react';

export default function Login() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { login, verifyMfa, register, loginWithKeycloak, authMode } = useAuth();
  const [isRegister, setIsRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // MFA state
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallenge | null>(null);
  const [mfaCode, setMfaCode] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (isRegister) {
        await register(email, password, name);
        navigate('/');
      } else {
        const result = await login(email, password);
        if (result?.mfaRequired) {
          setMfaChallenge(result);
        } else {
          navigate('/');
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t(isRegister ? 'auth.registerFailed' : 'auth.loginFailed'));
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await verifyMfa(mfaChallenge!.mfaToken, mfaCode);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.mfaVerifyFailed'));
    } finally {
      setLoading(false);
    }
  };

  const inputClass = 'block w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500';

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-950">
      <div className="w-full max-w-md">
        <div className="rounded-xl bg-white dark:bg-gray-900 p-8 shadow-2xl border border-gray-200 dark:border-gray-800">
          <div className="flex items-center justify-center gap-3 mb-8">
            <div className="rounded-lg bg-brand-600 p-2">
              <Server className="h-6 w-6 text-white" />
            </div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
              Homelab
            </h1>
          </div>

          {error && (
            <div className="mb-4 rounded-lg bg-red-50 dark:bg-red-900/30 p-3 text-sm text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800">
              {error}
            </div>
          )}

          {authMode.mode === 'keycloak' ? (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => loginWithKeycloak()}
                className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700 transition-colors"
              >
                {t('auth.signInKeycloak')}
              </button>
              <div className="relative">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-gray-300 dark:border-gray-700" /></div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-white dark:bg-gray-900 px-2 text-gray-500">{t('auth.bootstrapMode')}</span>
                </div>
              </div>
              <details className="text-sm text-gray-500">
                <summary className="cursor-pointer hover:text-gray-700 dark:hover:text-gray-300">{t('auth.bootstrapLocalCreds')}</summary>
                <div className="mt-3 space-y-3">
                  <input type="email" placeholder={t('auth.email')} value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
                  <input type="password" placeholder={t('auth.password')} value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
                  <button
                    type="button"
                    onClick={async () => { setLoading(true); setError(''); try { await login(email, password); navigate('/'); } catch (e: any) { setError(e.message); } finally { setLoading(false); } }}
                    disabled={loading}
                    className="w-full rounded-lg bg-gray-600 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 transition-colors disabled:opacity-50"
                  >
                    {loading ? t('auth.signingIn') : t('auth.signInBootstrap')}
                  </button>
                </div>
              </details>
            </div>
          ) : mfaChallenge ? (
            <form onSubmit={handleMfaSubmit} className="space-y-4">
              <div className="flex items-center justify-center gap-2 text-brand-600 mb-2">
                <ShieldCheck className="w-5 h-5" />
                <span className="text-sm font-medium">{t('auth.mfaRequired')}</span>
              </div>
              <p className="text-sm text-gray-500 dark:text-gray-400 text-center">
                {t('auth.mfaPrompt')}
              </p>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  {t('auth.mfaCode')}
                </label>
                <input
                  type="text"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className={inputClass + ' text-center text-2xl tracking-[0.5em] font-mono'}
                  placeholder="000000"
                  maxLength={6}
                  autoFocus
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loading || mfaCode.length !== 6}
                className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50 transition-colors"
              >
                {loading ? t('common.loading') : t('auth.verify')}
              </button>

              <button
                type="button"
                onClick={() => { setMfaChallenge(null); setMfaCode(''); setError(''); }}
                className="w-full text-sm text-gray-500 hover:text-gray-700"
              >
                {t('common.back')}
              </button>
            </form>
          ) : (
            <>
              <form onSubmit={handleSubmit} className="space-y-4">
                {isRegister && (
                  <div>
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                      {t('auth.name')}
                    </label>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className={inputClass}
                      required
                    />
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    {t('auth.email')}
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={inputClass}
                    required
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    {t('auth.password')}
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputClass}
                    required
                    minLength={isRegister ? 8 : 1}
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 disabled:opacity-50 transition-colors"
                >
                  {loading ? t('common.loading') : isRegister ? t('auth.register') : t('auth.login')}
                </button>
              </form>

              <div className="mt-6 text-center">
                <button
                  onClick={() => { setIsRegister(!isRegister); setError(''); }}
                  className="text-sm text-brand-600 hover:text-brand-500"
                >
                  {isRegister ? t('auth.hasAccount') : t('auth.noAccount')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
