import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { StatusBadge } from '../components/StatusBadge';
import { JobLogs } from '../components/JobLogs';
import { CardSkeleton } from '../components/Skeleton';
import {
  Boxes,
  ExternalLink,
  Globe,
  Trash2,
  ChevronDown,
  ChevronUp,
  Play,
  Square,
  RotateCcw,
  GitBranch,
  PlayCircle,
} from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import clsx from 'clsx';

const ACTIVE_STATUSES = ['DEPLOYING', 'DESTROYING', 'CONNECTING', 'HARDENING'];

function getAdminUrl(service: any, domain: string): string | null {
  if (!service.catalogSlug || !domain) return null;
  const config = service.config as Record<string, unknown> | null;
  const customHostname = config?.hostname as string | undefined;
  if (customHostname) {
    // If hostname already contains a dot, it's a full domain (e.g. auth.example.com)
    return customHostname.includes('.')
      ? `https://${customHostname}`
      : `https://${customHostname}.${domain}`;
  }
  return `https://${service.catalogSlug}.${domain}`;
}

export default function Services() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [confirmBulkAction, setConfirmBulkAction] = useState<{
    action: 'start' | 'stop' | 'restart' | 'destroy';
    ids: string[];
  } | null>(null);
  const [expandedLogs, setExpandedLogs] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showGraph, setShowGraph] = useState(false);
  const [tagFilter, setTagFilter] = useState<string | null>(null);

  const { data: orgSettings } = useQuery({
    queryKey: ['org-settings', orgId],
    queryFn: () => api.get<Record<string, any>>(`/orgs/${orgId}/settings`),
    enabled: !!orgId,
  });
  const domain = orgSettings?.domain || '';

  const { data, isLoading } = useQuery({
    queryKey: ['services', orgId],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${orgId}`),
    enabled: !!orgId,
    refetchInterval: (query) => {
      const services = query.state.data?.services || [];
      return services.some((s: any) => ACTIVE_STATUSES.includes(s.status)) ? 3000 : false;
    },
  });

  const { data: graphData } = useQuery({
    queryKey: ['services-graph', orgId],
    queryFn: () =>
      api.get<{ nodes: any[]; edges: any[]; order: string[] | null; cycle: boolean }>(
        `/services/org/${orgId}/graph`
      ),
    enabled: !!orgId,
  });

  const deployChainMutation = useMutation({
    mutationFn: () => api.post<{ jobIds: string[] }>(`/services/org/${orgId}/deploy-chain`),
    onSuccess: (data) => {
      toast.success(
        t('services.deployChainStarted', {
          defaultValue: 'Deploy chain started',
          count: data.jobIds.length,
        })
      );
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const destroyMutation = useMutation({
    mutationFn: (serviceId: string) => api.del(`/services/${serviceId}`),
    onSuccess: () => {
      toast.success(t('services.destroyStarted'));
      setConfirmId(null);
      queryClient.invalidateQueries({ queryKey: ['services', orgId] });
    },
    onError: (err: Error) => {
      toast.error(err.message);
      setConfirmId(null);
    },
  });

  const bulkActionMutation = useMutation({
    mutationFn: (data: { action: 'start' | 'stop' | 'restart' | 'destroy'; ids: string[] }) =>
      api.post<{ queued: number }>(`/services/org/${orgId}/bulk-action`, {
        ids: data.ids,
        action: data.action,
      }),
    onSuccess: (res, vars) => {
      toast.success(t('services.bulkQueued', { count: res.queued, action: vars.action }));
      setSelected(new Set());
      setConfirmBulkAction(null);
      queryClient.invalidateQueries({ queryKey: ['services', orgId] });
    },
    onError: (err: Error) => {
      toast.error(err.message);
      setConfirmBulkAction(null);
    },
  });

  const services = data?.services || [];
  const allTags = Array.from(new Set(services.flatMap((s: any) => s.tags || []))).sort();
  const filteredServices = tagFilter
    ? services.filter((s: any) => (s.tags || []).includes(tagFilter))
    : services;
  const allSelected = filteredServices.length > 0 && selected.size === filteredServices.length;

  const toggleSelectAll = () => {
    if (allSelected) setSelected(new Set());
    else setSelected(new Set(filteredServices.map((s: any) => s.id)));
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
          {t('services.title')}
        </h1>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowGraph((s) => !s)}
            className={clsx(
              'flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors',
              showGraph
                ? 'bg-accent-600 text-white hover:bg-accent-700'
                : 'bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800'
            )}
          >
            <GitBranch className="w-4 h-4" />
            {t('services.dependencies', { defaultValue: 'Dependencies' })}
          </button>
          <button
            onClick={() => deployChainMutation.mutate()}
            disabled={deployChainMutation.isPending || graphData?.cycle}
            className="flex items-center gap-2 rounded-lg bg-white dark:bg-zinc-900 px-4 py-2 text-sm font-medium text-zinc-700 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-50"
          >
            <PlayCircle className="w-4 h-4" />
            {t('services.deployChain', { defaultValue: 'Deploy chain' })}
          </button>
          <Link
            to="/marketplace"
            className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 transition-colors"
          >
            {t('common.deploy')}
          </Link>
        </div>
      </div>

      {showGraph && graphData && (
        <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 p-4 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-medium text-zinc-900 dark:text-white">
              {t('services.dependencyGraph')}
            </h2>
            {graphData.cycle && (
              <span className="text-xs text-red-600 dark:text-red-400">
                {t('services.dependencyCycle')}
              </span>
            )}
          </div>
          <DependencyGraph nodes={graphData.nodes} edges={graphData.edges} />
          {graphData.order && (
            <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-500">
              {t('services.startupOrder')}:{' '}
              {graphData.order
                .map((id) => graphData.nodes.find((n) => n.id === id)?.name || id)
                .join(' → ')}
            </p>
          )}
        </div>
      )}

      {allTags.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-sm text-zinc-500 dark:text-zinc-500">{t('services.tags')}:</span>
          <button
            onClick={() => setTagFilter(null)}
            className={clsx(
              'px-2 py-1 text-xs rounded-full transition-colors',
              tagFilter === null
                ? 'bg-accent-600 text-white'
                : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
            )}
          >
            {t('common.all')}
          </button>
          {allTags.map((tag) => (
            <button
              key={tag}
              onClick={() => setTagFilter(tag === tagFilter ? null : tag)}
              className={clsx(
                'px-2 py-1 text-xs rounded-full transition-colors',
                tagFilter === tag
                  ? 'bg-accent-600 text-white'
                  : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
              )}
            >
              {tag}
            </button>
          ))}
        </div>
      )}

      {filteredServices.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-xl bg-white dark:bg-zinc-900 p-3 border border-zinc-200 dark:border-zinc-800">
          <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleSelectAll}
              className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
            />
            {selected.size > 0
              ? t('services.selected', { count: selected.size })
              : t('services.selectAll')}
          </label>

          {selected.size > 0 && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button
                onClick={() => setConfirmBulkAction({ action: 'start', ids: Array.from(selected) })}
                className="flex items-center gap-1 rounded-lg bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-700"
              >
                <Play className="w-3.5 h-3.5" />
                {t('common.start')}
              </button>
              <button
                onClick={() => setConfirmBulkAction({ action: 'stop', ids: Array.from(selected) })}
                className="flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-sm text-white hover:bg-amber-700"
              >
                <Square className="w-3.5 h-3.5" />
                {t('common.stop')}
              </button>
              <button
                onClick={() =>
                  setConfirmBulkAction({ action: 'restart', ids: Array.from(selected) })
                }
                className="flex items-center gap-1 rounded-lg bg-accent-600 px-3 py-1.5 text-sm text-white hover:bg-accent-700"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t('common.restart')}
              </button>
              <button
                onClick={() =>
                  setConfirmBulkAction({ action: 'destroy', ids: Array.from(selected) })
                }
                className="flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t('common.destroy')}
              </button>
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : filteredServices.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-12 text-center border border-zinc-200 dark:border-zinc-800">
          <Boxes className="mx-auto h-12 w-12 text-zinc-500 dark:text-zinc-600" />
          <p className="mt-3 text-zinc-500 dark:text-zinc-500">
            {tagFilter ? t('services.noServicesForTag') : t('services.noServices')}
          </p>
          <Link
            to="/marketplace"
            className="mt-4 inline-flex items-center gap-2 text-accent-600 hover:text-accent-500"
          >
            {t('common.deploy')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {filteredServices.map((service: any) => {
            const adminUrl = getAdminUrl(service, domain);
            const isActive = ACTIVE_STATUSES.includes(service.status);
            const hasLogs = isActive && service.activeJobId;
            const isExpanded = expandedLogs.has(service.id);

            const toggleLogs = () => {
              setExpandedLogs((prev) => {
                const next = new Set(prev);
                if (next.has(service.id)) next.delete(service.id);
                else next.add(service.id);
                return next;
              });
            };

            return (
              <div
                key={service.id}
                className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800"
              >
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={selected.has(service.id)}
                      onChange={() => toggleSelect(service.id)}
                      className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                    />
                    <Link
                      to={`/services/${service.id}`}
                      className="text-lg font-semibold text-zinc-900 dark:text-white hover:text-accent-600 dark:hover:text-accent-400 transition-colors truncate"
                    >
                      {service.name}
                    </Link>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={service.status} />
                    {hasLogs && (
                      <button
                        onClick={toggleLogs}
                        className="p-1 rounded-md text-zinc-500 hover:text-zinc-600 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors"
                        title={t('services.logs')}
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-4 h-4" />
                        ) : (
                          <ChevronDown className="w-4 h-4" />
                        )}
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-sm text-zinc-500 dark:text-zinc-500 mb-1">
                  {service.catalogSlug}
                </p>

                {(service.tags || []).length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-3">
                    {(service.tags || []).map((tag: string) => (
                      <button
                        key={tag}
                        onClick={() => setTagFilter(tag === tagFilter ? null : tag)}
                        className={clsx(
                          'px-2 py-0.5 text-[10px] rounded-full transition-colors',
                          tagFilter === tag
                            ? 'bg-accent-600 text-white'
                            : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-500 hover:bg-zinc-200 dark:hover:bg-zinc-700'
                        )}
                      >
                        {tag}
                      </button>
                    ))}
                  </div>
                )}

                {service.ipAddress && (
                  <div className="flex items-center gap-1.5 text-sm text-zinc-500 dark:text-zinc-500 mb-4">
                    <Globe className="w-3.5 h-3.5" />
                    {service.ipAddress}
                  </div>
                )}

                {service.server && (
                  <p className="text-xs text-zinc-500 dark:text-zinc-500 mb-4">
                    {service.server.name}
                  </p>
                )}

                {/* Inline job logs */}
                {hasLogs && isExpanded && (
                  <div className="mb-4">
                    <JobLogs jobId={service.activeJobId} />
                  </div>
                )}

                <div className="flex items-center gap-2 mt-auto pt-2 border-t border-zinc-100 dark:border-zinc-800">
                  <Link
                    to={`/services/${service.id}`}
                    className="text-sm text-accent-600 hover:text-accent-500 dark:text-accent-400 dark:hover:text-accent-300"
                  >
                    {t('services.details')}
                  </Link>

                  <div className="ml-auto flex items-center gap-2">
                    {adminUrl && service.status === 'RUNNING' && (
                      <a
                        href={adminUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 rounded-lg bg-accent-600 px-3 py-1.5 text-sm text-white hover:bg-accent-700 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {t('services.admin')}
                      </a>
                    )}
                    {['STOPPED', 'DEPLOYING', 'ERROR'].includes(service.status) && (
                      <button
                        onClick={() => setConfirmId(service.id)}
                        className="flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        {t('common.destroy')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Destroy confirmation modal with password verification */}
      <ConfirmModal
        open={!!confirmId}
        onClose={() => setConfirmId(null)}
        onConfirm={() => {}}
        onConfirmWithPassword={() => {
          if (confirmId) {
            destroyMutation.mutate(confirmId);
            setConfirmId(null);
          }
        }}
        title={t('common.destroy')}
        message={t('services.destroyConfirm', {
          defaultValue:
            'This will permanently destroy the service and its VM. This action cannot be undone.',
        })}
        confirmLabel={t('common.destroy')}
        requirePassword
        loading={destroyMutation.isPending}
      />

      {/* Bulk action confirmation modal */}
      <ConfirmModal
        open={!!confirmBulkAction}
        onClose={() => setConfirmBulkAction(null)}
        onConfirm={() => {}}
        onConfirmWithPassword={() => {
          if (confirmBulkAction) {
            bulkActionMutation.mutate(confirmBulkAction);
          }
        }}
        title={t('services.bulkConfirmTitle', { defaultValue: 'Confirm bulk action' })}
        message={t('services.bulkConfirmMessage', {
          action: confirmBulkAction?.action || '',
          count: confirmBulkAction?.ids.length || 0,
          defaultValue: `Are you sure you want to ${confirmBulkAction?.action} ${confirmBulkAction?.ids.length} services?`,
        })}
        confirmLabel={t('common.confirm')}
        requirePassword
        loading={bulkActionMutation.isPending}
      />
    </div>
  );
}

function DependencyGraph({
  nodes,
  edges,
}: {
  nodes: any[];
  edges: { from: string; to: string }[];
}) {
  const width = 600;
  const height = Math.max(200, nodes.length * 60);
  const nodePositions = new Map<string, { x: number; y: number }>();
  const cols = Math.ceil(Math.sqrt(nodes.length));
  nodes.forEach((n, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    nodePositions.set(n.id, {
      x: 60 + col * ((width - 120) / Math.max(1, cols - 1 || 1)),
      y: 40 + row * ((height - 80) / Math.max(1, Math.ceil(nodes.length / cols) - 1 || 1)),
    });
  });

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-64">
      {edges.map((e, i) => {
        const from = nodePositions.get(e.from);
        const to = nodePositions.get(e.to);
        if (!from || !to) return null;
        return (
          <line
            key={i}
            x1={from.x}
            y1={from.y}
            x2={to.x}
            y2={to.y}
            stroke="#9ca3af"
            strokeWidth="1.5"
            markerEnd="url(#arrow)"
          />
        );
      })}
      <defs>
        <marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
          <path d="M0,0 L6,3 L0,6 Z" fill="#9ca3af" />
        </marker>
      </defs>
      {nodes.map((n) => {
        const pos = nodePositions.get(n.id)!;
        return (
          <g key={n.id} transform={`translate(${pos.x},${pos.y})`}>
            <circle r="8" className={n.status === 'RUNNING' ? 'fill-green-500' : 'fill-zinc-400'} />
            <text x="12" y="4" className="text-xs fill-zinc-700 dark:fill-zinc-300">
              {n.name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
