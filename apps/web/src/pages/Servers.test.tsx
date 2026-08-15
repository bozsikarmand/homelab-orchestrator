import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Servers from './Servers';

const mockGet = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
  },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: { id: 'org-1', name: 'Test Org' },
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'servers.title': 'Servers',
        'servers.addServer': 'Add server',
        'servers.noServers': 'No servers yet',
        'servers.noServersDesc': 'Add your first server to get started.',
        'servers.cores': 'cores',
        'servers.memory': 'memory',
        'servers.disk': 'disk',
        'servers.services': 'services',
      };
      return defaults[key] || (options && (options.defaultValue as string)) || key;
    },
  }),
}));

function renderWithProviders(ui: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Servers page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders empty state when no servers', async () => {
    mockGet.mockResolvedValue({ servers: [] });
    renderWithProviders(<Servers />);
    await waitFor(() => {
      expect(screen.getByText('No servers yet')).toBeInTheDocument();
    });
    expect(screen.getAllByRole('link', { name: /add server/i }).length).toBeGreaterThanOrEqual(1);
  });

  it('renders a list of servers with resource details', async () => {
    mockGet.mockResolvedValue({
      servers: [
        {
          id: 'srv-1',
          name: 'pve-01',
          ipAddress: '10.0.0.5',
          status: 'READY',
          region: 'homelab',
          cpuCores: 4,
          memoryMB: 8192,
          diskGB: 120,
          _count: { services: 3 },
        },
      ],
    });
    renderWithProviders(<Servers />);
    await waitFor(() => {
      expect(screen.getByText('pve-01')).toBeInTheDocument();
      expect(screen.getByText('10.0.0.5')).toBeInTheDocument();
      expect(screen.getByText('homelab')).toBeInTheDocument();
    });
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('8G')).toBeInTheDocument();
    expect(screen.getByText('120G')).toBeInTheDocument();
  });
});
