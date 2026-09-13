import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ForgotPassword from './ForgotPassword';

const mockPost = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'auth.resetInstructions': 'Enter your email to receive a reset token.',
        'auth.email': 'Email',
        'auth.sendResetToken': 'Send reset token',
        'auth.resetTokenSent': 'Reset token sent.',
        'auth.resetToken': 'Reset token',
        'auth.newPassword': 'New password',
        'auth.resetPassword': 'Reset password',
        'auth.resetSuccess': 'Password reset successfully.',
        'auth.backToLogin': 'Back to login',
        'common.loading': 'Loading',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

describe('ForgotPassword', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the request form by default', () => {
    render(
      <MemoryRouter>
        <ForgotPassword />
      </MemoryRouter>
    );
    expect(screen.getByText(/enter your email to receive a reset token/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send reset token/i })).toBeInTheDocument();
  });

  it('submits the forgot-password request and advances to reset step', async () => {
    mockPost.mockResolvedValue({});
    render(
      <MemoryRouter>
        <ForgotPassword />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset token/i }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/auth/forgot-password', { email: 'user@example.com' });
      expect(screen.getByText(/reset token sent/i)).toBeInTheDocument();
    });
  });

  it('reads token and signature from URL and advances to reset step', async () => {
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/forgot-password', search: '?token=abc&signature=sig' }]}
      >
        <ForgotPassword />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/new password/i)).toBeInTheDocument();
    });
  });

  it('submits the reset-password request and shows success', async () => {
    mockPost.mockResolvedValue({});
    render(
      <MemoryRouter
        initialEntries={[{ pathname: '/forgot-password', search: '?token=abc&signature=sig' }]}
      >
        <ForgotPassword />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/new password/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText(/new password/i), {
      target: { value: 'newpassword123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /reset password/i }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/auth/reset-password', {
        token: 'abc',
        signature: 'sig',
        password: 'newpassword123',
      });
      expect(screen.getByText(/password reset successfully/i)).toBeInTheDocument();
    });
  });
});
