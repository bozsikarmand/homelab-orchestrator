import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { Plus, Trash2, Globe } from 'lucide-react';

const RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS'];

export default function Dns() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    zone: '',
    name: '',
    type: 'A',
    content: '',
    ttl: 300,
    proxied: false,
  });

  const { data, isLoading } = useQuery({
    queryKey: ['dns-records', orgId],
    queryFn: () => api.get<{ records: any[] }>(`/dns/records/${orgId}`),
    enabled: !!orgId,
  });

  const createMutation = useMutation({
    mutationFn: () => api.post(`/dns/records/${orgId}`, form),
    onSuccess: () => {
      toast.success(t('dns.recordCreated'));
      setShowForm(false);
      setForm({ zone: '', name: '', type: 'A', content: '', ttl: 300, proxied: false });
      queryClient.invalidateQueries({ queryKey: ['dns-records', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/dns/records/${orgId}/${id}`),
    onSuccess: () => {
      toast.success(t('dns.recordDeleted'));
      queryClient.invalidateQueries({ queryKey: ['dns-records', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const records = data?.records || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <Globe className="w-6 h-6" />
          {t('dns.title', { defaultValue: 'DNS Records' })}
        </h1>
        <button
          onClick={() => setShowForm(true)}
          className="flex items-center gap-1 rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700"
        >
          <Plus className="w-4 h-4" /> {t('dns.newRecord', { defaultValue: 'New record' })}
        </button>
      </div>

      {showForm && (
        <div className="mb-6 rounded-xl bg-white dark:bg-gray-900 p-4 border border-gray-200 dark:border-gray-800 grid grid-cols-2 gap-3">
          <input
            type="text"
            value={form.zone}
            onChange={(e) => setForm((f) => ({ ...f, zone: e.target.value }))}
            placeholder="example.com"
            className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          />
          <input
            type="text"
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="subdomain"
            className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          />
          <select
            value={form.type}
            onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}
            className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          >
            {RECORD_TYPES.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={form.content}
            onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
            placeholder="Content"
            className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          />
          <input
            type="number"
            value={form.ttl}
            onChange={(e) => setForm((f) => ({ ...f, ttl: Number(e.target.value) }))}
            placeholder="TTL"
            className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
          />
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={form.proxied}
              onChange={(e) => setForm((f) => ({ ...f, proxied: e.target.checked }))}
              className="rounded border-gray-300 text-accent-600 focus:ring-accent-500"
            />
            Proxied
          </label>
          <div className="col-span-2 flex gap-2 justify-end">
            <button
              onClick={() => setShowForm(false)}
              className="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-400"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => createMutation.mutate()}
              disabled={!form.zone || !form.name || !form.content || createMutation.isPending}
              className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {createMutation.isPending ? t('common.loading') : t('common.create')}
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-12 rounded-lg bg-gray-100 dark:bg-gray-800 animate-pulse" />
          ))}
        </div>
      ) : records.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-gray-400">
          {t('dns.noRecords', { defaultValue: 'No DNS records' })}
        </p>
      ) : (
        <div className="space-y-2">
          {records.map((r: any) => (
            <div
              key={r.id}
              className="flex items-center justify-between rounded-xl bg-white dark:bg-gray-900 p-4 border border-gray-200 dark:border-gray-800"
            >
              <div>
                <span className="text-sm font-medium text-gray-900 dark:text-white">
                  {r.name}.{r.zone}
                </span>
                <span className="ml-2 text-xs text-gray-500">{r.type}</span>
                <span className="ml-2 text-xs text-gray-500">{r.content}</span>
                <span className="ml-2 text-xs text-gray-500">TTL {r.ttl}</span>
              </div>
              <button
                onClick={() => deleteMutation.mutate(r.id)}
                disabled={deleteMutation.isPending}
                className="p-1.5 text-gray-400 hover:text-red-500 transition-colors"
                title={t('common.delete')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
