import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Server, Box, Activity, Plus } from 'lucide-react';

export default function Dashboard() {
  const { data: serversData } = useQuery({
    queryKey: ['servers'],
    queryFn: () => api.get<{ servers: any[] }>('/servers'),
  });

  const { data: servicesData } = useQuery({
    queryKey: ['services'],
    queryFn: () => api.get<{ services: any[] }>('/services'),
  });

  const servers = serversData?.servers || [];
  const services = servicesData?.services || [];

  const runningServices = services.filter((s) => s.status === 'RUNNING').length;
  const readyServers = servers.filter((s) => s.status === 'READY').length;

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
        <Link
          to="/servers/add"
          className="flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
        >
          <Plus className="h-4 w-4" />
          Add Server
        </Link>
      </div>

      {/* Stats */}
      <div className="mb-8 grid grid-cols-1 gap-6 sm:grid-cols-3">
        <div className="rounded-lg bg-white p-6 shadow">
          <div className="flex items-center gap-4">
            <div className="rounded-full bg-blue-100 p-3">
              <Server className="h-6 w-6 text-blue-600" />
            </div>
            <div>
              <div className="text-2xl font-bold text-gray-900">
                {readyServers}/{servers.length}
              </div>
              <div className="text-sm text-gray-500">Servers Ready</div>
            </div>
          </div>
        </div>

        <div className="rounded-lg bg-white p-6 shadow">
          <div className="flex items-center gap-4">
            <div className="rounded-full bg-green-100 p-3">
              <Box className="h-6 w-6 text-green-600" />
            </div>
            <div>
              <div className="text-2xl font-bold text-gray-900">
                {runningServices}/{services.length}
              </div>
              <div className="text-sm text-gray-500">Services Running</div>
            </div>
          </div>
        </div>

        <div className="rounded-lg bg-white p-6 shadow">
          <div className="flex items-center gap-4">
            <div className="rounded-full bg-purple-100 p-3">
              <Activity className="h-6 w-6 text-purple-600" />
            </div>
            <div>
              <div className="text-2xl font-bold text-gray-900">
                {servers.reduce((acc, s) => acc + (s.cpuUsage || 0), 0).toFixed(0)}%
              </div>
              <div className="text-sm text-gray-500">Avg CPU Usage</div>
            </div>
          </div>
        </div>
      </div>

      {/* Servers */}
      <div className="mb-8">
        <h2 className="mb-4 text-lg font-semibold text-gray-900">Servers</h2>
        {servers.length === 0 ? (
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
                className="rounded-lg bg-white p-4 shadow hover:shadow-md"
              >
                <div className="flex items-center justify-between">
                  <h3 className="font-medium text-gray-900">{server.name}</h3>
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
                <p className="mt-1 text-sm text-gray-500">{server.ipAddress}</p>
                <div className="mt-2 text-xs text-gray-400">
                  {server._count?.services || 0} services
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      {/* Services */}
      <div>
        <h2 className="mb-4 text-lg font-semibold text-gray-900">Services</h2>
        {services.length === 0 ? (
          <div className="rounded-lg bg-white p-8 text-center shadow">
            <Box className="mx-auto h-12 w-12 text-gray-400" />
            <p className="mt-2 text-gray-500">No services deployed yet</p>
            <Link
              to="/marketplace"
              className="mt-4 inline-block text-blue-600 hover:underline"
            >
              Browse marketplace
            </Link>
          </div>
        ) : (
          <div className="rounded-lg bg-white shadow">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                    Service
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                    Server
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500">
                    IP
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 bg-white">
                {services.map((service) => (
                  <tr key={service.id}>
                    <td className="whitespace-nowrap px-6 py-4">
                      <div className="font-medium text-gray-900">
                        {service.name}
                      </div>
                      <div className="text-sm text-gray-500">
                        {service.catalogSlug}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-gray-500">
                      {service.server?.name}
                    </td>
                    <td className="whitespace-nowrap px-6 py-4">
                      <span
                        className={`rounded-full px-2 py-1 text-xs font-medium ${
                          service.status === 'RUNNING'
                            ? 'bg-green-100 text-green-700'
                            : service.status === 'ERROR'
                              ? 'bg-red-100 text-red-700'
                              : 'bg-yellow-100 text-yellow-700'
                        }`}
                      >
                        {service.status}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-6 py-4 text-sm text-gray-500">
                      {service.ipAddress || '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
