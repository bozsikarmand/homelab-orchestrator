import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApexHealthPanel } from './ApexHealthPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const apiMock = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../../lib/toast', () => ({ useToast: () => toastMock }));

const HEALTHY = {
  status: 'UP',
  error: null,
  checkedAt: '2026-09-15T12:00:00Z',
  metadata: {
    checks: {
      dbStatus: 'UP',
      sessions: 42,
      tablespace: { usedGb: 12.5, maxGb: 32 },
      listener: 'UP',
      ordsUp: true,
      tomcatMemPct: 55,
    },
  },
};

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ApexHealthPanel serviceId="svc-apex" />
    </QueryClientProvider>
  );
}

function prime(getOverrides: Record<string, unknown> = {}) {
  apiMock.get.mockImplementation((endpoint: string) => {
    if (endpoint.includes('/apex/health'))
      return Promise.resolve(getOverrides.health ?? { health: HEALTHY });
    if (endpoint.includes('/apex/em-express'))
      return Promise.resolve(getOverrides.em ?? { enabled: false, ports: [] });
    return Promise.reject(new Error(`unexpected ${endpoint}`));
  });
}

describe('ApexHealthPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the loading state first', () => {
    apiMock.get.mockReturnValue(new Promise(() => {}));
    renderPanel();
    expect(screen.getByText('common.loading')).toBeInTheDocument();
  });

  it('shows the no-data state when no health snapshot exists', async () => {
    prime({ health: { health: null } });
    renderPanel();
    expect(await screen.findByText('apex.health.noData')).toBeInTheDocument();
  });

  it('renders the deep checks with status badges', async () => {
    prime();
    renderPanel();

    const upBadges = await screen.findAllByText('UP'); // db + listener
    expect(upBadges[0]).toHaveClass('bg-green-100');
    expect(screen.getByText('42')).toBeInTheDocument(); // sessions
    expect(screen.getByText('55%')).toBeInTheDocument(); // tomcat memory
  });

  it('flips EM Express on and off', async () => {
    prime({ em: { enabled: false, ports: [] } });
    apiMock.post.mockResolvedValue({});
    renderPanel();

    // buttons: [refresh, em-toggle] — wait for the em-express query before
    // the toggle becomes enabled
    // re-query inside waitFor: query resolution re-renders and replaces the
    // button node, so a captured reference would stay stale
    await waitFor(() => expect(screen.getAllByRole('button')[1]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button')[1]);
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-apex/apex/em-express', {
        enabled: true,
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('apex.emExpress.updated');

    apiMock.post.mockRejectedValueOnce(new Error('port busy'));
    fireEvent.click(screen.getAllByRole('button')[1]);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('port busy'));
  });

  it('disables the EM toggle when the config query failed', async () => {
    prime();
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/apex/health')) return Promise.resolve({ health: HEALTHY });
      if (endpoint.includes('/apex/em-express')) return Promise.reject(new Error('down'));
      return Promise.reject(new Error(`unexpected ${endpoint}`));
    });
    renderPanel();

    await screen.findByText('42');
    expect(screen.getAllByRole('button')[1]).toBeDisabled();
  });
});
