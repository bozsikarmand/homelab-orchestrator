import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { CalendarClock, Plus, Play, Trash2 } from 'lucide-react';

interface ServiceTask {
  id: string;
  name: string;
  command: string;
  cronExpression: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
}

export function ServiceTasksPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [cron, setCron] = useState('0 3 * * *');

  const { data: tasks, isLoading } = useQuery({
    queryKey: ['service-tasks', serviceId],
    queryFn: async () => {
      const res = await api.get<{ tasks: ServiceTask[] }>(`/services/${serviceId}/tasks`);
      return res.tasks;
    },
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['service-tasks', serviceId] });

  const createMutation = useMutation({
    mutationFn: async () => {
      await api.post(`/services/${serviceId}/tasks`, { name, command, cronExpression: cron });
    },
    onSuccess: () => {
      toast.success(t('serviceTasks.created'));
      setShowForm(false);
      setName('');
      setCommand('');
      setCron('0 3 * * *');
      invalidate();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleMutation = useMutation({
    mutationFn: async (task: ServiceTask) => {
      await api.patch(`/services/${serviceId}/tasks/${task.id}`, { enabled: !task.enabled });
    },
    onSuccess: invalidate,
    onError: (err: Error) => toast.error(err.message),
  });

  const runMutation = useMutation({
    mutationFn: async (taskId: string) => {
      await api.post(`/services/${serviceId}/tasks/${taskId}/run`, {});
    },
    onSuccess: () => toast.success(t('serviceTasks.queued')),
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (taskId: string) => {
      await api.delete(`/services/${serviceId}/tasks/${taskId}`);
    },
    onSuccess: invalidate,
    onError: (err: Error) => toast.error(err.message),
  });

  const inputClass =
    'px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white';

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white">
          <CalendarClock className="w-5 h-5" /> {t('serviceTasks.title')}
        </h2>
        <button
          onClick={() => setShowForm(!showForm)}
          className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-accent-600 text-white rounded-lg hover:bg-accent-700"
        >
          <Plus className="w-3.5 h-3.5" /> {t('serviceTasks.new')}
        </button>
      </div>

      {showForm && (
        <div className="mb-4 p-3 rounded-lg bg-gray-50 dark:bg-gray-800 space-y-2">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('serviceTasks.namePlaceholder')}
            className={`${inputClass} w-full`}
          />
          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={t('serviceTasks.commandPlaceholder')}
            className={`${inputClass} w-full font-mono`}
          />
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              placeholder="0 3 * * *"
              className={`${inputClass} w-40 font-mono`}
            />
            <span className="text-xs text-gray-400">{t('serviceTasks.cronHint')}</span>
            <button
              onClick={() => createMutation.mutate()}
              disabled={createMutation.isPending || !name.trim() || !command.trim()}
              className="ml-auto px-3 py-1.5 text-xs bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
            >
              {createMutation.isPending ? t('common.loading') : t('common.save')}
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <p className="text-sm text-gray-400">{t('common.loading')}</p>
      ) : tasks && tasks.length > 0 ? (
        <ul className="space-y-2">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex items-center justify-between gap-3 p-3 rounded-lg bg-gray-50 dark:bg-gray-800"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-gray-900 dark:text-white truncate">
                  {task.name}
                </div>
                <div className="text-xs text-gray-500 font-mono truncate">{task.command}</div>
                <div className="text-xs text-gray-400 mt-0.5">
                  <span className="font-mono">{task.cronExpression}</span>
                  {task.lastRunAt && (
                    <>
                      {' '}
                      — {t('serviceTasks.lastRun')}: {new Date(task.lastRunAt).toLocaleString()}
                      {task.lastStatus && (
                        <span
                          className={
                            task.lastStatus === 'SUCCESS'
                              ? 'text-green-600 dark:text-green-400'
                              : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {' '}
                          ({task.lastStatus})
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => runMutation.mutate(task.id)}
                  title={t('serviceTasks.runNow')}
                  className="p-1.5 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700"
                >
                  <Play className="w-4 h-4 text-gray-500" />
                </button>
                <button
                  onClick={() => toggleMutation.mutate(task)}
                  className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${task.enabled ? 'bg-accent-600' : 'bg-gray-300 dark:bg-gray-600'}`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${task.enabled ? 'translate-x-4.5' : 'translate-x-0.5'}`}
                  />
                </button>
                <button
                  onClick={() => {
                    if (confirm(t('serviceTasks.confirmDelete'))) deleteMutation.mutate(task.id);
                  }}
                  title={t('common.delete')}
                  className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20"
                >
                  <Trash2 className="w-4 h-4 text-red-500" />
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('serviceTasks.noTasks')}</p>
      )}
    </div>
  );
}
