import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTheme } from '../lib/theme';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { useAuth } from '../lib/auth';
import { LANGUAGES } from '../lib/i18n';
import {
  Sun,
  Moon,
  Monitor,
  Globe,
  GitBranch,
  RefreshCw,
  Lock,
  Wallet,
  Moon as MoonIcon,
  Webhook,
  Trash2,
  Server,
} from 'lucide-react';
import clsx from 'clsx';
import { AuthSection } from '../components/settings/AuthSection';
import { PasswordSection } from '../components/settings/PasswordSection';
import { PlayitSection } from '../components/settings/PlayitSection';
import { SecretsBackendSection } from '../components/settings/SecretsBackendSection';
import { SecretsSection } from '../components/settings/SecretsSection';
import { NetworkSection } from '../components/settings/NetworkSection';
import { CloudflareSection } from '../components/settings/CloudflareSection';
import { ProvidersSection } from '../components/settings/ProvidersSection';
import { SmtpSection } from '../components/settings/SmtpSection';

export default function Settings() {
  const { t, i18n } = useTranslation();
  const { theme, setTheme } = useTheme();
  const { currentOrg } = useAuth();

  const changeLanguage = (lng: string) => {
    i18n.changeLanguage(lng);
    localStorage.setItem('language', lng);
  };

  const themeOptions = [
    { value: 'light' as const, icon: Sun, label: t('settings.themeLight') },
    { value: 'dark' as const, icon: Moon, label: t('settings.themeDark') },
    { value: 'system' as const, icon: Monitor, label: t('settings.themeSystem') },
  ];

  const WEBHOOK_EVENTS = [
    'service.deployed',
    'service.destroyed',
    'backup.completed',
    'backup.failed',
    'alert.created',
    'alert.acknowledged',
    'server.connected',
    'server.disconnected',
    'job.completed',
    'job.failed',
  ];

  function WebhookSubscriptionsSection({ orgId }: { orgId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState({ url: '', label: '', events: [] as string[] });

    const { data } = useQuery({
      queryKey: ['webhook-subscriptions', orgId],
      queryFn: () => api.get<{ subscriptions: any[] }>(`/webhook-subscriptions/${orgId}`),
      enabled: !!orgId,
    });

    const createMutation = useMutation({
      mutationFn: () => api.post(`/webhook-subscriptions/${orgId}`, form),
      onSuccess: () => {
        toast.success(t('settings.webhookSubscriptionSaved'));
        setShowForm(false);
        setForm({ url: '', label: '', events: [] });
        queryClient.invalidateQueries({ queryKey: ['webhook-subscriptions', orgId] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    const deleteMutation = useMutation({
      mutationFn: (id: string) => api.delete(`/webhook-subscriptions/${orgId}/${id}`),
      onSuccess: () => {
        toast.success(t('settings.webhookSubscriptionDeleted'));
        queryClient.invalidateQueries({ queryKey: ['webhook-subscriptions', orgId] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    const toggleEvent = (event: string) => {
      setForm((f) => ({
        ...f,
        events: f.events.includes(event)
          ? f.events.filter((e) => e !== event)
          : [...f.events, event],
      }));
    };

    return (
      <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
          <Webhook className="w-4 h-4" />
          {t('settings.webhookSubscriptions', { defaultValue: 'Event webhooks' })}
        </h2>
        <button
          onClick={() => setShowForm(true)}
          className="mb-4 rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700"
        >
          {t('settings.newWebhookSubscription', { defaultValue: 'New subscription' })}
        </button>
        {showForm && (
          <div className="mb-4 space-y-3">
            <input
              type="url"
              value={form.url}
              onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
              placeholder="https://example.com/webhook"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <input
              type="text"
              value={form.label}
              onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
              placeholder={t('settings.webhookLabel', { defaultValue: 'Label' })}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <div className="grid grid-cols-2 gap-2">
              {WEBHOOK_EVENTS.map((event) => (
                <label
                  key={event}
                  className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
                >
                  <input
                    type="checkbox"
                    checked={form.events.includes(event)}
                    onChange={() => toggleEvent(event)}
                    className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                  />
                  {event}
                </label>
              ))}
            </div>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setShowForm(false)}
                className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-400"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => createMutation.mutate()}
                disabled={!form.url || form.events.length === 0 || createMutation.isPending}
                className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
              >
                {t('common.create')}
              </button>
            </div>
          </div>
        )}
        <div className="space-y-2">
          {data?.subscriptions && data.subscriptions.length > 0 ? (
            data.subscriptions.map((sub: any) => (
              <div
                key={sub.id}
                className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
              >
                <div>
                  <span className="text-sm font-medium text-zinc-900 dark:text-white">
                    {sub.label || sub.url}
                  </span>
                  <span className="ml-2 text-xs text-zinc-500">{sub.events.join(', ')}</span>
                </div>
                <button
                  onClick={() => deleteMutation.mutate(sub.id)}
                  disabled={deleteMutation.isPending}
                  className="p-1.5 text-zinc-400 hover:text-red-500 transition-colors"
                  title={t('common.delete')}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))
          ) : (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              {t('settings.noWebhookSubscriptions', { defaultValue: 'No webhook subscriptions' })}
            </p>
          )}
        </div>
      </div>
    );
  }

  function LdapSection({ orgId }: { orgId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const queryClient = useQueryClient();
    const [form, setForm] = useState({
      url: '',
      bindDn: '',
      bindPassword: '',
      baseDn: '',
      groupFilter: '',
      enabled: true,
    });

    const { data } = useQuery({
      queryKey: ['ldap-config', orgId],
      queryFn: () => api.get<{ config: any }>(`/orgs/${orgId}/ldap`),
      enabled: !!orgId,
    });

    useEffect(() => {
      if (data?.config) {
        setForm({
          url: data.config.url || '',
          bindDn: data.config.bindDn || '',
          bindPassword: '',
          baseDn: data.config.baseDn || '',
          groupFilter: data.config.groupFilter || '',
          enabled: data.config.enabled ?? true,
        });
      }
    }, [data?.config]);

    const saveMutation = useMutation({
      mutationFn: () => api.put(`/orgs/${orgId}/ldap`, form),
      onSuccess: () => {
        toast.success(t('settings.ldapSaved'));
        queryClient.invalidateQueries({ queryKey: ['ldap-config', orgId] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    const syncMutation = useMutation({
      mutationFn: () => api.post(`/orgs/${orgId}/ldap/sync`),
      onSuccess: () => {
        toast.success(t('settings.ldapSyncStarted'));
        queryClient.invalidateQueries({ queryKey: ['jobs'] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    return (
      <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
          <Server className="w-4 h-4" />
          {t('settings.ldap', { defaultValue: 'LDAP directory sync' })}
        </h2>
        <div className="space-y-3 mb-4 max-w-md">
          <input
            type="url"
            value={form.url}
            onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
            placeholder="ldaps://ldap.example.com"
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <input
            type="text"
            value={form.bindDn}
            onChange={(e) => setForm((f) => ({ ...f, bindDn: e.target.value }))}
            placeholder="cn=admin,dc=example,dc=com"
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <input
            type="password"
            value={form.bindPassword}
            onChange={(e) => setForm((f) => ({ ...f, bindPassword: e.target.value }))}
            placeholder={t('settings.ldapBindPassword', { defaultValue: 'Bind password' })}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <input
            type="text"
            value={form.baseDn}
            onChange={(e) => setForm((f) => ({ ...f, baseDn: e.target.value }))}
            placeholder="ou=users,dc=example,dc=com"
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <input
            type="text"
            value={form.groupFilter}
            onChange={(e) => setForm((f) => ({ ...f, groupFilter: e.target.value }))}
            placeholder={t('settings.ldapGroupFilter', { defaultValue: 'Group filter (optional)' })}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
            />
            {t('settings.ldapEnabled', { defaultValue: 'Enable sync' })}
          </label>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? t('common.loading') : t('common.save')}
          </button>
          <button
            onClick={() => syncMutation.mutate()}
            disabled={syncMutation.isPending}
            className="rounded-lg border border-zinc-300 dark:border-zinc-600 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50"
          >
            {syncMutation.isPending
              ? t('common.loading')
              : t('settings.ldapSyncNow', { defaultValue: 'Sync now' })}
          </button>
        </div>
      </div>
    );
  }

  function SamlSection({ orgId }: { orgId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const queryClient = useQueryClient();
    const { currentOrg } = useAuth();
    const [form, setForm] = useState({
      samlEnabled: currentOrg?.samlEnabled ?? false,
      samlEntityId: currentOrg?.samlEntityId || '',
      samlMetadataUrl: currentOrg?.samlMetadataUrl || '',
      enforceSso: currentOrg?.enforceSso ?? false,
    });

    const mutation = useMutation({
      mutationFn: (data: any) => api.patch(`/orgs/${orgId}/saml`, data),
      onSuccess: () => {
        toast.success(t('settings.samlSaved'));
        queryClient.invalidateQueries({ queryKey: ['current-org'] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    return (
      <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
          {t('settings.saml', { defaultValue: 'SAML / SSO' })}
        </h2>
        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300 mb-4">
          <input
            type="checkbox"
            checked={form.samlEnabled}
            onChange={(e) => setForm((f) => ({ ...f, samlEnabled: e.target.checked }))}
            className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
          />
          {t('settings.samlEnabled', { defaultValue: 'Enable SAML' })}
        </label>
        <div className="space-y-3 mb-4 max-w-md">
          <input
            type="text"
            value={form.samlEntityId}
            onChange={(e) => setForm((f) => ({ ...f, samlEntityId: e.target.value }))}
            placeholder={t('settings.samlEntityId', { defaultValue: 'Entity ID' })}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <input
            type="url"
            value={form.samlMetadataUrl}
            onChange={(e) => setForm((f) => ({ ...f, samlMetadataUrl: e.target.value }))}
            placeholder={t('settings.samlMetadataUrl', { defaultValue: 'Metadata URL' })}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300 mb-4">
          <input
            type="checkbox"
            checked={form.enforceSso}
            onChange={(e) => setForm((f) => ({ ...f, enforceSso: e.target.checked }))}
            className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
          />
          {t('settings.enforceSso', { defaultValue: 'Enforce SSO (disable password login)' })}
        </label>
        <button
          onClick={() =>
            mutation.mutate({
              samlEnabled: form.samlEnabled,
              samlEntityId: form.samlEntityId || null,
              samlMetadataUrl: form.samlMetadataUrl || null,
              enforceSso: form.enforceSso,
            })
          }
          disabled={mutation.isPending}
          className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
        >
          {mutation.isPending ? t('common.loading') : t('common.save')}
        </button>
      </div>
    );
  }

  function QuietHoursSection({ orgId }: { orgId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const queryClient = useQueryClient();
    const { currentOrg } = useAuth();
    const toTime = (minutes?: number | null) => {
      if (minutes == null) return '';
      const h = Math.floor(minutes / 60)
        .toString()
        .padStart(2, '0');
      const m = (minutes % 60).toString().padStart(2, '0');
      return `${h}:${m}`;
    };
    const fromTime = (time: string) => {
      const [h, m] = time.split(':').map(Number);
      return h * 60 + m;
    };
    const [form, setForm] = useState({
      enabled: currentOrg?.quietHoursEnabled ?? false,
      start: toTime(currentOrg?.quietHoursStart),
      end: toTime(currentOrg?.quietHoursEnd),
    });

    const mutation = useMutation({
      mutationFn: (data: any) => api.patch(`/orgs/${orgId}/quiet-hours`, data),
      onSuccess: () => {
        toast.success(t('settings.quietHoursSaved'));
        queryClient.invalidateQueries({ queryKey: ['current-org'] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    return (
      <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
          <MoonIcon className="w-4 h-4" />
          {t('settings.quietHours', { defaultValue: 'Notification quiet hours' })}
        </h2>
        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300 mb-4">
          <input
            type="checkbox"
            checked={form.enabled}
            onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
            className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
          />
          {t('settings.quietHoursEnabled', {
            defaultValue: 'Suppress non-critical notifications during quiet hours',
          })}
        </label>
        <div className="flex items-end gap-3 max-w-md mb-4">
          <div>
            <label className="block text-sm text-zinc-500 dark:text-zinc-400 mb-1">
              {t('settings.quietHoursStart', { defaultValue: 'Start' })}
            </label>
            <input
              type="time"
              value={form.start}
              onChange={(e) => setForm((f) => ({ ...f, start: e.target.value }))}
              className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-sm text-zinc-500 dark:text-zinc-400 mb-1">
              {t('settings.quietHoursEnd', { defaultValue: 'End' })}
            </label>
            <input
              type="time"
              value={form.end}
              onChange={(e) => setForm((f) => ({ ...f, end: e.target.value }))}
              className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
          </div>
        </div>
        <button
          onClick={() =>
            mutation.mutate({
              quietHoursEnabled: form.enabled,
              quietHoursStart: form.start ? fromTime(form.start) : null,
              quietHoursEnd: form.end ? fromTime(form.end) : null,
            })
          }
          disabled={mutation.isPending}
          className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
        >
          {mutation.isPending ? t('common.loading') : t('common.save')}
        </button>
      </div>
    );
  }

  function BudgetSection({ orgId }: { orgId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const queryClient = useQueryClient();
    const { currentOrg } = useAuth();
    const [form, setForm] = useState({
      monthlyBudget: currentOrg?.monthlyBudget ? String(currentOrg.monthlyBudget) : '',
      budgetCurrency: currentOrg?.budgetCurrency || 'EUR',
    });

    const budgetMutation = useMutation({
      mutationFn: (data: any) => api.patch(`/orgs/${orgId}/budget`, data),
      onSuccess: () => {
        toast.success(t('settings.budgetSaved'));
        queryClient.invalidateQueries({ queryKey: ['current-org'] });
        queryClient.invalidateQueries({ queryKey: ['org-budget'] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    return (
      <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
          <Wallet className="w-4 h-4" />
          {t('settings.budget', { defaultValue: 'Monthly budget' })}
        </h2>
        <div className="flex items-end gap-3 max-w-md">
          <div className="flex-1">
            <label className="block text-sm text-zinc-500 dark:text-zinc-400 mb-1">
              {t('settings.monthlyBudget', { defaultValue: 'Budget amount' })}
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={form.monthlyBudget}
              onChange={(e) => setForm((f) => ({ ...f, monthlyBudget: e.target.value }))}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
          </div>
          <input
            type="text"
            maxLength={3}
            value={form.budgetCurrency}
            onChange={(e) =>
              setForm((f) => ({ ...f, budgetCurrency: e.target.value.toUpperCase() }))
            }
            className="w-24 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
          <button
            onClick={() =>
              budgetMutation.mutate({
                monthlyBudget: form.monthlyBudget ? Number(form.monthlyBudget) : null,
                budgetCurrency: form.budgetCurrency,
              })
            }
            disabled={budgetMutation.isPending}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {budgetMutation.isPending ? t('common.loading') : t('common.save')}
          </button>
        </div>
      </div>
    );
  }

  function AcmeSection({ orgId }: { orgId: string }) {
    const { t } = useTranslation();
    const toast = useToast();
    const queryClient = useQueryClient();
    const { currentOrg } = useAuth();
    const [form, setForm] = useState({
      acmeEmail: currentOrg?.acmeEmail || '',
      acmeEnabled: currentOrg?.acmeEnabled || false,
    });

    const acmeMutation = useMutation({
      mutationFn: (data: any) => api.patch(`/orgs/${orgId}/acme`, data),
      onSuccess: () => {
        toast.success(t('settings.acmeSaved'));
        queryClient.invalidateQueries({ queryKey: ['current-org'] });
      },
      onError: (err: Error) => toast.error(err.message),
    });

    const renewMutation = useMutation({
      mutationFn: () => api.post(`/orgs/${orgId}/acme/renew`),
      onSuccess: () => toast.success(t('settings.acmeRenewStarted')),
      onError: (err: Error) => toast.error(err.message),
    });

    return (
      <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
          <Lock className="w-4 h-4" />
          {t('settings.acme', { defaultValue: "ACME / Let's Encrypt" })}
        </h2>
        <div className="space-y-4 max-w-xl">
          <div>
            <label className="block text-sm text-zinc-500 dark:text-zinc-400 mb-1">
              {t('settings.acmeEmail', { defaultValue: 'ACME email' })}
            </label>
            <input
              type="email"
              value={form.acmeEmail}
              onChange={(e) => setForm((f) => ({ ...f, acmeEmail: e.target.value }))}
              placeholder="admin@example.com"
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={form.acmeEnabled}
              onChange={(e) => setForm((f) => ({ ...f, acmeEnabled: e.target.checked }))}
              className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
            />
            {t('settings.acmeEnabled', { defaultValue: 'Enable automatic certificate renewal' })}
          </label>
          <div className="flex items-center gap-3">
            <button
              onClick={() => acmeMutation.mutate(form)}
              disabled={acmeMutation.isPending}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {acmeMutation.isPending ? t('common.loading') : t('common.save')}
            </button>
            <button
              onClick={() => renewMutation.mutate()}
              disabled={renewMutation.isPending || !form.acmeEnabled}
              className="rounded-lg bg-zinc-600 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
            >
              {renewMutation.isPending
                ? t('common.loading')
                : t('settings.acmeRenewNow', { defaultValue: 'Renew now' })}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="mb-8 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        {t('settings.title')}
      </h1>

      <div className="space-y-6 max-w-2xl">
        {/* Organization */}
        {currentOrg && (
          <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
              {t('settings.general')}
            </h2>
            <dl className="space-y-3 text-sm">
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">{t('common.organization')}</dt>
                <dd className="text-zinc-900 dark:text-white font-medium">{currentOrg.name}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">{t('common.slug')}</dt>
                <dd className="text-zinc-900 dark:text-white font-mono">{currentOrg.slug}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-zinc-500 dark:text-zinc-400">{t('common.plan')}</dt>
                <dd className="text-zinc-900 dark:text-white">{currentOrg.plan}</dd>
              </div>
            </dl>
          </div>
        )}

        {/* Network */}
        {currentOrg && <NetworkSection orgId={currentOrg.id} />}

        {/* Event webhooks */}
        {currentOrg && <WebhookSubscriptionsSection orgId={currentOrg.id} />}

        {/* LDAP sync */}
        {currentOrg && <LdapSection orgId={currentOrg.id} />}

        {/* SAML / SSO */}
        {currentOrg && <SamlSection orgId={currentOrg.id} />}

        {/* Quiet hours */}
        {currentOrg && <QuietHoursSection orgId={currentOrg.id} />}

        {/* Budget */}
        {currentOrg && <BudgetSection orgId={currentOrg.id} />}

        {/* ACME / Let's Encrypt */}
        {currentOrg && <AcmeSection orgId={currentOrg.id} />}

        {/* GitOps */}
        {currentOrg && <GitOpsSection orgId={currentOrg.id} />}

        {/* Providers */}
        {currentOrg && <ProvidersSection orgId={currentOrg.id} />}

        {/* Secrets Backend */}
        <SecretsBackendSection />

        {/* Secrets (platform + external + OpenBao + playit) */}
        <SecretsSection />

        {/* Authentication */}
        <AuthSection />

        {/* Password */}
        <PasswordSection />

        {/* Cloudflare */}
        <CloudflareSection />

        {/* SMTP / Email */}
        <SmtpSection />

        {/* Playit.gg */}
        <PlayitSection />

        {/* Theme */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('settings.theme')}
          </h2>
          <div className="flex gap-3">
            {themeOptions.map(({ value, icon: Icon, label }) => (
              <button
                key={value}
                onClick={() => setTheme(value)}
                className={clsx(
                  'flex items-center gap-2 px-4 py-2 rounded-lg border text-sm font-medium transition-colors',
                  theme === value
                    ? 'border-accent-500 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-accent-300'
                    : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                )}
              >
                <Icon className="w-4 h-4" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Language */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
            <Globe className="w-5 h-5" />
            {t('settings.language')}
          </h2>
          <div>
            <select
              value={i18n.language}
              onChange={(e) => changeLanguage(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            >
              {LANGUAGES.map(({ code, label }) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}

function GitOpsSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ gitopsRepo: '', gitopsBranch: 'main', gitopsToken: '' });

  const { data: settings } = useQuery({
    queryKey: ['org-settings', orgId],
    queryFn: () => api.get<Record<string, any>>(`/orgs/${orgId}/settings`),
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      api.put(`/orgs/${orgId}/settings`, {
        ...(settings || {}),
        gitopsRepo: form.gitopsRepo,
        gitopsBranch: form.gitopsBranch,
        gitopsToken: form.gitopsToken,
      }),
    onSuccess: () => {
      toast.success(t('settings.gitopsSaved'));
      queryClient.invalidateQueries({ queryKey: ['org-settings', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const syncMutation = useMutation({
    mutationFn: () => api.post<{ synced: number; results: any[] }>(`/orgs/${orgId}/gitops-sync`),
    onSuccess: (res) => {
      toast.success(t('settings.gitopsSynced', { count: res.synced }));
      queryClient.invalidateQueries({ queryKey: ['services', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4 flex items-center gap-2">
        <GitBranch className="w-5 h-5" />
        {t('settings.gitops')}
      </h2>
      <div className="space-y-3">
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            {t('settings.gitopsRepo')}
          </label>
          <input
            type="url"
            value={form.gitopsRepo || settings?.gitopsRepo || ''}
            onChange={(e) => setForm((f) => ({ ...f, gitopsRepo: e.target.value }))}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            placeholder="https://github.com/org/homelab-gitops"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            {t('settings.gitopsBranch')}
          </label>
          <input
            type="text"
            value={form.gitopsBranch || settings?.gitopsBranch || 'main'}
            onChange={(e) => setForm((f) => ({ ...f, gitopsBranch: e.target.value }))}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            {t('settings.gitopsToken')}
          </label>
          <input
            type="password"
            value={form.gitopsToken}
            onChange={(e) => setForm((f) => ({ ...f, gitopsToken: e.target.value }))}
            className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            placeholder={settings?.gitopsToken ? '••••••••' : ''}
          />
        </div>
        <div className="flex gap-2 pt-2">
          <button
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? t('common.saving') : t('common.save')}
          </button>
          <button
            onClick={() => syncMutation.mutate()}
            disabled={syncMutation.isPending}
            className="flex items-center gap-2 rounded-lg bg-zinc-100 dark:bg-zinc-800 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 disabled:opacity-50"
          >
            <RefreshCw className={clsx('w-4 h-4', syncMutation.isPending && 'animate-spin')} />
            {syncMutation.isPending ? t('common.loading') : t('settings.gitopsSync')}
          </button>
        </div>
      </div>
    </div>
  );
}
