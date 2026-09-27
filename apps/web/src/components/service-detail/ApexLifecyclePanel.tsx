import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { RefreshCw, Package, AlertTriangle, CheckCircle } from 'lucide-react';

interface ApexVersions {
  apex: string | null;
  ords: string | null;
  tomcat: string | null;
  oracle: string | null;
}

type Component = 'apex' | 'ords' | 'tomcat' | 'oracle';

export function ApexLifecyclePanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [selectedComponent, setSelectedComponent] = useState<Component | null>(null);
  const [targetVersion, setTargetVersion] = useState('');
  const [preBackup, setPreBackup] = useState(true);

  const { data: versions, isLoading } = useQuery({
    queryKey: ['apex-versions', serviceId],
    queryFn: async () => {
      const res = await api.get<{ versions: ApexVersions }>(`/services/${serviceId}/apex/versions`);
      return res.versions;
    },
  });

  const updateMutation = useMutation({
    mutationFn: async () => {
      if (!selectedComponent || !targetVersion)
        throw new Error(t('apex.lifecycle.selectComponentAndVersion'));
      await api.post(`/services/${serviceId}/apex/update`, {
        component: selectedComponent,
        targetVersion,
        preBackup,
      });
    },
    onSuccess: () => {
      toast.success(t('apex.lifecycle.updateStarted'));
      setSelectedComponent(null);
      setTargetVersion('');
      queryClient.invalidateQueries({ queryKey: ['apex-versions', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const components: Array<{ id: Component; label: string; version: string | null }> = [
    { id: 'apex', label: 'Oracle APEX', version: versions?.apex || null },
    { id: 'ords', label: 'ORDS', version: versions?.ords || null },
    { id: 'tomcat', label: 'Tomcat', version: versions?.tomcat || null },
    { id: 'oracle', label: 'Oracle Database', version: versions?.oracle || null },
  ];

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <Package className="w-5 h-5" /> {t('apex.lifecycle.title')}
        </h2>
        <button
          onClick={() => queryClient.invalidateQueries({ queryKey: ['apex-versions', serviceId] })}
          disabled={isLoading}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`w-4 h-4 text-zinc-500 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isLoading ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {components.map((c) => (
              <div key={c.id} className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    {c.label}
                  </span>
                  {c.version ? (
                    <span className="text-sm text-zinc-900 dark:text-white flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5 text-green-500" /> {c.version}
                    </span>
                  ) : (
                    <span className="text-sm text-zinc-500 flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" /> {t('apex.lifecycle.unknown')}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4">
            <h3 className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
              {t('apex.lifecycle.updateComponent')}
            </h3>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                  {t('apex.lifecycle.component')}
                </label>
                <select
                  value={selectedComponent || ''}
                  onChange={(e) => setSelectedComponent(e.target.value as Component)}
                  className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                >
                  <option value="">{t('apex.lifecycle.selectComponent')}</option>
                  {components.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                  {t('apex.lifecycle.targetVersion')}
                </label>
                <input
                  type="text"
                  value={targetVersion}
                  onChange={(e) => setTargetVersion(e.target.value)}
                  placeholder="e.g. 26.1.2"
                  className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                />
              </div>
              <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={preBackup}
                  onChange={(e) => setPreBackup(e.target.checked)}
                  className="rounded border-zinc-300"
                />
                {t('apex.lifecycle.createBackupBeforeUpdate')}
              </label>
              <button
                onClick={() => updateMutation.mutate()}
                disabled={updateMutation.isPending || !selectedComponent || !targetVersion}
                className="px-3 py-1.5 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
              >
                {updateMutation.isPending ? t('common.loading') : t('apex.lifecycle.update')}
              </button>
              {selectedComponent === 'oracle' && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {t('apex.lifecycle.oracleMinorOnly')}
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
