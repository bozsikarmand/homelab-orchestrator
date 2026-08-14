import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Key, Eye, EyeOff, Copy } from 'lucide-react';

export default function ServiceCredentials({
  serviceId,
  status,
}: {
  serviceId: string;
  status: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [showCredentials, setShowCredentials] = useState(false);
  const [credentials, setCredentials] = useState<Record<string, any> | null>(null);
  const [credentialsBackend, setCredentialsBackend] = useState<string>('local');
  const [credentialsLoading, setCredentialsLoading] = useState(false);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());

  if (status !== 'RUNNING') return null;

  const fetchCredentials = async () => {
    if (credentials) {
      setShowCredentials(!showCredentials);
      return;
    }
    setCredentialsLoading(true);
    try {
      const res = await api.get<{ credentials: Record<string, any> | null; backend?: string }>(
        `/services/${serviceId}/credentials`
      );
      setCredentials(res.credentials);
      if (res.backend) setCredentialsBackend(res.backend);
      setShowCredentials(true);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setCredentialsLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success(t('services.copied'));
  };

  const toggleKeyVisibility = (key: string) => {
    setVisibleKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderCredItem = (key: string, value: any) => (
    <div key={key} className="rounded-lg bg-gray-50 dark:bg-gray-800 p-4">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
          {key.replace(/_/g, ' ')}
        </span>
        <div className="flex gap-1">
          <button
            onClick={() => toggleKeyVisibility(key)}
            className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
            title={
              visibleKeys.has(key) ? t('services.credentialsHide') : t('services.credentialsReveal')
            }
          >
            {visibleKeys.has(key) ? (
              <EyeOff className="w-3.5 h-3.5 text-gray-500" />
            ) : (
              <Eye className="w-3.5 h-3.5 text-gray-500" />
            )}
          </button>
          <button
            onClick={() =>
              copyToClipboard(
                typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)
              )
            }
            className="p-1 rounded hover:bg-gray-200 dark:hover:bg-gray-700"
            title={t('services.copy')}
          >
            <Copy className="w-3.5 h-3.5 text-gray-500" />
          </button>
        </div>
      </div>
      <pre className="text-xs font-mono text-gray-600 dark:text-gray-400 whitespace-pre-wrap break-all">
        {visibleKeys.has(key)
          ? typeof value === 'object'
            ? JSON.stringify(value, null, 2)
            : String(value)
          : '••••••••••••••••'}
      </pre>
    </div>
  );

  const passwords = credentials?._passwords as Record<string, string> | undefined;
  const postDeployCreds = credentials
    ? Object.fromEntries(Object.entries(credentials).filter(([k]) => k !== '_passwords'))
    : {};

  return (
    <div className="mt-6 rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <Key className="w-5 h-5" /> {t('services.credentials')}
          {credentialsBackend === 'openbao' && (
            <span className="text-xs font-normal text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-900/30 px-2 py-0.5 rounded-full">
              OpenBao
            </span>
          )}
        </h2>
        <button
          onClick={fetchCredentials}
          disabled={credentialsLoading}
          className="flex items-center gap-1 rounded-lg bg-gray-100 dark:bg-gray-800 px-3 py-1.5 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700"
        >
          {showCredentials ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          {credentialsLoading
            ? t('common.loading')
            : showCredentials
              ? t('services.credentialsHide')
              : t('services.credentialsShow')}
        </button>
      </div>
      {showCredentials && credentials && (
        <div className="space-y-4">
          {passwords && Object.keys(passwords).length > 0 && (
            <>
              <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                {t('services.passwords')}
              </h3>
              {Object.entries(passwords).map(([k, v]) => renderCredItem(k, v))}
            </>
          )}
          {Object.keys(postDeployCreds).length > 0 && (
            <>
              {passwords && (
                <h3 className="text-sm font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mt-4">
                  {t('services.serviceData')}
                </h3>
              )}
              {Object.entries(postDeployCreds).map(([k, v]) => renderCredItem(k, v))}
            </>
          )}
        </div>
      )}
      {showCredentials && !credentials && (
        <p className="text-sm text-gray-500 dark:text-gray-400">{t('services.noCredentials')}</p>
      )}
    </div>
  );
}
