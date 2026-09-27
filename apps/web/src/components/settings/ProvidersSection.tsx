import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { Server, Plus, Trash2, CheckCircle, XCircle, Loader2, Pencil } from 'lucide-react';

const PROVIDER_TYPES = ['PROXMOX', 'HETZNER', 'DIGITALOCEAN', 'AWS', 'BARE_METAL'] as const;

const PROVIDER_LABELS: Record<string, string> = {
  PROXMOX: 'Proxmox VE',
  HETZNER: 'Hetzner Cloud',
  DIGITALOCEAN: 'DigitalOcean',
  AWS: 'AWS EC2',
  BARE_METAL: 'Bare Metal (SSH)',
};

export function ProvidersSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [providerType, setProviderType] = useState<string>('PROXMOX');
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [providerGroup, setProviderGroup] = useState('');
  const [credentials, setCredentials] = useState<Record<string, string>>({});

  const { data: providers = [] } = useQuery({
    queryKey: ['providers', orgId],
    queryFn: () => api.get<any[]>(`/providers/${orgId}`),
  });

  const createMutation = useMutation({
    mutationFn: (data: {
      orgId: string;
      type: string;
      name: string;
      region: string;
      providerGroup: string;
      credentials: Record<string, string>;
    }) => api.post('/providers', data),
    onSuccess: () => {
      toast.success(t('settings.providerCreated'));
      queryClient.invalidateQueries({ queryKey: ['providers'] });
      resetForm();
    },
    onError: (err) => toast.error(err.message),
  });

  const testMutation = useMutation({
    mutationFn: (providerId: string) =>
      api.post<{ success: boolean; message: string }>(`/providers/${orgId}/${providerId}/test`),
    onSuccess: (res) => {
      if (res.success) {
        toast.success(res.message);
      } else {
        toast.error(res.message);
      }
      queryClient.invalidateQueries({ queryKey: ['providers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (providerId: string) => api.delete(`/providers/${orgId}/${providerId}`),
    onSuccess: () => {
      toast.success(t('settings.providerDeleted'));
      queryClient.invalidateQueries({ queryKey: ['providers'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMutation = useMutation({
    mutationFn: (data: {
      providerId: string;
      name: string;
      region: string;
      providerGroup: string;
      credentials: Record<string, string>;
    }) =>
      api.put(`/providers/${orgId}/${data.providerId}`, {
        name: data.name,
        region: data.region,
        providerGroup: data.providerGroup,
        credentials: data.credentials,
      }),
    onSuccess: () => {
      toast.success(t('settings.providerUpdated'));
      queryClient.invalidateQueries({ queryKey: ['providers'] });
      resetForm();
    },
    onError: (err) => toast.error(err.message),
  });

  const resetForm = () => {
    setShowForm(false);
    setEditingId(null);
    setName('');
    setRegion('');
    setProviderGroup('');
    setCredentials({});
    setProviderType('PROXMOX');
  };

  const startEdit = (p: any) => {
    setEditingId(p.id);
    setShowForm(true);
    setName(p.name);
    setRegion(p.region || '');
    setProviderGroup(p.providerGroup || '');
    setProviderType(p.type);
    setCredentials(p.credentials || {});
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (editingId) {
      updateMutation.mutate({ providerId: editingId, name, region, providerGroup, credentials });
    } else {
      createMutation.mutate({
        orgId,
        type: providerType,
        name,
        region,
        providerGroup,
        credentials,
      });
    }
  };

  const updateCred = (key: string, value: any) => {
    setCredentials((prev) => ({ ...prev, [key]: value }));
  };

  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white focus:border-accent-500 focus:ring-1 focus:ring-accent-500';

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white flex items-center gap-2">
          <Server className="w-5 h-5" />
          {t('settings.providers')}
        </h2>
        {!showForm && (
          <button
            onClick={() => setShowForm(true)}
            className="flex items-center gap-1.5 text-sm font-medium text-accent-600 hover:text-accent-500"
          >
            <Plus className="w-4 h-4" />
            {t('settings.addProvider')}
          </button>
        )}
      </div>

      {/* Provider list */}
      {providers.length === 0 && !showForm && (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('settings.noProviders')}</p>
      )}

      {providers.length > 0 && (
        <div className="space-y-3 mb-4">
          {providers.map((p: any) => (
            <div
              key={p.id}
              className="flex items-center justify-between rounded-lg border border-zinc-200 dark:border-zinc-700 p-3"
            >
              <div className="flex items-center gap-3">
                <div>
                  <div className="text-sm font-medium text-zinc-900 dark:text-white">{p.name}</div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-500">
                    {PROVIDER_LABELS[p.type] || p.type}
                    {p.region && ` · ${p.region}`}
                    {p.providerGroup && ` · ${p.providerGroup}`}
                    {p._count?.servers > 0 &&
                      ` — ${t('settings.serverCount', { count: p._count.servers })}`}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {p.status === 'CONNECTED' && <CheckCircle className="w-4 h-4 text-green-500" />}
                {p.status === 'ERROR' && <XCircle className="w-4 h-4 text-red-500" />}
                <button
                  onClick={() => testMutation.mutate(p.id)}
                  disabled={testMutation.isPending}
                  className="text-xs text-accent-600 hover:text-accent-500 disabled:opacity-50"
                >
                  {testMutation.isPending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    t('settings.providerTestConnection')
                  )}
                </button>
                <button
                  onClick={() => startEdit(p)}
                  className="text-zinc-500 hover:text-accent-500"
                >
                  <Pencil className="w-4 h-4" />
                </button>
                <button
                  onClick={() => deleteMutation.mutate(p.id)}
                  disabled={deleteMutation.isPending}
                  className="text-zinc-500 hover:text-red-500 disabled:opacity-50"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add/Edit provider form */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="space-y-4 border-t border-zinc-200 dark:border-zinc-700 pt-4"
        >
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerName')}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className={inputClass}
                placeholder="my-proxmox"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerType')}
              </label>
              <select
                value={providerType}
                onChange={(e) => {
                  setProviderType(e.target.value);
                  setCredentials({});
                }}
                className={inputClass}
                disabled={!!editingId}
              >
                {PROVIDER_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {PROVIDER_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerRegion')}
              </label>
              <input
                type="text"
                value={region}
                onChange={(e) => setRegion(e.target.value)}
                className={inputClass}
                placeholder="eu-central"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerGroup')}
              </label>
              <input
                type="text"
                value={providerGroup}
                onChange={(e) => setProviderGroup(e.target.value)}
                className={inputClass}
                placeholder="primary"
              />
            </div>
          </div>

          {/* Type-specific credential fields */}
          <CredentialFields
            type={providerType}
            credentials={credentials}
            onChange={updateCred}
            inputClass={inputClass}
          />

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={resetForm}
              className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-500 hover:text-zinc-800"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending || updateMutation.isPending || !name}
              className="rounded-lg bg-accent-500 px-4 py-2 text-sm font-medium text-white hover:bg-accent-600 disabled:opacity-50"
            >
              {createMutation.isPending || updateMutation.isPending
                ? t('common.loading')
                : editingId
                  ? t('common.save')
                  : t('settings.addProvider')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function CredentialFields({
  type,
  credentials,
  onChange,
  inputClass,
}: {
  type: string;
  credentials: Record<string, any>;
  onChange: (key: string, value: any) => void;
  inputClass: string;
}) {
  const { t } = useTranslation();

  switch (type) {
    case 'PROXMOX':
      return (
        <>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerEndpoint')}
            </label>
            <input
              type="url"
              value={credentials.endpoint || ''}
              onChange={(e) => onChange('endpoint', e.target.value)}
              className={inputClass}
              placeholder="https://proxmox.local:8006"
              required
            />
            <label className="flex items-center gap-2 mt-2">
              <input
                type="checkbox"
                checked={credentials.insecureTls === true}
                onChange={(e) => onChange('insecureTls', e.target.checked)}
                className="rounded border-zinc-300 dark:border-zinc-600 text-accent-600 focus:ring-accent-500"
              />
              <span className="text-sm text-zinc-600 dark:text-zinc-500">
                {t('settings.skipTlsVerify', 'Skip TLS verification (self-signed certificates)')}
              </span>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.tokenId')}
              </label>
              <input
                type="text"
                value={credentials.tokenId || ''}
                onChange={(e) => onChange('tokenId', e.target.value)}
                className={inputClass}
                placeholder="user@pam!tokenname"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.tokenSecret')}
              </label>
              <input
                type="password"
                value={credentials.tokenSecret || ''}
                onChange={(e) => onChange('tokenSecret', e.target.value)}
                className={inputClass}
                placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                required
              />
            </div>
          </div>

          <div className="border-t border-zinc-200 dark:border-zinc-700 pt-4 mt-2">
            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-3">
              {t('settings.infraSettings')}
            </p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  {t('settings.proxmoxNode')}
                </label>
                <input
                  type="text"
                  value={credentials.defaultNode || ''}
                  onChange={(e) => onChange('defaultNode', e.target.value)}
                  className={inputClass}
                  placeholder="pve"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  {t('settings.sshJumpHost')}
                </label>
                <input
                  type="text"
                  value={credentials.sshJumpHost || ''}
                  onChange={(e) => onChange('sshJumpHost', e.target.value)}
                  className={inputClass}
                  placeholder="root@proxmox.local"
                />
              </div>
            </div>

            <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300 mt-3 mb-2">
              {t('settings.hostSsh')}
            </p>
            <p className="text-xs text-zinc-500 dark:text-zinc-500 mb-3">
              {t('settings.hostSshDesc')}
            </p>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                  {t('settings.providerUsername')}
                </label>
                <input
                  type="text"
                  value={credentials.sshUsername || 'root'}
                  onChange={(e) => onChange('sshUsername', e.target.value)}
                  className={inputClass}
                  placeholder="root"
                />
              </div>
            </div>
            <div className="mt-3">
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerPrivateKey')}
              </label>
              <textarea
                value={credentials.sshPrivateKey || ''}
                onChange={(e) => onChange('sshPrivateKey', e.target.value)}
                className={inputClass + ' font-mono text-xs'}
                rows={4}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              />
            </div>
            <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-500">
              {t('settings.sshKeysAutoGenerated')}
            </p>
          </div>
        </>
      );

    case 'HETZNER':
    case 'DIGITALOCEAN':
      return (
        <div>
          <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
            {t('settings.providerApiToken')}
          </label>
          <input
            type="password"
            value={credentials.apiToken || ''}
            onChange={(e) => onChange('apiToken', e.target.value)}
            className={inputClass}
            required
          />
        </div>
      );

    case 'AWS':
      return (
        <>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerAccessKey')}
            </label>
            <input
              type="text"
              value={credentials.accessKeyId || ''}
              onChange={(e) => onChange('accessKeyId', e.target.value)}
              className={inputClass}
              placeholder="AKIA..."
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerSecretKey')}
            </label>
            <input
              type="password"
              value={credentials.secretAccessKey || ''}
              onChange={(e) => onChange('secretAccessKey', e.target.value)}
              className={inputClass}
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerRegion')}
            </label>
            <select
              value={credentials.region || 'eu-central-1'}
              onChange={(e) => onChange('region', e.target.value)}
              className={inputClass}
            >
              {AWS_REGIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </>
      );

    case 'BARE_METAL':
      return (
        <>
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2">
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerHost')}
              </label>
              <input
                type="text"
                value={credentials.host || ''}
                onChange={(e) => onChange('host', e.target.value)}
                className={inputClass}
                placeholder="192.168.1.100"
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('settings.providerPort')}
              </label>
              <input
                type="number"
                value={credentials.port || '22'}
                onChange={(e) => onChange('port', e.target.value)}
                className={inputClass}
              />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerUsername')}
            </label>
            <input
              type="text"
              value={credentials.username || ''}
              onChange={(e) => onChange('username', e.target.value)}
              className={inputClass}
              placeholder="root"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerPrivateKey')}
            </label>
            <textarea
              value={credentials.privateKey || ''}
              onChange={(e) => onChange('privateKey', e.target.value)}
              className={inputClass + ' font-mono text-xs'}
              rows={4}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('settings.providerPassword')}
              <span className="ml-1 text-xs text-zinc-500">(alt.)</span>
            </label>
            <input
              type="password"
              value={credentials.password || ''}
              onChange={(e) => onChange('password', e.target.value)}
              className={inputClass}
            />
          </div>
        </>
      );

    default:
      return null;
  }
}

const AWS_REGIONS = [
  { value: 'us-east-1', label: 'US East (N. Virginia)' },
  { value: 'us-east-2', label: 'US East (Ohio)' },
  { value: 'us-west-1', label: 'US West (N. California)' },
  { value: 'us-west-2', label: 'US West (Oregon)' },
  { value: 'eu-west-1', label: 'EU (Ireland)' },
  { value: 'eu-west-2', label: 'EU (London)' },
  { value: 'eu-west-3', label: 'EU (Paris)' },
  { value: 'eu-central-1', label: 'EU (Frankfurt)' },
  { value: 'eu-north-1', label: 'EU (Stockholm)' },
  { value: 'ap-southeast-1', label: 'Asia Pacific (Singapore)' },
  { value: 'ap-southeast-2', label: 'Asia Pacific (Sydney)' },
  { value: 'ap-northeast-1', label: 'Asia Pacific (Tokyo)' },
];
