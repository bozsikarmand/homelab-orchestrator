import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';

export default function AddServer() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [formData, setFormData] = useState({
    name: '',
    ipAddress: '',
    sshUser: 'root',
    proxmoxEndpoint: '',
    proxmoxToken: '',
  });

  const [step, setStep] = useState(1);

  const createMutation = useMutation({
    mutationFn: (data: typeof formData) => api.post('/servers', data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['servers'] });
    },
  });

  const adoptMutation = useMutation({
    mutationFn: (serverId: string) => api.post(`/servers/${serverId}/adopt`),
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (step === 1) {
      // Create server
      const result = await createMutation.mutateAsync(formData);
      const serverId = (result as any).server.id;

      // Auto-generate Proxmox endpoint
      setFormData((prev) => ({
        ...prev,
        proxmoxEndpoint: `https://${prev.ipAddress}:8006`,
      }));

      setStep(2);
    } else {
      // Adopt server (connect to Proxmox)
      const servers = await api.get<{ servers: any[] }>('/servers');
      const server = servers.servers.find((s) => s.ipAddress === formData.ipAddress);

      if (server) {
        await api.put(`/servers/${server.id}`, {
          proxmoxEndpoint: formData.proxmoxEndpoint,
          proxmoxToken: formData.proxmoxToken,
        });
        await adoptMutation.mutateAsync(server.id);
      }

      navigate('/servers');
    }
  };

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-8 text-2xl font-bold text-gray-900">Add Server</h1>

      {/* Steps */}
      <div className="mb-8 flex gap-4">
        <div
          className={`flex-1 rounded-lg p-4 ${step === 1 ? 'bg-blue-50 border-2 border-blue-500' : 'bg-gray-100'}`}
        >
          <div className="text-sm font-medium text-gray-500">Step 1</div>
          <div className="font-medium text-gray-900">Server Details</div>
        </div>
        <div
          className={`flex-1 rounded-lg p-4 ${step === 2 ? 'bg-blue-50 border-2 border-blue-500' : 'bg-gray-100'}`}
        >
          <div className="text-sm font-medium text-gray-500">Step 2</div>
          <div className="font-medium text-gray-900">Proxmox Connection</div>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="rounded-lg bg-white p-6 shadow">
        {step === 1 && (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700">
                Server Name
              </label>
              <input
                type="text"
                value={formData.name}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, name: e.target.value }))
                }
                placeholder="my-homelab-server"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700">
                IP Address
              </label>
              <input
                type="text"
                value={formData.ipAddress}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, ipAddress: e.target.value }))
                }
                placeholder="192.168.1.100"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700">
                SSH User
              </label>
              <input
                type="text"
                value={formData.sshUser}
                onChange={(e) =>
                  setFormData((prev) => ({ ...prev, sshUser: e.target.value }))
                }
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                required
              />
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700">
                Proxmox API Endpoint
              </label>
              <input
                type="url"
                value={formData.proxmoxEndpoint}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    proxmoxEndpoint: e.target.value,
                  }))
                }
                placeholder="https://192.168.1.100:8006"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700">
                Proxmox API Token
              </label>
              <input
                type="password"
                value={formData.proxmoxToken}
                onChange={(e) =>
                  setFormData((prev) => ({
                    ...prev,
                    proxmoxToken: e.target.value,
                  }))
                }
                placeholder="user@pam!tokenid=xxxx-xxxx-xxxx"
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                required
              />
              <p className="mt-1 text-sm text-gray-500">
                Create token in Proxmox: Datacenter → Permissions → API Tokens
              </p>
            </div>
          </div>
        )}

        <div className="mt-6 flex justify-end gap-3">
          {step > 1 && (
            <button
              type="button"
              onClick={() => setStep(step - 1)}
              className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Back
            </button>
          )}
          <button
            type="submit"
            disabled={createMutation.isPending || adoptMutation.isPending}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {createMutation.isPending || adoptMutation.isPending
              ? 'Processing...'
              : step === 1
                ? 'Next'
                : 'Connect'}
          </button>
        </div>
      </form>
    </div>
  );
}
