import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Globe } from 'lucide-react';

export function NetworkSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data: settings, isLoading } = useQuery({
    queryKey: ['org-settings', orgId],
    queryFn: () => api.get<Record<string, any>>(`/orgs/${orgId}/settings`),
  });

  const [domain, setDomain] = useState('');
  const [gateway, setGateway] = useState('');
  const [subnetMask, setSubnetMask] = useState('/24');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (settings && !loaded) {
      setDomain(settings.domain || '');
      setGateway(settings.defaultGateway || '');
      setSubnetMask(settings.subnetMask || '/24');
      setLoaded(true);
    }
  }, [settings, loaded]);

  const saveMutation = useMutation({
    mutationFn: () =>
      api.put(`/orgs/${orgId}/settings`, {
        domain: domain || undefined,
        defaultGateway: gateway || undefined,
        subnetMask: subnetMask || '/24',
      }),
    onSuccess: () => {
      toast.success(t('settings.network.saved', 'Network settings saved'));
      queryClient.invalidateQueries({ queryKey: ['org-settings', orgId] });
    },
    onError: (err: any) => toast.error(err.message),
  });

  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500';

  if (isLoading) return null;

  const hasChanges =
    domain !== (settings?.domain || '') ||
    gateway !== (settings?.defaultGateway || '') ||
    subnetMask !== (settings?.subnetMask || '/24');

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-1 flex items-center gap-2">
        <Globe className="w-5 h-5" />
        {t('settings.network.title')}
      </h2>
      <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4">
        {t('settings.network.description')}
      </p>

      <div className="space-y-3">
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            {t('settings.network.domain')}
          </label>
          <input
            type="text"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder={t('common.eg', { example: 'example.com' })}
            className={inputClass}
          />
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {t('settings.network.domainHelp')}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.network.defaultGateway')}
            </label>
            <input
              type="text"
              value={gateway}
              onChange={(e) => setGateway(e.target.value)}
              placeholder={t('common.eg', { example: '192.168.1.1' })}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.network.subnet')}
            </label>
            <select
              value={subnetMask}
              onChange={(e) => setSubnetMask(e.target.value)}
              className={inputClass}
            >
              <option value="/24">/24</option>
              <option value="/23">/23</option>
              <option value="/22">/22</option>
              <option value="/16">/16</option>
            </select>
          </div>
        </div>

        {hasChanges && (
          <div className="flex justify-end">
            <button
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? t('common.saving') : t('common.save')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
