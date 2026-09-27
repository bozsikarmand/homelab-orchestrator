import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Users, RefreshCw, Plus, Trash2 } from 'lucide-react';

interface Workspace {
  name: string;
  id: number;
}

export function ApexWorkspacesPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [newWorkspace, setNewWorkspace] = useState('');
  const [devUsername, setDevUsername] = useState('');
  const [devPassword, setDevPassword] = useState('');
  const [devEmail, setDevEmail] = useState('');

  const { data: workspaces, isLoading } = useQuery({
    queryKey: ['apex-workspaces', serviceId],
    queryFn: async () => {
      const res = await api.get<{ workspaces: Workspace[] }>(
        `/services/${serviceId}/apex/workspaces`
      );
      return res.workspaces;
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!newWorkspace.trim()) throw new Error(t('apex.workspaces.nameRequired'));
      await api.post(`/services/${serviceId}/apex/workspaces`, {
        workspaceName: newWorkspace.trim(),
        devUsername: devUsername.trim() || undefined,
        devPassword: devPassword.trim() || undefined,
        devEmail: devEmail.trim() || undefined,
      });
    },
    onSuccess: () => {
      toast.success(t('apex.workspaces.createStarted'));
      setNewWorkspace('');
      setDevUsername('');
      setDevPassword('');
      setDevEmail('');
      queryClient.invalidateQueries({ queryKey: ['apex-workspaces', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (name: string) => {
      await api.del(`/services/${serviceId}/apex/workspaces/${encodeURIComponent(name)}`);
    },
    onSuccess: () => {
      toast.success(t('apex.workspaces.deleteStarted'));
      queryClient.invalidateQueries({ queryKey: ['apex-workspaces', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <Users className="w-5 h-5" /> {t('apex.workspaces.title')}
        </h2>
        <button
          onClick={() =>
            queryClient.invalidateQueries({ queryKey: ['apex-workspaces', serviceId] })
          }
          disabled={isLoading}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`w-4 h-4 text-zinc-500 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isLoading ? (
        <p className="text-sm text-zinc-500">{t('common.loading')}</p>
      ) : (
        <div className="space-y-4">
          {workspaces && workspaces.length > 0 ? (
            <ul className="space-y-2">
              {workspaces.map((ws) => (
                <li
                  key={ws.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
                >
                  <div>
                    <div className="text-sm font-medium text-zinc-900 dark:text-white">
                      {ws.name}
                    </div>
                    <div className="text-xs text-zinc-500">ID: {ws.id}</div>
                  </div>
                  <button
                    onClick={() => {
                      if (confirm(t('apex.workspaces.confirmDelete', { name: ws.name }))) {
                        deleteMutation.mutate(ws.name);
                      }
                    }}
                    disabled={deleteMutation.isPending}
                    className="text-red-600 hover:text-red-500 p-1"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-zinc-500 dark:text-zinc-500">
              {t('apex.workspaces.noWorkspaces')}
            </p>
          )}

          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4">
            <h3 className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
              {t('apex.workspaces.createNew')}
            </h3>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                  {t('apex.workspaces.workspaceName')}
                </label>
                <input
                  type="text"
                  value={newWorkspace}
                  onChange={(e) => setNewWorkspace(e.target.value)}
                  placeholder="e.g. MYAPP"
                  className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                  {t('apex.workspaces.devUsername')}
                </label>
                <input
                  type="text"
                  value={devUsername}
                  onChange={(e) => setDevUsername(e.target.value)}
                  placeholder={t('apex.workspaces.optional')}
                  className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                  {t('apex.workspaces.devPassword')}
                </label>
                <input
                  type="password"
                  value={devPassword}
                  onChange={(e) => setDevPassword(e.target.value)}
                  placeholder={t('apex.workspaces.optional')}
                  className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-500 dark:text-zinc-500 mb-1">
                  {t('apex.workspaces.devEmail')}
                </label>
                <input
                  type="email"
                  value={devEmail}
                  onChange={(e) => setDevEmail(e.target.value)}
                  placeholder="dev@localhost"
                  className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                />
              </div>
              <button
                onClick={() => createMutation.mutate()}
                disabled={createMutation.isPending || !newWorkspace.trim()}
                className="flex items-center gap-1 px-3 py-1.5 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                {createMutation.isPending ? t('common.loading') : t('apex.workspaces.create')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
