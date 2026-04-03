import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, Clock } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

interface Props {
  onNext: () => void;
  onBack: () => void;
}

const SCHEDULES = [
  { key: 'postgres', label: 'PostgreSQL Database', desc: 'Service configs, credentials, audit logs', defaultCron: '0 2 * * *', defaultRetention: 7 },
  { key: 'tfstate', label: 'Terraform State', desc: 'Infrastructure state files', defaultCron: '0 2 * * *', defaultRetention: 7 },
  { key: 'openbao', label: 'OpenBao Secrets', desc: 'Secret vault data', defaultCron: '0 3 * * *', defaultRetention: 7 },
  { key: 'vmsnapshots', label: 'VM Snapshots', desc: 'Weekly Proxmox VM snapshots', defaultCron: '0 4 * * 0', defaultRetention: 28 },
];

export function BackupsStep({ onNext, onBack }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const [enableBackups, setEnableBackups] = useState(true);
  const [retentionDays, setRetentionDays] = useState(7);
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.post('/setup/backups', {
        enabled: enableBackups,
        retentionDays,
      });
      toast.success(enableBackups ? t('setup.backups.backupsEnabled') : t('setup.backups.backupsSkipped'));
      onNext();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="text-center">
        <Archive className="mx-auto h-12 w-12 text-brand-600 dark:text-brand-400" />
        <h2 className="mt-4 text-xl font-semibold text-gray-900 dark:text-white">{t('setup.backups.title')}</h2>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          {t('setup.backups.description')}
        </p>
      </div>

      {/* Enable toggle */}
      <div className="flex items-center justify-between rounded-lg border border-gray-200 dark:border-gray-700 p-4">
        <div>
          <h3 className="font-medium text-gray-900 dark:text-white">{t('setup.backups.enableBackups')}</h3>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {t('setup.backups.recommended')}
          </p>
        </div>
        <button
          onClick={() => setEnableBackups(!enableBackups)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            enableBackups ? 'bg-brand-600' : 'bg-gray-300 dark:bg-gray-600'
          }`}
        >
          <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
            enableBackups ? 'translate-x-6' : 'translate-x-1'
          }`} />
        </button>
      </div>

      {enableBackups && (
        <>
          {/* Retention */}
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 p-4">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
              {t('setup.backups.retentionPeriod')}
            </label>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={1}
                max={30}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value))}
                className="flex-1"
              />
              <span className="text-sm font-medium text-gray-900 dark:text-white w-16 text-right">
                {t('setup.backups.retentionDays', { count: retentionDays })}
              </span>
            </div>
          </div>

          {/* Schedule overview */}
          <div className="rounded-lg border border-gray-200 dark:border-gray-700 divide-y divide-gray-200 dark:divide-gray-700">
            {SCHEDULES.map((s) => (
              <div key={s.key} className="flex items-center justify-between px-4 py-3">
                <div>
                  <span className="text-sm font-medium text-gray-900 dark:text-white">{s.label}</span>
                  <p className="text-xs text-gray-500 dark:text-gray-400">{s.desc}</p>
                </div>
                <div className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                  <Clock className="w-3 h-3" />
                  {s.key === 'vmsnapshots' ? t('setup.backups.weekly') : t('setup.backups.daily')}
                </div>
              </div>
            ))}
          </div>

          <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
            {t('setup.backups.customizeNote')}
          </p>
        </>
      )}

      {/* Actions */}
      <div className="flex justify-between">
        <button
          onClick={onBack}
          className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white"
        >
          {t('common.back')}
        </button>
        <button
          onClick={handleSave}
          disabled={saving}
          className="rounded-lg bg-brand-600 px-6 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
        >
          {saving ? t('common.saving') : enableBackups ? t('setup.backups.enableAndContinue') : t('setup.backups.skipAndContinue')}
        </button>
      </div>
    </div>
  );
}
