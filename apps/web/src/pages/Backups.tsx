import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { useAuth } from '../lib/auth';
import { ConfirmModal } from '../components/ConfirmModal';
import clsx from 'clsx';
import {
  Archive,
  Database,
  HardDrive,
  Shield,
  Server,
  Play,
  Trash2,
  CheckCircle,
  Clock,
  RefreshCw,
  Loader2,
  ChevronDown,
  Gamepad2,
  FileArchive,
  FlaskConical,
  Plus,
  Key,
  Lock,
  Unlock,
} from 'lucide-react';

const TYPE_ICONS: Record<string, typeof Database> = {
  POSTGRES_DUMP: Database,
  TF_STATE: HardDrive,
  OPENBAO_SNAPSHOT: Shield,
  VM_SNAPSHOT: Server,
  SERVICE_DATA: Gamepad2,
  ORACLE_EXPDB: Database,
  APEX_EXPORT: FileArchive,
};

const STATUS_STYLES: Record<string, string> = {
  COMPLETED: 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300',
  RUNNING: 'bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-accent-300',
  FAILED: 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300',
  PENDING: 'bg-zinc-50 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400',
  EXPIRED: 'bg-yellow-50 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-300',
};

function formatSize(bytes: string | null): string {
  if (!bytes) return '-';
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatDate(d: string | null): string {
  if (!d) return '-';
  return new Date(d).toLocaleString();
}

type ScheduleParts = { freq: 'daily' | 'weekly'; hour: number; minute: number; weekday: number };

function parseCron(expr: string): ScheduleParts {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return { freq: 'daily', hour: 2, minute: 0, weekday: 0 };
  const minute = Number(parts[0]) || 0;
  const hour = Number(parts[1]) || 0;
  const weekday = parts[4] === '*' ? 0 : Number(parts[4]) || 0;
  const freq: 'daily' | 'weekly' = parts[4] === '*' ? 'daily' : 'weekly';
  return { freq, hour, minute, weekday };
}

function buildCron(p: ScheduleParts): string {
  if (p.freq === 'weekly') return `${p.minute} ${p.hour} * * ${p.weekday}`;
  return `${p.minute} ${p.hour} * * *`;
}

function ScheduleEditor({ cron, onChange }: { cron: string; onChange: (next: string) => void }) {
  const { t } = useTranslation();
  const parsed = parseCron(cron);
  const update = (patch: Partial<ScheduleParts>) => onChange(buildCron({ ...parsed, ...patch }));
  const days = [
    t('backups.weekday.sun', { defaultValue: 'Sun' }),
    t('backups.weekday.mon', { defaultValue: 'Mon' }),
    t('backups.weekday.tue', { defaultValue: 'Tue' }),
    t('backups.weekday.wed', { defaultValue: 'Wed' }),
    t('backups.weekday.thu', { defaultValue: 'Thu' }),
    t('backups.weekday.fri', { defaultValue: 'Fri' }),
    t('backups.weekday.sat', { defaultValue: 'Sat' }),
  ];
  const timeValue = `${String(parsed.hour).padStart(2, '0')}:${String(parsed.minute).padStart(2, '0')}`;
  return (
    <div className="flex items-center gap-2">
      <select
        value={parsed.freq}
        onChange={(e) => update({ freq: e.target.value as ScheduleParts['freq'] })}
        className="text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
      >
        <option value="daily">{t('backups.freq.daily', { defaultValue: 'Daily' })}</option>
        <option value="weekly">{t('backups.freq.weekly', { defaultValue: 'Weekly' })}</option>
      </select>
      {parsed.freq === 'weekly' && (
        <select
          value={parsed.weekday}
          onChange={(e) => update({ weekday: Number(e.target.value) })}
          className="text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
        >
          {days.map((d, i) => (
            <option key={i} value={i}>
              {d}
            </option>
          ))}
        </select>
      )}
      <input
        type="time"
        value={timeValue}
        onChange={(e) => {
          const [h, m] = e.target.value.split(':').map(Number);
          update({ hour: h || 0, minute: m || 0 });
        }}
        className="text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
      />
    </div>
  );
}

export default function Backups() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showSchedules, setShowSchedules] = useState(false);
  const [creatingSchedule, setCreatingSchedule] = useState(false);
  const [newSchedule, setNewSchedule] = useState({
    name: '',
    type: 'POSTGRES_DUMP',
    cronExpression: '0 2 * * *',
    retentionDays: 7,
    targetId: '',
    enabled: true,
  });

  // Selection state for bulk operations
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Modal state
  const [deleteModal, setDeleteModal] = useState<{ ids: string[] } | null>(null);
  const [restoreModal, setRestoreModal] = useState<{ id: string } | null>(null);
  const [keyRotationModal, setKeyRotationModal] = useState(false);
  const [newBackupPassword, setNewBackupPassword] = useState('');
  const [showTargets, setShowTargets] = useState(false);

  const { data: integrityData } = useQuery({
    queryKey: ['backup-integrity-reports', orgId],
    queryFn: () => api.get<{ reports: any[] }>(`/backups/integrity-reports?orgId=${orgId}`),
    enabled: !!orgId,
  });

  const integrityReportMutation = useMutation({
    mutationFn: () => {
      const defaultTarget =
        targetsData?.targets?.find((t: any) => t.isDefault) || targetsData?.targets?.[0];
      return api.post('/backups/integrity-reports', { orgId, targetId: defaultTarget?.id });
    },
    onSuccess: () => {
      toast.success(
        t('backups.integrityReportStarted', { defaultValue: 'Integrity report started' })
      );
      queryClient.invalidateQueries({ queryKey: ['backup-integrity-reports', orgId] });
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const { data, isLoading } = useQuery({
    queryKey: ['backups', orgId],
    queryFn: () => api.get<{ backups: any[]; total: number }>(`/backups?limit=50&orgId=${orgId}`),
    refetchInterval: 10000,
    enabled: !!orgId,
  });

  const { data: schedulesData } = useQuery({
    queryKey: ['backup-schedules', orgId],
    queryFn: () => api.get<{ schedules: any[] }>(`/backups/schedules/list?orgId=${orgId}`),
    enabled: !!orgId,
  });

  const { data: targetsData } = useQuery({
    queryKey: ['backup-targets', orgId],
    queryFn: () => api.get<{ targets: any[] }>(`/backups/targets?orgId=${orgId}`),
    enabled: creatingSchedule && !!orgId,
  });

  const triggerMutation = useMutation({
    mutationFn: (type: string) => api.post('/backups', { type }),
    onSuccess: () => {
      toast.success(t('backups.started'));
      queryClient.invalidateQueries({ queryKey: ['backups', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const bulkActionMutation = useMutation({
    mutationFn: (data: { ids: string[]; action: 'delete' | 'verify' | 'drill' }) =>
      api.post<{ deleted?: number; results?: any[]; jobs?: any[] }>('/backups/bulk-action', data),
    onSuccess: (res, vars) => {
      if (vars.action === 'delete')
        toast.success(
          t('backups.deletedCount', {
            defaultValue: '{{count}} backups deleted',
            count: res.deleted,
          })
        );
      if (vars.action === 'verify')
        toast.success(
          t('backups.verifiedCount', {
            defaultValue: '{{count}} backups verified',
            count: res.results?.length,
          })
        );
      if (vars.action === 'drill')
        toast.success(
          t('backups.drillCount', {
            defaultValue: '{{count}} drills started',
            count: res.jobs?.length,
          })
        );
      setSelectedIds(new Set());
      setDeleteModal(null);
      queryClient.invalidateQueries({ queryKey: ['backups', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const verifyMutation = useMutation({
    mutationFn: (id: string) => api.post<{ valid: boolean }>(`/backups/${id}/verify`),
    onSuccess: (res) => {
      if (res.valid) toast.success(t('backups.checksumVerified'));
      else toast.error(t('backups.checksumMismatch'));
      queryClient.invalidateQueries({ queryKey: ['backups', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const drillMutation = useMutation({
    mutationFn: (id: string) => api.post<{ jobId: string }>(`/backups/${id}/drill`),
    onSuccess: (res) => {
      toast.success(t('backups.drillStarted', { defaultValue: 'Restore drill started' }));
      queryClient.invalidateQueries({ queryKey: ['backups', orgId] });
      if (res.jobId) window.open(`/jobs?highlight=${res.jobId}`, '_blank');
    },
    onError: (err) => toast.error(err.message),
  });

  const toggleSchedule = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.put(`/backups/schedules/${id}`, { enabled }),
    onSuccess: () => {
      toast.success(t('backups.scheduleUpdated'));
      queryClient.invalidateQueries({ queryKey: ['backup-schedules'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const updateSchedule = useMutation({
    mutationFn: ({
      id,
      ...data
    }: {
      id: string;
      cronExpression?: string;
      retentionDays?: number;
    }) => api.put(`/backups/schedules/${id}`, data),
    onSuccess: () => {
      toast.success(t('backups.scheduleUpdated'));
      queryClient.invalidateQueries({ queryKey: ['backup-schedules'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const createSchedule = useMutation({
    mutationFn: (data: any) => api.post('/backups/schedules', data),
    onSuccess: () => {
      toast.success(t('backups.scheduleCreated', { defaultValue: 'Schedule created' }));
      setCreatingSchedule(false);
      setNewSchedule({
        name: '',
        type: 'POSTGRES_DUMP',
        cronExpression: '0 2 * * *',
        retentionDays: 7,
        targetId: '',
        enabled: true,
      });
      queryClient.invalidateQueries({ queryKey: ['backup-schedules'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteSchedule = useMutation({
    mutationFn: (id: string) => api.delete(`/backups/schedules/${id}`),
    onSuccess: () => {
      toast.success(t('backups.scheduleDeleted', { defaultValue: 'Schedule deleted' }));
      queryClient.invalidateQueries({ queryKey: ['backup-schedules'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const keyRotationMutation = useMutation({
    mutationFn: () => api.post('/backups/key-rotation', { newPassword: newBackupPassword }),
    onSuccess: () => {
      toast.success(
        t('backups.keyRotationStarted', { defaultValue: 'Backup key rotation started' })
      );
      setKeyRotationModal(false);
      setNewBackupPassword('');
      queryClient.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const updateReplicationMutation = useMutation({
    mutationFn: ({
      targetId,
      replicationTargetId,
    }: {
      targetId: string;
      replicationTargetId: string | null;
    }) => api.patch(`/backups/targets/${targetId}/replication`, { replicationTargetId }),
    onSuccess: () => {
      toast.success(
        t('backups.replicationUpdated', { defaultValue: 'Replication target updated' })
      );
      queryClient.invalidateQueries({ queryKey: ['backup-targets'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const replicateMutation = useMutation({
    mutationFn: (targetId: string) => api.post(`/backups/targets/${targetId}/replicate`),
    onSuccess: () =>
      toast.success(t('backups.replicationStarted', { defaultValue: 'Replication started' })),
    onError: (err) => toast.error(err.message),
  });

  const lockMutation = useMutation({
    mutationFn: ({ id, days }: { id: string; days: number }) => {
      const lockedUntil = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
      return api.patch(`/backups/${id}/lock`, { lockedUntil });
    },
    onSuccess: () => {
      toast.success(t('backups.locked', { defaultValue: 'Backup locked' }));
      queryClient.invalidateQueries({ queryKey: ['backups', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const unlockMutation = useMutation({
    mutationFn: (id: string) => api.patch(`/backups/${id}/unlock`, {}),
    onSuccess: () => {
      toast.success(t('backups.unlocked', { defaultValue: 'Backup unlocked' }));
      queryClient.invalidateQueries({ queryKey: ['backups', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const backups = data?.backups ?? [];
  const schedules = schedulesData?.schedules ?? [];

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (selectedIds.size === backups.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(backups.map((b: any) => b.id)));
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <Archive className="w-6 h-6" />
          {t('backups.title')}
        </h1>
        <div className="flex gap-2">
          {selectedIds.size > 0 && (
            <>
              <button
                onClick={() =>
                  bulkActionMutation.mutate({ ids: Array.from(selectedIds), action: 'verify' })
                }
                disabled={bulkActionMutation.isPending}
                className="flex items-center gap-1.5 rounded-lg border border-green-300 dark:border-green-600 bg-green-50 dark:bg-green-900/30 px-3 py-1.5 text-xs font-medium text-green-700 dark:text-green-300 hover:bg-green-100 dark:hover:bg-green-900/50"
              >
                <CheckCircle className="w-3.5 h-3.5" />
                {t('backups.verifySelected', {
                  defaultValue: 'Verify ({{count}})',
                  count: selectedIds.size,
                })}
              </button>
              <button
                onClick={() =>
                  bulkActionMutation.mutate({ ids: Array.from(selectedIds), action: 'drill' })
                }
                disabled={bulkActionMutation.isPending}
                className="flex items-center gap-1.5 rounded-lg border border-accent-300 dark:border-accent-600 bg-accent-50 dark:bg-accent-900/30 px-3 py-1.5 text-xs font-medium text-accent-700 dark:text-accent-300 hover:bg-accent-100 dark:hover:bg-accent-900/50"
              >
                <FlaskConical className="w-3.5 h-3.5" />
                {t('backups.drillSelected', {
                  defaultValue: 'Drill ({{count}})',
                  count: selectedIds.size,
                })}
              </button>
              <button
                onClick={() => setDeleteModal({ ids: Array.from(selectedIds) })}
                className="flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-600 bg-red-50 dark:bg-red-900/30 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {t('backups.deleteSelected', {
                  defaultValue: 'Delete selected ({{count}})',
                  count: selectedIds.size,
                })}
              </button>
            </>
          )}
          {Object.entries(TYPE_ICONS).map(([type, Icon]) => (
            <button
              key={type}
              onClick={() => triggerMutation.mutate(type)}
              disabled={triggerMutation.isPending}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-600 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
            >
              <Icon className="w-3.5 h-3.5" />
              {t(`backupTypes.${type}`, { defaultValue: type })}
            </button>
          ))}
          <button
            onClick={() => setKeyRotationModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-300 dark:border-zinc-600 px-3 py-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
          >
            <Key className="w-3.5 h-3.5" />
            {t('backups.rotateKey', { defaultValue: 'Rotate key' })}
          </button>
        </div>
      </div>

      {/* Schedules section */}
      <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
        <button
          onClick={() => setShowSchedules(!showSchedules)}
          className="w-full flex items-center justify-between px-6 py-4 text-left"
        >
          <span className="font-medium text-zinc-900 dark:text-white flex items-center gap-2">
            <Clock className="w-4 h-4" />
            {t('backups.schedules')} (
            {t('backups.schedulesActive', {
              count: schedules.filter((s: any) => s.enabled).length,
            })}
            )
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setCreatingSchedule(true);
                setShowSchedules(true);
              }}
              className="flex items-center gap-1 rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600"
            >
              <Plus className="w-3 h-3" />
              {t('backups.newSchedule', { defaultValue: 'New schedule' })}
            </button>
            <ChevronDown
              className={clsx(
                'w-4 h-4 text-zinc-400 transition-transform',
                showSchedules && 'rotate-180'
              )}
            />
          </div>
        </button>
        {showSchedules && (
          <div className="px-6 pb-4 space-y-3">
            {creatingSchedule && (
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-3 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    value={newSchedule.name}
                    onChange={(e) => setNewSchedule((s) => ({ ...s, name: e.target.value }))}
                    placeholder={t('backups.scheduleName', { defaultValue: 'Schedule name' })}
                    className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                  />
                  <select
                    value={newSchedule.type}
                    onChange={(e) => setNewSchedule((s) => ({ ...s, type: e.target.value }))}
                    className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                  >
                    {Object.keys(TYPE_ICONS).map((type) => (
                      <option key={type} value={type}>
                        {t(`backupTypes.${type}`, { defaultValue: type })}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-3">
                  <ScheduleEditor
                    cron={newSchedule.cronExpression}
                    onChange={(next) => setNewSchedule((s) => ({ ...s, cronExpression: next }))}
                  />
                  <input
                    type="number"
                    value={newSchedule.retentionDays}
                    onChange={(e) =>
                      setNewSchedule((s) => ({ ...s, retentionDays: Number(e.target.value) }))
                    }
                    className="w-16 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
                    min={1}
                    max={365}
                  />
                  <span className="text-xs text-zinc-500">{t('backups.retentionDays')}</span>
                </div>
                <select
                  value={newSchedule.targetId}
                  onChange={(e) => setNewSchedule((s) => ({ ...s, targetId: e.target.value }))}
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                >
                  <option value="">
                    {t('backups.defaultTarget', { defaultValue: 'Default target' })}
                  </option>
                  {(targetsData?.targets || []).map((target: any) => (
                    <option key={target.id} value={target.id}>
                      {target.name} ({target.type})
                    </option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <button
                    onClick={() => setCreatingSchedule(false)}
                    className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-400"
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    onClick={() => createSchedule.mutate(newSchedule)}
                    disabled={!newSchedule.name || createSchedule.isPending}
                    className="rounded-lg bg-accent-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
                  >
                    {createSchedule.isPending ? t('common.loading') : t('common.create')}
                  </button>
                </div>
              </div>
            )}
            {schedules.map((s: any) => (
              <div
                key={s.id}
                className="flex items-center justify-between py-2 border-t border-zinc-100 dark:border-zinc-800"
              >
                <div>
                  <span className="text-sm font-medium text-zinc-900 dark:text-white">
                    {s.name}
                  </span>
                  <span className="ml-2 text-xs text-zinc-500 dark:text-zinc-400">
                    {t(`backupTypes.${s.type}`, { defaultValue: s.type })}
                  </span>
                  {s.target && (
                    <span className="ml-2 text-xs text-zinc-400">→ {s.target.name}</span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <ScheduleEditor
                    cron={s.cronExpression}
                    onChange={(next) => updateSchedule.mutate({ id: s.id, cronExpression: next })}
                  />
                  <input
                    type="number"
                    value={s.retentionDays}
                    onChange={(e) =>
                      updateSchedule.mutate({ id: s.id, retentionDays: Number(e.target.value) })
                    }
                    className="w-14 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
                    title={t('backups.retentionLabel')}
                    min={1}
                    max={365}
                  />
                  <span className="text-xs text-zinc-500">{t('backups.retentionDays')}</span>
                  <button
                    onClick={() => toggleSchedule.mutate({ id: s.id, enabled: !s.enabled })}
                    className={clsx(
                      'relative inline-flex h-5 w-9 items-center rounded-full transition-colors',
                      s.enabled ? 'bg-accent-600' : 'bg-zinc-300 dark:bg-zinc-600'
                    )}
                  >
                    <span
                      className={clsx(
                        'inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform',
                        s.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                      )}
                    />
                  </button>
                  <button
                    onClick={() => deleteSchedule.mutate(s.id)}
                    className="p-1 text-zinc-400 hover:text-red-500"
                    title={t('common.delete')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Backup targets */}
      <div className="mb-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
        <button
          onClick={() => setShowTargets(!showTargets)}
          className="w-full flex items-center justify-between px-6 py-4 text-left"
        >
          <span className="font-medium text-zinc-900 dark:text-white flex items-center gap-2">
            <Database className="w-4 h-4" />
            {t('backups.targets', { defaultValue: 'Backup Targets' })}
          </span>
          <ChevronDown
            className={clsx(
              'w-4 h-4 text-zinc-400 transition-transform',
              showTargets && 'rotate-180'
            )}
          />
        </button>
        {showTargets && (
          <div className="px-6 pb-4 space-y-3">
            {(targetsData?.targets || []).map((target: any) => (
              <div
                key={target.id}
                className="flex items-center justify-between py-2 border-t border-zinc-100 dark:border-zinc-800"
              >
                <div>
                  <span className="text-sm font-medium text-zinc-900 dark:text-white">
                    {target.name}
                  </span>
                  <span className="ml-2 text-xs text-zinc-500 dark:text-zinc-400">
                    {target.type}
                  </span>
                  {target.isDefault && (
                    <span className="ml-2 text-xs text-accent-600">
                      {t('backups.defaultTarget')}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <select
                    value={target.replicationTargetId || ''}
                    onChange={(e) =>
                      updateReplicationMutation.mutate({
                        targetId: target.id,
                        replicationTargetId: e.target.value || null,
                      })
                    }
                    className="text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-1 text-zinc-900 dark:text-white"
                  >
                    <option value="">
                      {t('backups.noReplication', { defaultValue: 'No replication' })}
                    </option>
                    {(targetsData?.targets || [])
                      .filter((t: any) => t.id !== target.id)
                      .map((t: any) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                  </select>
                  <button
                    onClick={() => replicateMutation.mutate(target.id)}
                    disabled={!target.replicationTargetId || replicateMutation.isPending}
                    className="rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600 disabled:opacity-50"
                  >
                    {t('backups.replicateNow', { defaultValue: 'Replicate now' })}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Backup list */}
      <div className="rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-200 dark:border-zinc-800">
              <th className="px-4 py-3 text-left">
                <input
                  type="checkbox"
                  checked={backups.length > 0 && selectedIds.size === backups.length}
                  onChange={toggleAll}
                  className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-700 text-accent-600 focus:ring-accent-500 focus:ring-offset-0 dark:focus:ring-offset-zinc-900 dark:checked:bg-accent-600"
                />
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('backups.type')}
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('backups.status')}
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('backups.size')}
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('backups.created')}
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('backups.expires')}
              </th>
              <th className="px-4 py-3 text-left text-xs font-medium text-zinc-500 uppercase">
                {t('backups.verified', { defaultValue: 'Verified' })}
              </th>
              <th className="px-4 py-3 text-right text-xs font-medium text-zinc-500 uppercase">
                {t('backups.actions')}
              </th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-zinc-500">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto" />
                </td>
              </tr>
            ) : backups.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-zinc-500">
                  {t('backups.noBackups')}
                </td>
              </tr>
            ) : (
              backups.map((b: any) => {
                const Icon = TYPE_ICONS[b.type] ?? Archive;
                const typeLabel = t(`backupTypes.${b.type}`, { defaultValue: b.type });
                return (
                  <tr
                    key={b.id}
                    className={clsx(
                      'border-b border-zinc-100 dark:border-zinc-800 last:border-0',
                      selectedIds.has(b.id) && 'bg-accent-50 dark:bg-accent-900/10'
                    )}
                  >
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(b.id)}
                        onChange={() => toggleSelect(b.id)}
                        className="h-4 w-4 rounded border-zinc-300 dark:border-zinc-600 bg-white dark:bg-zinc-700 text-accent-600 focus:ring-accent-500 focus:ring-offset-0 dark:focus:ring-offset-zinc-900 dark:checked:bg-accent-600"
                      />
                    </td>
                    <td className="px-4 py-3 flex items-center gap-2">
                      <Icon className="w-4 h-4 text-zinc-400" />
                      <span className="text-zinc-900 dark:text-white">{typeLabel}</span>
                      {b.schedule && (
                        <span className="text-xs text-zinc-400">({b.schedule.name})</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={clsx(
                          'text-xs font-medium px-2 py-0.5 rounded-full',
                          STATUS_STYLES[b.status] ?? ''
                        )}
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {formatSize(b.sizeBytes)}
                    </td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {formatDate(b.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-zinc-600 dark:text-zinc-400">
                      {formatDate(b.expiresAt)}
                    </td>
                    <td className="px-4 py-3">
                      {b.verificationStatus ? (
                        <span
                          className={clsx(
                            'text-xs font-medium px-2 py-0.5 rounded-full',
                            b.verificationStatus === 'OK'
                              ? 'bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300'
                              : 'bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300'
                          )}
                        >
                          {b.verificationStatus}
                        </span>
                      ) : b.verifiedAt ? (
                        <span className="text-xs text-zinc-500 dark:text-zinc-400">
                          {formatDate(b.verifiedAt)}
                        </span>
                      ) : (
                        '-'
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-1">
                        {b.status === 'COMPLETED' &&
                          (b.checksum || b.metadata?.resticSnapshotId) && (
                            <button
                              onClick={() => verifyMutation.mutate(b.id)}
                              className="p-1 text-zinc-400 hover:text-accent-600"
                              title={t('backups.verifyChecksum')}
                            >
                              {b.verifiedAt ? (
                                <CheckCircle className="w-4 h-4 text-green-500" />
                              ) : (
                                <RefreshCw className="w-4 h-4" />
                              )}
                            </button>
                          )}
                        {b.status === 'COMPLETED' && (
                          <button
                            onClick={() => setRestoreModal({ id: b.id })}
                            className="p-1 text-zinc-400 hover:text-yellow-600"
                            title={t('backups.restore')}
                          >
                            <Play className="w-4 h-4" />
                          </button>
                        )}
                        {b.status === 'COMPLETED' &&
                          [
                            'POSTGRES_DUMP',
                            'POSTGRES_BASEBACKUP',
                            'TF_STATE',
                            'OPENBAO_SNAPSHOT',
                            'CONFIG_FILES',
                            'SERVICE_DATA',
                          ].includes(b.type) && (
                            <button
                              onClick={() => drillMutation.mutate(b.id)}
                              disabled={drillMutation.isPending}
                              className="p-1 text-zinc-400 hover:text-purple-600 disabled:opacity-50"
                              title={t('backups.drill', { defaultValue: 'Restore drill' })}
                            >
                              <FlaskConical className="w-4 h-4" />
                            </button>
                          )}
                        <button
                          onClick={() =>
                            b.lockedUntil
                              ? unlockMutation.mutate(b.id)
                              : lockMutation.mutate({ id: b.id, days: 30 })
                          }
                          disabled={lockMutation.isPending || unlockMutation.isPending}
                          className="p-1 text-zinc-400 hover:text-amber-600 disabled:opacity-50"
                          title={
                            b.lockedUntil
                              ? t('backups.lockedUntil', {
                                  defaultValue: 'Locked until {{date}}',
                                  date: new Date(b.lockedUntil).toLocaleDateString(),
                                })
                              : t('backups.lock30', { defaultValue: 'Lock for 30 days' })
                          }
                        >
                          {b.lockedUntil ? (
                            <Lock className="w-4 h-4 text-amber-500" />
                          ) : (
                            <Unlock className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          onClick={() => setDeleteModal({ ids: [b.id] })}
                          className="p-1 text-zinc-400 hover:text-red-600"
                          title={t('common.delete')}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Delete confirmation modal (single or bulk) */}
      <ConfirmModal
        open={!!deleteModal}
        onClose={() => setDeleteModal(null)}
        onConfirm={() => {}}
        onConfirmWithPassword={() => {
          if (deleteModal) {
            bulkActionMutation.mutate({ ids: deleteModal.ids, action: 'delete' });
          }
        }}
        title={
          deleteModal && deleteModal.ids.length > 1
            ? t('backups.bulkDeleteTitle', {
                defaultValue: 'Delete {{count}} backups',
                count: deleteModal.ids.length,
              })
            : t('backups.deleteTitle', { defaultValue: 'Delete backup' })
        }
        message={
          deleteModal && deleteModal.ids.length > 1
            ? t('backups.bulkDeleteMessage', {
                defaultValue:
                  'This will permanently delete {{count}} selected backups. This action cannot be undone.',
                count: deleteModal.ids.length,
              })
            : t('backups.deleteMessage', {
                defaultValue:
                  'This will permanently delete this backup. This action cannot be undone.',
              })
        }
        confirmLabel={t('common.delete', { defaultValue: 'Delete' })}
        requirePassword
        loading={bulkActionMutation.isPending}
      />

      {/* Restore confirmation modal */}
      <ConfirmModal
        open={!!restoreModal}
        onClose={() => setRestoreModal(null)}
        onConfirm={() => {}}
        onConfirmWithPassword={() => {
          if (restoreModal) {
            api
              .post(`/backups/${restoreModal.id}/restore`)
              .then(() => toast.success(t('backups.restoreStarted')));
            setRestoreModal(null);
          }
        }}
        title={t('backups.restoreTitle', { defaultValue: 'Restore backup' })}
        message={t('backups.restoreMessage', {
          defaultValue:
            'This will restore the backup. Existing data may be overwritten. Are you sure?',
        })}
        confirmLabel={t('backups.restore', { defaultValue: 'Restore' })}
        variant="warning"
        requirePassword
      />

      {/* Integrity reports */}
      {orgId && (
        <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="font-medium text-zinc-900 dark:text-white">
              {t('backups.integrityReports', { defaultValue: 'Integrity Reports' })}
            </span>
            <button
              onClick={() => integrityReportMutation.mutate()}
              disabled={integrityReportMutation.isPending || !targetsData?.targets?.length}
              className="flex items-center gap-1 rounded-lg bg-accent-500 px-2 py-1 text-xs font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              <RefreshCw className="w-3 h-3" />
              {t('backups.runIntegrityReport', { defaultValue: 'Run report' })}
            </button>
          </div>
          <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {integrityData?.reports && integrityData.reports.length > 0 ? (
              integrityData.reports.map((r: any) => (
                <div key={r.id} className="px-4 py-3 flex items-center justify-between">
                  <div>
                    <span className="text-sm font-medium text-zinc-900 dark:text-white">
                      {new Date(r.createdAt).toLocaleString()}
                    </span>
                    <span className="ml-2 text-xs text-zinc-500">
                      {r.target?.name || 'default'}
                    </span>
                  </div>
                  <span
                    className={clsx(
                      'text-xs font-medium px-2 py-0.5 rounded-full',
                      r.status === 'COMPLETED'
                        ? 'bg-green-50 text-green-700'
                        : r.status === 'FAILED'
                          ? 'bg-red-50 text-red-700'
                          : 'bg-zinc-50 text-zinc-700'
                    )}
                  >
                    {r.status}
                  </span>
                </div>
              ))
            ) : (
              <div className="px-4 py-6 text-center text-sm text-zinc-500 dark:text-zinc-400">
                {t('backups.noIntegrityReports', { defaultValue: 'No integrity reports yet' })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Key rotation modal */}
      {keyRotationModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
            <h3 className="text-lg font-semibold text-zinc-900 dark:text-white mb-2">
              {t('backups.rotateKeyTitle', { defaultValue: 'Rotate backup encryption key' })}
            </h3>
            <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4">
              {t('backups.rotateKeyDesc', {
                defaultValue:
                  'Enter a new password for the restic repository. This will update the key used to access backups.',
              })}
            </p>
            <input
              type="password"
              value={newBackupPassword}
              onChange={(e) => setNewBackupPassword(e.target.value)}
              placeholder={t('backups.newPassword', { defaultValue: 'New password' })}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white mb-4"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setKeyRotationModal(false)}
                className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-400"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={() => keyRotationMutation.mutate()}
                disabled={newBackupPassword.length < 8 || keyRotationMutation.isPending}
                className="rounded-lg bg-accent-500 px-4 py-1.5 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
              >
                {keyRotationMutation.isPending
                  ? t('common.loading')
                  : t('backups.rotateKey', { defaultValue: 'Rotate key' })}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
