import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Plus, Server } from 'lucide-react';

export default function Servers() {
  const { data, isLoading } = useQuery({
    queryKey: ['servers'],
    queryFn: () => api.get<{ servers: any[] }>('/servers'),
  });

  const servers = data?.servers || [];

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Servers</h1>
        <Link
          to="/servers/add"
          className="flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          <Plus className="h-4 w-4" />
          Add Server
        </Link>
      </div>

      {isLoading ? (
        <div className="text-gray-500">Loading...</div>
      ) : servers.length === 0 ? (
        <div className="rounded-lg bg-white p-8 text-center shadow">
          <Server className="mx-auto h-12 w-12 text-gray-400" />
          <p className="mt-2 text-gray-500">No servers added yet</p>
          <Link
            to="/servers/add"
            className="mt-4 inline-block text-blue-600 hover:underline"
          >
            Add your first server
          </Link>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {servers.map((server) => (
            <Link
              key={server.id}
              to={`/servers/${server.id}`}
              className="rounded-lg bg-white p-6 shadow hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-lg font-medium text-gray-900">
                  {server.name}
                </h3>
                <span
                  className={`rounded-full px-2 py-1 text-xs font-medium ${
                    server.status === 'READY'
                      ? 'bg-green-100 text-green-700'
                      : server.status === 'ERROR'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-yellow-100 text-yellow-700'
                  }`}
                >
                  {server.status}
                </span>
              </div>
              <p className="mt-1 text-gray-500">{server.ipAddress}</p>

              {server.cpuCores && (
                <div className="mt-4 grid grid-cols-3 gap-2 text-center text-sm">
                  <div>
                    <div className="font-medium text-gray-900">
                      {server.cpuCores}
                    </div>
                    <div className="text-xs text-gray-500">Cores</div>
                  </div>
                  <div>
                    <div className="font-medium text-gray-900">
                      {Math.round(server.memoryMB / 1024)}GB
                    </div>
                    <div className="text-xs text-gray-500">RAM</div>
                  </div>
                  <div>
                    <div className="font-medium text-gray-900">
                      {server.diskGB}GB
                    </div>
                    <div className="text-xs text-gray-500">Disk</div>
                  </div>
                </div>
              )}

              <div className="mt-4 text-sm text-gray-400">
                {server._count?.services || 0} services deployed
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
