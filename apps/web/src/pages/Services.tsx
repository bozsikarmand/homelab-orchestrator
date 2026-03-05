import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';
import { CardSkeleton } from '../components/Skeleton';
import { Boxes, ExternalLink, Globe } from 'lucide-react';

function getAdminUrl(service: any): string | null {
  const outputs = service.outputs as Record<string, any> | null;
  if (!outputs) return null;

  // Try common output keys for admin/web URLs
  for (const key of ['api_addr', 'admin_url', 'web_url', 'url']) {
    const val = outputs[key];
    if (val) {
      const url = typeof val === 'object' ? val.value : String(val);
      if (typeof url === 'string' && url.startsWith('http')) return url;
    }
  }

  // Fallback: if we have an IP, link to it
  if (service.ipAddress) {
    return `http://${service.ipAddress}`;
  }

  return null;
}

export default function Services() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const { data, isLoading } = useQuery({
    queryKey: ['services', orgId],
    queryFn: () => api.get<{ services: any[] }>(`/services/org/${orgId}`),
    enabled: !!orgId,
  });

  const services = data?.services || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t('services.title')}</h1>
        <Link
          to="/marketplace"
          className="flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 transition-colors"
        >
          {t('common.deploy')}
        </Link>
      </div>

      {isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : services.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-gray-900 p-12 text-center border border-gray-200 dark:border-gray-800">
          <Boxes className="mx-auto h-12 w-12 text-gray-400 dark:text-gray-600" />
          <p className="mt-3 text-gray-500 dark:text-gray-400">{t('services.noServices')}</p>
          <Link
            to="/marketplace"
            className="mt-4 inline-flex items-center gap-2 text-brand-600 hover:text-brand-500"
          >
            {t('common.deploy')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {services.map((service: any) => {
            const adminUrl = getAdminUrl(service);

            return (
              <div
                key={service.id}
                className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800"
              >
                <div className="flex items-center justify-between mb-3">
                  <Link
                    to={`/services/${service.id}`}
                    className="text-lg font-semibold text-gray-900 dark:text-white hover:text-brand-600 dark:hover:text-brand-400 transition-colors"
                  >
                    {service.name}
                  </Link>
                  <StatusBadge status={service.status} />
                </div>

                <p className="text-sm text-gray-500 dark:text-gray-400 mb-1">
                  {service.catalogSlug}
                </p>

                {service.ipAddress && (
                  <div className="flex items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400 mb-4">
                    <Globe className="w-3.5 h-3.5" />
                    {service.ipAddress}
                  </div>
                )}

                {service.server && (
                  <p className="text-xs text-gray-400 dark:text-gray-500 mb-4">
                    {service.server.name}
                  </p>
                )}

                <div className="flex items-center gap-2 mt-auto pt-2 border-t border-gray-100 dark:border-gray-800">
                  <Link
                    to={`/services/${service.id}`}
                    className="text-sm text-brand-600 hover:text-brand-500 dark:text-brand-400 dark:hover:text-brand-300"
                  >
                    {t('services.details')}
                  </Link>

                  {adminUrl && service.status === 'RUNNING' && (
                    <a
                      href={adminUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ml-auto flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1.5 text-sm text-white hover:bg-brand-700 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Admin
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
