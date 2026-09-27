import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useToast } from '../lib/toast';
import { ShieldCheck, Key, Trash2, Plus, Copy, Eye, EyeOff, Bell, Monitor } from 'lucide-react';
import clsx from 'clsx';

export default function Security() {
  const { t } = useTranslation();
  const { user, currentOrg } = useAuth();
  const orgId = currentOrg?.id;
  const isAdmin = currentOrg?.role === 'OWNER' || currentOrg?.role === 'ADMIN';

  return (
    <div className="max-w-3xl">
      <h1 className="mb-8 text-lg font-semibold text-zinc-900 dark:text-zinc-100">
        {t('security.title')}
      </h1>

      <div className="space-y-8">
        <SessionsSection />
        <NotificationSection />
        <MfaSection userId={user?.id} />
        {isAdmin && orgId && <OrgMfaSection orgId={orgId} />}
        {isAdmin && orgId && <ApiKeysSection orgId={orgId} />}
        {isAdmin && orgId && <SsoSection orgId={orgId} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sessions Section
// ---------------------------------------------------------------------------

function SessionsSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api.get<{ sessions: any[] }>('/auth/sessions'),
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/auth/sessions/${id}`),
    onSuccess: () => {
      toast.success(t('security.sessionRevoked'));
      queryClient.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const sessions = data?.sessions || [];

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-2 mb-4">
        <Monitor className="w-5 h-5 text-accent-600" />
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          {t('security.sessions')}
        </h2>
      </div>

      {isLoading ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('common.loading')}</p>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('security.noSessions')}</p>
      ) : (
        <div className="space-y-3">
          {sessions.map((session: any) => (
            <div
              key={session.id}
              className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
            >
              <div>
                <p className="text-sm font-medium text-zinc-900 dark:text-white">
                  {session.userAgent || t('security.unknownDevice')}
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-500">
                  {session.ipAddress || '-'} · {new Date(session.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                onClick={() => revokeMutation.mutate(session.id)}
                disabled={revokeMutation.isPending}
                className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
                title={t('security.revokeSession')}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// MFA Section
// ---------------------------------------------------------------------------

function MfaSection({ userId }: { userId?: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { refreshUser } = useAuth();
  const [enrolling, setEnrolling] = useState(false);
  const [enrollData, setEnrollData] = useState<{
    methodId: string;
    secret: string;
    qrCode: string;
  } | null>(null);
  const [code, setCode] = useState('');

  const { data } = useQuery({
    queryKey: ['mfa-methods'],
    queryFn: () => api.get<{ methods: any[] }>('/mfa'),
    enabled: !!userId,
  });

  const enrollMutation = useMutation({
    mutationFn: () => api.post<any>('/mfa/totp/enroll', { name: 'Authenticator' }),
    onSuccess: (res) => {
      setEnrollData(res);
      setEnrolling(true);
    },
    onError: (err) => toast.error(err.message),
  });

  const verifyMutation = useMutation({
    mutationFn: (data: { methodId: string; code: string }) => api.post('/mfa/totp/verify', data),
    onSuccess: async () => {
      toast.success(t('security.mfaEnabled'));
      setEnrolling(false);
      setEnrollData(null);
      setCode('');
      queryClient.invalidateQueries({ queryKey: ['mfa-methods'] });
      // Flip mfaEnrolled in the auth context immediately — with a stale
      // false the org-MFA gate never fires and data requests 403
      // (MFA_REQUIRED), which presented as a dead session until re-login.
      await refreshUser();
    },
    onError: (err) => toast.error(err.message),
  });

  const removeMutation = useMutation({
    mutationFn: (methodId: string) => api.delete(`/mfa/${methodId}`),
    onSuccess: async () => {
      toast.success(t('security.mfaRemoved'));
      queryClient.invalidateQueries({ queryKey: ['mfa-methods'] });
      await refreshUser();
    },
    onError: (err) => toast.error(err.message),
  });

  const methods = data?.methods || [];
  const verifiedMethods = methods.filter((m: any) => m.verified);

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-2 mb-4">
        <ShieldCheck className="w-5 h-5 text-accent-600" />
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">{t('security.mfa')}</h2>
      </div>

      {enrolling && enrollData ? (
        <div className="space-y-4">
          <p className="text-sm text-zinc-600 dark:text-zinc-500">{t('security.mfaScanQR')}</p>

          <div className="flex justify-center">
            <img src={enrollData.qrCode} alt="QR Code" className="w-48 h-48 rounded-lg" />
          </div>

          <div className="bg-zinc-50 dark:bg-zinc-800 rounded-lg p-3">
            <p className="text-xs text-zinc-500 dark:text-zinc-500 mb-1">
              {t('security.mfaManualKey')}
            </p>
            <code className="text-sm font-mono text-zinc-900 dark:text-white break-all">
              {enrollData.secret}
            </code>
          </div>

          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('security.mfaEnterCode')}
            </label>
            <input
              type="text"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-zinc-900 dark:text-white text-center text-xl tracking-[0.3em] font-mono"
              placeholder="000000"
              maxLength={6}
              autoFocus
            />
          </div>

          <div className="flex gap-3">
            <button
              onClick={() => {
                setEnrolling(false);
                setEnrollData(null);
                setCode('');
              }}
              className="px-4 py-2 text-sm text-zinc-600 dark:text-zinc-500 hover:text-zinc-800"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => verifyMutation.mutate({ methodId: enrollData.methodId, code })}
              disabled={code.length !== 6 || verifyMutation.isPending}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {verifyMutation.isPending ? t('common.loading') : t('auth.verify')}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {verifiedMethods.length > 0 ? (
            <>
              {verifiedMethods.map((method: any) => (
                <div
                  key={method.id}
                  className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
                >
                  <div>
                    <p className="text-sm font-medium text-zinc-900 dark:text-white">
                      {method.name}
                    </p>
                    <p className="text-xs text-zinc-500 dark:text-zinc-500">
                      TOTP — {t('security.mfaAdded')}{' '}
                      {new Date(method.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  <button
                    onClick={() => removeMutation.mutate(method.id)}
                    disabled={removeMutation.isPending}
                    className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
              <p className="text-xs text-green-600 dark:text-green-400">
                {t('security.mfaActive')}
              </p>
            </>
          ) : (
            <p className="text-sm text-zinc-500 dark:text-zinc-500">
              {t('security.mfaNotEnabled')}
            </p>
          )}

          <button
            onClick={() => enrollMutation.mutate()}
            disabled={enrollMutation.isPending}
            className="flex items-center gap-2 rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            <Plus className="w-4 h-4" />
            {enrollMutation.isPending ? t('common.loading') : t('security.mfaSetup')}
          </button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Scope Selector
// ---------------------------------------------------------------------------

function ScopeSelector({
  scopes,
  selected,
  onChange,
}: {
  scopes: string[];
  selected: string[];
  onChange: (scopes: string[]) => void;
}) {
  const { t } = useTranslation();
  const byResource = scopes.reduce<Record<string, string[]>>((acc, scope) => {
    const [resource] = scope.split(':');
    acc[resource] = acc[resource] ? [...acc[resource], scope] : [scope];
    return acc;
  }, {});

  const toggle = (scope: string) => {
    onChange(selected.includes(scope) ? selected.filter((s) => s !== scope) : [...selected, scope]);
  };

  const setPreset = (preset: 'read' | 'admin') => {
    if (preset === 'read') onChange(scopes.filter((s) => s.endsWith(':read')));
    if (preset === 'admin') onChange(scopes);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
          {t('security.scopes')}
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setPreset('read')}
            className="text-xs text-accent-600 hover:underline"
          >
            {t('security.scopesReadOnly', { defaultValue: 'Read-only' })}
          </button>
          <button
            type="button"
            onClick={() => setPreset('admin')}
            className="text-xs text-accent-600 hover:underline"
          >
            {t('security.scopesAll', { defaultValue: 'All' })}
          </button>
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-xs text-zinc-500 hover:underline"
          >
            {t('common.clear', { defaultValue: 'Clear' })}
          </button>
        </div>
      </div>
      <div className="space-y-3 max-h-60 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-700 p-3">
        {Object.entries(byResource).map(([resource, resourceScopes]) => (
          <div key={resource}>
            <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-500 mb-1">
              {resource}
            </p>
            <div className="flex flex-wrap gap-2">
              {resourceScopes.map((scope) => (
                <label
                  key={scope}
                  className={clsx(
                    'inline-flex cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-xs font-medium transition-colors',
                    selected.includes(scope)
                      ? 'border-accent-500 bg-accent-50 dark:bg-accent-900/30 text-accent-700 dark:text-accent-300'
                      : 'border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-500 hover:bg-zinc-50 dark:hover:bg-zinc-800'
                  )}
                >
                  <input
                    type="checkbox"
                    className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
                    checked={selected.includes(scope)}
                    onChange={() => toggle(scope)}
                  />
                  {scope.split(':')[1]}
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// API Keys Section
// ---------------------------------------------------------------------------

function ApiKeysSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyScopes, setNewKeyScopes] = useState<string[]>(['servers:read', 'services:read']);
  const [newKeyExpiry, setNewKeyExpiry] = useState('90');
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);

  const { data } = useQuery({
    queryKey: ['api-keys', orgId],
    queryFn: () => api.get<{ apiKeys: any[] }>(`/api-keys/${orgId}`),
    enabled: !!orgId,
  });

  const { data: scopesData } = useQuery({
    queryKey: ['api-key-scopes'],
    queryFn: () => api.get<{ scopes: string[] }>('/api-keys/scopes'),
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => api.post<any>(`/api-keys/${orgId}`, data),
    onSuccess: (res) => {
      setCreatedKey(res.key);
      setCreating(false);
      setNewKeyName('');
      queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (keyId: string) => api.delete(`/api-keys/${orgId}/${keyId}`),
    onSuccess: () => {
      toast.success(t('security.apiKeyDeleted'));
      queryClient.invalidateQueries({ queryKey: ['api-keys'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const apiKeys = data?.apiKeys || [];
  const availableScopes = scopesData?.scopes || [];

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Key className="w-5 h-5 text-accent-600" />
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            {t('security.apiKeys')}
          </h2>
        </div>
        <button
          onClick={() => setCreating(true)}
          className="flex items-center gap-2 rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700"
        >
          <Plus className="w-4 h-4" />
          {t('security.createApiKey')}
        </button>
      </div>

      {/* Created key warning */}
      {createdKey && (
        <div className="mb-4 rounded-lg bg-yellow-50 dark:bg-yellow-900/20 p-4 border border-yellow-200 dark:border-yellow-800">
          <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200 mb-2">
            {t('security.apiKeyCopyWarning')}
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 text-xs font-mono bg-white dark:bg-zinc-800 rounded px-2 py-1 text-zinc-900 dark:text-white overflow-hidden">
              {showKey ? createdKey : '••••••••••••••••••••••••'}
            </code>
            <button
              onClick={() => setShowKey(!showKey)}
              className="p-1 text-zinc-500 hover:text-zinc-700"
            >
              {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
            <button
              onClick={() => {
                navigator.clipboard.writeText(createdKey);
                toast.success(t('security.copied'));
              }}
              className="p-1 text-zinc-500 hover:text-zinc-700"
            >
              <Copy className="w-4 h-4" />
            </button>
          </div>
          <button
            onClick={() => {
              setCreatedKey(null);
              setShowKey(false);
            }}
            className="mt-2 text-xs text-yellow-700 dark:text-yellow-300 hover:underline"
          >
            {t('common.dismiss')}
          </button>
        </div>
      )}

      {/* Create form */}
      {creating && (
        <div className="mb-4 rounded-lg bg-zinc-50 dark:bg-zinc-800 p-4 space-y-3">
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('common.name')}
            </label>
            <input
              type="text"
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-white"
              placeholder="CI/CD Pipeline"
            />
          </div>

          <ScopeSelector
            scopes={availableScopes}
            selected={newKeyScopes}
            onChange={setNewKeyScopes}
          />

          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('security.expiresIn')}
            </label>
            <select
              value={newKeyExpiry}
              onChange={(e) => setNewKeyExpiry(e.target.value)}
              className="rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 py-2 text-sm text-zinc-900 dark:text-white"
            >
              <option value="30">{t('security.30days')}</option>
              <option value="90">{t('security.90days')}</option>
              <option value="180">{t('security.180days')}</option>
              <option value="365">{t('security.1year')}</option>
              <option value="">{t('security.noExpiry')}</option>
            </select>
          </div>

          <div className="flex gap-2">
            <button
              onClick={() => setCreating(false)}
              className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-500"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() =>
                createMutation.mutate({
                  name: newKeyName,
                  scopes: newKeyScopes,
                  expiresInDays: newKeyExpiry ? parseInt(newKeyExpiry) : undefined,
                })
              }
              disabled={!newKeyName || newKeyScopes.length === 0 || createMutation.isPending}
              className="rounded-lg bg-accent-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {createMutation.isPending ? t('common.loading') : t('security.createApiKey')}
            </button>
          </div>
        </div>
      )}

      {/* Key list */}
      {apiKeys.length === 0 ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('security.noApiKeys')}</p>
      ) : (
        <div className="space-y-2">
          {apiKeys.map((key: any) => (
            <div
              key={key.id}
              className="flex items-center justify-between p-3 rounded-lg bg-zinc-50 dark:bg-zinc-800"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-900 dark:text-white">{key.name}</p>
                <p className="text-xs text-zinc-500 dark:text-zinc-500 flex flex-wrap items-center gap-1">
                  <code>{key.keyPrefix}...</code>
                  {key.lastUsedAt && (
                    <span>
                      —{' '}
                      {t('security.lastUsed', {
                        date: new Date(key.lastUsedAt).toLocaleDateString(),
                      })}
                    </span>
                  )}
                </p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {(key.scopes || []).map((scope: string) => (
                    <span
                      key={scope}
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-zinc-200 dark:bg-zinc-700 text-zinc-700 dark:text-zinc-300"
                    >
                      {scope}
                    </span>
                  ))}
                </div>
              </div>
              <button
                onClick={() => deleteMutation.mutate(key.id)}
                disabled={deleteMutation.isPending}
                className="p-1.5 text-zinc-500 hover:text-red-500 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Org MFA Section
// ---------------------------------------------------------------------------

function OrgMfaSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { currentOrg, refreshUser } = useAuth();

  const mutation = useMutation({
    mutationFn: (requireMfa: boolean) => api.patch(`/orgs/${orgId}/require-mfa`, { requireMfa }),
    onSuccess: async () => {
      toast.success(t('security.orgMfaUpdated'));
      queryClient.invalidateQueries({ queryKey: ['auth-me'] });
      // AuthProvider keeps the user in local state — only refreshUser merges
      // the new requireMfa into it. Without this the org-MFA gate never
      // engages after enabling, and every data request 403s (the reported
      // "session died after MFA setup").
      await refreshUser();
    },
    onError: (err) => toast.error(err.message),
  });

  const enabled = currentOrg?.requireMfa ?? false;

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-4">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
            {t('security.orgMfa')}
          </h2>
          <p className="text-sm text-zinc-500 dark:text-zinc-500">
            {t('security.orgMfaDescription')}
          </p>
        </div>
        <button
          onClick={() => mutation.mutate(!enabled)}
          disabled={mutation.isPending}
          className={clsx(
            'relative inline-flex h-6 w-11 items-center rounded-full transition-colors',
            enabled ? 'bg-accent-600' : 'bg-zinc-300 dark:bg-zinc-600'
          )}
        >
          <span
            className={clsx(
              'inline-block h-4 w-4 transform rounded-full bg-white transition-transform',
              enabled ? 'translate-x-6' : 'translate-x-1'
            )}
          />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SSO Section
// ---------------------------------------------------------------------------

function SsoSection({ orgId }: { orgId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    issuerUrl: '',
    clientId: '',
    clientSecret: '',
    label: '',
  });

  const saveMutation = useMutation({
    mutationFn: (data: any) => api.put('/sso/config', { ...data, orgId }),
    onSuccess: () => {
      toast.success(t('security.ssoSaved'));
      setEditing(false);
    },
    onError: (err) => toast.error(err.message),
  });

  const removeMutation = useMutation({
    mutationFn: () => api.delete(`/sso/config/${orgId}`),
    onSuccess: () => {
      toast.success(t('security.ssoRemoved'));
      setForm({ issuerUrl: '', clientId: '', clientSecret: '', label: '' });
    },
    onError: (err) => toast.error(err.message),
  });

  const inputClass =
    'w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white';

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <h2 className="text-lg font-semibold text-zinc-900 dark:text-white mb-4">
        {t('security.sso')}
      </h2>

      {editing ? (
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('security.issuerUrl')}
            </label>
            <input
              type="url"
              value={form.issuerUrl}
              onChange={(e) => setForm((f) => ({ ...f, issuerUrl: e.target.value }))}
              className={inputClass}
              placeholder="https://auth.example.com/realms/myorg"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('security.clientId')}
            </label>
            <input
              type="text"
              value={form.clientId}
              onChange={(e) => setForm((f) => ({ ...f, clientId: e.target.value }))}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('security.clientSecret')}
            </label>
            <input
              type="password"
              value={form.clientSecret}
              onChange={(e) => setForm((f) => ({ ...f, clientSecret: e.target.value }))}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
              {t('security.buttonLabel')}
            </label>
            <input
              type="text"
              value={form.label}
              onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
              className={inputClass}
              placeholder={t('security.ssoPlaceholder')}
            />
          </div>

          <div className="flex gap-2 pt-2">
            <button
              onClick={() => setEditing(false)}
              className="px-3 py-1.5 text-sm text-zinc-600 dark:text-zinc-500"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={() => saveMutation.mutate(form)}
              disabled={
                !form.issuerUrl || !form.clientId || !form.clientSecret || saveMutation.isPending
              }
              className="rounded-lg bg-accent-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? t('common.loading') : t('common.save')}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('security.ssoDescription')}</p>
          <div className="flex gap-2">
            <button
              onClick={() => setEditing(true)}
              className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700"
            >
              {t('security.ssoSetup')}
            </button>
            <button
              onClick={() => removeMutation.mutate()}
              disabled={removeMutation.isPending}
              className="rounded-lg border border-red-300 dark:border-red-800 px-4 py-2 text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
            >
              {t('security.ssoRemoveConfig')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Notification Preferences Section
// ---------------------------------------------------------------------------

interface NotificationPrefs {
  email: boolean;
  discord: string;
  slack: string;
  telegram: string;
  ntfy: string;
  onJobSuccess: boolean;
  onJobFailure: boolean;
}

function NotificationSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<NotificationPrefs>({
    email: true,
    discord: '',
    slack: '',
    telegram: '',
    ntfy: '',
    onJobSuccess: false,
    onJobFailure: true,
  });

  const { data: prefs, isLoading } = useQuery({
    queryKey: ['notification-prefs'],
    queryFn: () => api.get<NotificationPrefs>('/auth/me/notifications'),
  });

  useState(() => {
    if (prefs) setForm(prefs);
  });

  const saveMutation = useMutation({
    mutationFn: (data: NotificationPrefs) =>
      api.put<NotificationPrefs>('/auth/me/notifications', data),
    onSuccess: () => {
      toast.success(t('security.notificationsSaved'));
      queryClient.invalidateQueries({ queryKey: ['notification-prefs'] });
    },
    onError: (err) => toast.error(err.message),
  });

  const value = prefs || form;

  return (
    <div className="rounded-xl bg-white dark:bg-zinc-900 p-6 border border-zinc-200 dark:border-zinc-800">
      <div className="flex items-center gap-2 mb-4">
        <Bell className="w-5 h-5 text-accent-600" />
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-white">
          {t('security.notifications')}
        </h2>
      </div>

      {isLoading ? (
        <p className="text-sm text-zinc-500 dark:text-zinc-500">{t('common.loading')}</p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.checked }))}
                className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">
                {t('security.notifyEmail')}
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.onJobSuccess}
                onChange={(e) => setForm((f) => ({ ...f, onJobSuccess: e.target.checked }))}
                className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">
                {t('security.notifyOnSuccess')}
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.onJobFailure}
                onChange={(e) => setForm((f) => ({ ...f, onJobFailure: e.target.checked }))}
                className="rounded border-zinc-300 text-accent-600 focus:ring-accent-500"
              />
              <span className="text-sm text-zinc-700 dark:text-zinc-300">
                {t('security.notifyOnFailure')}
              </span>
            </label>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('security.discordWebhook')}
              </label>
              <input
                type="url"
                value={value.discord}
                onChange={(e) => setForm((f) => ({ ...f, discord: e.target.value }))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                placeholder="https://discord.com/api/webhooks/..."
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('security.slackWebhook')}
              </label>
              <input
                type="url"
                value={value.slack}
                onChange={(e) => setForm((f) => ({ ...f, slack: e.target.value }))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                placeholder="https://hooks.slack.com/services/..."
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('security.telegramChat')}
              </label>
              <input
                type="text"
                value={value.telegram}
                onChange={(e) => setForm((f) => ({ ...f, telegram: e.target.value }))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                placeholder="@username or chat ID"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1">
                {t('security.ntfyTopic')}
              </label>
              <input
                type="text"
                value={value.ntfy}
                onChange={(e) => setForm((f) => ({ ...f, ntfy: e.target.value }))}
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-sm text-zinc-900 dark:text-white"
                placeholder="homelab-alerts"
              />
            </div>
          </div>

          <button
            onClick={() => saveMutation.mutate(form)}
            disabled={saveMutation.isPending}
            className="rounded-lg bg-accent-600 px-4 py-2 text-sm font-medium text-white hover:bg-accent-700 disabled:opacity-50"
          >
            {saveMutation.isPending ? t('common.saving') : t('common.save')}
          </button>
        </div>
      )}
    </div>
  );
}
