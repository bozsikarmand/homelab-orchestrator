import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import ServerDetail from './ServerDetail';

const mockGet = vi.fn();
const mockPost = vi.fn();
const mockPatch = vi.fn();
const mockDelete = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();
let mockJobComplete = false;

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
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: { id: 'org-1', name: 'Test Org' },
  }),
}));

vi.mock('../lib/toast', () => ({
  useToast: () => ({
    success: mockToastSuccess,
    error: mockToastError,
  }),
}));

vi.mock('../hooks/useJobLogs', () => ({
  useJobLogs: () => ({ isComplete: mockJobComplete }),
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
        'servers.adoptVm': 'Adopt VM',
        'servers.adoptStarted': 'Adoption started',
        'servers.hardenStarted': 'Hardening started',
        'servers.maintenanceToggled': 'Maintenance toggled',
        'servers.cleanupStarted': 'Cleanup started',
        'servers.sshKeyRotationStarted': 'Key rotation started',
        'servers.snapshotScheduleCreated': 'Schedule created',
        'servers.snapshotScheduleDeleted': 'Schedule deleted',
        'servers.vmAdopted': 'VM adopted',
        'servers.costSaved': 'Cost saved',
        'servers.notFound': 'Server not found',
        'servers.noVmsToImport': 'No VMs to import',
        'servers.importVmsTitle': 'Import VMs',
        'servers.newSnapshotSchedule': 'New schedule',
        'servers.noSnapshotSchedules': 'No snapshot schedules',
        'services.noServices': 'No services',
        'servers.monthlyCost': 'Monthly cost',
        'common.create': 'Create',
        'common.cancel': 'Cancel',
        'common.loading': 'Loading',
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

const baseServer = {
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
};

let currentServer: any = baseServer;
let snapshotSchedules: any[] = [];
let vms: any[] = [];

function seedApi() {
  mockGet.mockImplementation((path: string) => {
    if (path === '/servers/srv-1') return Promise.resolve({ server: currentServer });
    if (path === '/servers/srv-1/snapshot-schedules')
      return Promise.resolve({ schedules: snapshotSchedules });
    if (path === '/servers/srv-1/vms') return Promise.resolve({ vms });
    return Promise.resolve({});
  });
  mockPost.mockResolvedValue({});
  mockPatch.mockResolvedValue({});
  mockDelete.mockResolvedValue({});
}

describe('ServerDetail page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockJobComplete = false;
    currentServer = baseServer;
    snapshotSchedules = [];
    vms = [];
    seedApi();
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

  it('shows the skeleton while loading and not-found when the server is missing', async () => {
    mockGet.mockImplementation(() => new Promise(() => {}));
    const { container, unmount } = renderWithProviders(<ServerDetail />);
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);
    unmount();

    mockGet.mockResolvedValue({});
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Server not found')).toBeInTheDocument());
  });

  it('adopts a pending server and starts tracking the job', async () => {
    currentServer = { ...baseServer, status: 'PENDING' };
    mockPost.mockResolvedValue({ job: { id: 'job-1' } });
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Adopt')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Adopt'));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/servers/srv-1/adopt');
      expect(mockToastSuccess).toHaveBeenCalledWith('Adoption started');
    });
  });

  it('hardens an unhardened ready server', async () => {
    currentServer = { ...baseServer, status: 'READY', hardened: false };
    mockPost.mockResolvedValue({ job: { id: 'job-2' } });
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Harden')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Harden'));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/servers/srv-1/harden');
      expect(mockToastSuccess).toHaveBeenCalledWith('Hardening started');
    });
  });

  it('toggles maintenance mode and runs cleanup + key rotation', async () => {
    currentServer = { ...baseServer, maintenanceMode: true };
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Maintenance on')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Maintenance on'));
    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/servers/srv-1/maintenance', { enabled: false });
      expect(mockToastSuccess).toHaveBeenCalledWith('Maintenance toggled');
    });

    fireEvent.click(screen.getByText('Cleanup'));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/servers/srv-1/cleanup');
      expect(mockToastSuccess).toHaveBeenCalledWith('Cleanup started');
    });

    fireEvent.click(screen.getByText('Rotate SSH key'));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/servers/srv-1/rotate-ssh-key');
      expect(mockToastSuccess).toHaveBeenCalledWith('Key rotation started');
    });
  });

  it('surfaces mutation errors via toast', async () => {
    currentServer = { ...baseServer, status: 'PENDING' };
    mockPost.mockRejectedValue(new Error('adopt failed'));
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Adopt')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Adopt'));
    await waitFor(() => expect(mockToastError).toHaveBeenCalledWith('adopt failed'));
  });

  it('saves the cost with parseFloat and falls back to 0 for garbage input', async () => {
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Cost per hour')).toBeInTheDocument());

    const costInput = screen.getByDisplayValue('0.05');
    fireEvent.change(costInput, { target: { value: 'not-a-number' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => {
      expect(mockPatch).toHaveBeenCalledWith('/servers/srv-1/cost', {
        costPerHour: 0,
        costCurrency: 'EUR',
      });
      expect(mockToastSuccess).toHaveBeenCalledWith('Cost saved');
    });
  });

  it('shows the no-services and no-hardware rows for a minimal server', async () => {
    currentServer = {
      ...baseServer,
      cpuCores: null,
      memoryMB: null,
      diskGB: null,
      services: [],
    };
    renderWithProviders(<ServerDetail />);
    await waitFor(() => {
      expect(screen.getByText('No services')).toBeInTheDocument();
      expect(screen.queryByText('Cores')).toBeNull();
    });
  });

  it('shows recent jobs when present', async () => {
    currentServer = {
      ...baseServer,
      jobs: [{ id: 'job-9', type: 'DEPLOY_SERVICE', status: 'RUNNING' }],
    };
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('DEPLOY SERVICE')).toBeInTheDocument());
  });

  it('creates and deletes a snapshot schedule', async () => {
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('New schedule')).toBeInTheDocument());
    expect(screen.getByText('No snapshot schedules')).toBeInTheDocument();

    fireEvent.click(screen.getByText('New schedule'));
    const createButton = screen.getByRole('button', { name: /create/i }) as HTMLButtonElement;
    expect(createButton.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText('VM ID'), { target: { value: '100' } });
    fireEvent.change(screen.getByPlaceholderText('Schedule name'), {
      target: { value: 'nightly' },
    });
    fireEvent.change(screen.getByPlaceholderText('0 2 * * *'), {
      target: { value: '0 2 * * *' },
    });
    fireEvent.click(createButton);
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith('/servers/srv-1/snapshot-schedules', {
        vmId: 100,
        name: 'nightly',
        cronExpression: '0 2 * * *',
        retentionCount: 3,
      });
      expect(mockToastSuccess).toHaveBeenCalledWith('Schedule created');
    });

    snapshotSchedules = [
      { id: 'sch-1', name: 'nightly', vmId: 100, cronExpression: '0 2 * * *', retentionCount: 3 },
    ];
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText(/VM 100/)).toBeInTheDocument());
  });

  it('deletes a snapshot schedule', async () => {
    snapshotSchedules = [
      { id: 'sch-1', name: 'nightly', vmId: 100, cronExpression: '0 2 * * *', retentionCount: 3 },
    ];
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText(/VM 100/)).toBeInTheDocument());

    fireEvent.click(screen.getByTitle('common.delete'));
    await waitFor(() => {
      expect(mockDelete).toHaveBeenCalledWith('/servers/srv-1/snapshot-schedules/sch-1');
      expect(mockToastSuccess).toHaveBeenCalledWith('Schedule deleted');
    });
  });

  it('imports VMs with a custom service type', async () => {
    vms = [{ id: 105, name: 'legacy', type: 'qemu', cores: 2, memoryMB: 4096 }];
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Import VMs')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Import VMs'));
    await waitFor(() => expect(screen.getByText('legacy')).toBeInTheDocument());

    fireEvent.change(screen.getByDisplayValue('Generic / No route'), {
      target: { value: 'custom' },
    });
    fireEvent.change(screen.getByPlaceholderText('hostname'), {
      target: { value: 'legacy.internal' },
    });
    fireEvent.change(screen.getByPlaceholderText('port'), { target: { value: '8443' } });

    fireEvent.click(screen.getByText('Adopt VM'));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/services/adopt',
        expect.objectContaining({
          vmId: 105,
          serviceType: 'custom',
          customHostname: 'legacy.internal',
          customPort: 8443,
        })
      );
      expect(mockToastSuccess).toHaveBeenCalledWith('VM adopted');
    });
  });

  it('adopts a VM with the generic type and no custom fields', async () => {
    vms = [{ id: 106, name: 'plain', type: 'qemu', cores: 1, memoryMB: 2048 }];
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Import VMs')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Import VMs'));
    await waitFor(() => expect(screen.getByText('plain')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Adopt VM'));
    await waitFor(() => {
      const payload = mockPost.mock.calls.find(([url]) => url === '/services/adopt')?.[1];
      expect(payload).toMatchObject({ vmId: 106, serviceType: 'generic' });
      expect(payload).not.toHaveProperty('customHostname');
      expect(payload).not.toHaveProperty('customPort');
    });
  });

  it('shows the empty state when there are no VMs to import', async () => {
    vms = [];
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Import VMs')).toBeInTheDocument());

    fireEvent.click(screen.getByText('Import VMs'));
    await waitFor(() => expect(screen.getByText('No VMs to import')).toBeInTheDocument());
  });

  it('refetches the server when the pending job completes', async () => {
    mockJobComplete = true;
    currentServer = { ...baseServer, status: 'PENDING' };
    mockPost.mockResolvedValue({ job: { id: 'job-1' } });
    renderWithProviders(<ServerDetail />);
    await waitFor(() => expect(screen.getByText('Adopt')).toBeInTheDocument());

    const callsBefore = mockGet.mock.calls.filter(([p]) => p === '/servers/srv-1').length;
    fireEvent.click(screen.getByText('Adopt'));
    await waitFor(() => {
      const callsAfter = mockGet.mock.calls.filter(([p]) => p === '/servers/srv-1').length;
      expect(callsAfter).toBeGreaterThan(callsBefore);
    });
  });
});
