import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Bell, Send } from 'lucide-react';

interface NotificationsForm {
  discordWebhookUrl: string;
  slackWebhookUrl: string;
  telegramBotToken: string;
  telegramChatId: string;
  ntfyUrl: string;
  ntfyTopic: string;
  ntfyToken: string;
}

const EMPTY_FORM: NotificationsForm = {
  discordWebhookUrl: '',
  slackWebhookUrl: '',
  telegramBotToken: '',
  telegramChatId: '',
  ntfyUrl: '',
  ntfyTopic: '',
  ntfyToken: '',
};

export function NotificationChannels() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<NotificationsForm>(EMPTY_FORM);

  const { data } = useQuery({
    queryKey: ['settings-notifications'],
    queryFn: () => api.get<NotificationsForm & { configured: boolean }>('/settings/notifications'),
  });

  useEffect(() => {
    if (data) {
      setForm({
        discordWebhookUrl: data.discordWebhookUrl || '',
        slackWebhookUrl: data.slackWebhookUrl || '',
        telegramBotToken: data.telegramBotToken || '',
        telegramChatId: data.telegramChatId || '',
        ntfyUrl: data.ntfyUrl || '',
        ntfyTopic: data.ntfyTopic || '',
        ntfyToken: data.ntfyToken || '',
      });
    }
  }, [data]);

  const saveMutation = useMutation({
    mutationFn: () => api.put('/settings/notifications', form),
    onSuccess: () => {
      toast.success(t('monitoring.notifications.saved'));
      queryClient.invalidateQueries({ queryKey: ['settings-notifications'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const testMutation = useMutation({
    mutationFn: (channel: string) => api.post('/settings/notifications/test', { channel }),
    onSuccess: () => toast.success(t('monitoring.notifications.testSent')),
    onError: (err: Error) => toast.error(err.message),
  });

  const set = (key: keyof NotificationsForm) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const inputClass = 'w-full px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white';
  const labelClass = 'block text-xs text-gray-500 dark:text-gray-400 mb-1';
  const testBtn = (channel: string, configured: boolean) => (
    <button
      type="button"
      onClick={() => testMutation.mutate(channel)}
      disabled={testMutation.isPending || !configured}
      title={t('monitoring.notifications.test')}
      className="p-1.5 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30"
    >
      <Send className="w-3.5 h-3.5 text-gray-500" />
    </button>
  );

  return (
    <div className="rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 overflow-hidden mb-6">
      <div className="px-4 py-3 border-b border-gray-200 dark:border-gray-800 flex items-center gap-2">
        <Bell className="w-4 h-4 text-gray-500" />
        <span className="font-medium text-gray-900 dark:text-white">{t('monitoring.notifications.title')}</span>
      </div>
      <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className={labelClass}>Discord webhook URL</label>
          <div className="flex items-center gap-1">
            <input type="text" value={form.discordWebhookUrl} onChange={set('discordWebhookUrl')} placeholder="https://discord.com/api/webhooks/…" className={inputClass} />
            {testBtn('discord', !!form.discordWebhookUrl)}
          </div>
        </div>
        <div>
          <label className={labelClass}>Slack webhook URL</label>
          <div className="flex items-center gap-1">
            <input type="text" value={form.slackWebhookUrl} onChange={set('slackWebhookUrl')} placeholder="https://hooks.slack.com/services/…" className={inputClass} />
            {testBtn('slack', !!form.slackWebhookUrl)}
          </div>
        </div>
        <div>
          <label className={labelClass}>Telegram bot token</label>
          <input type="text" value={form.telegramBotToken} onChange={set('telegramBotToken')} placeholder="123456:ABC-DEF…" className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>Telegram chat ID</label>
          <div className="flex items-center gap-1">
            <input type="text" value={form.telegramChatId} onChange={set('telegramChatId')} placeholder="-1001234567890" className={inputClass} />
            {testBtn('telegram', !!form.telegramBotToken && !!form.telegramChatId)}
          </div>
        </div>
        <div>
          <label className={labelClass}>ntfy URL</label>
          <input type="text" value={form.ntfyUrl} onChange={set('ntfyUrl')} placeholder="https://ntfy.sh" className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>ntfy topic</label>
          <input type="text" value={form.ntfyTopic} onChange={set('ntfyTopic')} placeholder="homelab-alerts" className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>ntfy token ({t('monitoring.notifications.optional')})</label>
          <div className="flex items-center gap-1">
            <input type="text" value={form.ntfyToken} onChange={set('ntfyToken')} placeholder="tk_…" className={inputClass} />
            {testBtn('ntfy', !!form.ntfyUrl && !!form.ntfyTopic)}
          </div>
        </div>
      </div>
      <div className="px-4 pb-4">
        <button
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending}
          className="px-4 py-1.5 text-sm bg-brand-600 text-white rounded-lg hover:bg-brand-700 disabled:opacity-50"
        >
          {saveMutation.isPending ? t('common.loading') : t('common.save')}
        </button>
      </div>
    </div>
  );
}
