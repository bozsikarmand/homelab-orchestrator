import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { StatusBadge } from '../components/StatusBadge';
import { CardSkeleton } from '../components/Skeleton';
import { Modal } from '../components/ui/Modal';
import { ArrowLeft, Play, Shield, PlusCircle, Server } from 'lucide-react';

export default function ServerDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showVmModal, setShowVmModal] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['server', id],
    queryFn: () => api.get<{ server: any }>(`/servers/${id}`),
    enabled: !!id,
  });

  const adoptMutation = useMutation({
    mutationFn: () => api.post(`/servers/${id}/adopt`),
    onSuccess: () => {
      toast.success(t('servers.adoptStarted'));
      queryClient.invalidateQueries({ queryKey: ['server', id] });
      queryClient.invalidateQueries({ queryKey: ['servers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const hardenMutation = useMutation({
    mutationFn: () => api.post(`/servers/${id}/harden`),
    onSuccess: () => {
      toast.success(t('servers.hardenStarted'));
      queryClient.invalidateQueries({ queryKey: ['server', id] });
    },
    onError: (err) => toast.error(err.message),
  });

  const { data: vmsData, isLoading: vmsLoading } = useQuery({
    queryKey: ['server-vms', id],
    queryFn: () => api.get<{ vms: any[] }>(`/servers/${id}/vms`),
    enabled: !!id && showVmModal,
  });

  const adoptVmMutation = useMutation({
    mutationFn: ({ vm, orgId }: { vm: any; orgId: string }) => api.post('/services/adopt', {
      orgId,
      serverId: id,
      vmId: Number(vm.id),
      name: vm.name,
    }),
    onSuccess: (_data, variables) => {
      toast.success(t('servers.vmAdopted'));
      queryClient.invalidateQueries({ queryKey: ['server-vms', id] });
      queryClient.invalidateQueries({ queryKey: ['server', id] });
      queryClient.invalidateQueries({ queryKey: ['services', variables.orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  if (isLoading) {
    return (
      <div className="space-y-6">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  const server = data?.server;
  if (!server) {
    return <p className="text-gray-500 dark:text-gray-400">{t('servers.notFound')}</p>;
  }

  return (
    <div>
      <Link to="/servers" className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 mb-6">
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </Link>

      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{server.name}</h1>
          <p className="text-gray-500 dark:text-gray-400">{server.ipAddress}</p>
        </div>
        <div className="flex items-center gap-3">
          {server.status === 'PENDING' && (
            <button
              onClick={() => adoptMutation.mutate()}
              disabled={adoptMutation.isPending}
              className="flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              <Play className="w-4 h-4" />
              {t('servers.adopt')}
            </button>
          )}
          {server.status === 'CONNECTED' && !server.hardened && (
            <button
              onClick={() => hardenMutation.mutate()}
              disabled={hardenMutation.isPending}
              className="flex items-center gap-2 rounded-lg bg-yellow-600 px-4 py-2 text-sm font-medium text-white hover:bg-yellow-700 disabled:opacity-50"
            >
              <Shield className="w-4 h-4" />
              {t('servers.harden')}
            </button>
          )}
          {server.status === 'CONNECTED' && server.provider?.type === 'PROXMOX' && (
            <button
              onClick={() => setShowVmModal(true)}
              className="flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
            >
              <PlusCircle className="w-4 h-4" />
              {t('servers.importVms')}
            </button>
          )}
          <StatusBadge status={server.status} />
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Server Info */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('servers.info')}</h2>
          <dl className="space-y-3">
            {[
              [t('servers.sshUser'), server.sshUser],
              [t('servers.hardened'), server.hardened ? t('common.yes') : t('common.no')],
              ...(server.cpuCores ? [
                [t('servers.cores'), server.cpuCores],
                [t('servers.memory'), `${Math.round((server.memoryMB || 0) / 1024)} GB`],
                [t('servers.disk'), `${server.diskGB} GB`],
              ] : []),
            ].map(([label, value]) => (
              <div key={String(label)} className="flex justify-between">
                <dt className="text-sm text-gray-500 dark:text-gray-400">{label}</dt>
                <dd className="text-sm font-medium text-gray-900 dark:text-white">{value}</dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Services */}
        <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('servers.services')}</h2>
          {!server.services?.length ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">{t('services.noServices')}</p>
          ) : (
            <ul className="space-y-2">
              {server.services.map((svc: any) => (
                <li key={svc.id}>
                  <Link
                    to={`/services/${svc.id}`}
                    className="flex items-center justify-between rounded-lg bg-gray-50 dark:bg-gray-800 p-3 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  >
                    <div>
                      <div className="text-sm font-medium text-gray-900 dark:text-white">{svc.name}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400">{svc.ipAddress || svc.catalogSlug}</div>
                    </div>
                    <StatusBadge status={svc.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Recent Jobs */}
      {server.jobs?.length > 0 && (
        <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="mb-4 text-lg font-semibold text-gray-900 dark:text-white">{t('dashboard.recentJobs')}</h2>
          <div className="space-y-2">
            {server.jobs.map((job: any) => (
              <div key={job.id} className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
                <span className="text-sm text-gray-700 dark:text-gray-300">{t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}</span>
                <StatusBadge status={job.status} />
              </div>
            ))}
          </div>
        </div>
      )}

      <Modal
        open={showVmModal}
        onClose={() => setShowVmModal(false)}
        title={t('servers.importVmsTitle')}
        maxWidth="lg"
      >
        {vmsLoading ? (
          <div className="space-y-3">
            <CardSkeleton />
            <CardSkeleton />
          </div>
        ) : !vmsData?.vms?.length ? (
          <p className="text-gray-500 dark:text-gray-400">{t('servers.noVmsToImport')}</p>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {vmsData.vms.map((vm: any) => (
              <div
                key={vm.id}
                className="flex items-center justify-between rounded-lg bg-gray-50 dark:bg-gray-800 p-3"
              >
                <div className="flex items-center gap-3">
                  <Server className="w-5 h-5 text-gray-400" />
                  <div>
                    <div className="font-medium text-gray-900 dark:text-white">{vm.name}</div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      VMID: {vm.id} · {vm.type} · {vm.cores} cores · {Math.round((vm.memoryMB || 0) / 1024)} GB
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => adoptVmMutation.mutate({ vm, orgId: server.orgId })}
                  disabled={adoptVmMutation.isPending}
                  className="flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  <PlusCircle className="w-4 h-4" />
                  {t('servers.adoptVm')}
                </button>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
