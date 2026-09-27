import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

export function ServiceDependenciesSection({
  serviceId,
  orgId,
}: {
  serviceId: string;
  orgId: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const [seeded, setSeeded] = useState(false);

  const { data: service } = useQuery({
    queryKey: ['service', serviceId],
    queryFn: () => api.get<{ service: any }>(`/services/${serviceId}`),
  });

  const { data: servicesData } = useQuery({
    queryKey: ['services', orgId],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${orgId}`),
    enabled: !!orgId,
  });

  const dependsOn = service?.service?.dependsOn;
  useEffect(() => {
    // Seed the selection once the service query resolves. A useState
    // initializer ran before the data existed, so saved dependencies were
    // never pre-checked.
    if (!seeded && dependsOn) {
      setSelected(dependsOn);
      setSeeded(true);
    }
  }, [dependsOn, seeded]);

  const saveMutation = useMutation({
    mutationFn: (dependsOn: string[]) =>
      api.patch(`/services/${serviceId}/dependencies`, { dependsOn }),
    onSuccess: () => {
      toast.success(t('services.dependenciesSaved', { defaultValue: 'Dependencies saved' }));
      queryClient.invalidateQueries({ queryKey: ['service', serviceId] });
      queryClient.invalidateQueries({ queryKey: ['services-graph', orgId] });
    },
    onError: (err) => toast.error(err.message),
  });

  const available = (servicesData?.services || []).filter((s: any) => s.id !== serviceId);

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
        {t('services.dependencies')}
      </h2>
      {available.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">
          {t('services.noDependenciesAvailable', { defaultValue: 'No other services available' })}
        </p>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {available.map((s: any) => (
              <label
                key={s.id}
                className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(s.id)}
                  onChange={(e) => {
                    setSelected((prev) =>
                      e.target.checked ? [...prev, s.id] : prev.filter((id) => id !== s.id)
                    );
                  }}
                  className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                />
                {s.name}
              </label>
            ))}
          </div>
          <button
            onClick={() => saveMutation.mutate(selected)}
            disabled={saveMutation.isPending}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? t('common.saving') : t('common.save')}
          </button>
        </div>
      )}
    </div>
  );
}
