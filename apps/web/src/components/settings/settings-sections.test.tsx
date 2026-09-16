import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PasswordSection } from './PasswordSection';
import { NetworkSection } from './NetworkSection';
import { PlayitSection } from './PlayitSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

function withQueryClient(node: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('PasswordSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.post.mockResolvedValue({});
  });

  function fillForm(current: string, next: string, confirm: string) {
    // the labels have no htmlFor — reach the password inputs directly
    const fields = document.querySelectorAll('input[type="password"]');
    fireEvent.change(fields[0], { target: { value: current } });
    fireEvent.change(fields[1], { target: { value: next } });
    fireEvent.change(fields[2], { target: { value: confirm } });
    return screen.getByRole('button', { name: 'settings.password.changeButton' });
  }

  it('rejects mismatched confirmation without calling the API', async () => {
    render(<PasswordSection />);
    const submit = fillForm('old', 'newpassword1', 'different1');

    fireEvent.click(submit);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('settings.password.mismatch'));
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('rejects short passwords client-side', async () => {
    render(<PasswordSection />);
    const submit = fillForm('old', 'short', 'short');

    fireEvent.click(submit);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('settings.password.tooShort'));
    expect(apiMock.post).not.toHaveBeenCalled();
  });

  it('changes the password and resets the form on success', async () => {
    render(<PasswordSection />);
    const submit = fillForm('old-password', 'new-password-1', 'new-password-1');

    fireEvent.click(submit);
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/auth/change-password', {
        currentPassword: 'old-password',
        newPassword: 'new-password-1',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('settings.password.changed');
    expect(document.querySelectorAll('input[type="password"]')[0]).toHaveValue('');

    // failure path
    apiMock.post.mockRejectedValueOnce(new Error('incorrect password'));
    const retry = fillForm('wrong', 'new-password-2', 'new-password-2');
    fireEvent.click(retry);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('incorrect password'));
  });
});

describe('NetworkSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.put.mockResolvedValue({});
    apiMock.get.mockResolvedValue({
      domain: 'example.com',
      defaultGateway: '10.0.0.1',
      subnetMask: '/24',
    });
  });

  it('populates the org network settings and saves changes', async () => {
    withQueryClient(<NetworkSection orgId="org-1" />);

    const domain = await screen.findByDisplayValue('example.com');
    expect(screen.getByDisplayValue('10.0.0.1')).toBeInTheDocument();

    fireEvent.change(domain, { target: { value: 'new.dev' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/orgs/org-1/settings', {
        domain: 'new.dev',
        defaultGateway: '10.0.0.1',
        subnetMask: '/24',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('settings.network.saved');
  });

  it('sends undefined for cleared optional fields', async () => {
    withQueryClient(<NetworkSection orgId="org-1" />);
    const domain = await screen.findByDisplayValue('example.com');

    fireEvent.change(domain, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/orgs/org-1/settings', {
        domain: undefined,
        defaultGateway: '10.0.0.1',
        subnetMask: '/24',
      })
    );
  });
});

describe('PlayitSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.put.mockResolvedValue({});
    apiMock.get.mockResolvedValue({ value: null });
  });

  it('saves the secret key and shows the configured badge', async () => {
    withQueryClient(<PlayitSection />);

    fireEvent.change(document.querySelector('input[type="password"]')!, {
      target: { value: 'playit-secret' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/settings', { 'playit.secretKey': 'playit-secret' })
    );
    expect(toastMock.success).toHaveBeenCalledWith('settings.playit.saved');
    expect(await screen.findByText('settings.playit.configured')).toBeInTheDocument();
  });

  it('shows the configured badge from the stored value and surfaces errors', async () => {
    apiMock.get.mockResolvedValue({ value: '***configured***' });
    withQueryClient(<PlayitSection />);
    expect(await screen.findByText('settings.playit.configured')).toBeInTheDocument();

    apiMock.put.mockRejectedValueOnce(new Error('backend read-only'));
    fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('backend read-only'));
  });
});
