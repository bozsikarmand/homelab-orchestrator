import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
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
      setError(
        err instanceof Error
          ? err.message
          : t(isRegister ? 'auth.registerFailed' : 'auth.loginFailed')
      );
    } finally {
      setLoading(false);
    }
  };

  const handleMfaSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await verifyMfa(mfaCode);
      navigate('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.mfaVerifyFailed'));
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

          {authMode.mode === 'keycloak' ? (
            <div className="space-y-4">
              <button
                type="button"
                onClick={() => loginWithKeycloak()}
                className="w-full rounded-lg bg-accent-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-700 transition-colors"
              >
                {t('auth.signInKeycloak')}
              </button>
              <p className="text-center text-xs text-zinc-500 dark:text-zinc-500">
                {t('auth.keycloakHint', {
                  defaultValue: 'Authentication is managed by your identity provider.',
                })}
              </p>
            </div>
          ) : mfaChallenge ? (
            <form onSubmit={handleMfaSubmit} className="space-y-4">
              <div className="flex items-center justify-center gap-2 text-accent-600 mb-2">
                <ShieldCheck className="w-5 h-5" />
                <span className="text-sm font-medium">{t('auth.mfaRequired')}</span>
              </div>
              <p className="text-sm text-zinc-500 dark:text-zinc-500 text-center">
                {t('auth.mfaPrompt')}
              </p>

              <div>
                <label
                  htmlFor="mfaCode"
                  className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                >
                  {t('auth.mfaCode')}
                </label>
                <input
                  id="mfaCode"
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
                className="w-full rounded-lg bg-accent-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50 transition-colors"
              >
                {loading ? t('common.loading') : t('auth.verify')}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMfaChallenge(null);
                  setMfaCode('');
                  setError('');
                }}
                className="w-full text-sm text-zinc-500 hover:text-zinc-700"
              >
                {t('common.back')}
              </button>
            </form>
          ) : (
            <>
              <form onSubmit={handleSubmit} className="space-y-4">
                {isRegister && (
                  <div>
                    <label
                      htmlFor="name"
                      className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                    >
                      {t('auth.name')}
                    </label>
                    <input
                      id="name"
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className={inputClass}
                      required
                    />
                  </div>
                )}

                <div>
                  <label
                    htmlFor="email"
                    className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                  >
                    {t('auth.email')}
                  </label>
                  <input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={inputClass}
                    required
                  />
                </div>

                <div>
                  <label
                    htmlFor="password"
                    className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
                  >
                    {t('auth.password')}
                  </label>
                  <input
                    id="password"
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
                  className="w-full rounded-lg bg-accent-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-700 focus:outline-none focus:ring-2 focus:ring-accent-500 focus:ring-offset-2 disabled:opacity-50 transition-colors"
                >
                  {loading
                    ? t('common.loading')
                    : isRegister
                      ? t('auth.register')
                      : t('auth.login')}
                </button>

                {!isRegister && (
                  <div className="mt-2 text-right">
                    <Link
                      to="/forgot-password"
                      className="text-xs text-accent-600 hover:text-accent-500"
                    >
                      {t('auth.forgotPassword')}
                    </Link>
                  </div>
                )}
              </form>

              <div className="mt-6 text-center">
                <button
                  onClick={() => {
                    setIsRegister(!isRegister);
                    setError('');
                  }}
                  className="text-sm text-accent-600 hover:text-accent-500"
                >
                  {isRegister ? t('auth.hasAccount') : t('auth.noAccount')}
                </button>
              </div>
            </>
          )}

          <div className="mt-8 flex flex-wrap items-center justify-center gap-3 text-xs text-zinc-500 dark:text-zinc-500">
            <Link to="/privacy" className="hover:text-accent-500">
              {t('legal.privacy', { defaultValue: 'Privacy Policy' })}
            </Link>
            <span>|</span>
            <Link to="/terms" className="hover:text-accent-500">
              {t('legal.terms', { defaultValue: 'Terms of Service' })}
            </Link>
            <span>|</span>
            <Link to="/dpa" className="hover:text-accent-500">
              {t('legal.dpa', { defaultValue: 'DPA' })}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
