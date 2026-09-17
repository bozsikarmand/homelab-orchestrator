import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ConfirmModal } from './ConfirmModal';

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
        'common.cancel': 'Cancel',
        'common.confirm': 'Confirm',
        'common.loading': 'Loading',
        'confirm.passwordLabel': 'Enter your password to confirm',
        'confirm.wrongPassword': 'Incorrect password.',
        'confirm.idpError': 'Could not verify with identity provider. Please try again.',
        'confirm.verifyFailed': 'Password verification failed.',
        'auth.password': 'Password',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

describe('ConfirmModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders title and message and confirms without password', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={onConfirm}
        title="Delete item?"
        message="This cannot be undone."
        confirmLabel="Delete"
      />
    );
    expect(screen.getByText('Delete item?')).toBeInTheDocument();
    expect(screen.getByText('This cannot be undone.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /delete/i }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when cancel is clicked', () => {
    const onClose = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={onClose}
        onConfirm={vi.fn()}
        title="Confirm"
        message="Are you sure?"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('requires a password and disables confirm until one is entered', async () => {
    mockPost.mockResolvedValue({});
    const onConfirmWithPassword = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        onConfirmWithPassword={onConfirmWithPassword}
        title="Verify"
        message="Enter password"
        requirePassword
      />
    );
    expect(screen.getByLabelText(/enter your password to confirm/i)).toBeInTheDocument();
    const confirmButton = screen.getByRole('button', { name: /confirm/i });
    expect(confirmButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/enter your password to confirm/i), {
      target: { value: 'secret123' },
    });
    expect(confirmButton).toBeEnabled();

    fireEvent.click(confirmButton);
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/auth/verify-password', { password: 'secret123' });
      expect(onConfirmWithPassword).toHaveBeenCalledWith('secret123');
    });
  });

  it('renders nothing when closed', () => {
    const { container } = render(
      <ConfirmModal
        open={false}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        title="Hidden"
        message="Not shown"
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it('falls back to onConfirm when no onConfirmWithPassword is given', async () => {
    mockPost.mockResolvedValue({});
    const onConfirm = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={onConfirm}
        title="Verify"
        message="Enter password"
        requirePassword
      />
    );
    fireEvent.change(screen.getByLabelText(/enter your password to confirm/i), {
      target: { value: 'pw' },
    });
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['Incorrect credentials', 'Incorrect password.'],
    [
      'Keycloak token endpoint failed',
      'Could not verify with identity provider. Please try again.',
    ],
    ['network unreachable', 'network unreachable'],
  ])('maps password-verify error "%s" to "%s"', async (message, expected) => {
    mockPost.mockRejectedValue(new Error(message));
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        title="Verify"
        message="Enter password"
        requirePassword
      />
    );
    fireEvent.change(screen.getByLabelText(/enter your password to confirm/i), {
      target: { value: 'pw' },
    });
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(screen.getByText(expected)).toBeInTheDocument());
  });

  it('falls back to the generic message when the error has no message', async () => {
    mockPost.mockRejectedValue(new Error(''));
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        title="Verify"
        message="Enter password"
        requirePassword
      />
    );
    fireEvent.change(screen.getByLabelText(/enter your password to confirm/i), {
      target: { value: 'pw' },
    });
    fireEvent.click(screen.getByRole('button', { name: /confirm/i }));
    await waitFor(() =>
      expect(screen.getByText('Password verification failed.')).toBeInTheDocument()
    );
  });

  it('submits on Enter when the password is entered', async () => {
    mockPost.mockResolvedValue({});
    const onConfirmWithPassword = vi.fn();
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        onConfirmWithPassword={onConfirmWithPassword}
        title="Verify"
        message="Enter password"
        requirePassword
      />
    );
    const input = screen.getByLabelText(/enter your password to confirm/i);
    fireEvent.change(input, { target: { value: 'pw' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(onConfirmWithPassword).toHaveBeenCalledWith('pw'));
  });

  it('closes when the backdrop is clicked', () => {
    const onClose = vi.fn();
    const { container } = render(
      <ConfirmModal open onClose={onClose} onConfirm={vi.fn()} title="T" message="M" />
    );
    fireEvent.click(container.firstChild as Element);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the loading state and disables the confirm button', () => {
    render(
      <ConfirmModal open onClose={vi.fn()} onConfirm={vi.fn()} title="T" message="M" loading />
    );
    const confirmButton = screen.getByRole('button', { name: /loading/i });
    expect(confirmButton).toBeDisabled();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeEnabled();
  });

  it('renders the warning variant', () => {
    render(
      <ConfirmModal
        open
        onClose={vi.fn()}
        onConfirm={vi.fn()}
        title="T"
        message="M"
        variant="warning"
      />
    );
    expect(screen.getByText('T')).toBeInTheDocument();
  });
});
