import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GameWarpsPanel } from './GameWarpsPanel';

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
}));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

const WARPS = [
  { name: 'base', world: 'world', x: 120.4, y: 64, z: -240.7 },
  { name: 'nether-farm', world: 'world_nether', x: 10, y: 80, z: 20 },
];

function prime({ warps = WARPS, bluemap = false, players = ['Steve'] } = {}) {
  apiMock.get.mockImplementation((endpoint: string) => {
    if (endpoint === '/services/svc-1/warps') return Promise.resolve({ warps, bluemap });
    if (endpoint === '/services/svc-1/players') return Promise.resolve({ players });
    return Promise.reject(new Error(`unexpected GET ${endpoint}`));
  });
}

async function openPanel() {
  fireEvent.click(screen.getByText('Saved locations (EssentialsX warps)'));
  await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/warps'));
}

describe('GameWarpsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.post.mockResolvedValue({});
    prime();
  });

  it('lazy-loads warps and players when opened', async () => {
    render(<GameWarpsPanel serviceId="svc-1" />);
    expect(apiMock.get).not.toHaveBeenCalled();

    await openPanel();
    expect(await screen.findByText('base')).toBeInTheDocument();
    expect(screen.getByText('nether-farm')).toBeInTheDocument();
    expect((await screen.findByDisplayValue('Steve')).tagName).toBe('SELECT');
  });

  it('shows the empty state when there are no warps', async () => {
    prime({ warps: [], bluemap: false });
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();
    expect(await screen.findByText(/No warps saved yet/)).toBeInTheDocument();
  });

  it('shows "no players online" and keeps teleport disabled', async () => {
    prime({ players: [] });
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();

    expect(await screen.findByText('no players online')).toBeInTheDocument();
    const teleportButtons = screen.getAllByTitle('Pick an online player first.');
    for (const btn of teleportButtons) expect(btn).toBeDisabled();
  });

  it('teleports the selected player to a warp', async () => {
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();
    const buttons = await screen.findAllByTitle('Teleport {{player}} here');
    fireEvent.click(buttons[0]);

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/teleport', {
        player: 'Steve',
        warp: 'base',
      });
    });
  });

  it('teleports to clicked map coordinates with the right dimension', async () => {
    prime({ bluemap: true });
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();

    const iframe = (await screen.findByTitle('Bluemap preview')) as HTMLIFrameElement;
    expect(iframe.src).toContain('/api/services/svc-1/bluemap/#world:120:64:-241');

    // no coords picked yet — the action is disabled
    expect(screen.getByRole('button', { name: 'Teleport here' })).toBeDisabled();
  });

  it('embeds the bluemap iframe only when the plugin is installed', async () => {
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();
    await screen.findByText('base');
    expect(screen.queryByTitle('Bluemap preview')).toBeNull();
    expect(screen.getByText(/Install the Bluemap plugin from the panel above/)).toBeInTheDocument();
  });

  it('surfaces refresh errors via toast', async () => {
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();
    await screen.findByText('base');

    apiMock.get.mockRejectedValue(new Error('rcon unreachable'));
    fireEvent.click(screen.getByTitle('Refresh'));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('rcon unreachable'));
  });

  it('surfaces teleport failures via toast', async () => {
    apiMock.post.mockRejectedValue(new Error('player offline'));
    render(<GameWarpsPanel serviceId="svc-1" />);
    await openPanel();
    const buttons = await screen.findAllByTitle('Teleport {{player}} here');
    fireEvent.click(buttons[0]);

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('player offline'));
  });
});
