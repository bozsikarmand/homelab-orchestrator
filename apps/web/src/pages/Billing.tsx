import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { CreditCard, Key, Check, AlertTriangle, Zap } from 'lucide-react';
import clsx from 'clsx';

export default function Billing() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const isOwner = currentOrg?.role === 'OWNER';

  const { data: planData } = useQuery({
    queryKey: ['plan', orgId],
    queryFn: () => api.get<any>(`/billing/${orgId}/plan`),
    enabled: !!orgId,
  });

  const { data: plansData } = useQuery({
    queryKey: ['plans'],
    queryFn: () => api.get<{ plans: any[] }>('/billing/plans'),
  });

  const { data: licenseData } = useQuery({
    queryKey: ['license', orgId],
    queryFn: () => api.get<any>(`/billing/${orgId}/license`),
    enabled: !!orgId,
  });

  const plans = plansData?.plans || [];
  const isSelfHosted = licenseData?.mode === 'self-hosted';

  return (
    <div className="max-w-3xl">
      <h1 className="mb-8 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        {t('billing.title')}
      </h1>

      <div className="space-y-6">
        {/* Current plan */}
        {planData && <CurrentPlan planData={planData} orgId={orgId!} />}

        {/* Plan comparison */}
        <PlanComparison
          plans={plans}
          currentPlan={planData?.plan}
          billingEnabled={planData?.billingEnabled}
          isOwner={isOwner}
          orgId={orgId!}
        />

        {/* License section (self-hosted) */}
        {isSelfHosted && isOwner && <LicenseSection licenseData={licenseData} orgId={orgId!} />}
      </div>
    </div>
  );
}

function CurrentPlan({ planData, orgId }: { planData: any; orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();

  const portalMutation = useMutation({
    mutationFn: () => api.post<{ url: string }>(`/billing/${orgId}/portal`),
    onSuccess: (res) => {
      window.location.href = res.url;
    },
    onError: (err) => toast.error(err.message),
  });

  const planColors: Record<string, string> = {
    FREE: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
    PRO: 'bg-accent-100 text-accent-700 dark:bg-accent-900/30 dark:text-accent-300',
    ENTERPRISE: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
  };

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-3">
          <CreditCard className="w-5 h-5 text-accent-600" />
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            {t('billing.currentPlan')}
          </h2>
        </div>
        <span
          className={clsx(
            'px-3 py-1 rounded-full text-sm font-medium',
            planColors[planData.plan] || planColors.FREE
          )}
        >
          {planData.plan}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-4">
        <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3">
          <p className="text-xs text-zinc-500 dark:text-zinc-500">{t('billing.servers')}</p>
          <p className="text-lg font-semibold text-zinc-900 dark:text-white">
            {planData.usage.servers}
            <span className="text-sm text-zinc-500 dark:text-zinc-500">
              {' / '}
              {planData.limits.maxServers === -1 ? '∞' : planData.limits.maxServers}
            </span>
          </p>
        </div>
        <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3">
          <p className="text-xs text-zinc-500 dark:text-zinc-500">{t('billing.services')}</p>
          <p className="text-lg font-semibold text-zinc-900 dark:text-white">
            {planData.usage.services}
            <span className="text-sm text-zinc-500 dark:text-zinc-500">
              {' / '}
              {planData.limits.maxServices === -1 ? '∞' : planData.limits.maxServices}
            </span>
          </p>
        </div>
      </div>

      {planData.hasSubscription && planData.billingEnabled && (
        <button
          onClick={() => portalMutation.mutate()}
          disabled={portalMutation.isPending}
          className="text-sm text-accent-600 hover:text-accent-500"
        >
          {t('billing.manageSubscription')}
        </button>
      )}
    </div>
  );
}

function PlanComparison({
  plans,
  currentPlan,
  billingEnabled,
  isOwner,
  orgId,
}: {
  plans: any[];
  currentPlan?: string;
  billingEnabled?: boolean;
  isOwner?: boolean;
  orgId: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();

  const checkoutMutation = useMutation({
    mutationFn: (plan: string) => api.post<{ url: string }>(`/billing/${orgId}/checkout`, { plan }),
    onSuccess: (res) => {
      window.location.href = res.url;
    },
    onError: (err) => toast.error(err.message),
  });

  const featureLabels: Record<string, string> = {
    basic_deploy: t('billing.featureDeploy'),
    catalog: t('billing.featureCatalog'),
    api_keys: t('billing.featureApiKeys'),
    mfa: t('billing.featureMfa'),
    sso: t('billing.featureSso'),
    saml: t('billing.featureSaml'),
    audit_export: t('billing.featureAuditExport'),
    priority_support: t('billing.featureSupport'),
    custom_providers: t('billing.featureProviders'),
  };

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
        {t('billing.plans')}
      </h2>

      <div className="grid gap-4 sm:grid-cols-3">
        {plans.map((plan: any) => {
          const isCurrent = plan.plan === currentPlan;
          const canUpgrade = billingEnabled && isOwner && !isCurrent && plan.plan !== 'FREE';

          return (
            <div
              key={plan.plan}
              className={clsx(
                'rounded-lg border p-4 transition-colors',
                isCurrent
                  ? 'border-accent-500 bg-accent-50 dark:bg-accent-900/10'
                  : 'border-zinc-200 dark:border-zinc-700'
              )}
            >
              <div className="flex items-center gap-2 mb-2">
                <Zap className={clsx('w-4 h-4', isCurrent ? 'text-accent-600' : 'text-zinc-500')} />
                <h3 className="font-semibold text-zinc-900 dark:text-white">{plan.plan}</h3>
              </div>

              <div className="text-sm text-zinc-500 dark:text-zinc-500 mb-3">
                {plan.maxServers === -1 ? t('billing.unlimited') : plan.maxServers}{' '}
                {t('billing.servers').toLowerCase()}
                {' / '}
                {plan.maxServices === -1 ? t('billing.unlimited') : plan.maxServices}{' '}
                {t('billing.services').toLowerCase()}
              </div>

              <ul className="space-y-1 mb-4">
                {plan.features.map((f: string) => (
                  <li
                    key={f}
                    className="flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-500"
                  >
                    <Check className="w-3 h-3 text-green-500 shrink-0" />
                    {featureLabels[f] || f}
                  </li>
                ))}
              </ul>

              {isCurrent ? (
                <span className="text-xs font-medium text-accent-600">{t('billing.current')}</span>
              ) : canUpgrade ? (
                <button
                  onClick={() => checkoutMutation.mutate(plan.plan)}
                  disabled={checkoutMutation.isPending}
                  className="w-full rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
                >
                  {t('billing.upgrade')}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LicenseSection({ licenseData, orgId }: { licenseData: any; orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [licenseKey, setLicenseKey] = useState('');

  const activateMutation = useMutation({
    mutationFn: (key: string) => api.post<any>(`/billing/${orgId}/license/activate`, { key }),
    onSuccess: (res) => {
      if (res.valid) {
        toast.success(t('billing.licenseActivated'));
        setLicenseKey('');
      } else {
        toast.error(res.error || t('billing.licenseInvalid'));
      }
    },
    onError: (err) => toast.error(err.message),
  });

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-2 mb-4">
        <Key className="w-5 h-5 text-accent-600" />
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          {t('billing.license')}
        </h2>
      </div>

      {licenseData?.valid ? (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-green-600 dark:text-green-400">
            <Check className="w-4 h-4" />
            <span className="text-sm font-medium">{t('billing.licenseActive')}</span>
          </div>

          <dl className="text-sm space-y-2">
            <div className="flex justify-between">
              <dt className="text-zinc-500 dark:text-zinc-500">{t('billing.licensePlan')}</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">{licenseData.plan}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-zinc-500 dark:text-zinc-500">{t('billing.licenseExpires')}</dt>
              <dd className="font-medium text-zinc-900 dark:text-white">
                {licenseData.expiresAt ? new Date(licenseData.expiresAt).toLocaleDateString() : '-'}
              </dd>
            </div>
            {licenseData.daysRemaining !== null && (
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-500">{t('billing.licenseDaysLeft')}</dt>
                <dd
                  className={clsx(
                    'font-medium',
                    licenseData.daysRemaining > 30
                      ? 'text-green-600'
                      : licenseData.daysRemaining > 7
                        ? 'text-yellow-600'
                        : 'text-red-600'
                  )}
                >
                  {licenseData.daysRemaining} {t('common.days')}
                </dd>
              </div>
            )}
          </dl>

          {licenseData.inGracePeriod && (
            <div className="flex items-center gap-2 text-yellow-600 dark:text-yellow-400 text-sm">
              <AlertTriangle className="w-4 h-4" />
              {t('billing.licenseGracePeriod')}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-zinc-500 dark:text-zinc-500">
            {t('billing.licenseDescription')}
          </p>

          {licenseData?.error && <p className="text-sm text-red-500">{licenseData.error}</p>}

          <div className="flex gap-2">
            <input
              type="text"
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white font-mono"
              placeholder={t('billing.licensePlaceholder')}
            />
            <button
              onClick={() => activateMutation.mutate(licenseKey)}
              disabled={!licenseKey || activateMutation.isPending}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {activateMutation.isPending ? t('common.loading') : t('billing.activate')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
