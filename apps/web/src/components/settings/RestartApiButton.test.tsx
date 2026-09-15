import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RestartApiButton } from './RestartApiButton';
import { api } from '../../lib/api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? _key,
  }),
}));

vi.mock('../../lib/api', () => ({
  api: {
    post: vi.fn(),
  },
}));

// Stable mock instance — a factory-returned object would create fresh
// spies on every useToast() call, breaking assertions.
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock('../../lib/toast', () => ({
  useToast: () => toastMock,
}));

function renderButton(onRestart?: () => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RestartApiButton onRestart={onRestart} />
    </QueryClientProvider>
  );
}

describe('RestartApiButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.clearAllTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('posts the restart request and starts the countdown on success', async () => {
    vi.useFakeTimers();
    const onRestart = vi.fn();
    // jsdom's location.reload is non-configurable and navigation is "not
    // implemented" — silence the expected console noise instead of spying.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (api.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      message: 'API container restarting...',
    });

    renderButton(onRestart);
    fireEvent.click(screen.getByRole('button', { name: /settings.smtp.restartApi/ }));

    // flush microtasks (the mocked api promise) under fake timers
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(api.post).toHaveBeenCalledWith('/settings/restart-api');
    expect(toastMock.success).toHaveBeenCalledWith('API container restarting...');
    expect(onRestart).toHaveBeenCalled();
    expect(screen.getByText(/10s/)).toBeInTheDocument();

    // countdown ticks down to zero (the code then calls location.reload,
    // which jsdom cannot perform)
    act(() => {
      vi.advanceTimersByTime(9000);
    });
    expect(screen.getByText(/1s/)).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText(/settings.smtp.restartApi/)).toBeInTheDocument();
    expect(screen.queryByText(/1s/)).not.toBeInTheDocument();
  }, 15000);

  it('surfaces the error via toast and stays clickable', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    (api.post as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('not allowed'));

    renderButton();
    fireEvent.click(screen.getByRole('button', { name: /settings.smtp.restartApi/ }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('not allowed'));
    expect(screen.getByRole('button', { name: /settings.smtp.restartApi/ })).toBeEnabled();
  });
});
