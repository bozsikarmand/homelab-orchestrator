import React from 'react';

type ButtonVariant = 'primary' | 'secondary' | 'success' | 'danger' | 'warning' | 'info' | 'ghost';
type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-accent-600 hover:bg-accent-600 text-white disabled:bg-accent-400',
  secondary: 'bg-zinc-700 hover:bg-zinc-600 text-white disabled:bg-zinc-400',
  success: 'bg-green-600 hover:bg-green-700 text-white disabled:bg-green-400',
  danger: 'bg-red-600 hover:bg-red-700 text-white disabled:bg-red-400',
  warning: 'bg-yellow-600 hover:bg-yellow-700 text-white disabled:bg-yellow-400',
  info: 'bg-accent-600 hover:bg-accent-600 text-white disabled:bg-accent-400',
  ghost:
    'bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-300 disabled:opacity-50',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-sm',
  md: 'px-4 py-2 text-sm',
  lg: 'px-6 py-3 text-base',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'primary', size = 'md', className = '', ...props }, ref) => {
    const base =
      'inline-flex items-center justify-center rounded-lg font-medium transition active:scale-[0.96] disabled:cursor-not-allowed';
    return (
      <button
        ref={ref}
        className={`${base} ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
        {...props}
      />
    );
  }
);
Button.displayName = 'Button';
