import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Mail, CheckCircle, XCircle, Loader2 } from 'lucide-react';

export function SmtpSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('587');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [from, setFrom] = useState('');

  const { data: config, refetch } = useQuery({
    queryKey: ['smtp-config'],
    queryFn: () =>
      api.get<{
        configured: boolean;
        host: string;
        port: string;
        user: string;
        from: string;
        pass: string;
      }>('/settings/smtp'),
  });

  const saveMutation = useMutation({
    mutationFn: (data: { host: string; port: string; user: string; pass: string; from: string }) =>
      api.put<{ success: boolean; openbao?: boolean }>('/settings/smtp', data),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(t('settings.smtp.saved'));
        setEditing(false);
        setPass('');
        refetch();
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500';

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
          <Mail className="w-5 h-5" />
          {t('settings.smtp.title')}
        </h2>
        <div className="flex items-center gap-2">
          {config?.configured && (
            <span className="flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300">
              <CheckCircle className="w-3.5 h-3.5" />
              {t('settings.smtp.configured')}
            </span>
          )}
          {!config?.configured && (
            <span className="flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-zinc-50 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-500">
              <XCircle className="w-3.5 h-3.5" />
              {t('settings.smtp.notConfigured')}
            </span>
          )}
        </div>
      </div>

      {!editing && config?.configured && (
        <div className="text-sm space-y-2">
          <div className="flex justify-between">
            <span className="text-zinc-500 dark:text-zinc-500">{t('settings.smtp.host')}</span>
            <span className="font-mono text-zinc-900 dark:text-white">{config.host}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-zinc-500 dark:text-zinc-500">{t('settings.smtp.port')}</span>
            <span className="font-mono text-zinc-900 dark:text-white">{config.port}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-zinc-500 dark:text-zinc-500">{t('settings.smtp.user')}</span>
            <span className="font-mono text-zinc-900 dark:text-white">{config.user}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-zinc-500 dark:text-zinc-500">{t('settings.smtp.from')}</span>
            <span className="text-zinc-900 dark:text-white">{config.from}</span>
          </div>
          <div className="flex justify-end gap-2 mt-3">
            <button
              onClick={() => {
                setHost(config.host || '');
                setPort(config.port || '587');
                setUser(config.user || '');
                setFrom(config.from || '');
                setEditing(true);
              }}
              className="text-xs text-accent-600 hover:text-accent-500"
            >
              {t('settings.smtp.edit')}
            </button>
          </div>
        </div>
      )}

      {!editing && !config?.configured && (
        <div className="flex gap-3">
          <button
            onClick={() => setEditing(true)}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
          >
            {t('settings.smtp.configure')}
          </button>
        </div>
      )}

      {editing && (
        <div className="space-y-3 border-t border-zinc-200 dark:border-zinc-700 pt-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.smtp.host')}
              </label>
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className={inputClass}
                placeholder="smtp.resend.com"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.smtp.port')}
              </label>
              <input
                type="text"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                className={inputClass}
                placeholder="587"
                required
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.smtp.user')}
            </label>
            <input
              type="text"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              className={inputClass}
              placeholder="resend"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.smtp.pass')}
            </label>
            <input
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              className={inputClass}
              placeholder="re_xxxxxxxx"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.smtp.from')}
            </label>
            <input
              type="text"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className={inputClass}
              placeholder="Nexus <noreply@example.com>"
              required
            />
          </div>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-500 hover:text-zinc-800"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => saveMutation.mutate({ host, port, user, pass, from })}
              disabled={saveMutation.isPending || !host || !port || !user || !pass || !from}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                t('settings.smtp.save')
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
