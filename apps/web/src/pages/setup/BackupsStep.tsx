import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, Clock } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

interface Props {
  onNext: () => void;
  onBack: () => void;
}

const SCHEDULE_KEYS = ['postgres', 'tfstate', 'openbao', 'vmsnapshots'] as const;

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
      toast.success(
        enableBackups ? t('setup.backups.backupsEnabled') : t('setup.backups.backupsSkipped')
      );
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
        <Archive className="mx-auto h-12 w-12 text-accent-600 dark:text-accent-400" />
        <h2 className="mt-4 text-xl font-semibold text-zinc-900 dark:text-white">
          {t('setup.backups.title')}
        </h2>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-500">
          {t('setup.backups.description')}
        </p>
      </div>

      {/* Enable toggle */}
      <div className="flex items-center justify-between rounded-lg border border-zinc-200 dark:border-zinc-700 p-4">
        <div>
          <h3 className="font-medium text-zinc-900 dark:text-white">
            {t('setup.backups.enableBackups')}
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-500 mt-1">
            {t('setup.backups.recommended')}
          </p>
        </div>
        <button
          onClick={() => setEnableBackups(!enableBackups)}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
            enableBackups ? 'bg-accent-600' : 'bg-zinc-300 dark:bg-zinc-600'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              enableBackups ? 'translate-x-6' : 'translate-x-1'
            }`}
          />
        </button>
      </div>

      {enableBackups && (
        <>
          {/* Retention */}
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 p-4">
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-2">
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
              <span className="text-sm font-medium text-zinc-900 dark:text-white w-16 text-right">
                {t('setup.backups.retentionDays', { count: retentionDays })}
              </span>
            </div>
          </div>

          {/* Schedule overview */}
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-700 divide-y divide-zinc-200 dark:divide-zinc-700">
            {SCHEDULE_KEYS.map((key) => (
              <div key={key} className="flex items-center justify-between px-4 py-3">
                <div>
                  <span className="text-sm font-medium text-zinc-900 dark:text-white">
                    {t(`setup.backups.schedules.${key}.label`)}
                  </span>
                  <p className="text-xs text-zinc-500 dark:text-zinc-500">
                    {t(`setup.backups.schedules.${key}.desc`)}
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-500">
                  <Clock className="w-3 h-3" />
                  {key === 'vmsnapshots' ? t('setup.backups.weekly') : t('setup.backups.daily')}
                </div>
              </div>
            ))}
          </div>

          <p className="text-xs text-zinc-500 dark:text-zinc-500 text-center">
            {t('setup.backups.customizeNote')}
          </p>
        </>
      )}

      {/* Actions */}
      <div className="flex justify-between">
        <button
          onClick={onBack}
          className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-500 hover:text-zinc-800 dark:hover:text-white"
        >
          {t('common.back')}
        </button>
        <button
          onClick={handleSave}
          disabled={saving}
          className="rounded-lg bg-accent-600 px-6 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
        >
          {saving
            ? t('common.saving')
            : enableBackups
              ? t('setup.backups.enableAndContinue')
              : t('setup.backups.skipAndContinue')}
        </button>
      </div>
    </div>
  );
}
