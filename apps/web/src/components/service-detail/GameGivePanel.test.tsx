import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { GameGivePanel } from './GameGivePanel';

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

describe('GameGivePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiMock.get.mockResolvedValue({ players: ['Steve', 'Alex'] });
    apiMock.post.mockResolvedValue({});
  });

  it('polls players when opened and pre-selects the first one', async () => {
    render(<GameGivePanel serviceId="svc-1" />);
    expect(apiMock.get).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Give items'));
    await waitFor(() => expect(apiMock.get).toHaveBeenCalledWith('/services/svc-1/players'));
    const select = (await screen.findByDisplayValue('Steve')) as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
  });

  it('gives the item with the clamped count', async () => {
    render(<GameGivePanel serviceId="svc-1" />);
    fireEvent.click(screen.getByText('Give items'));
    await screen.findByDisplayValue('Steve');

    fireEvent.change(screen.getByPlaceholderText('minecraft:diamond_sword'), {
      target: { value: 'minecraft:diamond_sword' },
    });
    fireEvent.change(screen.getByDisplayValue('1'), { target: { value: '99' } });
    fireEvent.click(screen.getByRole('button', { name: 'Give' }));

    await waitFor(() => {
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/give', {
        player: 'Steve',
        item: 'minecraft:diamond_sword',
        count: 64, // clamped to the 1..64 range
      });
    });
  });

  it('requires a player and an item', async () => {
    apiMock.get.mockResolvedValue({ players: [] });
    render(<GameGivePanel serviceId="svc-1" />);
    fireEvent.click(screen.getByText('Give items'));
    expect(await screen.findByText('no players online')).toBeInTheDocument();

    apiMock.get.mockResolvedValue({ players: ['Steve'] });
    // reopen to re-poll
    fireEvent.click(screen.getByText('Give items'));
    fireEvent.click(screen.getByText('Give items'));
    await screen.findByDisplayValue('Steve');

    // give button stays disabled while the item field is empty
    const giveButton = screen.getByRole('button', {
      name: 'Give',
    }) as HTMLButtonElement;
    expect(giveButton.disabled).toBe(true);
  });
});
