import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmtpSection } from './SmtpSection';
import { AuthSection } from './AuthSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), del: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('./RestartApiButton', () => ({ RestartApiButton: () => <div>restart-api-button</div> }));

function withClient(node: React.ReactElement, getImpl?: (endpoint: string) => Promise<unknown>) {
  if (getImpl) apiMock.get.mockImplementation(getImpl);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const SMTP_CONFIGURED = {
  configured: true,
  host: 'smtp.resend.com',
  port: '587',
  user: 'resend',
  from: 'Homelab <noreply@example.com>',
  pass: '',
};

describe('SmtpSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.put.mockResolvedValue({ success: true });
  });

  it('shows the configured badge and a summary with an edit path', async () => {
    withClient(<SmtpSection />, () => Promise.resolve(SMTP_CONFIGURED));

    expect(await screen.findByText('settings.smtp.configured')).toBeInTheDocument();
    expect(screen.getByText('smtp.resend.com')).toBeInTheDocument();
    expect(screen.getByText('Homelab <noreply@example.com>')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'settings.smtp.edit' }));
    // form opens pre-filled
    expect(screen.getByPlaceholderText('smtp.resend.com')).toHaveValue('smtp.resend.com');
  });

  it('offers configuration from the empty state', async () => {
    withClient(<SmtpSection />, () =>
      Promise.resolve({ configured: false, host: '', port: '587', user: '', from: '', pass: '' })
    );
    fireEvent.click(await screen.findByRole('button', { name: 'settings.smtp.configure' }));
    expect(screen.getByPlaceholderText('smtp.resend.com')).toHaveValue('');
  });

  it('saves the full form and closes the editor on success', async () => {
    withClient(<SmtpSection />, () => Promise.resolve(SMTP_CONFIGURED));
    fireEvent.click(await screen.findByRole('button', { name: 'settings.smtp.edit' }));

    fireEvent.change(screen.getByPlaceholderText('smtp.resend.com'), {
      target: { value: 'smtp.example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('re_xxxxxxxx'), {
      target: { value: 're_key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'settings.smtp.save' }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/settings/smtp', {
        host: 'smtp.example.com',
        port: '587',
        user: 'resend',
        pass: 're_key',
        from: 'Homelab <noreply@example.com>',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('settings.smtp.saved');
  });

  it('surfaces save failures and cancels cleanly', async () => {
    apiMock.put.mockRejectedValue(new Error('unauthorized'));
    withClient(<SmtpSection />, () => Promise.resolve(SMTP_CONFIGURED));
    fireEvent.click(await screen.findByRole('button', { name: 'settings.smtp.edit' }));
    fireEvent.change(screen.getByPlaceholderText('re_xxxxxxxx'), { target: { value: 're_key' } });

    fireEvent.click(screen.getByRole('button', { name: 'settings.smtp.save' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('unauthorized'));

    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(screen.getByRole('button', { name: 'settings.smtp.edit' })).toBeInTheDocument();
  });
});

describe('AuthSection', () => {
  const KEYCLOAK = {
    configured: true,
    enabled: true,
    mode: 'keycloak',
    issuerUrl: 'https://sso.example.com/realms/homelab',
    clientId: 'homelab-orchestrator',
    realm: 'homelab',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.put.mockResolvedValue({ success: true });
    apiMock.del.mockResolvedValue({});
  });

  it('enables Keycloak with the filled discovery values', async () => {
    withClient(<AuthSection />, () =>
      Promise.resolve({ configured: false, enabled: false, mode: 'bootstrap' })
    );

    const enable = await screen.findByRole('button', { name: 'settings.auth.enableKeycloak' });
    expect(enable).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('https://auth.example.com/realms/homelab'), {
      target: { value: 'https://sso.example.com/realms/homelab' },
    });
    expect(enable).toBeEnabled();
    fireEvent.click(enable);

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/settings/auth', {
        issuerUrl: 'https://sso.example.com/realms/homelab',
        clientId: 'homelab-orchestrator',
        realm: 'homelab',
        enabled: true,
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('settings.auth.keycloakEnabled');
  });

  it('surfaces a soft failure from the enable call', async () => {
    apiMock.put.mockResolvedValue({ success: false, error: 'discovery unreachable' });
    withClient(<AuthSection />, () =>
      Promise.resolve({ configured: false, enabled: false, mode: 'bootstrap' })
    );

    fireEvent.change(
      await screen.findByPlaceholderText('https://auth.example.com/realms/homelab'),
      {
        target: { value: 'https://sso.example.com/realms/homelab' },
      }
    );
    fireEvent.click(screen.getByRole('button', { name: 'settings.auth.enableKeycloak' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('discovery unreachable'));
  });

  it('prefills the form from the existing config and disables on demand', async () => {
    withClient(<AuthSection />, () => Promise.resolve(KEYCLOAK));
    await screen.findByDisplayValue('https://sso.example.com/realms/homelab');

    fireEvent.click(screen.getByRole('button', { name: 'settings.auth.disableKeycloak' }));
    await waitFor(() => expect(apiMock.del).toHaveBeenCalledWith('/settings/auth'));
    expect(toastMock.success).toHaveBeenCalledWith('settings.auth.keycloakDisabled');
  });

  it('surfaces network errors from both flows', async () => {
    apiMock.del.mockRejectedValue(new Error('api down'));
    withClient(<AuthSection />, () => Promise.resolve(KEYCLOAK));
    await screen.findByDisplayValue('https://sso.example.com/realms/homelab');

    fireEvent.click(screen.getByRole('button', { name: 'settings.auth.disableKeycloak' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('api down'));
  });
});
