import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { api } from '../lib/api';

interface ConfirmModalProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  message: string;
  confirmLabel?: string;
  /** When true, verifies the user's identity before proceeding.
   *  - Local users (bootstrap): password verification via server-side argon2
   *  - SSO users (Keycloak, no local password): falls back to typing the
   *    confirmationText value (like GitHub's "type the repo name" pattern) */
  requirePassword?: boolean;
  /** The text the SSO user must type to confirm when they don't have a local
   *  password. Also used as the placeholder hint. E.g. the service name. */
  confirmationText?: string;
  /** Called when verification succeeds and the user clicks confirm. */
  onConfirmWithPassword?: (password: string) => void;
  variant?: 'danger' | 'warning';
  loading?: boolean;
}

export function ConfirmModal({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel,
  requirePassword = false,
  confirmationText,
  onConfirmWithPassword,
  variant = 'danger',
  loading = false,
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  // null = not checked yet, 'password' = has local password, 'name' = SSO fallback
  const [mode, setMode] = useState<'password' | 'name' | null>(null);

  if (!open) return null;

  const isDanger = variant === 'danger';
  const iconBg = isDanger ? 'bg-red-100 dark:bg-red-900/30' : 'bg-yellow-100 dark:bg-yellow-900/30';
  const iconColor = isDanger ? 'text-red-600 dark:text-red-400' : 'text-yellow-600 dark:text-yellow-400';
  const btnClass = isDanger
    ? 'bg-red-600 hover:bg-red-700'
    : 'bg-yellow-600 hover:bg-yellow-700';

  const canConfirm = !requirePassword || input.length > 0;

  const proceed = () => {
    if (onConfirmWithPassword) {
      onConfirmWithPassword(input);
    } else {
      onConfirm();
    }
    setInput('');
    setError('');
    setMode(null);
  };

  const handleConfirm = async () => {
    if (!requirePassword) {
      onConfirm();
      return;
    }

    // Name confirmation mode (SSO users): purely client-side check
    if (mode === 'name') {
      if (confirmationText && input === confirmationText) {
        proceed();
      } else {
        setError(t('confirm.nameMismatch', { defaultValue: 'The text does not match.' }));
      }
      return;
    }

    // Password mode (local users) or first attempt (mode=null → try password)
    setVerifying(true);
    setError('');
    try {
      await api.post('/auth/verify-password', { password: input });
      proceed();
    } catch (err: any) {
      const msg = err?.message || '';
      // No local password → switch to name confirmation mode
      if (msg.includes('No local password') || msg.includes('SSO')) {
        setMode('name');
        setInput('');
        setError('');
      } else if (msg.includes('Incorrect')) {
        setError(t('confirm.wrongPassword', { defaultValue: 'Incorrect password.' }));
      } else {
        setError(msg || t('confirm.verifyFailed', { defaultValue: 'Password verification failed.' }));
      }
    } finally {
      setVerifying(false);
    }
  };

  const handleClose = () => {
    setInput('');
    setError('');
    setMode(null);
    onClose();
  };

  // Determine what to show
  const isNameMode = mode === 'name';
  const inputLabel = isNameMode
    ? t('confirm.typeNameLabel', {
        defaultValue: 'Type "{{name}}" to confirm',
        name: confirmationText || 'CONFIRM',
      })
    : t('confirm.passwordLabel', { defaultValue: 'Enter your password to confirm' });
  const inputPlaceholder = isNameMode
    ? confirmationText || 'CONFIRM'
    : t('auth.password', { defaultValue: 'Password' });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={handleClose}>
      <div
        className="mx-4 w-full max-w-md rounded-xl bg-white dark:bg-gray-900 p-6 border border-gray-200 dark:border-gray-800 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 mb-4">
          <div className={`flex h-10 w-10 items-center justify-center rounded-full ${iconBg}`}>
            {requirePassword
              ? <ShieldAlert className={`h-5 w-5 ${iconColor}`} />
              : <AlertTriangle className={`h-5 w-5 ${iconColor}`} />}
          </div>
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
            {title}
          </h3>
        </div>

        <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
          {message}
        </p>

        {requirePassword && (
          <div className="mb-6">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              {inputLabel}
            </label>
            <input
              type={isNameMode ? 'text' : 'password'}
              value={input}
              onChange={(e) => { setInput(e.target.value); setError(''); }}
              placeholder={inputPlaceholder}
              className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              autoFocus
              autoComplete={isNameMode ? 'off' : 'current-password'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canConfirm && !loading && !verifying) handleConfirm();
              }}
            />
            {error && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p>
            )}
            {isNameMode && (
              <p className="mt-1 text-xs text-gray-400">
                {t('confirm.ssoHint', { defaultValue: 'Your account uses an identity provider. Type the name above instead of a password.' })}
              </p>
            )}
          </div>
        )}

        <div className="flex justify-end gap-3">
          <button
            onClick={handleClose}
            className="rounded-lg px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={handleConfirm}
            disabled={loading || verifying || !canConfirm}
            className={`rounded-lg px-4 py-2 text-sm font-medium text-white ${btnClass} disabled:opacity-50 transition-colors`}
          >
            {loading || verifying ? t('common.loading') : confirmLabel || t('common.confirm', { defaultValue: 'Confirm' })}
          </button>
        </div>
      </div>
    </div>
  );
}
