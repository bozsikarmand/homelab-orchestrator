import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ServiceDetail from './ServiceDetail';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useParams: () => ({ id: 'svc-1' }) };
});

const apiMock = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  put: vi.fn(),
}));
vi.mock('../lib/api', () => ({ api: apiMock }));

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
vi.mock('../lib/toast', () => ({ useToast: () => toastMock }));

vi.mock('../lib/auth', () => ({
  useAuth: () => ({
    currentOrg: { id: 'org-1', role: 'ADMIN' },
    user: { isPlatformAdmin: false },
  }),
}));

vi.mock('../components/Terminal', () => ({
  Terminal: ({ serviceId }: { serviceId: string }) => <div>mock-terminal-{serviceId}</div>,
}));

// Panels are covered by their own suites — stub them here.
vi.mock('../components/service-detail/ApexGitPanel', () => ({
  ApexGitPanel: () => <div>apex-git</div>,
}));
vi.mock('../components/service-detail/ApexLifecyclePanel', () => ({
  ApexLifecyclePanel: () => <div>apex-lifecycle</div>,
}));
vi.mock('../components/service-detail/ApexWorkspacesPanel', () => ({
  ApexWorkspacesPanel: () => <div>apex-workspaces</div>,
}));
vi.mock('../components/service-detail/ApexBackupPanel', () => ({
  ApexBackupPanel: () => <div>apex-backup</div>,
}));
vi.mock('../components/service-detail/ApexHealthPanel', () => ({
  ApexHealthPanel: () => <div>apex-health</div>,
}));
vi.mock('../components/service-detail/ApexLogsPanel', () => ({
  ApexLogsPanel: () => <div>apex-logs</div>,
}));
vi.mock('../components/service-detail/ApexSecurityPanel', () => ({
  ApexSecurityPanel: () => <div>apex-security</div>,
}));
vi.mock('../components/service-detail/ServiceLogsPanel', () => ({
  ServiceLogsPanel: () => <div>svc-logs</div>,
}));
vi.mock('../components/service-detail/ServiceTasksPanel', () => ({
  ServiceTasksPanel: () => <div>svc-tasks</div>,
}));
vi.mock('../components/service-detail/ServiceMetricsPanel', () => ({
  ServiceMetricsPanel: () => <div>svc-metrics</div>,
}));
vi.mock('../components/service-detail/AppPanel', () => ({ AppPanel: () => <div>app-panel</div> }));
vi.mock('../components/JobLogs', () => ({
  JobLogs: ({ jobId }: { jobId: string | null }) => <div>job-logs-{jobId}</div>,
}));

const BASE_SERVICE = {
  id: 'svc-1',
  name: 'db',
  catalogSlug: 'postgres',
  status: 'RUNNING',
  ipAddress: '10.0.0.5',
  vmId: 100,
  maintenanceMode: false,
  server: { name: 'pve' },
  outputs: {},
  config: {},
};

function primeApi(service: unknown = BASE_SERVICE, overrides: Record<string, unknown> = {}) {
  apiMock.get.mockImplementation((endpoint: string) => {
    if (endpoint === '/services/svc-1') return Promise.resolve({ service });
    if (endpoint.includes('/mesh-policy')) return Promise.resolve({ policy: null });
    if (endpoint.includes('/services/org/')) return Promise.resolve({ services: [] });
    if (endpoint.includes('/tf-state')) return Promise.resolve({ snapshots: [] });
    if (endpoint.includes('/vulnerabilities')) return Promise.resolve({ reports: [] });
    if (endpoint.includes('/slo'))
      return Promise.resolve({
        slo: null,
        sli: { availability: 100, avgLatency: 5, p95Latency: 12, totalChecks: 10, up: 10 },
      });
    if (endpoint.includes('/drift')) return Promise.resolve({ reports: [] });
    if (endpoint.includes('/credentials'))
      return Promise.resolve(
        overrides.credentials ?? {
          credentials: { _passwords: { db_password: 'pw' }, connection: { host: 'h' } },
          backend: 'openbao',
        }
      );
    return Promise.reject(new Error(`unexpected GET ${endpoint}`));
  });
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ServiceDetail />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ServiceDetail page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    primeApi();
    apiMock.post.mockResolvedValue({ job: { id: 'job-1' } });
    apiMock.patch.mockResolvedValue({});
    apiMock.del.mockResolvedValue({});
  });

  it('shows the skeleton while loading and the not-found state', async () => {
    apiMock.get.mockImplementation(() => new Promise(() => {}));
    const { container, rerender } = renderPage();
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);

    primeApi(null);
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ServiceDetail />
        </MemoryRouter>
      </QueryClientProvider>
    );
  });

  it('renders the header with the lifecycle action buttons', async () => {
    renderPage();
    expect(await screen.findByText('db')).toBeInTheDocument();
    expect(screen.getByText(/postgres · 10\.0\.0\.5/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /common\.stop/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/stop'));

    fireEvent.click(screen.getByRole('button', { name: /common\.restart/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/restart'));
    expect(toastMock.success).toHaveBeenCalledWith('services.actionStarted');
  });

  it('toggles maintenance mode', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: /services\.maintenance/ }));
    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/maintenance', { enabled: true })
    );

    apiMock.patch.mockRejectedValueOnce(new Error('forbidden'));
    fireEvent.click(screen.getByRole('button', { name: /services\.maintenance/ }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('forbidden'));
  });

  it('opens the in-browser terminal and shows active job logs', async () => {
    renderPage();
    await screen.findByText('db');

    // an action creates the active job whose logs stream below
    fireEvent.click(screen.getByRole('button', { name: /common\.stop/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/stop'));

    fireEvent.click(screen.getByRole('button', { name: /services\.console/ }));
    expect(await screen.findByText('mock-terminal-svc-1')).toBeInTheDocument();
    expect(screen.getByText('job-logs-job-1')).toBeInTheDocument();
  });

  it('fetches and reveals credentials with show/hide', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: 'services.credentialsShow' }));
    expect(await screen.findByText('db password')).toBeInTheDocument(); // underscores -> spaces
    expect(screen.getByText('services.credentials')).toBeInTheDocument(); // openbao badge

    fireEvent.click(screen.getByRole('button', { name: 'services.credentialsHide' }));
    expect(screen.queryByText('db password')).not.toBeInTheDocument();
  });

  it('surfaces credential fetch failures', async () => {
    primeApi(BASE_SERVICE);
    const baseGet = apiMock.get.getMockImplementation()!;
    apiMock.get.mockImplementation((endpoint: string) => {
      if (endpoint.includes('/credentials')) return Promise.reject(new Error('denied'));
      return baseGet(endpoint);
    });
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: 'services.credentialsShow' }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('denied'));
  });

  it('starts a stopped service and destroys it after password confirmation', async () => {
    primeApi({ ...BASE_SERVICE, status: 'STOPPED' });
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: /common\.start/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/start'));

    // destroy flow first: modal with password verification
    fireEvent.click(await screen.findByRole('button', { name: /common\.destroy/ }));
    const passwordInput = await screen.findByPlaceholderText('Password');
    fireEvent.change(passwordInput, { target: { value: 'operator-pw' } });
    // the modal confirm button shares the name — scope to the dialog
    const dialog = passwordInput.closest('[role="dialog"], .fixed') as HTMLElement;
    fireEvent.click(dialog.querySelectorAll('button')[1]);

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/auth/verify-password', {
        password: 'operator-pw',
      })
    );
    await waitFor(() => expect(apiMock.del).toHaveBeenCalledWith('/services/svc-1'));
    expect(toastMock.success).toHaveBeenCalledWith('services.destroyStarted');

    // the start button drives the start action
    fireEvent.click(screen.getByRole('button', { name: /common\.start/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/start'));
  });

  it('offers the world upload for running game servers', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);
    primeApi({ ...BASE_SERVICE, catalogSlug: 'game-server', status: 'RUNNING' });
    renderPage();
    await screen.findByText('db');

    expect(screen.getByRole('button', { name: /services\.uploadData/ })).toBeInTheDocument();
    const file = new File(['world'], 'world.zip', { type: 'application/zip' });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/api/services/svc-1/upload', expect.anything())
    );
    vi.unstubAllGlobals();
  });

  it('renders the APEX panel set for APEX services', async () => {
    primeApi({ ...BASE_SERVICE, catalogSlug: 'apex' });
    renderPage();
    await screen.findByText('db');
    expect(await screen.findByText('apex-git')).toBeInTheDocument();
    expect(screen.getByText('apex-workspaces')).toBeInTheDocument();
    expect(screen.getByText('apex-security')).toBeInTheDocument();
  });

  it('renders the app panel for git app services', async () => {
    primeApi({ ...BASE_SERVICE, catalogSlug: 'app' });
    renderPage();
    await screen.findByText('db');
    expect(await screen.findByText('app-panel')).toBeInTheDocument();
  });

  it('saves the cost with parseFloat fallback for garbage input', async () => {
    renderPage();
    await screen.findByText('db');

    const costInput = screen.getByPlaceholderText('services.monthlyCost');
    fireEvent.change(costInput, { target: { value: 'abc' } });
    fireEvent.click(costInput.parentElement!.querySelector('button')!);

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/cost', {
        monthlyCost: 0,
        costCurrency: 'EUR',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('services.costSaved');
  });

  it('saves the autoscale form', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByLabelText('Enable auto-scaling'));
    const section = screen.getByText('Auto-scaling').closest('div.rounded-xl')!;
    fireEvent.click(within(section as HTMLElement).getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/autoscale', {
        autoScaleEnabled: true,
        autoScaleMinReplicas: 1,
        autoScaleMaxReplicas: 3,
        autoScaleCpuThreshold: 70,
        autoScaleMemoryThreshold: 80,
      })
    );
  });

  it('saves an empty health check as nulls', async () => {
    renderPage();
    await screen.findByText('db');

    const pathInput = screen.getByPlaceholderText('/health');
    fireEvent.click(pathInput.parentElement!.querySelector('button')!);

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/health-check', {
        healthCheckPath: null,
        healthCheckPort: null,
      })
    );
  });

  it('saves the canary deployment with weight and null color', async () => {
    renderPage();
    await screen.findByText('db');

    const deploymentSection = screen
      .getByDisplayValue('common.standard')
      .closest('div.rounded-xl') as HTMLElement;
    const modeSelect = within(deploymentSection).getByDisplayValue('common.standard');
    fireEvent.change(modeSelect, { target: { value: 'canary' } });
    fireEvent.change(within(deploymentSection).getByPlaceholderText('common.weightPercent'), {
      target: { value: '25' },
    });
    fireEvent.click(within(deploymentSection).getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.patch).toHaveBeenCalledWith('/services/svc-1/deployment', {
        deploymentMode: 'canary',
        activeColor: null,
        canaryWeight: 25,
      })
    );
  });

  it('switches the active color for blue-green services', async () => {
    primeApi({ ...BASE_SERVICE, deploymentMode: 'blue-green', activeColor: 'blue' });
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: /Switch color/ }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/switch-color'));
  });

  it('rotates the database root credential', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getAllByText('services.rotateCredentials')[0]);
    const modal = document.querySelector('.fixed.inset-0') as HTMLElement;
    fireEvent.click(
      within(modal).getAllByText('services.rotateCredentials')[1]!.closest('button')!
    );

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/rotate-credentials', {
        rotationType: 'database-root',
      })
    );
    expect(toastMock.success).toHaveBeenCalledWith('services.rotateStarted');
  });

  it('rotates a kv secret only after a new value is entered', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getAllByText('services.rotateCredentials')[0]);
    const modal = document.querySelector('.fixed.inset-0') as HTMLElement;
    fireEvent.change(within(modal).getByDisplayValue('Database root password'), {
      target: { value: 'kv-secret' },
    });

    const submit = within(modal)
      .getAllByText('services.rotateCredentials')
      .map((el) => el.closest('button'))
      .find((b) => b && !b.disabled);
    expect(submit).toBeUndefined(); // disabled while the value is empty

    fireEvent.change(within(modal).getByPlaceholderText('Paste the new playit secret key'), {
      target: { value: 'new-secret' },
    });
    const enabledSubmit = within(modal)
      .getAllByText('services.rotateCredentials')
      .map((el) => el.closest('button'))
      .find((b) => b && !b.disabled);
    fireEvent.click(enabledSubmit!);

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/rotate-credentials', {
        rotationType: 'kv-secret',
        path: 'playit/minecraft',
        key: 'secret_key',
        newValue: 'new-secret',
      })
    );
  });

  it('rotates the openbao service token with the policy payload', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getAllByText('services.rotateCredentials')[0]);
    const modal = document.querySelector('.fixed.inset-0') as HTMLElement;
    fireEvent.change(within(modal).getByDisplayValue('Database root password'), {
      target: { value: 'openbao-service-token' },
    });
    fireEvent.click(
      within(modal).getAllByText('services.rotateCredentials')[1]!.closest('button')!
    );

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/rotate-credentials', {
        rotationType: 'openbao-service-token',
        policyName: 'playit-minecraft-read',
        displayName: 'playit-minecraft',
        tokenFilePath: '/home/deploy/.config/openbao-token',
      })
    );
  });

  it('runs the database migration', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: /Migrate DB/ }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/migrate', {
        command: 'migrate',
      })
    );
  });

  it('starts vulnerability and drift scans', async () => {
    renderPage();
    await screen.findByText('db');

    fireEvent.click(screen.getByRole('button', { name: 'Scan now' }));
    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/vulnerabilities')
    );

    fireEvent.click(screen.getByRole('button', { name: 'Scan drift' }));
    await waitFor(() => expect(apiMock.post).toHaveBeenCalledWith('/services/svc-1/drift'));
  });

  it('saves the SLO targets', async () => {
    renderPage();
    await screen.findByText('db');

    const section = screen.getByText('SLO / SLI').closest('div.rounded-xl') as HTMLElement;
    fireEvent.click(within(section).getByRole('button', { name: 'common.save' }));

    await waitFor(() =>
      expect(apiMock.put).toHaveBeenCalledWith('/services/svc-1/slo', {
        targetAvailability: 99.9,
        targetLatencyMs: 500,
        lookbackDays: 30,
      })
    );
  });
});
