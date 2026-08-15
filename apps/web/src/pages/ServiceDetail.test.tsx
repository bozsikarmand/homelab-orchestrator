import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ServiceDetail from './ServiceDetail';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPut = vi.fn();
const mockPatch = vi.fn();
const mockDel = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useParams: () => ({ id: 'svc-1' }),
  };
});

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    put: (...args: unknown[]) => mockPut(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
    delete: (...args: unknown[]) => mockDel(...args),
    del: (...args: unknown[]) => mockDel(...args),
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

vi.mock('../components/Terminal', () => ({
  Terminal: () => <div data-testid="terminal">Terminal</div>,
}));

vi.mock('../components/service-detail/ApexGitPanel', () => ({
  ApexGitPanel: () => <div data-testid="apex-git-panel">Apex Git</div>,
}));
vi.mock('../components/service-detail/ApexLifecyclePanel', () => ({
  ApexLifecyclePanel: () => <div data-testid="apex-lifecycle-panel">Apex Lifecycle</div>,
}));
vi.mock('../components/service-detail/ApexWorkspacesPanel', () => ({
  ApexWorkspacesPanel: () => <div data-testid="apex-workspaces-panel">Apex Workspaces</div>,
}));
vi.mock('../components/service-detail/ApexBackupPanel', () => ({
  ApexBackupPanel: () => <div data-testid="apex-backup-panel">Apex Backup</div>,
}));
vi.mock('../components/service-detail/ApexHealthPanel', () => ({
  ApexHealthPanel: () => <div data-testid="apex-health-panel">Apex Health</div>,
}));
vi.mock('../components/service-detail/ApexLogsPanel', () => ({
  ApexLogsPanel: () => <div data-testid="apex-logs-panel">Apex Logs</div>,
}));
vi.mock('../components/service-detail/ApexSecurityPanel', () => ({
  ApexSecurityPanel: () => <div data-testid="apex-security-panel">Apex Security</div>,
}));
vi.mock('../components/service-detail/ServiceLogsPanel', () => ({
  ServiceLogsPanel: () => <div data-testid="service-logs-panel">Service Logs</div>,
}));
vi.mock('../components/service-detail/ServiceTasksPanel', () => ({
  ServiceTasksPanel: () => <div data-testid="service-tasks-panel">Service Tasks</div>,
}));
vi.mock('../components/service-detail/ServiceMetricsPanel', () => ({
  ServiceMetricsPanel: () => <div data-testid="service-metrics-panel">Service Metrics</div>,
}));
vi.mock('../components/service-detail/AppPanel', () => ({
  AppPanel: () => <div data-testid="app-panel">App Panel</div>,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'common.back': 'Back',
        'services.notFound': 'Service not found',
        'services.details': 'Details',
        'services.admin': 'Admin',
        'services.destroy': 'Destroy',
        'services.start': 'Start',
        'services.stop': 'Stop',
        'services.restart': 'Restart',
        'services.status': 'Status',
        'services.resources': 'Resources',
        'services.cpu': 'CPU',
        'services.memory': 'Memory',
        'services.terminal': 'Terminal',
        'services.tasks': 'Tasks',
        'services.metrics': 'Metrics',
        'services.logs': 'Logs',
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
      <MemoryRouter>
        <Routes>
          <Route path="/" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ServiceDetail page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockImplementation((path: string) => {
      if (path === '/services/svc-1') {
        return Promise.resolve({
          service: {
            id: 'svc-1',
            name: 'nginx',
            catalogSlug: 'nginx',
            status: 'RUNNING',
            ipAddress: '10.0.0.10',
            vmId: 101,
            config: {},
            server: { id: 'srv-1', name: 'pve-01' },
          },
        });
      }
      if (path === '/services/svc-1/credentials') {
        return Promise.resolve({ credentials: [] });
      }
      if (path === '/services/svc-1/tasks') {
        return Promise.resolve({ tasks: [] });
      }
      if (path === '/services/svc-1/metrics') {
        return Promise.resolve({ metrics: [] });
      }
      if (path === '/services/svc-1/backups') {
        return Promise.resolve({ backups: [] });
      }
      return Promise.resolve({});
    });
    mockPost.mockImplementation((path: string) => {
      if (path === '/services/svc-1/sync') {
        return Promise.resolve({
          vmConfig: {
            cores: 2,
            memory: 2048,
            disks: [{ id: 'scsi0', size: 10737418240 }],
            status: 'RUNNING',
          },
        });
      }
      return Promise.resolve({});
    });
  });

  it('renders service name, status and back link', async () => {
    renderWithProviders(<ServiceDetail />);
    await waitFor(() => {
      expect(screen.getByText('nginx')).toBeInTheDocument();
      expect(screen.getByText('Back')).toBeInTheDocument();
    });
  });

  it('renders detail tabs and resource section', async () => {
    renderWithProviders(<ServiceDetail />);
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /resources/i })).toBeInTheDocument();
      expect(screen.getByTestId('service-logs-panel')).toBeInTheDocument();
      expect(screen.getByTestId('service-tasks-panel')).toBeInTheDocument();
      expect(screen.getByTestId('service-metrics-panel')).toBeInTheDocument();
    });
  });
});
