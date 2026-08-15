import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import Dashboard from './Dashboard';

const mockGet = vi.fn();
const mockPut = vi.fn();

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
  },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: { id: 'org-1', name: 'Test Org' },
  }),
}));

vi.mock('../lib/toast', () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('../lib/utils', () => ({
  formatDistanceToNow: () => 'just now',
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'dashboard.title': 'Dashboard',
        'dashboard.servers': 'Servers',
        'dashboard.serversReady': 'ready',
        'dashboard.services': 'Services',
        'dashboard.servicesRunning': 'running',
        'dashboard.avgCpu': 'Avg CPU',
        'dashboard.monthlyCost': 'Monthly cost',
        'dashboard.widgets': 'Widgets',
        'dashboard.visibleWidgets': 'Visible widgets',
        'dashboard.addServer': 'Add server',
        'dashboard.noActivity': 'No recent activity',
        'dashboard.recentJobs': 'Recent jobs',
        'dashboard.costByTag': 'Cost by tag',
        'common.viewAll': 'View all',
        'servers.noServers': 'No servers yet',
        'jobs.noJobs': 'No jobs',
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

describe('Dashboard page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockImplementation((path: string) => {
      if (path === '/servers/org/org-1') {
        return Promise.resolve({
          servers: [
            { id: 'srv-1', name: 'host-1', status: 'READY', cpuUsage: 0.25 },
            { id: 'srv-2', name: 'host-2', status: 'PENDING', cpuUsage: 0 },
          ],
        });
      }
      if (path === '/services/org/org-1') {
        return Promise.resolve({
          services: [
            { id: 'svc-1', name: 'web', status: 'RUNNING' },
            { id: 'svc-2', name: 'db', status: 'STOPPED' },
          ],
        });
      }
      if (path === '/jobs/org-1?limit=5') {
        return Promise.resolve({
          jobs: [
            {
              id: 'job-1',
              type: 'BACKUP',
              status: 'COMPLETED',
              createdAt: new Date().toISOString(),
            },
          ],
        });
      }
      if (path === '/orgs/org-1/costs') {
        return Promise.resolve({ total: 42.5, currency: 'EUR' });
      }
      if (path === '/orgs/org-1/budget') {
        return Promise.resolve({
          budget: 100,
          currency: 'EUR',
          currentSpend: 42.5,
          overBudget: false,
        });
      }
      if (path === '/orgs/org-1/cost-anomalies') {
        return Promise.resolve({
          anomalous: false,
          increasePct: 0,
          currentSpend: 42.5,
          previousSpend: 40,
        });
      }
      if (path === '/orgs/org-1/costs-by-tag') {
        return Promise.resolve({
          tags: [{ tag: 'prod', amount: 30, services: 2, currency: 'EUR' }],
          total: 42.5,
        });
      }
      if (path === '/audit/activity/org-1?limit=10') {
        return Promise.resolve({ activity: [] });
      }
      if (path === '/auth/me/dashboard-widgets') {
        return Promise.resolve({
          widgets: [
            { type: 'servers', visible: true },
            { type: 'services', visible: true },
            { type: 'resources', visible: true },
            { type: 'costs', visible: true },
            { type: 'jobs', visible: true },
            { type: 'activity', visible: true },
          ],
        });
      }
      return Promise.resolve({});
    });
    mockPut.mockResolvedValue({});
  });

  it('renders title and add server button', () => {
    renderWithProviders(<Dashboard />);
    expect(screen.getByText('Dashboard')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /add server/i })).toBeInTheDocument();
  });

  it('shows server and service summary cards', async () => {
    renderWithProviders(<Dashboard />);
    await waitFor(() => {
      expect(screen.getAllByText('1/2')).toHaveLength(2);
    });
    expect(screen.getByText('Avg CPU')).toBeInTheDocument();
  });

  it('lists servers and recent jobs', async () => {
    renderWithProviders(<Dashboard />);
    await waitFor(() => {
      expect(screen.getByText('host-1')).toBeInTheDocument();
      expect(screen.getByText('Recent jobs')).toBeInTheDocument();
    });
  });

  it('toggles widget settings visibility', async () => {
    renderWithProviders(<Dashboard />);
    fireEvent.click(screen.getByRole('button', { name: /widgets/i }));
    await waitFor(() => {
      expect(screen.getByText('Visible widgets')).toBeInTheDocument();
    });
  });
});
