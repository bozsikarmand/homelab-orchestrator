import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';

export default function ServerDetail() {
  const { id } = useParams<{ id: string }>();

  const { data, isLoading } = useQuery({
    queryKey: ['server', id],
    queryFn: () => api.get<{ server: any }>(`/servers/${id}`),
    enabled: !!id,
  });

  if (isLoading) {
    return <div className="text-gray-500">Loading...</div>;
  }

  const server = data?.server;

  if (!server) {
    return <div className="text-gray-500">Server not found</div>;
  }

  return (
    <div>
      <div className="mb-8">
        <h1 className="text-2xl font-bold text-gray-900">{server.name}</h1>
        <p className="text-gray-500">{server.ipAddress}</p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Server Info */}
        <div className="rounded-lg bg-white p-6 shadow">
          <h2 className="mb-4 text-lg font-semibold text-gray-900">
            Server Info
          </h2>
          <dl className="space-y-2">
            <div className="flex justify-between">
              <dt className="text-gray-500">Status</dt>
              <dd>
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
              </dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-gray-500">SSH User</dt>
              <dd className="text-gray-900">{server.sshUser}</dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-gray-500">Hardened</dt>
              <dd className="text-gray-900">{server.hardened ? 'Yes' : 'No'}</dd>
            </div>
            {server.cpuCores && (
              <>
                <div className="flex justify-between">
                  <dt className="text-gray-500">CPU Cores</dt>
                  <dd className="text-gray-900">{server.cpuCores}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Memory</dt>
                  <dd className="text-gray-900">
                    {Math.round(server.memoryMB / 1024)}GB
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-gray-500">Disk</dt>
                  <dd className="text-gray-900">{server.diskGB}GB</dd>
                </div>
              </>
            )}
          </dl>
        </div>

        {/* Services */}
        <div className="rounded-lg bg-white p-6 shadow">
          <h2 className="mb-4 text-lg font-semibold text-gray-900">Services</h2>
          {server.services?.length === 0 ? (
            <p className="text-gray-500">No services deployed</p>
          ) : (
            <ul className="space-y-2">
              {server.services?.map((service: any) => (
                <li
                  key={service.id}
                  className="flex items-center justify-between rounded-md bg-gray-50 p-3"
                >
                  <div>
                    <div className="font-medium text-gray-900">
                      {service.name}
                    </div>
                    <div className="text-sm text-gray-500">
                      {service.ipAddress}
                    </div>
                  </div>
                  <span
                    className={`rounded-full px-2 py-1 text-xs font-medium ${
                      service.status === 'RUNNING'
                        ? 'bg-green-100 text-green-700'
                        : 'bg-yellow-100 text-yellow-700'
                    }`}
                  >
                    {service.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
