import {
  type ReactNode,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import clsx from 'clsx';

interface BaseFieldProps {
  label: string;
  name: string;
  error?: string;
  hint?: ReactNode;
  required?: boolean;
}

const baseInputClass =
  'mt-1 block w-full rounded-lg border px-3 py-2 text-sm shadow-sm transition-colors focus:ring-2 focus:ring-accent-500 focus:border-accent-500 bg-white dark:bg-zinc-800 text-zinc-900 dark:text-white';
const normalBorder = 'border-zinc-300 dark:border-zinc-700';
const errorBorder = 'border-red-400 dark:border-red-500 focus:ring-red-500 focus:border-red-500';

interface InputFieldProps
  extends BaseFieldProps, Omit<InputHTMLAttributes<HTMLInputElement>, 'name'> {
  type?: 'text' | 'email' | 'password' | 'number' | 'tel' | 'url';
}

export function InputField({
  label,
  name,
  error,
  hint,
  required,
  className,
  ...props
}: InputFieldProps) {
  return (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
        {label}
        {required && <span className="text-red-500 ml-1">*</span>}
        {hint && <span className="ml-2 text-xs text-zinc-500 font-normal">{hint}</span>}
      </label>
      <input
        id={name}
        name={name}
        required={required}
        className={clsx(baseInputClass, error ? errorBorder : normalBorder, className)}
        aria-invalid={error ? 'true' : 'false'}
        aria-describedby={error ? `${name}-error` : undefined}
        {...props}
      />
      {error && (
        <p id={`${name}-error`} className="mt-1 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

interface SelectFieldProps
  extends BaseFieldProps, Omit<SelectHTMLAttributes<HTMLSelectElement>, 'name'> {
  options: { value: string; label: string }[];
}

export function SelectField({
  label,
  name,
  error,
  hint,
  required,
  options,
  className,
  ...props
}: SelectFieldProps) {
  return (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
        {label}
        {required && <span className="text-red-500 ml-1">*</span>}
        {hint && <span className="ml-2 text-xs text-zinc-500 font-normal">{hint}</span>}
      </label>
      <select
        id={name}
        name={name}
        required={required}
        className={clsx(baseInputClass, error ? errorBorder : normalBorder, className)}
        aria-invalid={error ? 'true' : 'false'}
        aria-describedby={error ? `${name}-error` : undefined}
        {...props}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
      {error && (
        <p id={`${name}-error`} className="mt-1 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

interface TextareaFieldProps
  extends BaseFieldProps, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'name'> {}

export function TextareaField({
  label,
  name,
  error,
  hint,
  required,
  className,
  ...props
}: TextareaFieldProps) {
  return (
    <div>
      <label htmlFor={name} className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
        {label}
        {required && <span className="text-red-500 ml-1">*</span>}
        {hint && <span className="ml-2 text-xs text-zinc-500 font-normal">{hint}</span>}
      </label>
      <textarea
        id={name}
        name={name}
        required={required}
        className={clsx(baseInputClass, error ? errorBorder : normalBorder, className)}
        aria-invalid={error ? 'true' : 'false'}
        aria-describedby={error ? `${name}-error` : undefined}
        {...props}
      />
      {error && (
        <p id={`${name}-error`} className="mt-1 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}

export function FormError({ message }: { message?: string }) {
  if (!message) return null;

  return (
    <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
      <p className="text-sm text-red-700 dark:text-red-400">{message}</p>
    </div>
  );
}
