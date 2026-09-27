import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useState, useMemo } from 'react';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';
import { CardSkeleton, Skeleton } from '../components/Skeleton';
import { Server, Box, Activity, Plus, ArrowRight, Wallet, History, Settings2 } from 'lucide-react';
import clsx from 'clsx';
import { formatDistanceToNow } from '../lib/utils';

export default function Dashboard() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const {
    data: serversData,
    isLoading: serversLoading,
    isError: serversError,
  } = useQuery({
    queryKey: ['servers', orgId],
    queryFn: () => api.get<{ servers: any[] }>(`/servers/org/${orgId}`),
    enabled: !!orgId,
    refetchInterval: 10_000,
  });

  const {
    data: servicesData,
    isLoading: servicesLoading,
    isError: servicesError,
  } = useQuery({
    queryKey: ['services', orgId],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${orgId}`),
    enabled: !!orgId,
    refetchInterval: 10_000,
  });

  const { data: jobsData } = useQuery({
    queryKey: ['jobs-recent', orgId],
    queryFn: () => api.get<{ jobs: any[] }>(`/jobs/${orgId}?limit=5`),
    enabled: !!orgId,
    refetchInterval: 5000,
  });

  const { data: costsData } = useQuery({
    queryKey: ['org-costs', orgId],
    queryFn: () => api.get<{ total: number; currency: string }>(`/orgs/${orgId}/costs`),
    enabled: !!orgId,
    refetchInterval: 60000,
  });

  const { data: budgetData } = useQuery({
    queryKey: ['org-budget', orgId],
    queryFn: () =>
      api.get<{
        budget: number | null;
        currency: string;
        currentSpend: number;
        overBudget: boolean;
      }>(`/orgs/${orgId}/budget`),
    enabled: !!orgId,
    refetchInterval: 60000,
  });

  const { data: costAnomalyData } = useQuery({
    queryKey: ['org-cost-anomalies', orgId],
    queryFn: () =>
      api.get<{
        anomalous: boolean;
        increasePct: number;
        currentSpend: number;
        previousSpend: number;
      }>(`/orgs/${orgId}/cost-anomalies`),
    enabled: !!orgId,
    refetchInterval: 60000,
  });

  const { data: costByTagData } = useQuery({
    queryKey: ['org-costs-by-tag', orgId],
    queryFn: () => api.get<{ tags: any[]; total: number }>(`/orgs/${orgId}/costs-by-tag`),
    enabled: !!orgId,
    refetchInterval: 60000,
  });

  const { data: activityData } = useQuery({
    queryKey: ['activity', orgId],
    queryFn: () => api.get<{ activity: any[] }>(`/audit/activity/${orgId}?limit=10`),
    enabled: !!orgId,
    refetchInterval: 15000,
  });

  const { data: widgetsData } = useQuery({
    queryKey: ['dashboard-widgets'],
    queryFn: () => api.get<{ widgets: any[] }>('/auth/me/dashboard-widgets'),
  });

  const widgetMutation = useMutation({
    mutationFn: (widgets: any[]) => api.put('/auth/me/dashboard-widgets', { widgets }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['dashboard-widgets'] }),
  });

  const visible = (type: string) => {
    const w = widgetsData?.widgets?.find((x) => x.type === type);
    return !w || w.visible;
  };

  const [showWidgetSettings, setShowWidgetSettings] = useState(false);

  const servers = serversData?.servers || [];
  const services = servicesData?.services || [];
  const jobs = jobsData?.jobs || [];

  const readyServers = servers.filter(
    (s: any) => s.status === 'READY' || s.status === 'CONNECTED'
  ).length;
  const runningServices = services.filter((s: any) => s.status === 'RUNNING').length;

  const avgCpu = useMemo(() => {
    if (servers.length === 0) return 0;
    return (
      servers.reduce((acc: number, s: any) => acc + (s.cpuUsage || 0) * 100, 0) / servers.length
    );
  }, [servers]);

  const costByTagPercentages = useMemo(() => {
    if (!costByTagData || costByTagData.total === 0) return {} as Record<string, number>;
    return Object.fromEntries(
      costByTagData.tags.map((tag: any) => [tag.tag, (tag.amount / costByTagData.total) * 100])
    ) as Record<string, number>;
  }, [costByTagData]);

  if (serversError || servicesError) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-8 text-center dark:border-red-800 dark:bg-red-900/20">
        <p className="text-sm text-red-600 dark:text-red-400">
          {t('errors.loadFailed', {
            defaultValue: 'Failed to load the dashboard. Retrying automatically…',
          })}
        </p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {t('dashboard.title')}
        </h1>
        <div className="flex gap-3">
          <button
            onClick={() => setShowWidgetSettings((s) => !s)}
            className="flex items-center gap-2 rounded-lg bg-white dark:bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          >
            <Settings2 className="h-4 w-4" />
            {t('dashboard.widgets', { defaultValue: 'Widgets' })}
          </button>
          <Link
            to="/servers/add"
            className="flex items-center gap-2 rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 transition-colors"
          >
            <Plus className="h-4 w-4" />
            {t('dashboard.addServer')}
          </Link>
        </div>
      </div>

      {showWidgetSettings && widgetsData?.widgets && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 p-4 border border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-medium text-zinc-900 dark:text-white mb-3">
            {t('dashboard.visibleWidgets', { defaultValue: 'Visible widgets' })}
          </h2>
          <div className="flex flex-wrap gap-3">
            {widgetsData.widgets.map((w: any) => (
              <label
                key={w.type}
                className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
              >
                <input
                  type="checkbox"
                  checked={w.visible}
                  onChange={(e) => {
                    const next = widgetsData.widgets.map((x: any) =>
                      x.type === w.type ? { ...x, visible: e.target.checked } : x
                    );
                    widgetMutation.mutate(next);
                  }}
                  className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                />
                {t('dashboard.' + w.type, { defaultValue: w.type })}
              </label>
            ))}
          </div>
        </div>
      )}

      {costAnomalyData?.anomalous && (
        <div className="mb-6 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 p-4 flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-red-800 dark:text-red-200">
              {t('dashboard.costAnomaly', { defaultValue: 'Cost anomaly detected' })}
            </p>
            <p className="text-xs text-red-600 dark:text-red-300">
              {t('dashboard.costAnomalyDesc', {
                defaultValue: 'Spending increased {{pct}}% compared to previous period',
                pct: costAnomalyData.increasePct,
              })}
            </p>
          </div>
          <Link
            to="/billing"
            className="text-sm font-medium text-red-700 dark:text-red-300 hover:underline"
          >
            {t('common.view')}
          </Link>
        </div>
      )}

      {/* Cost by tag */}
      {costByTagData && costByTagData.tags.length > 0 && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-6">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
            {t('dashboard.costByTag', { defaultValue: 'Cost by tag' })}
          </h2>
          <div className="space-y-3">
            {costByTagData.tags.map((tag: any) => (
              <div key={tag.tag}>
                <div className="flex justify-between text-sm mb-1">
                  <span className="text-zinc-700 dark:text-zinc-300">
                    {tag.tag} ({tag.services})
                  </span>
                  <span className="text-zinc-900 dark:text-white font-medium">
                    {tag.amount.toFixed(2)} {tag.currency}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-accent-600"
                    style={{ width: `${costByTagPercentages[tag.tag] ?? 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Stats */}
      <div className="mb-8 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {visible('servers') && (
          <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-accent-100 dark:bg-accent-900/40 p-3">
                <Server className="h-6 w-6 text-accent-600 dark:text-accent-400" />
              </div>
              <div>
                <div className="text-2xl font-bold text-zinc-900 dark:text-white">
                  {serversLoading ? (
                    <Skeleton className="h-8 w-16" />
                  ) : (
                    `${readyServers}/${servers.length}`
                  )}
                </div>
                <div className="text-sm text-zinc-500 dark:text-zinc-500">
                  {t('dashboard.servers')} {t('dashboard.serversReady')}
                </div>
              </div>
            </div>
          </div>
        )}

        {visible('services') && (
          <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-green-100 dark:bg-green-900/40 p-3">
                <Box className="h-6 w-6 text-green-600 dark:text-green-400" />
              </div>
              <div>
                <div className="text-2xl font-bold text-zinc-900 dark:text-white">
                  {servicesLoading ? (
                    <Skeleton className="h-8 w-16" />
                  ) : (
                    `${runningServices}/${services.length}`
                  )}
                </div>
                <div className="text-sm text-zinc-500 dark:text-zinc-500">
                  {t('dashboard.services')} {t('dashboard.servicesRunning')}
                </div>
              </div>
            </div>
          </div>
        )}

        {visible('resources') && (
          <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-purple-100 dark:bg-purple-900/40 p-3">
                <Activity className="h-6 w-6 text-purple-600 dark:text-purple-400" />
              </div>
              <div>
                <div className="text-2xl font-bold text-zinc-900 dark:text-white">
                  {serversLoading ? <Skeleton className="h-8 w-16" /> : `${avgCpu.toFixed(0)}%`}
                </div>
                <div className="text-sm text-zinc-500 dark:text-zinc-500">
                  {t('dashboard.avgCpu')}
                </div>
              </div>
            </div>
          </div>
        )}

        {visible('costs') && (
          <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <div className="flex items-center gap-4">
              <div className="rounded-lg bg-amber-100 dark:bg-amber-900/40 p-3">
                <Wallet className="h-6 w-6 text-amber-600 dark:text-amber-400" />
              </div>
              <div>
                <div className="text-2xl font-bold text-zinc-900 dark:text-white">
                  {costsData ? costsData.total.toFixed(2) : <Skeleton className="h-8 w-20" />}
                </div>
                <div className="text-sm text-zinc-500 dark:text-zinc-500">
                  {costsData
                    ? `${t('dashboard.monthlyCost')} (${costsData.currency})`
                    : t('dashboard.monthlyCost')}
                </div>
              </div>
            </div>
            {budgetData?.budget !== null && budgetData?.budget !== undefined && (
              <div className="mt-4">
                <div className="flex justify-between text-xs mb-1">
                  <span
                    className={budgetData.overBudget ? 'text-red-600 font-medium' : 'text-zinc-500'}
                  >
                    {budgetData.overBudget
                      ? t('dashboard.overBudget', { defaultValue: 'Over budget' })
                      : t('dashboard.budgetUsed', { defaultValue: 'Budget used' })}
                  </span>
                  <span className="text-zinc-500">
                    {budgetData.currentSpend.toFixed(2)} / {Number(budgetData.budget).toFixed(2)}{' '}
                    {budgetData.currency}
                  </span>
                </div>
                <div className="h-2 rounded-full bg-zinc-200 dark:bg-zinc-700 overflow-hidden">
                  <div
                    className={clsx(
                      'h-full rounded-full',
                      budgetData.overBudget ? 'bg-red-500' : 'bg-accent-600'
                    )}
                    style={{
                      width: `${Math.min(100, (budgetData.currentSpend / Number(budgetData.budget)) * 100)}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-8 lg:grid-cols-2">
        {/* Servers */}
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              {t('dashboard.servers')}
            </h2>
            <Link
              to="/servers"
              className="text-sm text-accent-600 hover:text-accent-500 flex items-center gap-1"
            >
              {t('common.viewAll')} <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
          {serversLoading ? (
            <div className="space-y-3">
              <CardSkeleton />
              <CardSkeleton />
            </div>
          ) : servers.length === 0 ? (
            <div className="rounded-xl bg-white dark:bg-zinc-900 p-8 text-center border border-zinc-200 dark:border-zinc-800">
              <Server className="mx-auto h-10 w-10 text-zinc-500 dark:text-zinc-600" />
              <p className="mt-2 text-zinc-500 dark:text-zinc-500">{t('servers.noServers')}</p>
              <Link
                to="/servers/add"
                className="mt-4 inline-flex items-center gap-2 rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600"
              >
                <Plus className="w-4 h-4" />
                {t('dashboard.addServer')}
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              {servers.slice(0, 5).map((server: any) => (
                <Link
                  key={server.id}
                  to={`/servers/${server.id}`}
                  className="block rounded-xl bg-white dark:bg-zinc-900 p-4 border border-zinc-200 dark:border-zinc-800 hover:border-accent-300 dark:hover:border-accent-700 transition-colors"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-medium text-zinc-900 dark:text-white">{server.name}</h3>
                      <p className="text-sm text-zinc-500 dark:text-zinc-500">{server.ipAddress}</p>
                    </div>
                    <StatusBadge status={server.status} />
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Recent Jobs */}
        {visible('jobs') && (
          <div>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
                {t('dashboard.recentJobs')}
              </h2>
              <Link
                to="/jobs"
                className="text-sm text-accent-600 hover:text-accent-500 flex items-center gap-1"
              >
                {t('common.viewAll')} <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            {!jobsData ? (
              <div className="space-y-3">
                <CardSkeleton />
                <CardSkeleton />
              </div>
            ) : jobs.length === 0 ? (
              <div className="rounded-xl bg-white dark:bg-zinc-900 p-8 text-center border border-zinc-200 dark:border-zinc-800">
                <p className="text-zinc-500 dark:text-zinc-500">{t('jobs.noJobs')}</p>
              </div>
            ) : (
              <div className="space-y-3">
                {jobs.map((job: any) => (
                  <div
                    key={job.id}
                    className="rounded-xl bg-white dark:bg-zinc-900 p-4 border border-zinc-200 dark:border-zinc-800"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-sm font-medium text-zinc-900 dark:text-white">
                          {t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}
                        </span>
                        <p className="text-xs text-zinc-500 dark:text-zinc-500">
                          {job.service?.name || job.server?.name || '-'}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <StatusBadge status={job.status} />
                        <span className="text-xs text-zinc-500">
                          {formatDistanceToNow(new Date(job.createdAt), t)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Activity feed */}
      {visible('activity') && (
        <div className="mt-8">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
              <History className="w-5 h-5 text-accent-600" />
              {t('dashboard.activity', { defaultValue: 'Recent activity' })}
            </h2>
            <Link
              to="/audit"
              className="text-sm text-accent-600 hover:text-accent-500 flex items-center gap-1"
            >
              {t('common.viewAll')} <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
          <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
            {!activityData ? (
              <div className="p-4 space-y-3">
                <CardSkeleton />
                <CardSkeleton />
              </div>
            ) : activityData?.activity?.length ? (
              <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
                {activityData.activity.map((entry: any) => (
                  <li key={entry.id} className="flex items-center justify-between px-4 py-2.5">
                    <div className="min-w-0">
                      <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {t('auditActions.' + entry.action, {
                          defaultValue: String(entry.action).replace(/_/g, ' '),
                        })}
                      </span>
                      <span className="ml-2 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                        {entry.resource}
                        {entry.resourceId ? ` · ${entry.resourceId.slice(0, 8)}` : ''}
                      </span>
                      {entry.details && Object.keys(entry.details).length > 0 && (
                        <p className="mt-0.5 truncate font-mono text-xs text-zinc-500 dark:text-zinc-400">
                          {Object.entries(entry.details)
                            .filter(([k]) => !/^(ip|userAgent)$/i.test(k))
                            .map(([k, v]) => `${k}: ${String(v)}`)
                            .join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 pl-3 text-xs text-zinc-500">
                      {formatDistanceToNow(new Date(entry.createdAt), t)}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-8 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('dashboard.noActivity', { defaultValue: 'No recent activity' })}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
