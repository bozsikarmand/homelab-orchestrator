import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { ShieldCheck, RefreshCw, Lock, KeyRound, ShieldAlert } from 'lucide-react';

interface SsoState {
  provider: string;
  clientId: string;
  realm: string;
  workspace: string;
  automated: boolean;
  configuredAt: string;
}

interface WafConfig {
  enabled: boolean;
  average?: number;
  burst?: number;
}

interface SecurityStatus {
  ssl: { hostname: string | null; requireHttps: string | null };
  sso: SsoState | null;
  waf: WafConfig;
}

export function ApexSecurityPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [workspace, setWorkspace] = useState('');
  const [wafEnabled, setWafEnabled] = useState(false);
  const [wafAverage, setWafAverage] = useState(100);
  const [wafBurst, setWafBurst] = useState(50);

  const { data: security, isLoading } = useQuery({
    queryKey: ['apex-security', serviceId],
    queryFn: async () => {
      const res = await api.get<SecurityStatus>(`/services/${serviceId}/apex/security`);
      return res;
    },
  });

  useEffect(() => {
    if (security?.waf) {
      setWafEnabled(security.waf.enabled);
      setWafAverage(security.waf.average ?? 100);
      setWafBurst(security.waf.burst ?? 50);
    }
  }, [security]);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['apex-security', serviceId] });

  const hardenMutation = useMutation({
    mutationFn: async () => {
      await api.post(`/services/${serviceId}/apex/ssl/harden`, {});
    },
    onSuccess: () => {
      toast.success(t('apex.security.hardened'));
      invalidate();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const ssoMutation = useMutation({
    mutationFn: async () => {
      await api.post(`/services/${serviceId}/apex/sso/keycloak`, { workspace });
    },
    onSuccess: () => {
      toast.success(t('apex.security.ssoConfigured'));
      invalidate();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const ssoRevertMutation = useMutation({
    mutationFn: async () => {
      await api.delete(`/services/${serviceId}/apex/sso/keycloak`);
    },
    onSuccess: () => {
      toast.success(t('apex.security.ssoReverted'));
      invalidate();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const wafMutation = useMutation({
    mutationFn: async () => {
      await api.patch(`/services/${serviceId}/apex/waf`, {
        enabled: wafEnabled,
        average: wafAverage,
        burst: wafBurst,
      });
    },
    onSuccess: () => {
      toast.success(t('apex.security.wafSaved'));
      invalidate();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const inputClass =
    'px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white';

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <ShieldCheck className="w-5 h-5" /> {t('apex.security.title')}
        </h2>
        <button
          onClick={invalidate}
          disabled={isLoading}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`w-4 h-4 text-zinc-500 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isLoading ? (
        <p className="text-sm text-zinc-400">{t('common.loading')}</p>
      ) : (
        <div className="space-y-5">
          {/* SSL */}
          <div>
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-white mb-1">
              <Lock className="w-4 h-4" /> {t('apex.security.ssl')}
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">
              {t('apex.security.sslDesc')}
            </p>
            <div className="flex items-center justify-between">
              <div className="text-xs text-zinc-600 dark:text-zinc-300">
                REQUIRE_HTTPS:{' '}
                <span className="font-medium">
                  {security?.ssl.requireHttps ?? t('apex.security.unknown')}
                </span>
              </div>
              {security?.ssl.requireHttps !== 'Y' && (
                <button
                  onClick={() => hardenMutation.mutate()}
                  disabled={hardenMutation.isPending}
                  className="px-3 py-1.5 text-xs bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
                >
                  {hardenMutation.isPending ? t('common.loading') : t('apex.security.harden')}
                </button>
              )}
            </div>
          </div>

          {/* SSO */}
          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-white mb-1">
              <KeyRound className="w-4 h-4" /> {t('apex.security.sso')}
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">
              {t('apex.security.ssoDesc')}
            </p>
            {security?.sso ? (
              <div className="space-y-2">
                <div className="text-xs text-zinc-600 dark:text-zinc-300 space-y-0.5">
                  <div>
                    {t('apex.workspaces.workspaceName')}:{' '}
                    <span className="font-medium">{security.sso.workspace}</span>
                  </div>
                  <div>
                    Client: <span className="font-mono">{security.sso.clientId}</span> (
                    {security.sso.realm})
                  </div>
                  <div>{new Date(security.sso.configuredAt).toLocaleString()}</div>
                </div>
                {!security.sso.automated && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    {t('apex.security.manualSteps')}
                  </p>
                )}
                <button
                  onClick={() => {
                    if (confirm(t('apex.security.confirmRevert'))) ssoRevertMutation.mutate();
                  }}
                  disabled={ssoRevertMutation.isPending}
                  className="px-3 py-1.5 text-xs border border-red-300 text-red-600 dark:border-red-800 dark:text-red-400 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50"
                >
                  {ssoRevertMutation.isPending ? t('common.loading') : t('apex.security.revert')}
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={workspace}
                  onChange={(e) => setWorkspace(e.target.value)}
                  placeholder={t('apex.workspaces.workspaceName')}
                  className={inputClass}
                />
                <button
                  onClick={() => ssoMutation.mutate()}
                  disabled={ssoMutation.isPending || !workspace.trim()}
                  className="px-3 py-1.5 text-xs bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
                >
                  {ssoMutation.isPending ? t('common.loading') : t('apex.security.configure')}
                </button>
              </div>
            )}
          </div>

          {/* WAF */}
          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-white mb-1">
              <ShieldAlert className="w-4 h-4" /> {t('apex.security.waf')}
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">
              {t('apex.security.wafDesc')}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={wafEnabled}
                  onChange={(e) => setWafEnabled(e.target.checked)}
                  className="rounded border-zinc-300"
                />
                {t('apex.security.wafEnabled')}
              </label>
              {wafEnabled && (
                <>
                  <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300">
                    {t('apex.security.average')}
                    <input
                      type="number"
                      min={1}
                      value={wafAverage}
                      onChange={(e) => setWafAverage(parseInt(e.target.value, 10) || 1)}
                      className={`${inputClass} w-20`}
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300">
                    {t('apex.security.burst')}
                    <input
                      type="number"
                      min={1}
                      value={wafBurst}
                      onChange={(e) => setWafBurst(parseInt(e.target.value, 10) || 1)}
                      className={`${inputClass} w-20`}
                    />
                  </label>
                </>
              )}
              <button
                onClick={() => wafMutation.mutate()}
                disabled={wafMutation.isPending}
                className="px-3 py-1.5 text-xs bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
              >
                {wafMutation.isPending ? t('common.loading') : t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
