import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Cpu, MemoryStick, HardDrive, RefreshCw, Save } from 'lucide-react';

export default function ResourceEditor({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [vmConfig, setVmConfig] = useState<{
    cores: number;
    memory: number;
    disks: { id: string; size: number }[];
    status: string;
  } | null>(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ cores: 0, memory: 0, diskSize: 0 });
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);

  const syncConfig = async () => {
    setSyncing(true);
    try {
      const res = await api.post<{ vmConfig: any }>(`/services/${serviceId}/sync`);
      setVmConfig(res.vmConfig);
      setForm({
        cores: res.vmConfig.cores,
        memory: res.vmConfig.memory,
        diskSize: Math.round((res.vmConfig.disks?.[0]?.size || 0) / 1073741824),
      });
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    syncConfig();
  }, [serviceId]);

  const saveResources = async () => {
    setSaving(true);
    try {
      await api.put(`/services/${serviceId}/resources`, form);
      toast.success(t('services.resourcesUpdated'));
      setEditing(false);
      await syncConfig();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {t('services.resources')}
        </h2>
        <div className="flex gap-2">
          <button
            onClick={syncConfig}
            disabled={syncing}
            className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
            title={t('services.syncFromProxmox')}
          >
            <RefreshCw className={`w-4 h-4 text-gray-500 ${syncing ? 'animate-spin' : ''}`} />
          </button>
          {!editing && vmConfig && (
            <button
              onClick={() => setEditing(true)}
              className="text-xs text-brand-600 hover:text-brand-500"
            >
              {t('services.edit')}
            </button>
          )}
        </div>
      </div>
      {!vmConfig ? (
        <p className="text-sm text-gray-400">{t('common.loading')}</p>
      ) : editing ? (
        <div className="space-y-3">
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <Cpu className="w-4 h-4" /> {t('services.cpuCores')}
            </label>
            <input
              type="number"
              min={1}
              max={32}
              value={form.cores}
              onChange={(e) => setForm((f) => ({ ...f, cores: parseInt(e.target.value) || 1 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <MemoryStick className="w-4 h-4" /> {t('services.memoryMb')}
            </label>
            <input
              type="number"
              min={512}
              max={65536}
              step={512}
              value={form.memory}
              onChange={(e) => setForm((f) => ({ ...f, memory: parseInt(e.target.value) || 512 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div>
            <label className="flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400 mb-1">
              <HardDrive className="w-4 h-4" /> {t('services.diskGb')}
            </label>
            <input
              type="number"
              min={form.diskSize}
              max={2000}
              value={form.diskSize}
              onChange={(e) => setForm((f) => ({ ...f, diskSize: parseInt(e.target.value) || 10 }))}
              className="w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              onClick={saveResources}
              disabled={saving}
              className="flex items-center gap-1 px-3 py-1.5 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" /> {saving ? t('common.saving') : t('common.save')}
            </button>
            <button
              onClick={() => setEditing(false)}
              className="px-3 py-1.5 text-sm text-gray-500 hover:text-gray-700"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between">
            <dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
              <Cpu className="w-4 h-4" /> {t('services.cpu')}
            </dt>
            <dd className="text-gray-900 dark:text-white">
              {vmConfig.cores} {t('services.cores')}
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
              <MemoryStick className="w-4 h-4" /> {t('services.memory')}
            </dt>
            <dd className="text-gray-900 dark:text-white">{vmConfig.memory} MB</dd>
          </div>
          {vmConfig.disks?.map((d: any) => (
            <div key={d.id} className="flex justify-between">
              <dt className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
                <HardDrive className="w-4 h-4" /> {d.id}
              </dt>
              <dd className="text-gray-900 dark:text-white">
                {Math.round(d.size / 1073741824)} GB
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
