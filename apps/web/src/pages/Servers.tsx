import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';
import { CardSkeleton } from '../components/Skeleton';
import { Plus, Server, Cpu, MemoryStick, HardDrive } from 'lucide-react';

export default function Servers() {
  const { t } = useTranslation();
  const { currentOrg } = useAuth();
  const orgId = currentOrg?.id;

  const { data, isLoading, isError } = useQuery({
    queryKey: ['servers', orgId],
    queryFn: () => api.get<{ servers: any[] }>(`/servers/org/${orgId}`),
    enabled: !!orgId,
  });

  const servers = data?.servers || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t('servers.title')}</h1>
        <Link
          to="/servers/add"
          className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 transition-colors"
        >
          <Plus className="h-4 w-4" />
          {t('servers.addServer')}
        </Link>
      </div>

      {isError ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-12 text-center dark:border-red-800 dark:bg-red-900/20">
          <p className="text-sm text-red-600 dark:text-red-400">
            {t('errors.loadFailed', { defaultValue: 'Failed to load servers. Please try again.' })}
          </p>
        </div>
      ) : isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <CardSkeleton />
          <CardSkeleton />
          <CardSkeleton />
        </div>
      ) : servers.length === 0 ? (
        <div className="rounded-xl bg-white dark:bg-gray-900 p-12 text-center border border-gray-200 dark:border-gray-800">
          <Server className="mx-auto h-12 w-12 text-gray-400 dark:text-gray-600" />
          <p className="mt-3 text-gray-500 dark:text-gray-400">{t('servers.noServers')}</p>
          <p className="mt-1 text-sm text-gray-400 dark:text-gray-500">
            {t('servers.noServersDesc')}
          </p>
          <Link
            to="/servers/add"
            className="mt-4 inline-flex items-center gap-2 text-accent-600 hover:text-accent-500"
          >
            <Plus className="w-4 h-4" />
            {t('servers.addServer')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {servers.map((server: any) => (
            <Link
              key={server.id}
              to={`/servers/${server.id}`}
              className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800 hover:border-accent-300 dark:hover:border-accent-700 transition-colors"
            >
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  {server.name}
                </h3>
                <StatusBadge status={server.status} />
              </div>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-2">{server.ipAddress}</p>
              {server.region && (
                <p className="text-xs text-accent-600 dark:text-accent-400 mb-4">{server.region}</p>
              )}
              {!server.region && <div className="mb-4" />}

              {server.cpuCores && (
                <div className="grid grid-cols-3 gap-3 text-center text-sm">
                  <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-2">
                    <Cpu className="w-4 h-4 mx-auto text-gray-400 mb-1" />
                    <div className="font-medium text-gray-900 dark:text-white">
                      {server.cpuCores}
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {t('servers.cores')}
                    </div>
                  </div>
                  <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-2">
                    <MemoryStick className="w-4 h-4 mx-auto text-gray-400 mb-1" />
                    <div className="font-medium text-gray-900 dark:text-white">
                      {Math.round((server.memoryMB || 0) / 1024)}G
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {t('servers.memory')}
                    </div>
                  </div>
                  <div className="rounded-lg bg-gray-50 dark:bg-gray-800 p-2">
                    <HardDrive className="w-4 h-4 mx-auto text-gray-400 mb-1" />
                    <div className="font-medium text-gray-900 dark:text-white">
                      {server.diskGB}G
                    </div>
                    <div className="text-xs text-gray-500 dark:text-gray-400">
                      {t('servers.disk')}
                    </div>
                  </div>
                </div>
              )}

              <div className="mt-4 text-sm text-gray-400 dark:text-gray-500">
                {server._count?.services || 0} {t('servers.services').toLowerCase()}
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
