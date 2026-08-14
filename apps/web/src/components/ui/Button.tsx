import React from 'react';

export type ButtonVariant =
  'primary' | 'secondary' | 'success' | 'danger' | 'warning' | 'info' | 'ghost';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary: 'bg-brand-600 hover:bg-brand-700 text-white disabled:bg-brand-400',
  secondary: 'bg-gray-700 hover:bg-gray-600 text-white disabled:bg-gray-400',
  success: 'bg-green-600 hover:bg-green-700 text-white disabled:bg-green-400',
  danger: 'bg-red-600 hover:bg-red-700 text-white disabled:bg-red-400',
  warning: 'bg-yellow-600 hover:bg-yellow-700 text-white disabled:bg-yellow-400',
  info: 'bg-blue-600 hover:bg-blue-700 text-white disabled:bg-blue-400',
  ghost:
    'bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 disabled:opacity-50',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 text-sm',
  md: 'px-4 py-2 text-sm',
  lg: 'px-6 py-3 text-base',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ variant = 'primary', size = 'md', className = '', ...props }, ref) => {
    const base =
      'inline-flex items-center justify-center rounded-lg font-medium transition-colors disabled:cursor-not-allowed';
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
