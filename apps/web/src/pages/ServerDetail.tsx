import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useState, useEffect } from 'react';

const SERVICE_TYPES = [
  { value: 'generic', label: 'Generic / No route' },
  { value: 'prometheus', label: 'Prometheus + Grafana' },
  { value: 'keycloak', label: 'Keycloak' },
  { value: 'traefik', label: 'Traefik' },
  { value: 'openbao', label: 'OpenBao' },
  { value: 'minecraft', label: 'Minecraft' },
  { value: 'apex-web', label: 'Oracle APEX Web / ORDS' },
  { value: 'custom', label: 'Custom hostname + port' },
];
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { useAuth } from '../lib/auth';
import { useJobLogs } from '../hooks/useJobLogs';
import { StatusBadge } from '../components/StatusBadge';
import { CardSkeleton } from '../components/Skeleton';
import { Modal } from '../components/ui/Modal';
import {
  ArrowLeft,
  Play,
  Shield,
  PlusCircle,
  Server,
  Wrench,
  Eraser,
  KeyRound,
  Trash2,
  Plus,
} from 'lucide-react';
import clsx from 'clsx';

export default function ServerDetail() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const [showVmModal, setShowVmModal] = useState(false);
  const [vmServiceTypes, setVmServiceTypes] = useState<Record<number, string>>({});
  const [vmCustomHostnames, setVmCustomHostnames] = useState<Record<number, string>>({});
  const [vmCustomPorts, setVmCustomPorts] = useState<Record<number, string>>({});

  const { data, isLoading } = useQuery({
    queryKey: ['server', id],
    queryFn: () => api.get<{ server: any }>(`/servers/${id}`),
    enabled: !!id,
  });

  const adoptMutation = useMutation({
    mutationFn: () => api.post<{ job: { id: string } }>(`/servers/${id}/adopt`),
    onSuccess: (data) => {
      toast.success(t('servers.adoptStarted'));
      setPendingJobId(data.job.id);
      queryClient.invalidateQueries({ queryKey: ['server', id] });
      queryClient.invalidateQueries({ queryKey: ['servers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const hardenMutation = useMutation({
    mutationFn: () => api.post<{ job: { id: string } }>(`/servers/${id}/harden`),
    onSuccess: (data) => {
      toast.success(t('servers.hardenStarted'));
      setPendingJobId(data.job.id);
      queryClient.invalidateQueries({ queryKey: ['server', id] });
    },
    onError: (err) => toast.error(err.message),
  });

  const maintenanceMutation = useMutation({
    mutationFn: (enabled: boolean) => api.patch(`/servers/${id}/maintenance`, { enabled }),
    onSuccess: () => {
      toast.success(t('servers.maintenanceToggled'));
      queryClient.invalidateQueries({ queryKey: ['server', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const cleanupMutation = useMutation({
    mutationFn: () => api.post<{ jobId: string }>(`/servers/${id}/cleanup`),
    onSuccess: () => {
      toast.success(t('servers.cleanupStarted'));
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rotateSshKeyMutation = useMutation({
    mutationFn: () => api.post<{ jobId: string }>(`/servers/${id}/rotate-ssh-key`),
    onSuccess: () => {
      toast.success(t('servers.sshKeyRotationStarted'));
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const [showSnapshotForm, setShowSnapshotForm] = useState(false);
  const [newSnapshot, setNewSnapshot] = useState({
    vmId: '',
    name: '',
    cronExpression: '',
    retentionCount: 3,
  });
  const [pendingJobId, setPendingJobId] = useState<string | null>(null);

  const createSnapshotScheduleMutation = useMutation({
    mutationFn: (data: any) => api.post(`/servers/${id}/snapshot-schedules`, data),
    onSuccess: () => {
      toast.success(t('servers.snapshotScheduleCreated'));
      setShowSnapshotForm(false);
      setNewSnapshot({ vmId: '', name: '', cronExpression: '', retentionCount: 3 });
      queryClient.invalidateQueries({ queryKey: ['snapshot-schedules', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteSnapshotScheduleMutation = useMutation({
    mutationFn: (scheduleId: string) =>
      api.delete(`/servers/${id}/snapshot-schedules/${scheduleId}`),
    onSuccess: () => {
      toast.success(t('servers.snapshotScheduleDeleted'));
      queryClient.invalidateQueries({ queryKey: ['snapshot-schedules', id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const [costForm, setCostForm] = useState({ costPerHour: '0', costCurrency: 'EUR' });
  const costMutation = useMutation({
    mutationFn: () =>
      api.patch(`/servers/${id}/cost`, {
        costPerHour: parseFloat(costForm.costPerHour) || 0,
        costCurrency: costForm.costCurrency,
      }),
    onSuccess: () => {
      toast.success(t('servers.costSaved'));
      queryClient.invalidateQueries({ queryKey: ['server', id] });
      queryClient.invalidateQueries({ queryKey: ['org-costs', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const { data: vmsData, isLoading: vmsLoading } = useQuery({
    queryKey: ['server-vms', id],
    queryFn: () => api.get<{ vms: any[] }>(`/servers/${id}/vms`),
    enabled: !!id && showVmModal,
  });

  const { data: snapshotSchedulesData } = useQuery({
    queryKey: ['snapshot-schedules', id],
    queryFn: () => api.get<{ schedules: any[] }>(`/servers/${id}/snapshot-schedules`),
    enabled: !!id && data?.server?.provider?.type === 'PROXMOX',
  });

  useEffect(() => {
    const server = data?.server;
    if (server) {
      setCostForm({
        costPerHour: String(server.costPerHour || 0),
        costCurrency: server.costCurrency || 'EUR',
      });
    }
  }, [data?.server?.costPerHour, data?.server?.costCurrency]);

  const { isComplete: pendingJobComplete } = useJobLogs(pendingJobId);

  useEffect(() => {
    if (pendingJobComplete && pendingJobId) {
      queryClient.invalidateQueries({ queryKey: ['server', id] });
      queryClient.invalidateQueries({ queryKey: ['servers'] });
      setPendingJobId(null);
    }
  }, [pendingJobComplete, pendingJobId, queryClient, id]);

  const adoptVmMutation = useMutation({
    mutationFn: ({
      vm,
      orgId,
      serviceType,
      customHostname,
      customPort,
    }: {
      vm: any;
      orgId: string;
      serviceType: string;
      customHostname?: string;
      customPort?: number;
    }) =>
      api.post('/services/adopt', {
        orgId,
        serverId: id,
        vmId: Number(vm.id),
        name: vm.name,
        serviceType,
        ...(serviceType === 'custom' ? { customHostname, customPort } : {}),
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
    return <p className="text-zinc-500 dark:text-zinc-400">{t('servers.notFound')}</p>;
  }

  return (
    <div>
      <Link
        to="/servers"
        className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 mb-6"
      >
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </Link>

      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{server.name}</h1>
          <p className="text-zinc-500 dark:text-zinc-400">{server.ipAddress}</p>
        </div>
        <div className="flex items-center gap-3">
          {server.status === 'PENDING' && (
            <button
              onClick={() => adoptMutation.mutate()}
              disabled={adoptMutation.isPending}
              className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              <Play className="w-4 h-4" />
              {t('servers.adopt')}
            </button>
          )}
          {/* READY is the normal operational state for a managed server;
              CONNECTED is kept for compatibility with provider-linked
              servers. The button was unreachable while status was READY. */}
          {(server.status === 'READY' || server.status === 'CONNECTED') && !server.hardened && (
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
              className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
            >
              <PlusCircle className="w-4 h-4" />
              {t('servers.importVms')}
            </button>
          )}
          <button
            onClick={() => maintenanceMutation.mutate(!server.maintenanceMode)}
            disabled={maintenanceMutation.isPending}
            className={clsx(
              'flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50',
              server.maintenanceMode
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-zinc-600 hover:bg-zinc-700'
            )}
            title={
              server.maintenanceMode
                ? t('servers.maintenanceOnDesc')
                : t('servers.maintenanceOffDesc')
            }
          >
            <Wrench className="w-4 h-4" />
            {server.maintenanceMode ? t('servers.maintenanceOn') : t('servers.maintenanceOff')}
          </button>
          <button
            onClick={() => cleanupMutation.mutate()}
            disabled={cleanupMutation.isPending}
            className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            title={t('servers.cleanupDesc')}
          >
            <Eraser className="w-4 h-4" />
            {t('servers.cleanup')}
          </button>
          <button
            onClick={() => rotateSshKeyMutation.mutate()}
            disabled={rotateSshKeyMutation.isPending}
            className="flex items-center gap-2 rounded-lg bg-zinc-600 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50"
            title={t('servers.rotateSshKeyDesc')}
          >
            <KeyRound className="w-4 h-4" />
            {t('servers.rotateSshKey')}
          </button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Server Info */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-white">
            {t('servers.info')}
          </h2>
          <dl className="space-y-3">
            {[
              [t('servers.sshUser'), server.sshUser],
              [t('servers.region', { defaultValue: 'Region' }), server.region || '-'],
              [t('servers.hardened'), server.hardened ? t('common.yes') : t('common.no')],
              [
                t('servers.monthlyCost'),
                `${(Number(server.costPerHour || 0) * 730).toFixed(2)} ${server.costCurrency || 'EUR'}`,
              ],
              ...(server.cpuCores
                ? [
                    [t('servers.cores'), server.cpuCores],
                    [t('servers.memory'), `${Math.round((server.memoryMB || 0) / 1024)} GB`],
                    [t('servers.disk'), `${server.diskGB} GB`],
                  ]
                : []),
            ].map(([label, value]) => (
              <div key={String(label)} className="flex justify-between">
                <dt className="text-sm text-zinc-500 dark:text-zinc-400">{label}</dt>
                <dd className="text-sm font-medium text-zinc-900 dark:text-white">{value}</dd>
              </div>
            ))}
          </dl>

          <div className="mt-4 pt-4 border-t border-zinc-100 dark:border-zinc-800">
            <label className="block text-xs font-medium text-zinc-500 dark:text-zinc-400 mb-1">
              {t('servers.costPerHour')}
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                step="0.0001"
                value={costForm.costPerHour}
                onChange={(e) => setCostForm((f) => ({ ...f, costPerHour: e.target.value }))}
                className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-1.5 text-sm text-zinc-900 dark:text-white"
              />
              <input
                type="text"
                value={costForm.costCurrency}
                onChange={(e) =>
                  setCostForm((f) => ({ ...f, costCurrency: e.target.value.toUpperCase() }))
                }
                className="w-20 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-1.5 text-sm text-zinc-900 dark:text-white"
                maxLength={3}
              />
              <button
                onClick={() => costMutation.mutate()}
                disabled={costMutation.isPending}
                className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
              >
                {t('common.save')}
              </button>
            </div>
          </div>
        </div>

        {/* Services */}
        <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-white">
            {t('servers.services')}
          </h2>
          {!server.services?.length ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('services.noServices')}</p>
          ) : (
            <ul className="space-y-2">
              {server.services.map((svc: any) => (
                <li key={svc.id}>
                  <Link
                    to={`/services/${svc.id}`}
                    className="flex items-center justify-between rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3 hover:bg-zinc-100 dark:hover:bg-zinc-700 transition-colors"
                  >
                    <div>
                      <div className="text-sm font-medium text-zinc-900 dark:text-white">
                        {svc.name}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">
                        {svc.ipAddress || svc.catalogSlug}
                      </div>
                    </div>
                    <StatusBadge status={svc.status} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* VM Snapshot Schedules */}
      {server.provider?.type === 'PROXMOX' && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
              {t('servers.snapshotSchedules', { defaultValue: 'VM Snapshot Schedules' })}
            </h2>
            <button
              onClick={() => setShowSnapshotForm(true)}
              className="flex items-center gap-1 rounded-lg bg-accent-600 px-2 py-1 text-xs font-medium text-white hover:bg-accent-700"
            >
              <Plus className="w-3 h-3" />{' '}
              {t('servers.newSnapshotSchedule', { defaultValue: 'New schedule' })}
            </button>
          </div>
          {showSnapshotForm && (
            <div className="mb-4 grid grid-cols-2 gap-2">
              <input
                type="number"
                value={newSnapshot.vmId}
                onChange={(e) => setNewSnapshot((s) => ({ ...s, vmId: e.target.value }))}
                placeholder="VM ID"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <input
                type="text"
                value={newSnapshot.name}
                onChange={(e) => setNewSnapshot((s) => ({ ...s, name: e.target.value }))}
                placeholder={t('servers.snapshotScheduleName', { defaultValue: 'Schedule name' })}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <input
                type="text"
                value={newSnapshot.cronExpression}
                onChange={(e) => setNewSnapshot((s) => ({ ...s, cronExpression: e.target.value }))}
                placeholder="0 2 * * *"
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <input
                type="number"
                value={newSnapshot.retentionCount}
                onChange={(e) =>
                  setNewSnapshot((s) => ({ ...s, retentionCount: Number(e.target.value) }))
                }
                placeholder={t('common.retentionDays')}
                className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              />
              <div className="col-span-2 flex gap-2 justify-end">
                <button
                  onClick={() => setShowSnapshotForm(false)}
                  className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-400"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={() =>
                    createSnapshotScheduleMutation.mutate({
                      ...newSnapshot,
                      vmId: Number(newSnapshot.vmId),
                    })
                  }
                  disabled={
                    !newSnapshot.vmId ||
                    !newSnapshot.name ||
                    !newSnapshot.cronExpression ||
                    createSnapshotScheduleMutation.isPending
                  }
                  className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
                >
                  {createSnapshotScheduleMutation.isPending
                    ? t('common.loading')
                    : t('common.create')}
                </button>
              </div>
            </div>
          )}
          <div className="space-y-2">
            {snapshotSchedulesData?.schedules && snapshotSchedulesData.schedules.length > 0 ? (
              snapshotSchedulesData.schedules.map((s: any) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
                >
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {s.name}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">
                      VM {s.vmId} · {s.cronExpression} · keep {s.retentionCount}
                    </span>
                  </div>
                  <button
                    onClick={() => deleteSnapshotScheduleMutation.mutate(s.id)}
                    disabled={deleteSnapshotScheduleMutation.isPending}
                    className="p-1.5 text-zinc-400 hover:text-red-500 transition-colors"
                    title={t('common.delete')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            ) : (
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                {t('servers.noSnapshotSchedules', { defaultValue: 'No snapshot schedules' })}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Recent Jobs */}
      {server.jobs?.length > 0 && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
          <h2 className="mb-4 text-lg font-semibold text-zinc-900 dark:text-white">
            {t('dashboard.recentJobs')}
          </h2>
          <div className="space-y-2">
            {server.jobs.map((job: any) => (
              <div
                key={job.id}
                className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
              >
                <span className="text-sm text-zinc-700 dark:text-zinc-300">
                  {t('jobTypes.' + job.type, { defaultValue: job.type.replace(/_/g, ' ') })}
                </span>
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
          <p className="text-zinc-500 dark:text-zinc-400">{t('servers.noVmsToImport')}</p>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {vmsData.vms.map((vm: any) => (
              <div
                key={vm.id}
                className="flex items-center justify-between rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3"
              >
                <div className="flex items-center gap-3">
                  <Server className="w-5 h-5 text-zinc-400" />
                  <div>
                    <div className="font-medium text-zinc-900 dark:text-white">{vm.name}</div>
                    <div className="text-xs text-zinc-500 dark:text-zinc-400">
                      VMID: {vm.id} · {vm.type} · {vm.cores} cores ·{' '}
                      {Math.round((vm.memoryMB || 0) / 1024)} GB
                    </div>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <select
                    value={vmServiceTypes[vm.id] || 'generic'}
                    onChange={(e) =>
                      setVmServiceTypes((prev) => ({ ...prev, [vm.id]: e.target.value }))
                    }
                    className="rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-sm text-zinc-900 dark:text-white"
                  >
                    {SERVICE_TYPES.map((type) => (
                      <option key={type.value} value={type.value}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                  {vmServiceTypes[vm.id] === 'custom' && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="hostname"
                        value={vmCustomHostnames[vm.id] || ''}
                        onChange={(e) =>
                          setVmCustomHostnames((prev) => ({ ...prev, [vm.id]: e.target.value }))
                        }
                        className="w-32 rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-sm text-zinc-900 dark:text-white"
                      />
                      <input
                        type="number"
                        placeholder="port"
                        value={vmCustomPorts[vm.id] || '80'}
                        onChange={(e) =>
                          setVmCustomPorts((prev) => ({ ...prev, [vm.id]: e.target.value }))
                        }
                        className="w-20 rounded-md border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 py-1 text-sm text-zinc-900 dark:text-white"
                      />
                    </div>
                  )}
                  <button
                    onClick={() =>
                      adoptVmMutation.mutate({
                        vm,
                        orgId: server.orgId,
                        serviceType: vmServiceTypes[vm.id] || 'generic',
                        customHostname: vmCustomHostnames[vm.id],
                        customPort: vmCustomPorts[vm.id] ? Number(vmCustomPorts[vm.id]) : undefined,
                      })
                    }
                    disabled={adoptVmMutation.isPending}
                    className="flex items-center gap-1 rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
                  >
                    <PlusCircle className="w-4 h-4" />
                    {t('servers.adoptVm')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
