import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { ArrowLeft } from 'lucide-react';
import clsx from 'clsx';

export default function AddServer() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const orgId = currentOrg?.id;

  const [step, setStep] = useState(1);
  const [serverId, setServerId] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '',
    ipAddress: '',
    sshUser: 'root',
    region: '',
    providerId: '',
  });

  // Get providers for this org
  const { data: providersData } = useQuery({
    queryKey: ['providers', orgId],
    queryFn: () => api.get<any[]>(`/providers/${orgId}`),
    enabled: !!orgId,
  });

  const providers = providersData || [];

  const createMutation = useMutation({
    mutationFn: (data: typeof form & { orgId: string }) =>
      api.post<{ server: any }>('/servers', data),
    onSuccess: (res) => {
      setServerId(res.server.id);
      setStep(2);
      queryClient.invalidateQueries({ queryKey: ['servers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const adoptMutation = useMutation({
    mutationFn: (id: string) => api.post(`/servers/${id}/adopt`),
    onSuccess: () => {
      toast.success(t('servers.adoptStarted'));
      navigate('/servers');
    },
    onError: (err) => toast.error(err.message),
  });

  const handleStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!orgId) return;
    createMutation.mutate({ ...form, orgId });
  };

  const handleStep2 = (e: React.FormEvent) => {
    e.preventDefault();
    if (serverId) adoptMutation.mutate(serverId);
  };

  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-zinc-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500';

  return (
    <div className="mx-auto max-w-2xl">
      <button
        onClick={() => navigate('/servers')}
        className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 mb-6"
      >
        <ArrowLeft className="w-4 h-4" />
        {t('common.back')}
      </button>

      <h1 className="mb-8 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        {t('servers.addServer')}
      </h1>

      {/* Steps indicator */}
      <div className="mb-8 flex gap-4">
        {[1, 2].map((s) => (
          <div
            key={s}
            className={clsx(
              'flex-1 rounded-lg p-4 border-2 transition-colors',
              step === s
                ? 'border-accent-500 bg-accent-50 dark:bg-accent-900/20'
                : step > s
                  ? 'border-green-500 bg-green-50 dark:bg-green-900/20'
                  : 'border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900'
            )}
          >
            <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              {t('setup.step', { step: s })}
            </div>
            <div className="text-sm font-medium text-zinc-900 dark:text-white">
              {s === 1 ? t('servers.serverDetails') : t('servers.connectAndAdopt')}
            </div>
          </div>
        ))}
      </div>

      {step === 1 && (
        <form
          onSubmit={handleStep1}
          className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800 space-y-4"
        >
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('servers.name')}
            </label>
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              className={inputClass}
              placeholder="my-proxmox"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('servers.ip')}
            </label>
            <input
              type="text"
              value={form.ipAddress}
              onChange={(e) => setForm((f) => ({ ...f, ipAddress: e.target.value }))}
              className={inputClass}
              placeholder="192.168.1.100"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('servers.sshUser')}
            </label>
            <input
              type="text"
              value={form.sshUser}
              onChange={(e) => setForm((f) => ({ ...f, sshUser: e.target.value }))}
              className={inputClass}
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('servers.region', { defaultValue: 'Region' })}
            </label>
            <input
              type="text"
              value={form.region}
              onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))}
              className={inputClass}
              placeholder="eu-central"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('servers.provider')}
            </label>
            <select
              value={form.providerId}
              onChange={(e) => setForm((f) => ({ ...f, providerId: e.target.value }))}
              className={inputClass}
              required
            >
              <option value="">{t('servers.selectProvider')}</option>
              {providers.map((p: any) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.type})
                </option>
              ))}
            </select>
            {providers.length === 0 && (
              <p className="mt-1 text-sm text-yellow-600 dark:text-yellow-400">
                {t('servers.noProviders')}
              </p>
            )}
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={createMutation.isPending || !form.providerId}
              className="rounded-lg bg-accent-600 px-6 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {createMutation.isPending ? t('common.loading') : t('common.next')}
            </button>
          </div>
        </form>
      )}

      {step === 2 && (
        <form
          onSubmit={handleStep2}
          className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800 space-y-4"
        >
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            {t('servers.serverCreated', { name: form.name })}
          </p>

          <div className="pt-2 flex justify-between">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="text-sm text-zinc-500 hover:text-zinc-700"
            >
              {t('common.back')}
            </button>
            <button
              type="submit"
              disabled={adoptMutation.isPending}
              className="rounded-lg bg-accent-600 px-6 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {adoptMutation.isPending ? t('common.loading') : t('servers.adopt')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
