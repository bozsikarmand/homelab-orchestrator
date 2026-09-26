import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { GitBranch, GitCommit, Download, Upload, RefreshCw, Eye, EyeOff } from 'lucide-react';

interface GitStatus {
  repoUrl: string | null;
  branch: string | null;
  lastCommit: string | null;
  dirty: boolean;
}

export function ApexGitPanel({ serviceId }: { serviceId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [appIds, setAppIds] = useState('');
  const [branch, setBranch] = useState('main');
  const [message, setMessage] = useState('');
  const [workspace, setWorkspace] = useState('CENTRAL');
  const [showConfig, setShowConfig] = useState(false);

  const { data: status, isLoading } = useQuery({
    queryKey: ['apex-git-status', serviceId],
    queryFn: async () => {
      const res = await api.get<{ status: GitStatus }>(`/services/${serviceId}/apex/git/status`);
      return res.status;
    },
  });

  const exportMutation = useMutation({
    mutationFn: async () => {
      const ids = appIds
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !isNaN(n));
      if (ids.length === 0) throw new Error(t('apex.git.appIdsRequired'));
      await api.post(`/services/${serviceId}/apex/git/export`, {
        workspace,
        appIds: ids,
        branch,
        message,
      });
    },
    onSuccess: () => {
      toast.success(t('apex.git.exportStarted'));
      queryClient.invalidateQueries({ queryKey: ['apex-git-status', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const importMutation = useMutation({
    mutationFn: async () => {
      const ids = appIds.trim()
        ? appIds
            .split(',')
            .map((s) => parseInt(s.trim(), 10))
            .filter((n) => !isNaN(n))
        : undefined;
      await api.post(`/services/${serviceId}/apex/git/import`, {
        workspace,
        appIds: ids,
        branch,
      });
    },
    onSuccess: () => {
      toast.success(t('apex.git.importStarted'));
      queryClient.invalidateQueries({ queryKey: ['apex-git-status', serviceId] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const refreshStatus = () => {
    queryClient.invalidateQueries({ queryKey: ['apex-git-status', serviceId] });
  };

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-white">
          <GitBranch className="w-5 h-5" /> {t('apex.git.title')}
        </h2>
        <button
          onClick={refreshStatus}
          disabled={isLoading}
          className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800"
        >
          <RefreshCw className={`w-4 h-4 text-zinc-500 ${isLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {isLoading ? (
        <p className="text-sm text-zinc-400">{t('common.loading')}</p>
      ) : !status?.repoUrl ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-400">{t('apex.git.noRepoConfigured')}</p>
      ) : (
        <div className="space-y-4">
          <div className="text-sm space-y-1">
            <div className="flex justify-between">
              <span className="text-zinc-500 dark:text-zinc-400">{t('apex.git.repo')}</span>
              <span className="text-zinc-900 dark:text-white truncate max-w-[60%]">
                {status.repoUrl}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-zinc-500 dark:text-zinc-400">{t('apex.git.branch')}</span>
              <span className="text-zinc-900 dark:text-white">{status.branch}</span>
            </div>
            {status.lastCommit && (
              <div className="flex justify-between">
                <span className="text-zinc-500 dark:text-zinc-400">{t('apex.git.lastCommit')}</span>
                <span className="text-zinc-900 dark:text-white flex items-center gap-1">
                  <GitCommit className="w-3.5 h-3.5" />
                  <span className="truncate max-w-[200px]">{status.lastCommit}</span>
                </span>
              </div>
            )}
            {status.dirty && (
              <div className="text-xs text-amber-600 dark:text-amber-400">
                {t('apex.git.dirtyWarning')}
              </div>
            )}
          </div>

          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4">
            <button
              onClick={() => setShowConfig((v) => !v)}
              className="flex items-center gap-1 text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3"
            >
              {showConfig ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              {t('apex.git.syncOptions')}
            </button>

            {showConfig && (
              <div className="space-y-3 mb-4">
                <div>
                  <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">
                    {t('apex.git.appIds')}
                  </label>
                  <input
                    type="text"
                    value={appIds}
                    onChange={(e) => setAppIds(e.target.value)}
                    placeholder="100, 101, 103"
                    className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">
                    {t('apex.git.workspace')}
                  </label>
                  <input
                    type="text"
                    value={workspace}
                    onChange={(e) => setWorkspace(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">
                    {t('apex.git.branch')}
                  </label>
                  <input
                    type="text"
                    value={branch}
                    onChange={(e) => setBranch(e.target.value)}
                    className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-500 dark:text-zinc-400 mb-1">
                    {t('apex.git.commitMessage')}
                  </label>
                  <input
                    type="text"
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={t('apex.git.commitMessagePlaceholder')}
                    className="w-full px-3 py-1.5 text-sm border border-zinc-300 dark:border-zinc-600 rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white"
                  />
                </div>
              </div>
            )}

            <div className="flex gap-2">
              <button
                onClick={() => exportMutation.mutate()}
                disabled={exportMutation.isPending}
                className="flex items-center gap-1 px-3 py-1.5 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {exportMutation.isPending ? t('common.exporting') : t('apex.git.export')}
              </button>
              <button
                onClick={() => importMutation.mutate()}
                disabled={importMutation.isPending}
                className="flex items-center gap-1 px-3 py-1.5 text-sm bg-zinc-600 text-white rounded-lg hover:bg-zinc-700 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                {importMutation.isPending ? t('common.importing') : t('apex.git.import')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
