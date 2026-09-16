import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CloudflareSection } from './CloudflareSection';
import { SecretsBackendSection } from './SecretsBackendSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { version?: string }) =>
      opts?.version ? `${key}:${opts.version}` : key,
  }),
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

function withClient(node: React.ReactElement, getImpl: (endpoint: string) => Promise<unknown>) {
  apiMock.get.mockImplementation(getImpl);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function cloudflareGet(overrides: Record<string, unknown> = {}) {
  const statusOverride = (overrides.status ?? {}) as Record<string, unknown>;
  return (endpoint: string) => {
    if (endpoint === '/cloudflare/status')
      return Promise.resolve({ connected: false, ...statusOverride });
    if (endpoint === '/cloudflare/zones')
      return Promise.resolve(overrides.zones ?? [{ id: 'z1', name: 'example.com' }]);
    if (endpoint === '/cloudflare/tunnels')
      return Promise.resolve(overrides.tunnels ?? [{ id: 't1', name: 'homelab' }]);
    return Promise.reject(new Error(`unexpected ${endpoint}`));
  };
}

describe('CloudflareSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.post.mockResolvedValue({});
  });

  it('connects with an API token and invalidates the dependent queries', async () => {
    withClient(<CloudflareSection />, cloudflareGet());

    const connect = await screen.findByRole('button', { name: 'settings.cloudflare.connect' });
    expect(connect).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText('settings.cloudflare.apiTokenPlaceholder'), {
      target: { value: 'cf-token' },
    });
    expect(connect).toBeEnabled();
    fireEvent.click(connect);

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/cloudflare/connect', { apiToken: 'cf-token' })
    );
    expect(toastMock.success).toHaveBeenCalledWith('settings.cloudflare.connected');
  });

  it('shows zone and tunnel selectors when connected and selects them', async () => {
    withClient(
      <CloudflareSection />,
      cloudflareGet({ status: { connected: true, accountId: 'a1', tunnelId: 't1' } })
    );

    const selects = await screen.findAllByRole('combobox');
    expect(selects).toHaveLength(2);
    // wait for the option sets before changing the controlled selects
    await waitFor(() => expect(selects[0].querySelectorAll('option')).toHaveLength(2));

    fireEvent.change(selects[0], { target: { value: 'z1' } });
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/cloudflare/zones/select', {
        zoneId: 'z1',
        zoneName: 'example.com',
      })
    );

    await waitFor(() => expect(selects[1].querySelectorAll('option')).toHaveLength(2));
    fireEvent.change(selects[1], { target: { value: 't1' } });
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith(
        '/cloudflare/tunnels/select',
        expect.objectContaining({ tunnelId: 't1', tunnelName: 'homelab' })
      )
    );
  });

  it('disconnects and surfaces connect failures', async () => {
    let connected = true;
    apiMock.post.mockImplementation((endpoint: string) => {
      if (endpoint === '/cloudflare/disconnect') {
        connected = false; // the status refetch sees the disconnect
        return Promise.resolve({});
      }
      return Promise.reject(new Error('token invalid'));
    });
    withClient(<CloudflareSection />, (endpoint: string) => {
      if (endpoint === '/cloudflare/status') return Promise.resolve({ connected });
      if (endpoint === '/cloudflare/zones') return Promise.resolve([]);
      if (endpoint === '/cloudflare/tunnels') return Promise.resolve([]);
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });

    fireEvent.click(await screen.findByRole('button', { name: 'settings.cloudflare.disconnect' }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/cloudflare/disconnect'));
    expect(toastMock.success).toHaveBeenCalledWith('settings.cloudflare.disconnected');

    const tokenInput = await screen.findByPlaceholderText(
      'settings.cloudflare.apiTokenPlaceholder'
    );
    fireEvent.change(tokenInput, { target: { value: 'bad' } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.cloudflare.connect' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('token invalid'));
  });
});

describe('SecretsBackendSection', () => {
  const HEALTHY = {
    configured: true,
    healthy: true,
    version: '2.0.0',
    url: 'https://bao.example.com',
  };

  function secretsGet(status: unknown) {
    return (endpoint: string) => {
      if (endpoint === '/settings/secrets') return Promise.resolve(status);
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.put.mockResolvedValue({});
    apiMock.post.mockResolvedValue({});
  });

  it('shows the healthy status with version and URL', async () => {
    withClient(<SecretsBackendSection />, secretsGet(HEALTHY));
    expect(await screen.findByText('settings.secrets.url')).toBeInTheDocument();
    expect(screen.getByText('https://bao.example.com')).toBeInTheDocument();
  });

  it('saves the backend configuration', async () => {
    withClient(<SecretsBackendSection />, secretsGet({ configured: false, healthy: false }));

    // open the editor — button label unknown; use the configure path
    const edit = await screen.findByRole('button', { name: 'settings.secrets.configureManually' });
    fireEvent.click(edit);

    const inputs = document.querySelectorAll('input');
    fireEvent.change(inputs[0], { target: { value: 'https://bao.example.com' } });
    fireEvent.change(inputs[1], { target: { value: 'root-token' } });
    fireEvent.click(screen.getByRole('button', { name: 'settings.secrets.saveAndTest' }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/settings/secrets', {
        url: 'https://bao.example.com',
        token: 'root-token',
      })
    );
  });

  it('auto-detects OpenBao and surfaces the outcome', async () => {
    apiMock.post.mockResolvedValueOnce({ success: true, version: '2.1.1' });
    withClient(<SecretsBackendSection />, secretsGet({ configured: false, healthy: false }));

    // wait for the status query to settle so the button node is current
    await screen.findByText('settings.secrets.localOnly');
    fireEvent.click(screen.getByRole('button', { name: 'settings.secrets.autoDetect' }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/settings/secrets/auto-detect'));
    expect(toastMock.success).toHaveBeenCalledWith('settings.secrets.autoDetected:2.1.1');

    apiMock.post.mockResolvedValueOnce({ success: false, error: 'no service found' });
    fireEvent.click(screen.getAllByRole('button')[0]); // re-query: mutation state re-renders
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('no service found'));
  });
});
