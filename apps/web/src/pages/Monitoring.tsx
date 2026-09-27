import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { useAuth } from '../lib/auth';
import clsx from 'clsx';
import {
  Activity,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Bell,
  Clock,
  Loader2,
  Lock,
  Shield,
  Plus,
  Trash2,
} from 'lucide-react';
import { NotificationChannels } from '../components/monitoring/NotificationChannels';

const RULE_CHANNELS = ['email', 'in_app', 'webhook', 'discord', 'slack', 'telegram', 'ntfy'];

const STATUS_COLORS = {
  HEALTHY: 'text-green-600 dark:text-green-400',
  DEGRADED: 'text-yellow-600 dark:text-yellow-400',
  UNHEALTHY: 'text-red-600 dark:text-red-400',
};

const HEALTH_BADGE = {
  UP: 'bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300',
  DOWN: 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300',
  DEGRADED: 'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-300',
  PENDING: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300',
};

const SEVERITY_BADGE = {
  CRITICAL: 'bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300',
  WARNING: 'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-300',
  INFO: 'bg-accent-100 dark:bg-accent-900/30 text-accent-700 dark:text-accent-300',
};

function formatAge(dateStr: string | null, t: any): string {
  if (!dateStr) return '-';
  const ms = Date.now() - new Date(dateStr).getTime();
  if (ms < 60000) return t('common.timeAgo.justNow');
  if (ms < 3600000) return t('common.timeAgo.minutesAgo', { count: Math.floor(ms / 60000) });
  if (ms < 86400000) return t('common.timeAgo.hoursAgo', { count: Math.floor(ms / 3600000) });
  return t('common.timeAgo.daysAgo', { count: Math.floor(ms / 86400000) });
}

function ProgressBar({ value, max = 1, color }: { value: number; max?: number; color: string }) {
  const pct = Math.min((value / max) * 100, 100);
  return (
    <div className="w-full h-1.5 bg-zinc-200 dark:bg-zinc-700 rounded-full overflow-hidden">
      <div className={clsx('h-full rounded-full', color)} style={{ width: `${pct}%` }} />
    </div>
  );
}

function MetricChart({
  data,
  metric,
  color,
  label,
}: {
  data: { time: string; cpu: number; memory: number; disk: number }[];
  metric: 'cpu' | 'memory' | 'disk';
  color: string;
  label: string;
}) {
  if (data.length < 2) return null;
  const width = 800;
  const height = 80;
  const padding = 4;
  const values = data.map((d) => d[metric]);
  const max = Math.max(100, ...values);
  const min = 0;
  const xFor = (i: number) => padding + (i / (data.length - 1)) * (width - padding * 2);
  const yFor = (v: number) => height - padding - ((v - min) / (max - min)) * (height - padding * 2);
  const points = data.map((d, i) => `${xFor(i)},${yFor(d[metric])}`).join(' ');
  const last = values[values.length - 1];
  return (
    <div className="mb-4">
      <div className="flex items-center justify-between text-xs mb-1">
        <span className="text-zinc-500 dark:text-zinc-500">{label}</span>
        <span className="font-medium text-zinc-900 dark:text-white">{last.toFixed(1)}%</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-16 overflow-visible">
        <polyline fill="none" stroke={color} strokeWidth="2" points={points} />
        {data.map((d, i) => (
          <circle key={i} cx={xFor(i)} cy={yFor(d[metric])} r="2" fill={color} />
        ))}
      </svg>
    </div>
  );
}

export default function Monitoring() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const { data: summary, isLoading } = useQuery({
    queryKey: ['monitoring-summary'],
    queryFn: () => api.get<any>('/monitoring/summary'),
    refetchInterval: 30000,
  });

  const { data: healthData } = useQuery({
    queryKey: ['monitoring-health'],
    queryFn: () => api.get<{ health: any[] }>('/monitoring/health'),
    refetchInterval: 30000,
  });

  const { data: alertsData } = useQuery({
    queryKey: ['monitoring-alerts'],
    queryFn: () => api.get<{ alerts: any[] }>('/monitoring/alerts?status=FIRING'),
    refetchInterval: 15000,
  });

  const { data: rulesData } = useQuery({
    queryKey: ['monitoring-rules'],
    queryFn: () => api.get<{ rules: any[] }>('/monitoring/rules'),
  });

  const [showRuleForm, setShowRuleForm] = useState(false);
  const [newRule, setNewRule] = useState({
    name: '',
    targetType: 'SERVER',
    metric: 'cpu',
    operator: 'GT',
    threshold: 80,
    severity: 'WARNING',
    cooldownMinutes: 60,
    channels: ['in_app'],
  });

  const [showFirewallForm, setShowFirewallForm] = useState(false);
  const [newFirewallRule, setNewFirewallRule] = useState({
    name: '',
    direction: 'INGRESS',
    source: '',
    destination: '',
    port: '',
    protocol: 'tcp',
    action: 'ALLOW',
  });
  const [ctDomain, setCtDomain] = useState('');
  const { data: ctData } = useQuery({
    queryKey: ['ct-logs', orgId],
    queryFn: () => api.get<{ monitors: any[] }>(`/monitoring/ct-logs/${orgId}`),
    enabled: !!orgId,
  });

  const ctMutation = useMutation({
    mutationFn: () => api.post(`/monitoring/ct-logs/${orgId}`, { domain: ctDomain }),
    onSuccess: () => {
      toast.success(t('monitoring.ctLogStarted'));
      setCtDomain('');
      queryClient.invalidateQueries({ queryKey: ['ct-logs', orgId] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const [showIncidentForm, setShowIncidentForm] = useState(false);
  const [incidentForm, setIncidentForm] = useState({
    title: '',
    severity: 'MEDIUM',
    status: 'OPEN',
    postMortem: '',
  });
  const { data: incidentsData } = useQuery({
    queryKey: ['incidents', orgId],
    queryFn: () => api.get<{ incidents: any[] }>(`/monitoring/incidents/${orgId}`),
    enabled: !!orgId,
  });

  const incidentMutation = useMutation({
    mutationFn: () => api.post(`/monitoring/incidents/${orgId}`, incidentForm),
    onSuccess: () => {
      toast.success(t('monitoring.incidentCreated'));
      setShowIncidentForm(false);
      setIncidentForm({ title: '', severity: 'MEDIUM', status: 'OPEN', postMortem: '' });
      queryClient.invalidateQueries({ queryKey: ['incidents', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteIncidentMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/monitoring/incidents/${orgId}/${id}`),
    onSuccess: () => {
      toast.success(t('monitoring.incidentDeleted'));
      queryClient.invalidateQueries({ queryKey: ['incidents', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const { data: firewallData } = useQuery({
    queryKey: ['firewall-rules', orgId],
    queryFn: () => api.get<{ rules: any[] }>(`/monitoring/firewall-rules/${orgId}`),
    enabled: !!orgId,
  });

  const createFirewallMutation = useMutation({
    mutationFn: (data: any) => api.post(`/monitoring/firewall-rules/${orgId}`, data),
    onSuccess: () => {
      toast.success(t('monitoring.firewallRuleCreated', { defaultValue: 'Firewall rule created' }));
      setShowFirewallForm(false);
      setNewFirewallRule({
        name: '',
        direction: 'INGRESS',
        source: '',
        destination: '',
        port: '',
        protocol: 'tcp',
        action: 'ALLOW',
      });
      queryClient.invalidateQueries({ queryKey: ['firewall-rules', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteFirewallMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/monitoring/firewall-rules/${orgId}/${id}`),
    onSuccess: () => {
      toast.success(t('monitoring.firewallRuleDeleted', { defaultValue: 'Firewall rule deleted' }));
      queryClient.invalidateQueries({ queryKey: ['firewall-rules', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const [showWindowForm, setShowWindowForm] = useState(false);
  const [newWindow, setNewWindow] = useState({
    name: '',
    startsAt: '',
    endsAt: '',
    recurring: false,
  });

  const { data: windowsData } = useQuery({
    queryKey: ['maintenance-windows', orgId],
    queryFn: () => api.get<{ windows: any[] }>(`/monitoring/maintenance-windows/${orgId}`),
    enabled: !!orgId,
  });

  const createWindowMutation = useMutation({
    mutationFn: (data: any) => api.post(`/monitoring/maintenance-windows/${orgId}`, data),
    onSuccess: () => {
      toast.success(t('monitoring.windowCreated', { defaultValue: 'Maintenance window created' }));
      setShowWindowForm(false);
      setNewWindow({ name: '', startsAt: '', endsAt: '', recurring: false });
      queryClient.invalidateQueries({ queryKey: ['maintenance-windows', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteWindowMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/monitoring/maintenance-windows/${orgId}/${id}`),
    onSuccess: () => {
      toast.success(t('monitoring.windowDeleted', { defaultValue: 'Maintenance window deleted' }));
      queryClient.invalidateQueries({ queryKey: ['maintenance-windows', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const createRuleMutation = useMutation({
    mutationFn: (data: any) => api.post('/monitoring/rules', data),
    onSuccess: () => {
      toast.success(t('monitoring.ruleCreated', { defaultValue: 'Alert rule created' }));
      setShowRuleForm(false);
      setNewRule({
        name: '',
        targetType: 'SERVER',
        metric: 'cpu',
        operator: 'GT',
        threshold: 80,
        severity: 'WARNING',
        cooldownMinutes: 60,
        channels: ['in_app'],
      });
      queryClient.invalidateQueries({ queryKey: ['monitoring-rules'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/monitoring/rules/${id}`),
    onSuccess: () => {
      toast.success(t('monitoring.ruleDeleted', { defaultValue: 'Alert rule deleted' }));
      queryClient.invalidateQueries({ queryKey: ['monitoring-rules'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const { data: sslData, isLoading: sslLoading } = useQuery({
    queryKey: ['monitoring-ssl'],
    queryFn: () => api.get<{ checks: any[] }>('/monitoring/ssl'),
    refetchInterval: 300000,
  });

  const [uptimeDays, setUptimeDays] = useState(30);
  const { data: uptimeData } = useQuery({
    queryKey: ['monitoring-uptime', orgId, uptimeDays],
    queryFn: () => api.get<{ uptime: any[] }>(`/monitoring/uptime/${orgId}?days=${uptimeDays}`),
    enabled: !!orgId,
    refetchInterval: 60000,
  });

  const [resourceHours, setResourceHours] = useState(24);
  const { data: resourcesData } = useQuery({
    queryKey: ['monitoring-resources', resourceHours],
    queryFn: () =>
      api.get<{
        servers: Record<
          string,
          { name: string; data: { time: string; cpu: number; memory: number; disk: number }[] }
        >;
      }>(`/monitoring/resources?hours=${resourceHours}`),
    refetchInterval: 60000,
  });

  const { data: scansData } = useQuery({
    queryKey: ['security-scans', orgId],
    queryFn: () => api.get<{ scans: any[] }>(`/monitoring/security-scans/${orgId}`),
    enabled: !!orgId,
    refetchInterval: 10000,
  });

  const scanMutation = useMutation({
    mutationFn: () => api.post('/monitoring/security-scan', { orgId }),
    onSuccess: () => {
      toast.success(t('monitoring.scanStarted', { defaultValue: 'Security scan started' }));
      queryClient.invalidateQueries({ queryKey: ['security-scans', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const ackMutation = useMutation({
    mutationFn: (id: string) => api.post(`/monitoring/alerts/${id}/acknowledge`),
    onSuccess: () => {
      toast.success(t('monitoring.alertAcknowledged'));
      queryClient.invalidateQueries({ queryKey: ['monitoring-alerts'] });
    },
  });

  const toggleRule = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.put(`/monitoring/rules/${id}`, { enabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['monitoring-rules'] });
    },
  });

  const setRuleChannels = useMutation({
    mutationFn: ({ id, channels }: { id: string; channels: string[] }) =>
      api.put(`/monitoring/rules/${id}`, { channels }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['monitoring-rules'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleChannel = (rule: any, channel: string) => {
    const current: string[] = rule.channels ?? [];
    const next = current.includes(channel)
      ? current.filter((c) => c !== channel)
      : [...current, channel];
    setRuleChannels.mutate({ id: rule.id, channels: next });
  };

  const health = healthData?.health ?? [];
  const alerts = alertsData?.alerts ?? [];
  const rules = rulesData?.rules ?? [];

  // Check if health data is stale (> 3 minutes old)
  const isStale = summary?.lastCheck && Date.now() - new Date(summary.lastCheck).getTime() > 180000;

  if (isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="w-6 h-6 animate-spin text-zinc-500" />
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <Activity className="w-6 h-6" />
          {t('monitoring.title')}
        </h1>
        {summary && (
          <span
            className={clsx(
              'text-sm font-semibold',
              STATUS_COLORS[summary.overall as keyof typeof STATUS_COLORS]
            )}
          >
            {summary.overall}
          </span>
        )}
      </div>

      {isStale && (
        <div className="mb-4 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 px-4 py-2 text-sm text-yellow-700 dark:text-yellow-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4" />
          {t('monitoring.staleWarning')}
        </div>
      )}

      {/* Summary cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4">
          <div className="text-xs text-zinc-500 mb-1">{t('monitoring.services')}</div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {summary?.services?.up ?? 0}/{summary?.services?.total ?? 0}
          </div>
          <div className="text-xs text-zinc-500">{t('monitoring.up')}</div>
        </div>
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4">
          <div className="text-xs text-zinc-500 mb-1">{t('monitoring.cpu')}</div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {((summary?.servers?.avgCpu ?? 0) * 100).toFixed(0)}%
          </div>
          <ProgressBar
            value={summary?.servers?.avgCpu ?? 0}
            color={summary?.servers?.avgCpu > 0.8 ? 'bg-red-500' : 'bg-accent-500'}
          />
        </div>
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4">
          <div className="text-xs text-zinc-500 mb-1">{t('monitoring.memory')}</div>
          <div className="text-2xl font-bold text-zinc-900 dark:text-white">
            {((summary?.servers?.avgMemory ?? 0) * 100).toFixed(0)}%
          </div>
          <ProgressBar
            value={summary?.servers?.avgMemory ?? 0}
            color={summary?.servers?.avgMemory > 0.8 ? 'bg-red-500' : 'bg-accent-500'}
          />
        </div>
        <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-4">
          <div className="text-xs text-zinc-500 mb-1">{t('monitoring.alerts')}</div>
          <div
            className={clsx(
              'text-2xl font-bold',
              alerts.length > 0 ? 'text-red-600' : 'text-zinc-900 dark:text-white'
            )}
          >
            {alerts.length}
          </div>
          <div className="text-xs text-zinc-500">{t('monitoring.firing')}</div>
        </div>
      </div>

      {/* SSL certificate expiry */}
      <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
          <Lock className="w-4 h-4 text-accent-600" />
          <span className="font-medium text-zinc-900 dark:text-white">
            {t('monitoring.ssl', { defaultValue: 'SSL Certificates' })}
          </span>
        </div>
        <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {sslLoading ? (
            <div className="px-4 py-6 text-center">
              <Loader2 className="w-5 h-5 animate-spin mx-auto text-zinc-500" />
            </div>
          ) : sslData?.checks && sslData.checks.length > 0 ? (
            sslData.checks.map((check: any) => (
              <div key={check.serviceId} className="px-4 py-3 flex items-center justify-between">
                <div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-white">
                    {check.serviceName}
                  </div>
                  <div className="text-xs text-zinc-500">{check.host}</div>
                  {check.error && <div className="text-xs text-red-500">{check.error}</div>}
                </div>
                <div className="text-right">
                  {check.days !== null ? (
                    <>
                      <div
                        className={clsx(
                          'text-sm font-medium',
                          check.days < 14
                            ? 'text-red-600'
                            : check.days < 30
                              ? 'text-yellow-600'
                              : 'text-green-600'
                        )}
                      >
                        {check.days} {t('monitoring.daysLeft', { defaultValue: 'days left' })}
                      </div>
                      <div className="text-xs text-zinc-500">{check.issuer || ''}</div>
                    </>
                  ) : (
                    <span className="text-xs text-zinc-500">-</span>
                  )}
                </div>
              </div>
            ))
          ) : (
            <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
              {t('monitoring.noSsl', { defaultValue: 'No SSL checks available' })}
            </div>
          )}
        </div>
      </div>

      {/* Security scans */}
      {orgId && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-accent-600" />
              <span className="font-medium text-zinc-900 dark:text-white">
                {t('monitoring.securityScans', { defaultValue: 'Security Scans' })}
              </span>
            </div>
            <button
              onClick={() => scanMutation.mutate()}
              disabled={scanMutation.isPending}
              className="rounded-lg bg-accent-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {scanMutation.isPending
                ? t('common.loading')
                : t('monitoring.runScan', { defaultValue: 'Run scan' })}
            </button>
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {scansData?.scans && scansData.scans.length > 0 ? (
              scansData.scans.map((scan: any) => (
                <div key={scan.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium text-zinc-900 dark:text-white">
                      {scan.target}
                      {scan.service ? ` — ${scan.service.name}` : ''}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {scan.status} · {new Date(scan.createdAt).toLocaleString()}
                    </div>
                  </div>
                  {scan.summary && (
                    <div className="flex gap-2 text-xs">
                      {scan.summary.critical > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700">
                          {scan.summary.critical} C
                        </span>
                      )}
                      {scan.summary.high > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-700">
                          {scan.summary.high} H
                        </span>
                      )}
                      {scan.summary.medium > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-yellow-100 text-yellow-700">
                          {scan.summary.medium} M
                        </span>
                      )}
                      {scan.summary.low > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-accent-100 text-accent-700">
                          {scan.summary.low} L
                        </span>
                      )}
                      {scan.summary.critical === 0 &&
                        scan.summary.high === 0 &&
                        scan.summary.medium === 0 &&
                        scan.summary.low === 0 && (
                          <span className="text-green-600">
                            {t('monitoring.clean', { defaultValue: 'Clean' })}
                          </span>
                        )}
                    </div>
                  )}
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('monitoring.noScans', { defaultValue: 'No security scans yet' })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Incidents */}
      {orgId && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.incidents', { defaultValue: 'Incidents' })}
            </span>
            <button
              onClick={() => setShowIncidentForm(true)}
              className="flex items-center gap-1 rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600"
            >
              <Plus className="w-3 h-3" />{' '}
              {t('monitoring.newIncident', { defaultValue: 'New incident' })}
            </button>
          </div>
          {showIncidentForm && (
            <div className="px-4 py-3 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50 space-y-2">
              <input
                type="text"
                value={incidentForm.title}
                onChange={(e) => setIncidentForm((f) => ({ ...f, title: e.target.value }))}
                placeholder={t('monitoring.incidentTitle', { defaultValue: 'Incident title' })}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <div className="flex gap-2">
                <select
                  value={incidentForm.severity}
                  onChange={(e) => setIncidentForm((f) => ({ ...f, severity: e.target.value }))}
                  className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                >
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="HIGH">HIGH</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="LOW">LOW</option>
                </select>
                <select
                  value={incidentForm.status}
                  onChange={(e) => setIncidentForm((f) => ({ ...f, status: e.target.value }))}
                  className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                >
                  <option value="OPEN">OPEN</option>
                  <option value="RESOLVED">RESOLVED</option>
                  <option value="CLOSED">CLOSED</option>
                </select>
              </div>
              <textarea
                value={incidentForm.postMortem}
                onChange={(e) => setIncidentForm((f) => ({ ...f, postMortem: e.target.value }))}
                placeholder={t('monitoring.postMortem', { defaultValue: 'Post-mortem (optional)' })}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                rows={2}
              />
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => setShowIncidentForm(false)}
                  className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-500"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={() => incidentMutation.mutate()}
                  disabled={!incidentForm.title || incidentMutation.isPending}
                  className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
                >
                  {incidentMutation.isPending ? t('common.loading') : t('common.create')}
                </button>
              </div>
            </div>
          )}
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {incidentsData?.incidents && incidentsData.incidents.length > 0 ? (
              incidentsData.incidents.map((inc: any) => (
                <div key={inc.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {inc.title}
                    </span>
                    <span
                      className={clsx(
                        'ml-2 text-xs font-medium px-1.5 py-0.5 rounded',
                        inc.severity === 'CRITICAL'
                          ? 'bg-red-100 text-red-700'
                          : inc.severity === 'HIGH'
                            ? 'bg-orange-100 text-orange-700'
                            : inc.severity === 'MEDIUM'
                              ? 'bg-yellow-100 text-yellow-700'
                              : 'bg-accent-100 text-accent-700'
                      )}
                    >
                      {inc.severity}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">{inc.status}</span>
                  </div>
                  <button
                    onClick={() => deleteIncidentMutation.mutate(inc.id)}
                    disabled={deleteIncidentMutation.isPending}
                    className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
                    title={t('common.delete')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('monitoring.noIncidents', { defaultValue: 'No incidents' })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Certificate transparency */}
      {orgId && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.ctLogs', { defaultValue: 'Certificate Transparency' })}
            </span>
          </div>
          <div className="px-4 py-3 flex gap-2">
            <input
              type="text"
              value={ctDomain}
              onChange={(e) => setCtDomain(e.target.value)}
              placeholder={t('monitoring.monitorDomain', { defaultValue: 'example.com' })}
              className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            />
            <button
              onClick={() => ctMutation.mutate()}
              disabled={!ctDomain || ctMutation.isPending}
              className="rounded-lg bg-accent-500 px-3 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {t('common.add')}
            </button>
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {ctData?.monitors && ctData.monitors.length > 0 ? (
              ctData.monitors.map((m: any) => (
                <div key={m.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {m.domain}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">
                      {m.lastCheckedAt
                        ? new Date(m.lastCheckedAt).toLocaleString()
                        : t('common.never')}
                    </span>
                  </div>
                  <span className="text-xs text-zinc-500">
                    {Array.isArray(m.entries) ? `${m.entries.length} certs` : ''}
                  </span>
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('monitoring.noCtLogs', { defaultValue: 'No CT log monitors' })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Firewall rules */}
      {orgId && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.firewallRules', { defaultValue: 'Firewall Rules' })}
            </span>
            <button
              onClick={() => setShowFirewallForm(true)}
              className="flex items-center gap-1 rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600"
            >
              <Plus className="w-3 h-3" />
              {t('monitoring.newFirewallRule', { defaultValue: 'New rule' })}
            </button>
          </div>
          {showFirewallForm && (
            <div className="px-4 py-3 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50 grid grid-cols-2 gap-2">
              <input
                type="text"
                value={newFirewallRule.name}
                onChange={(e) => setNewFirewallRule((r) => ({ ...r, name: e.target.value }))}
                placeholder={t('monitoring.ruleName', { defaultValue: 'Rule name' })}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <select
                value={newFirewallRule.direction}
                onChange={(e) => setNewFirewallRule((r) => ({ ...r, direction: e.target.value }))}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="INGRESS">INGRESS</option>
                <option value="EGRESS">EGRESS</option>
              </select>
              <input
                type="text"
                value={newFirewallRule.source}
                onChange={(e) => setNewRule((r) => ({ ...r, source: e.target.value }))}
                placeholder="Source CIDR"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <input
                type="text"
                value={newFirewallRule.destination}
                onChange={(e) => setNewRule((r) => ({ ...r, destination: e.target.value }))}
                placeholder="Destination CIDR"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <input
                type="text"
                value={newFirewallRule.port}
                onChange={(e) => setNewRule((r) => ({ ...r, port: e.target.value }))}
                placeholder="Port"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <select
                value={newFirewallRule.protocol}
                onChange={(e) => setNewRule((r) => ({ ...r, protocol: e.target.value }))}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="tcp">tcp</option>
                <option value="udp">udp</option>
                <option value="icmp">icmp</option>
                <option value="any">any</option>
              </select>
              <select
                value={newFirewallRule.action}
                onChange={(e) => setNewRule((r) => ({ ...r, action: e.target.value }))}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="ALLOW">ALLOW</option>
                <option value="DENY">DENY</option>
              </select>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => setShowFirewallForm(false)}
                  className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-500"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={() => createFirewallMutation.mutate(newRule)}
                  disabled={
                    !newRule.name ||
                    !newFirewallRule.source ||
                    !newFirewallRule.destination ||
                    !newFirewallRule.port ||
                    createFirewallMutation.isPending
                  }
                  className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
                >
                  {createFirewallMutation.isPending ? t('common.loading') : t('common.create')}
                </button>
              </div>
            </div>
          )}
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {firewallData?.rules && firewallData.rules.length > 0 ? (
              firewallData.rules.map((rule: any) => (
                <div key={rule.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {rule.name}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">
                      {rule.direction} {rule.source} → {rule.destination}:{rule.port}/
                      {rule.protocol}
                    </span>
                    <span
                      className={clsx(
                        'ml-2 text-xs font-medium px-1.5 py-0.5 rounded',
                        rule.action === 'ALLOW'
                          ? 'bg-green-50 text-green-700'
                          : 'bg-red-50 text-red-700'
                      )}
                    >
                      {rule.action}
                    </span>
                  </div>
                  <button
                    onClick={() => deleteFirewallMutation.mutate(rule.id)}
                    disabled={deleteFirewallMutation.isPending}
                    className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
                    title={t('common.delete')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('monitoring.noFirewallRules', { defaultValue: 'No firewall rules' })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Prometheus metrics */}
      <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <span className="font-medium text-zinc-900 dark:text-white">
            {t('monitoring.prometheus', { defaultValue: 'Prometheus metrics' })}
          </span>
        </div>
        <div className="px-4 py-3 text-sm text-zinc-700 dark:text-zinc-300 space-y-2">
          <p>
            {t('monitoring.prometheusDesc', {
              defaultValue:
                'Scrape the /metrics endpoint to pull orchestrator metrics into Prometheus.',
            })}
          </p>
          <code className="block rounded bg-zinc-100 dark:bg-zinc-800 px-3 py-2 text-xs text-zinc-900 dark:text-white">
            {window.location.origin.replace(/^https?:\/\//, '').split(':')[0]}/metrics
          </code>
        </div>
      </div>

      {/* Uptime / SLA */}
      {orgId && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.uptime', { defaultValue: 'Uptime / SLA' })}
            </span>
            <div className="flex items-center gap-2">
              {[7, 30, 90].map((d) => (
                <button
                  key={d}
                  onClick={() => setUptimeDays(d)}
                  className={clsx(
                    'px-2 py-1 text-xs rounded transition-colors',
                    uptimeDays === d
                      ? 'bg-accent-600 text-white'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                  )}
                >
                  {d}d
                </button>
              ))}
            </div>
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {uptimeData?.uptime && uptimeData.uptime.length > 0 ? (
              uptimeData.uptime.map((entry: any) => (
                <div
                  key={`${entry.type}:${entry.id}`}
                  className="px-4 py-3 flex items-center justify-between"
                >
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {entry.name}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">{entry.type}</span>
                  </div>
                  <div className="text-right">
                    <div
                      className={clsx(
                        'text-sm font-bold',
                        (entry.uptime ?? 0) >= 99
                          ? 'text-green-600'
                          : (entry.uptime ?? 0) >= 95
                            ? 'text-yellow-600'
                            : 'text-red-600'
                      )}
                    >
                      {entry.uptime ?? 0}%
                    </div>
                    <div className="text-xs text-zinc-500">{entry.checks} checks</div>
                  </div>
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('monitoring.noUptime', { defaultValue: 'No uptime data yet' })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Resource usage */}
      {resourcesData && Object.keys(resourcesData.servers).length > 0 && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.resources')}
            </span>
            <div className="flex items-center gap-2">
              {[24, 48, 168, 720].map((h) => (
                <button
                  key={h}
                  onClick={() => setResourceHours(h)}
                  className={clsx(
                    'px-2 py-1 text-xs rounded transition-colors',
                    resourceHours === h
                      ? 'bg-accent-600 text-white'
                      : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                  )}
                >
                  {h >= 24 ? `${h / 24}d` : `${h}h`}
                </button>
              ))}
            </div>
          </div>
          <div className="p-4 space-y-6">
            {Object.entries(resourcesData.servers).map(([id, server]) => (
              <div key={id}>
                <h3 className="text-sm font-medium text-zinc-900 dark:text-white mb-3">
                  {server.name}
                </h3>
                <MetricChart
                  data={server.data}
                  metric="cpu"
                  color="#ef4444"
                  label={t('monitoring.cpu')}
                />
                <MetricChart
                  data={server.data}
                  metric="memory"
                  color="#f59e0b"
                  label={t('monitoring.memory')}
                />
                <MetricChart
                  data={server.data}
                  metric="disk"
                  color="#3b82f6"
                  label={t('monitoring.disk')}
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active alerts */}
      {alerts.length > 0 && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center gap-2">
            <Bell className="w-4 h-4 text-red-500" />
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.activeAlerts')}
            </span>
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {alerts.map((a: any) => (
              <div key={a.id} className="px-4 py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span
                    className={clsx(
                      'text-xs font-medium px-2 py-0.5 rounded-full',
                      SEVERITY_BADGE[a.severity as keyof typeof SEVERITY_BADGE]
                    )}
                  >
                    {a.severity}
                  </span>
                  <div>
                    <div className="text-sm font-medium text-zinc-900 dark:text-white">
                      {a.title}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {a.message} — {formatAge(a.firedAt, t)}
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => ackMutation.mutate(a.id)}
                  className="text-xs text-accent-600 hover:text-accent-500"
                >
                  {t('monitoring.acknowledge')}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Health grid */}
      <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden mb-6">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
          <span className="font-medium text-zinc-900 dark:text-white">
            {t('monitoring.healthStatus')}
          </span>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-200 dark:border-zinc-800">
              <th className="px-4 py-2 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('monitoring.target')}
              </th>
              <th className="px-4 py-2 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('monitoring.status')}
              </th>
              <th className="px-4 py-2 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('monitoring.latency')}
              </th>
              <th className="px-4 py-2 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('monitoring.lastCheck')}
              </th>
            </tr>
          </thead>
          <tbody>
            {health.map((h: any) => (
              <tr
                key={h.id}
                className="border-b border-zinc-100 dark:border-zinc-800 last:border-0"
              >
                <td className="px-4 py-2 text-zinc-900 dark:text-white">{h.targetName}</td>
                <td className="px-4 py-2">
                  {h.metadata?.pending ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      <Clock className="w-3 h-3" />
                      PENDING
                    </span>
                  ) : (
                    <span
                      className={clsx(
                        'inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full',
                        HEALTH_BADGE[h.status as keyof typeof HEALTH_BADGE]
                      )}
                    >
                      {h.status === 'UP' ? (
                        <CheckCircle className="w-3 h-3" />
                      ) : h.status === 'DOWN' ? (
                        <XCircle className="w-3 h-3" />
                      ) : (
                        <AlertTriangle className="w-3 h-3" />
                      )}
                      {h.status}
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 text-zinc-500">
                  {h.latencyMs ? `${h.latencyMs}ms` : '-'}
                </td>
                <td className="px-4 py-2 text-zinc-500">{formatAge(h.checkedAt, t)}</td>
              </tr>
            ))}
            {health.length === 0 && (
              <tr>
                <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                  {t('monitoring.noHealthData')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Notification channels */}
      <NotificationChannels />

      {/* Alert Rules */}
      <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <span className="font-medium text-zinc-900 dark:text-white">
            {t('monitoring.alertRules')}
          </span>
          <button
            onClick={() => setShowRuleForm(true)}
            className="flex items-center gap-1 rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600"
          >
            <Plus className="w-3 h-3" />
            {t('monitoring.newRule', { defaultValue: 'New rule' })}
          </button>
        </div>
        {showRuleForm && (
          <div className="px-4 py-3 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={newFirewallRule.name}
                onChange={(e) => setNewFirewallRule((r) => ({ ...r, name: e.target.value }))}
                placeholder={t('monitoring.ruleName', { defaultValue: 'Rule name' })}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <select
                value={newRule.targetType}
                onChange={(e) => setNewRule((r) => ({ ...r, targetType: e.target.value }))}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="SERVER">SERVER</option>
                <option value="SERVICE">SERVICE</option>
                <option value="QUEUE">QUEUE</option>
                <option value="BACKUP">BACKUP</option>
              </select>
            </div>
            <div className="grid grid-cols-4 gap-2">
              <input
                type="text"
                value={newRule.metric}
                onChange={(e) => setNewRule((r) => ({ ...r, metric: e.target.value }))}
                placeholder={t('monitoring.metric', { defaultValue: 'metric' })}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <select
                value={newRule.operator}
                onChange={(e) => setNewRule((r) => ({ ...r, operator: e.target.value }))}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="GT">&gt;</option>
                <option value="LT">&lt;</option>
                <option value="EQ">=</option>
                <option value="NEQ">!=</option>
              </select>
              <input
                type="number"
                value={newRule.threshold}
                onChange={(e) => setNewRule((r) => ({ ...r, threshold: Number(e.target.value) }))}
                placeholder={t('monitoring.threshold', { defaultValue: 'threshold' })}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <select
                value={newRule.severity}
                onChange={(e) => setNewRule((r) => ({ ...r, severity: e.target.value }))}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              >
                <option value="CRITICAL">CRITICAL</option>
                <option value="WARNING">WARNING</option>
                <option value="INFO">INFO</option>
              </select>
            </div>
            <div className="flex gap-2 justify-end">
              <button
                onClick={() => setShowRuleForm(false)}
                className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-500"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => createRuleMutation.mutate(newRule)}
                disabled={!newRule.name || createRuleMutation.isPending}
                className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
              >
                {createRuleMutation.isPending ? t('common.loading') : t('common.create')}
              </button>
            </div>
          </div>
        )}
        <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rules.map((r: any) => (
            <div key={r.id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                    {r.name}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-zinc-500 dark:text-zinc-500">
                    {r.metric} {r.operator} {r.threshold} · {t('monitoring.cooldown')}{' '}
                    {r.cooldownMinutes}m
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {RULE_CHANNELS.map((ch) => (
                    <button
                      key={ch}
                      onClick={() => toggleChannel(r, ch)}
                      className={clsx(
                        'h-4 rounded border px-1.5 text-[10px] font-medium transition-colors',
                        (r.channels ?? []).includes(ch)
                          ? 'border-accent-300 bg-accent-50 text-accent-700 dark:border-accent-800 dark:bg-accent-900/30 dark:text-accent-300'
                          : 'border-zinc-200 text-zinc-500 hover:border-zinc-300 dark:border-zinc-700 dark:text-zinc-500 dark:hover:border-zinc-600'
                      )}
                    >
                      {ch}
                    </button>
                  ))}
                </div>
              </div>
              <button
                onClick={() => toggleRule.mutate({ id: r.id, enabled: !r.enabled })}
                className={clsx(
                  'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
                  r.enabled ? 'bg-accent-600' : 'bg-zinc-300 dark:bg-zinc-600'
                )}
              >
                <span
                  className={clsx(
                    'inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform',
                    r.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                  )}
                />
              </button>
              <button
                onClick={() => deleteRuleMutation.mutate(r.id)}
                disabled={deleteRuleMutation.isPending}
                className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
                title={t('common.delete')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Maintenance windows */}
      {orgId && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('monitoring.maintenanceWindows', { defaultValue: 'Maintenance Windows' })}
            </span>
            <button
              onClick={() => setShowWindowForm(true)}
              className="flex items-center gap-1 rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600"
            >
              <Plus className="w-3 h-3" />
              {t('monitoring.newWindow', { defaultValue: 'New window' })}
            </button>
          </div>
          {showWindowForm && (
            <div className="px-4 py-3 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-800/50 space-y-2">
              <input
                type="text"
                value={newWindow.name}
                onChange={(e) => setNewWindow((w) => ({ ...w, name: e.target.value }))}
                placeholder={t('monitoring.windowName', { defaultValue: 'Window name' })}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="datetime-local"
                  value={newWindow.startsAt}
                  onChange={(e) => setNewWindow((w) => ({ ...w, startsAt: e.target.value }))}
                  className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                />
                <input
                  type="datetime-local"
                  value={newWindow.endsAt}
                  onChange={(e) => setNewWindow((w) => ({ ...w, endsAt: e.target.value }))}
                  className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={newWindow.recurring}
                  onChange={(e) => setNewWindow((w) => ({ ...w, recurring: e.target.checked }))}
                  className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                />
                {t('monitoring.recurring', { defaultValue: 'Recurring daily' })}
              </label>
              <div className="flex gap-2 justify-end">
                <button
                  onClick={() => setShowWindowForm(false)}
                  className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-500"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={() => createWindowMutation.mutate(newWindow)}
                  disabled={
                    !newWindow.name ||
                    !newWindow.startsAt ||
                    !newWindow.endsAt ||
                    createWindowMutation.isPending
                  }
                  className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
                >
                  {createWindowMutation.isPending ? t('common.loading') : t('common.create')}
                </button>
              </div>
            </div>
          )}
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {windowsData?.windows && windowsData.windows.length > 0 ? (
              windowsData.windows.map((w: any) => (
                <div key={w.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {w.name}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">
                      {new Date(w.startsAt).toLocaleString()} —{' '}
                      {new Date(w.endsAt).toLocaleString()}
                    </span>
                    {w.recurring && (
                      <span className="ml-2 text-xs text-accent-600">
                        {t('monitoring.recurring', { defaultValue: 'Recurring daily' })}
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => deleteWindowMutation.mutate(w.id)}
                    disabled={deleteWindowMutation.isPending}
                    className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
                    title={t('common.delete')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-500">
                {t('monitoring.noWindows', { defaultValue: 'No maintenance windows' })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
