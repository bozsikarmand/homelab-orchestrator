import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Mail, CheckCircle, XCircle, Loader2 } from 'lucide-react';
import { RestartApiButton } from './RestartApiButton';

export function SmtpSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('587');
  const [user, setUser] = useState('');
  const [pass, setPass] = useState('');
  const [from, setFrom] = useState('');
  const [showRestart, setShowRestart] = useState(false);

  const { data: config, refetch } = useQuery({
    queryKey: ['smtp-config'],
    queryFn: () => api.get<{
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
      api.put<{ success: boolean; openbao?: boolean; restartRequired?: boolean }>('/settings/smtp', data),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(t('settings.smtp.saved'));
        setEditing(false);
        setPass('');
        refetch();
        if (res.restartRequired) {
          setShowRestart(true);
        }
      }
    },
    onError: (err) => toast.error(err.message),
  });

  const inputClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:ring-1 focus:ring-brand-500';

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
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
            <span className="flex items-center gap-1.5 text-xs font-medium px-2 py-1 rounded-full bg-gray-50 dark:bg-gray-800 text-gray-500 dark:text-gray-400">
              <XCircle className="w-3.5 h-3.5" />
              {t('settings.smtp.notConfigured')}
            </span>
          )}
        </div>
      </div>

      {!editing && config?.configured && (
        <div className="text-sm space-y-2">
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('settings.smtp.host')}</span>
            <span className="font-mono text-gray-900 dark:text-white">{config.host}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('settings.smtp.port')}</span>
            <span className="font-mono text-gray-900 dark:text-white">{config.port}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('settings.smtp.user')}</span>
            <span className="font-mono text-gray-900 dark:text-white">{config.user}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500 dark:text-gray-400">{t('settings.smtp.from')}</span>
            <span className="text-gray-900 dark:text-white">{config.from}</span>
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
              className="text-xs text-brand-600 hover:text-brand-500"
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
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700"
          >
            {t('settings.smtp.configure')}
          </button>
        </div>
      )}

      {editing && (
        <div className="space-y-3 border-t border-gray-200 dark:border-gray-700 pt-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.smtp.host')}</label>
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
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.smtp.port')}</label>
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
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.smtp.user')}</label>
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
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.smtp.pass')}</label>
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
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{t('settings.smtp.from')}</label>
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
              className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:text-gray-800"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => saveMutation.mutate({ host, port, user, pass, from })}
              disabled={saveMutation.isPending || !host || !port || !user || !pass || !from}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : t('settings.smtp.save')}
            </button>
          </div>
        </div>
      )}

      {/* Restart banner — shown after save even when editor is closed */}
      {showRestart && (
        <div className="mt-4 p-3 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800">
          <p className="text-sm text-yellow-800 dark:text-yellow-200 mb-2">{t('settings.smtp.restartRequired')}</p>
          <RestartApiButton onRestart={() => setShowRestart(false)} />
        </div>
      )}
    </div>
  );
}
