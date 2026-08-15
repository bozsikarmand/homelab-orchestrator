import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ServerDetail from './ServerDetail';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPatch = vi.fn();

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useParams: () => ({ id: 'srv-1' }),
  };
});

vi.mock('../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    patch: (...args: unknown[]) => mockPatch(...args),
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

vi.mock('../hooks/useJobLogs', () => ({
  useJobLogs: () => ({ isComplete: false }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const defaults: Record<string, string> = {
        'common.back': 'Back',
        'servers.notFound': 'Server not found',
        'servers.info': 'Server info',
        'servers.services': 'Services',
        'servers.adopt': 'Adopt',
        'servers.harden': 'Harden',
        'servers.importVms': 'Import VMs',
        'servers.maintenanceOn': 'Maintenance on',
        'servers.maintenanceOff': 'Maintenance off',
        'servers.cleanup': 'Cleanup',
        'servers.rotateSshKey': 'Rotate SSH key',
        'servers.snapshotSchedules': 'VM Snapshot Schedules',
        'servers.sshUser': 'SSH user',
        'servers.hardened': 'Hardened',
        'servers.monthlyCost': 'Monthly cost',
        'servers.cores': 'Cores',
        'servers.memory': 'Memory',
        'servers.disk': 'Disk',
        'servers.costPerHour': 'Cost per hour',
        'common.save': 'Save',
        'common.yes': 'Yes',
        'common.no': 'No',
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

describe('ServerDetail page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGet.mockImplementation((path: string) => {
      if (path === '/servers/srv-1') {
        return Promise.resolve({
          server: {
            id: 'srv-1',
            name: 'pve-01',
            ipAddress: '10.0.0.5',
            status: 'CONNECTED',
            sshUser: 'deploy',
            region: 'homelab',
            hardened: true,
            costPerHour: 0.05,
            costCurrency: 'EUR',
            cpuCores: 4,
            memoryMB: 8192,
            diskGB: 120,
            maintenanceMode: false,
            provider: { type: 'PROXMOX' },
            services: [{ id: 'svc-1', name: 'nginx', status: 'RUNNING', catalogSlug: 'nginx' }],
          },
        });
      }
      if (path === '/servers/srv-1/snapshot-schedules') {
        return Promise.resolve({ schedules: [] });
      }
      return Promise.resolve({});
    });
    mockPost.mockResolvedValue({});
    mockPatch.mockResolvedValue({});
  });

  it('renders server name and ip', async () => {
    renderWithProviders(<ServerDetail />);
    await waitFor(() => {
      expect(screen.getByText('pve-01')).toBeInTheDocument();
      expect(screen.getByText('10.0.0.5')).toBeInTheDocument();
    });
  });

  it('shows server info and services sections', async () => {
    renderWithProviders(<ServerDetail />);
    await waitFor(() => {
      expect(screen.getByText('Server info')).toBeInTheDocument();
      expect(screen.getByText('Services')).toBeInTheDocument();
      expect(screen.getByText('deploy')).toBeInTheDocument();
      expect(screen.getAllByText('nginx').length).toBeGreaterThanOrEqual(1);
    });
  });

  it('shows Proxmox snapshot schedules section', async () => {
    renderWithProviders(<ServerDetail />);
    await waitFor(() => {
      expect(screen.getByText('VM Snapshot Schedules')).toBeInTheDocument();
    });
  });
});
