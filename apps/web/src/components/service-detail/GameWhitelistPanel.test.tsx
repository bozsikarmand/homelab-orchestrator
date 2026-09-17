import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GameWhitelistPanel } from './GameWhitelistPanel';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

describe('GameWhitelistPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({
      players: [{ uuid: 'u-1', name: 'Steve' }],
      enabled: false,
    });
    apiMock.post.mockResolvedValue({});
    apiMock.delete.mockResolvedValue({});
  });

  it('lazy-loads only when opened', async () => {
    render(<GameWhitelistPanel serviceId="svc-1" />);
    expect(apiMock.get).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Whitelist'));
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/whitelist'));
    expect(await screen.findByText('Steve')).toBeInTheDocument();
    expect(screen.getByText('u-1')).toBeInTheDocument();
  });

  it('toggles enforcement on and off', async () => {
    render(<GameWhitelistPanel serviceId="svc-1" />);
    fireEvent.click(screen.getByText('Whitelist'));
    const toggle = await screen.findByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/whitelist/toggle', {
        enabled: true,
      });
      expect(toastMock.success).toHaveBeenCalledWith('Whitelist enforcement enabled');
    });
    expect(await screen.findByRole('switch')).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith('Whitelist enforcement disabled')
    );
  });

  it('adds a player and refreshes the list', async () => {
    apiMock.get
      .mockResolvedValueOnce({ players: [], enabled: false })
      .mockResolvedValue({ players: [{ uuid: 'u-2', name: 'Alex' }], enabled: false });
    render(<GameWhitelistPanel serviceId="svc-1" />);
    fireEvent.click(screen.getByText('Whitelist'));
    await screen.findByText('No players on the whitelist yet.');

    fireEvent.change(screen.getByPlaceholderText('Minecraft username'), {
      target: { value: 'Alex' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/whitelist', { name: 'Alex' });
      expect(screen.getByText('Alex')).toBeInTheDocument();
    });
  });

  it('removes a player', async () => {
    render(<GameWhitelistPanel serviceId="svc-1" />);
    fireEvent.click(screen.getByText('Whitelist'));
    fireEvent.click(await screen.findByTitle('Remove'));

    await waitFor(() =>
      expect(apiMock.delete).toHaveBeenCalledWith('/services/svc-1/whitelist/Steve')
    );
  });

  it('shows the empty state and surfaces load errors', async () => {
    apiMock.get.mockResolvedValue({ players: [], enabled: true });
    render(<GameWhitelistPanel serviceId="svc-1" />);
    fireEvent.click(screen.getByText('Whitelist'));
    expect(await screen.findByText('No players on the whitelist yet.')).toBeInTheDocument();
    expect(screen.getByText('Only listed players can join.')).toBeInTheDocument();

    apiMock.get.mockRejectedValue(new Error('rcon down'));
    fireEvent.click(screen.getByTitle('Refresh'));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('rcon down'));
  });
});
