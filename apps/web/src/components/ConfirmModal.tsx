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
  /** When true, shows a password input and the confirm button is disabled
   *  until the user types at least 1 character. The actual password
   *  verification happens server-side — this is a UX speed bump, not
   *  a security boundary. */
  requirePassword?: boolean;
  /** Called with the entered password when requirePassword is true and
   *  the user clicks confirm. If omitted, onConfirm is called instead. */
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
  onConfirmWithPassword,
  variant = 'danger',
  loading = false,
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [passwordError, setPasswordError] = useState('');

  if (!open) return null;

  const isDanger = variant === 'danger';
  const iconBg = isDanger ? 'bg-red-100 dark:bg-red-900/30' : 'bg-yellow-100 dark:bg-yellow-900/30';
  const iconColor = isDanger ? 'text-red-600 dark:text-red-400' : 'text-yellow-600 dark:text-yellow-400';
  const btnClass = isDanger
    ? 'bg-red-600 hover:bg-red-700'
    : 'bg-yellow-600 hover:bg-yellow-700';

  const canConfirm = !requirePassword || password.length > 0;

  const handleConfirm = async () => {
    if (requirePassword) {
      // Verify password server-side before proceeding
      setVerifying(true);
      setPasswordError('');
      try {
        await api.post('/auth/bootstrap/verify-password', { password });
        // Password correct — proceed with the action
        if (onConfirmWithPassword) {
          onConfirmWithPassword(password);
        } else {
          onConfirm();
        }
        setPassword('');
        setPasswordError('');
      } catch (err: any) {
        setPasswordError(
          err?.message?.includes('Incorrect')
            ? t('confirm.wrongPassword', { defaultValue: 'Incorrect password.' })
            : err?.message || t('confirm.verifyFailed', { defaultValue: 'Password verification failed.' }),
        );
      } finally {
        setVerifying(false);
      }
    } else {
      onConfirm();
    }
  };

  const handleClose = () => {
    setPassword('');
    setPasswordError('');
    onClose();
  };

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
              {t('confirm.passwordLabel', { defaultValue: 'Enter your password to confirm' })}
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t('auth.password', { defaultValue: 'Password' })}
              className="w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2 text-sm text-gray-900 dark:text-white focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canConfirm && !loading && !verifying) handleConfirm();
              }}
            />
            {passwordError && (
              <p className="mt-1 text-xs text-red-600 dark:text-red-400">{passwordError}</p>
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
