import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';

export function ServiceMembersSection({ serviceId, orgId }: { serviceId: string; orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<'VIEWER' | 'MEMBER' | 'ADMIN'>('VIEWER');

  const { data: membersData } = useQuery({
    queryKey: ['service-members', serviceId],
    queryFn: () => api.get<{ members: any[] }>(`/services/${serviceId}/members`),
  });

  const { data: orgMembersData } = useQuery({
    queryKey: ['org-members', orgId],
    queryFn: () => api.get<{ members: any[] }>(`/orgs/${orgId}/members`),
    enabled: !!orgId,
  });

  const addMutation = useMutation({
    mutationFn: () => api.put(`/services/${serviceId}/members`, { userId, role }),
    onSuccess: () => {
      toast.success(t('services.memberAdded'));
      setUserId('');
      queryClient.invalidateQueries({ queryKey: ['service-members', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const removeMutation = useMutation({
    mutationFn: (uid: string) => api.delete(`/services/${serviceId}/members/${uid}`),
    onSuccess: () => {
      toast.success(t('services.memberRemoved'));
      queryClient.invalidateQueries({ queryKey: ['service-members', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const members = membersData?.members || [];
  const orgMembers = orgMembersData?.members || [];
  const eligibleUsers = orgMembers.filter(
    (m: any) => !members.some((sm: any) => sm.userId === m.user.id)
  );

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
        {t('services.members')}
      </h2>
      {members.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500 mb-4">{t('services.noMembers')}</p>
      ) : (
        <ul className="space-y-2 mb-4">
          {members.map((m: any) => (
            <li
              key={m.id}
              className="flex items-center justify-between rounded-lg bg-zinc-50 dark:bg-zinc-800 p-3"
            >
              <div>
                <p className="text-sm font-medium text-zinc-900 dark:text-white">
                  {m.user.name || m.user.email}
                </p>
                <p className="text-xs text-zinc-500">{m.user.email}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-accent-100 dark:bg-accent-900/30 text-accent-700 dark:text-accent-300">
                  {m.role}
                </span>
                <button
                  onClick={() => removeMutation.mutate(m.userId)}
                  disabled={removeMutation.isPending}
                  className="text-zinc-500 hover:text-red-500 disabled:opacity-50"
                >
                  {t('common.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {eligibleUsers.length > 0 && (
        <div className="flex gap-2">
          <select
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          >
            <option value="">{t('services.selectUser')}</option>
            {eligibleUsers.map((m: any) => (
              <option key={m.user.id} value={m.user.id}>
                {m.user.name || m.user.email}
              </option>
            ))}
          </select>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as any)}
            className="w-28 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
          >
            <option value="VIEWER">VIEWER</option>
            <option value="MEMBER">MEMBER</option>
            <option value="ADMIN">ADMIN</option>
          </select>
          <button
            onClick={() => addMutation.mutate()}
            disabled={!userId || addMutation.isPending}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {t('common.add')}
          </button>
        </div>
      )}
    </div>
  );
}
