import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

export function ServiceTagsSection({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');

  const { data } = useQuery({
    queryKey: ['service', serviceId],
    queryFn: () => api.get<{ service: any }>(`/services/${serviceId}`),
  });

  const saveMutation = useMutation({
    mutationFn: (tags: string[]) => api.patch(`/services/${serviceId}/tags`, { tags }),
    onSuccess: () => {
      toast.success(t('services.tagsSaved'));
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const tags: string[] = data?.service?.tags || [];

  const addTag = () => {
    const tag = input.trim().toLowerCase();
    if (!tag || tags.includes(tag)) return;
    saveMutation.mutate([...tags, tag]);
    setInput('');
  };

  const removeTag = (tag: string) => {
    saveMutation.mutate(tags.filter((t) => t !== tag));
  };

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
        {t('services.tags')}
      </h2>
      <div className="flex flex-wrap gap-2 mb-3">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-full bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
          >
            {tag}
            <button onClick={() => removeTag(tag)} className="text-zinc-500 hover:text-red-500">
              ×
            </button>
          </span>
        ))}
        {tags.length === 0 && (
          <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('services.noTags')}</p>
        )}
      </div>
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addTag()}
          placeholder={t('services.tagPlaceholder')}
          className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
        />
        <button
          onClick={addTag}
          disabled={!input.trim() || saveMutation.isPending}
          className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
        >
          {t('common.add')}
        </button>
      </div>
    </div>
  );
}
