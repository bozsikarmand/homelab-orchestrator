import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Rocket, RefreshCw, Undo2, ExternalLink, Copy, Webhook, FileText } from 'lucide-react';

interface AppInfo {
  hostname?: string;
  git_repo_url?: string;
  git_branch?: string;
}

interface AppOutputs {
  commit_sha?: string;
  previous_sha?: string;
  app_port_host?: number;
  docker_host_id?: string;
  previews?: Array<{
    pr: string;
    sha: string;
    hostname: string;
    deployedAt: string;
    jobId?: string;
  }>;
}

interface JobLog {
  id: string;
  level: string;
  message: string;
  createdAt: string;
}

export function AppPanel({
  service,
}: {
  service: { id: string; name: string; status: string; config?: any; outputs?: any };
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const config = (service.config ?? {}) as AppInfo;
  const outputs = (service.outputs ?? {}) as AppOutputs;

  const redeployMutation = useMutation({
    mutationFn: async () => {
      await api.post(`/services/${service.id}/app/redeploy`, {});
    },
    onSuccess: () => {
      toast.success(t('app.redeployStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', service.id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const rollbackMutation = useMutation({
    mutationFn: async () => {
      await api.post(`/services/${service.id}/app/rollback`, {});
    },
    onSuccess: () => {
      toast.success(t('app.rollbackStarted'));
      queryClient.invalidateQueries({ queryKey: ['service', service.id] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const [webhookPath, setWebhookPath] = useState<string | null>(null);
  const [previewLogs, setPreviewLogs] = useState<{ pr: string; logs: JobLog[] } | null>(null);

  const loadPreviewLogs = async (jobId: string, pr: string) => {
    try {
      const logs = await api.get<JobLog[]>(`/jobs/${jobId}/logs?limit=100`);
      setPreviewLogs({ pr, logs });
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const loadWebhook = async () => {
    try {
      const res = await api.get<{ path: string }>(`/services/${service.id}/app/webhook`);
      setWebhookPath(res.path);
    } catch (err: any) {
      toast.error(err.message);
    }
  };

  const regenerateMutation = useMutation({
    mutationFn: async () => {
      const res = await api.post<{ path: string }>(
        `/services/${service.id}/app/webhook/regenerate`,
        {}
      );
      return res.path;
    },
    onSuccess: (path) => {
      setWebhookPath(path);
      toast.success(t('app.webhookRegenerated'));
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const sha = outputs.commit_sha?.slice(0, 8);
  const prevSha = outputs.previous_sha?.slice(0, 8);

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900 dark:text-white mb-4">
        <Rocket className="w-5 h-5" /> {t('app.title')}
      </h2>

      <div className="space-y-2 text-sm">
        {config.git_repo_url && (
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('app.repo')}</span>
            <span className="font-mono text-xs text-gray-900 dark:text-white">
              {config.git_repo_url} ({config.git_branch || 'main'})
            </span>
          </div>
        )}
        {sha && (
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('app.currentCommit')}</span>
            <span className="font-mono text-xs text-gray-900 dark:text-white">{sha}</span>
          </div>
        )}
        {outputs.app_port_host && (
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('app.hostPort')}</span>
            <span className="font-mono text-xs text-gray-900 dark:text-white">
              {outputs.app_port_host}
            </span>
          </div>
        )}
        {config.hostname && (
          <div className="flex justify-between items-center">
            <span className="text-gray-500 dark:text-gray-400">URL</span>
            <a
              href={`https://${config.hostname}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1 text-accent-600 hover:text-accent-500 text-xs font-mono"
            >
              {config.hostname} <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 mt-4">
        <button
          onClick={() => redeployMutation.mutate()}
          disabled={redeployMutation.isPending}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent-600 text-white rounded-lg hover:bg-accent-700 disabled:opacity-50"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${redeployMutation.isPending ? 'animate-spin' : ''}`}
          />
          {t('app.redeploy')}
        </button>
        {prevSha && (
          <button
            onClick={() => {
              if (confirm(t('app.confirmRollback', { sha: prevSha }))) rollbackMutation.mutate();
            }}
            disabled={rollbackMutation.isPending}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50"
          >
            <Undo2 className="w-3.5 h-3.5" />
            {t('app.rollback')} ({prevSha})
          </button>
        )}
      </div>

      {/* Active PR previews */}
      {outputs.previews && outputs.previews.length > 0 && (
        <div className="border-t border-gray-200 dark:border-gray-700 mt-4 pt-4">
          <div className="text-sm font-medium text-gray-900 dark:text-white mb-2">
            {t('app.previews')}
          </div>
          <ul className="space-y-1">
            {outputs.previews.map((p) => (
              <li key={p.pr} className="flex items-center justify-between text-xs">
                <span className="text-gray-600 dark:text-gray-300">
                  PR #{p.pr} <span className="font-mono text-gray-400">({p.sha.slice(0, 8)})</span>
                </span>
                <div className="flex items-center gap-2">
                  {p.jobId && (
                    <button
                      onClick={() => loadPreviewLogs(p.jobId!, p.pr)}
                      className="flex items-center gap-1 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                      title={t('app.previewLogs')}
                    >
                      <FileText className="w-3 h-3" />
                    </button>
                  )}
                  <a
                    href={`https://${p.hostname}`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1 text-accent-600 hover:text-accent-500 font-mono"
                  >
                    {p.hostname} <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </li>
            ))}
          </ul>
          {previewLogs && (
            <div className="mt-2 border border-gray-200 dark:border-gray-700 rounded-lg bg-gray-50 dark:bg-gray-800 p-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-gray-700 dark:text-gray-200">
                  {t('app.previewLogsFor')} #{previewLogs.pr}
                </span>
                <button
                  onClick={() => setPreviewLogs(null)}
                  className="text-xs text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  {t('app.closeLogs')}
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto font-mono text-[10px] text-gray-700 dark:text-gray-300 space-y-0.5">
                {previewLogs.logs.length === 0 ? (
                  <span className="text-gray-400">{t('app.noLogs')}</span>
                ) : (
                  previewLogs.logs.map((log) => (
                    <div key={log.id}>
                      <span className="text-gray-400">
                        [{new Date(log.createdAt).toLocaleTimeString()}]
                      </span>{' '}
                      <span
                        className={
                          log.level === 'ERROR'
                            ? 'text-red-600'
                            : log.level === 'WARN'
                              ? 'text-amber-600'
                              : ''
                        }
                      >
                        {log.level}:
                      </span>{' '}
                      {log.message}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Auto-deploy webhook */}
      <div className="border-t border-gray-200 dark:border-gray-700 mt-4 pt-4">
        <div className="flex items-center gap-2 text-sm font-medium text-gray-900 dark:text-white mb-1">
          <Webhook className="w-4 h-4" /> {t('app.webhook')}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mb-2">{t('app.webhookDesc')}</p>
        {webhookPath ? (
          <div className="flex items-center gap-2">
            <code className="flex-1 text-xs font-mono bg-gray-50 dark:bg-gray-800 rounded px-2 py-1.5 truncate text-gray-800 dark:text-gray-200">
              {`${window.location.origin}${webhookPath}`}
            </code>
            <button
              onClick={() => {
                navigator.clipboard.writeText(`${window.location.origin}${webhookPath}`);
                toast.success(t('app.webhookCopied'));
              }}
              className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800"
              title={t('app.webhookCopy')}
            >
              <Copy className="w-3.5 h-3.5 text-gray-500" />
            </button>
            <button
              onClick={() => regenerateMutation.mutate()}
              disabled={regenerateMutation.isPending}
              className="text-xs text-accent-600 hover:text-accent-500"
            >
              {t('app.webhookRegenerate')}
            </button>
          </div>
        ) : (
          <button
            onClick={loadWebhook}
            className="px-3 py-1.5 text-xs border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800"
          >
            {t('app.webhookShow')}
          </button>
        )}
      </div>
    </div>
  );
}
