import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { Plus, Trash2, Box } from 'lucide-react';

const SAMPLE_DEFINITION = `{
  "resources": {
    "minCores": 1,
    "minMemoryMB": 1024,
    "minDiskGB": 10,
    "recommendedCores": 2,
    "recommendedMemoryMB": 2048,
    "recommendedDiskGB": 20
  },
  "variables": [
    { "name": "hostname", "type": "string", "label": "Hostname", "required": true }
  ],
  "terraform": {
    "module": "generic",
    "variableMapping": { "hostname": "hostname" },
    "outputs": []
  }
}`;

export default function Templates() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({
    slug: '',
    name: '',
    description: '',
    category: 'custom',
    version: '1.0.0',
    definition: SAMPLE_DEFINITION,
  });

  const { data, isLoading } = useQuery({
    queryKey: ['catalog-templates', orgId],
    queryFn: () => api.get<{ templates: any[] }>(`/catalog/templates/${orgId}`),
    enabled: !!orgId,
  });

  const createMutation = useMutation({
    mutationFn: () => {
      const definition = JSON.parse(form.definition);
      return api.post(`/catalog/templates/${orgId}`, {
        ...form,
        definition,
      });
    },
    onSuccess: () => {
      toast.success(t('templates.saved'));
      setShowForm(false);
      setForm({
        slug: '',
        name: '',
        description: '',
        category: 'custom',
        version: '1.0.0',
        definition: SAMPLE_DEFINITION,
      });
      queryClient.invalidateQueries({ queryKey: ['catalog-templates', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/catalog/templates/${orgId}/${id}`),
    onSuccess: () => {
      toast.success(t('templates.deleted'));
      queryClient.invalidateQueries({ queryKey: ['catalog-templates', orgId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const templates = data?.templates || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">
            {t('templates.title')}
          </h1>
          <p className="text-gray-500 dark:text-gray-400">{t('templates.subtitle')}</p>
        </div>
        <button
          onClick={() => setShowForm(true)}
          className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
        >
          <Plus className="w-4 h-4" />
          {t('templates.add')}
        </button>
      </div>

      {showForm && (
        <div className="mb-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
            {t('templates.new')}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2 mb-4">
            <input
              type="text"
              value={form.slug}
              onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
              placeholder={t('templates.slug')}
              className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
            <input
              type="text"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder={t('templates.name')}
              className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
            <input
              type="text"
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              placeholder={t('templates.category')}
              className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
            <input
              type="text"
              value={form.version}
              onChange={(e) => setForm((f) => ({ ...f, version: e.target.value }))}
              placeholder={t('templates.version')}
              className="rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white"
            />
          </div>
          <textarea
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            placeholder={t('templates.description')}
            className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white mb-4"
            rows={2}
          />
          <textarea
            value={form.definition}
            onChange={(e) => setForm((f) => ({ ...f, definition: e.target.value }))}
            placeholder={t('templates.definition')}
            className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm font-mono text-gray-900 dark:text-white mb-4"
            rows={12}
          />
          <div className="flex gap-2">
            <button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {createMutation.isPending ? t('common.saving') : t('common.save')}
            </button>
            <button
              onClick={() => setShowForm(false)}
              className="rounded-lg px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-gray-500">{t('common.loading')}</p>
      ) : templates.length === 0 ? (
        <p className="text-gray-500">{t('templates.empty')}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {templates.map((t: any) => (
            <div
              key={t.id}
              className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800"
            >
              <div className="flex items-center gap-2 mb-2">
                <Box className="w-5 h-5 text-accent-600" />
                <h3 className="font-semibold text-gray-900 dark:text-white">{t.name}</h3>
              </div>
              <p className="text-xs text-gray-500 mb-1">
                {t.slug} · {t.category}
              </p>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                {t.description || '-'}
              </p>
              <div className="flex items-center justify-between">
                <span className="text-xs text-gray-400">v{t.version}</span>
                <button
                  onClick={() => deleteMutation.mutate(t.id)}
                  disabled={deleteMutation.isPending}
                  className="text-gray-400 hover:text-red-500 disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
