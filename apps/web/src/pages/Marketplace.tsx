import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Lock, Globe, Shield, Database } from 'lucide-react';

const iconMap: Record<string, any> = {
  lock: Lock,
  globe: Globe,
  shield: Shield,
  database: Database,
};

export default function Marketplace() {
  const { data, isLoading } = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api.get<{ catalog: any }>('/catalog'),
  });

  if (isLoading) {
    return <div className="text-gray-500">Loading...</div>;
  }

  const catalog = data?.catalog;

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900">Marketplace</h1>
        <p className="text-gray-500">
          Browse and deploy services to your servers
        </p>
      </div>

      {!catalog?.services?.length ? (
        <div className="rounded-lg bg-white p-8 text-center shadow">
          <p className="text-gray-500">
            No services available in the catalog yet.
          </p>
          <p className="mt-2 text-sm text-gray-400">
            Add service definitions to packages/services/
          </p>
        </div>
      ) : (
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {catalog.services.map((service: any) => {
            const Icon = iconMap[service.icon] || Database;

            return (
              <div
                key={service.slug}
                className="rounded-lg bg-white p-6 shadow hover:shadow-md"
              >
                <div className="flex items-start gap-4">
                  <div className="rounded-lg bg-blue-100 p-3">
                    <Icon className="h-6 w-6 text-blue-600" />
                  </div>
                  <div className="flex-1">
                    <h3 className="font-semibold text-gray-900">
                      {service.displayName || service.name}
                    </h3>
                    <p className="mt-1 text-sm text-gray-500">
                      {service.description}
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between text-sm">
                  <span className="text-gray-500">
                    {service.resources?.recommendedMemoryMB
                      ? `${Math.round(service.resources.recommendedMemoryMB / 1024)}GB RAM`
                      : 'N/A'}
                  </span>
                  <span className="text-gray-500">v{service.version}</span>
                </div>

                <button
                  className="mt-4 w-full rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                  onClick={() => {
                    // TODO: Open deploy modal
                    alert('Deploy modal coming soon!');
                  }}
                >
                  Deploy
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
