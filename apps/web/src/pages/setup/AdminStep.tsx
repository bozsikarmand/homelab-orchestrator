import { useState } from 'react';
import { UserCircle, Loader2, Eye, EyeOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSetup, type AdminConfig } from '../../lib/setup';
import { api } from '../../lib/api';

interface AdminStepProps {
  onNext: () => void;
  onBack: () => void;
}

export function AdminStep({ onNext, onBack }: AdminStepProps) {
  const { t } = useTranslation();
  const { createAdmin } = useSetup();

  const [config, setConfig] = useState<AdminConfig>({
    name: '',
    email: '',
    password: '',
    orgName: '',
  });

  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const validate = (): boolean => {
    const errors: Record<string, string> = {};

    if (!config.name || config.name.length < 2) {
      errors.name = t('setup.nameMinLength');
    }

    if (!config.email) {
      errors.email = t('setup.emailRequired');
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.email)) {
      errors.email = t('setup.emailInvalid');
    }

    if (!config.orgName || config.orgName.length < 2) {
      errors.orgName = t('setup.orgNameMinLength');
    }

    if (!config.password) {
      errors.password = t('setup.passwordRequired');
    } else if (config.password.length < 8) {
      errors.password = t('setup.passwordMinLength');
    }

    if (config.password !== confirmPassword) {
      errors.confirmPassword = t('setup.passwordMismatch');
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async () => {
    if (!validate()) return;

    setSaving(true);
    setError(null);

    try {
      await createAdmin(config);
      // Mark API client as authenticated (admin step sets session cookies)
      api.setAuthenticated(true);
      onNext();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create admin account');
    }

    setSaving(false);
  };

  const inputClass = (field: string) =>
    `w-full px-3 py-2 border rounded-lg bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white focus:ring-2 focus:ring-accent-500 focus:border-accent-500 ${
      fieldErrors[field]
        ? 'border-red-500 dark:border-red-500'
        : 'border-zinc-300 dark:border-zinc-600'
    }`;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="p-2 bg-accent-100 dark:bg-accent-900/30 rounded-lg">
          <UserCircle className="h-6 w-6 text-accent-600 dark:text-accent-400" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-zinc-900 dark:text-white">
            {t('setup.adminTitle')}
          </h2>
          <p className="text-zinc-600 dark:text-zinc-400">{t('setup.adminDesc')}</p>
        </div>
      </div>

      <div className="bg-accent-50 dark:bg-accent-900/20 border border-accent-200 dark:border-accent-800 rounded-lg p-4">
        <p className="text-sm text-accent-800 dark:text-accent-300">{t('setup.adminNote')}</p>
      </div>

      <div className="space-y-4">
        <div>
          <label
            htmlFor="name"
            className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
          >
            {t('auth.name')} <span className="text-red-500">*</span>
          </label>
          <input
            id="name"
            type="text"
            value={config.name}
            onChange={(e) => {
              setConfig({ ...config, name: e.target.value });
              setFieldErrors({ ...fieldErrors, name: '' });
            }}
            placeholder={t('setup.namePlaceholder')}
            className={inputClass('name')}
          />
          {fieldErrors.name && (
            <p className="mt-1 text-sm text-red-600 dark:text-red-400">{fieldErrors.name}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="email"
            className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
          >
            {t('auth.email')} <span className="text-red-500">*</span>
          </label>
          <input
            id="email"
            type="email"
            value={config.email}
            onChange={(e) => {
              setConfig({ ...config, email: e.target.value });
              setFieldErrors({ ...fieldErrors, email: '' });
            }}
            placeholder="admin@example.com"
            className={inputClass('email')}
          />
          {fieldErrors.email && (
            <p className="mt-1 text-sm text-red-600 dark:text-red-400">{fieldErrors.email}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="orgName"
            className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
          >
            {t('setup.orgName')} <span className="text-red-500">*</span>
          </label>
          <input
            id="orgName"
            type="text"
            value={config.orgName}
            onChange={(e) => {
              setConfig({ ...config, orgName: e.target.value });
              setFieldErrors({ ...fieldErrors, orgName: '' });
            }}
            placeholder={t('setup.orgNamePlaceholder')}
            className={inputClass('orgName')}
          />
          {fieldErrors.orgName && (
            <p className="mt-1 text-sm text-red-600 dark:text-red-400">{fieldErrors.orgName}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="password"
            className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
          >
            {t('auth.password')} <span className="text-red-500">*</span>
          </label>
          <div className="relative">
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={config.password}
              onChange={(e) => {
                setConfig({ ...config, password: e.target.value });
                setFieldErrors({ ...fieldErrors, password: '' });
              }}
              placeholder={t('setup.passwordPlaceholder')}
              className={`${inputClass('password')} pr-10`}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300"
            >
              {showPassword ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
            </button>
          </div>
          {fieldErrors.password && (
            <p className="mt-1 text-sm text-red-600 dark:text-red-400">{fieldErrors.password}</p>
          )}
        </div>

        <div>
          <label
            htmlFor="confirmPassword"
            className="block text-sm font-medium text-zinc-700 dark:text-zinc-300 mb-1"
          >
            {t('setup.confirmPassword')} <span className="text-red-500">*</span>
          </label>
          <input
            id="confirmPassword"
            type={showPassword ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              setFieldErrors({ ...fieldErrors, confirmPassword: '' });
            }}
            placeholder={t('setup.confirmPasswordPlaceholder')}
            className={inputClass('confirmPassword')}
          />
          {fieldErrors.confirmPassword && (
            <p className="mt-1 text-sm text-red-600 dark:text-red-400">
              {fieldErrors.confirmPassword}
            </p>
          )}
        </div>
      </div>

      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 text-red-700 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="flex justify-between pt-4 border-t border-zinc-200 dark:border-zinc-700">
        <button
          onClick={onBack}
          className="px-4 py-2 text-zinc-700 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white"
        >
          {t('common.back')}
        </button>
        <button
          onClick={handleSubmit}
          disabled={saving}
          className="px-6 py-2 bg-accent-600 text-white rounded-lg font-medium hover:bg-accent-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
        >
          {saving ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {t('setup.creating')}
            </>
          ) : (
            t('setup.createAccount')
          )}
        </button>
      </div>
    </div>
  );
}
