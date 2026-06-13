import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Modal } from '../components/ui/Modal';
import { Select } from '../components/ui/Select';
import { UserPlus, Mail, Clock, Trash2, X, Users } from 'lucide-react';

interface Invite {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  invitedBy: { name: string; email: string } | null;
}

const ROLE_OPTIONS = [
  { value: 'MEMBER', label: 'Member' },
  { value: 'ADMIN', label: 'Admin' },
  { value: 'VIEWER', label: 'Viewer' },
];

export default function Members() {
  const { t } = useTranslation();
  const { currentOrg, user } = useAuth();
  const [invites, setInvites] = useState<Invite[]>([]);
  const [loading, setLoading] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('MEMBER');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');

  const isAdmin = currentOrg?.role === 'ADMIN' || currentOrg?.role === 'OWNER' || user?.isPlatformAdmin;

  const loadInvites = useCallback(async () => {
    if (!currentOrg) return;
    setLoading(true);
    try {
      const data = await api.get<Invite[]>(`/invites?orgId=${currentOrg.id}`);
      setInvites(data);
    } catch (err: any) {
      console.error('Failed to load invites:', err);
    } finally {
      setLoading(false);
    }
  }, [currentOrg]);

  useEffect(() => {
    loadInvites();
  }, [loadInvites]);

  async function handleCreateInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!currentOrg || !email.trim()) return;
    setSending(true);
    setError('');
    try {
      await api.post('/invites', { email: email.trim(), role, orgId: currentOrg.id });
      setEmail('');
      setRole('MEMBER');
      setShowModal(false);
      await loadInvites();
    } catch (err: any) {
      setError(err.message || 'Failed to send invite');
    } finally {
      setSending(false);
    }
  }

  async function handleRevoke(inviteId: string) {
    if (!confirm(t('members.revokeConfirm'))) return;
    try {
      await api.delete(`/invites/${inviteId}`);
      await loadInvites();
    } catch (err: any) {
      alert(err.message || 'Failed to revoke invite');
    }
  }

  function formatDate(dateStr: string) {
    return new Date(dateStr).toLocaleDateString();
  }

  if (!currentOrg) {
    return (
      <div className="text-center py-20 text-gray-500 dark:text-gray-400">
        {t('members.noOrg')}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-8">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
          <Users className="w-6 h-6" />
          {t('members.title')}
        </h1>
        {isAdmin && (
          <Button onClick={() => setShowModal(true)}>
            <UserPlus className="w-4 h-4 mr-2" />
            {t('members.invite')}
          </Button>
        )}
      </div>

      {/* Pending Invites */}
      <div className="rounded-xl bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 dark:border-gray-800">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            {t('members.pendingInvites')}
          </h2>
        </div>

        {loading ? (
          <div className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
            {t('common.loading')}
          </div>
        ) : invites.length === 0 ? (
          <div className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
            <Mail className="w-10 h-10 mx-auto mb-3 opacity-50" />
            <p>{t('members.noInvites')}</p>
          </div>
        ) : (
          <ul className="divide-y divide-gray-200 dark:divide-gray-800">
            {invites.map((invite) => (
              <li key={invite.id} className="px-6 py-4 flex items-center justify-between">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-gray-400" />
                    <span className="font-medium text-gray-900 dark:text-white truncate">
                      {invite.email}
                    </span>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200">
                      {invite.role}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-3 text-sm text-gray-500 dark:text-gray-400">
                    <span className="flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {t('members.expires')}: {formatDate(invite.expiresAt)}
                    </span>
                    {invite.invitedBy && (
                      <span>
                        {t('members.invitedBy')}: {invite.invitedBy.name}
                      </span>
                    )}
                  </div>
                </div>
                {isAdmin && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleRevoke(invite.id)}
                    className="ml-4 text-red-600 hover:text-red-700"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Create Invite Modal */}
      <Modal open={showModal} onClose={() => { setShowModal(false); setError(''); }} title={t('members.inviteTitle')}>
        <form onSubmit={handleCreateInvite} className="space-y-4">
          {error && (
            <div className="rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 px-4 py-3 text-sm text-red-700 dark:text-red-300">
              {error}
            </div>
          )}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('members.emailLabel')}
            </label>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="colleague@example.com"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {t('members.roleLabel')}
            </label>
            <Select value={role} onChange={(e) => setRole(e.target.value)}>
              {ROLE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </Select>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="ghost" onClick={() => setShowModal(false)}>
              <X className="w-4 h-4 mr-1" />
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={sending || !email.trim()}>
              {sending ? t('common.sending') : t('members.sendInvite')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
