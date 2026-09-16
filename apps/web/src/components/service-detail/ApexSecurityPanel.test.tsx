import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexSecurityPanel } from './ApexSecurityPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

const SECURITY = {
  ssl: { hostname: 'apex.example.com', requireHttps: 'https' },
  sso: {
    provider: 'keycloak',
    clientId: 'apex',
    realm: 'homelab',
    workspace: 'CENTRAL',
    automated: true,
    configuredAt: '2026-09-10T08:00:00Z',
  },
  waf: { enabled: true, average: 200, burst: 80 },
};

function renderPanel(security: unknown = SECURITY) {
  apiMock.get.mockResolvedValue(security);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexSecurityPanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

describe('ApexSecurityPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.post.mockResolvedValue({});
    apiMock.patch.mockResolvedValue({});
    apiMock.delete.mockResolvedValue({});
  });

  it('shows the SSL posture and hardens on demand', async () => {
    renderPanel();
    expect(await screen.findByText('https')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'apex.security.harden' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/ssl/harden', {})
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.security.hardened');
  });

  it('offers a confirm-gated revert when SSO is configured', async () => {
    renderPanel();
    await screen.findByText('CENTRAL');

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'apex.security.revert' }));
    await waitFor(() =>
      expect(apiMock.delete).toHaveBeenCalledWith('/services/svc-apex/apex/sso/keycloak')
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.security.ssoReverted');
    confirmSpy.mockRestore();

    const cancelSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'apex.security.revert' }));
    expect(apiMock.delete).toHaveBeenCalledTimes(1);
    cancelSpy.mockRestore();
  });

  it('configures SSO for a workspace when none is set up', async () => {
    renderPanel({ ...SECURITY, sso: null });

    const configure = await screen.findByRole('button', { name: 'apex.security.configure' });
    expect(configure).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText('apex.workspaces.workspaceName'), {
      target: { value: ' DEV ' },
    });
    expect(configure).toBeEnabled();
    fireEvent.click(configure);

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/sso/keycloak', {
        workspace: ' DEV ',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.security.ssoConfigured');
  });

  it('populates the WAF form from the query and saves edits', async () => {
    renderPanel();
    // wait until the query-driven effect has populated the form (it
    // re-renders and replaces the nodes — re-query after settling)
    await waitFor(() => expect(screen.getAllByRole('spinbutton')[0]).toHaveValue(200));
    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).toBeChecked();

    // edit the thresholds first — the inputs unmount when the toggle turns off
    fireEvent.change(screen.getAllByRole('spinbutton')[0], { target: { value: '50' } });
    fireEvent.change(screen.getAllByRole('spinbutton')[1], { target: { value: '20' } });
    fireEvent.click(checkbox); // disable
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-apex/apex/waf', {
        enabled: false,
        average: 50,
        burst: 20,
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.security.wafSaved');
  });

  it('surfaces mutation errors via toast', async () => {
    apiMock.patch.mockRejectedValue(new Error('validation failed'));
    renderPanel();
    await screen.findByRole('checkbox');

    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('validation failed'));
  });
});
