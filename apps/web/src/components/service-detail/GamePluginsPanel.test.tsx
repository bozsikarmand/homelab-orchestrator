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
});
