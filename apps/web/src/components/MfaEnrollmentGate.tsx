import { useState, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, LogOut } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';

interface MfaMethod {
  id: string;
  type: string;
  verified: boolean;
}

interface EnrollResult {
  methodId: string;
  secret: string;
  qrCode: string;
}

/**
 * Gates the whole app when the current organization enforces MFA but the
 * user has no verified MFA method yet. Without this, the middleware rejects
 * every org-scoped request with MFA_REQUIRED and the dashboard degrades into
 * a wall of 401s with no way forward.
 *
 * /api/mfa/* is exempt from the org MFA assertion (MFA_EXEMPT_PATHS), so the
 * enrollment endpoints work with the plain post-login session.
 */
export default function MfaEnrollmentGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { currentOrg, logout, refreshUser } = useAuth();
  const queryClient = useQueryClient();
  const [enrollData, setEnrollData] = useState<EnrollResult | null>(null);
  const [code, setCode] = useState('');
  const [verifyError, setVerifyError] = useState('');

  const requiresMfa = !!currentOrg?.requireMfa;

  const { data: methods, isLoading } = useQuery({
    queryKey: ['mfa-gate-methods'],
    queryFn: async () => (await api.get<{ methods: MfaMethod[] }>('/mfa')).methods,
    enabled: requiresMfa,
    retry: false,
  });

  const enrollMutation = useMutation({
    mutationFn: () => api.post<EnrollResult>('/mfa/totp/enroll', { name: 'Authenticator' }),
    onSuccess: (result) => {
      setEnrollData(result);
      setCode('');
      setVerifyError('');
    },
  });

  const verifyMutation = useMutation({
    mutationFn: (payload: { methodId: string; code: string }) =>
      api.post('/mfa/totp/verify', payload),
    onSuccess: async () => {
      setEnrollData(null);
      // Refresh the auth context so user.mfaEnrolled flips immediately —
      // otherwise the org-MFA banner in Layout keeps showing until the next
      // full page load.
      await refreshUser();
      await queryClient.invalidateQueries({ queryKey: ['mfa-gate-methods'] });
    },
    onError: () => setVerifyError(t('mfaGate.invalidCode')),
  });

  if (!requiresMfa) return <>{children}</>;

  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-zinc-50 dark:bg-zinc-950">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-accent-600 border-t-transparent" />
      </div>
    );
  }

  if ((methods ?? []).some((m) => m.verified)) return <>{children}</>;

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-50 px-4 dark:bg-zinc-950">
      <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-8 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-50 dark:bg-accent-950">
            <ShieldCheck className="h-6 w-6 text-accent-600" />
          </div>
          <h1 className="text-xl font-bold text-zinc-900 dark:text-white">{t('mfaGate.title')}</h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('mfaGate.description')}</p>
        </div>

        {!enrollData ? (
          <div className="space-y-4">
            {enrollMutation.isError && (
              <p className="text-sm text-red-600 dark:text-red-400">{t('mfaGate.enrollFailed')}</p>
            )}
            <button
              onClick={() => enrollMutation.mutate()}
              disabled={enrollMutation.isPending}
              className="w-full rounded-lg bg-accent-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {enrollMutation.isPending ? t('common.loading') : t('mfaGate.start')}
            </button>
            <button
              onClick={() => logout()}
              className="flex w-full items-center justify-center gap-2 rounded-lg border border-zinc-300 px-4 py-2.5 text-sm text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              <LogOut className="h-4 w-4" />
              {t('mfaGate.logout')}
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{t('security.mfaScanQR')}</p>
            <div className="flex justify-center">
              <img src={enrollData.qrCode} alt="QR Code" className="h-48 w-48 rounded-lg" />
            </div>
            <div className="rounded-lg bg-zinc-50 p-3 dark:bg-zinc-800">
              <p className="mb-1 text-xs text-zinc-500 dark:text-zinc-400">
                {t('security.mfaManualKey')}
              </p>
              <code className="break-all font-mono text-sm text-zinc-900 dark:text-white">
                {enrollData.secret}
              </code>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                {t('security.mfaEnterCode')}
              </label>
              <input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-center font-mono text-xl tracking-[0.3em] text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-white"
                placeholder="000000"
                maxLength={6}
                autoFocus
              />
              {verifyError && (
                <p className="mt-1 text-sm text-red-600 dark:text-red-400">{verifyError}</p>
              )}
            </div>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  setEnrollData(null);
                  setCode('');
                  setVerifyError('');
                }}
                className="px-4 py-2 text-sm text-zinc-600 hover:text-zinc-800 dark:text-zinc-400"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => verifyMutation.mutate({ methodId: enrollData.methodId, code })}
                disabled={code.length !== 6 || verifyMutation.isPending}
                className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
              >
                {verifyMutation.isPending ? t('common.loading') : t('auth.verify')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
