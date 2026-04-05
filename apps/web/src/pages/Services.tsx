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
import { Boxes, ExternalLink, Globe, Trash2, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';

const ACTIVE_STATUSES = ['DEPLOYING', 'DESTROYING', 'CONNECTING', 'HARDENING'];

function getAdminUrl(service: any, domain: string): string | null {
  if (!service.catalogSlug || !domain) return null;
  const config = service.config as Record<string, unknown> | null;
  const customHostname = config?.hostname as string | undefined;
  if (customHostname) {
    // If hostname already contains a dot, it's a full domain (e.g. auth.example.com)
    return customHostname.includes('.') ? `https://${customHostname}` : `https://${customHostname}.${domain}`;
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
  const [expandedLogs, setExpandedLogs] = useState<Set<string>>(new Set());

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

  const services = data?.services || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t('services.title')}</h1>
        <Link
          to="/marketplace"
          className="flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 transition-colors"
        >
          {t('common.deploy')}
        </Link>
      </div>

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : services.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-gray-900 p-12 text-center border border-gray-200 dark:border-gray-800">
          <Boxes className="mx-auto h-12 w-12 text-gray-400 dark:text-gray-600" />
          <p className="mt-3 text-gray-500 dark:text-gray-400">{t('services.noServices')}</p>
          <Link
            to="/marketplace"
            className="mt-4 inline-flex items-center gap-2 text-brand-600 hover:text-brand-500"
          >
            {t('common.deploy')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {services.map((service: any) => {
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
                className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800"
              >
                <div className="flex items-center justify-between mb-3">
                  <Link
                    to={`/services/${service.id}`}
                    className="text-lg font-semibold text-gray-900 dark:text-white hover:text-brand-600 dark:hover:text-brand-400 transition-colors"
                  >
                    {service.name}
                  </Link>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={service.status} />
                    {hasLogs && (
                      <button
                        onClick={toggleLogs}
                        className="p-1 rounded-md text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                        title={t('services.logs')}
                      >
                        {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    )}
                  </div>
                </div>

                <p className="text-sm text-gray-500 dark:text-gray-400 mb-1">
                  {service.catalogSlug}
                </p>

                {service.ipAddress && (
                  <div className="flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400 mb-4">
                    <Globe className="w-3.5 h-3.5" />
                    {service.ipAddress}
                  </div>
                )}

                {service.server && (
                  <p className="text-xs text-gray-400 dark:text-gray-500 mb-4">
                    {service.server.name}
                  </p>
                )}

                {/* Inline job logs */}
                {hasLogs && isExpanded && (
                  <div className="mb-4">
                    <JobLogs jobId={service.activeJobId} />
                  </div>
                )}

                <div className="flex items-center gap-2 mt-auto pt-2 border-t border-gray-100 dark:border-gray-800">
                  <Link
                    to={`/services/${service.id}`}
                    className="text-sm text-brand-600 hover:text-brand-500 dark:text-brand-400 dark:hover:text-brand-300"
                  >
                    {t('services.details')}
                  </Link>

                  <div className="ml-auto flex items-center gap-2">
                    {adminUrl && service.status === 'RUNNING' && (
                      <a
                        href={adminUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {t('services.admin')}
                      </a>
                    )}
                    {service.status !== 'DESTROYING' && (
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

      {/* Destroy confirmation modal */}
      {confirmId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={() => setConfirmId(null)}>
          <div
            className="mx-4 w-full max-w-md rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-4">
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-red-100 dark:bg-red-900/30">
                <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
              </div>
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                {t('common.destroy')}
              </h3>
            </div>
            <p className="mb-6 text-sm text-gray-500 dark:text-gray-400">
              {t('services.destroyConfirm', 'This will permanently destroy the service and its VM. This action cannot be undone.')}
            </p>
            <div className="flex justify-end gap-3">
              <button
                onClick={() => setConfirmId(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => destroyMutation.mutate(confirmId)}
                disabled={destroyMutation.isPending}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
              >
                {destroyMutation.isPending ? t('common.loading') : t('common.destroy')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
