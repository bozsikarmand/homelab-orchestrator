import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GamePluginsPanel } from './GamePluginsPanel';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  del: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

const INSTALLED = [{ filename: 'EssentialsX.jar', sizeBytes: 2048 * 1024 }];

function fetchResponse(json: unknown, ok = true) {
  return Promise.resolve({ ok, json: () => Promise.resolve(json) });
}

describe('GamePluginsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ plugins: INSTALLED });
    apiMock.post.mockResolvedValue({});
    apiMock.del.mockResolvedValue({});
  });

  it('lists installed plugins with sizes', async () => {
    render(<GamePluginsPanel serviceId="svc-1" />);
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/plugins'));
    expect(await screen.findByText('EssentialsX.jar')).toBeInTheDocument();
    expect(screen.getByText('2048 KB')).toBeInTheDocument();
  });

  it('uninstalls a plugin after confirmation', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    render(<GamePluginsPanel serviceId="svc-1" />);
    await screen.findByText('EssentialsX.jar');

    fireEvent.click(screen.getByTitle('Remove'));
    await waitFor(() =>
      expect(apiMock.del).toHaveBeenCalledWith('/services/svc-1/plugins/EssentialsX.jar')
    );
    vi.unstubAllGlobals();
  });

  it('skips uninstall when the confirmation is declined', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false));
    render(<GamePluginsPanel serviceId="svc-1" />);
    await screen.findByText('EssentialsX.jar');

    fireEvent.click(screen.getByTitle('Remove'));
    await new Promise((r) => setTimeout(r, 50));
    expect(apiMock.del).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('installs a plugin picked from the popular list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string) => {
        if (url.includes('spiget.org'))
          return fetchResponse([{ id: 1, name: 'LuckPerms', tag: 'permissions' }]);
        if (url.includes('modrinth.com'))
          return fetchResponse({
            hits: [{ slug: 'sodium', title: 'Sodium', description: 'rendering' }],
          });
        return Promise.reject(new Error(`unexpected ${url}`));
      })
    );
    render(<GamePluginsPanel serviceId="svc-1" />);
    await screen.findByText('EssentialsX.jar');

    fireEvent.click(screen.getByText('Browse & install'));
    const installButtons = await screen.findAllByRole('button', { name: 'Install' });
    fireEvent.click(installButtons[0]);

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/plugins', {
        source: 'spiget',
        id: '1',
      });
    });
    vi.unstubAllGlobals();
  });

  it('shows the empty installed state', async () => {
    apiMock.get.mockResolvedValue({ plugins: [] });
    render(<GamePluginsPanel serviceId="svc-1" />);
    expect(await screen.findByText('No plugins installed yet.')).toBeInTheDocument();
    expect(screen.queryByTitle('Remove')).toBeNull();
  });

  it('searches both catalogs when typing and installs from results', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('api.spiget.org/v2/search'))
        return fetchResponse([{ id: 2121, name: 'LuckPerms', tag: 'permissions' }]);
      if (url.includes('api.modrinth.com'))
        return fetchResponse({
          hits: [{ slug: 'sodium', title: 'Sodium', description: 'rendering' }],
        });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<GamePluginsPanel serviceId="svc-1" />);
    await screen.findByText('EssentialsX.jar');

    fireEvent.click(screen.getByText('Browse & install'));
    const searchInput = await screen.findByPlaceholderText(
      'Search Spiget + Modrinth (name or ID)…'
    );
    fireEvent.change(searchInput, { target: { value: 'luck' } });

    // both catalogs queried once the 300ms debounce fires
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    const installButtons = await screen.findAllByRole('button', { name: 'Install' });
    expect(installButtons.length).toBe(2); // one spiget + one modrinth hit

    fireEvent.click(installButtons[1]);
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/plugins', {
        source: 'modrinth',
        id: 'sodium',
      })
    );
    vi.unstubAllGlobals();
  });

  it('shows the no-results state when both catalogs come up empty', async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('api.spiget.org/v2/search')) return fetchResponse([]);
      if (url.includes('api.modrinth.com')) return fetchResponse({ hits: [] });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<GamePluginsPanel serviceId="svc-1" />);
    await screen.findByText('EssentialsX.jar');

    fireEvent.click(screen.getByText('Browse & install'));
    fireEvent.change(await screen.findByPlaceholderText('Search Spiget + Modrinth (name or ID)…'), {
      target: { value: 'zzz-no-such-plugin' },
    });

    expect(await screen.findByText('No results')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
